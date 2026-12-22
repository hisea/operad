import { afterEach, describe, expect, test } from "bun:test";
import type { InboxItem, LinkProgress, TaskDetail, TaskLink, TaskSummary } from "../../src/api/operad-api";
import {
  askedApproval,
  asksSomething,
  chainBars,
  chainFailed,
  chainIdOf,
  chainLine,
  chainStateNote,
  chainRowLinks,
  chainRows,
  currentLink,
  imageSource,
  imageType,
  kindName,
  linkCommand,
  linkPills,
  runRows,
  runsOfStep,
  STRIP_FADE,
  stepRunCount,
  stripFade,
  linkRecord,
  linkRunTime,
  linkView,
  presentLink,
  reviewOfLink,
  shownLink,
} from "../../src/logic/chain";
import { setWordsLanguage } from "../../src/logic/words";
import { checksFailed, stepBars, visibleCheck } from "../../src/logic/steps";
import { itemChat, taskActions, taskIsAsking, taskNote, taskStateLine, underChain, withoutReviews } from "../../src/logic/tasks";
import { readInbox } from "../../src/logic/heldinbox";
import { itemEntry, panelItem } from "../../src/logic/tray";
import { question, task } from "../fake";

const MINUTE = 60_000;
const step = (kind: string, state: LinkProgress["state"], more: Partial<LinkProgress> = {}): LinkProgress => ({
  kind,
  doer: "agent",
  state,
  runs: state === "later" ? 0 : 1,
  failures: 0,
  sentBack: 0,
  ...more,
});
const exec = (kind: string, state: LinkProgress["state"], more: Partial<LinkProgress> = {}): LinkProgress => step(kind, state, { doer: "exec", ...more });
const person = (kind: string, state: LinkProgress["state"], more: Partial<LinkProgress> = {}): LinkProgress => step(kind, state, { doer: "person", ...more });
const working = (progress: readonly LinkProgress[], more: Parameters<typeof task>[0] = {}) =>
  task({ state: "working", step: "work", reason: undefined, progress, ...more });

describe("which tasks are links of a chain", () => {
  const chain = task({ id: "t1", progress: [step("code", "running")] });

  test("a task with a chain's id and a number is the chain's link, and no row of its own", () => {
    const tasks = [chain, task({ id: "t1-2" }), task({ id: "t2" }), task({ id: "261219-cek7-3" })];
    expect(chainRows(tasks).map((item) => item.id)).toEqual(["t1", "t2"]);
    expect(chainIdOf("261219-cek7-3")).toBe("261219-cek7");
  });

  test("a task that only looks like one stays a row", () => {
    // A generated id may be all digits, and a task with no chain has no links.
    const tasks = [task({ id: "261219-2345" }), task({ id: "t3" }), task({ id: "t3-1" }), task({ id: "261219-cek7" })];
    expect(chainRows(tasks)).toEqual(tasks);
  });
});

