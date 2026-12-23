/**
 * The day as GET /v1/today and the today tool give it: for each project the
 * tasks merged or done today, the inbox entries waiting for the person now,
 * the counts of tasks working now and opened today, and the tasks a check or
 * a review sent back today. It reads only the rows the day needs and the
 * active tasks, by their indexes, never the whole task or fact history.
 */

import type { Bots } from "../bots/index.ts";
import type { ModelCatalog } from "../agents/index.ts";
import type { Chats } from "../chats/index.ts";
import { isRecord } from "../platform/support.ts";
import type { JsonObject, ListOptions, Store, StoredObject } from "../store/index.ts";
import { TASK_RETURN_OBJECT_TYPE } from "../store/index.ts";
import { TASK_OBJECT_TYPE } from "../tasks/persistence.ts";
import { isZone, localZone, startOfDay } from "../tasks/schedule.ts";
import type { TaskChange, Tasks } from "../tasks/types.ts";
import { inboxRead, type InboxEntry, type InboxTaskFound } from "./inbox.ts";
import type { ServedProject } from "./tools.ts";

type Json = Record<string, unknown>;

/** The most entries of each list the today answer gives; its count is all of them. */
export const TODAY_LIST_LIMIT = 50;

/** A refusal of the day's time zone or request. */
export class TodayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TodayError";
  }
}

export interface TodayOptions {
  readonly served: readonly ServedProject[];
  readonly store: Store;
  readonly chats: Chats;
  readonly now: number;
  readonly zone?: string | undefined;
  readonly tasks?: Tasks | undefined;
  readonly bots?: Bots | undefined;
  readonly models?: ModelCatalog | undefined;
}

interface ProjectToday {
  readonly project: string;
  readonly working: number;
  readonly opened: number;
  readonly waiting: readonly Json[];
  readonly waitingCount: number;
  readonly merged: readonly Json[];
  readonly mergedCount: number;
  readonly sentBack: readonly Json[];
  readonly sentBackCount: number;
}

interface SentBackCount {
  readonly id: string;
  readonly title?: string | undefined;
  readonly state?: string | undefined;
  readonly step?: string | undefined;
  times: number;
  check: number;
  review: number;
  latestAt: number;
}

interface ReturnEvent {
  readonly target: StoredObject;
  readonly by: string;
  readonly at: number;
}

const PAGE_LIMIT = 1000;

function listAll(store: Store, type: string, options: ListOptions = {}): readonly StoredObject[] {
  const rows: StoredObject[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = store.list(type, {
      ...options,
      ...(cursor === undefined ? {} : { cursor }),
      limit: PAGE_LIMIT,
    });
    rows.push(...page.objects);
    if (page.next === undefined) return rows;
    cursor = page.next;
  }
}

function textOf(data: JsonObject, field: string): string | undefined {
  const value = data[field];
  return typeof value === "string" ? value : undefined;
}

