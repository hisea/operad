/**
 * The Claude usage reader. It gets the Agent SDK through the shared loader,
 * which is the one place its value is imported; its usage control request is
 * experimental, so the caller sees the answer as an unknown value, and
 * `parseClaudeUsage` says whether it has the shape this plugin knows.
 *
 * The SDK is not shipped with operad. It is loaded only when a reading runs,
 * from this package's own install in a source checkout or from the copy the
 * shared loader downloaded into the home.
 *
 * The session is started the way the claude harness starts one: no prompt, the
 * user's own setting sources left out, no tools, and telemetry and background
 * work off. Nothing is sent to a model; the reading asks one control request
 * and closes the session.
 */

import { isRecord, messageOf } from "../../../platform/support.ts";
import {
  findProgram,
  KILL_GRACE_MS,
  killWindowsTree,
  listEnvCarriers,
  readProcessTable,
  realJobKernel,
  signalRows,
  startWindowsProgram,
  systemClock,
  type Clock,
  type JobKernel,
} from "../../../platform/index.ts";
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import type { SDKUserMessage, SpawnOptions, SpawnedProcess } from "@anthropic-ai/claude-agent-sdk";
import { ensureClaudeSdk, importClaudeSdk } from "../../claude/sdk-install.ts";

export {
  CLAUDE_SDK_INTEGRITY,
  CLAUDE_SDK_PACKAGE,
  CLAUDE_SDK_VERSION,
  checkoutClaudeSdkEntry,
  claudeSdkEntry,
  ensureClaudeSdk,
  homeClaudeSdkDir,
  importClaudeSdk,
  installedClaudeSdkEntry,
  loadClaudeSdk,
  readClaudeSdkFailure,
  type ClaudeSdkModule,
  type ClaudeSdkQuery,
} from "../../claude/sdk-install.ts";

/** Why an ask gave no usage. The word is the reason the row reports. */
export type ClaudeAskFailure = "start" | "sdk" | "timeout" | "answer";

/** An ask that failed, with the kind of failure; it never holds a credential. */
export class ClaudeAskError extends Error {
  constructor(
    readonly kind: ClaudeAskFailure,
    message: string,
  ) {
    super(message);
    this.name = "ClaudeAskError";
  }
}

/** The part of one started session this plugin uses. */
export interface ClaudeSession {
  /** The experimental usage request, `skipBehaviors` set. */
  askUsage(): Promise<unknown>;
  /**
   * Resolves once the claude behind the session has started; a rejection is a
   * start failure, not an answer that could not be read. It resolves with the
   * first-connect answer, which names the account's plan. Absent on a fake.
   */
  started?(): Promise<unknown>;
  /** Ends the session, and ends what it left behind. */
  close(): Promise<void>;
}

/** The file of the SDK that one ask loads, and the claude it starts. */
export interface ClaudeStart {
  readonly sdkEntry: string;
  readonly executable: string;
}

/** The one call that starts a session; a test replaces it with a fake. */
export type ClaudeQuery = (start: ClaudeStart, clock: Clock) => Promise<ClaudeSession>;

/** Resolves the SDK entry file for the home; a test supplies its own. */
export type ClaudeSdkResolver = (home: string | undefined) => Promise<string>;

/** The part of the SDK module this file calls; the rest of its types stay in the SDK. */
interface ClaudeSdk {
  query(params: ClaudeSdkParams): ClaudeSdkSession;
}

/** The part of the SDK's session this file calls. */
interface ClaudeSdkSession {
  usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET(opts: { skipBehaviors: boolean }): Promise<unknown>;
  /** The first-connect answer, which a claude that failed to launch never gives. */
  initializationResult?(): Promise<unknown>;
  close(): void;
}

interface ClaudeSdkParams {
  readonly prompt: AsyncIterable<SDKUserMessage>;
  readonly options: Readonly<Record<string, unknown>>;
}

/** Asks Claude for its plan usage once. Testable: a test replaces this whole call. */
export type ClaudeUsageAsk = (
  command: string,
  timeoutMs: number,
  home: string | undefined,
  clock?: Clock,
) => Promise<unknown>;

/** A prompt that never comes: the session only has to start. */
const NO_PROMPT: AsyncIterable<SDKUserMessage> = {
  [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => undefined) }),
};

