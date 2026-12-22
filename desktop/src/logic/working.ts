/**
 * The working line of an opened, running task: the action the agent is doing
 * (from the latest step of its running turn), what it does it to, and how
 * long the current step has run. Pure; the view draws it.
 */
import type { TaskDetail, TaskSummary } from "../api/operad-api";
import { durationChangeDelay, formatDuration } from "./steps";
import type { LiveStep } from "./transcript";
import { STATE_WORDS, STEP_WORDS, WORDS } from "./words";

/** The working line's action words, plus Working when the tool is not one of the others. */
export type WorkAction = "thinking" | "reading" | "searching" | "editing" | "running" | "working";

/**
 * Every tool name the Claude, Codex, pi, Grok and agy agents send, from
 * `src/agents/` and the fixtures. A name not here is Working.
 */
export const TOOL_ACTIONS: Readonly<Record<string, WorkAction>> = {
  // Claude (src/agents/claude/access.ts).
  Bash: "running",
  Read: "reading",
  Write: "editing",
  Edit: "editing",
  MultiEdit: "editing",
  NotebookEdit: "editing",
  Grep: "searching",
  Glob: "searching",
  TodoWrite: "working",
  WebFetch: "working",
  WebSearch: "searching",
  AskUserQuestion: "working",
  ExitPlanMode: "working",
  BashOutput: "working",
  KillShell: "working",
  Task: "working",
  Agent: "working",

  // Codex (src/agents/codex/events.ts).
  bash: "running",
  edit: "editing",
  image_gen: "working",
  web_search: "searching",
  image_view: "reading",
  collab_agent: "working",

  // pi (src/agents/pi/worker.ts and its fixtures).
  read: "reading",
  write: "editing",
  grep: "searching",
  find: "searching",
  ls: "searching",
  operad_ask: "working",
  owner_write: "working",
  owner_run: "working",

  // Grok (src/agents/grok/refusal.ts and its fixtures).
  read_file: "reading",
  search_replace: "editing",
  hashline_edit: "editing",
  strreplace: "editing",
  run_terminal_command: "running",
  shell: "running",
  list_dir: "searching",
  list: "searching",
  web_fetch: "working",
  use_tool: "working",
  x_search: "searching",
  x_keyword_search: "searching",
  x_semantic_search: "searching",
  x_user_search: "searching",
  x_thread_fetch: "working",

  // agy (src/agents/agy/agy-tools.json, refusal.ts and its fixtures).
  read_multiple_files: "reading",
  view_file: "reading",
  write_file: "editing",
  write_to_file: "editing",
  edit_file: "editing",
  replace_file_content: "editing",
  multi_replace_file_content: "editing",
  run_command: "running",
  run_shell_command: "running",
  run_workflow: "running",
  list_directory: "searching",
  search_files: "searching",
  find_by_name: "searching",
  grep_search: "searching",
  search_web: "searching",
  call_mcp_tool: "working",
  invoke_subagent: "working",
  swarm: "working",
  define_subagent: "working",
  manage_task: "working",
  schedule: "working",
  send_message: "working",
  update_steps: "working",
  ask_question: "working",
  manage_subagents: "working",
  read_board: "working",
  read_url_content: "working",
};

const BY_LOWER: ReadonlyMap<string, WorkAction> = new Map(
  Object.entries(TOOL_ACTIONS).map(([name, action]) => [name.toLowerCase(), action]),
);

/** The action a tool name stands for; an unknown name is Working. */
export function toolAction(name: string): WorkAction {
  return TOOL_ACTIONS[name] ?? BY_LOWER.get(name.toLowerCase()) ?? "working";
}

/** The word a person sees for an action. */
export function actionWord(action: WorkAction): string {
  switch (action) {
    case "thinking":
      return WORDS.thinking;
    case "reading":
      return WORDS.reading;
    case "searching":
      return WORDS.searching;
    case "editing":
      return WORDS.editing;
    case "running":
      return WORDS.running;
    case "working":
      return STATE_WORDS.working;
  }
}

/**
 * A summary that is as a whole one path under `.operad-worktrees/<id>/` is
 * shown from that work tree down, as the board does. A summary under the
 * project's folder (when the server sends one) is cut after it. A command, or
 * any other summary, is kept as the agent reported it, even with a path in it;
 * no path is matched by a task, project or agent name. A tool that reads or
 * edits a file (`pathTool`) reports a path whatever characters it has, a space
 * among them; for any other tool a summary with a space or shell syntax is a
 * command and stays whole.
 */
