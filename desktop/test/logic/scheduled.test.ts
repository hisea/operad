import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ScheduledRun, TaskSummary } from "../../src/api/operad-api";
import {
  belongsTo,
  hasRunNow,
  lastRunWorking,
  nextLine,
  recentLine,
  ruleLine,
  ruleText,
  runDay,
  runFailed,
  runIcon,
  runMark,
  runWord,
  runLength,
  runsByMonth,
  runTime,
  whenLine,
  withoutTemplates,
  withPage,
  withTimesRead,
  zoneNote,
} from "../../src/logic/scheduled";
import { taskNote } from "../../src/logic/tasks";
import { setWordsLanguage } from "../../src/logic/words";
import { task } from "../fake";

afterEach(() => setWordsLanguage("en"));

const UTC = { zone: "UTC" } as const;
const at = (text: string): number => Date.parse(text);
const run = (id: string, state: ScheduledRun["state"], startedAt: string, endedAt?: string): ScheduledRun => ({
  id,
  state,
  startedAt: at(startedAt),
  ...(endedAt === undefined ? {} : { endedAt: at(endedAt) }),
});
const wrong = (id: string, state: ScheduledRun["state"], startedAt: string, endedAt?: string, checks = false): ScheduledRun => ({
  ...run(id, state, startedAt, endedAt),
  failed: true,
  ...(checks ? { checksFailed: true } : {}),
});
const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];

describe("a rule in words", () => {
  test("a calendar rule, in English and in Chinese", () => {
    expect(ruleText({ kind: "calendar", days: ALL_DAYS, time: "09:00" }, UTC)).toBe("Every day at 09:00");
    expect(ruleText({ kind: "calendar", days: [1, 2, 3, 4, 5], time: "18:30" }, UTC)).toBe("Weekdays at 18:30");
    expect(ruleText({ kind: "calendar", days: [1], time: "08:00" }, UTC)).toBe("Every Monday at 08:00");
    expect(ruleText({ kind: "calendar", days: [3, 1], time: "18:30" }, UTC)).toBe("Every Monday, Wednesday at 18:30");
    setWordsLanguage("zh-Hans");
    expect(ruleText({ kind: "calendar", days: ALL_DAYS, time: "09:00" }, UTC)).toBe("每天 09:00");
    expect(ruleText({ kind: "calendar", days: [1, 2, 3, 4, 5], time: "18:30" }, UTC)).toBe("工作日 18:30");
    expect(ruleText({ kind: "calendar", days: [1], time: "08:00" }, UTC)).toBe("每周一 08:00");
    expect(ruleText({ kind: "calendar", days: [1, 3], time: "18:30" }, UTC)).toBe("每周一、周三 18:30");
  });

  test("an old interval rule, which the server gives as its kind and milliseconds", () => {
    expect(ruleText({ kind: "repeat", everyMs: 7_200_000 }, UTC)).toBe("Every 2 hours");
    expect(ruleText({ kind: "repeat", everyMs: 3_600_000 }, UTC)).toBe("Every hour");
    expect(ruleText({ kind: "repeat", everyMs: 1_800_000 }, UTC)).toBe("Every 30 minutes");
    expect(ruleText({ kind: "repeat", everyMs: 86_400_000 }, UTC)).toBe("Every day");
    expect(ruleText({ kind: "repeat", everyMs: 172_800_000 }, UTC)).toBe("Every 2 days");
    expect(ruleText({ kind: "repeat", everyMs: 45_000 }, UTC)).toBe("Every 45 seconds");
    setWordsLanguage("zh-Hans");
    expect(ruleText({ kind: "repeat", everyMs: 7_200_000 }, UTC)).toBe("每 2 小时");
    expect(ruleText({ kind: "repeat", everyMs: 3_600_000 }, UTC)).toBe("每小时");
    expect(ruleText({ kind: "repeat", everyMs: 86_400_000 }, UTC)).toBe("每天");
  });

  test("a rule that runs once says when, in the computer's zone", () => {
    expect(ruleText({ kind: "at", at: at("2026-12-22T09:00:00Z") }, UTC)).toBe("Once at 22 Dec, 09:00");
    expect(ruleText({ kind: "at", at: at("2026-12-22T09:00:00Z") }, { zone: "Asia/Tokyo" })).toBe("Once at 22 Dec, 18:00");
    setWordsLanguage("zh-Hans");
    expect(ruleText({ kind: "at", at: at("2026-12-22T09:00:00Z") }, UTC)).toContain("09:00");
  });

  test("a rule in another zone than the computer's says the zone, and one in the computer's does not", () => {
    const paris = { kind: "calendar", days: ALL_DAYS, time: "09:00", zone: "Europe/Paris" } as const;
    expect(zoneNote(paris, UTC)).toBe("Europe/Paris");
    expect(ruleLine(paris, UTC)).toBe("Every day at 09:00 (Europe/Paris)");
    expect(zoneNote(paris, { zone: "Europe/Paris" })).toBeUndefined();
    expect(ruleLine(paris, { zone: "Europe/Paris" })).toBe("Every day at 09:00");
    expect(zoneNote({ kind: "calendar", days: ALL_DAYS, time: "09:00" }, UTC)).toBeUndefined();
    expect(zoneNote({ kind: "repeat", everyMs: 1000 }, UTC)).toBeUndefined();
  });
});