/**
 * The variable that marks the claude one reading started. The SDK's close ends
 * the session it holds, but a claude that holds on after that is found here
 * and stopped, so a reading never leaves one behind.
 */
export const CLAUDE_SESSION_MARKER = "OPERAD_USAGE_CLAUDE";

/**
 * The claude harness's isolation variables, so this reading starts no
 * instruction files, auto memory, telemetry, error reports or background work.
 */
const ISOLATION_ENV: Readonly<Record<string, string>> = {
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
  DISABLE_TELEMETRY: "1",
  DISABLE_ERROR_REPORTING: "1",
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
};

/** The program behind a command, as the SDK wants an executable path. */
function executableOf(command: string): string | undefined {
  const found = findProgram(command);
  if (found === undefined) return undefined;
  try {
    return realpathSync(found.path);
  } catch {
    return found.path;
  }
}

/**
 * The plan's name in the first-connect answer, as a person knows it ("Claude
 * Ultra" gives "Ultra": the row says Claude already). Nothing else of the
 * account is read. Undefined when an older claude names none.
 */
function planNameOf(first: unknown): string | undefined {
  if (!isRecord(first) || !isRecord(first.account)) return undefined;
  const type = first.account.subscriptionType;
  if (typeof type !== "string") return undefined;
  const name = type.trim().replace(/^claude(?:\s+|$)/i, "");
  return name.length === 0 ? undefined : name;
}

/** One ask, with the session start given as a value so a test can fake it. */
export function createClaudeAsk(
  start: ClaudeQuery,
  resolveSdk: ClaudeSdkResolver = ensureClaudeSdk,
): ClaudeUsageAsk {
  return async (command, timeoutMs, home, clock = systemClock) => {
    const executable = executableOf(command);
    if (executable === undefined) throw new ClaudeAskError("start", `no \`${command}\` command was found`);
    let sdkEntry: string;
    try {
      sdkEntry = await resolveSdk(home);
    } catch (error) {
      throw new ClaudeAskError("sdk", messageOf(error));
    }
    let session: ClaudeSession;
    try {
      session = await start({ sdkEntry, executable }, clock);
    } catch {
      throw new ClaudeAskError("start", "claude could not be started");
    }
    let timer: unknown;
    const ended = new Promise<never>((_, reject) => {
      timer = clock.setTimeout(() => reject(new ClaudeAskError("timeout", "claude did not answer in time")), timeoutMs);
    });
    try {
      let plan: string | undefined;
      try {
        // The SDK returns its session before the claude it holds is up. Waiting
        // for it tells a launch that failed from an answer that was unreadable.
        plan = planNameOf(await Promise.race([session.started?.() ?? Promise.resolve(), ended]));
      } catch (error) {
        if (error instanceof ClaudeAskError) throw error;
        throw new ClaudeAskError("start", "claude could not be started");
      }
      const answer = await Promise.race([session.askUsage(), ended]);
      // The usage answer's own `subscription_type` is only the kind ("max").
      return plan === undefined || !isRecord(answer) ? answer : { ...answer, subscription_type: plan };
    } catch (error) {
      if (error instanceof ClaudeAskError) throw error;
      throw new ClaudeAskError("answer", "claude's usage answer could not be read");
    } finally {
      if (timer !== undefined) clock.clearTimeout(timer);
      // The reading owns this session: closing it ends the claude it started.
      await session.close().catch(() => undefined);
    }
  };
}

/** Waits until no process carries the marker, or the bound is past. */
async function carriersGone(marker: string, timeoutMs: number, clock: Clock): Promise<boolean> {
  let waited = 0;
  for (;;) {
    if ((await listEnvCarriers(CLAUDE_SESSION_MARKER, marker)).length === 0) return true;
    if (waited >= timeoutMs) return false;
    const step = Math.min(10, timeoutMs - waited);
    await clock.sleep(step);
    waited += step;
  }
}

/** Signals every process that carries the marker; the table names each pid's group. */
async function signalCarriers(marker: string, signal: NodeJS.Signals): Promise<void> {
  const carriers = new Set(await listEnvCarriers(CLAUDE_SESSION_MARKER, marker));
  if (carriers.size === 0) return;
  const rows = (await readProcessTable()).filter((row) => carriers.has(row.pid));
  signalRows(rows, signal);
}

