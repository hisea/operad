// The tasks the app holds, by id, for the chips of a chat's text (./taskchip.tsx): every list of tasks, every
// task and every inbox the app reads on its way to a page is noted here, and a chip shows the task as it was
// last noted. Each id has signals of its own, so a change of one task draws the chips of that task and nothing else,
// and a text asks only whether an id is known, which changes once.
import { signal, untracked, type Signal } from "nsh";
import type { CheckResult, Inbox, OperadClient, TaskDetail, TaskSummary } from "../src/api/operad-api";
import { modelNameIn } from "../src/logic/modelnames";

/** A task as the app last read it, and the result of its latest check when that was read for this very state of it. */
export interface Held {
  readonly task: TaskSummary;
  readonly check?: CheckResult;
}

const tasks = new Map<string, Signal<Held | undefined>>();
const checks = new Map<string, { readonly updatedAt: number; readonly check: CheckResult }>();
const known = new Map<string, Signal<boolean>>();

function taskSignal(id: string): Signal<Held | undefined> {
  const have = tasks.get(id);
  if (have !== undefined) return have;
  const made = signal<Held | undefined>(undefined);
  tasks.set(id, made);
  return made;
}

function knownSignal(id: string): Signal<boolean> {
  const have = known.get(id);
  if (have !== undefined) return have;
  const made = signal(false);
  known.set(id, made);
  return made;
}

/** The task of an id as the app holds it, for a view to read (reactive). */
export function heldTask(id: string): Held | undefined {
  return taskSignal(id)();
}

/** Whether the app holds the task of an id (reactive; it changes once for an id). */
export function isHeld(id: string): boolean {
  return knownSignal(id)();
}

// What decides how a task shows its steps and its state: nothing else of it makes a chip draw again.
function sameShown(a: TaskSummary, b: TaskSummary): boolean {
  return a === b || (a.state === b.state && a.step === b.step && a.updatedAt === b.updatedAt && a.chat === b.chat && a.title === b.title && a.reviewOf === b.reviewOf && JSON.stringify(a.progress) === JSON.stringify(b.progress) && JSON.stringify(a.steps) === JSON.stringify(b.steps) && JSON.stringify(a.reason) === JSON.stringify(b.reason) && JSON.stringify(a.reasonLine) === JSON.stringify(b.reasonLine));
}

function held(task: TaskSummary): Held {
  const check = checks.get(task.id);
  return check !== undefined && check.updatedAt === task.updatedAt ? { task, check: check.check } : { task };
}

/** Notes tasks the app read; one older than the one held is not taken. */
export function noteTasks(list: readonly TaskSummary[]): void {
  for (const task of list) {
    const place = taskSignal(task.id);
    const now = untrackedHeld(place);
    if (now !== undefined && (task.updatedAt < now.task.updatedAt || sameShown(now.task, task))) continue;
    place.set(held(task));
    knownSignal(task.id).set(true);
  }
}

/** The task a detail is, as a list has it. */
function summaryOf(detail: TaskDetail): TaskSummary {
  const modelDisplayName = modelNameIn(detail);
  return {
    id: detail.id,
    ...(detail.title === undefined ? {} : { title: detail.title }),
    owner: detail.owner,
    state: detail.state,
    ...(detail.reason === undefined ? {} : { reason: detail.reason }),
    ...(detail.reasonLine === undefined ? {} : { reasonLine: detail.reasonLine }),
    ...(detail.step === undefined ? {} : { step: detail.step }),
    queue: detail.queue,
    ...(detail.model === undefined ? {} : { model: detail.model }),
    ...(modelDisplayName === undefined ? {} : { modelDisplayName }),
    chat: detail.chat,
    ...(detail.reviewOf === undefined ? {} : { reviewOf: detail.reviewOf }),
    ...(detail.progress === undefined ? {} : { progress: detail.progress }),
    ...(detail.steps === undefined ? {} : { steps: detail.steps }),
    createdAt: detail.createdAt,
    updatedAt: detail.updatedAt,
  };
}