describe("the line of a chain's row", () => {
  test("names the link that runs and its time, and says when it runs a second time", () => {
    const now = 100 * MINUTE;
    const line = (link: LinkProgress) => chainLine(working([link, step("review", "later")]), now);
    expect(line(step("Code", "running", { startedAt: 88 * MINUTE - 4_000 }))).toBe("Code · 12m");
    expect(line(step("Code", "running", { startedAt: now - 40_000 }))).toBe("Code · 40s");
    expect(line(exec("Test", "running", { startedAt: now - 130_000, runs: 2, failures: 1 }))).toBe("Test · 2m 10s, second time");
    expect(line(step("Code", "running", { startedAt: now - 5_000, runs: 4, sentBack: 3 }))).toBe("Code · 5s, sent back 3 times");
    expect(line(step("Code", "running"))).toBe("Code");
  });

  test("says what a waiting chain waits for", () => {
    const pending = (progress: readonly LinkProgress[], reason?: string) => chainLine(task({ state: "pending", reason, progress }), 0);
    expect(pending([step("image", "passed"), person("look", "waiting")], "waiting for acceptance")).toBe("waiting for you to approve the look link");
    expect(pending([step("code", "passed"), exec("test", "passed")], "waiting for acceptance")).toBe("waiting for you");
    expect(pending([step("code", "passed"), exec("test", "failed", { runs: 3, failures: 3 })], "test failed: exit code 1")).toBe("failed 3 times");
    expect(pending([step("code", "passed"), exec("test", "failed", { failures: 1 })], "test failed: exit code 1")).toBe("test failed: exit code 1");
    expect(pending([step("code", "failed", { failures: 1 })], "the context is full")).toBe("the context is full");
    // At its end a chain may wait for another reason than the person's word.
    expect(pending([step("code", "passed")], "merge conflict in a.ts")).toBe("merge conflict in a.ts");
  });

  test("says a time a queued chain waits for as a time, not as milliseconds, in the computer's zone", () => {
    const later = [step("code", "later")];
    // The expected text comes from the date itself, so no zone is fixed.
    const at = new Date(2026, 11, 22, 9, 5).getTime();
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const date = new Date(at);
    const two = (value: number): string => String(value).padStart(2, "0");
    const written = `${date.getDate()} ${months[date.getMonth()]}, ${two(date.getHours())}:${two(date.getMinutes())}`;
    const line = chainLine(task({ state: "queued", reason: `starts at ${at}`, progress: later }), 0);
    expect(line).toBe(`starts at ${written}`);
    expect(line).not.toContain(String(at));
  });

  test("says when it waits for a place, whatever the queue, and keeps the words of preparing and merging", () => {
    const later = [step("code", "later")];
    expect(chainLine(task({ state: "queued", reason: 'queue "default" is full', progress: later }), 0)).toBe("waiting for a place");
    expect(chainLine(task({ state: "queued", reason: "waiting for tasks: t9", progress: later }), 0)).toBe("waiting for tasks: t9");
    const running = [step("code", "passed"), exec("test", "running", { startedAt: 0 })];
    expect(chainLine(working(running, { step: "check", reason: 'queue "checks" is full' }), 0)).toBe("waiting for a place");
    expect(chainLine(working([step("code", "running")], { step: "prepare" }), 0)).toBe("Preparing");
    expect(chainLine(working([step("code", "passed")], { step: "merge" }), 0)).toBe("Merging");
    expect(chainLine(task({ state: "done", progress: later }), 0)).toBeUndefined();
  });

  test("is the note and the state line of a chain, and leaves every other task as it was", () => {
    const running = working([exec("Test", "running", { startedAt: 0 })], { step: "check" });
    expect(taskNote(running, 48_000)).toBe("Test · 48s");
    expect(taskStateLine(running)).toBe("Working, Test");
    expect(taskStateLine(working([step("code", "running")], { step: "prepare" }))).toBe("Preparing");
    expect(taskStateLine(task({ reason: "waiting for acceptance", progress: [person("look", "waiting")] }))).toBe("Pending, waiting for you to approve the look link");
    expect(taskStateLine(task({ state: "done", reason: undefined, progress: [step("code", "passed")] }))).toBe("Done");
    expect(taskNote(task({ reason: "waiting for acceptance" }))).toBe("waiting for acceptance");
  });
});