describe("the next time", () => {
  const now = at("2026-12-20T12:00:00Z");

  test("today, tomorrow, a weekday of the week, a date beyond it", () => {
    expect(nextLine(at("2026-12-20T18:00:00Z"), now, UTC)).toBe("Next: today at 18:00");
    expect(nextLine(at("2026-12-21T09:00:00Z"), now, UTC)).toBe("Next: tomorrow at 09:00");
    expect(nextLine(at("2026-12-28T18:30:00Z"), now, UTC)).toBe("Next: 28 Dec, 18:30");
    expect(nextLine(at("2026-12-26T18:30:00Z"), now, UTC)).toBe("Next: Saturday at 18:30");
    expect(nextLine(undefined, now, UTC)).toBeUndefined();
    setWordsLanguage("zh-Hans");
    expect(nextLine(at("2026-12-21T09:00:00Z"), now, UTC)).toBe("下一次：明天 09:00");
    expect(nextLine(at("2026-12-26T18:30:00Z"), now, UTC)).toBe("下一次：周六 18:30");
  });

  test("the day and the time are the computer's, not UTC's", () => {
    // 23:30 UTC on the 20th is 08:30 on the 21st in Tokyo: tomorrow for a computer there.
    expect(nextLine(at("2026-12-20T23:30:00Z"), now, { zone: "Asia/Tokyo" })).toBe("Next: tomorrow at 08:30");
    expect(nextLine(at("2026-12-20T23:30:00Z"), now, UTC)).toBe("Next: today at 23:30");
  });

  test("a paused task says Paused instead", () => {
    expect(whenLine({ paused: true, next: undefined }, now, UTC)).toBe("Paused");
    expect(whenLine({ paused: false, next: at("2026-12-21T09:00:00Z") }, now, UTC)).toBe("Next: tomorrow at 09:00");
    setWordsLanguage("zh-Hans");
    expect(whenLine({ paused: true, next: undefined }, now, UTC)).toBe("已暂停");
  });
});

describe("what went wrong lately", () => {
  const now = at("2026-12-20T12:00:00Z");

  test("two failures or more are counted", () => {
    const runs = [wrong("a", "closed", "2026-12-18T18:30:00Z"), run("b", "done", "2026-12-17T18:30:00Z"), wrong("c", "pending", "2026-12-16T18:30:00Z")];
    expect(recentLine(runs, now, UTC)).toEqual({ text: "2 failed", failed: true, icon: "state-failed" });
    setWordsLanguage("zh-Hans");
    expect(recentLine(runs, now, UTC)?.text).toBe("2 次失败");
  });

  test("one failure says how it ended and when, a week old as a date, a newer one as its weekday", () => {
    const runs = [run("a", "done", "2026-12-19T18:30:00Z"), wrong("b", "pending", "2026-12-18T18:30:00Z", undefined, true)];
    expect(recentLine(runs, now, UTC)).toEqual({ text: "Checks failed, Fri", failed: true, icon: "state-failed" });
    setWordsLanguage("zh-Hans");
    expect(recentLine(runs, now, UTC)?.text).toBe("测试失败，周五");
    setWordsLanguage("en");
    // Another failure says the word its task row has: the state's.
    expect(recentLine([wrong("b", "closed", "2026-12-01T18:30:00Z", "2026-12-01T18:32:00Z")], now, UTC)?.text).toBe("Closed, 1 Dec");
    expect(recentLine([wrong("b", "pending", "2026-12-19T18:30:00Z")], now, UTC)?.text).toBe("Pending, Sat");
  });

  test("a failure older than the latest five still counts, by the server's total", () => {
    const latest = [run("a", "done", "2026-12-19T18:30:00Z"), run("b", "done", "2026-12-18T18:30:00Z")];
    expect(recentLine(latest, now, UTC, 1)).toEqual({ text: "1 failed", failed: true, icon: "state-failed" });
    expect(recentLine(latest, now, UTC, 4)?.text).toBe("4 failed");
    const one = [wrong("a", "closed", "2026-12-19T18:30:00Z"), run("b", "done", "2026-12-18T18:30:00Z")];
    expect(recentLine(one, now, UTC, 3)?.text).toBe("3 failed");
    expect(recentLine(one, now, UTC, 1)?.text).toBe("Closed, Sat");
    expect(recentLine(latest, now, UTC, 0)?.failed).toBe(false);
  });

  test("a run the server says went wrong is one, whatever its state; one it does not say, a closed one too, is not", () => {
    const waiting = wrong("a", "pending", "2026-12-19T18:30:00Z", undefined, true);
    expect(runFailed(waiting)).toBe(true);
    expect(runIcon(waiting)).toBe("state-failed");
    expect(runWord(waiting)).toBe("Checks failed");
    expect(runWord(wrong("a", "pending", "2026-12-19T18:30:00Z"))).toBe("Pending");
    const byHand = run("a", "closed", "2026-12-19T18:30:00Z", "2026-12-19T18:31:00Z");
    expect(runFailed(byHand)).toBe(false);
    expect(runIcon(byHand)).toBe("state-later");
    expect(recentLine([byHand], now, UTC)).toEqual({ text: "Closed, Sat", failed: false, icon: "state-later" });
    expect(runFailed(run("a", "pending", "2026-12-19T18:30:00Z"))).toBe(false);
  });

  test("with no failure the last run is said, and none is said when it has not run", () => {
    expect(recentLine([run("a", "done", "2026-12-14T18:30:00Z", "2026-12-14T18:32:00Z")], now, UTC)).toEqual({ text: "Done, 14 Dec", failed: false, icon: "state-done" });
    expect(recentLine([], now, UTC)).toBeUndefined();
  });

  test("a day within the week is its weekday, today included", () => {
    expect(runDay(at("2026-12-20T01:00:00Z"), now, UTC)).toBe("Sun");
    expect(runDay(at("2026-12-13T23:00:00Z"), now, UTC)).toBe("13 Dec");
  });
});