function numberOf(data: JsonObject, field: string): number | undefined {
  const value = data[field];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function isLinkTask(data: JsonObject): boolean {
  return data["review"] !== undefined || data["treeOf"] !== undefined;
}

function projectOf(data: JsonObject, served: ReadonlySet<string>): string | undefined {
  if (data["ownerType"] !== "project") return undefined;
  const id = data["ownerId"];
  return typeof id === "string" && served.has(id) ? id : undefined;
}

function changeOf(data: JsonObject): TaskChange | undefined {
  const value = data["change"];
  if (!isRecord(value)) return undefined;
  const files = numberOf(value, "files");
  const added = numberOf(value, "added");
  const removed = numberOf(value, "removed");
  if (files === undefined || added === undefined || removed === undefined) return undefined;
  return { files, added, removed };
}

function linkParentOf(data: JsonObject): string | undefined {
  const review = data["review"];
  if (isRecord(review) && typeof review["of"] === "string") return review["of"];
  return textOf(data, "treeOf");
}

function waitingOf(entries: readonly InboxEntry[], project: string): readonly InboxEntry[] {
  return entries.filter(
    (entry) =>
      entry.project === project &&
      entry.task?.review === undefined &&
      entry.task?.treeOf === undefined,
  );
}

function countWorking(active: readonly InboxTaskFound[], project: string): number {
  let count = 0;
  for (const found of active) {
    if (found.project?.id !== project) continue;
    if (found.task.state !== "working") continue;
    if (found.task.review !== undefined || found.task.treeOf !== undefined) continue;
    count += 1;
  }
  return count;
}

function mergedOf(
  rows: readonly StoredObject[],
  project: string,
  from: number,
  to: number,
): readonly Json[] {
  const found: { readonly endedAt: number; readonly item: Json }[] = [];
  for (const { id, data } of rows) {
    if (projectOf(data, new Set([project])) !== project) continue;
    if (isLinkTask(data)) continue;
    const endedAt = numberOf(data, "stepAt") ?? numberOf(data, "updatedAt");
    const createdAt = numberOf(data, "createdAt");
    if (endedAt === undefined || createdAt === undefined) continue;
    if (endedAt < from || endedAt > to) continue;
    const title = textOf(data, "title");
    const change = changeOf(data);
    found.push({
      endedAt,
      item: {
        id,
        ...(title === undefined ? {} : { title }),
        endedAt,
        tookMs: Math.max(0, endedAt - createdAt),
        ...(change === undefined ? {} : { change }),
      },
    });
  }
  found.sort((left, right) => right.endedAt - left.endedAt || String(left.item["id"]).localeCompare(String(right.item["id"])));
  return found.map(({ item }) => item);
}

function sentBackOf(
  events: readonly ReturnEvent[],
  project: string,
  from: number,
  to: number,
): readonly Json[] {
  const counts = new Map<string, SentBackCount>();
  for (const event of events) {
    if (projectOf(event.target.data, new Set([project])) !== project) continue;
    if (isLinkTask(event.target.data)) continue;
    if (event.at < from || event.at > to) continue;
    const id = event.target.id;
    const current = counts.get(id) ?? {
      id,
      ...(textOf(event.target.data, "title") === undefined
        ? {}
        : { title: textOf(event.target.data, "title") }),
      state: textOf(event.target.data, "state"),
      step: textOf(event.target.data, "step"),
      times: 0,
      check: 0,
      review: 0,
      latestAt: event.at,
    };
    counts.set(id, {
      ...current,
      times: current.times + 1,
      check: current.check + (event.by === "check" ? 1 : 0),
      review: current.review + (event.by === "review" ? 1 : 0),
      latestAt: Math.max(current.latestAt, event.at),
    });
  }
  return [...counts.values()]
    .sort((left, right) => right.times - left.times || right.latestAt - left.latestAt || left.id.localeCompare(right.id))
    .map(({ id, title, state, step, times, check, review }) => ({
      id,
      ...(title === undefined ? {} : { title }),
      ...(state === undefined ? {} : { state }),
      ...(step === undefined ? {} : { step }),
      times,
      by: { check, review },
    }));
}

/** The day as one answer, from the one function behind GET /v1/today and the today tool. */
export async function todayStatus(options: TodayOptions): Promise<Json> {
  const zone = options.zone ?? localZone();
  if (!isZone(zone)) throw new TodayError(`there is no time zone "${zone}"`);
  const from = startOfDay(zone, options.now);
  const to = options.now;
  const served = options.served;
  const servedIds = new Set(served.map((project) => project.id));

  const read = await inboxRead({
    store: options.store,
    chats: options.chats,
    projects: served,
    ...(options.tasks === undefined ? {} : { tasks: options.tasks }),
    ...(options.bots === undefined ? {} : { bots: options.bots }),
    ...(options.models === undefined ? {} : { models: options.models }),
  });

  const opened = new Map<string, number>();
  for (const { data } of listAll(options.store, TASK_OBJECT_TYPE, { range: { createdAt: { from, to } } })) {
    const project = projectOf(data, servedIds);
    if (project === undefined || isLinkTask(data)) continue;
    opened.set(project, (opened.get(project) ?? 0) + 1);
  }

  const doneRows = listAll(options.store, TASK_OBJECT_TYPE, {
    where: { state: "done" },
    range: { updatedAt: { from, to } },
  });

  const taskCache = new Map<string, StoredObject | undefined>();
  const taskOf = (id: string): StoredObject | undefined => {
    if (taskCache.has(id)) return taskCache.get(id);
    const found = options.store.get(TASK_OBJECT_TYPE, id);
    taskCache.set(id, found);
    return found;
  };
  const events: ReturnEvent[] = [];
  for (const { data } of listAll(options.store, TASK_RETURN_OBJECT_TYPE, { range: { at: { from, to } } })) {
    const taskId = textOf(data, "taskId");
    const by = textOf(data, "by");
    const at = numberOf(data, "at");
    if (taskId === undefined || by === undefined || at === undefined) continue;
    const own = taskOf(taskId);
    if (own === undefined) continue;
    const parent = isLinkTask(own.data) ? linkParentOf(own.data) : undefined;
    const target = parent === undefined ? own : taskOf(parent);
    if (target === undefined) continue;
    events.push({ target, by, at });
  }

  const projects: ProjectToday[] = served.map((project) => {
    const id = project.id;
    const waiting = waitingOf(read.entries, id);
    const merged = mergedOf(doneRows, id, from, to);
    const sentBack = sentBackOf(events, id, from, to);
    return {
      project: id,
      working: countWorking(read.active, id),
      opened: opened.get(id) ?? 0,
      waiting: waiting.slice(0, TODAY_LIST_LIMIT).map((entry) => entry.item),
      waitingCount: waiting.length,
      merged: merged.slice(0, TODAY_LIST_LIMIT),
      mergedCount: merged.length,
      sentBack: sentBack.slice(0, TODAY_LIST_LIMIT),
      sentBackCount: sentBack.length,
    };
  });

  return { projects };
}