describe("the bar and the opened row of a chain", () => {
  test("the bar has one segment for each link, however many there are", () => {
    const links = [step("a", "passed"), person("b", "waiting"), step("c", "later"), step("d", "later"), step("e", "later")];
    expect(stepBars(task({ progress: links }))).toEqual(["done", "now", "todo", "todo", "todo"]);
    expect(stepBars(task({ progress: [exec("test", "failed")] }))).toEqual(["bad"]);
    expect(stepBars(task({}))).toHaveLength(4);
  });

  test("has no segment for a check that runs nothing, and keeps a current one while it is passed through", () => {
    const none = (state: Parameters<typeof exec>[1]) => exec("check", state, { runsNothing: true });
    expect(stepBars(task({ progress: [step("code", "running"), none("later")] }))).toEqual(["now"]);
    expect(stepBars(task({ progress: [step("code", "passed"), none("running"), step("review", "later")] }))).toEqual(["now", "todo"]);
    expect(stepBars(task({ progress: [step("code", "passed"), none("passed")] }))).toEqual(["done"]);
  });

  test("each link has its state, its text, and how often it ran", () => {
    const links = [
      step("Code", "passed", { runs: 4, sentBack: 3, startedAt: 0, endedAt: 5 * MINUTE }),
      person("Look", "passed"),
      exec("Test", "failed", { runs: 3, failures: 3 }),
      step("Review", "later"),
    ];
    const given = task({ reason: "a long report is sent in order", progress: links });
    expect(chainRowLinks(given, 0).map(({ kind, icon, text, failed, later }) => [kind, icon.name, text, failed, later])).toEqual([
      ["Code", "state-done", "5m 0s, sent back 3 times", false, false],
      ["Look", "state-done", "approved by you", false, false],
      ["Test", "state-failed", "a long report is sent in order", true, false],
      ["Review", "state-later", "", false, true],
    ]);
    const running = working([step("Review", "running", { startedAt: 0 })], { step: "review" });
    expect(chainRowLinks(running, MINUTE)[0]).toMatchObject({ icon: { name: "state-reviewing" }, text: "1m 0s" });
    const tests = working([exec("Test", "running", { startedAt: 0, runs: 3, failures: 2 })], { step: "check" });
    expect(chainRowLinks(tests, 5_000)[0]).toMatchObject({ icon: { name: "state-checking" }, text: "5s, failed 2 times" });
    expect(chainRowLinks(task({}), 0)).toEqual([]);
  });

  test("a link that merges and a running link while the task merges show the merging icon", () => {
    const merge = working([exec("merge", "running", { startedAt: 0 })], { step: "work" });
    expect(chainRowLinks(merge, 0)[0]).toMatchObject({ icon: { name: "state-merging" } });
    const merging = working([step("code", "running", { startedAt: 0 })], { step: "merge" });
    expect(chainRowLinks(merging, 0)[0]).toMatchObject({ icon: { name: "state-merging" } });
  });

  test("a chain the person ended keeps how its links ended, and stands at none of them", () => {
    const progress = [step("code", "passed"), exec("test", "failed", { failures: 1 }), exec("build", "stopped"), step("review", "later")];
    const done = task({ state: "done", reason: undefined, progress });
    expect(chainBars(progress)).toEqual(["done", "bad", "todo", "todo"]);
    expect(chainRowLinks(done, 0).map(({ icon, text, failed, later }) => [icon.name, text, failed, later])).toEqual([
      ["state-done", "", false, false],
      ["state-failed", "failed", true, false],
      ["state-later", "ended", false, false],
      ["state-later", "", false, true],
    ]);
    expect(currentLink(done)).toBeUndefined();
    const merges = working(progress, { step: "merge" });
    expect(currentLink(merges)).toBeUndefined();
    expect(taskStateLine(merges)).toBe(chainLine(merges, 0) ?? "");
    expect(chainLine(merges, 0)).not.toContain("test");
  });

  test("a chain failed at the link it stopped at, not by an older check", () => {
    const failed = { passed: false, current: false };
    const looking = task({ progress: [exec("test", "passed"), person("look", "waiting")] });
    expect(checksFailed(looking, failed)).toBe(false);
    expect(chainFailed(looking)).toBe(false);
    const stopped = task({ progress: [step("code", "passed"), exec("test", "failed")] });
    expect(checksFailed(stopped)).toBe(true);
    const review = task({ progress: [step("review", "failed")] });
    expect([checksFailed(review), chainFailed(review)]).toEqual([false, true]);
    // A check of earlier work is not a waiting chain's state; a task with no chain shows it as before.
    expect(visibleCheck(looking, failed)).toBeUndefined();
    expect(visibleCheck(looking, { passed: true, current: true })).toBeDefined();
    expect(visibleCheck(task({}), failed)).toBe(failed);
  });

  test("Done is offered while commands run, and the checks again only once the chain came to them", () => {
    const before = { progress: [person("look", "waiting"), exec("test", "later")] };
    expect(taskActions("pending", undefined, before)).toEqual(["done", "close"]);
    expect(taskActions("pending", undefined, { progress: [exec("test", "failed")] })).toEqual(["done", "runChecksAgain", "close"]);
    expect(taskActions("working", "check", { progress: [exec("test", "running")], mayAccept: true })).toEqual(["done", "close"]);
    expect(taskActions("working", "check", { progress: [exec("test", "running")] })).toEqual(["close"]);
  });
});

