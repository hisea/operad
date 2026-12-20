// Headless tests of the scheduled tasks on the phone (`nsh test scheduled.test.tsx`): the Scheduled filter beside the other
// three, a scheduled task under it and not under Queued, its next time in the phone's own time zone (never a number of
// milliseconds), the page of one task with its runs, Pause and Resume, and the lines of other tasks that name a time.
// The server is a stand-in (./stand-in.ts) and the keychain a map. No time zone is fixed: what is expected is worked out
// from the date with the same calls the phone's zone answers.
import { expect, open, test, type App } from "nsh/test";
import { event, makeStandIn, routes, SERVER, task, TOKEN, type StandIn } from "./stand-in";

const SERVICE = "io.operad.ios.next";
const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function openApp(w: StandIn, languages?: string[]): Promise<App> {
  const keychain = new Map<string, string>([[SERVER, TOKEN]]);
  return open("./tab-check.tsx", {
    platform: "ios",
    clock: { time: NOW },
    storage: { settings: JSON.stringify({ address: SERVER }) },
    network: routes(w),
    ...(languages === undefined ? {} : { localeSettings: { languages } }),
    modules: {
      "nsh-keychain": {
        "Keychain.get": (service: string, account: string) => (service === SERVICE ? (keychain.get(account) ?? null) : null),
        "Keychain.set": (service: string, account: string, value: string) => {
          if (service === SERVICE) keychain.set(account, value);
        },
        "Keychain.delete": (service: string, account: string) => {
          if (service === SERVICE) keychain.delete(account);
        },
      },
    },
  });
}

const two = (value: number): string => String(value).padStart(2, "0");
/** `09:00` as the phone's zone says it, worked out from the date. */
const clockOf = (at: number): string => `${two(new Date(at).getHours())}:${two(new Date(at).getMinutes())}`;

/** A day after the app's now: always "tomorrow" in any zone. */
const NEXT = NOW + 24 * HOUR;
const RULE = { kind: "calendar", days: [1, 2, 3, 4, 5, 6, 7], time: "09:00" };

/** A morning digest from a bot's chat (the title the owner saw), with two runs, the older one failed; and a paused hourly one. */
function withScheduled(w: StandIn): void {
  const title = "每日 X AI 热点晨报";
  w.scheduled = [
    {
      id: "s1",
      title,
      owner: { type: "bot", id: "b1" },
      start: RULE,
      paused: false,
      confirmed: true,
      next: NEXT,
      model: "deepseek/deepseek-v4.1-flash",
      runCount: 2,
      failedCount: 0,
      runs: [
        { id: "r2", state: "done", startedAt: NOW - 3 * HOUR, endedAt: NOW - 3 * HOUR + 125_000 },
        { id: "r1", state: "done", startedAt: NOW - 27 * HOUR, endedAt: NOW - 27 * HOUR + 60_000 },
      ],
    },
    { id: "s2", title: "Hourly check", owner: { type: "bot", id: "b1" }, start: { kind: "repeat", everyMs: HOUR }, paused: true, confirmed: true, runCount: 0, runs: [] },
  ];
  w.scheduledRuns["s1"] = w.scheduled[0]?.["runs"] as Record<string, unknown>[];
  w.tasks = [
    // The scheduled task itself, as the list of tasks has it: queued until its time, with the server's own line.
    task("s1", { title, state: "queued", model: "deepseek/deepseek-v4.1-flash", owner: { type: "bot", id: "b1" }, reason: `next at ${NEXT}`, updatedAt: NOW - 5 * MINUTE }),
    task("q1", { title: "A task that waits", state: "queued", model: "anthropic/opus", reason: "waiting for t9", updatedAt: NOW - 6 * MINUTE }),
  ];
}

async function toTasks(app: App): Promise<void> {
  await app.waitFor("id:inbox");
  await app.press("id:go:tasks");
  await app.waitFor("id:filter:active");
}

test("Tasks has Scheduled as a fourth filter, in English and in Chinese", async () => {
  for (const [languages, words] of [
    [undefined, ["Active", "Done", "Closed", "Scheduled"]],
    [["zh-Hans-CN"], ["进行中", "完成", "已关闭", "定时"]],
  ] as const) {
    const w = makeStandIn();
    withScheduled(w);
    const app = await openApp(w, languages === undefined ? undefined : [...languages]);
    await toTasks(app);
    await app.waitFor("id:filter:scheduled");
    for (const filter of ["active", "done", "closed", "scheduled"]) expect(app.shows(`id:filter:${filter}`)).toBe(true);
    for (const word of words) expect(app.texts()).toContain(word);
  }
});

