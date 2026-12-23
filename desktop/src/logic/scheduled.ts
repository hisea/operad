/**
 * What the Scheduled filter and the page of one scheduled task say, apart from
 * how they look (boards TasksScheduled and ScheduledTask): a rule in words, the
 * next time, what went wrong lately, the runs in months. Times are written in
 * the app's language and the computer's time zone; a rule that has another
 * zone says the zone.
 */
import type { Owner, Scheduled, ScheduledRun, StartRule, TaskSummary } from "../api/operad-api";
import type { StateIconName } from "./icons";
import type { ColorToken } from "./theme";
import { STATE_WORDS, WEEKDAYS, WORD_TABLES, WORDS, wordsLanguage, type Language } from "./words";

const DAY = 86_400_000;

/** The locale a language's dates are written in: day before month, 24 hours. */
function localeOf(language: Language): string {
  return language === "zh-Hans" ? "zh-Hans-CN" : "en-GB";
}

/** The computer's time zone. */
export function computerZone(): string {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** What a time is read in: the language in use, the computer's zone and now, unless a test gives others. */
export interface Reading {
  readonly language?: Language;
  readonly zone?: string;
  readonly now?: number;
}

function formatter(options: Intl.DateTimeFormatOptions, reading: Reading): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(localeOf(reading.language ?? wordsLanguage()), { timeZone: reading.zone ?? computerZone(), hourCycle: "h23", ...options });
}

/** `09:00`. */
export function timeOfDay(at: number, reading: Reading = {}): string {
  return formatter({ hour: "2-digit", minute: "2-digit" }, reading).format(at);
}

/** The calendar day of a time in the zone, as a number of days: the difference of two is whole days. */
function dayNumber(at: number, reading: Reading): number {
  const parts = formatter({ year: "numeric", month: "numeric", day: "numeric" }, reading).formatToParts(at);
  const part = (type: string): number => Number(parts.find((item) => item.type === type)?.value ?? 0);
  return Math.floor(Date.UTC(part("year"), part("month") - 1, part("day")) / DAY);
}

/** A weekday's name, 1 (Monday) to 7 (Sunday): `Monday`, and `周一`. */
function weekdayName(day: number, reading: Reading): string {
  const language = reading.language ?? wordsLanguage();
  return (language === "zh-Hans" ? WEEKDAYS[language].short : WEEKDAYS[language].long)[day - 1] ?? "";
}

/** The weekday of a time in the reading, Monday 0 through Sunday 6. */
function weekdayIndex(at: number, reading: Reading): number {
  return (((dayNumber(at, reading) + 3) % 7) + 7) % 7;
}

/** A weekday's short or long name in the language in use. */
function weekdayText(at: number, reading: Reading, style: "short" | "long"): string {
  return WEEKDAYS[reading.language ?? wordsLanguage()][style][weekdayIndex(at, reading)] ?? "";
}

/** A date as the language writes it: `Fri 18 Dec` in English, with the weekday when asked, and `12月18日 周五` in Chinese. */
function dateText(at: number, reading: Reading, withWeekday: boolean): string {
  const language = reading.language ?? wordsLanguage();
  const part = (options: Intl.DateTimeFormatOptions): string => formatter(options, reading).format(at);
  if (language === "zh-Hans") {
    const date = part({ day: "numeric", month: "long" });
    return withWeekday ? `${date} ${weekdayText(at, reading, "short")}` : date;
  }
  return [...(withWeekday ? [weekdayText(at, reading, "short")] : []), part({ day: "numeric" }), part({ month: "short" })].join(" ");
}

/** A date and a time of day together: a comma between them in English, a space in Chinese. */
function dateAndTime(date: string, at: number, reading: Reading): string {
  return `${date}${(reading.language ?? wordsLanguage()) === "zh-Hans" ? " " : ", "}${timeOfDay(at, reading)}`;
}

/** `Fri 18 Dec, 18:30`: a run's time in a list. */
export function runTime(at: number, reading: Reading = {}): string {
  return dateAndTime(dateText(at, reading, true), at, reading);
}

/** `Fri`, within the last five days; else `14 Dec`: when a run ended up as it did. */
export function runDay(at: number, now: number, reading: Reading = {}): string {
  const days = dayNumber(now, reading) - dayNumber(at, reading);
  if (days >= 0 && days < 6) return weekdayText(at, reading, "short");
  return dateText(at, reading, false);
}

/** `December 2026`. */
function monthTitle(at: number, reading: Reading): string {
  return formatter({ month: "long", year: "numeric" }, reading).format(at);
}

