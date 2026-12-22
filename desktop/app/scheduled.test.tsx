// `nsh test`: the Scheduled filter and the page of one scheduled task (scheduled-check.tsx).
import { expect, open, test } from "nsh/test";

const options = { platform: "macos", width: 1200, height: 800, clock: {} } as const;

async function opened() {
  const app = await open("./scheduled-check.tsx", options);
  await app.waitFor("id:filter:scheduled");
  return app;
}

const calls = (app: Awaited<ReturnType<typeof opened>>): string => {
  return app.texts().find((line) => line.startsWith("calls")) ?? "";
};

test("Scheduled is a filter after Closed, and a row says its title, its rule with the zone, when it runs next and how its runs ended", async () => {
  const app = await opened();
  const filters = app.texts().filter((line) => ["Active", "Done", "Closed", "Scheduled"].includes(line));
  expect(filters).toEqual(["Active", "Done", "Closed", "Scheduled"]);
  await app.press("id:filter:scheduled");
  await app.waitFor("id:scheduled:s-packages");
  expect(app.accessibility("id:filter:scheduled")?.selected).toBe(true);
  expect(app.texts()).toContain("Check for outdated packages");
  expect(app.texts()).toContain("Weekdays at 18:30 (Europe/Paris)");
  expect(app.texts()).toContain("Next: tomorrow at 09:00");
  // Two of the latest five went wrong and one older run did: the row counts all three.
  expect(app.texts()).toContain("3 failed");
  // A paused one says so, and an old interval rule is worded by the app.
  expect(app.texts()).toContain("Paused");
  expect(app.texts()).toContain("Every 2 hours");
  // The paused row starts with the pause bars; the other with the clock.
  expect(app.shows("id:paused:s-notes")).toBe(true);
  expect(app.shows("id:paused:s-packages")).toBe(false);
});

test("a row opens to the last five runs with their ids, and All runs goes to the page", async () => {
  const app = await opened();
  await app.press("id:filter:scheduled");
  await app.waitFor("id:scheduled:s-packages");
  expect(app.shows("id:runs:s-packages")).toBe(false);
  await app.press("id:fold:s-packages");
  await app.waitFor("id:runs:s-packages");
  expect(app.accessibility("id:fold:s-packages")?.expanded).toBe(true);
  for (const id of ["r000", "r001", "r002", "r003", "r004"]) expect(app.shows(`id:run:${id}`)).toBe(true);
  expect(app.shows("id:run:r005")).toBe(false);
  expect(app.texts()).toContain("All 100 runs");
  // A run in the row opens its own chat.
  await app.press("id:ctl:zero");
  await app.press("id:run:r001");
  await app.press("id:ctl:count");
  expect(app.texts()).toContain("went chat r001");
  await app.press("id:ctl:zero");
  await app.press("id:all-runs:s-packages");
  await app.press("id:ctl:count");
  expect(app.texts()).toContain("went scheduled s-packages");
});

test("a run that is going is a task of Active, and the template is in Scheduled only", async () => {
  const app = await opened();
  await app.waitFor("id:task:run-going");
  expect(app.shows("id:task:s-packages")).toBe(false);
  await app.press("id:filter:scheduled");
  await app.waitFor("id:scheduled:s-packages");
  expect(app.shows("id:task:run-going")).toBe(false);
});

test("a server older than the list has no such filter, and the Active list is as it was", async () => {
  const app = await open("./scheduled-check.tsx", options);
  await app.press("id:ctl:old");
  await app.press("id:ctl:remount");
  await app.waitFor("id:task:run-going");
  expect(app.shows("id:filter:scheduled")).toBe(false);
  expect(app.texts().filter((line) => ["Active", "Done", "Closed", "Scheduled"].includes(line))).toEqual(["Active", "Done", "Closed"]);
  // Nothing is left out of Active: the list of scheduled tasks is not there to say what is a template.
  expect(app.shows("id:task:s-packages")).toBe(true);
});