/** Notes a task read with its detail, and the result of its latest check. */
export function noteDetail(detail: TaskDetail): void {
  if (detail.check !== undefined) checks.set(detail.id, { updatedAt: detail.updatedAt, check: detail.check });
  const place = tasks.get(detail.id);
  // A task the app holds follows its detail; one it does not is not made held by it.
  if (place === undefined || untrackedHeld(place) === undefined) return;
  noteTasks([summaryOf(detail)]);
  // Read again: the detail's summary may be the one held now.
  const now = untrackedHeld(place);
  if (now === undefined || detail.check === undefined || now.task.updatedAt !== detail.updatedAt || now.check === detail.check) return;
  place.set(held(now.task));
}

/** How many chat pages are open, and the desktop's by their chats: the app follows the tasks it holds only while there are some, whether or not a chip is on screen. */
export const openChats: { count: number; chats: readonly string[] } = { count: 0, chats: [] };

// The ended tasks are read once for the app, when a chat shows an id the app does not know; a task that ends later is held already.
let endedRead: Promise<void> | undefined;
// Moves when the ended list may be read once more, so open texts ask again after a reconnection.
const endedAgain = signal(0);

/** A value that moves each time the ended tasks may be read once more; a text reads it to ask again after a reconnection. */
export function endedAgainOf(): number {
  return endedAgain();
}

/** Reads the list of done and closed tasks once (until the app reconnects or meets another server); later calls do nothing. */
export function readEnded(client: OperadClient): void {
  if (endedRead !== undefined) return;
  endedRead = client.listTasks({ state: ["done", "closed"] }).then(
    (list) => noteTasks(list?.tasks ?? []),
    () => undefined,
  );
}

/** The list of ended tasks may be read once more, as the app has been away. */
export function forgetEnded(): void {
  endedRead = undefined;
  endedAgain.update((count) => count + 1);
}

/**
 * The tasks to read again after a change of the server's: those the change names that the app holds, and
 * after a reconnection (what changed while the stream was away is not known) every one that is not over.
 */
export function changedHeld(change: { readonly reconnected: boolean; readonly events: readonly { readonly type: string; readonly task?: string }[] }): readonly string[] {
  const open = [...tasks].flatMap(([id, place]) => {
    const now = untrackedHeld(place);
    return now !== undefined && now.task.state !== "done" && now.task.state !== "closed" ? [id] : [];
  });
  if (change.reconnected) return open;
  const named = new Set(change.events.flatMap((event) => (event.type === "task" && event.task !== undefined ? [event.task] : [])));
  return [...tasks.keys()].filter((id) => named.has(id) && untrackedHeld(taskSignal(id)) !== undefined);
}

/** The tasks of another server are not these: no id is held. */
export function forgetTasks(): void {
  forgetEnded();
  checks.clear();
  for (const place of tasks.values()) place.set(undefined);
  for (const place of known.values()) place.set(false);
}

function untrackedHeld(place: Signal<Held | undefined>): Held | undefined {
  return untracked(() => place());
}

function noteInbox(inbox: Inbox): void {
  noteTasks(inbox.items.flatMap((item) => (item.kind === "task" ? [item.task] : item.kind === "question" && item.task !== undefined ? [item.task] : [])));
}

/** The client with every task it reads noted: the lists, a task's detail, the inbox and what a task's action answers. */
export function heldClient(client: OperadClient): OperadClient {
  const noting =
    <Args extends readonly unknown[]>(read: (...args: Args) => Promise<TaskSummary>) =>
    async (...args: Args): Promise<TaskSummary> => {
      const task = await read(...args);
      noteTasks([task]);
      return task;
    };
  return {
    ...client,
    listTasks: async (query, signal) => {
      const list = await client.listTasks(query, signal);
      noteTasks(list.tasks);
      return list;
    },
    readInbox: async (signal) => {
      const inbox = await client.readInbox(signal);
      noteInbox(inbox);
      return inbox;
    },
    readTask: async (task, signal) => {
      const detail = await client.readTask(task, signal);
      noteDetail(detail);
      return detail;
    },
    closeTask: noting(client.closeTask),
    doneTask: noting(client.doneTask),
    moveTaskToFront: noting(client.moveTaskToFront),
    openTask: noting(client.openTask),
    runChecksAgain: noting(client.runChecksAgain),
  };
}