/**
 * Stops what the reading's session left: its own close comes first, then a
 * claude that outlived it is asked to end, and killed after the grace. A
 * process already gone is passed over; a zombie is no process at all.
 */
export async function stopClaudeSession(marker: string, clock: Clock = systemClock): Promise<void> {
  try {
    if ((await listEnvCarriers(CLAUDE_SESSION_MARKER, marker)).length === 0) return;
    await signalCarriers(marker, "SIGTERM");
    if (await carriersGone(marker, KILL_GRACE_MS, clock)) return;
    await signalCarriers(marker, "SIGKILL");
    await carriersGone(marker, KILL_GRACE_MS, clock);
  } catch {
    // The reading has ended; a table that cannot be read leaves the close's own work.
  }
}

/** What a test injects to run the Windows start on another system. */
export interface ClaudeSpawnEnvironment {
  readonly platform?: NodeJS.Platform | undefined;
  readonly jobKernel?: JobKernel | undefined;
  readonly launcherPath?: string | undefined;
  readonly warn?: ((message: string) => void) | undefined;
}

/** What the Windows spawn hands back: the process the SDK drives, and its job's launcher pid. */
export interface ClaudeSpawned {
  readonly process: SpawnedProcess;
  /** The launcher whose job holds the claude; undefined when it did not start. */
  readonly pid: number | undefined;
}

/**
 * The spawn a Windows session starts claude with: the platform's launcher puts
 * it in a job of its own, so the reading ends the whole tree by that job. The
 * marker lookup `stopClaudeSession` uses reads `ps`, which Windows has not.
 */
export function spawnClaudeInJob(
  options: SpawnOptions,
  environment: ClaudeSpawnEnvironment = {},
): ClaudeSpawned {
  const tree = startWindowsProgram({
    program: options.command,
    args: options.args,
    cwd: options.cwd ?? process.cwd(),
    env: options.env ?? process.env,
    ...(environment.jobKernel === undefined ? {} : { kernel: environment.jobKernel }),
    ...(environment.launcherPath === undefined ? {} : { launcherPath: environment.launcherPath }),
    ...(environment.warn === undefined ? {} : { warn: environment.warn }),
  });
  // The launcher is started with all three stdio pipes, so the child is what
  // the SDK's transport expects of a spawned claude.
  return { process: tree.child as SpawnedProcess, pid: tree.child.pid };
}

/** Starts one real session through the Agent SDK's entry file. */
export async function startClaudeSession(
  { sdkEntry, executable }: ClaudeStart,
  environment: ClaudeSpawnEnvironment = {},
  clock: Clock = systemClock,
): Promise<ClaudeSession> {
  const module = await importClaudeSdk(sdkEntry);
  const marker = randomUUID();
  const platform = environment.platform ?? process.platform;
  // The pid of the launcher whose job holds the claude, set by the spawn below.
  let launcher: number | undefined;
  const query = module.query as unknown as ClaudeSdk["query"];
  const session = query({
    prompt: NO_PROMPT,
    options: {
      pathToClaudeCodeExecutable: executable,
      settingSources: [],
      persistSession: false,
      tools: [],
      strictMcpConfig: true,
      env: { ...process.env, ...ISOLATION_ENV, [CLAUDE_SESSION_MARKER]: marker },
      ...(platform === "win32"
        ? {
            spawnClaudeCodeProcess: (options: SpawnOptions): SpawnedProcess => {
              const spawned = spawnClaudeInJob(options, environment);
              launcher = spawned.pid;
              return spawned.process;
            },
          }
        : {}),
    },
  });
  return {
    started: async () => session.initializationResult?.(),
    askUsage: () => session.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }),
    close: async () => {
      session.close();
      if (platform !== "win32") {
        await stopClaudeSession(marker, clock);
        return;
      }
      // The job is the handle: ending it ends the claude and what it started.
      if (launcher !== undefined) killWindowsTree(environment.jobKernel ?? realJobKernel(), launcher, "SIGKILL");
    },
  };
}

/** The real ask, through the user's own Claude Code. */
export const askClaudeUsage: ClaudeUsageAsk = createClaudeAsk((start, clock) =>
  startClaudeSession(start, {}, clock),
);
