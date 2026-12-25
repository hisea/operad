// What a project's pixel room shows (desktop/design/pixel/README.md, The room): from the project's tasks, a list of
// things with a place, a picture and the task a press opens. A task is a thing, an agent is a person. Everything is
// decided here, in the room's own native pixels (320 x 180); the view only draws the list at the size rooms.ts decides,
// 1 time or more, in half steps where those are sharp. Nothing is asked of the server: it reads the project's task list
// and the questions the app already holds.
import type { TaskState, TaskSummary } from "../api/operad-api";
import { chainFailed, chainIdOf, chainRows } from "./chain";
import { taskListRows } from "./tasks";

export const ROOM_SIZE = { width: 320, height: 180 } as const;

/** The strip of a person: its agent's own, or the one of every other agent. */
export type AgentStrip = "agent-claude" | "agent-codex" | "agent-pi" | "agent-other";
export type RoomPicture = AgentStrip | "desk-machine" | "pile-1" | "pile-2" | "pile-3" | "folder-waits" | "folder-failed" | "bell-rings";

/**
 * The places of the room in the order they are drawn: what stands lower on the floor is later, over what stands
 * higher. A thing keeps its slot while it stands, so the view keeps it.
 */
export const ROOM_SLOTS = [
  "bell", "folder-0", "folder-1", "pile-0", "pile-1", "machine", "pile-2", "desk-0", "reviewer", "failed", "desk-1", "desk-2", "desk-3",
] as const;
export type RoomSlot = (typeof ROOM_SLOTS)[number];

export interface RoomThing {
  readonly slot: RoomSlot;
  readonly picture: RoomPicture;
  /** The top left corner and the size of one frame. */
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  /** Four frames side by side that turn, in a person's time or the machine desk's; absent for a still picture. */
  readonly moves?: "person" | "machine";
  /** The task a press opens: that of a person or of the machine desk. */
  readonly task?: TaskSummary;
  /** A person: the screen reader and the keyboard get it as a button. */
  readonly person?: boolean;
}

/** Who sits where, by the id of the task worked on; given back to keep each at its desk. */
export interface RoomSeats {
  readonly desks: readonly (string | undefined)[];
  readonly reviewer?: string | undefined;
  readonly machine?: string | undefined;
}

export interface PixelRoom {
  /** In the order they are drawn: what stands lower on the floor comes later, over what stands higher. */
  readonly things: readonly RoomThing[];
  readonly seats: RoomSeats;
  /** The line under the room, as the task list counts; absent for a project with no task. */
  readonly counts?: { readonly queued: number; readonly working: number; readonly pending: number } | undefined;
}

export interface RoomSources {
  /** Whether a question of the task waits for the person. */
  readonly asking: (task: TaskSummary) => boolean;
  /** The ids of the scheduled tasks themselves, which are in no list. */
  readonly templates?: ReadonlySet<string> | undefined;
}

export const NO_SEATS: RoomSeats = { desks: [] };

// Places: x the middle of a thing, y its lower edge (the README's table).
type Place = readonly [x: number, y: number];
const DESKS: readonly (readonly [RoomSlot, Place])[] = [
  ["desk-0", [92, 134]],
  ["desk-1", [128, 152]],
  ["desk-2", [92, 168]],
  ["desk-3", [166, 170]],
];
const REVIEWER: Place = [206, 136];
const MACHINE: Place = [150, 126];
const BELL: Place = [268, 80];
const FOLDER: Place = [252, 96];
// With a second folder the first stands aside (board PixelGameRooms).
const FOLDERS: readonly (readonly [RoomSlot, Place])[] = [
  ["folder-0", [246, 96]],
  ["folder-1", [258, 99]],
];
const FAILED_FOLDER: Place = [262, 136];
const PILE: Place = [40, 116];
// Above 12 tasks three piles stand, as on board PixelGameRooms.
const MANY_PILES: readonly (readonly [RoomSlot, RoomPicture, Place])[] = [
  ["pile-0", "pile-3", [36, 116]],
  ["pile-1", "pile-3", [58, 124]],
  ["pile-2", "pile-2", [26, 132]],
];

