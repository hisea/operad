/**
 * The codex adapter: starts the user's own `codex app-server` and speaks its
 * JSON-RPC over stdio, enforcing the access profile on approval requests.
 */

import { closeSync, openSync, readSync, realpathSync } from "node:fs";
import type { AgentAdapter, AgentResumeRequest, AgentSession, AgentStartRequest } from "../adapter.ts";
import { liveAccess, readProfile, withDefaultAccess, type AccessLevel, type AccessProfile } from "../access/index.ts";
import { messageOf } from "../../platform/support.ts";
import { findProgram } from "../../platform/command-program.ts";
import { systemClock, type Clock } from "../../platform/process-group.ts";
import type { watchDirectory } from "../../platform/watch.ts";
import { watchLevel, type LevelWatch } from "../runtime/level-watch.ts";
import { AgentProcess, directoryProblem } from "../runtime/process.ts";
import { GrantTracker, SessionRuntime } from "../runtime/session.ts";
import { mcpServersOf } from "../runtime/mcp.ts";
import { AppServerClient, type AppServerEnd } from "./app-server.ts";
import { allowsCall, answerQuestions, type CodexAsks } from "./asks.ts";
import { brokenEnding, codexEndingOf, type CodexEnding, type CodexRunResult } from "./end.ts";
import { CodexEvents } from "./events.ts";

/** The sandbox a run uses: write access to the worktree and nothing outside it. */
export const SANDBOX_MODE = "workspace-write";

/** The approval policy that makes Codex ask operad instead of deciding. */
export const APPROVAL_POLICY = "on-request";

/** The access levels Codex carries: it runs inside its own workspace sandbox, so only `full` can be enforced. */
export const ACCESS_LEVELS_CARRIED: readonly AccessLevel[] = ["full"];

/** The reasoning efforts Codex knows. */
export const EFFORT_LEVELS = ["minimal", "low", "medium", "high", "xhigh"] as const;

/** How long `codex app-server` has to answer `turn/interrupt` before it is ended. */
export const CANCEL_GRACE_MS = 10_000;

export const CODEX_FLOOR = "0.166.0";

/** How much of a command's file is read to see whether its shebang names node. */
const CODEX_HEAD_BYTES = 128;

function codexFileHead(path: string): string {
  const descriptor = openSync(path, "r");
  try {
    const bytes = Buffer.alloc(CODEX_HEAD_BYTES);
    const read = readSync(descriptor, bytes, 0, CODEX_HEAD_BYTES, 0);
    return bytes.subarray(0, read).toString("utf8");
  } finally {
    closeSync(descriptor);
  }
}

/** The command that starts the user's app-server when no command is configured. */
export function defaultCodexCommand(
  path: string | undefined = process.env.PATH,
): readonly string[] {
  const key = path ?? "";
  const bun = Bun.which("bun", { PATH: key }) ?? process.execPath;
  const found = findProgram("codex", {
    platform: process.platform,
    path: key,
    cwd: process.cwd(),
    scriptRunner: bun,
  });
  if (found === undefined) {
    throw new Error(
      "no `codex` was found on PATH; install Codex or set the command option",
    );
  }
  const real = realpathSync(found.path);
  if (found.argv.length > 1) {
    return [...found.argv.map((word) => (word === found.path ? real : word)), "app-server"];
  }
  let command: readonly string[] = [real, "app-server"];
  try {
    const head = codexFileHead(real).split("\n")[0] ?? "";
    if (head.startsWith("#!") && head.includes("node")) {
      command = [bun, real, "app-server"];
    }
  } catch {
    // A native binary is not text.
  }
  return command;
}

function commandOf(setting: unknown): readonly string[] {
  if (setting === undefined) return defaultCodexCommand();
  if (
    !Array.isArray(setting) ||
    setting.length === 0 ||
    !setting.every((word) => typeof word === "string" && word.length > 0)
  ) {
    throw new Error("command must be a non-empty list of strings: the program and its arguments");
  }
  return setting.filter((word): word is string => typeof word === "string");
}

/** What an adapter may configure for every codex session it starts. */
export interface CodexAdapterOptions {
  /** The program and arguments that start `codex app-server`; unset finds the `codex` of PATH. */
  readonly command?: readonly string[] | undefined;
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
  readonly now?: (() => number) | undefined;
  readonly clock?: Clock | undefined;
  /** Watches the folder of a chat's level file; a test names its own to miss events. */
  readonly watchLevel?: typeof watchDirectory | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly secretValues?: readonly string[] | undefined;
  readonly cancelGraceMs?: number | undefined;
  /** Tells the caller that a one-time permission was used; a false answer refuses it. */
  readonly useGrant?: ((waitId: string) => boolean | Promise<boolean>) | undefined;
}

