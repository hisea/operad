/**
 * The working line of an opened, running task: the action the agent is doing
 * (from the latest step of its running turn), what it does it to, and how
 * long the current step has run. Pure; the view draws it.
 */
import type { TaskDetail, TaskSummary } from "../api/operad-api";
import { formatDuration } from "./steps";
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

const ACTION_WORDS: Readonly<Record<WorkAction, string>> = {
  thinking: WORDS.thinking,
  reading: WORDS.reading,
  searching: WORDS.searching,
  editing: WORDS.editing,
  running: WORDS.running,
  working: STATE_WORDS.working,
};

/** The word a person sees for an action. */
export function actionWord(action: WorkAction): string {
  return ACTION_WORDS[action];
}

/**
 * A path inside a task's work tree or the project is shown from that folder
 * down, as the board does. Work-tree folders are under `.operad-worktrees`;
 * when an absolute path names the task's or project's own folder, it is cut
 * after that folder. Any other summary is kept as it is.
 */
export function shownPath(summary: string, taskId?: string, project?: string): string {
  const text = summary;
  const worktree = /^(?:.*[\\/])?\.operad-worktrees[\\/][^\\/]+[\\/](.+)$/.exec(text);
  if (worktree?.[1] !== undefined) return worktree[1];
  if (/^(?:[A-Za-z]:[\\/]|[\\/]|\\\\)/.test(text)) {
    for (const name of [taskId, project]) {
      if (name === undefined || name === "") continue;
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const inside = new RegExp(`^(?:.*[\\\\/])${escaped}[\\\\/](.+)$`).exec(text);
      if (inside?.[1] !== undefined) return inside[1];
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

/** How long the current step has run, in the short form ("2m 10s"), from the server's open link. */
export function stepElapsed(detail: Pick<TaskDetail, "links"> | undefined, now: number): string | undefined {
  const startedAt = currentStepStartedAt(detail);
  if (startedAt === undefined) return undefined;
  return formatDuration(now - startedAt);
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
  readonly now: number;
}

/** The line of an opened task that is running, or undefined when it is not shown. */
export function workingLine(input: WorkingLineInput): WorkingLine | undefined {
  const { task, steps, output, detail, now } = input;
  if (task.state !== "working" || output !== "") return undefined;
  const time = stepElapsed(detail, now);
  const timed = time === undefined ? {} : { time };
  if (task.step === "check" || task.step === "review" || task.step === "prepare" || task.step === "merge") {
    const word = STEP_WORDS[task.step];
    return { word, ...timed, announce: word };
  }
  const latest = steps.at(-1)?.step;
  const action: WorkAction = latest === undefined || latest.kind === "thinking" ? "thinking" : toolAction(latest.name);
  const word = actionWord(action);
  const summary = latest === undefined || latest.kind === "thinking" ? "" : (latest.summary ?? "").trim();
  const object = action === "thinking" || summary === "" ? undefined : shownPath(summary, task.id, task.owner.id);
  return { word, ...(object === undefined ? {} : { object }), ...timed, announce: word };
}
