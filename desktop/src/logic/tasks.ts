/**
 * What a task's controls decide, apart from how they look: the note beside a
 * task, the confirmation a refused Done asks for, and the body of an answer.
 * The Native Shell app uses it.
 */
import type { Answer, Done, Inbox, InboxItem, Question, Review, TaskSummary } from "../api/operad-api";
import { chainIdOf, chainLine, chainStateNote, mayCheckAgain } from "./chain";
import { taskReasonText } from "./serverlines";
import { choiceWord } from "./serverquestion";
import { STATE_WORDS, STEP_WORDS, WORDS } from "./words";

/** Whether the task is working at the review step (its automatic review is open). */
export function isReviewStep(task: Pick<TaskSummary, "state" | "step">): boolean {
  return task.state === "working" && task.step === "review";
}

/**
 * The inbox without the tasks in review: they show under Working, so they are
 * neither listed nor counted. A waiting task that runs a link of a chain is not
 * an item either: its chain waits with it, and is the one the person answers.
 */
export function withoutReviews(inbox: Inbox): Inbox {
  const tasks = inbox.items.flatMap((item) => (item.kind === "task" ? [item.task] : []));
  return {
    items: inbox.items.filter(
      (item) => !(item.kind === "task" && (isReviewStep(item.task) || chainIdOf(item.task.id, tasks) !== undefined)),
    ),
  };
}

/** What a task list knows besides its own tasks: whether a task asks the person, and whether the app knows a task id. */
export interface TaskListOptions {
  /** Whether the task has an open question for the person. */
  readonly asking?: ((task: TaskSummary) => boolean) | undefined;
  /** Whether the app knows the task of an id; the tasks in the list are always known. */
  readonly known?: ((id: string) => boolean) | undefined;
}

/**
 * The tasks a task list draws as rows. A review stays a row only while it
 * needs the person (pending or asks a question) or while the task it reviews
 * is not known to the app, as nothing else would show it. A server before
 * `reviewOf` keeps every task as it was.
 */
export function taskListRows(
  tasks: readonly TaskSummary[],
  options: TaskListOptions = {},
): readonly TaskSummary[] {
  const inList = new Set(tasks.map((task) => task.id));
  return tasks.filter((task) => {
    const reviewed = task.reviewOf;
    if (reviewed === undefined) return true;
    if (task.state === "pending") return true;
    if (options.asking?.(task) === true) return true;
    return !inList.has(reviewed) && options.known?.(reviewed) !== true;
  });
}

/** An inbox item with a question of a link's agent under its chain, when `tasks` has it; the question keeps its own chat. */
export function underChain(item: InboxItem, tasks: readonly TaskSummary[]): InboxItem {
  if (item.kind !== "question" || item.task === undefined) return item;
  const id = chainIdOf(item.task.id, tasks);
  const chain = tasks.find((task) => task.id === id);
  return chain === undefined ? item : { ...item, task: chain };
}

/** The chat an inbox item opens: a question of a link's agent opens its chain, which shows the link. */
export function itemChat(item: Extract<InboxItem, { readonly kind: "task" | "question" }>): string {
  if (item.kind === "task") return item.task.chat;
  return item.task !== undefined && item.task.progress !== undefined ? item.task.chat : item.chat;
}

/** The key of an inbox item: the same for the Inbox page and for the inbox the app holds. */
export function inboxItemKey(item: InboxItem): string {
  if (item.kind === "task") return `task:${item.task.id}`;
  if (item.kind === "login") return `login:${item.url}`;
  return `question:${item.chat}:${item.question.id}`;
}

/** The key of the inbox item for one open question of a chat. */
export function questionItemKey(chat: string, question: string): string {
  return `question:${chat}:${question}`;
}

/** The inbox without one item: how the Inbox page and the app's held inbox lose a question that was answered or ended. */
export function inboxWithout(inbox: Inbox, key: string): Inbox {
  return { items: inbox.items.filter((item) => inboxItemKey(item) !== key) };
}

/** Where a task's open questions are known: the app's inbox, or the open chat's own questions. */
export interface AskingSources {
  readonly inbox?: Inbox | undefined;
  readonly chatQuestions?: readonly Question[] | undefined;
}

/**
 * Whether a task is waiting on an open question for the person. One function
 * answers it for every place that draws `Steps`: an open chat's questions, or
 * the inbox the app holds (its questions name their task and its chat).
 */