test("a server with no list of scheduled tasks has the three filters only", async () => {
  const w = makeStandIn();
  w.tasks = [task("q1", { title: "A task that waits", state: "queued", model: "anthropic/opus", reason: "waiting for t9", updatedAt: NOW })];
  const app = await openApp(w);
  await toTasks(app);
  await app.waitFor("text:A task that waits");
  expect(app.shows("id:filter:scheduled")).toBe(false);
});

test("a scheduled task is under Scheduled and not under Queued, and its next time is not a number", async () => {
  const w = makeStandIn();
  withScheduled(w);
  const app = await openApp(w);
  await toTasks(app);
  await app.waitFor("text:A task that waits");
  await app.waitFor("id:filter:scheduled");
  // Active: the queued task that waits for another is there; the scheduled one is not, and the group counts one.
  expect(app.shows("text:每日 X AI 热点晨报")).toBe(false);
  expect(app.texts().some((line) => line.includes(String(NEXT)))).toBe(false);
  expect(app.texts().some((line) => line.startsWith("Queued") && line.includes("1"))).toBe(true);
  await app.press("id:filter:scheduled");
  await app.waitFor("id:scheduled:s1");
  expect(app.accessibility("id:filter:scheduled")?.selected).toBe(true);
  expect(app.shows("text:每日 X AI 热点晨报")).toBe(true);
  expect(app.texts()).toContain("Every day at 09:00");
  // The next time is said in the phone's zone: tomorrow, at the time the date has here.
  expect(app.texts().some((line) => line.startsWith(`Next: tomorrow at ${clockOf(NEXT)}`))).toBe(true);
  expect(app.texts().some((line) => line.includes(String(NEXT)))).toBe(false);
  // The last run's result: how it ended, and on which day.
  expect(app.texts().some((line) => line.includes("Done"))).toBe(true);
  // The paused one says so, and has its rule.
  expect(app.texts()).toContain("Every hour");
  expect(app.texts().some((line) => line.startsWith("Paused"))).toBe(true);
  // The queued task that waits for another is not in Scheduled.
  expect(app.shows("text:A task that waits")).toBe(false);
});

test("Scheduled in Chinese: the rule and the next time in the language, in the phone's zone", async () => {
  const w = makeStandIn();
  withScheduled(w);
  const app = await openApp(w, ["zh-Hans-CN"]);
  await toTasks(app);
  await app.waitFor("id:filter:scheduled");
  await app.press("id:filter:scheduled");
  await app.waitFor("id:scheduled:s1");
  expect(app.texts()).toContain("每天 09:00");
  expect(app.texts().some((line) => line.startsWith(`下一次：明天 ${clockOf(NEXT)}`))).toBe(true);
  expect(app.texts().some((line) => line.includes(String(NEXT)))).toBe(false);
});

test("a scheduled task opens to its rule, next time and runs, and Pause and Resume make their calls", async () => {
  const w = makeStandIn();
  withScheduled(w);
  const first = w.scheduled?.[0];
  if (first === undefined) throw new Error("no scheduled task");
  w.answers["/v1/tasks/s1/pause"] = () => ({ body: { ...first, paused: true, next: undefined } });
  w.answers["/v1/tasks/s1/resume"] = () => ({ body: { ...first, paused: false } });
  const app = await openApp(w);
  await toTasks(app);
  await app.waitFor("id:filter:scheduled");
  await app.press("id:filter:scheduled");
  await app.waitFor("id:scheduled:s1");
  await app.press("id:scheduled:s1");
  await app.waitFor("id:scheduled-page");
  await app.waitFor("id:toggle");
  expect(app.texts()).toContain("Every day at 09:00");
  expect(app.texts().some((line) => line.startsWith(`Next: tomorrow at ${clockOf(NEXT)}`))).toBe(true);
  expect(app.texts()).toContain("deepseek-v4.1-flash");
  // Its runs, by month, newest first, each with when it started in the phone's zone and how it ended.
  await app.waitFor("id:run:r2");
  expect(app.shows("id:run:r1")).toBe(true);
  expect(app.texts()).toContain("Pause");
  await app.press("id:toggle");
  await app.waitFor("text:Resume");
  expect(w.posts.some((post) => post.path === "/v1/tasks/s1/pause")).toBe(true);
  expect(app.texts().some((line) => line.startsWith("Next:"))).toBe(false);
  await app.press("id:toggle");
  await app.waitFor("text:Pause");
  expect(w.posts.some((post) => post.path === "/v1/tasks/s1/resume")).toBe(true);
});