describe("the inbox of chains", () => {
  const chain = task({ id: "261219-cek7", chat: "261219-cek7", title: "Icon", state: "pending", progress: [step("review", "failed", { failures: 3 })] });
  const link = task({ id: "261219-cek7-2", chat: "261219-cek7-2", title: "review of Icon", state: "pending" });

  test("has the chain and not the task of its link, and the menu bar says what it waits for", () => {
    const inbox = { items: [{ kind: "task", task: link }, { kind: "task", task: chain }] as InboxItem[] };
    expect(withoutReviews(inbox).items).toEqual([{ kind: "task", task: chain }]);
    expect(itemEntry({ kind: "task", task: chain })).toMatchObject({ label: "Icon · failed 3 times", data: { chat: "261219-cek7" } });
    expect(panelItem({ kind: "task", task: chain }, 0)).toMatchObject({ title: "Icon", line: "failed 3 times", task: chain, chat: "261219-cek7" });
  });

  test("shows a question of a link's agent under the chain, and answers it in the link's chat", () => {
    const running = { ...chain, state: "working" as const };
    const asked: InboxItem = { kind: "question", chat: link.chat, question: question(), task: { ...link, state: "working" } };
    const shown = underChain(asked, [running]);
    expect(shown).toMatchObject({ kind: "question", chat: "261219-cek7-2", task: { id: "261219-cek7", title: "Icon" } });
    expect(shown.kind === "question" ? itemChat(shown) : "").toBe("261219-cek7");
    expect(itemEntry(shown)).toMatchObject({ label: "Which database?", data: { chat: "261219-cek7" } });
    expect(panelItem(shown, 0)).toMatchObject({ title: "Icon", line: "Which database?", task: running, asking: true, chat: "261219-cek7" });
    expect(taskIsAsking(running, { inbox: { items: [asked] } })).toBe(true);
    // With no chain at hand it stays as the server gave it.
    expect(underChain(asked, [])).toBe(asked);
    expect(itemChat({ kind: "question", chat: "chat-x", question: question(), task: task({}) })).toBe("chat-x");
  });
});

describe("the inbox as the app reads it", () => {
  const running = working([step("plan", "passed"), step("code", "running")], { id: "261219-cek7", title: "Icon", chat: "261219-cek7" });
  const asks = (id: string): InboxItem => ({ kind: "question", chat: id, question: question(), task: task({ id, chat: id, state: "working" }) });
  const server = (item: InboxItem, tasks: () => Promise<{ tasks: TaskSummary[] }>) => {
    let lists = 0;
    const client = {
      readInbox: () => Promise.resolve({ items: [item] }),
      listTasks: () => {
        lists += 1;
        return tasks();
      },
    };
    return { client, lists: () => lists };
  };

  test("has a question of a link's agent under its chain", async () => {
    const { client } = server(asks("261219-cek7-2"), () => Promise.resolve({ tasks: [running] }));
    expect((await readInbox(client)).items).toMatchObject([{ kind: "question", chat: "261219-cek7-2", task: { id: "261219-cek7", title: "Icon" } }]);
  });

  test("asks for no task list when no question can be a link's", async () => {
    const { client, lists } = server(asks("261219-cek7"), () => Promise.resolve({ tasks: [running] }));
    expect((await readInbox(client)).items).toEqual([asks("261219-cek7")]);
    expect(lists()).toBe(0);
  });

  test("keeps the question when the task list cannot be read", async () => {
    const { client } = server(asks("261219-cek7-2"), () => Promise.reject(new Error("no answer")));
    expect((await readInbox(client)).items).toEqual([asks("261219-cek7-2")]);
  });
});