export function taskIsAsking(task: Pick<TaskSummary, "id" | "chat" | "progress">, sources: AskingSources = {}): boolean {
  if ((sources.chatQuestions?.length ?? 0) > 0) return true;
  const inbox = sources.inbox;
  if (inbox === undefined) return false;
  return inbox.items.some((item) => {
    if (item.kind !== "question") return false;
    if (item.task !== undefined) {
      return item.task.id === task.id || item.task.chat === task.chat || chainIdOf(item.task.id, [task]) === task.id;
    }
    return item.chat === task.chat || item.chat === task.id;
  });
}

/** Whether the review is still queued or working. */
export function reviewIsOpen(review: Pick<Review, "state">): boolean {
  return review.state === "queued" || review.state === "working";
}

/** How the server's reason starts when a task changed files under `acceptByPerson`; the files follow. */
const PERSON_ACCEPTS_PREFIX = "changes files only the person accepts";

/**
 * A task as a list says it: one that waits to be accepted because of the files
 * it changed says only that it waits for acceptance. The files are listed
 * where the task is opened (`taskStateLine`).
 */
function asListed(task: TaskSummary): TaskSummary {
  const byFiles = task.reasonLine?.code === "changes-files-only-person-accepts" || task.reason?.startsWith(PERSON_ACCEPTS_PREFIX) === true;
  if (task.state !== "pending" || !byFiles) return task;
  // The server's line carries the files, so it goes too.
  const { reasonLine, ...rest } = task;
  return { ...rest, reason: "waiting for you to accept the task" };
}

/**
 * The line of a task's row in a list: the reason beside a queued or pending
 * task, or the step and reason beside a working one (ADR 0002 D3); for a chain,
 * the line of the link it stands at.
 */
export function taskNote(task: TaskSummary, now: number = Date.now()): string | undefined {
  return fullNote(asListed(task), now);
}

/** `taskNote` with the server's reason in full. */
function fullNote(task: TaskSummary, now: number): string | undefined {
  if (task.progress !== undefined) return chainLine(task, now);
  const reason = taskReasonText(task);
  if (task.state === "working") {
    const step = task.step === undefined ? undefined : STEP_WORDS[task.step];
    if (reason === undefined || reason === "") return step;
    if (step === undefined || step === "") return reason;
    return WORDS.joined([step, reason]);
  }
  if (task.state === "queued" || task.state === "pending") {
    if (task.reason === undefined || reason === undefined) return undefined;
    return task.reason === "waiting for you to accept the task" ? WORDS.waitingForAcceptance : reason;
  }
  return undefined;
}

/**
 * The state said once beside the steps: the step's word while working
 * (never "Working, Working"), with any reason beside it, and the state's
 * word otherwise with the reason after a comma when present.
 */
export function taskStateLine(task: TaskSummary): string {
  if (task.progress !== undefined) {
    const note = chainStateNote(task);
    if (note === undefined) return STATE_WORDS[task.state];
    // The step's word already says that it works.
    if (task.state === "working" && (note === STEP_WORDS.prepare || note === STEP_WORDS.merge)) return note;
    return WORDS.joined([STATE_WORDS[task.state], note]);
  }
  if (task.state === "working") {
    if (task.step === "review") {
      const line = WORDS.joined([STATE_WORDS.working, STEP_WORDS.review]);
      const reason = taskReasonText(task);
      return reason === undefined || reason === "" ? line : WORDS.joined([line, reason]);
    }
    return fullNote(task, Date.now()) ?? STATE_WORDS.working;
  }
  const note = fullNote(task, Date.now());
  if (note === undefined || note === "") return STATE_WORDS[task.state];
  return WORDS.joined([STATE_WORDS[task.state], note]);
}

/** The confirmation a refusal of Done asks for, from the server's line; undefined when none helps. */
export function confirmationFor(message: string, sent: Done): Done | undefined {
  // The server's lines (src/tasks/tasks.ts, src/projects/review.ts) quote the
  // task's id; it is left out, so an id cannot change the choice. A server
  // error code would replace this matching (a later task).
  const line = message.replace(/"[^"]*"/g, '""');
  if (line.includes("has major or critical findings; reply to the task to fix them, or a person can confirm to accept past them")) {
    return sent.pastReviewFindings === true ? undefined : { ...sent, pastReviewFindings: true };
  }
  if (line.includes("has not passed its checks on the latest work; a person can confirm to merge it without them")) {
    return sent.pastFailedChecks === true ? undefined : { ...sent, pastFailedChecks: true };
  }
  return undefined;
}

