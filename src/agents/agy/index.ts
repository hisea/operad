/**
 * The agy adapter: starts the user's own Antigravity CLI as an ACP server in a
 * temporary Gemini directory whose settings carry the profile's path rules. A
 * read-only run gets its own agent there, whose tools all read or ask.
 */

import { randomBytes } from "node:crypto";
import type {
  AgentAdapter,
  AgentMcpServer,
  AgentResumeRequest,
  AgentSession,
  AgentStartRequest,
} from "../adapter.ts";
import type { AccessLevel, AccessProfile } from "../access/index.ts";
import { messageOf } from "../../platform/support.ts";
import { acpMcpServersOf } from "../runtime/mcp.ts";
import { GrantTracker, SessionRuntime } from "../runtime/session.ts";
import { acpEndOf, acpUsageOf, type AcpEndRules, type AcpStopped, type AcpTurnFailure } from "../acp/end.ts";
import type { AcpRunOptions } from "../acp/session.ts";
import {
  acpCommandOf,
  acpConfigOf,
  acpProfileOf,
  acpRunOf,
  acpServersOf,
  startAcp,
  type AcpAdapterOptions,
} from "../acp/start.ts";
import { mapAgyCall, agyVerdict } from "./refusal.ts";
import { agyReadOnlyMarker, createAgySettingsDir, removeAgySettingsDir, type AgyReadOnlyAgent } from "./settings.ts";
import { AGY_TOOL_TABLE, readOnlyToolsProblem } from "./tools.ts";

export * from "./settings.ts";
export * from "./refusal.ts";
export * from "./tools.ts";

/** The oldest Antigravity this adapter's ACP shapes were read from. */
export const AGY_FLOOR = "1.5.30";
/** Antigravity's own command that signs a person in. */
export const SIGN_IN_COMMAND = "agy login";
/** The access levels agy carries: `plan` runs read-only, and `full` asks for nothing; the levels between cannot be enforced. */
export const ACCESS_LEVELS_CARRIED: readonly AccessLevel[] = ["plan", "full"];
/** The reasoning levels Antigravity's `thought_level` option offers. */
export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh"] as const;