describe("an opened chain", () => {
  const CHAIN: NonNullable<TaskDetail["chain"]> = [
    { kind: "plan", doer: "agent", changes: false, reviews: false },
    { kind: "code", doer: "agent", changes: true, reviews: false },
    { kind: "page", doer: "agent", changes: true, reviews: false },
    { kind: "test", doer: "exec", changes: false, reviews: false, commands: ["bun install", "bun test"] },
    { kind: "look", doer: "person", changes: false, reviews: false },
    { kind: "review", doer: "agent", changes: false, reviews: true },
  ];
  const link = (number: number, kind: string, state = "passed", more: Partial<TaskLink> = {}): TaskLink => ({
    number,
    kind,
    state,
    startedAt: number * 1_000,
    ...(state === "open" ? {} : { endedAt: number * 1_000 + 500 }),
    ...more,
  });
  const detail = (...links: TaskLink[]) => ({ chain: CHAIN, links });

  test("each link is shown by what runs it", () => {
    const d = detail();
    const views = ["plan", "code", "page", "test", "look", "review"].map((kind) => linkView(d, link(1, kind)));
    expect(views).toEqual(["agent", "own", "agent", "exec", "person", "review"]);
  });

  test("shows the link that runs, else the one it failed at, else the last one an agent worked in", () => {
    const code = link(1, "code");
    expect(presentLink(detail(code, link(2, "test", "open")))?.number).toBe(2);
    expect(presentLink(detail(code, link(2, "test", "failed")))?.number).toBe(2);
    expect(presentLink(detail(code, link(2, "test")))?.number).toBe(1);
    expect(presentLink(detail(code, link(2, "page"), link(3, "review")))?.number).toBe(2);
    expect(presentLink(detail())).toBeUndefined();
    expect(shownLink(detail(code, link(2, "test", "open")), 1)?.number).toBe(1);
    expect(shownLink(detail(code), 7)?.number).toBe(1);
  });

  test("lists each step once, with its count and the mark of its latest run, then the steps to come", () => {
    const progress = [step("code", "passed"), exec("test", "running", { runs: 2 }), step("review", "later")];
    const links = detail(link(1, "code"), link(2, "test", "returned", { returnedBy: "failure" }), link(3, "test", "open"));
    expect(linkPills({ state: "working", progress }, links)).toEqual([
      { number: 1, kind: "code" },
      { number: 3, kind: "test", count: 2, dot: "now" },
      { kind: "review" },
    ]);
    // A link the person sent back did not fail; a chain that ended has none to come.
    const back = detail(link(1, "code"), link(2, "look", "returned", { returnedBy: "person" }));
    // Every step of the progress has a pill, whatever its state; the one the progress does not know follows.
    expect(linkPills({ state: "closed", progress }, back)).toEqual([{ number: 1, kind: "code" }, { kind: "test" }, { kind: "review" }, { number: 2, kind: "look" }]);
    const queued = [step("code", "later"), exec("test", "later")];
    expect(linkPills({ state: "queued", progress: queued }, detail(link(1, "code"))).map((pill) => pill.kind)).toEqual(["code", "test"]);
  });

  test("a step that fails, passes and fails again is one pill with the failure of its latest run and a count of three", () => {
    const runs = detail(
      link(1, "test", "returned", { returnedBy: "failure" }),
      link(2, "test", "passed"),
      link(3, "test", "failed"),
    );
    expect(linkPills({ state: "pending", progress: [exec("test", "failed", { runs: 3 })] }, runs)).toEqual([{ number: 3, kind: "test", count: 3, dot: "failed" }]);
    // Its latest run passing, the earlier failures leave no mark on the pill.
    const mended = detail(link(1, "test", "returned", { returnedBy: "failure" }), link(2, "test", "passed"));
    expect(linkPills({ state: "pending", progress: [exec("test", "passed", { runs: 2 })] }, mended)).toEqual([{ number: 2, kind: "test", count: 2 }]);
    expect(runRows(runs, "test", 0).map((row) => [row.number, row.result, row.failed])).toEqual([
      [3, "failed", true],
      [2, "passed", false],
      [1, "failed", true],
    ]);
  });

  test("a task sent back three times has four pills, not twelve; its runs are the rows, newest first", () => {
    const kinds = ["code", "test", "review"];
    const runs: TaskLink[] = [];
    for (let round = 0; round < 4; round += 1) {
      kinds.forEach((kind) => runs.push(link(runs.length + 1, kind, "passed", { startedAt: round * 1000 + runs.length })));
    }
    const progress = [...kinds.map((kind) => step(kind, "passed", { runs: 4 })), step("merge", "later")];
    const pills = linkPills({ state: "pending", progress }, detail(...runs));
    expect(pills).toEqual([
      { number: 10, kind: "code", count: 4 },
      { number: 11, kind: "test", count: 4 },
      { number: 12, kind: "review", count: 4 },
      { kind: "merge" },
    ]);
    expect(runRows(detail(...runs), "code", 0).map((row) => row.number)).toEqual([10, 7, 4, 1]);
    expect(runsOfStep(detail(...runs), "code").map((run) => run.number)).toEqual([1, 4, 7, 10]);
  });

  test("a chain with a person's approval: the approval is a step of its own, passed by the person, and a review's rows say its findings", () => {
    const runs = detail(
      link(1, "code"),
      link(2, "look", "returned", { returnedBy: "person" }),
      link(3, "code"),
      link(4, "look", "open"),
      link(5, "review", "passed", { findings: [] }),
      link(6, "review", "returned", { returnedBy: "failure", findings: [{ severity: "major", file: "a.ts", line: 1, summary: "s", fix: "f" }] }),
    );
    expect(linkPills({ state: "pending", progress: [step("code", "passed", { runs: 2 }), person("look", "waiting", { runs: 2 }), step("review", "later", { runs: 2 })] }, runs)).toEqual([
      { number: 3, kind: "code", count: 2 },
      { number: 4, kind: "look", count: 2, dot: "now" },
      { number: 6, kind: "review", count: 2, dot: "failed" },
    ]);
    expect(runRows(runs, "review", 0).map((row) => [row.number, row.result, row.failed])).toEqual([
      [6, "1 finding", true],
      [5, "no findings", false],
    ]);
    expect(runRows(runs, "review", 0).map((row) => row.findings)).toEqual([1, 0]);
    // A run that is sent back or still going says nothing of a result.
    expect(runRows(runs, "look", 0).map((row) => row.result)).toEqual([undefined, undefined]);
  });

  test("a record the server went back into counts each time as a run: a count on the pill and a row for each, as the server shapes it", () => {
    const code = link(1, "code", "passed", { startedAt: 10, endedAt: 200, reenteredAt: [50, 90] });
    expect(linkPills({ state: "pending", progress: [step("code", "passed", { runs: 3 })] }, detail(code))).toEqual([{ number: 1, kind: "code", count: 3 }]);
    expect(stepRunCount(detail(code), "code")).toBe(3);
    const rows = runRows(detail(code), "code", 0);
    expect(rows.map((row) => [row.key, row.round, row.startedAt, row.result])).toEqual([
      ["1:3", 2, 90, "passed"],
      ["1:2", 1, 50, undefined],
      ["1:1", 0, 10, undefined],
    ]);
    // Records and runs together: a check that failed, then ran again and was gone back into.
    const mixed = detail(link(1, "test", "returned", { returnedBy: "failure" }), link(2, "test", "passed", { reenteredAt: [900] }));
    expect(linkPills({ state: "pending", progress: [exec("test", "passed", { runs: 3 })] }, mixed)).toEqual([{ number: 2, kind: "test", count: 3 }]);
    expect(runRows(mixed, "test", 0).map((row) => row.key)).toEqual(["2:2", "2:1", "1"]);
    // A step that ran once has one row and no count.
    expect(runRows(detail(link(1, "code")), "code", 0).map((row) => row.key)).toEqual(["1"]);
  });

  test("whether a run failed comes from its state alone, whatever it found, for the latest run and for the others", () => {
    const minor = [{ severity: "minor" as const, file: "a.ts", line: 1, summary: "s", fix: "f" }, { severity: "minor" as const, file: "a.ts", line: 1, summary: "s", fix: "f" }];
    // Passed with minor findings: the count is not red, and the step has no cross.
    const passed = detail(link(1, "review", "returned", { returnedBy: "failure", findings: minor }), link(2, "review", "passed", { findings: minor }));
    expect(runRows(passed, "review", 0).map((row) => [row.key, row.result, row.failed])).toEqual([
      ["2", "2 findings", false],
      ["1", "2 findings", true],
    ]);
    expect(linkPills({ state: "pending", progress: [step("review", "passed", { runs: 2 })] }, passed)).toEqual([{ number: 2, kind: "review", count: 2 }]);
    // Failed with findings: red, and the cross on the pill; an earlier passed run with findings is not red.
    const failed = detail(link(1, "review", "passed", { findings: minor }), link(2, "review", "failed", { findings: minor }));
    expect(runRows(failed, "review", 0).map((row) => [row.key, row.result, row.failed])).toEqual([
      ["2", "2 findings", true],
      ["1", "2 findings", false],
    ]);
    expect(linkPills({ state: "pending", progress: [step("review", "failed", { runs: 2 })] }, failed)).toEqual([{ number: 2, kind: "review", count: 2, dot: "failed" }]);
  });

  test("the earlier runs of a record the server went back into are neutral: the weak ring and no result, never done", () => {
    const code = link(1, "code", "passed", { startedAt: 10, endedAt: 200, reenteredAt: [50] });
    const [latest, earlier] = runRows(detail(code), "code", 0);
    expect(latest?.icon.name).toBe("state-done");
    expect(earlier?.icon).toEqual({ name: "state-queued", color: "weak" });
    expect(earlier?.result).toBeUndefined();
    expect(earlier?.failed).toBe(false);
  });

  test("a run the server ended with stoppedByRestart has its row, neutral, and does not count; the server's own number stands when it says one", () => {
    // A restart: record 2 never ended and a new record 3 followed it.
    const d = detail(link(1, "review", "returned", { returnedBy: "failure", endedAt: 5 }), link(2, "review", "stoppedByRestart", { endedAt: 7 }), link(3, "review", "passed", { endedAt: 9, findings: [] }));
    expect(stepRunCount(d, "review")).toBe(2);
    expect(linkPills({ state: "pending", progress: [step("review", "passed", { runs: 2 })] }, d)).toEqual([{ kind: "review", number: 3, count: 2 }]);
    // The server's number wins over what the records say.
    expect(stepRunCount(d, "review", [step("review", "passed", { runs: 3 })])).toBe(3);
    expect(stepRunCount(d, "review", [step("review", "passed", { runs: 1 })])).toBe(1);
    const rows = runRows(d, "review", 20);
    expect(rows.map((row) => row.key)).toEqual(["3", "2", "1"]);
    const cut = rows.find((row) => row.number === 2);
    expect(cut?.icon).toEqual({ name: "state-queued", color: "weak" });
    expect(cut?.result).toBeUndefined();
    expect(cut?.failed).toBe(false);
    // An open record is the run that goes on now: it counts.
    expect(stepRunCount(detail(link(1, "review", "open")), "review")).toBe(1);
  });

  test("the strip fades an edge only where pills are hidden: the fade is 28 and there when the pills are wider than the strip", () => {
    expect(STRIP_FADE).toBe(28);
    expect(stripFade(300, 200)).toBe(28);
    expect(stripFade(200, 200)).toBe(0);
    expect(stripFade(120, 200)).toBe(0);
    // Before the strip is laid out nothing is hidden yet.
    expect(stripFade(300, 0)).toBe(0);
  });

  test("gives a link its commands, the time of its last run, its review and what it asks", () => {
    const d = detail(link(1, "look", "open", { asks: { files: ["a.png"] } }));
    expect(linkCommand(d, link(1, "test"))).toBe("bun install && bun test");
    expect(linkCommand(d, link(1, "code"))).toBeUndefined();
    expect(linkRunTime(d, link(1, "test", "open"), 131_000)).toBe("2m 10s");
    expect(linkRunTime(d, link(1, "code", "passed", { reenteredAt: [10_000], endedAt: 70_000 }), 0)).toBe("1m 0s");
    expect(linkRunTime(d, link(1, "look", "open"), 99_000)).toBeUndefined();
    expect(reviewOfLink(link(2, "review", "open", { reviewTaskId: "t-2" }))).toEqual({ id: "t-2", state: "working", commit: "" });
    expect(reviewOfLink(link(2, "review", "passed", { reviewTaskId: "t-2", commit: "c", findings: [] }))).toEqual({ id: "t-2", state: "done", commit: "c", findings: [] });
    expect(reviewOfLink(link(2, "review"))).toBeUndefined();
    // One that stopped before it ended found nothing it could say: not "no findings".
    expect(reviewOfLink(link(2, "review", "failed", { reviewTaskId: "t-2" }))).toBeUndefined();
    expect(askedApproval(d)?.files).toEqual(["a.png"]);
    expect(askedApproval(undefined)).toBeUndefined();
  });

  test("shows a file as a picture only when its name says it is one", () => {
    expect(["a.png", "b.JPG", "c.jpeg", "d.gif", "e/f.webp"].map(imageType)).toEqual(["image/png", "image/jpeg", "image/jpeg", "image/gif", "image/webp"]);
    expect(["a.svg", "png", "a.png.txt", "a.constructor"].map(imageType)).toEqual([undefined, undefined, undefined, undefined]);
    expect(imageSource({ path: "a.png", commit: "c", data: "AAAA" })).toBe("data:image/png;base64,AAAA");
    expect(imageSource({ path: "a.txt", commit: "c", data: "AAAA" })).toBeUndefined();
  });
});