test("the words and the times are in the app's language", async () => {
  const app = await opened();
  await app.press("id:ctl:zh");
  await app.press("id:ctl:remount");
  await app.waitFor("id:filter:scheduled");
  await app.press("id:filter:scheduled");
  await app.waitFor("id:scheduled:s-packages");
  expect(app.texts()).toContain("定时");
  expect(app.texts()).toContain("工作日 18:30 (Europe/Paris)");
  expect(app.texts()).toContain("下一次：明天 09:00");
  expect(app.texts()).toContain("已暂停");
  expect(app.texts()).toContain("每 2 小时");
  expect(app.texts()).toContain("3 次失败");
});

test("ending it is in the More menu, asks once, and takes it out of the list", async () => {
  const app = await opened();
  await app.press("id:filter:scheduled");
  await app.waitFor("id:scheduled:s-packages");
  await app.press("id:more:s-packages");
  await app.press("id:close:s-packages");
  await app.waitFor("id:risk-close:s-packages");
  expect(app.texts()).toContain("A closed task cannot be opened again.");
  await app.press("id:cancel-close:s-packages");
  expect(app.shows("id:risk-close:s-packages")).toBe(false);
  await app.press("id:more:s-packages");
  await app.press("id:close:s-packages");
  await app.press("id:confirm-close:s-packages");
  await app.waitUntil(() => !app.shows("id:scheduled:s-packages"));
  expect(app.shows("id:scheduled:s-notes")).toBe(true);
});

async function onThePage() {
  const app = await opened();
  await app.press("id:filter:scheduled");
  await app.waitFor("id:scheduled:s-packages");
  await app.press("id:open:s-packages");
  await app.waitFor("id:toggle:s-packages");
  return app;
}

test("the page of one task: its rule and next time, Pause, and the runs by month with their ids", async () => {
  const app = await onThePage();
  await app.waitFor("id:month:2026-12");
  expect(app.texts()).toContain("Check for outdated packages");
  expect(app.texts()).toContain("Weekdays at 18:30 (Europe/Paris)");
  expect(app.texts()).toContain("Next: tomorrow at 09:00");
  expect(app.texts()).toContain("Pause");
  expect(app.texts()).toContain("December 2026");
  expect(app.shows("id:run:r000")).toBe(true);
  expect(app.shows("id:run-id:r000")).toBe(true);
  // Only the first page was read: the older months wait for the scroll.
  expect(app.shows("id:month:2026-09")).toBe(false);
  expect(app.texts().some((line) => /^Fri 18 Dec, \d\d:\d\d$/.test(line))).toBe(true);
  // A run whose checks failed says so; one that stopped on another failure and one closed by hand say their state.
  expect(app.texts().filter((line) => line === "Checks failed")).toHaveLength(1);
  expect(app.texts().filter((line) => line === "Closed")).toHaveLength(2);
  // The model is at the right of the rule's line, by the name its agent gives it, and the page is not paused.
  expect(app.texts()).toContain("Sonnet 5.6");
  expect(app.shows("id:paused")).toBe(false);
});

test("the runs are read a page at a time as the scroll comes near the end", async () => {
  const app = await onThePage();
  await app.waitFor("id:month:2026-12");
  await app.press("id:ctl:zero");
  await app.scroll("id:scheduled-scroll", 6000);
  await app.waitFor("id:month:2026-09");
  await app.press("id:ctl:count");
  const asked = calls(app);
  expect(asked).toContain("runs r049");
  // The last page had no cursor after it: it is not read again.
  expect(asked).not.toContain("runs r099");
  expect(app.shows("id:run:r099")).toBe(true);
});

test("Pause stops it and says Paused, then Resume lets it go on", async () => {
  const app = await onThePage();
  await app.press("id:toggle:s-packages");
  await app.waitFor("text:Resume");
  expect(app.texts()).toContain("Resume");
  expect(app.shows("id:paused")).toBe(true);
  expect(app.shows("text:Next: tomorrow at 09:00")).toBe(false);
  expect(app.texts()).toContain("Paused");
  await app.press("id:toggle:s-packages");
  await app.waitFor("text:Pause");
  expect(app.texts()).toContain("Next: tomorrow at 09:00");
});

