/**
 * Calendar rules for a task's start time (ADR 0002 D7): which days of the
 * week, what time and which time zone. Plain functions on numbers; nothing
 * here reads the clock, so a caller passes the time it means.
 *
 * Daylight saving, decided here:
 * - A time that does not exist that day (the clock jumps over it) happens
 *   once, as that wall time read with the offset before the jump: 02:30 on
 *   a day the clock goes from 02:00 to 03:00 is 03:30.
 * - A time that comes twice (the clock goes back) happens once, the first
 *   time it comes.
 */

import { TaskRuleError } from "./errors.ts";
import type { TaskStart } from "./types.ts";

/** A calendar start rule: days are 1 (Monday) to 7 (Sunday). */
export interface CalendarRule {
  readonly days: readonly number[];
  /** The wall time, "HH:MM", 24 hours. */
  readonly time: string;
  /** An IANA time zone name; the computer's when absent. */
  readonly zone?: string | undefined;
}

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** The computer's time zone. */
export function localZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Whether a name is an IANA zone this runtime knows. */
export function isZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

/** Reads "HH:MM" as minutes since midnight, or undefined when it is not one. */
export function minutesOf(time: string): number | undefined {
  const found = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (found === null) return undefined;
  return Number(found[1]) * 60 + Number(found[2]);
}

/** Checks a rule, naming the first thing wrong. */
export function assertCalendarRule(value: unknown): asserts value is CalendarRule {
  if (typeof value !== "object" || value === null) {
    throw new TaskRuleError("start must be an object");
  }
  const rule = value as { days?: unknown; time?: unknown; zone?: unknown };
  if (!Array.isArray(rule.days) || rule.days.length === 0) {
    throw new TaskRuleError("start.days must name at least one day, 1 (Monday) to 7 (Sunday)");
  }
  for (const day of rule.days) {
    if (typeof day !== "number" || !Number.isInteger(day) || day < 1 || day > 7) {
      throw new TaskRuleError("start.days holds only 1 (Monday) to 7 (Sunday)");
    }
  }
  if (new Set(rule.days).size !== rule.days.length) {
    throw new TaskRuleError("start.days names a day twice");
  }
  if (typeof rule.time !== "string" || minutesOf(rule.time) === undefined) {
    throw new TaskRuleError('start.time must be a time of day like "09:00"');
  }
  if (rule.zone !== undefined && (typeof rule.zone !== "string" || !isZone(rule.zone))) {
    throw new TaskRuleError("start.zone must be an IANA time zone name such as Europe/Paris");
  }
}

interface Civil {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
}

const formats = new Map<string, Intl.DateTimeFormat>();

function formatOf(zone: string): Intl.DateTimeFormat {
  let format = formats.get(zone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formats.set(zone, format);
  }
  return format;
}

/** The wall clock of a zone at an instant. */
function civilAt(zone: string, instant: number): Civil {
  const parts: Record<string, number> = {};
  for (const part of formatOf(zone).formatToParts(new Date(instant))) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return {
    year: parts.year ?? 0,
    month: parts.month ?? 1,
    day: parts.day ?? 1,
    hour: parts.hour ?? 0,
    minute: parts.minute ?? 0,
  };
}

/** The offset of a zone from UTC at an instant, in milliseconds. */
function offsetAt(zone: string, instant: number): number {
  const civil = civilAt(zone, instant);
  const wall = Date.UTC(civil.year, civil.month - 1, civil.day, civil.hour, civil.minute);
  // The instant without its seconds, so the two are on the same minute.
  const minute = Math.floor(instant / MINUTE_MS) * MINUTE_MS;
  return wall - minute;
}

/**
 * The instant a date's wall time happens in a zone: once for an ordinary
 * time, the first of two for a time that comes twice, and the time read with
 * the offset before the jump for a time that does not exist.
 */
function instantOf(zone: string, date: number, minutes: number): number {
  const wall = date + minutes * MINUTE_MS;
  const before = offsetAt(zone, wall - DAY_MS);
  const after = offsetAt(zone, wall + DAY_MS);
  if (before === after) return wall - before;
  const early = wall - before;
  const late = wall - after;
  const earlyHolds = offsetAt(zone, early) === before;
  const lateHolds = offsetAt(zone, late) === after;
  if (earlyHolds && lateHolds) return Math.min(early, late);
  if (earlyHolds) return early;
  if (lateHolds) return late;
  return early;
}