const CELL = 64;
const STILL: Readonly<Partial<Record<RoomPicture, readonly [width: number, height: number]>>> = {
  "pile-1": [28, 18],
  "pile-2": [29, 27],
  "pile-3": [29, 37],
  "folder-waits": [28, 22],
  "folder-failed": [34, 25],
  "bell-rings": [21, 19],
};

/** The reasons a pending task with no chain gives when its last step failed; a chain says it by its links. */
const FAILED_CODES: ReadonlySet<string> = new Set([
  "agent-stopped",
  "check-failed",
  "checks-failed",
  "checks-not-passed",
  "link-changed-files",
  "link-could-not-be-opened",
  "link-failed",
  "merge-failed",
  "prepare-failed",
  "review-failed",
  "step-failed",
]);

function lastStepFailed(task: TaskSummary): boolean {
  if (task.state !== "pending") return false;
  return chainFailed(task) || (task.reasonLine !== undefined && FAILED_CODES.has(task.reasonLine.code));
}

/** Whether a working task's step waits, so nothing of it runs. An older server says so only by a full queue's line. */
function stepStalled(task: TaskSummary): boolean {
  return task.stepWaits === true || task.reasonLine?.code === "queue-full" || /^queue ".*" is full$/.test(task.reason ?? "");
}

/** Whether an agent runs for the task now. */
function agentRuns(task: TaskSummary): boolean {
  return task.state === "working" && task.step === "work" && !stepStalled(task);
}

function stripOf(agent: string | undefined): AgentStrip {
  return agent === "claude" || agent === "codex" || agent === "pi" ? `agent-${agent}` : "agent-other";
}

function still(slot: RoomSlot, picture: RoomPicture, [x, y]: Place): RoomThing {
  const [width, height] = STILL[picture] ?? [CELL, CELL];
  return { slot, picture, left: x - Math.floor(width / 2), top: y - height, width, height };
}

/** A figure stands on the bottom row of its cell, the row at `y` (board PixelGameProject). */
function seated(slot: RoomSlot, picture: RoomPicture, [x, y]: Place, moves: "person" | "machine", task: TaskSummary): RoomThing {
  return { slot, picture, left: x - CELL / 2, top: y - CELL + 1, width: CELL, height: CELL, moves, task, ...(moves === "person" ? { person: true } : {}) };
}

interface Running {
  /** The task worked on, which a press opens. */
  readonly task: TaskSummary;
  readonly agent: string | undefined;
}

const byAge = (a: { readonly task: TaskSummary }, b: { readonly task: TaskSummary }): number =>
  a.task.createdAt - b.task.createdAt || (a.task.id < b.task.id ? -1 : a.task.id > b.task.id ? 1 : 0);

/**
 * Who writes and who reviews now, by the id of the task worked on. The agent of a chain's link that is a task of its
 * own works on the chain, and the chain's task then has no person of its own; so does a task whose review runs.
 */
function runningAgents(tasks: readonly TaskSummary[]): { writers: Map<string, Running>; reviewers: Map<string, Running> } {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const reviewed = new Set<string>();
  const linked = new Set<string>();
  for (const task of tasks) {
    if (task.state === "done" || task.state === "closed") continue;
    if (task.reviewOf !== undefined) reviewed.add(task.reviewOf);
    else {
      const chain = chainIdOf(task.id, tasks);
      if (chain !== undefined) linked.add(chain);
    }
  }
  const writers = new Map<string, Running>();
  const reviewers = new Map<string, Running>();
  for (const task of tasks) {
    if (!agentRuns(task)) continue;
    if (task.reviewOf !== undefined) {
      const of = byId.get(task.reviewOf) ?? task;
      reviewers.set(of.id, { task: of, agent: task.agent });
      continue;
    }
    const chain = chainIdOf(task.id, tasks);
    const of = chain === undefined ? task : byId.get(chain);
    if (of === undefined || (chain === undefined && (reviewed.has(task.id) || linked.has(task.id)))) continue;
    writers.set(of.id, { task: of, agent: task.agent });
  }
  return { writers, reviewers };
}