export function shownPath(summary: string, projectFolder?: string, pathTool = false): string {
  const text = summary;
  if (text === "" || (!pathTool && /[\s;&|<>"`']/.test(text))) return text;
  const worktree = /^(?:.*[\\/])?\.operad-worktrees[\\/][^\\/]+[\\/](.+)$/.exec(text);
  if (worktree?.[1] !== undefined) return worktree[1];
  if (projectFolder !== undefined && projectFolder !== "") {
    const root = projectFolder.replace(/[\\/]+$/, "");
    if (text.startsWith(root) && (text.charAt(root.length) === "/" || text.charAt(root.length) === "\\")) {
      return text.slice(root.length + 1);
    }
  }
  return text;
}

/** When the open link (the current step) began: its latest re-entry, else its start. */
export function currentStepStartedAt(detail: Pick<TaskDetail, "links"> | undefined): number | undefined {
  const link = detail?.links?.findLast((item) => item.state === "open");
  if (link === undefined) return undefined;
  return link.reenteredAt?.at(-1) ?? link.startedAt;
}

/**
 * How long the current step has run, in the short form ("2m 10s"), from the
 * server's open link. The server says when a step began only where a link is
 * open; where there is none (prepare, merge, a bot task, a review task, an
 * older task) this is undefined and the line stands without a time. It is
 * never guessed from updatedAt. The server should later send the start of
 * every step.
 */
export function stepElapsed(detail: Pick<TaskDetail, "links"> | undefined, now: number): string | undefined {
  const startedAt = currentStepStartedAt(detail);
  if (startedAt === undefined) return undefined;
  return formatDuration(now - startedAt);
}

/** How long until the running step's elapsed time changes; undefined when no open link gives it a start. */
export function stepElapsedChangeIn(detail: Pick<TaskDetail, "links"> | undefined, now: number): number | undefined {
  const startedAt = currentStepStartedAt(detail);
  if (startedAt === undefined) return undefined;
  return now < startedAt ? startedAt - now : durationChangeDelay(now - startedAt);
}

/** One line of the working line, ready for the view. */
export interface WorkingLine {
  /** The action word, or the existing step word while the check or review runs. */
  readonly word: string;
  /** What the action does it to, when the agent reported it. */
  readonly object?: string;
  /** How long the current step has run, when the server says when it began. */
  readonly time?: string;
  /** What a screen reader is told: the action or state word, never the object or the time. */
  readonly announce: string;
}

export interface WorkingLineInput {
  readonly task: Pick<TaskSummary, "id" | "owner" | "state" | "step">;
  readonly steps: readonly LiveStep[];
  /** The words arriving in the running reply; while any arrive the caret stands for the line. */
  readonly output: string;
  readonly detail?: Pick<TaskDetail, "links">;
  /** The commands of the link of a chain that runs: they are named in place of the check's word. */
  readonly command?: string;
  /** The project's folder when the server sends it; none does today, so project paths stay as they are. */
  readonly projectFolder?: string;
  readonly now: number;
}

/** The line of an opened task that is running, or undefined when it is not shown. */
export function workingLine(input: WorkingLineInput): WorkingLine | undefined {
  const { task, steps, output, detail, projectFolder, now } = input;
  if (task.state !== "working" || output !== "") return undefined;
  const time = stepElapsed(detail, now);
  const timed = time === undefined ? {} : { time };
  if (task.step === "check" && input.command !== undefined) {
    return { word: WORDS.running, object: input.command, ...timed, announce: WORDS.running };
  }
  if (task.step === "check" || task.step === "review" || task.step === "prepare" || task.step === "merge") {
    const word = STEP_WORDS[task.step];
    return { word, ...timed, announce: word };
  }
  return stepLine(steps, projectFolder, timed);
}

/** The word and object of the latest step of a reply: Thinking when there is none or it thinks. */
function stepLine(steps: readonly LiveStep[], projectFolder: string | undefined, timed: { readonly time?: string }): WorkingLine {
  const latest = steps.at(-1)?.step;
  const action: WorkAction = latest === undefined || latest.kind === "thinking" ? "thinking" : toolAction(latest.name);
  const word = actionWord(action);
  const summary = latest === undefined || latest.kind === "thinking" ? "" : (latest.summary ?? "").trim();
  const object =
    action === "thinking" || summary === ""
      ? undefined
      : action === "running"
        ? summary
        : shownPath(summary, projectFolder, action === "reading" || action === "editing");
  return { word, ...(object === undefined ? {} : { object }), ...timed, announce: word };
}

/**
 * The line of a turn that runs in a chat with no task: what the latest step does, and the time since the turn
 * began on the app's clock. Undefined while words arrive (the caret stands for the line).
 */
export function turnLine(input: { readonly steps: readonly LiveStep[]; readonly output: string; readonly startedAt: number; readonly now: number }): WorkingLine | undefined {
  if (input.output !== "") return undefined;
  return stepLine(input.steps, undefined, { time: formatDuration(Math.max(0, input.now - input.startedAt)) });
}

/** The line of a round that waits for a place: the words a waiting link has, and no time, since its agent has not started. */
export function placeLine(): WorkingLine {
  return { word: WORDS.waitingForPlace, announce: WORDS.waitingForPlace };
}

/** How long until the turn's time changes. */
export function turnElapsedChangeIn(startedAt: number, now: number): number {
  return now < startedAt ? startedAt - now : durationChangeDelay(now - startedAt);
}
