/**
 * The pi child program (ADR 0023 D2, D3, D5, D6).
 *
 * Reads one JSON object from stdin, runs one prompt in pi and writes one JSON
 * object per line to stdout, the last a Result. `README.md` holds the tables.
 *
 * This file opens the session and runs its turns in order. What decides is
 * beside it: `judge.ts` a call, `extension.ts` what pi asks before one,
 * `resources.ts` what pi loads, `turns.ts` the compaction, `messages.ts` a
 * message sent mid-run, `events.ts` the lines and `result.ts` the Result.
 */

import { existsSync, mkdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { messageOf } from "../../platform/support.ts";
import { liveAccess, readProfile, type AccessProfile } from "../access/index.ts";
import { EXIT_CANCELLED, EXIT_FAILED, EXIT_INVALID_INPUT } from "../worker/io.ts";
import { Increments } from "../worker/lines.ts";
import { readGivenSkills } from "../worker/skills.ts";
import { askToolsOf } from "./ask.ts";
import { PiEvents } from "./events.ts";
import { mcpExtensionOf, operadExtensionOf } from "./extension.ts";
import { MidRunMessages } from "./messages.ts";
import { signedInModel } from "./model-choice.ts";
import { findPi, loadPi, loadPiDefaultModels, type PiInstall, type PiLibrary } from "./pi-install.ts";
import type { WorkerInput, WorkerResult } from "./protocol.ts";
import { loadResources } from "./resources.ts";
import { endedResult, failedResult, failure, type PiFailure, type PiOutcome } from "./result.ts";
import { isCancelled, note, type PiModel, type PiRun, type PiSession, type WorkerHooks, type WorkerIo } from "./run.ts";
import { Tally } from "./tally.ts";
import { PiTurns } from "./turns.ts";

export { EXIT_CANCELLED, EXIT_FAILED, EXIT_INVALID_INPUT };
export type { SeenResources, WorkerHooks, WorkerIo } from "./run.ts";

const EXIT_CODES: Readonly<Record<WorkerResult["result"], number>> = {
  done: 0,
  failed: EXIT_FAILED,
  cancelled: EXIT_CANCELLED,
};

/** A run that cannot open a session, with the Result it ends with. */
class CannotRun extends Error {
  constructor(readonly result: WorkerResult) {
    super(result.message);
  }
}

/** Waits for pi's pending credential writes, such as an OAuth refresh. */
export async function settleRuntimeCredentials(runtime: object): Promise<void> {
  const settle = Reflect.get(runtime, "settleCredentialWrites");
  if (typeof settle === "function") {
    await settle.call(runtime);
    return;
  }
  const credentials = Reflect.get(runtime, "credentials");
  if (typeof credentials !== "object" || credentials === null) return;
  const settled = Reflect.get(credentials, "settled");
  if (typeof settled !== "function") return;
  await settled.call(credentials);
}

/** The profile of a run whose session file, when it names one, is there. */
function profileOf(input: WorkerInput): AccessProfile {
  const access = readProfile(input.access ?? {});
  if (!access.ok) throw new CannotRun(failure("invalid_input", `access.${access.message}`, input));
  if (input.resumeSession !== undefined && !existsSync(input.resumeSession)) {
    throw new CannotRun(failure("session_missing", `resumeSession does not exist: ${input.resumeSession}`));
  }
  return access.profile;
}

/**
 * pi is the user's own install, or the one operad put in the home: found at
 * start, never imported into the hub.
 */
async function foundPi(
  input: WorkerInput,
  io: WorkerIo,
  hooks: WorkerHooks,
): Promise<{ readonly pi: PiLibrary; readonly install: PiInstall }> {
  try {
    const install = findPi(input.piCommand, input.piHome === undefined ? {} : { home: input.piHome });
    io.log(`pi ${install.version} loaded from ${install.dir}`);
    return { install, pi: hooks.pi ?? (await loadPi(install)) };
  } catch (error) {
    throw new CannotRun(failure("model_error", messageOf(error)));
  }
}

/** The model the input names; undefined when it names none. */
function namedModel(input: WorkerInput, runtime: ModelRuntime): PiModel | undefined {
  if (input.model === undefined) return undefined;
  const slash = input.model.indexOf("/");
  const model = runtime.getModel(input.model.slice(0, slash), input.model.slice(slash + 1));
  if (model === undefined) {
    throw new CannotRun(failure("model_missing", `model is not known to pi: ${input.model}`));
  }
  return model;
}

/** Ends, once, the children pi's shell tool left detached. */
function detachedKiller(install: PiInstall): () => Promise<void> {
  let killing: Promise<void> | undefined;
  return () => {
    killing ??= (async () => {
      try {
        const url = new URL("./utils/shell.js", pathToFileURL(install.entry));
        const found: unknown = await import(url.href);
        if (typeof found !== "object" || found === null) return;
        const kill = Reflect.get(found, "killTrackedDetachedChildren");
        if (typeof kill === "function") kill.call(found);
      } catch {
        // The library has no detached-child registry in this version.
      }
    })();
    return killing;
  };
}

/** A session that is ready for its prompt. */
interface OpenedRun {
  readonly run: PiRun;
  readonly session: PiSession;
  readonly runtime: ModelRuntime;
  /** The model the run was given or that was chosen for it; undefined left the choice to pi. */
  readonly model: PiModel | undefined;
  /** The same, only when it was chosen here. */
  readonly chosen: PiModel | undefined;
  readonly killDetached: () => Promise<void>;
}

async function openRun(
  input: WorkerInput,
  io: WorkerIo,
  cancel: AbortSignal,
  hooks: WorkerHooks,
): Promise<OpenedRun> {
  const startProfile = profileOf(input);
  // A skill that cannot be used is skipped, never a failed run.
  const given = readGivenSkills(input.skills ?? []);
  for (const skip of given.skipped) note(io, `skill ${skip.path}: ${skip.reason}`);
  const { pi, install } = await foundPi(input, io, hooks);

  mkdirSync(input.agentDir, { recursive: true });
  mkdirSync(input.sessionDir, { recursive: true });
  const runtime = await pi.ModelRuntime.create({
    authPath: input.authPath,
    modelsPath: input.modelsPath,
    refreshOnCreate: false,
  });
  await hooks.registerProviders?.(runtime);
  const named = namedModel(input, runtime);

  // The session file's header names the folder as it was when the session
  // began; a home that moved since has it elsewhere, so the folder of this run
  // is given over it.
  const sessionManager =
    input.resumeSession !== undefined
      ? pi.SessionManager.open(input.resumeSession, input.sessionDir, input.cwd)
      : pi.SessionManager.create(input.cwd, input.sessionDir);

  const run: PiRun = {
    input,
    io,
    cancel,
    hooks,
    secrets: input.secretValues ?? [],
    profile: () => liveAccess(startProfile),
    blocked: new Set(),
    sessionFile: null,
    quiet: false,
  };
  const customTools = askToolsOf(run);
  const mcp = mcpExtensionOf(pi, run);
  const operad = operadExtensionOf(run, new Set(customTools.map((tool) => tool.name)), mcp !== undefined);
  const { settingsManager, resourceLoader } = await loadResources(pi, run, given.skills, [
    { name: "operad", factory: operad, hidden: true },
    ...(mcp === undefined ? [] : [{ name: "operad-mcp", factory: mcp, hidden: true }]),
  ]);

  const chosen =
    named !== undefined
      ? undefined
      : await signedInModel(input, runtime, {
          saved: sessionManager.buildSessionContext().model,
          own: {
            provider: settingsManager.getDefaultProvider(),
            modelId: settingsManager.getDefaultModel(),
          },
          defaults: () => loadPiDefaultModels(install),
          log: (message) => io.log(message),
        });
  const model = named ?? chosen;

  const { session } = await pi.createAgentSession({
    ...(customTools.length === 0 ? {} : { customTools }),
    cwd: input.cwd,
    agentDir: input.agentDir,
    modelRuntime: runtime,
    resourceLoader,
    sessionManager,
    settingsManager,
    ...(model !== undefined ? { model } : {}),
    ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
  });
  // The MCP extension connects its servers when the session starts.
  if (mcp !== undefined) await session.bindExtensions({ mode: "json" });
  run.sessionFile = session.sessionFile ?? null;
  return { run, session, runtime, model, chosen, killDetached: detachedKiller(install) };
}

/** Why the run failed, or undefined when it did not: the reply, then the compaction it may need. */
async function runTurns(
  run: PiRun,
  turns: PiTurns,
  tally: Tally,
  messages: MidRunMessages,
): Promise<PiFailure | undefined> {
  const { compact } = run.input;
  if (!isCancelled(run) && compact?.only !== true) {
    const problem = await turns.reply(() => messages.promptStarted());
    if (problem !== undefined) return { kind: "prompt", message: problem };
    if (!isCancelled(run) && tally.lastError === undefined && tally.lastStop === "length") {
      await turns.recoverFromLength();
      if (!isCancelled(run) && tally.lastStop === "length") return { kind: "full" };
    }
  }
  if (!isCancelled(run) && compact !== undefined && tally.lastError === undefined) await turns.compactIfDue(compact);
  return isCancelled(run) || tally.lastError === undefined
    ? undefined
    : { kind: "model", message: tally.lastError };
}

/** Runs the turns of an open session and writes its Result. */
async function converse(opened: OpenedRun): Promise<number> {
  const { run, session, model, chosen, killDetached } = opened;
  const { input, io, cancel, hooks } = run;
  // A run told no model says which one it runs with: the one chosen here, or the
  // one pi took from the session or from its own settings.
  const answering =
    input.model === undefined && session.model !== undefined
      ? `${session.model.provider}/${session.model.id}`
      : undefined;
  const tally = new Tally();
  const increments = new Increments(io, hooks.now ?? Date.now, run.secrets);
  const messages = new MidRunMessages(run, session);
  const turns = new PiTurns(run, session, tally, model?.contextWindow);
  const events = new PiEvents({
    run,
    tally,
    increments,
    messages,
    settled: () => {
      if (!run.quiet) {
        messages.refuseUnread();
        session.clearQueue();
      }
      turns.settle();
    },
  });
  session.subscribe((event) => events.take(event));
  io.onMessage?.((text) => messages.send(text));

  const onCancel = (): void => {
    messages.refuseAll();
    session.abortCompaction();
    void session.abort();
    void killDetached();
  };
  cancel.addEventListener("abort", onCancel, { once: true });

  // The session is ready and the prompt is about to go to the model.
  const running = input.model ?? answering;
  io.line({
    type: "session",
    sessionId: session.sessionFile ?? null,
    ...(running === undefined ? {} : { model: running }),
  });

  try {
    const failed = await runTurns(run, turns, tally, messages);
    const stopped = failed === undefined && isCancelled(run);
    if (stopped) {
      await session.abort();
      await killDetached();
    }
    const outcome: PiOutcome = {
      sessionId: session.sessionFile ?? null,
      usage: tally.usage,
      cost: tally.cost,
      said: turns.said,
      compaction: turns.compaction,
      contextUsed: turns.contextUsed,
      contextWindow: model?.contextWindow,
      answering,
      chosen: chosen === undefined ? undefined : `${chosen.provider}/${chosen.id}`,
    };
    const result =
      failed === undefined
        ? endedResult(stopped ? "cancelled" : "done", outcome)
        : failedResult(failed, input, outcome);
    // Text still held back as a possible secret prefix is released before the Result.
    messages.refuseAll();
    increments.release();
    io.line(result);
    return EXIT_CODES[result.result];
  } finally {
    cancel.removeEventListener("abort", onCancel);
    messages.refuseAll();
    session.dispose();
    await settleRuntimeCredentials(opened.runtime);
  }
}

/**
 * Runs one prompt and returns the exit code. `cancel` is the SIGTERM signal;
 * the Result is written before the code is returned.
 */
export async function runWorker(
  input: WorkerInput,
  io: WorkerIo,
  cancel: AbortSignal,
  hooks: WorkerHooks = {},
): Promise<number> {
  let opened: OpenedRun;
  try {
    opened = await openRun(input, io, cancel, hooks);
  } catch (error) {
    if (!(error instanceof CannotRun)) throw error;
    io.line(error.result);
    return EXIT_FAILED;
  }
  return await converse(opened);
}