describe("the record of a link with nothing else to show", () => {
  const chain = [
    { kind: "code", doer: "agent", changes: true, reviews: false },
    { kind: "test", doer: "exec", changes: false, reviews: false },
    { kind: "look", doer: "person", changes: false, reviews: false },
  ];
  const at = (number: number, kind: string, state: string, more: Partial<TaskLink> = {}): TaskLink => ({
    number,
    kind,
    state,
    startedAt: 0,
    ...(state === "open" ? {} : { endedAt: 5 * MINUTE }),
    ...more,
  });
  const record = (link: TaskLink, before: readonly TaskLink[] = []) => linkRecord({ chain, links: [...before, link] }, link, 10 * MINUTE);

  test("says its state in the words there are, when, and its commit", () => {
    expect(record(at(3, "look", "passed", { commit: "0123456789abcdef" }))).toEqual({
      icon: expect.objectContaining({ name: "state-done" }),
      state: "approved by you",
      when: "5m ago",
      commit: "01234567",
    });
    expect(record(at(3, "look", "open"))).toMatchObject({ state: "waiting for you to approve the look link", when: "10m ago" });
    expect(record(at(2, "test", "open"))).toMatchObject({ state: "Working", icon: { name: "state-checking" } });
    expect(record(at(2, "test", "passed")).state).toBe("passed");
    expect(record(at(2, "test", "failed"))).toMatchObject({ state: "failed", icon: { name: "state-failed" } });
    expect(record(at(2, "test", "returned", { returnedBy: "failure" })).state).toBe("failed");
    expect(record(at(3, "look", "stoppedByPerson")).state).toBe("ended");
    expect(record(at(2, "test", "stoppedByRestart")).state).toBe("ended");
  });

  test("a merge link and an open link while the task merges show the merging icon", () => {
    const merge = at(2, "merge", "open");
    const withMerge = { chain: [...chain, { kind: "merge", doer: "agent", changes: true, reviews: false }], links: [merge] };
    expect(linkRecord(withMerge, merge, 10 * MINUTE)).toMatchObject({ state: "Working", icon: { name: "state-merging" } });
    const open = at(2, "test", "open");
    expect(linkRecord({ chain, links: [open], step: "merge" }, open, 10 * MINUTE)).toMatchObject({ state: "Working", icon: { name: "state-merging" } });
  });

  test("counts how many times the person sent the work back up to it", () => {
    const back = (number: number) => at(number, "look", "returned", { returnedBy: "person" });
    expect(record(back(3)).state).toBe("sent back 1 time");
    expect(record(back(5), [back(3), at(4, "look", "stoppedByRestart")]).state).toBe("sent back 2 times");
  });

  test("an approval with no result and no file has nothing to look at", () => {
    expect(asksSomething(undefined)).toBe(false);
    expect(asksSomething({ result: "", files: [] })).toBe(false);
    expect(asksSomething({ result: "Two drafts.", files: [] })).toBe(true);
    expect(asksSomething({ files: ["a.png"] })).toBe(true);
  });
});