describe("the runs", () => {
  test("a time of a run, and how long it took", () => {
    expect(runTime(at("2026-12-18T18:30:00Z"), UTC)).toBe("Fri 18 Dec, 18:30");
    expect(runLength(run("a", "done", "2026-12-18T18:30:00Z", "2026-12-18T18:32:05Z"))).toBe("2m 05s");
    expect(runLength(run("a", "done", "2026-12-18T18:30:00Z", "2026-12-18T18:30:48Z"))).toBe("48s");
    expect(runLength(run("a", "done", "2026-12-18T18:30:00Z", "2026-12-18T20:05:00Z"))).toBe("1h 35m");
    expect(runLength(run("a", "working", "2026-12-18T18:30:00Z"))).toBeUndefined();
  });

  test("they are grouped by the month they started in, the computer's, each month once", () => {
    const runs = [run("a", "done", "2026-12-18T18:30:00Z"), run("b", "done", "2026-12-01T09:00:00Z"), run("c", "done", "2026-11-30T18:30:00Z")];
    const months = runsByMonth(runs, UTC);
    expect(months.map((month) => [month.key, month.title, month.runs.map((item) => item.id)])).toEqual([
      ["2026-12", "December 2026", ["a", "b"]],
      ["2026-11", "November 2026", ["c"]],
    ]);
    // 23:30 UTC on 30 Nov is already December in Tokyo.
    const edge = [run("d", "done", "2026-12-01T01:00:00Z"), run("c", "done", "2026-11-30T23:30:00Z")];
    expect(runsByMonth(edge, { zone: "Asia/Tokyo" }).map((month) => [month.title, month.runs.length])).toEqual([["December 2026", 2]]);
    expect(runsByMonth(edge, UTC).map((month) => [month.title, month.runs.length])).toEqual([["December 2026", 1], ["November 2026", 1]]);
    setWordsLanguage("zh-Hans");
    expect(runsByMonth(runs, UTC)[0]?.title).toBe("2026年12月");
    expect(runTime(at("2026-12-18T18:30:00Z"), UTC)).toBe("12月18日 周五 18:30");
  });

  test("a page that overlaps the one before shows no run twice, and a run read again is the newer read", () => {
    const first = [run("a", "working", "2026-12-18T18:30:00Z"), run("b", "done", "2026-12-17T18:30:00Z")];
    const page = [run("b", "done", "2026-12-17T18:30:00Z"), run("c", "done", "2026-12-16T18:30:00Z")];
    expect(withPage(first, page).map((item) => item.id)).toEqual(["a", "b", "c"]);
    expect(withPage(first, [run("a", "done", "2026-12-18T18:30:00Z", "2026-12-18T18:31:00Z")])[0]?.state).toBe("done");
    expect(withPage(page, [run("z", "done", "2026-12-19T18:30:00Z")]).map((item) => item.id)).toEqual(["z", "b", "c"]);
  });
});

