/**
 * The one extension operad loads into pi. It gives pi the MCP servers of the
 * run, prunes old tool results from what the model is sent, and asks the access
 * profile about every call; a refusal blocks the call and the agent goes on.
 */

import { join } from "node:path";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { findGrant, REFUSED_IN_LOG, summarizeCall, type AccessProfile, type ToolCall, type Verdict } from "../access/index.ts";
import type { CallAnswer } from "../worker/io.ts";
import { judgeCall, type JudgeOptions } from "./judge.ts";
import type { PiLibrary } from "./pi-install.ts";
import { DEFAULT_BASH_TIMEOUT_SECS } from "./protocol.ts";
import {
  DEFAULT_CACHE_TTL_MS,
  DEFAULT_KEEP_TURNS,
  DEFAULT_MIN_PRUNE_CHARS,
  lastAssistantAt,
  pruneToolResults,
  type PruneSettings,
} from "./prune.ts";
import { note, untilCancelled, type PiRun, type WorkerIo } from "./run.ts";

type AskVerdict = Extract<Verdict, { ask: true }>;

/**
 * The timeout, in seconds, a bash call runs under. pi's bash tool has no default
 * timeout and takes the model's own `timeout`; a call without one, or with a
 * longer one, gets the limit. Anything else (a bad value) is left for pi to refuse.
 */
function boundedTimeout(requested: unknown, limitSecs: number): number | undefined {
  if (requested === undefined || requested === null) return limitSecs;
  if (typeof requested === "number" && Number.isFinite(requested) && requested > limitSecs) return limitSecs;
  return undefined;
}

/**
 * pi's extension that connects MCP servers. Its configuration is empty, so pi's
 * own `mcp.json` is never read: the servers the run gives are all there are. A
 * pi without MCP runs on without them.
 */
export function mcpExtensionOf(pi: PiLibrary, run: PiRun): ExtensionFactory | undefined {
  if ((run.input.mcpServers ?? []).length === 0) return undefined;
  if (typeof pi.createMcpExtension === "function") {
    return pi.createMcpExtension({
      loadConfig: () => ({ servers: [], errors: [] }),
      logPath: join(run.input.agentDir, "mcp.log"),
    });
  }
  note(run.io, "this pi has no MCP support, so the tools of the servers given are not offered");
  return undefined;
}

/** What the prompt cache of the model says about when to prune, under the input's own settings. */
function pruneSettingsOf(
  run: PiRun,
  cache: { readonly short?: number | undefined; readonly long?: number | undefined } | undefined,
): PruneSettings {
  const { prune } = run.input;
  const declared = process.env["PI_CACHE_RETENTION"] === "long" ? cache?.long : cache?.short;
  return {
    ttlMs: (prune?.cacheSecs ?? declared ?? DEFAULT_CACHE_TTL_MS / 1000) * 1000,
    keepTurns: prune?.keepTurns ?? DEFAULT_KEEP_TURNS,
    minChars: prune?.minChars ?? DEFAULT_MIN_PRUNE_CHARS,
  };
}

/**
 * Whether a one-time permission covers this one exact call that would be
 * refused. The host writes the fact before it answers, so a crash after it
 * cannot give the permission twice.
 */
async function grantLets(run: PiRun, profile: AccessProfile, call: ToolCall): Promise<boolean> {
  const grant = findGrant(profile, call);
  if (grant === undefined || run.io.useGrant === undefined) return false;
  try {
    return await run.io.useGrant(grant.waitId);
  } catch {
    return false;
  }
}

/** Asks a person about one call; `shown` is the call as the profile lets it be read. */
async function askPerson(
  run: PiRun,
  ask: NonNullable<WorkerIo["ask"]>,
  verdict: AskVerdict,
  shown: () => string | undefined,
): Promise<CallAnswer> {
  // A value that holds a secret is never asked about: no fact may hold it.
  if (run.secrets.some((secret) => secret.length > 0 && verdict.value.includes(secret))) {
    return { decision: "deny", reason: "the call holds a secret value, so nobody is asked about it" };
  }
  const question = {
    kind: verdict.kind,
    value: verdict.value,
    ...(verdict.tool === undefined ? {} : { tool: verdict.tool }),
    ...(verdict.outward === undefined ? {} : { outward: verdict.outward }),
    shown: shown() ?? verdict.value,
    session: run.sessionFile,
  };
  try {
    return await ask(question);
  } catch {
    return { decision: "deny", reason: "the question could not be asked" };
  }
}