/** The rule in the app's words: `Every day at 09:00`, `Weekdays at 18:30`, `Every 2 hours`, `Once at 22 Dec, 09:00`. */
export function ruleText(start: StartRule, reading: Reading = {}): string {
  if (start.kind === "calendar") {
    const time = start.time ?? "";
    const days = [...(start.days ?? [])].sort((left, right) => left - right);
    const key = days.join("");
    if (key === "1234567") return WORDS.everyDayAt(time);
    if (key === "12345") return WORDS.weekdaysAt(time);
    return WORDS.everyDaysAt(
      days.map((day) => weekdayName(day, reading)),
      time,
    );
  }
  if (start.kind === "repeat" && start.everyMs !== undefined) {
    const every = start.everyMs;
    if (every % DAY === 0) return WORDS.everyUnit(every / DAY, "day");
    if (every % 3_600_000 === 0) return WORDS.everyUnit(every / 3_600_000, "hour");
    if (every % 60_000 === 0) return WORDS.everyUnit(every / 60_000, "minute");
    return WORDS.everyUnit(Math.round(every / 1000), "second");
  }
  return WORDS.onceAt(start.at === undefined ? "" : dateTimeText(start.at, reading));
}

/** `22 Dec, 09:00`. */
export function dateTimeText(at: number, reading: Reading): string {
  return dateAndTime(dateText(at, reading, false), at, reading);
}

/**
 * A line of the server's with a time in it as a number of milliseconds (`next at 1797850800000`, `starts at 1797850800000`)
 * said as a person reads a time: `next at 22 Dec, 09:00`, in the app's language and the computer's zone. Other text is as it was.
 */
export function withTimesRead(text: string, reading: Reading = {}): string {
  return text.replace(/\bat (\d{12,13})\b/g, (_whole, ms: string) => `at ${dateTimeText(Number(ms), reading)}`);
}

/** A zone to say beside a time when it is not the computer's. */
export function shownZone(zone: string | undefined, reading: Reading = {}): string | undefined {
  if (zone === undefined) return undefined;
  return zone === (reading.zone ?? computerZone()) ? undefined : zone;
}

/** The zone of a rule that is not the computer's, so a person reads its time as the rule means it; none for any other rule. */
export function zoneNote(start: StartRule, reading: Reading = {}): string | undefined {
  if (start.kind !== "calendar") return undefined;
  return shownZone(start.zone, reading);
}

/** The rule with its zone when it has another: `Every day at 09:00 (Europe/Paris)`. */
export function ruleLine(start: StartRule, reading: Reading = {}): string {
  const zone = zoneNote(start, reading);
  return zone === undefined ? ruleText(start, reading) : `${ruleText(start, reading)} (${zone})`;
}

/** `today at 09:00`, `tomorrow at 09:00`, `Saturday at 18:30`, `28 Dec, 18:30`; in Chinese `今天 09:00`, `明天 09:00`, `周六 18:30`, `12月28日 18:30`. */
export function whenText(at: number, now: number, reading: Reading = {}): string {
  const days = dayNumber(at, reading) - dayNumber(now, reading);
  if (days < 0 || days >= 7) return dateTimeText(at, reading);
  const time = timeOfDay(at, reading);
  const language = reading.language ?? wordsLanguage();
  const words = WORD_TABLES[language];
  if (days === 0) return words.dayAt(words.today, time);
  if (days === 1) return words.dayAt(words.tomorrow, time);
  const weekday = weekdayText(at, reading, language === "zh-Hans" ? "short" : "long");
  return words.dayAt(weekday, time);
}

/** `Next: tomorrow at 09:00`, `Next: Monday at 18:30`, `Next: 28 Dec, 09:00` beyond the week; undefined when no time is coming. */
export function nextLine(next: number | undefined, now: number, reading: Reading = {}): string | undefined {
  if (next === undefined) return undefined;
  const words = WORD_TABLES[reading.language ?? wordsLanguage()];
  return words.nextLine(whenText(next, now, reading));
}

/** The line a scheduled task's row or page says beside its rule: when it runs next, or that it is paused. */
export function whenLine(task: { readonly paused: boolean; readonly next?: number | undefined }, now: number, reading: Reading = {}): string | undefined {
  return task.paused ? WORDS.paused : nextLine(task.next, now, reading);
}

/** Whether one of a scheduled task's latest runs has not ended: the server refuses a run now then. */
export function lastRunWorking(task: Pick<Scheduled, "runs">): boolean {
  return task.runs.some((run) => run.state !== "done" && run.state !== "closed");
}

/** Whether a scheduled task has a Run now: a repeating one a person has confirmed; one that starts once is its own run. */
export function hasRunNow(task: Pick<Scheduled, "start" | "confirmed">): boolean {
  return task.start.kind !== "at" && task.confirmed;
}

/** A run that went wrong: the server says so. A run it does not flag, a closed one too, was ended by hand. */
export function runFailed(run: { readonly failed?: boolean | undefined }): boolean {
  return run.failed === true;
}

type RunKind = { readonly state: ScheduledRun["state"]; readonly failed?: boolean | undefined; readonly checksFailed?: boolean | undefined };

