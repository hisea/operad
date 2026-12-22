/**
 * The claude child program (ADR 0024 D2 to D8).
 *
 * Reads one JSON object from stdin, runs one prompt through the Agent SDK
 * (which starts the user's own `claude`) and writes one JSON object per line
 * to stdout, the last a Result. `README.md` holds the tables.
 */

import { messageOf } from "../../platform/support.ts";
import { isPassingFailureMessage } from "../failures.ts";
import {
  query,
  type CanUseTool,
  type HookCallback,
  type Options,
  type SDKMessage,
  type SDKUserMessage,
  type SpawnOptions,
  type SpawnedProcess,
} from "@anthropic-ai/claude-agent-sdk";
import {
  firstErrorLine,
  liveAccess,
  messageSummary,
  readProfile,
  REFUSED_IN_LOG,
  summarizeCall,
  type AccessProfile,
} from "../access/index.ts";
import { oneLine } from "../access/base.ts";
import { checkProfile, decideAccess, type CallAnswer, type CallQuestion, type ProfileCheck } from "./access.ts";
import { EXIT_CANCELLED, EXIT_FAILED, EXIT_INVALID_INPUT, type WorkerIo as SharedWorkerIo } from "../worker/io.ts";
import { Increments, maskSecrets, STREAM_GROUP_MS, toolOutputLines } from "../worker/lines.ts";
import { readGivenSkills, type GivenSkill } from "../worker/skills.ts";
import { readImage } from "../worker/images.ts";
import {
  answerFor,
  answerText,
  askQuestions,
  isSkipped,
  type HarnessQuestion,
} from "../worker/question-form.ts";
import { holdsSecretValue } from "../worker/ask-tool.ts";
import {
  findProgram,
  forgetJobTree,
  killWindowsTree,
  realJobKernel,
  startWindowsProgram,
  type JobKernel,
} from "../../platform/index.ts";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawn as spawnProcess } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { findClaude } from "./claude-install.ts";
import {
  claudeContextWindow,
  DEFAULT_BASH_TIMEOUT_SECS,
  type CostQuality,
  type FailureReason,
  type WorkerCompaction,
  type WorkerInput,
  type WorkerLine,
  type WorkerModelError,
  type WorkerResult,
  type WorkerUsage,
} from "./protocol.ts";

export { EXIT_CANCELLED, EXIT_FAILED, EXIT_INVALID_INPUT, STREAM_GROUP_MS };

type StreamKind = "text" | "thinking";

/** The tool claude asks its own questions with. */
export const ASK_QUESTION_TOOL = "AskUserQuestion";

/** The tool claude leaves plan mode with. */
export const EXIT_PLAN_MODE_TOOL = "ExitPlanMode";

/** The id of the one question a plan review is. */
export const PLAN_QUESTION_ID = "plan";

/** The two answers a plan review offers. */
export const PLAN_APPROVE = "Approve";
export const PLAN_REQUEST_CHANGES = "Request changes";

/** The word a plan without a heading is titled with. */
export const PLAN_TITLE = "Plan";

/** The capability that lets an answer say a question was skipped. */
export const UNANSWERED_CAPABILITY = "ask_user_question_unanswered_v1";

/**
 * The questions claude's `AskUserQuestion` asked, in the shape the shared form
 * takes (ADR 0026 D6). Claude always offers the person their own words, so
 * every question allows free text. Undefined when the call is not that shape,
 * and then the access profile judges it as before.
 */
export function claudeQuestions(toolInput: unknown): HarnessQuestion[] | undefined {
  const record = recordOf(toolInput);
  const raw = record?.["questions"];
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const questions: HarnessQuestion[] = [];
  for (const item of raw) {
    const question = recordOf(item);
    const text = question === undefined ? undefined : stringOf(question["question"]);
    if (question === undefined || text === undefined || text.trim().length === 0) return undefined;
    const choices: { label: string; description?: string }[] = [];
    if (Array.isArray(question["options"])) {
      for (const option of question["options"]) {
        const row = recordOf(option);
        const label = row === undefined ? undefined : stringOf(row["label"]);
        if (row === undefined || label === undefined) continue;
        const description = stringOf(row["description"]);
        choices.push({ label, ...(description === undefined ? {} : { description }) });
      }
    }
    const header = stringOf(question["header"]);
    questions.push({
      // Claude keys its answers by the question's own text.
      id: text,
      text,
      ...(header === undefined ? {} : { header }),
      ...(choices.length === 0 ? {} : { choices }),
      ...(question["multiSelect"] === true ? { multiple: true } : {}),
      freeText: true,
    });
  }
  return questions;
}

/** A plan a person reviews before claude leaves plan mode. */
export interface PlanReview {
  readonly title: string;
  readonly text: string;
}

const PLAN_TITLE_LIMIT = 120;