test("the runs of a scheduled task are read a page at a time as its page is scrolled to the end", async () => {
  const w = makeStandIn();
  withScheduled(w);
  w.scheduledRuns["s1"] = Array.from({ length: 120 }, (_, at) => ({ id: `r${String(at).padStart(3, "0")}`, state: "done", startedAt: NOW - (at + 1) * HOUR, endedAt: NOW - (at + 1) * HOUR + 60_000 }));
  const app = await openApp(w);
  await toTasks(app);
  await app.waitFor("id:filter:scheduled");
  await app.press("id:filter:scheduled");
  await app.waitFor("id:scheduled:s1");
  await app.press("id:scheduled:s1");
  await app.waitFor("id:run:r000");
  expect(w.runQueries).toEqual(["?limit=50"]);
  // Scrolled toward the end, the next pages are read, until the month holds all 120 (how many pages one scroll brings is not fixed).
  for (let step = 0; step < 40 && !app.shows("text:December 2026  120"); step += 1) await app.scroll("id:scheduled-scroll", 1_500).catch(() => undefined);
  await app.waitFor("text:December 2026  120");
  expect(w.runQueries).toContain("?limit=50&after=r049");
  expect(w.runQueries).toContain("?limit=50&after=r099");
});

test("a time in another line of a task is said as a time, not as a number", async () => {
  const w = makeStandIn();
  const at = NOW + 3 * 24 * HOUR + 5 * MINUTE;
  w.tasks = [task("q2", { title: "Starts later", state: "queued", model: "anthropic/opus", reason: `starts at ${at}`, updatedAt: NOW })];
  const app = await openApp(w);
  await toTasks(app);
  await app.waitFor("text:Starts later");
  const day = new Date(at).getDate();
  expect(app.texts()).toContain(`opus, starts at ${day} Dec, ${clockOf(at)}`);
  expect(app.texts().some((line) => line.includes(String(at)))).toBe(false);
});

async function toPage(app: App, id: string): Promise<void> {
  await toTasks(app);
  await app.waitFor("id:filter:scheduled");
  await app.press("id:filter:scheduled");
  await app.waitFor(`id:scheduled:${id}`);
  await app.press(`id:scheduled:${id}`);
  await app.waitFor("id:scheduled-page");
}

test("the page of a scheduled task says it is loading while the list has not answered", async () => {
  const w = makeStandIn();
  withScheduled(w);
  const app = await openApp(w);
  await toTasks(app);
  await app.waitFor("id:filter:scheduled");
  await app.press("id:filter:scheduled");
  await app.waitFor("id:scheduled:s1");
  const list = w.scheduled;
  w.scheduledHook = () => ({ delay: 5_000, body: { scheduled: list } });
  await app.press("id:scheduled:s1");
  await app.waitFor("id:scheduled-loading");
  expect(app.shows("id:toggle")).toBe(false);
  if (app.clock === null) throw new Error("the test needs a clock");
  await app.clock.runFor(5_000);
  await app.waitFor("id:toggle");
  expect(app.shows("id:scheduled-loading")).toBe(false);
});

test("a page whose task cannot be read says so in the server's words and reads again when asked", async () => {
  const w = makeStandIn();
  withScheduled(w);
  const app = await openApp(w);
  await toTasks(app);
  await app.waitFor("id:filter:scheduled");
  await app.press("id:filter:scheduled");
  await app.waitFor("id:scheduled:s1");
  w.scheduledHook = () => ({ status: 500, body: { message: "the list cannot be read" } });
  await app.press("id:scheduled:s1");
  await app.waitFor("id:scheduled-error");
  expect(app.texts()).toContain("the list cannot be read");
  expect(app.shows("id:toggle")).toBe(false);
  w.scheduledHook = undefined;
  await app.press("id:retry-scheduled");
  await app.waitFor("id:toggle");
  expect(app.shows("id:scheduled-error")).toBe(false);
  expect(app.texts()).toContain("Every day at 09:00");
});