/** The icon a run's row starts with: its state's, and the failed one for a run that went wrong. */
export function runIcon(run: RunKind): StateIconName {
  if (run.state === "done") return "state-done";
  if (runFailed(run)) return "state-failed";
  if (run.state === "working") return "state-working";
  if (run.state === "pending") return "state-pending";
  if (run.state === "closed") return "state-later";
  return "state-queued";
}

/**
 * The colour of a run's mark (second drawing of the scheduled tasks): a run that went well is quiet, in `faint`; a failed one is
 * `err`; the other states keep the colours they had: `faint` for a closed one, `step` for one that is going or waits.
 */
export function runMark(run: RunKind): ColorToken {
  if (runFailed(run)) return "err";
  if (run.state === "done" || run.state === "closed") return "faint";
  return "step";
}

/** What a run says of how it is: "Checks failed" when its checks failed, else the word its task row has for its state. */
export function runWord(run: RunKind): string {
  return runFailed(run) && run.checksFailed === true ? WORDS.checksFailed : STATE_WORDS[run.state];
}

/**
 * What went wrong lately, or how the last run ended, for a row: `2 failed`, `Checks failed, Fri`, `Done, 14 Dec`; none when it
 * has not run. `failedCount` is the server's count over all runs, so a failure older than the latest five still counts.
 */
export function recentLine(
  runs: readonly ScheduledRun[],
  now: number,
  reading: Reading = {},
  failedCount?: number,
): { readonly text: string; readonly failed: boolean; readonly icon: StateIconName } | undefined {
  const failures = runs.filter(runFailed);
  const total = Math.max(failedCount ?? 0, failures.length);
  if (total >= 2 || (total === 1 && failures.length === 0)) return { text: WORDS.failedRuns(total), failed: true, icon: "state-failed" };
  const run = failures[0] ?? runs[0];
  if (run === undefined) return undefined;
  return {
    text: WORDS.joined([runWord(run), runDay(run.endedAt ?? run.startedAt, now, reading)]),
    failed: runFailed(run),
    icon: runIcon(run),
  };
}

/** How long a run took, `2m 05s`: from when it started to when it ended. */
export function runLength(run: Pick<ScheduledRun, "startedAt" | "endedAt">): string | undefined {
  if (run.endedAt === undefined) return undefined;
  const seconds = Math.max(0, Math.round((run.endedAt - run.startedAt) / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  const two = (value: number): string => String(value).padStart(2, "0");
  if (hours > 0) return `${hours}h ${two(minutes)}m`;
  if (minutes > 0) return `${minutes}m ${two(rest)}s`;
  return `${rest}s`;
}

/** The runs of one month, newest first, under the month's name. */
export interface Month {
  readonly key: string;
  readonly title: string;
  readonly runs: readonly ScheduledRun[];
}

/** Runs, newest first, in the months they started in (the computer's zone), each month under its name. */
export function runsByMonth(runs: readonly ScheduledRun[], reading: Reading = {}): readonly Month[] {
  const months: { key: string; title: string; runs: ScheduledRun[] }[] = [];
  for (const run of runs) {
    const parts = formatter({ year: "numeric", month: "2-digit" }, { ...reading, language: "en" }).formatToParts(run.startedAt);
    const key = `${parts.find((part) => part.type === "year")?.value ?? ""}-${parts.find((part) => part.type === "month")?.value ?? ""}`;
    const last = months.at(-1);
    if (last?.key === key) last.runs.push(run);
    else months.push({ key, title: monthTitle(run.startedAt, reading), runs: [run] });
  }
  return months;
}

/** Runs read and runs read again, each run once (the newer read of it), newest first: a page that overlaps the one before shows nothing twice. */
export function withPage(read: readonly ScheduledRun[], page: readonly ScheduledRun[]): readonly ScheduledRun[] {
  const found = new Map(read.map((run) => [run.id, run]));
  for (const run of page) found.set(run.id, run);
  return [...found.values()].sort((left, right) => right.startedAt - left.startedAt || (left.id < right.id ? 1 : -1));
}

/** Whether a scheduled task belongs to the tasks of one project or bot (all of them when none is named). */
export function belongsTo(owner: Owner, scope: { readonly project?: string | undefined; readonly bot?: string | undefined }): boolean {
  if (scope.project !== undefined) return owner.type === "project" && owner.id === scope.project;
  if (scope.bot !== undefined) return owner.type === "bot" && owner.id === scope.bot;
  return true;
}

/** The tasks without the scheduled ones themselves: a run that is going is a task of its own, and the template is in Scheduled only. */
export function withoutTemplates(tasks: readonly TaskSummary[], templates: ReadonlySet<string>): readonly TaskSummary[] {
  return templates.size === 0 ? tasks : tasks.filter((task) => !templates.has(task.id));
}
