/**
 * Takes a trigger's events and opens their tasks: an id opens one task, ever.
 * Nothing here knows how the lines came: a command run by the clock writes them
 * now.
 */

import { createHash } from "node:crypto";
import { messageOf } from "../platform/support.ts";
import type { ProjectTaskInput } from "../projects/projects.ts";
import type { JsonObject, ObjectWrite, Store } from "../store/index.ts";
import { triggerId } from "./trigger-consent.ts";
import { triggerMessage, type TriggerEvent } from "./trigger-events.ts";
import type { TriggerSettings } from "./trigger-settings.ts";
import type { Task } from "./types.ts";

export const TRIGGER_STATE_TYPE = "trigger-state";
export const TRIGGER_SEEN_TYPE = "trigger-seen";

const HOUR_MS = 3_600_000;

/** What is kept of one trigger besides the ids it has seen. */
export interface TriggerState {
  /** Whether the first run has noted what was there. */
  readonly noted: boolean;
  readonly lastStartedAt?: number | undefined;
  /** When the last run ended, well or not. */
  readonly lastRanAt?: number | undefined;
  /** The tasks it has opened, ever. */
  readonly opened: number;
  /** When each task of the last hour was opened. */
  readonly openedAt: readonly number[];
  /** The events of the last run that wait for the hourly limit. */
  readonly waiting: number;
  /** The lines of the last run that were no event. */
  readonly refusedLines: number;
  /** Why the last run failed, or could not open a task. */
  readonly failure?: string | undefined;
}

const numberOf = (value: unknown): number | undefined => (typeof value === "number" ? value : undefined);

export function readTriggerState(store: Store, project: string, trigger: string): TriggerState {
  const data = store.get(TRIGGER_STATE_TYPE, triggerId(project, trigger))?.data;
  const openedAt = data?.["openedAt"];
  const lastStartedAt = numberOf(data?.["lastStartedAt"]);
  const lastRanAt = numberOf(data?.["lastRanAt"]);
  const failure = data?.["failure"];
  return {
    noted: data?.["noted"] === true,
    opened: numberOf(data?.["opened"]) ?? 0,
    openedAt: Array.isArray(openedAt) ? openedAt.filter((item) => typeof item === "number") : [],
    waiting: numberOf(data?.["waiting"]) ?? 0,
    refusedLines: numberOf(data?.["refusedLines"]) ?? 0,
    ...(lastStartedAt === undefined ? {} : { lastStartedAt }),
    ...(lastRanAt === undefined ? {} : { lastRanAt }),
    ...(typeof failure === "string" ? { failure } : {}),
  };
}

function stateWrite(project: string, trigger: string, state: TriggerState) {
  const data: JsonObject = {
    noted: state.noted,
    opened: state.opened,
    openedAt: [...state.openedAt],
    waiting: state.waiting,
    refusedLines: state.refusedLines,
    ...(state.lastStartedAt === undefined ? {} : { lastStartedAt: state.lastStartedAt }),
    ...(state.lastRanAt === undefined ? {} : { lastRanAt: state.lastRanAt }),
    ...(state.failure === undefined ? {} : { failure: state.failure }),
  };
  return { type: TRIGGER_STATE_TYPE, id: triggerId(project, trigger), data };
}

export function writeTriggerState(store: Store, project: string, trigger: string, state: TriggerState): void {
  const write = stateWrite(project, trigger, state);
  store.put(write.type, write.id, write.data, "trigger:state");
}

/** An event's id may be any text, so its object is named by its hash. */
const seenId = (project: string, trigger: string, event: string): string =>
  `${triggerId(project, trigger)}/${createHash("sha256").update(event).digest("hex")}`;

function seenWrite(project: string, trigger: string, event: string, at: number, task?: string): ObjectWrite {
  return {
    type: TRIGGER_SEEN_TYPE,
    id: seenId(project, trigger, event),
    data: { id: event, at, ...(task === undefined ? {} : { task }) },
  };
}

export interface TriggerIntake {
  readonly store: Store;
  /** Opens a task with `also` stored in the task's own write. */
  readonly open: (input: ProjectTaskInput, also: readonly ObjectWrite[]) => Task;
  readonly newId: () => string;
}

export interface TakenEvents {
  readonly project: string;
  readonly name: string;
  readonly trigger: TriggerSettings;
  readonly events: readonly TriggerEvent[];
  /** How many lines of the run were no event. */
  readonly refusedLines: number;
  readonly now: number;
}

/**
 * Takes what one run listed. The first run notes it all and opens nothing;
 * after that each unseen id opens a task, at most `mostPerHour` in an hour,
 * in the order given. What is over the limit is not noted, so a later run that
 * lists it again opens it. The task and its id are one write, so a crash
 * neither loses nor doubles one. Returns what a task's opening failed with.
 */
export function takeEvents(intake: TriggerIntake, taken: TakenEvents): string | undefined {
  const { project, name, trigger, now } = taken;
  const byId = new Map<string, TriggerEvent>();
  for (const event of taken.events) if (!byId.has(event.id)) byId.set(event.id, event);
  const unseen = [...byId.values()].filter(
    (event) => intake.store.get(TRIGGER_SEEN_TYPE, seenId(project, name, event.id)) === undefined,
  );
  const before = readTriggerState(intake.store, project, name);
  let state: TriggerState = {
    ...before,
    lastRanAt: now,
    openedAt: before.openedAt.filter((at) => at > now - HOUR_MS),
    waiting: 0,
    refusedLines: taken.refusedLines,
    failure: undefined,
  };
  if (!state.noted) {
    // A first output of which no line is an event says nothing of what is there.
    state = { ...state, noted: byId.size > 0 || taken.refusedLines === 0 };
    intake.store.putMany(
      [...unseen.map((event) => seenWrite(project, name, event.id, now)), stateWrite(project, name, state)],
      "trigger:noted",
    );
    return undefined;
  }
  const room = Math.max(0, trigger.mostPerHour - state.openedAt.length);
  state = { ...state, waiting: Math.max(0, unseen.length - room) };
  for (const event of unseen.slice(0, room)) {
    const id = intake.newId();
    const next: TriggerState = { ...state, opened: state.opened + 1, openedAt: [...state.openedAt, now] };
    try {
      intake.open(
        {
          id,
          owner: { type: "project", id: project },
          opener: { type: "trigger", id: name },
          title: event.title,
          message: triggerMessage(project, name, event),
          sender: { type: "server" },
          kind: trigger.kind,
          ...(trigger.queue === undefined ? {} : { rules: { queue: trigger.queue } }),
        },
        [seenWrite(project, name, event.id, now, id), stateWrite(project, name, next)],
      );
    } catch (error) {
      const failure = `no task could be opened: ${messageOf(error)}`;
      writeTriggerState(intake.store, project, name, { ...state, failure });
      return failure;
    }
    state = next;
  }
  writeTriggerState(intake.store, project, name, state);
  return undefined;
}