describe("the tasks and the scheduled ones", () => {
  test("the template is left out of the tasks, and a run that goes on stays", () => {
    const tasks: TaskSummary[] = [task({ id: "template", state: "queued" }), task({ id: "run", state: "working" })];
    expect(withoutTemplates(tasks, new Set(["template"])).map((item) => item.id)).toEqual(["run"]);
    expect(withoutTemplates(tasks, new Set())).toBe(tasks);
  });

  test("an owner's scope", () => {
    expect(belongsTo({ type: "project", id: "p" }, {})).toBe(true);
    expect(belongsTo({ type: "project", id: "p" }, { project: "p" })).toBe(true);
    expect(belongsTo({ type: "project", id: "p" }, { project: "q" })).toBe(false);
    expect(belongsTo({ type: "bot", id: "b" }, { bot: "b" })).toBe(true);
    expect(belongsTo({ type: "bot", id: "b" }, { project: "b" })).toBe(false);
  });
});

describe("the colour of a run's mark", () => {
  test("a run that went well is faint, a failed one err, and the other states keep their look", () => {
    expect(runMark({ state: "done" })).toBe("faint");
    expect(runMark({ state: "pending", failed: true, checksFailed: true })).toBe("err");
    expect(runMark({ state: "closed", failed: true })).toBe("err");
    expect(runMark({ state: "closed" })).toBe("faint");
    expect(runMark({ state: "working" })).toBe("step");
    expect(runMark({ state: "pending" })).toBe("step");
    expect(runMark({ state: "queued" })).toBe("step");
  });
});

// The headless harness cannot read the colour an icon is drawn in (no screenshot, and an image's source is not shown), so the view's part is held here:
// the row draws the mark with the colour `runMark` names, and the mark paints exactly that theme token.
describe("the run's mark is drawn in the colour runMark names", () => {
  const read = (file: string): string => readFileSync(join(import.meta.dir, "..", "..", "app", file), "utf8");
  test("the run line hands runMark(run) to the mark", () => {
    expect(read("scheduled.tsx")).toContain("<StateMark icon={{ name: runIcon(run), color: runMark(run) }} />");
  });
  test("the mark paints the token it is given", () => {
    expect(read("ui.tsx")).toContain("<Icon name={props.icon.name} color={token(props.icon.color)} mark={token(\"sheet\")} />");
  });
});

describe("a time inside the server's line", () => {
  test("is said as a time in the zone it is read in, and a line without one is left as it was", () => {
    const next = at("2026-12-22T09:00:00Z");
    expect(withTimesRead(`next at ${next}`, UTC)).toBe("next at 22 Dec, 09:00");
    expect(withTimesRead(`skipped 2 times, next at ${next}`, { zone: "Asia/Shanghai" })).toBe("skipped 2 times, next at 22 Dec, 17:00");
    expect(withTimesRead(`starts at ${next}`, { language: "zh-Hans", zone: "UTC" })).toBe("starts at 12月22日 09:00");
    expect(withTimesRead("waiting for t5, 12 tasks at 3", UTC)).toBe("waiting for t5, 12 tasks at 3");
  });

  test("is never a number in a task's note", () => {
    const next = at("2026-12-22T09:00:00Z");
    const note = taskNote(task({ state: "queued", reason: `next at ${next}` }));
    expect(note).not.toContain(String(next));
    expect(note?.startsWith("next at ")).toBe(true);
  });
});

describe("run now", () => {
  const repeat = { kind: "repeat", everyMs: 3_600_000 } as const;
  const run = (state: ScheduledRun["state"]): ScheduledRun => ({ id: "r", state, startedAt: 1 });

  test("the last run works until it is done or closed; the runs are newest first", () => {
    expect(lastRunWorking({ runs: [] })).toBe(false);
    expect(lastRunWorking({ runs: [run("working")] })).toBe(true);
    expect(lastRunWorking({ runs: [run("pending")] })).toBe(true);
    expect(lastRunWorking({ runs: [run("queued")] })).toBe(true);
    expect(lastRunWorking({ runs: [run("done"), run("working")] })).toBe(false);
    expect(lastRunWorking({ runs: [run("closed"), run("working")] })).toBe(false);
  });

  test("a repeating task a person confirmed has it; one that starts once or waits for a yes has none", () => {
    expect(hasRunNow({ start: repeat, confirmed: true })).toBe(true);
    expect(hasRunNow({ start: { kind: "calendar", days: [1], time: "09:00" }, confirmed: true })).toBe(true);
    expect(hasRunNow({ start: repeat, confirmed: false })).toBe(false);
    expect(hasRunNow({ start: { kind: "at", at: 5 }, confirmed: true })).toBe(false);
  });
});