function envOf(extra: Readonly<Record<string, string | undefined>> | undefined): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const [name, value] of Object.entries({ ...process.env, ...extra })) {
    if (value !== undefined) merged[name] = value;
  }
  return merged;
}

/** The codex adapter. */
export class CodexAdapter implements AgentAdapter {
  readonly name = "codex";
  private options: CodexAdapterOptions;
  private readonly grants: GrantTracker;

  constructor(options: CodexAdapterOptions = {}) {
    this.options = options;
    this.grants = new GrantTracker(options.useGrant);
  }

  setModel(model: string | undefined): void {
    this.options = { ...this.options, model };
  }

  start(request: AgentStartRequest): Promise<AgentSession> {
    return Promise.resolve(this.open(request));
  }

  resume(request: AgentResumeRequest): Promise<AgentSession> {
    return Promise.resolve(this.open(request, request.sessionId));
  }

  private open(request: AgentStartRequest, resumeSession?: string): AgentSession {
    const runtime = new SessionRuntime({ supportsMessages: true });
    void this.run(runtime, request, resumeSession);
    return runtime;
  }

  private async run(
    runtime: SessionRuntime,
    request: AgentStartRequest,
    resumeSession: string | undefined,
  ): Promise<void> {
    let plan: CodexPlan;
    try {
      plan = planOf(runtime, request, resumeSession, this.options, this.grants);
    } catch (error) {
      runtime.end("failed", { sessionId: resumeSession ?? null, message: messageOf(error) });
      return;
    }
    await runCodex(plan);
  }
}

/** What one run is made of, decided before codex starts. */
interface CodexPlan {
  readonly runtime: SessionRuntime;
  readonly request: AgentStartRequest;
  readonly resumeSession: string | undefined;
  readonly options: CodexAdapterOptions;
  readonly grants: GrantTracker;
  /** The profile the run was asked for with; its live level is watched. */
  readonly baseProfile: AccessProfile;
  /** The profile as it stood when the run started. */
  readonly profile: AccessProfile;
  readonly program: string;
  readonly args: readonly string[];
  readonly model: string | undefined;
  readonly now: () => number;
  readonly clock: Clock;
  readonly secrets: readonly string[];
}

/** Throws the message a run that cannot start ends with. */
function planOf(
  runtime: SessionRuntime,
  request: AgentStartRequest,
  resumeSession: string | undefined,
  options: CodexAdapterOptions,
  grants: GrantTracker,
): CodexPlan {
  const read = readProfile(withDefaultAccess(request.access));
  if (!read.ok) throw new Error(`access.${read.message}`);
  const profile = liveAccess(read.profile);
  if (profile.readOnly === true || (profile.level !== undefined && !ACCESS_LEVELS_CARRIED.includes(profile.level))) {
    throw new Error(
      "codex carries only the full access level: it runs inside its own workspace sandbox, so a lower level or a read-only working directory cannot be enforced",
    );
  }
  const problem = directoryProblem(request.cwd);
  if (problem !== undefined) throw new Error(problem);
  const [program = "codex", ...args] = commandOf(options.command);
  return {
    runtime,
    request,
    resumeSession,
    options,
    grants,
    baseProfile: read.profile,
    profile,
    program,
    args,
    model: request.model ?? options.model,
    now: options.now ?? Date.now,
    clock: options.clock ?? systemClock,
    secrets: options.secretValues ?? [],
  };
}

/** The one app-server of a run and the client that speaks to it. */
interface CodexServer {
  client: AppServerClient | undefined;
  process: AgentProcess | undefined;
  graceTimer: unknown;
}