/** Whoever sat keeps the desk; a free one goes to the oldest task without one. */
function seatWriters(writers: ReadonlyMap<string, Running>, before: RoomSeats): (string | undefined)[] {
  const desks = DESKS.map((_, at) => {
    const id = before.desks[at];
    return id !== undefined && writers.has(id) ? id : undefined;
  });
  const waiting = [...writers.values()].filter((one) => !desks.includes(one.task.id)).sort(byAge);
  for (let at = 0; at < desks.length; at += 1) {
    if (desks[at] === undefined) desks[at] = waiting.shift()?.task.id;
  }
  return desks;
}

/** The one at a single desk: the one that sat there while it may, else the oldest task's. */
function oneOf(candidates: ReadonlyMap<string, Running>, before: string | undefined): Running | undefined {
  const kept = before === undefined ? undefined : candidates.get(before);
  return kept ?? [...candidates.values()].sort(byAge)[0];
}

function piles(queued: number): readonly RoomThing[] {
  if (queued === 0) return [];
  if (queued > 12) return MANY_PILES.map(([slot, picture, place]) => still(slot, picture, place));
  return [still("pile-0", queued <= 2 ? "pile-1" : queued <= 6 ? "pile-2" : "pile-3", PILE)];
}

/** The room of a project with these tasks, keeping at their desks those who sat `before`. */
export function pixelRoom(tasks: readonly TaskSummary[], sources: RoomSources, before: RoomSeats = NO_SEATS): PixelRoom {
  const templates = sources.templates;
  const all = templates === undefined ? tasks : tasks.filter((task) => !templates.has(task.id));
  const rows = taskListRows(chainRows(all), { asking: sources.asking });
  const count = (state: TaskState): number => rows.filter((task) => task.state === state).length;
  const queued = count("queued");

  const failed = rows.filter(lastStepFailed);
  // A pending task that did not fail waits to be accepted; a working one waits when its agent asks.
  const waits = rows.filter((task) => !lastStepFailed(task) && (task.state === "pending" || (task.state === "working" && sources.asking(task))));

  const { writers, reviewers } = runningAgents(all);
  const desks = seatWriters(writers, before);
  const reviewer = oneOf(reviewers, before.reviewer);
  const commands = new Map<string, Running>(
    chainRows(all)
      .filter((task) => task.reviewOf === undefined && task.state === "working" && (task.step === "prepare" || task.step === "check" || task.step === "merge") && !stepStalled(task))
      .map((task) => [task.id, { task, agent: undefined }]),
  );
  const machine = oneOf(commands, before.machine);

  const things: RoomThing[] = [];
  if (waits.length > 0) {
    things.push(still("bell", "bell-rings", BELL));
    if (waits.length === 1) things.push(still("folder-0", "folder-waits", FOLDER));
    else things.push(...FOLDERS.map(([slot, place]) => still(slot, "folder-waits", place)));
  }
  things.push(...piles(queued));
  if (machine !== undefined) things.push(seated("machine", "desk-machine", MACHINE, "machine", machine.task));
  desks.forEach((id, at) => {
    const writer = id === undefined ? undefined : writers.get(id);
    const desk = DESKS[at];
    if (writer !== undefined && desk !== undefined) things.push(seated(desk[0], stripOf(writer.agent), desk[1], "person", writer.task));
  });
  if (reviewer !== undefined) things.push(seated("reviewer", stripOf(reviewer.agent), REVIEWER, "person", reviewer.task));
  if (failed.length > 0) things.push(still("failed", "folder-failed", FAILED_FOLDER));

  return {
    things: things.sort((a, b) => ROOM_SLOTS.indexOf(a.slot) - ROOM_SLOTS.indexOf(b.slot)),
    seats: { desks, reviewer: reviewer?.task.id, machine: machine?.task.id },
    counts: tasks.length === 0 ? undefined : { queued, working: count("working"), pending: count("pending") },
  };
}