const SIGN_IN_HINT =
  /please sign in|not currently signed in|not signed in|authentication required|run [`'"]?agy login|sign in to view/i;

/** The one follow-up prompt a turn that ended with no answer gets. */
export const NO_ANSWER_FOLLOW_UP =
  "Your last turn gave no answer. Write your final answer now, without running any more tools.";
/** The one line a run fails with when the agent ended without an answer. */
export const NO_ANSWER_MESSAGE = "the agent ended without an answer";

/** Whether a message Antigravity wrote says the person is signed out. */
export function signedOutMessage(message: string): boolean {
  return SIGN_IN_HINT.test(message);
}

/** What an adapter may configure for every agy session it starts. */
export interface AgyAdapterOptions extends AcpAdapterOptions {
  /** The program and arguments that start agy; unset is `agy`. */
  readonly command?: readonly string[] | undefined;
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
  /** The user's Gemini directory to mirror for a run's settings; a test names its own. */
  readonly geminiDir?: string | undefined;
  readonly mcpServers?: readonly (string | AgentMcpServer)[] | undefined;
  /**
   * The person's narrower tool list for a read-only run (`agents.agy.readOnlyTools`
   * in `agents.json`); unset uses the list in `agy-tools.json`. A list naming an
   * unheld or unknown tool fails the run before agy starts.
   */
  readonly readOnlyTools?: readonly string[] | undefined;
}

/** The profile a run is held to; one agy cannot carry is refused. */
function accessOf(request: AgentStartRequest, resumeSession: string | undefined): AccessProfile {
  const read = acpProfileOf(request);
  // The plan level is the read-only run: the profile says it either way.
  if (read.level === "plan" || read.readOnly === true) {
    if (resumeSession !== undefined) {
      // A loaded session keeps the agent it was opened with, whatever
      // `--agent` names, so a read-only one cannot be checked again.
      throw new Error("agy cannot continue a session under readOnly; start a new one");
    }
    return { ...read, readOnly: true };
  }
  if (read.level !== undefined && !ACCESS_LEVELS_CARRIED.includes(read.level)) {
    throw new Error("agy carries only the full access level and readOnly, and cannot enforce a lower level");
  }
  return read;
}

/** The agent of a read-only run; `narrowed` is the person's own list of its tools. */
function readOnlyAgentOf(narrowed: readonly string[] | undefined): AgyReadOnlyAgent {
  const table = AGY_TOOL_TABLE;
  // The person's list narrows the shipped one; an unheld or unknown tool is refused.
  const problem =
    narrowed === undefined ? undefined : readOnlyToolsProblem(narrowed, table, "agents.agy.readOnlyTools");
  if (problem !== undefined) throw new Error(problem);
  return {
    // A name a project cannot guess, so no agent of its own takes its place.
    name: `operad-read-only-${randomBytes(8).toString("hex")}`,
    description: table.readOnlyAgent.description,
    instructions: table.readOnlyAgent.instructions,
    tools: narrowed ?? table.readOnlyAgent.tools,
  };
}

/** A turn that ended well with no words, also after its follow-up, is no answer. */
function silentTurn(end: AcpStopped, text: string): AcpTurnFailure | undefined {
  return end.stopReason === "end_turn" && text.trim().length === 0 ? { message: NO_ANSWER_MESSAGE } : undefined;
}

/** The agy adapter. */
export class AgyAdapter implements AgentAdapter {
  readonly name = "agy";
  private options: AgyAdapterOptions;
  private readonly grants: GrantTracker;

  constructor(options: AgyAdapterOptions = {}) {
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
    const runtime = new SessionRuntime({ supportsMessages: false });
    void startAcp(runtime, resumeSession, () => this.prepare(runtime, request, resumeSession));
    return runtime;
  }

  private async prepare(
    runtime: SessionRuntime,
    request: AgentStartRequest,
    resumeSession: string | undefined,
  ): Promise<AcpRunOptions> {
    const { options } = this;
    const profile = accessOf(request, resumeSession);
    const readOnlyAgent = profile.readOnly === true ? readOnlyAgentOf(options.readOnlyTools) : undefined;
    const [program, ...words] = acpCommandOf(options.command, "agy");
    const servers = acpServersOf(request, options.mcpServers);
    const settingsDir = await this.settingsDir(runtime, request, profile, readOnlyAgent);
    const rules: AcpEndRules = {
      agent: "agy",
      resumeSession,
      signIn: { command: SIGN_IN_COMMAND, said: signedOutMessage },
      usage: (end, context) => acpUsageOf(end.usage, context),
      failed: silentTurn,
    };
    return {
      ...acpRunOf(runtime, request, resumeSession, options, this.grants),
      profile,
      program,
      args: [
        ...words,
        "acp",
        "--disable-telemetry",
        "--gemini-dir",
        settingsDir,
        ...(readOnlyAgent === undefined ? [] : ["--agent", readOnlyAgent.name]),
      ],
      requireCommand: readOnlyAgent === undefined ? undefined : agyReadOnlyMarker(readOnlyAgent.name),
      config: acpConfigOf(request.model ?? options.model, request.effort ?? options.effort, "thought_level"),
      mcpServers: acpMcpServersOf(servers),
      followUpWithoutText: NO_ANSWER_FOLLOW_UP,
      mapCall: mapAgyCall,
      verdictOf: agyVerdict,
      onCleanup: () => removeAgySettingsDir(settingsDir, options.geminiDir),
      mapEnd: (run) => acpEndOf(rules, run),
    };
  }

  /** The run's temporary Gemini directory, with the profile's path rules and the read-only agent in it. */
  private async settingsDir(
    runtime: SessionRuntime,
    request: AgentStartRequest,
    profile: AccessProfile,
    readOnlyAgent: AgyReadOnlyAgent | undefined,
  ): Promise<string> {
    const { geminiDir } = this.options;
    try {
      return await createAgySettingsDir(profile, {
        ...(geminiDir === undefined ? {} : { geminiDir }),
        cwd: request.cwd,
        signal: runtime.signal,
        ...(readOnlyAgent === undefined ? {} : { readOnlyAgent }),
      });
    } catch (error) {
      throw new Error(`agy's permission settings could not be prepared: ${messageOf(error)}`);
    }
  }
}

/** Creates an agy adapter with the given configuration. */
export function createAgyAdapter(options: AgyAdapterOptions = {}): AgyAdapter {
  return new AgyAdapter(options);
}

export default createAgyAdapter();