/** Why a call is refused, or undefined when it may run. */
async function refusalOf(
  run: PiRun,
  judging: JudgeOptions,
  tool: string,
  input: Readonly<Record<string, unknown>>,
): Promise<string | undefined> {
  const profile = run.profile();
  const { verdict, call } = judgeCall(profile, tool, input, judging);
  if (verdict.allow || (await grantLets(run, profile, call))) return undefined;
  // A call the profile says must ask goes to a person. A deny wins over an
  // ask, so a call that was denied never gets here with `ask`. In a
  // background run nobody is there to answer, so it is refused instead.
  const ask = run.io.ask?.bind(run.io);
  if (verdict.ask !== true || profile.background === true || ask === undefined) return verdict.reason;
  const answer = await askPerson(run, ask, verdict, () =>
    summarizeCall(profile, tool, input, run.input.cwd, { secrets: run.input.secretValues, forQuestion: true }),
  );
  switch (answer.decision) {
    case "allow":
      return undefined;
    case "stop":
      await untilCancelled(run);
      return "waiting for an answer";
    case "deny":
      return `${verdict.reason}; ${answer.reason ?? "a person refused it"}`;
  }
}

/** Operad's extension of one run; `connects` says that pi can be given the run's MCP servers. */
export function operadExtensionOf(run: PiRun, ownTools: ReadonlySet<string>, connects: boolean): ExtensionFactory {
  const { input, io } = run;
  const servers = input.mcpServers ?? [];
  const judging: JudgeOptions = {
    cwd: input.cwd,
    ownTools,
    ownMcpTools: servers.find((server) => server.name === "operad")?.tools ?? [],
    ownSettings: input.useOwnSettings === true,
  };
  const bashTimeoutSecs = input.bashTimeoutSecs ?? DEFAULT_BASH_TIMEOUT_SECS;
  const clock = run.hooks.pruneNow ?? Date.now;
  let lastModelCallAt: number | undefined;
  return (pi) => {
    for (const server of connects ? servers : []) {
      pi.registerMcpServer(server.name, {
        command: server.command,
        args: [...server.args],
        ...(server.env === undefined ? {} : { env: { ...server.env } }),
        // Declared to the model like its own tools, so a bot sees them without a search.
        exposure: "direct",
      });
    }
    // Old tool results leave what the model is sent once the prompt cache has
    // expired (T-0767). The hook gets a copy of the transcript and the session
    // file is not touched. The time is `pruneNow` against the last model call
    // this process made, else the last assistant message the session holds (a
    // resumed session).
    pi.on("context", (event, ctx) => {
      const settings = pruneSettingsOf(run, ctx.model?.promptCache);
      const now = clock();
      const outcome = pruneToolResults(event.messages, settings, now, lastModelCallAt ?? lastAssistantAt(event.messages));
      lastModelCallAt = now;
      if (outcome.pruned === 0) return undefined;
      io.log(`pruned ${outcome.pruned} old tool results, ${outcome.freed} characters`);
      return { messages: [...outcome.messages] };
    });
    pi.on("tool_call", async (event) => {
      io.log(`tool_call ${event.toolName}`);
      if (event.toolName === "bash") {
        // The timeout kills the command; pi gives the model a tool error and the run goes on.
        const bounded = boundedTimeout(Reflect.get(event.input, "timeout"), bashTimeoutSecs);
        if (bounded !== undefined) Reflect.set(event.input, "timeout", bounded);
      }
      const reason = await refusalOf(run, judging, event.toolName, event.input);
      if (reason === undefined) return undefined;
      run.blocked.add(event.toolCallId);
      io.line({ type: "blocked", toolName: event.toolName, reason: REFUSED_IN_LOG });
      return { block: true, reason };
    });
  };
}