describe("the name of a step's kind", () => {
  afterEach(() => setWordsLanguage("en"));

  test("the four built-in kinds have their names, every other kind is as the project named it", () => {
    expect(["code", "check", "review", "merge"].map(kindName)).toEqual(["Code", "Checks", "Review", "Merge"]);
    // A project's own step: its name is kept, also when it is spelled like a built-in name.
    expect(["image", "look", "Test", "Code", "checks", "Review", "Merge"].map(kindName)).toEqual(["image", "look", "Test", "Code", "checks", "Review", "Merge"]);
    setWordsLanguage("zh-Hans");
    expect(["code", "check", "review", "merge"].map(kindName)).toEqual(["代码", "测试", "审查", "合并"]);
    expect(["image", "Code", "Merge", "Review", "Checks"].map(kindName)).toEqual(["image", "Code", "Merge", "Review", "Checks"]);
  });

  test("the line of a chain and the state beside its bar say the name of a built-in kind", () => {
    const now = 100 * MINUTE;
    const running = working([step("code", "passed"), step("check", "running", { startedAt: now - 40_000 }), step("image", "later")]);
    expect(chainLine(running, now)).toBe("Checks · 40s");
    expect(chainStateNote(running)).toBe("Checks");
    expect(chainLine(working([step("image", "running", { startedAt: now - 40_000 })]), now)).toBe("image · 40s");
    setWordsLanguage("zh-Hans");
    expect(chainLine(running, now)).toBe("测试 · 40 秒");
  });

  test("a review says its findings as a count, 1 finding or 2 findings, and no findings stays", () => {
    const found = { severity: "minor" as const, file: "a.ts", line: 1, summary: "s", fix: "f" };
    const run = (findings: readonly (typeof found)[]) =>
      runRows(
        { chain: [{ kind: "review", doer: "agent", changes: false, reviews: true }], links: [{ number: 1, kind: "review", state: "passed", startedAt: 1_000, endedAt: 1_500, findings }] },
        "review",
        0,
      ).map((row) => [row.result, row.failed]);
    expect(run([found])).toEqual([["1 finding", false]]);
    expect(run([found, found])).toEqual([["2 findings", false]]);
    expect(run([])).toEqual([["no findings", false]]);
    setWordsLanguage("zh-Hans");
    expect(run([found])).toEqual([["1 个问题", false]]);
    expect(run([found, found])).toEqual([["2 个问题", false]]);
    expect(run([])).toEqual([["没有发现问题", false]]);
  });
});