/** The plan's title: its first Markdown heading, else its first line, else "Plan". */
function planTitle(text: string): string {
  for (const raw of text.split(/\r\n|[\r\n\u2028\u2029]/)) {
    const line = raw.trim();
    if (line.length === 0) continue;
    const heading = /^#{1,6}\s+(.+?)\s*#*$/.exec(line);
    const title = (heading?.[1] ?? line).replace(/[*_`]/g, "").trim();
    if (title.length === 0) continue;
    return title.length <= PLAN_TITLE_LIMIT ? title : `${title.slice(0, PLAN_TITLE_LIMIT - 1)}…`;
  }
  return PLAN_TITLE;
}

/** The plan claude's `ExitPlanMode` call carries, when it carries one. */
export function planReview(toolInput: unknown): PlanReview | undefined {
  const record = recordOf(toolInput);
  const text = record === undefined ? undefined : stringOf(record["plan"]);
  if (text === undefined || text.trim().length === 0) return undefined;
  return { title: planTitle(text), text };
}

/** The one-question form a plan review puts to the person (ADR 0026 D6). */
export function planQuestions(review: PlanReview) {
  return askQuestions([
    {
      id: PLAN_QUESTION_ID,
      text: review.title,
      body: review.text,
      choices: [
        { label: PLAN_APPROVE, description: "Leave plan mode and carry out the plan." },
        { label: PLAN_REQUEST_CHANGES, description: "Refuse this plan and end the reply so you can say what to change." },
      ],
    },
  ]);
}

/** Why a background run refuses a tool that would put a question to a person. */
function backgroundQuestionReason(name: string): string {
  return name === EXIT_PLAN_MODE_TOOL
    ? "a task does not ask a person to review a plan"
    : "a task does not ask a person; continue without an answer";
}

/** The tools the server's own MCP server offers this session, from the run's input; none when it was not given. */
function ownToolsOf(input: WorkerInput): readonly string[] {
  return input.mcpServers?.find((server) => server.name === "operad")?.tools ?? [];
}

/**
 * A profile ask that stays a refusal in a task even when auto mode did not
 * engage: read-only writes and MCP rules. Other asks become a question to the
 * person through `canUseTool`.
 */
function backgroundAskRefusal(
  profile: AccessProfile,
  name: string,
  input: Readonly<Record<string, unknown>>,
  cwd: string,
  check: ProfileCheck,
): string | undefined {
  if (check.kind !== "ask") return undefined;
  if (profile.readOnly === true) {
    const alone = checkProfile({ readOnly: true }, name, input, cwd);
    if (alone.kind !== "allow") return alone.reason;
  }
  if (name.startsWith("mcp__")) return check.reason;
  return undefined;
}

/** The question a person is asked about a call that reaches `canUseTool`. */
function backgroundCallQuestion(
  profile: AccessProfile,
  name: string,
  input: Record<string, unknown>,
  cwd: string,
  secrets: readonly string[],
): CallQuestion {
  const shown = summarizeCall(profile, name, input, cwd, { secrets, forQuestion: true });
  const command = stringOf(input["command"]);
  if (command !== undefined) {
    return { kind: "command", value: command, ...(shown === undefined ? {} : { shown }) };
  }
  const path = stringOf(input["file_path"]) ?? stringOf(input["notebook_path"]) ?? stringOf(input["path"]);
  if (path !== undefined) {
    return {
      kind: "path",
      value: path,
      tool: name.toLowerCase(),
      ...(shown === undefined ? {} : { shown }),
    };
  }
  const value = shown ?? name;
  return { kind: "command", value, ...(shown === undefined ? {} : { shown }) };
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function numberOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * The text a tool printed, from the shapes claude's tools return: a string, a
 * text block, Bash's stdout and stderr, a file's content, or a list of names.
 * Undefined when the response holds no output; the program never invents one.
 */
export function toolOutputText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const parts = value
      .map((part) => toolOutputText(part))
      .filter((part): part is string => part !== undefined && part.length > 0);
    return parts.length === 0 ? undefined : parts.join("\n");
  }
  const record = recordOf(value);
  if (record === undefined) return undefined;
  const stdout = stringOf(record["stdout"]);
  const stderr = stringOf(record["stderr"]);
  if (stdout !== undefined || stderr !== undefined) {
    const parts = [stdout ?? "", stderr ?? ""].filter((part) => part.length > 0);
    return parts.length === 0 ? undefined : parts.join("\n");
  }
  for (const key of ["content", "output", "text", "message"]) {
    const text = toolOutputText(record[key]);
    if (text !== undefined) return text;
  }
  const file = recordOf(record["file"]);
  const content = file === undefined ? undefined : stringOf(file["content"]);
  if (content !== undefined) return content;
  const names = record["filenames"];
  if (Array.isArray(names)) {
    const text = names.filter((name): name is string => typeof name === "string").join("\n");
    if (text.length > 0) return text;
  }
  return undefined;
}

/**
 * What the program sets for the `claude` it starts, so that it does not
 * remember, read project instruction files, report or phone home on its own.
 * `docs/research/2026-11-07-claude-isolation-env.md` lists which names the
 * installed Claude Code reads.
 */
export const ISOLATION_ENV: Readonly<Record<string, string>> = {
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
  DISABLE_TELEMETRY: "1",
  DISABLE_ERROR_REPORTING: "1",
  // A run is one foreground turn: nothing may move to the background, where
  // the turn would end and claude would go on by itself later.
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
};

/**
 * The isolation variables that keep instruction files and auto memory off.
 * A bot that uses the owner's own agent settings leaves these out; telemetry,
 * error reporting and background tasks stay off.
 */
export const INSTRUCTION_ISOLATION_ENV: readonly string[] = [
  "CLAUDE_CODE_DISABLE_AUTO_MEMORY",
  "CLAUDE_CODE_DISABLE_CLAUDE_MDS",
];

/** The setting sources a bot that uses the owner's own agent settings loads. */
export const OWN_SETTING_SOURCES = ["user", "project", "local"] as const;

/**
 * Tools that only schedule or wait for work outside the turn. They are off, so
 * the model cannot end its turn waiting for something that would continue it.
 * Names are those of `BUILTIN_TOOL_NAMES` in the SDK (0.3.319).
 */
export const DISALLOWED_TOOLS: readonly string[] = [
  "Monitor",
  "ScheduleWakeup",
  "CronCreate",
  "CronDelete",
  "CronList",
  "TaskStop",
];

/** The name the temporary plugin mounts operad's skills under. */
export const SKILLS_PLUGIN = "operad-skills";

interface SkillPlugin {
  readonly dir: string;
  readonly names: readonly string[];
}

/**
 * The SDK's `skills` option filters skills it discovered; it cannot add a
 * directory. A local plugin can, so the given skill directories are mounted
 * as links in a plugin under the worker's own temporary directory. Nothing is
 * written into a skill directory or the repository, and the whole temporary
 * plugin is removed when the run ends.
 */
function buildSkillPlugin(skills: readonly GivenSkill[]): SkillPlugin {
  const dir = mkdtempSync(join(tmpdir(), "operad-claude-skills-"));
  try {
    mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
    mkdirSync(join(dir, "skills"), { recursive: true });
    writeFileSync(
      join(dir, ".claude-plugin", "plugin.json"),
      `${JSON.stringify({ name: SKILLS_PLUGIN, version: "0.1.0", skills: ["./skills"] }, null, 2)}\n`,
    );
    for (const skill of skills) {
      symlinkSync(skill.path, join(dir, "skills", skill.name), "dir");
    }
    return { dir, names: skills.map((skill) => skill.name) };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

/** Where the program writes. Lines are written whole, in order. */
export type WorkerIo = SharedWorkerIo<WorkerLine>;

export interface WorkerHooks {
  /** Replaces the process the SDK starts; the tests use it for a fake `claude`. */
  spawnClaudeCodeProcess?: Options["spawnClaudeCodeProcess"];
  /** Replaces the Agent SDK query call; the tests use it to see the options. */
  query?: typeof query;
  /** The clock for tool call times, in epoch milliseconds; the tests inject one. */
  now?: () => number;
  /** The environment the started `claude` inherits; the process's own when absent. */
  env?: Readonly<Record<string, string | undefined>>;
}

function failure(reason: FailureReason, message: string): WorkerResult {
  return {
    type: "result",
    result: "failed",
    sessionId: null,
    usage: {},
    cost: null,
    finalMessage: null,
    model: null,
    reason,
    message,
    ...(reason === "model_error" && isPassingFailureMessage(message) ? { retryable: true as const } : {}),
  };
}

function finite(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * What claude's saved cost state says a session had spent before this turn, in
 * micros. Claude's `total_cost_usd` in a resumed run includes every earlier
 * turn, so the worker subtracts this to report only the turn it ran.
 */
function savedSessionCostMicros(configDir: string, sessionId: string): number | undefined {
  const projects = join(configDir, "projects");
  let dirs: readonly string[];
  try {
    dirs = readdirSync(projects);
  } catch {
    return undefined;
  }
  for (const dir of dirs) {
    let text: string;
    try {
      text = readFileSync(join(projects, dir, `${sessionId}.jsonl`), "utf8");
    } catch {
      continue;
    }
    let total: number | undefined;
    for (const line of text.split("\n")) {
      if (!line.includes('"cost-state"')) continue;
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        continue;
      }
      const state = recordOf(value);
      if (state === undefined || state["type"] !== "cost-state") continue;
      const cost = numberOf(state["totalCostUSD"]);
      if (cost !== undefined) total = cost;
    }
    if (total !== undefined) return Math.round(total * 1e6);
  }
  return undefined;
}

function usageOf(value: unknown): Required<WorkerUsage> {
  const read = (key: string): number =>
    typeof value === "object" && value !== null ? finite(Reflect.get(value, key)) : 0;
  return {
    input: read("input_tokens"),
    output: read("output_tokens"),
    cache_read: read("cache_read_input_tokens"),
    cache_write: read("cache_creation_input_tokens"),
  };
}

function isSessionMissing(text: string): boolean {
  return /no conversation found/i.test(text);
}

/** What claude itself says about a turn that ended without text and without a model call. */
function noAnswerReason(
  final: { readonly subtype: string; readonly local_command?: string },
  errors: readonly string[],
): string {
  const parts = [`the agent reported ${final.subtype}`];
  if (errors.length > 0) parts.push(`errors: ${errors.join("; ")}`);
  const command = typeof final.local_command === "string" ? final.local_command.trim() : "";
  if (command.length > 0) parts.push(`it ran the local command ${command}`);
  return parts.join("; ");
}

/**
 * Runs one prompt and returns the exit code. `cancel` is the SIGTERM signal;
 * the Result is written before the code is returned.
 */
/** One reply's state while the session's message loop writes its lines. */
interface Turn {
  readonly input: WorkerInput;
  readonly io: WorkerIo;
  readonly cancel: AbortSignal;
  cancelled: boolean;
  readonly increments: Increments;
  readonly streamBlocks: Map<number, { readonly kind: StreamKind; text: string }>;
  readonly open: Map<string, { readonly name: string; readonly startedAt: number }>;
  /** Tool calls the PreToolUse hook allowed by spending a one-time grant. */
  readonly hookAllowed: Set<string>;
  /** Tool calls the PreToolUse hook refused because a one-time grant was not used. */
  readonly hookGrantRefused: Map<string, string>;
  readonly profile: AccessProfile;
  final: Extract<SDKMessage, { type: "result" }> | undefined;
  lastUsage: Required<WorkerUsage> | undefined;
  partialUsage: WorkerUsage;
  modelError: WorkerModelError | undefined;
  /** The last compaction claude reported in the turn (its compact_boundary). */
  compaction: WorkerCompaction | undefined;
  thrown: string | undefined;
  /** Whether the run's own last message says claude could not authenticate. */
  signedOut: boolean;
  continued: boolean;
  /** Messages given to claude that it has not said it started on, by their uuid. */
  readonly unread: Map<string, (taken: boolean) => void>;
  /** Messages that were still unread when the result came. */
  readonly late: Set<string>;
  /** Resolves once claude has said what it supports, or the turn ended first. */
  readonly ready: Promise<void>;
  readonly resolveReady: () => void;
  settled: boolean;
  readonly done: Promise<void>;
  readonly resolveDone: () => void;
}

/** What a failed run adds when claude could not authenticate. */
function signInOf(turn: Turn): { readonly signInCommand?: string } {
  return turn.signedOut ? { signInCommand: "claude auth login" } : {};
}

function newTurn(input: WorkerInput, io: WorkerIo, cancel: AbortSignal, increments: Increments): Turn {
  let resolveDone: () => void = () => {};
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  let resolveReady: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });
  return {
    unread: new Map(),
    late: new Set(),
    ready,
    resolveReady,
    input,
    io,
    cancel,
    cancelled: cancel.aborted,
    increments,
    streamBlocks: new Map(),
    open: new Map(),
    hookAllowed: new Set(),
    hookGrantRefused: new Map(),
    profile: (() => {
      const read = readProfile(input.access ?? {});
      return read.ok ? read.profile : {};
    })(),
    final: undefined,
    lastUsage: undefined,
    partialUsage: {},
    modelError: undefined,
    compaction: undefined,
    thrown: undefined,
    signedOut: false,
    continued: false,
    settled: false,
    done,
    resolveDone,
  };
}

/** Whether claude must take the text as written instead of dispatching it as its own command. */
function leadingSlash(text: string): boolean {
  return text.trimStart().startsWith("/");
}

function clientComposed(text: string): { readonly client_composed?: true } {
  return leadingSlash(text) ? { client_composed: true } : {};
}

function userMessage(text: string): SDKUserMessage {
  return {
    type: "user" as const,
    message: { role: "user" as const, content: text },
    parent_tool_use_id: null,
    ...clientComposed(text),
  };
}

async function userMessageWithImages(input: WorkerInput): Promise<SDKUserMessage> {
  const blocks = await Promise.all((input.images ?? []).map((image) => readImage(image)));
  return {
    type: "user" as const,
    message: {
      role: "user" as const,
      content: [
        { type: "text" as const, text: input.prompt },
        ...blocks.map((block) => ({
          type: "image" as const,
          source: { type: "base64" as const, media_type: block.mediaType, data: block.data },
        })),
      ],
    },
    parent_tool_use_id: null,
    ...clientComposed(input.prompt),
  };
}

/** What a test injects to run the Windows path on another system. */
export interface SpawnWatchedEnvironment {
  readonly platform?: NodeJS.Platform | undefined;
  readonly jobKernel?: JobKernel | undefined;
  readonly launcherPath?: string | undefined;
  readonly warn?: ((message: string) => void) | undefined;
}

/** A reported permission mode for a log line, without control characters and capped. */
function reportedMode(mode: unknown): string {
  if (typeof mode !== "string" || mode.length === 0) return "no mode";
  return mode.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").slice(0, 40);
}

/**
 * Starts claude in a job of its own through the launcher, and closes the job
 * when claude exits. A kill asked of the process ends the job, so claude and
 * everything it started goes; a worker that dies closes the handle with it.
 */
function spawnWatchedWindows(options: SpawnOptions, environment: SpawnWatchedEnvironment): SpawnedProcess {
  const kernel = environment.jobKernel ?? realJobKernel();
  const found = findProgram(options.command, {
    platform: "win32",
    path: process.env.PATH ?? "",
    cwd: options.cwd ?? process.cwd(),
  });
  const program = found?.argv[0] ?? options.command;
  const args = found === undefined ? options.args : [...found.argv.slice(1), ...options.args];
  const tree = startWindowsProgram({
    program,
    args,
    cwd: options.cwd ?? process.cwd(),
    env: options.env as NodeJS.ProcessEnv,
    kernel,
    launcherPath: environment.launcherPath,
    warn: environment.warn,
  });
  const child = tree.child;
  const pid = child.pid;
  let jobOpen = tree.job !== undefined;
  const closeJob = (): void => {
    if (jobOpen && tree.job !== undefined) {
      jobOpen = false;
      kernel.close(tree.job);
    }
    if (pid !== undefined) forgetJobTree(pid);
  };
  child.once("exit", closeJob);
  child.once("close", closeJob);
  const kill = child.kill.bind(child);
  child.kill = (signal?: NodeJS.Signals | number): boolean => {
    if (pid === undefined || tree.job === undefined) {
      const ended = kill(signal);
      closeJob();
      return ended;
    }
    jobOpen = false;
    return killWindowsTree(kernel, pid, "SIGKILL");
  };
  // The launcher is started with all three stdin, stdout and stderr pipes.
  return child as SpawnedProcess;
}

/**
 * Starts claude in a process group of its own with a helper that watches this
 * worker. A worker killed with no chance to clean up (SIGKILL) still leaves no
 * `claude` behind: the helper sees its parent gone and kills the group. Without
 * this, only a graceful close would end claude. On Windows the group is a job
 * the launcher joins first (ADR 0041 D6).
 */
export function spawnWatched(
  options: SpawnOptions,
  environment: SpawnWatchedEnvironment = {},
): SpawnedProcess {
  if ((environment.platform ?? process.platform) === "win32") {
    return spawnWatchedWindows(options, environment);
  }
  const script = [
    "parent=$1",
    "shift",
    '( while kill -0 "$parent" 2>/dev/null && kill -0 $$ 2>/dev/null; do sleep 1; done; kill -KILL -$$ ) >/dev/null 2>&1 &',
    'exec "$@"',
  ].join("\n");
  return spawnProcess(
    "sh",
    ["-c", script, "operad-claude", String(process.pid), options.command, ...options.args],
    {
      cwd: options.cwd,
      env: options.env as NodeJS.ProcessEnv,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
}

/** The capability of a claude that says when it starts on a message it was given. */
const MESSAGE_LIFECYCLE = "msg_lifecycle_v1";

/** The turn can read no more messages. */
function turnOver(turn: Turn): boolean {
  return turn.cancelled || turn.settled || turn.final !== undefined;
}

/** Answers one message still unread. */
function answerMessage(turn: Turn, uuid: string, taken: boolean): void {
  turn.unread.get(uuid)?.(taken);
  turn.unread.delete(uuid);
}

/** The turn is over: what claude has not started on was not taken. */
function refuseUnread(turn: Turn): void {
  for (const uuid of [...turn.unread.keys()]) answerMessage(turn, uuid, false);
  turn.resolveReady();
}

/** One claude session with its query stream and event stream. */
class ClaudeSession {
  private readonly controller = new AbortController();
  private readonly now: () => number;
  private readonly hooks: WorkerHooks;
  private readonly secrets: readonly string[];
  private readonly given: ReturnType<typeof readGivenSkills>;
  private readonly skillPlugin: SkillPlugin | undefined;
  private readonly sessionSkillNote: string | undefined;
  private readonly stderrTail: string[] = [];
  private readonly seenMessages = new Set<string>();
  private readonly options: Options;
  private session: ReturnType<typeof query> | undefined;
  private account: Promise<{ subscriptionType?: string } | undefined> | undefined;
  private reading: Promise<void> | undefined;
  private turn: Turn | undefined;
  private sessionId: string | null = null;
  /** The session's cumulative cost before this turn, in micros. */
  private costBaseMicros = 0;
  /** False when a resumed session's saved cost is unknown, so cumulative totals cannot be split. */
  private costBaseKnown = true;
  private initLine:
    | {
        readonly claudeVersion: string;
        readonly apiKeySource: string;
        readonly model: string;
        readonly sessionId?: string | null;
      }
    | undefined;
  /** What this claude said it supports, from the init line's capabilities. */
  private capabilities = new Set<string>();
  /** The mode a task's claude reported in its first init; undefined until then. */
  private taskMode: "auto" | "default" | "other" | undefined;
  private started = false;
  private queryEnded = false;
  private closed = false;
  private broken: string | undefined;

  constructor(
    private readonly initial: WorkerInput,
    private readonly firstIo: WorkerIo,
    private readonly firstCancel: AbortSignal,
    hooks: WorkerHooks,
  ) {
    this.hooks = hooks;
    this.now = hooks.now ?? Date.now;
    this.secrets = initial.secretValues ?? [];
    this.given = readGivenSkills(initial.skills ?? []);
    this.skillPlugin = this.given.skills.length === 0 ? undefined : buildSkillPlugin(this.given.skills);
    this.sessionSkillNote =
      this.skillPlugin === undefined ? undefined : `skills: ${this.skillPlugin.names.join(", ")}`;

    for (const skip of this.given.skipped) {
      const text = `skill ${skip.path}: ${skip.reason}`;
      firstIo.log(text);
      firstIo.line({ type: "log", text });
    }

    const childEnv: Record<string, string | undefined> = {
      ...(hooks.env ?? process.env),
      ...ISOLATION_ENV,
      BASH_DEFAULT_TIMEOUT_MS: String((initial.bashTimeoutSecs ?? DEFAULT_BASH_TIMEOUT_SECS) * 1000),
      BASH_MAX_TIMEOUT_MS: String((initial.bashTimeoutSecs ?? DEFAULT_BASH_TIMEOUT_SECS) * 1000),
    };
    if (initial.useOwnSettings === true) {
      // Instruction files and auto memory are the owner's own; telemetry, error
      // reporting and background tasks stay off.
      for (const name of INSTRUCTION_ISOLATION_ENV) delete childEnv[name];
    }
    const initialProfile = readProfile(initial.access ?? {});
    const background = initialProfile.ok && initialProfile.profile.background === true;
    this.options = {
      cwd: initial.cwd,
      pathToClaudeCodeExecutable: this.executable(initial),
      settingSources: initial.useOwnSettings === true ? [...OWN_SETTING_SOURCES] : [],
      // A task runs with nobody there to answer a question: auto mode lets
      // claude's classifier approve safe calls; a chat keeps default mode.
      permissionMode: background ? "auto" : "default",
      permissionPrompts: "host",
      includePartialMessages: true,
      systemPrompt: { type: "preset", preset: "claude_code" },
      canUseTool: this.canUseTool,
      abortController: this.controller,
      disallowedTools: [...DISALLOWED_TOOLS],
      ...(this.skillPlugin === undefined
        ? {}
        : {
            plugins: [{ type: "local" as const, path: this.skillPlugin.dir }],
            // The switch keeps operad's skills and adds the owner's own; a name
            // both sides define is operad's because its plugin is the one mounted
            // here. With the switch off, only the skills mounted above load.
            skills:
              initial.useOwnSettings === true
                ? "all"
                : this.skillPlugin.names.map((name) => `${SKILLS_PLUGIN}:${name}`),
          }),
      // claude hands its own environment to a stdio server, so the names in
      // `envVars` reach it from there (workerEnvironment keeps them).
      ...(initial.mcpServers === undefined
        ? {}
        : {
            mcpServers: Object.fromEntries(
              initial.mcpServers.map((server) => [
                server.name,
                {
                  type: "stdio" as const,
                  command: server.command,
                  args: [...server.args],
                  ...(server.env === undefined ? {} : { env: { ...server.env } }),
                },
              ]),
            ),
          }),
      env: childEnv,
      hooks: {
        // Where operad judges the call in the hook, a failed check must block
        // the call rather than let it run. A plain chat keeps its behaviour.
        PreToolUse: [{
          hooks: [this.toolHook("start")],
          ...(background || initial.useOwnSettings === true ? { onFailure: "block" as const } : {}),
        }],
        PostToolUse: [{ hooks: [this.toolHook("end")] }],
        PostToolUseFailure: [{ hooks: [this.toolHook("failed")] }],
      },
      stderr: (data) => {
        const io = this.turn?.io ?? this.firstIo;
        io.log(data.trimEnd());
        for (const text of data.split("\n")) if (text.trim().length > 0) this.stderrTail.push(text.trim());
        if (this.stderrTail.length > 5) this.stderrTail.splice(0, this.stderrTail.length - 5);
      },
      ...(initial.resumeSession !== undefined ? { resume: initial.resumeSession } : {}),
      ...(initial.model !== undefined ? { model: initial.model } : {}),
      ...(initial.effort !== undefined ? { effort: initial.effort } : {}),
      ...(initial.maxTurns !== undefined ? { maxTurns: initial.maxTurns } : {}),
      ...(initial.budgetUsd !== undefined ? { maxBudgetUsd: initial.budgetUsd } : {}),
      spawnClaudeCodeProcess: hooks.spawnClaudeCodeProcess ?? spawnWatched,
    };
  }

  /** Where claude keeps sessions: `CLAUDE_CONFIG_DIR`, else `~/.claude`. */
  private sessionCostBefore(sessionId: string): number | undefined {
    const env = this.options.env ?? {};
    const explicit = env["CLAUDE_CONFIG_DIR"];
    const home = env["HOME"] ?? env["USERPROFILE"];
    const configDir =
      explicit !== undefined && explicit.length > 0
        ? explicit
        : join(home !== undefined && home.length > 0 ? home : homedir(), ".claude");
    return savedSessionCostMicros(configDir, sessionId);
  }

  /** The user's own claude, found at start unless a test supplies the spawn. */
  private executable(input: WorkerInput): string {
    if (this.hooks.spawnClaudeCodeProcess !== undefined) return "claude";
    return findClaude(input.command);
  }

  /** Runs the one prompt of this session; the query starts here. */
  async first(): Promise<number> {
    return this.runTurn(this.initial, this.firstIo, this.firstCancel);
  }

  private async runTurn(input: WorkerInput, io: WorkerIo, cancel: AbortSignal): Promise<number> {
    if (this.closed || this.broken !== undefined) {
      const message = this.broken ?? "the session is closed";
      io.line(failure("model_error", message));
      return EXIT_FAILED;
    }
    const turn = newTurn(
      input,
      io,
      cancel,
      new Increments(io, this.now, this.secrets, { firstImmediately: false }),
    );
    this.turn = turn;
    // A new session starts at zero; a resumed one carries what its transcript
    // already saved, which its first result reports again as a cumulative total.
    const saved = input.resumeSession === undefined ? 0 : this.sessionCostBefore(input.resumeSession);
    this.costBaseKnown = saved !== undefined;
    this.costBaseMicros = saved ?? 0;
    const onCancel = (): void => {
      turn.cancelled = true;
      refuseUnread(turn);
      this.removeSkillPlugin();
      this.controller.abort();
    };
    cancel.addEventListener("abort", onCancel, { once: true });
    if (cancel.aborted) onCancel();

    this.started = true;
    try {
      this.session = (this.hooks.query ?? query)({
        prompt:
          (input.images ?? []).length === 0 && !leadingSlash(input.prompt)
            ? input.prompt
            : (async function* () {
                yield await userMessageWithImages(input);
              })(),
        options: this.options,
      });
    } catch (error) {
      turn.cancel.removeEventListener("abort", onCancel);
      this.removeSkillPlugin();
      io.line(failure("model_error", messageOf(error)));
      return EXIT_FAILED;
    }
    io.onMessage?.((text) => this.give(turn, text));
    this.account = this.session.initializationResult().then(
      (init) => init.account,
      () => undefined,
    );
    this.reading = this.readLoop();

    await this.reading;
    turn.cancel.removeEventListener("abort", onCancel);

    const outcome = await this.resultOf(turn);
    turn.io.line(outcome.line);
    this.close();
    return outcome.code;
  }

  /**
   * Gives claude a message for the running turn; true once claude says it
   * started on it. `streamInput` is no answer: it writes the message and then
   * resolves only when the run has ended.
   */
  private async give(turn: Turn, text: string): Promise<boolean> {
    // Before the init line claude has said nothing about what it supports.
    await turn.ready;
    const session = this.session;
    // A claude that cannot say it read a message is not given one: it waits for the next turn.
    if (session === undefined || turnOver(turn) || !this.capabilities.has(MESSAGE_LIFECYCLE)) return false;
    const uuid = crypto.randomUUID();
    const answer = new Promise<boolean>((resolve) => {
      turn.unread.set(uuid, resolve);
    });
    const next = (async function* () {
      yield { ...userMessage(text), priority: "next" as const, uuid };
    })();
    session.streamInput(next).catch((error: unknown) => {
      turn.io.log(`a message to claude was not delivered: ${messageOf(error)}`);
      answerMessage(turn, uuid, false);
    });
    return answer;
  }

  /** Reads what claude says it did with a message it was given. */
  private messageState(turn: Turn, frame: object): "stop" | undefined {
    const uuid: unknown = Reflect.get(frame, "command_uuid");
    const state: unknown = Reflect.get(frame, "state");
    if (typeof uuid !== "string") return undefined;
    if (state === "cancelled") answerMessage(turn, uuid, false);
    if (state !== "started" && state !== "completed") return undefined;
    if (turn.late.has(uuid)) {
      // claude starts a turn of its own for it, after the result: the reply is complete without it.
      turn.io.log("claude started on a message after its result; stopping");
      return "stop";
    }
    answerMessage(turn, uuid, true);
    return undefined;
  }

  private resolve(turn: Turn): void {
    if (turn.settled) return;
    turn.settled = true;
    refuseUnread(turn);
    turn.resolveDone();
  }

  private handleMessage(message: SDKMessage): "stop" | undefined {
    const turn = this.turn;
    if (turn === undefined) {
      if (message.type === "system" && message.subtype === "init") {
        this.broken = "claude started a second session while no reply was running";
        this.firstIo.log(`${this.broken}; stopping`);
      }
      return undefined;
    }
    if ("session_id" in message && typeof message.session_id === "string") this.sessionId = message.session_id;
    // Not one of the SDK's message types, though claude writes it and the SDK hands it on.
    const frame: object = message;
    if (Reflect.get(frame, "type") === "command_lifecycle") return this.messageState(turn, frame);
    switch (message.type) {
      case "system":
        if (message.subtype === "api_retry") {
          turn.io.line({
            type: "retry_start",
            attempt: message.attempt,
            maxAttempts: message.max_retries,
            delayMs: message.retry_delay_ms,
            reason: `the model request failed: ${message.error}${message.error_status === null ? "" : ` (HTTP ${message.error_status})`}`,
          });
          break;
        }
        if (message.subtype === "init" && turn.final !== undefined) {
          turn.io.log("a second session started after the result; stopping");
          turn.continued = true;
          return "stop";
        }
        if (message.subtype === "compact_boundary") {
          // claude compacted on its own, inside the turn (ADR 0002 D12): the
          // chat gives the bot its memory again on its next turn.
          const meta = message.compact_metadata;
          turn.compaction = {
            reason: meta.trigger === "auto" ? "threshold" : "manual",
            before: meta.pre_tokens,
            ...(meta.post_tokens === undefined ? {} : { after: meta.post_tokens }),
            flushed: false,
          };
          break;
        }
        if (message.subtype === "status") {
          if (message.compact_result === "failed") {
            turn.io.log(`claude could not compact the session: ${message.compact_error ?? "no reason given"}`);
          }
          if (liveAccess(turn.profile).background === true) {
            this.followReportedMode(turn, message.permissionMode);
          }
          break;
        }
        if (message.subtype === "init") {
          if (liveAccess(turn.profile).background === true) {
            if (this.taskMode === undefined) {
              const reported = reportedMode(message.permissionMode);
              if (message.permissionMode === "auto") {
                this.taskMode = "auto";
              } else if (message.permissionMode === "default") {
                this.taskMode = "default";
                const reason = oneLine(
                  `claude reported ${reported} instead of auto mode; the task will ask the person when a call needs an answer`,
                );
                turn.io.log(reason);
                turn.io.line({ type: "log", text: reason });
              } else {
                this.taskMode = "other";
                const reason = oneLine(
                  `claude reported ${reported} instead of auto mode; the task refuses calls that need an answer`,
                );
                turn.io.log(reason);
                turn.io.line({ type: "log", text: reason });
              }
            } else {
              this.followReportedMode(turn, message.permissionMode);
            }
          }
          turn.io.log(`claude ${message.claude_code_version}`);
          this.capabilities = new Set(message.capabilities ?? []);
          turn.resolveReady();
          if (this.sessionSkillNote !== undefined) {
            turn.io.log(this.sessionSkillNote);
            turn.io.line({ type: "log", text: this.sessionSkillNote });
          }
          const line = {
            claudeVersion: message.claude_code_version,
            apiKeySource: message.apiKeySource,
            model: message.model,
            sessionId: this.sessionId,
          };
          this.initLine = line;
          turn.io.line({ type: "session", ...line });
        }
        break;
      case "stream_event":
        this.streamEvent(turn, message.event);
        break;
      case "assistant": {
        // A subagent's error is not the run's.
        const refused = !message.parent_tool_use_id && message.error === "authentication_failed";
        if (!message.parent_tool_use_id) turn.signedOut = refused;
        turn.increments.flush("text", true);
        turn.increments.flush("thinking", true);
        const texts: string[] = [];
        for (const block of message.message.content) {
          // A refused message's text is claude's own `Please run /login`, not
          // a reply; the failed result still carries it.
          if (block.type === "text") {
            if (!refused) texts.push(block.text);
          }
          else if (block.type === "thinking") this.writeEnd(turn, "thinking", block.thinking);
        }
        turn.increments.endText(texts.join(""));

        const id = message.message.id;
        if (this.seenMessages.has(id)) break;
        this.seenMessages.add(id);
        const counts = usageOf(message.message.usage);
        turn.lastUsage = counts;
        turn.partialUsage = {
          input: (turn.partialUsage.input ?? 0) + counts.input,
          output: (turn.partialUsage.output ?? 0) + counts.output,
          cache_read: (turn.partialUsage.cache_read ?? 0) + counts.cache_read,
          cache_write: (turn.partialUsage.cache_write ?? 0) + counts.cache_write,
        };
        const said = refused
          ? undefined
          : messageSummary(message.message.content.map((block) => (block.type === "text" ? block.text : "")).join(" "));
        turn.io.line({
          type: "message_end",
          role: "assistant",
          ...(said === undefined ? {} : { text: said }),
          stopReason: message.message.stop_reason,
          usage: counts,
          cost: null,
        });
        break;
      }
      case "rate_limit_event": {
        const info = message.rate_limit_info;
        const rateLimitType = info.rateLimitType ?? null;
        const resetsAt = info.resetsAt ?? null;
        this.writeLine(turn, { type: "rate_limit", status: info.status, rateLimitType, resetsAt });
        if (info.status === "rejected") {
          turn.modelError = {
            kind: "usage_limit",
            message: `usage limit reached${rateLimitType === null ? "" : ` (${rateLimitType})`}`,
            rateLimitType,
            resetsAt,
            retry_after_secs:
              resetsAt === null
                ? null
                : Math.max(0, Math.ceil(resetsAt - Date.now() / 1000)),
            reported_at: resetsAt === null ? null : Date.now(),
          };
        }
        break;
      }
      case "result":
        turn.final = message;
        for (const uuid of turn.unread.keys()) turn.late.add(uuid);
        refuseUnread(turn);
        break;
      default:
        break;
    }
    return undefined;
  }

  private async readLoop(): Promise<void> {
    try {
      reading: for (;;) {
        const session = this.session;
        if (session === undefined) break;
        for await (const message of session) {
          if (this.handleMessage(message) === "stop") break reading;
        }
        break;
      }
    } catch (error) {
      const turn = this.turn;
      if (turn !== undefined && !turn.cancelled) {
        turn.thrown = messageOf(error);
        if (this.stderrTail.length > 0) turn.thrown = `${turn.thrown}\n${this.stderrTail.join("\n")}`;
      }
    } finally {
      this.queryEnded = true;
      if (this.turn !== undefined) this.resolve(this.turn);
    }
  }

  private async resultOf(turn: Turn): Promise<{ readonly line: WorkerResult; readonly code: number }> {
    turn.increments.release();
    if (turn.cancelled) {
      return {
        line: {
          type: "result",
          result: "cancelled",
          sessionId: this.sessionId,
          usage: turn.partialUsage,
          cost: null,
          finalMessage: null,
          model: null,
          // A compaction claude reported before the stop still happened: the next turn gets the memory again.
          ...(turn.compaction === undefined ? {} : { compaction: turn.compaction }),
        },
        code: EXIT_CANCELLED,
      };
    }
    if (turn.final === undefined) {
      const message = turn.thrown ?? "claude ended without a result";
      return {
        line: {
          ...failure(isSessionMissing(message) ? "session_missing" : "model_error", message),
          ...signInOf(turn),
          sessionId: this.sessionId,
          ...(turn.compaction === undefined ? {} : { compaction: turn.compaction }),
        },
        code: EXIT_FAILED,
      };
    }
    const info = await this.account;
    const quality: CostQuality =
      info?.subscriptionType !== undefined && info.subscriptionType.length > 0 ? "estimated" : "exact";
    const final = turn.final;
    const counts = usageOf(final.usage);
    const text = "result" in final && typeof final.result === "string" ? final.result : null;
    const names = Object.keys(final.modelUsage ?? {});
    const hasModel = names.length > 0;
    const totalMicros = Math.round(finite(final.total_cost_usd) * 1e6);
    // A successful result after a /clear starts its running total again. A
    // failed result below the saved total is a startup or crash result with
    // zeroed values, so the saved total stays the base for the next turn.
    const cleared = this.costBaseKnown && totalMicros < this.costBaseMicros && final.subtype === "success" && !final.is_error;
    // A resumed session whose transcript saved no cost cannot say which part of
    // its cumulative total is this turn's: the turn reports no cost, and its
    // total becomes the base for the turns after it.
    const turnMicros = this.costBaseKnown
      ? cleared
        ? totalMicros
        : Math.max(0, totalMicros - this.costBaseMicros)
      : undefined;
    if (this.costBaseKnown) {
      if (totalMicros >= this.costBaseMicros || cleared) this.costBaseMicros = totalMicros;
    } else if ((final.subtype === "success" && !final.is_error) || totalMicros > 0) {
      this.costBaseMicros = totalMicros;
      this.costBaseKnown = true;
    }
    const window = claudeContextWindow(final.modelUsage, [this.initLine?.model, turn.input.model]);
    const context =
      turn.lastUsage === undefined
        ? undefined
        : {
            used:
              turn.lastUsage.input +
              turn.lastUsage.cache_read +
              turn.lastUsage.cache_write,
            ...(window === undefined ? {} : { window }),
          };
    const base = {
      type: "result" as const,
      sessionId: final.session_id,
      usage: counts,
      cost: hasModel && turnMicros !== undefined ? { micros: turnMicros, quality } : null,
      finalMessage: text,
      model: names[0] ?? null,
      ...(context === undefined ? {} : { context }),
      ...(turn.compaction === undefined ? {} : { compaction: turn.compaction }),
    };
    if (turn.continued) {
      return {
        line: {
          ...base,
          result: "failed",
          reason: "model_error",
          message:
            "claude went on after its result: a second session started by itself (something it ran in the background finished); a run is one turn",
        },
        code: EXIT_FAILED,
      };
    }
    const errors =
      "errors" in final && Array.isArray(final.errors)
        ? final.errors.filter((e): e is string => typeof e === "string")
        : [];
    if (final.subtype === "success" && !final.is_error) {
      // A reply with no text and no usage never reached the model, as a local
      // command does. The reason is kept for the chat's failure line.
      const emptyText = text === null || text.trim().length === 0;
      const noUsage =
        !hasModel &&
        counts.input === 0 &&
        counts.output === 0 &&
        counts.cache_read === 0 &&
        counts.cache_write === 0 &&
        turnMicros === 0;
      const reason = emptyText && noUsage ? noAnswerReason(final, errors) : undefined;
      return {
        line: { ...base, result: "done", ...(reason === undefined ? {} : { message: reason }) },
        code: 0,
      };
    }
    const message =
      turn.modelError?.message ??
      (errors.length > 0
        ? errors.join("; ")
        : text !== null && text.length > 0
          ? text
          : `claude stopped: ${final.subtype}`);
    const reason: FailureReason = isSessionMissing(message) ? "session_missing" : "model_error";
    const retryable =
      reason === "model_error" &&
      !turn.signedOut &&
      turn.modelError?.kind !== "usage_limit" &&
      isPassingFailureMessage(message);
    return {
      line: {
        ...base,
        result: "failed",
        reason,
        message,
        ...(retryable ? { retryable: true } : {}),
        ...(turn.modelError !== undefined ? { modelError: turn.modelError } : {}),
        ...signInOf(turn),
      },
      code: EXIT_FAILED,
    };
  }

  private writeLine(turn: Turn, line: WorkerLine): void {
    turn.increments.flush("text", false);
    turn.increments.flush("thinking", false);
    turn.io.line(line);
  }

  private streamEvent(turn: Turn, value: unknown): void {
    const event = recordOf(value);
    if (event === undefined) return;
    const type = stringOf(event["type"]);
    if (type === "content_block_start") {
      const index = numberOf(event["index"]);
      const block = recordOf(event["content_block"]);
      if (index === undefined || block === undefined) return;
      const blockType = stringOf(block["type"]);
      if (blockType === "text") {
        const text = stringOf(block["text"]) ?? "";
        turn.streamBlocks.set(index, { kind: "text", text });
        turn.increments.text(text);
      } else if (blockType === "thinking") {
        const text = stringOf(block["thinking"]) ?? "";
        turn.streamBlocks.set(index, { kind: "thinking", text });
        turn.increments.thinking(text);
      }
    } else if (type === "content_block_delta") {
      const index = numberOf(event["index"]);
      const block = index === undefined ? undefined : turn.streamBlocks.get(index);
      const delta = recordOf(event["delta"]);
      if (block === undefined || delta === undefined) return;
      const deltaType = stringOf(delta["type"]);
      if (block.kind === "text" && deltaType === "text_delta") {
        const text = stringOf(delta["text"]);
        if (text !== undefined) {
          block.text += text;
          turn.increments.text(text);
        }
      } else if (block.kind === "thinking" && deltaType === "thinking_delta") {
        const text = stringOf(delta["thinking"]);
        if (text !== undefined) {
          block.text += text;
          turn.increments.thinking(text);
        }
      }
    } else if (type === "content_block_stop") {
      const index = numberOf(event["index"]);
      const block = index === undefined ? undefined : turn.streamBlocks.get(index);
      if (index !== undefined && block !== undefined) {
        turn.streamBlocks.delete(index);
        turn.increments.flush(block.kind, true);
      }
    }
  }

  private writeEnd(turn: Turn, kind: StreamKind, text: string): void {
    if (text.length === 0) return;
    turn.io.line({ type: kind === "text" ? "text_end" : "thinking_end", text: maskSecrets(text, this.secrets) });
  }

  private backgroundRefusal(
    turn: Turn,
    toolName: string,
    toolUseID: string,
    reason: string,
  ): Awaited<ReturnType<CanUseTool>> {
    this.writeLine(turn, { type: "blocked", toolName, reason: REFUSED_IN_LOG });
    this.endCall(turn, toolUseID, toolName, true, REFUSED_IN_LOG);
    return { behavior: "deny", message: oneLine(reason) };
  }

  /** Whether a task's claude reported default mode, so its asks wait for the person. */
  private taskAsksPerson(): boolean {
    return this.taskMode === "default";
  }

  /** Switches an ask-person task to refusing when claude later reports another mode. */
  private followReportedMode(turn: Turn, mode: unknown): void {
    if (this.taskMode !== "default" || typeof mode !== "string" || mode.length === 0 || mode === "default") {
      return;
    }
    this.taskMode = "other";
    const reported = reportedMode(mode);
    const reason = oneLine(`claude reported ${reported}; this task now refuses calls that would ask`);
    turn.io.log(reason);
    turn.io.line({ type: "log", text: reason });
  }

  /** The hook's earlier grant decision for this call, consumed once. */
  private hookGrantVerdict(
    turn: Turn,
    toolName: string,
    toolInput: Record<string, unknown>,
    toolUseID: string,
  ): Awaited<ReturnType<CanUseTool>> | undefined {
    if (turn.hookAllowed.delete(toolUseID)) {
      return { behavior: "allow", updatedInput: toolInput };
    }
    const grantRefused = turn.hookGrantRefused.get(toolUseID);
    if (grantRefused !== undefined) {
      turn.hookGrantRefused.delete(toolUseID);
      return this.backgroundRefusal(turn, toolName, toolUseID, grantRefused);
    }
    return undefined;
  }

  /**
   * In auto mode `canUseTool` is called only for a call the classifier will not
   * settle alone, so in a background run that call is refused: nobody is there
   * to answer. Operad's own refusals and asks were already applied in the
   * `PreToolUse` hook, before the classifier saw the call.
   */
  private async backgroundCanUseTool(
    turn: Turn,
    toolName: string,
    toolInput: Record<string, unknown>,
    options: { readonly toolUseID: string },
  ): Promise<Awaited<ReturnType<CanUseTool>>> {
    const hooked = this.hookGrantVerdict(turn, toolName, toolInput, options.toolUseID);
    if (hooked !== undefined) return hooked;
    const profile = liveAccess(turn.profile);
    if (toolName === ASK_QUESTION_TOOL || toolName === EXIT_PLAN_MODE_TOOL) {
      return this.backgroundRefusal(
        turn,
        toolName,
        options.toolUseID,
        backgroundQuestionReason(toolName),
      );
    }
    const check = checkProfile(profile, toolName, toolInput, turn.input.cwd, ownToolsOf(turn.input));
    if (check.kind === "allow") {
      return this.backgroundRefusal(
        turn,
        toolName,
        options.toolUseID,
        "auto mode did not allow this call, and a task does not ask a person; it is refused",
      );
    }
    if (check.kind === "grant") {
      let used = false;
      if (turn.io.useGrant !== undefined) {
        try {
          used = await turn.io.useGrant(check.waitId);
        } catch {
          used = false;
        }
      }
      if (used) return { behavior: "allow", updatedInput: toolInput };
      return this.backgroundRefusal(turn, toolName, options.toolUseID, check.reason);
    }
    return this.backgroundRefusal(turn, toolName, options.toolUseID, check.reason);
  }

  private readonly canUseTool: CanUseTool = async (toolName, toolInput, options) => {
    const turn = this.turn;
    if (turn === undefined) return { behavior: "deny", message: "no reply is running" };
    const input = turn.input;
    const io = turn.io;
    const profile = liveAccess(turn.profile);
    io.log(`canUseTool ${toolName}`);
    if (profile.background === true) {
      if (!this.taskAsksPerson()) {
        return this.backgroundCanUseTool(turn, toolName, toolInput, options);
      }
      const hooked = this.hookGrantVerdict(turn, toolName, toolInput, options.toolUseID);
      if (hooked !== undefined) return hooked;
      if (toolName !== ASK_QUESTION_TOOL && toolName !== EXIT_PLAN_MODE_TOOL) {
        const check = checkProfile(profile, toolName, toolInput, input.cwd, ownToolsOf(input));
        if (check.kind === "refuse") {
          return this.backgroundRefusal(turn, toolName, options.toolUseID, check.reason);
        }
        const refused = backgroundAskRefusal(profile, toolName, toolInput, input.cwd, check);
        if (refused !== undefined) {
          return this.backgroundRefusal(turn, toolName, options.toolUseID, refused);
        }
        if (check.kind === "allow") {
          return this.askBackgroundCall(turn, toolName, toolInput, options);
        }
      }
    }
    if (toolName === ASK_QUESTION_TOOL) return this.askQuestion(turn, toolInput, options);
    if (toolName === EXIT_PLAN_MODE_TOOL) return this.reviewPlan(turn, toolInput, options);
    const askHost = io.ask;
    const verdict = await decideAccess(
      profile,
      toolName,
      toolInput,
      input.cwd,
      io.useGrant,
      askHost === undefined
        ? undefined
        : async (question) => {
            if ((input.secretValues ?? []).some((secret) => secret.length > 0 && question.value.includes(secret))) {
              return { decision: "deny", reason: "the call holds a secret value, so nobody is asked about it" };
            }
            const shown = summarizeCall(profile, toolName, toolInput, input.cwd, {
              secrets: input.secretValues,
              forQuestion: true,
            });
            return askHost({ ...question, shown: shown ?? question.value, session: this.sessionId });
          },
      ownToolsOf(input),
    );
    if (verdict.allow) return { behavior: "allow", updatedInput: toolInput };
    if (verdict.stop === true) {
      await new Promise<void>((resolve) => {
        if (this.controller.signal.aborted) resolve();
        this.controller.signal.addEventListener("abort", () => resolve(), { once: true });
      });
      this.endCall(turn, options.toolUseID, toolName, true, REFUSED_IN_LOG);
      return { behavior: "deny", message: verdict.reason, interrupt: true };
    }
    this.writeLine(turn, { type: "blocked", toolName, reason: REFUSED_IN_LOG });
    this.endCall(turn, options.toolUseID, toolName, true, REFUSED_IN_LOG);
    return { behavior: "deny", message: verdict.reason };
  };

  /** A call that reaches `canUseTool` while auto mode is not engaged waits for the person. */
  private async askBackgroundCall(
    turn: Turn,
    toolName: string,
    toolInput: Record<string, unknown>,
    options: { readonly toolUseID: string },
  ): Promise<Awaited<ReturnType<CanUseTool>>> {
    const io = turn.io;
    const input = turn.input;
    if (io.ask === undefined) {
      return this.backgroundRefusal(
        turn,
        toolName,
        options.toolUseID,
        "this host cannot ask a person about this call",
      );
    }
    const question = backgroundCallQuestion(
      liveAccess(turn.profile),
      toolName,
      toolInput,
      input.cwd,
      input.secretValues ?? [],
    );
    if (
      question.value.length === 0 ||
      (input.secretValues ?? []).some((secret) => secret.length > 0 && question.value.includes(secret))
    ) {
      return this.backgroundRefusal(
        turn,
        toolName,
        options.toolUseID,
        "the call holds a secret value, so nobody is asked about it",
      );
    }
    let answer;
    try {
      answer = await io.ask({ ...question, session: this.sessionId });
    } catch {
      return this.backgroundRefusal(
        turn,
        toolName,
        options.toolUseID,
        "the question could not be asked",
      );
    }
    if (answer.decision === "allow") return { behavior: "allow", updatedInput: toolInput };
    if (answer.decision === "stop") {
      await new Promise<void>((resolve) => {
        if (this.controller.signal.aborted) resolve();
        this.controller.signal.addEventListener("abort", () => resolve(), { once: true });
      });
      this.endCall(turn, options.toolUseID, toolName, true, REFUSED_IN_LOG);
      return { behavior: "deny", message: "waiting for an answer", interrupt: true };
    }
    this.writeLine(turn, { type: "blocked", toolName, reason: REFUSED_IN_LOG });
    this.endCall(turn, options.toolUseID, toolName, true, REFUSED_IN_LOG);
    return { behavior: "deny", message: oneLine(answer.reason ?? "a person refused it") };
  }

  /**
   * The agent's own question, as a form the person fills in (ADR 0026 D6). The
   * answers go back as the `answers` claude's tool reads, keyed by question
   * text; a skipped question is reported as such only when this claude takes
   * that field.
   */
  private async askQuestion(
    turn: Turn,
    toolInput: unknown,
    options: { readonly toolUseID: string; readonly signal: AbortSignal },
  ): Promise<Awaited<ReturnType<CanUseTool>>> {
    const io = turn.io;
    const raw = claudeQuestions(toolInput);
    const questions = raw === undefined ? [] : askQuestions(raw);
    if (questions.length === 0) {
      return { behavior: "deny", message: `the ${ASK_QUESTION_TOOL} call named no question a person can answer` };
    }
    if (io.askForm === undefined) {
      return { behavior: "deny", message: "this host cannot put a question to a person" };
    }
    if (holdsSecretValue(raw, this.secrets)) {
      return { behavior: "deny", message: "the question holds a secret value, so nobody is asked about it" };
    }
    let got;
    try {
      got = await io.askForm({ questions, session: this.sessionId });
    } catch {
      return { behavior: "deny", message: "the question could not be asked" };
    }
    if (got.decision === "stop") {
      // The grace passed: the host ends this program, and the answer comes
      // back to a resumed session as text.
      await new Promise<void>((resolve) => {
        if (this.controller.signal.aborted) resolve();
        this.controller.signal.addEventListener("abort", () => resolve(), { once: true });
      });
      this.endCall(turn, options.toolUseID, ASK_QUESTION_TOOL, true, REFUSED_IN_LOG);
      return { behavior: "deny", message: "waiting for an answer", interrupt: true };
    }
    if (got.decision === "rejected") {
      this.writeLine(turn, { type: "blocked", toolName: ASK_QUESTION_TOOL, reason: REFUSED_IN_LOG });
      this.endCall(turn, options.toolUseID, ASK_QUESTION_TOOL, true, REFUSED_IN_LOG);
      return { behavior: "deny", message: "nobody answered the questions in time" };
    }
    const answers: Record<string, string> = {};
    const annotations: Record<string, { readonly unanswered: "skipped" }> = {};
    // claude keys its answers by the question's own text, and the share form
    // trims an id or suffixes a duplicate one; the raw text is still the key.
    const keys = raw?.map((question) => question.id) ?? [];
    for (const [index, question] of questions.entries()) {
      const key = keys[index] ?? question.id;
      const answer = answerFor(got.answers, question.id);
      if (isSkipped(answer)) {
        answers[key] = "";
        if (this.capabilities.has(UNANSWERED_CAPABILITY)) {
          annotations[key] = { unanswered: "skipped" };
        }
        continue;
      }
      answers[key] = answerText(answer);
    }
    return {
      behavior: "allow",
      updatedInput: {
        ...(recordOf(toolInput) ?? {}),
        answers,
        ...(Object.keys(annotations).length === 0 ? {} : { annotations }),
      },
    };
  }

  /**
   * The plan claude is ready to carry out, put to the person before plan mode
   * ends. Approving lets the tool run as it did before, so claude itself leaves
   * plan mode; asking for changes refuses the call with the person's note and
   * ends the reply, so the next message can say what to change.
   */
  private async reviewPlan(
    turn: Turn,
    toolInput: Record<string, unknown>,
    options: { readonly toolUseID: string; readonly signal: AbortSignal },
  ): Promise<Awaited<ReturnType<CanUseTool>>> {
    const io = turn.io;
    const review = planReview(toolInput);
    if (review === undefined) {
      return {
        behavior: "deny",
        message: "the plan was empty; write the plan and call ExitPlanMode with it in the plan argument",
      };
    }
    const questions = planQuestions(review);
    if (io.askForm === undefined) {
      return { behavior: "deny", message: "this host cannot put a plan to a person" };
    }
    if (holdsSecretValue(review, this.secrets)) {
      return { behavior: "deny", message: "the plan holds a secret value, so nobody is asked about it" };
    }
    let got;
    try {
      got = await io.askForm({ questions, session: this.sessionId });
    } catch {
      return { behavior: "deny", message: "the plan could not be put to a person" };
    }
    if (got.decision === "stop") {
      // The grace passed: the host ends this program, and the answer comes
      // back to a resumed session as text.
      await new Promise<void>((resolve) => {
        if (this.controller.signal.aborted) resolve();
        this.controller.signal.addEventListener("abort", () => resolve(), { once: true });
      });
      this.endCall(turn, options.toolUseID, EXIT_PLAN_MODE_TOOL, true, REFUSED_IN_LOG);
      return { behavior: "deny", message: "waiting for a plan review", interrupt: true };
    }
    if (got.decision === "rejected") {
      this.writeLine(turn, { type: "blocked", toolName: EXIT_PLAN_MODE_TOOL, reason: REFUSED_IN_LOG });
      this.endCall(turn, options.toolUseID, EXIT_PLAN_MODE_TOOL, true, REFUSED_IN_LOG);
      return { behavior: "deny", message: "nobody reviewed the plan in time" };
    }
    const answer = answerFor(got.answers, PLAN_QUESTION_ID);
    const choice = answer?.choices?.[0];
    if (choice === PLAN_APPROVE && answer?.skipped !== true) {
      return { behavior: "allow", updatedInput: toolInput };
    }
    const note = got.note === undefined || got.note.trim().length === 0 ? undefined : got.note.trim();
    this.writeLine(turn, { type: "blocked", toolName: EXIT_PLAN_MODE_TOOL, reason: REFUSED_IN_LOG });
    this.endCall(turn, options.toolUseID, EXIT_PLAN_MODE_TOOL, true, REFUSED_IN_LOG);
    return {
      behavior: "deny",
      message: note ?? "The person asked for changes to the plan.",
      interrupt: true,
    };
  }

  private deniedByProfile(turn: Turn, name: string, toolInput: unknown): { readonly rule?: string } | undefined {
    const record = typeof toolInput === "object" && toolInput !== null ? (toolInput as Record<string, unknown>) : {};
    const check = checkProfile(liveAccess(turn.profile), name, record, turn.input.cwd, ownToolsOf(turn.input));
    if (check.kind !== "refuse") return undefined;
    return check.rule === undefined ? {} : { rule: check.rule };
  }

  // The profile's refusals for the `PreToolUse` hook, before any mode or
  // settings rule can let the call through. In a background run an ask is a
  // refusal too, because nobody is there to answer, and a one-time grant is
  // spent here so auto mode cannot approve the same call again. A read-only
  // profile asks in `canUseTool` in a chat so a person can answer, but with
  // the owner's settings on it is also a refusal that no user allow rule may
  // pass: `{ readOnly: true }` through the same matcher says whether read-only
  // is what stops the call.
  private async hookRefusal(
    turn: Turn,
    toolUseId: string,
    name: string,
    toolInput: unknown,
  ): Promise<
    | { readonly decision: "deny"; readonly reason: string }
    | { readonly decision: "allow" }
    | { readonly decision: "ask"; readonly reason?: string }
    | undefined
  > {
    const record = typeof toolInput === "object" && toolInput !== null ? (toolInput as Record<string, unknown>) : {};
    const profile = liveAccess(turn.profile);
    if (profile.background === true) {
      if (name === ASK_QUESTION_TOOL || name === EXIT_PLAN_MODE_TOOL) {
        if (this.taskAsksPerson()) return { decision: "ask" };
        return { decision: "deny", reason: oneLine(backgroundQuestionReason(name)) };
      }
      const check = checkProfile(profile, name, record, turn.input.cwd, ownToolsOf(turn.input));
      if (check.kind === "refuse") {
        return { decision: "deny", reason: oneLine(check.reason) };
      }
      if (check.kind === "grant") {
        let used = false;
        if (turn.io.useGrant !== undefined) {
          try {
            used = await turn.io.useGrant(check.waitId);
          } catch {
            used = false;
          }
        }
        if (used) return { decision: "allow" };
        const reason = oneLine(check.reason);
        turn.hookGrantRefused.set(toolUseId, reason);
        return { decision: "deny", reason };
      }
      if (check.kind === "ask") {
        if (!this.taskAsksPerson()) return { decision: "deny", reason: oneLine(check.reason) };
        const refused = backgroundAskRefusal(profile, name, record, turn.input.cwd, check);
        if (refused !== undefined) return { decision: "deny", reason: oneLine(refused) };
        return { decision: "ask", reason: oneLine(check.reason) };
      }
      return undefined;
    }
    const check = checkProfile(profile, name, record, turn.input.cwd, ownToolsOf(turn.input));
    if (check.kind === "refuse") return { decision: "deny", reason: oneLine(check.reason) };
    if (profile.readOnly === true) {
      const alone = checkProfile({ readOnly: true }, name, record, turn.input.cwd);
      if (alone.kind !== "allow") return { decision: "deny", reason: oneLine(alone.reason) };
    }
    return undefined;
  }

  private startCall(turn: Turn, id: string, name: string, toolInput: unknown): void {
    if (turn.open.has(id)) return;
    const startedAt = this.now();
    turn.open.set(id, { name, startedAt });
    const denied = this.deniedByProfile(turn, name, toolInput);
    const summary = denied !== undefined
      ? `${name} denied by the access profile${denied.rule === undefined ? "" : ` (rule: ${denied.rule.replace(/\s+/g, " ").slice(0, 300)})`}`
      : summarizeCall(liveAccess(turn.profile), name, toolInput, turn.input.cwd, {
          secrets: turn.input.secretValues,
          keepLines: true,
        });
    this.writeLine(turn, {
      type: "tool_execution_start",
      toolCallId: id,
      toolName: name,
      at: startedAt,
      ...(summary === undefined ? {} : { input: summary }),
    });
  }

  private endCall(turn: Turn, id: string, name: string, isError: boolean, error?: unknown, output?: unknown): void {
    const call = turn.open.get(id);
    if (call === undefined) return;
    turn.open.delete(id);
    const text = isError ? undefined : toolOutputText(output);
    if (text !== undefined && text.length > 0) {
      for (const part of toolOutputLines(text, this.secrets)) {
        this.writeLine(turn, { type: "tool_output", toolCallId: id, text: part.text });
      }
    }
    const firstLine = isError ? firstErrorLine(error, { secrets: turn.input.secretValues }) : undefined;
    this.writeLine(turn, {
      type: "tool_execution_end",
      toolCallId: id,
      toolName: name,
      isError,
      durationMs: Math.max(0, this.now() - call.startedAt),
      ...(firstLine === undefined ? {} : { error: firstLine }),
    });
  }

  private toolHook(kind: "start" | "end" | "failed"): HookCallback {
    return async (event) => {
      const turn = this.turn;
      if (turn === undefined) return {};
      if (event.hook_event_name === "PreToolUse" && kind === "start") {
        this.startCall(turn, event.tool_use_id, event.tool_name, event.tool_input);
        // A bot that loads the owner's settings may have an allow rule there,
        // and auto mode may settle a call without `canUseTool`. The profile is
        // judged first, in this hook, so no call skips its refusals; a task
        // whose claude reported default makes the SDK ask through `canUseTool`,
        // and any other task mode refuses asks here. A chat's ask stays with
        // `canUseTool` so a person can answer it.
        if (turn.input.useOwnSettings === true || liveAccess(turn.profile).background === true) {
          let verdict:
            | { readonly decision: "deny"; readonly reason: string }
            | { readonly decision: "allow" }
            | { readonly decision: "ask"; readonly reason?: string }
            | undefined;
          try {
            verdict = await this.hookRefusal(turn, event.tool_use_id, event.tool_name, event.tool_input);
          } catch (error) {
            verdict = {
              decision: "deny",
              reason: oneLine(`the access check failed: ${messageOf(error)}`),
            };
          }
          if (verdict?.decision === "deny") {
            this.writeLine(turn, { type: "blocked", toolName: event.tool_name, reason: REFUSED_IN_LOG });
            this.endCall(turn, event.tool_use_id, event.tool_name, true, REFUSED_IN_LOG);
            return {
              hookSpecificOutput: {
                hookEventName: "PreToolUse",
                permissionDecision: "deny",
                permissionDecisionReason: verdict.reason,
              },
            };
          }
          if (verdict?.decision === "allow") {
            turn.hookAllowed.add(event.tool_use_id);
            return {
              hookSpecificOutput: {
                hookEventName: "PreToolUse",
                permissionDecision: "allow",
              },
            };
          }
          if (verdict?.decision === "ask") {
            return {
              hookSpecificOutput: {
                hookEventName: "PreToolUse",
                permissionDecision: "ask",
                ...(verdict.reason === undefined
                  ? {}
                  : { permissionDecisionReason: verdict.reason }),
              },
            };
          }
        }
      } else if (event.hook_event_name === "PostToolUse" && kind === "end") {
        this.endCall(turn, event.tool_use_id, event.tool_name, false, undefined, event.tool_response);
      } else if (event.hook_event_name === "PostToolUseFailure" && kind === "failed") {
        this.endCall(turn, event.tool_use_id, event.tool_name, true, event.error);
      }
      return {};
    };
  }

  private removeSkillPlugin(): void {
    if (this.skillPlugin !== undefined) rmSync(this.skillPlugin.dir, { recursive: true, force: true });
  }

  /** Ends the session and removes what it mounted. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.session?.close();
    } catch {
      // A session that already ended has nothing left to close.
    }
    this.removeSkillPlugin();
  }
}

/** Runs one prompt through a session that ends after it, the plain worker path. */
export async function runWorker(
  input: WorkerInput,
  io: WorkerIo,
  cancel: AbortSignal,
  hooks: WorkerHooks = {},
): Promise<number> {
  const profile = readProfile(input.access ?? {});
  if (!profile.ok) {
    io.line(failure("invalid_input", `access.${profile.message}`));
    return EXIT_FAILED;
  }
  let executable = "claude";
  if (hooks.spawnClaudeCodeProcess === undefined) {
    try {
      executable = findClaude(input.command);
    } catch (error) {
      io.line(failure("model_error", messageOf(error)));
      return EXIT_FAILED;
    }
  }
  const session = new ClaudeSession(
    { ...input, command: input.command ?? executable },
    io,
    cancel,
    hooks,
  );
  return session.first();
}