/** The instant local midnight begins the day of `now` in `zone`. */
export function startOfDay(zone: string, now: number): number {
  const here = civilAt(zone, now);
  const date = Date.UTC(here.year, here.month - 1, here.day);
  return instantOf(zone, date, 0);
}

/** The next time the rule happens strictly after `after`; the instant in milliseconds. */
export function nextCalendarTime(rule: CalendarRule, after: number): number {
  const zone = rule.zone ?? localZone();
  const minutes = minutesOf(rule.time) ?? 0;
  const here = civilAt(zone, after);
  const first = Date.UTC(here.year, here.month - 1, here.day);
  for (let step = -1; step <= 9; step += 1) {
    const date = first + step * DAY_MS;
    const weekday = ((new Date(date).getUTCDay() + 6) % 7) + 1;
    if (!rule.days.includes(weekday)) continue;
    const instant = instantOf(zone, date, minutes);
    if (instant > after) return instant;
  }
  throw new TaskRuleError("start has no next time");
}

/**
 * The latest time the rule happened after `after` and at or before `now`,
 * or undefined when none did. Times between are not made up.
 */
export function latestCalendarTime(
  rule: CalendarRule,
  after: number,
  now: number,
): number | undefined {
  let latest: number | undefined;
  let next = nextCalendarTime(rule, after);
  // A computer asleep for years still ends: one step is at least a day.
  for (let count = 0; next <= now && count < 100_000; count += 1) {
    latest = next;
    next = nextCalendarTime(rule, next);
  }
  return latest;
}

const DAY_NAMES: Readonly<Record<string, number>> = {
  mon: 1, monday: 1, tue: 2, tuesday: 2, wed: 3, wednesday: 3, thu: 4, thursday: 4,
  fri: 5, friday: 5, sat: 6, saturday: 6, sun: 7, sunday: 7,
};

function dayOf(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const named = DAY_NAMES[value.trim().toLowerCase()];
    if (named !== undefined) return named;
  }
  throw new TaskRuleError("start.days holds days such as 1 to 7 (Monday to Sunday) or mon to sun");
}

/**
 * Reads a start rule a person or an agent wrote: `{ at }` for once at a time
 * (milliseconds, or a date and time with its offset such as
 * 2026-03-02T09:00:00Z), or `{ days, time, zone }` for a calendar rule.
 */
export function readStart(value: unknown): TaskStart {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TaskRuleError("start must be an object");
  }
  const given = value as { at?: unknown; days?: unknown; time?: unknown; zone?: unknown };
  if (given.at !== undefined) {
    if (given.days !== undefined || given.time !== undefined || given.zone !== undefined) {
      throw new TaskRuleError("start is either once at a time or a calendar rule, not both");
    }
    const at = typeof given.at === "string" ? Date.parse(given.at) : given.at;
    if (typeof at !== "number" || !Number.isFinite(at) || at < 0) {
      throw new TaskRuleError("start.at must be a time, such as 2026-03-02T09:00:00Z");
    }
    return { kind: "at", at };
  }
  if (!Array.isArray(given.days)) throw new TaskRuleError("start needs at, or days and time");
  const rule = { days: given.days.map(dayOf), time: given.time, zone: given.zone };
  assertCalendarRule(rule);
  return {
    kind: "calendar",
    days: rule.days,
    time: rule.time,
    ...(rule.zone === undefined ? {} : { zone: rule.zone }),
  };
}

/** The rule in words a person reads: "Every day at 09:00", "Weekdays at 18:30". */
export function calendarText(rule: CalendarRule): string {
  const days = [...rule.days].sort((left, right) => left - right);
  const key = days.join("");
  if (key === "1234567") return `Every day at ${rule.time}`;
  if (key === "12345") return `Weekdays at ${rule.time}`;
  const names = days.map((day) => NAMES[day - 1] ?? "");
  return `Every ${names.join(", ")} at ${rule.time}`;
}