test("ending it from the page asks once and goes back to the Tasks", async () => {
  const app = await onThePage();
  await app.press("id:ctl:zero");
  await app.press("id:more:s-packages");
  await app.press("id:close:s-packages");
  await app.press("id:confirm-close:s-packages");
  await app.waitFor("id:filter:scheduled");
  await app.press("id:ctl:count");
  expect(app.texts()).toContain("went tasks");
});

test("a run that opened since is added at the top, and the pages read stay", async () => {
  const app = await onThePage();
  await app.waitFor("id:run:r000");
  await app.press("id:ctl:another-run");
  await app.waitFor("id:run:r-new");
  expect(app.shows("id:run:r000")).toBe(true);
});

test("a run opens its chat, and Back goes to the Tasks", async () => {
  const app = await onThePage();
  await app.waitFor("id:run:r000");
  await app.press("id:ctl:zero");
  await app.press("id:run:r000");
  await app.press("id:ctl:count");
  expect(app.texts()).toContain("went chat r000");
  await app.press("id:back");
  await app.press("id:ctl:count");
  expect(app.texts()).toContain("went chat r000 tasks");
});

test("Run now is on each row of a repeating task; while the last run works it is disabled and the row says so", async () => {
  const app = await opened();
  await app.press("id:filter:scheduled");
  await app.waitFor("id:scheduled:s-packages");
  expect(app.texts().filter((line) => line === "Run now")).toHaveLength(3);
  // The latest run of s-packages waits for the person: it has not ended.
  expect(app.accessibility("id:run-now:s-packages")?.disabled).toBe(true);
  expect(app.shows("id:run-now-line:s-packages")).toBe(true);
  expect(app.texts()).toContain("The last run is still working.");
  // The ones with no run, a paused one too, may run now.
  expect(app.accessibility("id:run-now:s-early")?.disabled).toBeFalsy();
  expect(app.accessibility("id:run-now:s-notes")?.disabled).toBeFalsy();
  expect(app.shows("id:run-now-line:s-early")).toBe(false);
});

test("pressing Run now opens one run, disables the row with the line, and the new run is under Active at once", async () => {
  const app = await opened();
  await app.press("id:filter:scheduled");
  await app.waitFor("id:scheduled:s-early");
  await app.press("id:ctl:zero");
  await app.press("id:run-now:s-early");
  await app.waitFor("id:run-now-line:s-early");
  expect(app.accessibility("id:run-now:s-early")?.disabled).toBe(true);
  await app.press("id:ctl:count");
  expect(calls(app)).toContain("run-now s-early");
  expect(calls(app).match(/run-now/g)).toHaveLength(1);
  await app.press("id:filter:active");
  await app.waitFor("id:task:run-of-s-early");
  // The paused one stays paused when it runs now.
  await app.press("id:filter:scheduled");
  await app.waitFor("id:run-now:s-notes");
  await app.press("id:run-now:s-notes");
  await app.waitFor("id:run-now-line:s-notes");
  expect(app.shows("id:paused:s-notes")).toBe(true);
});

test("a refusal of Run now is said on the row", async () => {
  const app = await opened();
  await app.press("id:filter:scheduled");
  await app.waitFor("id:scheduled:s-early");
  await app.press("id:ctl:refuse");
  await app.press("id:run-now:s-early");
  await app.waitFor("id:refusal-run:s-early");
  expect(app.texts()).toContain("The last run is still working.");
});

test("the page of one task: Run now beside Pause, disabled with the line while the last run works, and enabled once it ended", async () => {
  const app = await onThePage();
  await app.waitFor("id:month:2026-12");
  expect(app.texts()).toContain("Run now");
  expect(app.accessibility("id:run-now:s-packages")?.disabled).toBe(true);
  expect(app.shows("id:run-now-line")).toBe(true);
  await app.press("id:ctl:ended");
  await app.waitUntil(() => !app.shows("id:run-now-line"));
  expect(app.accessibility("id:run-now:s-packages")?.disabled).toBeFalsy();
  await app.press("id:ctl:zero");
  await app.press("id:run-now:s-packages");
  await app.waitFor("id:run-now-line");
  expect(app.accessibility("id:run-now:s-packages")?.disabled).toBe(true);
  await app.press("id:ctl:count");
  expect(calls(app)).toContain("run-now s-packages");
});