/** The client of a run: what it sends codex, and what it does with what codex tells and asks. */
function clientOf(plan: CodexPlan, server: CodexServer): AppServerClient {
  const { runtime, request, resumeSession, profile, model, secrets } = plan;
  const { cwd } = request;
  const events = new CodexEvents({
    runtime,
    now: plan.now,
    cwd,
    profile,
    secrets,
    active: () => server.client?.active === true,
  });
  const asks: CodexAsks = {
    runtime,
    profile,
    cwd,
    secrets,
    grants: plan.grants,
    session: () => server.client?.sessionId ?? null,
  };
  const effort = request.effort ?? plan.options.effort;
  const mcpServers = mcpServersOf(request).map((entry) => ({
    name: entry.name,
    command: entry.command,
    args: [...entry.args],
    ...(entry.env === undefined ? {} : { env: entry.env }),
    ...(entry.envVars === undefined ? {} : { envVars: entry.envVars }),
  }));
  return new AppServerClient({
    cwd,
    prompt: [{ type: "text", text: request.prompt, text_elements: [] }],
    ...(resumeSession === undefined ? {} : { resumeSession }),
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
    ...(mcpServers.length === 0 ? {} : { mcpServers }),
    approvalPolicy: APPROVAL_POLICY,
    sandbox: SANDBOX_MODE,
    clientName: "operad",
    onNotification: (method, params) => events.handle(method, params),
    onQuestion: (questions) => answerQuestions(asks, questions),
    onPermission: async (permission) => {
      const allowed = await allowsCall(asks, permission);
      if (!allowed) events.blocked(permission.toolCallId);
      return allowed;
    },
  });
}

/** Interrupts the turn and gives codex the grace to answer; with no turn to interrupt its process is ended. */
function stopServer(plan: CodexPlan, server: CodexServer, atOnce: boolean): void {
  const { client, process } = server;
  if (atOnce) {
    process?.kill();
    return;
  }
  if (client === undefined || client.finished || !client.cancel()) {
    void process?.terminate();
    return;
  }
  server.graceTimer = plan.clock.setTimeout(() => {
    server.graceTimer = undefined;
    void process?.terminate();
  }, plan.options.cancelGraceMs ?? CANCEL_GRACE_MS);
}

/** Starts codex, gives it the prompt and waits until its process is gone. */
async function runServer(plan: CodexPlan, server: CodexServer): Promise<Pick<CodexRunResult, "end" | "exit">> {
  const { runtime } = plan;
  const client = clientOf(plan, server);
  server.client = client;
  void client.turnKnown.then(() => {
    if (client.finished || runtime.stopped) return;
    runtime.setMessageHandler((text) => (client.finished ? false : client.steer(text)));
  });
  const process = new AgentProcess({
    program: plan.program,
    args: plan.args,
    cwd: plan.request.cwd,
    env: envOf(plan.options.env),
    clock: plan.clock,
    onLine: (line) => client.handleLine(line, (text) => server.process?.writeLine(text)),
    onOverflow: () => server.process?.kill(),
  });
  server.process = process;
  process.writeLine(client.first);
  let end: AppServerEnd | undefined;
  void client.ended.then((value) => {
    end = value;
    void process.terminate();
  });
  const exit = await process.done;
  if (end === undefined && client.finished) end = await client.ended;
  return { end, exit };
}

/** Tells the session how it ended: its usage, then its one end event. */
function endSession(runtime: SessionRuntime, ending: CodexEnding): void {
  const { reason, ...rest } = ending;
  if (rest.usage !== undefined) runtime.emit({ type: "usage", usage: rest.usage });
  runtime.end(reason, rest);
}

/** Runs one codex session to its end event. */
async function runCodex(plan: CodexPlan): Promise<void> {
  const { runtime, resumeSession, clock } = plan;
  const asked = resumeSession ?? null;
  const server: CodexServer = { client: undefined, process: undefined, graceTimer: undefined };
  let level: LevelWatch | undefined;
  let settle: () => void = () => undefined;
  const settled = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const clearGrace = (): void => {
    if (server.graceTimer !== undefined) clock.clearTimeout(server.graceTimer);
    server.graceTimer = undefined;
  };
  runtime.setStopHandler(async () => {
    // A lowered level is enforced at once: codex may still act on the old one.
    stopServer(plan, server, level?.lowered !== undefined);
    await settled;
  });
  level = watchLevel({ runtime, profile: plan.baseProfile, clock, watch: plan.options.watchLevel });

  try {
    if (runtime.stopped) {
      runtime.end("cancelled", { sessionId: asked });
      return;
    }
    const result = await runServer(plan, server);
    clearGrace();
    if (runtime.finished) return;
    endSession(
      runtime,
      codexEndingOf({ ...plan, ...result, lowered: level.lowered, stopRequested: runtime.stopped }),
    );
  } catch (error) {
    if (!runtime.finished) endSession(runtime, brokenEnding(messageOf(error), asked));
  } finally {
    level.stop();
    clearGrace();
    settle();
  }
}

/** Creates a codex adapter with the given configuration. */
export function createCodexAdapter(options: CodexAdapterOptions = {}): CodexAdapter {
  return new CodexAdapter(options);
}

export default createCodexAdapter();