/** The answer body for a question, and the line that shows it once given. */
export function answerFor(
  question: Question,
  given: { readonly allow?: boolean; readonly choice?: string; readonly choices?: readonly string[]; readonly text?: string },
): { readonly body: Answer; readonly shown: string } {
  if (given.allow !== undefined) return { body: { allow: given.allow }, shown: given.allow ? WORDS.yes : WORDS.no };
  const text = given.text?.trim() ?? "";
  const withText = text === "" ? {} : { text };
  if (question.multiple === true) {
    const choices = given.choices ?? [];
    return { body: { choices, ...withText }, shown: WORDS.joined([...choices.map((label) => choiceWord(question, label)),...(text === "" ? [] : [text])]) };
  }
  if (given.choice !== undefined) return { body: { choice: given.choice, ...withText }, shown: choiceWord(question, given.choice) };
  return { body: withText, shown: text };
}

/** A task's four actions (ADR 0002 D2), by the word a person sees. */
export type TaskAction = "done" | "runChecksAgain" | "moveToFront" | "close";

/**
 * The actions a task in `state` offers, as the window offers them: Done and
 * Run checks again while it is pending, Done while its review is open, Move to
 * front while it is queued, and Close until it is done or closed. A chain adds
 * Done while its commands run (`mayAccept`, as the server says), and offers Run
 * checks again only once it came to commands.
 */
export function taskActions(
  state: TaskSummary["state"],
  step?: TaskSummary["step"],
  chain: Pick<TaskSummary, "progress"> & { readonly mayAccept?: boolean } = {},
): readonly TaskAction[] {
  const actions: TaskAction[] = [];
  if (state === "pending") actions.push("done");
  if (state === "pending" && mayCheckAgain(chain)) actions.push("runChecksAgain");
  if (state === "working" && (step === "review" || chain.mayAccept === true)) actions.push("done");
  if (state === "queued") actions.push("moveToFront");
  if (state !== "done" && state !== "closed") actions.push("close");
  return actions;
}

const WAITING_PREFIX = "waiting for tasks: ";
const WAITING_SINGLE_PREFIX = "waiting for ";

/**
 * Tasks in `candidates` that wait for `taskId`, read from `after` when known
 * or from the server's queued reason (`waiting for tasks: id1, id2`).
 */
export function waitingForTask(
  taskId: string,
  candidates: readonly (TaskSummary & { readonly after?: readonly string[] })[],
): readonly TaskSummary[] {
  return candidates.filter((candidate) => candidate.id !== taskId && waitsFor(candidate).includes(taskId));
}

/** The ids a task waits for: from `after` when known, else from the server's queued reason. Only queued and pending tasks wait. */
function waitsFor(candidate: TaskSummary & { readonly after?: readonly string[] }): readonly string[] {
  if (candidate.state !== "queued" && candidate.state !== "pending") return [];
  if (candidate.after !== undefined) return candidate.after;
  const line = candidate.reasonLine;
  if (line?.code === "waiting-for-tasks") return line.tasks ?? [];
  const reason = candidate.reason ?? "";
  if (reason.startsWith(WAITING_PREFIX)) {
    return reason
      .slice(WAITING_PREFIX.length)
      .split(",")
      .map((part) => part.trim());
  }
  if (reason.startsWith(WAITING_SINGLE_PREFIX)) return [reason.slice(WAITING_SINGLE_PREFIX.length).trim()];
  return [];
}

/**
 * `waitingForTask` for every task at once: the candidates are read once, and each answer is what
 * `waitingForTask(taskId, candidates)` gives, in the same order.
 */
export function waitingIndex(
  candidates: readonly (TaskSummary & { readonly after?: readonly string[] })[],
): (taskId: string) => readonly TaskSummary[] {
  const waiting = new Map<string, TaskSummary[]>();
  for (const candidate of candidates) {
    for (const id of new Set(waitsFor(candidate))) {
      if (id === candidate.id) continue;
      const list = waiting.get(id);
      if (list === undefined) waiting.set(id, [candidate]);
      else list.push(candidate);
    }
  }
  return (taskId) => waiting.get(taskId) ?? [];
}

/**
 * The approved waiting-task line for list rows and table sublines:
 * ADR 0002 D2 approves "1 task waits for this" and "<count> tasks wait for this".
 */
export function waitingTasksText(count: number): string | undefined {
  if (count < 1) return undefined;
  return count === 1 ? WORDS.oneTaskWaits : WORDS.tasksWait(count);
}