test("a task the list no longer has is cleared from its page, with its buttons", async () => {
  const w = makeStandIn();
  withScheduled(w);
  w.streams.push({ body: "", parts: [{ body: event(1, { type: "task", task: "s1", owner: { type: "bot", id: "b1" } }), delay: 1_000 }] });
  const app = await openApp(w);
  await toPage(app, "s1");
  await app.waitFor("id:toggle");
  w.scheduled = (w.scheduled ?? []).filter((item) => item["id"] !== "s1");
  if (app.clock === null) throw new Error("the test needs a clock");
  await app.clock.runFor(2_000);
  await app.waitFor("id:scheduled-gone");
  expect(app.texts()).toContain("Nothing here");
  expect(app.shows("id:toggle")).toBe(false);
  expect(app.shows("id:run-now")).toBe(false);
  expect(app.shows("text:每日 X AI 热点晨报")).toBe(false);
});

test("Run now is beside Pause, opens a run, and the page then shows the last run working with its line", async () => {
  const w = makeStandIn();
  withScheduled(w);
  const first = w.scheduled?.[0];
  if (first === undefined) throw new Error("no scheduled task");
  const opened = { id: "r3", state: "working", startedAt: NOW };
  w.answers["/v1/tasks/s1/run-now"] = () => ({ body: { ...first, runCount: 3, runs: [opened, ...(first["runs"] as unknown[])] } });
  const app = await openApp(w);
  await toPage(app, "s1");
  await app.waitFor("id:run-now");
  expect(app.texts()).toContain("Run now");
  // The last run ended, so it may run now and no line is shown.
  expect(app.accessibility("id:run-now")?.disabled).toBeFalsy();
  expect(app.shows("id:run-now-line")).toBe(false);
  w.scheduledRuns["s1"] = [{ id: "r3", state: "working", startedAt: NOW }, ...(w.scheduledRuns["s1"] ?? [])];
  await app.press("id:run-now");
  await app.waitFor("id:run-now-line");
  expect(w.posts.filter((post) => post.path === "/v1/tasks/s1/run-now")).toHaveLength(1);
  expect(app.texts()).toContain("The last run is still working.");
  expect(app.accessibility("id:run-now")?.disabled).toBe(true);
  await app.waitFor("id:run:r3");
});

test("while the last run works Run now is disabled with its line and a press makes no call", async () => {
  const w = makeStandIn();
  withScheduled(w);
  const first = w.scheduled?.[0];
  const runs = first?.["runs"] as Record<string, unknown>[] | undefined;
  const latest = runs?.[0];
  if (latest === undefined) throw new Error("no run");
  latest["state"] = "working";
  delete latest["endedAt"];
  const app = await openApp(w);
  await toPage(app, "s1");
  await app.waitFor("id:run-now-line");
  expect(app.accessibility("id:run-now")?.disabled).toBe(true);
  expect(app.texts()).toContain("The last run is still working.");
  await expect(app.press("id:run-now")).rejects.toThrow("disabled");
  expect(w.posts.some((post) => post.path === "/v1/tasks/s1/run-now")).toBe(false);
});

test("a paused task has Run now enabled, and a refused press says why", async () => {
  const w = makeStandIn();
  withScheduled(w);
  w.answers["/v1/tasks/s2/run-now"] = () => ({ status: 409, body: { message: "The last run is still working." } });
  const app = await openApp(w);
  await toPage(app, "s2");
  await app.waitFor("id:run-now");
  expect(app.texts()).toContain("Resume");
  expect(app.accessibility("id:run-now")?.disabled).toBeFalsy();
  await app.press("id:run-now");
  await app.waitFor("id:problem");
  expect(app.texts()).toContain("The last run is still working.");
});

test("Run now and its line are in the app's language", async () => {
  const w = makeStandIn();
  withScheduled(w);
  const runs = w.scheduled?.[0]?.["runs"] as Record<string, unknown>[] | undefined;
  const latest = runs?.[0];
  if (latest === undefined) throw new Error("no run");
  latest["state"] = "working";
  const app = await openApp(w, ["zh-Hans"]);
  await toTasks(app);
  await app.waitFor("id:filter:scheduled");
  await app.press("id:filter:scheduled");
  await app.waitFor("id:scheduled:s1");
  await app.press("id:scheduled:s1");
  await app.waitFor("id:run-now-line");
  expect(app.texts()).toContain("立即运行");
  expect(app.texts()).toContain("上一次还在运行。");
});