test("Run now and its line are in the app's language", async () => {
  const app = await opened();
  await app.press("id:ctl:zh");
  await app.press("id:ctl:remount");
  await app.waitFor("id:filter:scheduled");
  await app.press("id:filter:scheduled");
  await app.waitFor("id:scheduled:s-packages");
  expect(app.texts()).toContain("立即运行");
  expect(app.texts()).toContain("上一次还在运行。");
  expect(app.texts()).not.toContain("Run now");
});

async function onThePageAt(width: number) {
  const app = await open("./scheduled-check.tsx", { ...options, width });
  await app.waitFor("id:filter:scheduled");
  await app.press("id:filter:scheduled");
  await app.waitFor("id:scheduled:s-packages");
  await app.press("id:open:s-packages");
  await app.waitFor("id:toggle:s-packages");
  return app;
}

/** The back chevron's and the dots circle's boxes from the sheet's inner edges, and the sheet's inner width. */
function barOf(app: Awaited<ReturnType<typeof opened>>) {
  const sheet = app.layout("id:sheet");
  const back = app.layout("id:back");
  const chevron = app.layout("id:back >> id:icon:left");
  const dots = app.layout("id:more:s-packages");
  if (sheet === null || back === null || chevron === null || dots === null) throw new Error("no layout");
  return {
    pane: sheet.width - 2,
    back: back.x - (sheet.x + 1),
    chevron: chevron.x - (sheet.x + 1),
    dotsRight: dots.x + dots.width - (sheet.x + sheet.width - 1),
  };
}

test("the page of one task: the back chevron's box starts at 32 and the dots' circle ends 22 from the edge, in a pane narrower and wider than 824", async () => {
  for (const [width, under] of [[1000, true], [1300, false]] as const) {
    const bar = barOf(await onThePageAt(width));
    expect(bar.pane < 824).toBe(under);
    expect(bar.chevron).toBe(32);
    expect(bar.dotsRight).toBe(-22);
  }
});

test("the page of one task in the narrow layout is not changed: the back button's box at 13 and the dots' circle 12 from the edge", async () => {
  const bar = barOf(await onThePageAt(800));
  expect(bar.back).toBe(13);
  expect(bar.dotsRight).toBe(-12);
});

test("the scheduled rows' well has 24 above it, as a group heading does", async () => {
  const app = await opened();
  await app.press("id:filter:scheduled");
  await app.waitFor("id:scheduled:s-packages");
  const list = app.layout("id:scheduled-list");
  const well = app.layout("id:well:scheduled");
  if (list === null || well === null) throw new Error("no layout");
  expect(well.y - list.y).toBe(24);
});

test("the line under a running scheduled task starts at its title's edge", async () => {
  const app = await opened();
  await app.press("id:filter:scheduled");
  await app.waitFor("id:run-now-line:s-packages");
  const line = app.layout("id:scheduled:s-packages >> text:The last run is still working.");
  const title = app.layout("id:title:s-packages");
  if (line === null || title === null) throw new Error("no layout");
  expect(line.x).toBe(title.x);
});

test("the page of one task has 24 between its head and the months, and between the rule's line and a notice under it", async () => {
  const app = await onThePage();
  await app.waitFor("id:month:2026-12");
  const head = app.layout("id:scheduled-head");
  const month = app.layout("id:month:2026-12");
  if (head === null || month === null) throw new Error("no layout");
  expect(month.y - (head.y + head.height)).toBe(24);
  // The page's column starts 16 under the toolbar.
  const scroll = app.layout("id:scheduled-scroll");
  expect(scroll === null ? undefined : head.y - scroll.y).toBe(16);
  await app.press("id:more:s-packages");
  await app.press("id:close:s-packages");
  await app.waitFor("id:risk-close:s-packages");
  const rule = app.layout("id:scheduled-rule");
  const notice = app.layout("id:risk-close:s-packages");
  if (rule === null || notice === null) throw new Error("no layout");
  expect(notice.y - (rule.y + rule.height)).toBe(24);
});
