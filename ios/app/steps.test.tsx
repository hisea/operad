// Headless tests of the steps of a task on the phone (`nsh test steps.test.tsx`): the row of text tabs under the bar and what
// each step shows. The chains are the server's own, as it sends them: `server-chains.json` is a copy of the output of
// `chainProgress`, `taskChainView` and `taskLinksView`, kept equal to them by test/tasks/desktop-chain-fixture.test.ts.
import { expect, open, test, type App } from "nsh/test";
import { event, makeStandIn, routes, SERVER, task, TOKEN, type StandIn } from "./stand-in";
import { stripFade } from "../../desktop/src/logic/chain";
import { agent, chained, failedCheck, FOUND, longChat, MINUTE, NOW, person, sentOf, visibleRow, withFindings } from "./steps-fixture";

const SERVICE = "io.operad.ios.next";

function openApp(w: StandIn, options: { readonly theme?: string; readonly scale?: string; readonly languages?: string[] } = {}): Promise<App> {
  const keychain = new Map<string, string>([[SERVER, TOKEN]]);
  return open("./App.tsx", {
    platform: "ios",
    clock: { time: NOW },
    storage: { settings: JSON.stringify({ address: SERVER }), ...(options.theme === undefined ? {} : { theme: options.theme }), ...(options.scale === undefined ? {} : { scale: options.scale }) },
    network: routes(w),
    ...(options.languages === undefined ? {} : { localeSettings: { languages: options.languages } }),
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

async function openTask(w: StandIn, options: { readonly theme?: string; readonly scale?: string; readonly languages?: string[] } = {}): Promise<App> {
  const app = await openApp(w, options);
  await app.waitFor("id:row:task:t1");
  await app.press("id:row:task:t1");
  await app.waitFor("id:task-page");
  return app;
}

const tabIds = (app: App, kinds: readonly string[]): string[] => kinds.filter((kind) => app.shows(`id:step:${kind}`) || app.shows(`id:step-later:${kind}`));
const shownTab = (app: App, kinds: readonly string[]): string | undefined => kinds.find((kind) => app.shows(`id:step-line:${kind}`));
const KINDS = ["code", "check", "review"] as const;
// The light theme's `err` and `ink`.
const ERR = "#c3242cff";
const INK = "#1a1a1eff";

type Table = readonly [shown: string | undefined, later: readonly string[], counts: Readonly<Record<string, string>>, panel: boolean];
/** Each of the server's chains: the tab shown, the tabs not begun, the counts, and whether the chat or a step's panel is below. */
const TABLE: Readonly<Record<string, Table>> = {
  // Nothing began: every step is a tab not begun, and no tab is shown; the chat is.
  queued: [undefined, ["code", "check", "review"], {}, false],
  prepare: [undefined, ["code", "check", "review"], {}, false],
  first: ["code", ["check", "review"], {}, false],
  failedTwice: ["check", ["review"], { code: "2", check: "2" }, true],
  goneBack: ["code", [], { code: "2" }, false],
  restarted: ["code", ["check", "review"], {}, false],
  // Done: the chat holds the result, as on the desktop.
  done: ["code", [], {}, false],
};

for (const [name, [shown, later, counts, panel]] of Object.entries(TABLE)) {
  test(`the server's chain "${name}": its tabs, the one shown, the steps not begun, the counts, and what is below`, async () => {
    const w = makeStandIn();
    chained(w, name);
    const app = await openTask(w);
    await app.waitFor("id:step-tabs");
    // One tab for each step of the progress, in its order.
    expect(tabIds(app, KINDS)).toEqual([...KINDS]);
    expect(shownTab(app, KINDS)).toBe(shown);
    for (const kind of KINDS) {
      expect(app.shows(`id:step-later:${kind}`)).toBe(later.includes(kind));
      expect(app.shows(`id:step-count:${kind}`)).toBe(counts[kind] !== undefined);
      if (counts[kind] !== undefined) expect(app.texts()).toContain(counts[kind]);
    }
    expect(app.shows("id:step-panel")).toBe(panel);
    // The chat is made in every case; a step's panel is above it only for a step that is not the chat.
    expect(app.shows("id:message:m2")).toBe(!panel);
  });
}

test("a task with no chain, and a server that sends none, has no tabs", async () => {
  const w = makeStandIn();
  const summary = task("t1", { title: "Task t1", state: "working", step: "work", model: "anthropic/sonnet", updatedAt: NOW - MINUTE });
  w.chats["chat-t1"] = { id: "chat-t1", kind: "task", owner: "t1", agent: "claude", task: summary, messages: [person("m1", "Do the work"), agent("m2", "Built it.")], questions: [], answered: [], lastEventId: "5" };
  w.details["t1"] = { ...summary, after: [], checks: [], doneBy: "accept", openerMayAccept: false, instructions: [], reports: [] };
  w.inbox = () => ({ body: { items: [{ kind: "task", task: summary }] } });
  const app = await openTask(w);
  await app.waitFor("id:message:m2");
  expect(app.shows("id:step-tabs")).toBe(false);
  expect(app.shows("id:step-panel")).toBe(false);
  expect(app.shows("id:message-field")).toBe(true);
});

test("a task waiting for acceptance shows the result, commit, files and pictures", async () => {
  const w = makeStandIn();
  const summary = task("t1", { title: "Task t1", state: "pending", reason: "waiting for you to accept the task", model: "anthropic/sonnet", updatedAt: NOW - MINUTE });
  const asks = { result: "The page is **done**.", commit: "c1", files: ["art/icon.png", "notes.txt"] };
  w.chats["chat-t1"] = { id: "chat-t1", kind: "task", owner: "t1", agent: "claude", task: summary, messages: [person("m1", "Do the work"), agent("m2", "Built it.")], questions: [], answered: [], lastEventId: "5" };
  w.details["t1"] = { ...summary, after: [], checks: [], doneBy: "accept", openerMayAccept: false, instructions: [], reports: [], asks };
  w.details["t1/file?commit=c1&path=art/icon.png"] = { path: "art/icon.png", commit: "c1", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" };
  w.inbox = () => ({ body: { items: [{ kind: "task", task: summary }] } });
  const app = await openTask(w);
  await app.waitFor("id:task-approval");
  expect(app.texts()).toContain("The page is done.");
  expect(app.texts()).toContain("c1");
  await app.waitFor("id:picture:art/icon.png");
  expect(app.shows("id:file:notes.txt")).toBe(true);
});

test("a task waiting for acceptance whose shown step has no chat shows the approval there", async () => {
  const w = makeStandIn();
  const chain = [{ kind: "review", doer: "agent", changes: false, reviews: true }];
  const progress = [{ kind: "review", doer: "agent", state: "passed", runs: 1, failures: 0, sentBack: 0, startedAt: 1_000, endedAt: 2_000 }];
  const asks = { result: "The change is ready.", commit: "c1", files: ["notes.txt"] };
  chained(w, "done", {
    state: "pending",
    chain,
    progress,
    links: [{ number: 1, kind: "review", state: "passed", startedAt: 1_000, endedAt: 2_000, commit: "c1", findings: [] }],
    detail: { reason: "waiting for you to accept the task", asks },
  });
  const app = await openTask(w);
  await app.waitFor("id:step-panel");
  await app.waitFor("id:approval");
  expect(app.texts()).toContain("The change is ready.");
  expect(app.texts()).toContain("c1");
  expect(app.shows("id:file:notes.txt")).toBe(true);
});

test("a failed check that ran again: its line is red, its command and the end of its log are shown, and the earlier run is a row", async () => {
  const w = makeStandIn();
  failedCheck(w);
  const app = await openTask(w);
  await app.waitFor("id:link-log");
  expect(app.texts()).toContain("failed");
  expect(app.texts()).toContain("bun test");
  const log = app.texts().find((text) => text.includes("log line 29")) ?? "";
  // The end of the log: the last twelve lines.
  expect(log.split("\n")).toHaveLength(12);
  expect(log).toContain("log line 18");
  expect(log).not.toContain("log line 17");
  expect(app.spanStyle("id:step-head >> text:failed").color).toBe(ERR);
  // The log scrolls sideways by itself, not the page.
  expect(app.shows("id:link-log-scroll")).toBe(true);
  expect(app.shows("id:run:2")).toBe(true);
  // The foot: Run checks again and Done, and no message field.
  expect(app.shows("id:runChecksAgain")).toBe(true);
  expect(app.shows("id:done")).toBe(true);
  expect(app.shows("id:message-field")).toBe(false);
  // A press on the earlier run shows that run in the same place, and the latest becomes a row.
  await app.press("id:run:2");
  await app.waitFor("id:run:3");
  expect(app.shows("id:run:2")).toBe(false);
  await app.waitUntil(() => app.texts().some((text) => text.includes("earlier log")));
  await app.press("id:run:3");
  await app.waitFor("id:run:2");
});

test("Run checks again calls the server", async () => {
  const w = makeStandIn();
  failedCheck(w);
  w.answers["/v1/tasks/t1/checks"] = () => ({ body: task("t1", { state: "working", step: "check" }) });
  const app = await openTask(w);
  await app.waitFor("id:runChecksAgain");
  await app.press("id:runChecksAgain");
  await app.waitUntil(() => w.calls.some((call) => call.method === "POST" && call.path.startsWith("/v1/tasks/t1")));
});

test("a review with findings that passed: the most severe first, the result not red, and a row with the reviewer's name that opens its chat", async () => {
  const w = makeStandIn();
  chained(w, "done", { links: withFindings(FOUND) });
  const app = await openTask(w);
  await app.press("id:step:review");
  await app.waitFor("id:findings-list");
  expect(app.shows("id:finding:0")).toBe(true);
  const order = app.texts().filter((text) => text === "Long lists are cut off" || text === "The model name is cut in the table");
  expect(order).toEqual(["Long lists are cut off", "The model name is cut in the table"]);
  // Found, not failed: not red.
  expect(app.texts()).toContain("2 findings");
  expect(app.spanStyle("id:step-head >> text:2 findings").color).toBe(INK);
  await app.waitFor("id:step-chat-name");
  await app.waitUntil(() => app.texts().includes("deepseek-v4.1-flash"));
  await app.press("id:step-chat");
  await app.waitFor("id:message:r1");
});

test("a review with no findings says so; a review that failed is red", async () => {
  const w = makeStandIn();
  chained(w, "done", { links: withFindings([]) });
  const app = await openTask(w);
  await app.press("id:step:review");
  await app.waitFor("id:step-result");
  expect(app.texts()).toContain("no findings");
  expect(app.shows("id:findings-list")).toBe(false);
  const failed = makeStandIn();
  chained(failed, "goneBack");
  const second = await openTask(failed);
  await second.waitFor("id:step:review");
  await second.press("id:step:review");
  await second.waitFor("id:step-result");
  expect(second.texts()).toContain("failed");
  expect(second.spanStyle("id:step-head >> text:failed").color).toBe(ERR);
});

test("another tab: the chat is made still, keeps its draft and its messages when the person comes back; a press on the tab shown changes nothing", async () => {
  const w = makeStandIn();
  chained(w, "goneBack");
  w.details["t1/links/2/output"] = { number: 2, kind: "check", state: "passed", output: "all passed" };
  const app = await openTask(w);
  await app.waitFor("id:message:m2");
  await app.type("id:draft", "half a thought");
  expect(shownTab(app, KINDS)).toBe("code");
  // A press on the tab shown: nothing changes.
  await app.press("id:step:code");
  expect(shownTab(app, KINDS)).toBe("code");
  await app.press("id:step:check");
  await app.waitFor("id:link-log");
  expect(shownTab(app, KINDS)).toBe("check");
  expect(app.shows("id:message-field")).toBe(false);
  await app.press("id:step:check");
  expect(shownTab(app, KINDS)).toBe("check");
  await app.press("id:step:code");
  await app.waitFor("id:message:m2");
  expect(shownTab(app, KINDS)).toBe("code");
  expect(app.value("id:draft")).toBe("half a thought");
  expect(app.shows("id:step-panel")).toBe(false);
});

/** The links of the server's goneBack chain after its code step ended and a new check began (open), or ended. */
function afterCheck(open: boolean): readonly Record<string, unknown>[] {
  const links = sentOf("goneBack").links;
  return [{ ...links[0], state: "passed", endedAt: 5_000 }, links[1] ?? {}, links[2] ?? {}, { number: 4, kind: "check", state: open ? "open" : "passed", startedAt: 5_100, ...(open ? {} : { endedAt: 6_000 }) }];
}

test("an event changes the task while a step is shown: the present step is followed until one is chosen, and a chosen step stays", async () => {
  const w = makeStandIn();
  chained(w, "goneBack");
  const progress = sentOf("goneBack").progress;
  const summary = (state: string) => task("t1", { title: "Task t1", state, step: "check", model: "anthropic/sonnet", progress });
  w.chatStreams["chat-t1"] = {
    body: "",
    parts: [
      { delay: 1_000, body: event(6, { type: "task", task: summary("working") }) },
      { delay: 3_000, body: event(7, { type: "task", task: summary("working") }) },
    ],
  };
  w.details["t1/links/4/output"] = { number: 4, kind: "check", state: "open", output: "checking" };
  const app = await openTask(w);
  await app.waitFor("id:message:m2");
  expect(shownTab(app, KINDS)).toBe("code");
  // The chain goes on: the code step ended, a check begins. Nothing was chosen, so the present step is followed.
  w.details["t1"] = { ...(w.details["t1"] as Record<string, unknown>), links: afterCheck(true) };
  await app.clock?.runFor(1_000);
  await app.waitUntil(() => shownTab(app, KINDS) === "check");
  await app.waitFor("id:link-log");
  expect(app.shows("id:step-mark:check:now")).toBe(true);
  // The person chooses the review; the next event ends the check. The chosen step stays, and the tab's mark follows the event.
  await app.press("id:step:review");
  await app.waitFor("id:step-result");
  expect(shownTab(app, KINDS)).toBe("review");
  w.details["t1"] = { ...(w.details["t1"] as Record<string, unknown>), links: afterCheck(false) };
  await app.clock?.runFor(2_000);
  await app.waitUntil(() => !app.shows("id:step-mark:check:now"));
  expect(shownTab(app, KINDS)).toBe("review");
});

const APPROVAL_CHAIN = [
  { kind: "code", doer: "agent", queue: "q", changes: true, reviews: false },
  { kind: "approve", doer: "person", changes: false, reviews: false },
];

test("an approval shows what it asks, and the foot has Done as the task page has it", async () => {
  const w = makeStandIn();
  const progress = [
    { kind: "code", doer: "agent", state: "passed", runs: 1, failures: 0, sentBack: 0, startedAt: 1_000, endedAt: 2_000 },
    { kind: "approve", doer: "person", state: "waiting", runs: 1, failures: 0, sentBack: 0, startedAt: 2_100 },
  ];
  const links = [
    { number: 1, kind: "code", state: "passed", startedAt: 1_000, endedAt: 2_000, commit: "c1" },
    { number: 2, kind: "approve", state: "open", startedAt: 2_100, asks: { result: "The module is **done**.", commit: "c1", files: ["desktop/native/mod.rs"] } },
  ];
  chained(w, "done", { state: "pending", chain: APPROVAL_CHAIN, progress, links, detail: { mayAccept: true } });
  const app = await openTask(w);
  await app.waitFor("id:approval");
  expect(app.texts()).toContain("waiting for you to approve the approve link");
  expect(app.texts()).toContain("c1");
  expect(app.shows("id:approval-commit")).toBe(true);
  expect(app.shows("id:file:desktop/native/mod.rs")).toBe(true);
  expect(app.shows("id:done")).toBe(true);
  expect(app.shows("id:message-field")).toBe(false);
});

test("an id of a task in an approval's result and in a review step's findings is a chip", async () => {
  const id = "261220-3zrd";
  const named = task(id, { state: "done", title: "Fix the pairing" });
  const w = makeStandIn();
  const progress = [
    { kind: "code", doer: "agent", state: "passed", runs: 1, failures: 0, sentBack: 0, startedAt: 1_000, endedAt: 2_000 },
    { kind: "approve", doer: "person", state: "waiting", runs: 1, failures: 0, sentBack: 0, startedAt: 2_100 },
  ];
  const links = [
    { number: 1, kind: "code", state: "passed", startedAt: 1_000, endedAt: 2_000, commit: "c1" },
    { number: 2, kind: "approve", state: "open", startedAt: 2_100, asks: { result: `It follows ${id}.`, commit: "c1", files: [] } },
  ];
  chained(w, "done", { state: "pending", chain: APPROVAL_CHAIN, progress, links, detail: { mayAccept: true } });
  w.tasks = [named];
  const app = await openTask(w);
  await app.waitFor(`id:approval >> id:chip:${id}`);
  const other = makeStandIn();
  chained(other, "done", { links: withFindings([{ severity: "major", file: "src/a.ts", line: 12, summary: `Breaks ${id}`, fix: "" }]) });
  other.tasks = [named];
  const review = await openTask(other);
  await review.press("id:step:review");
  await review.waitFor(`id:finding:0 >> id:chip:${id}`);
  // The approval of a task waiting for acceptance, on the task's own page.
  const waiting = makeStandIn();
  const summary = task("t1", { title: "Task t1", state: "pending", updatedAt: NOW - MINUTE });
  waiting.chats["chat-t1"] = { id: "chat-t1", kind: "task", owner: "t1", agent: "claude", task: summary, messages: [person("m1", "Do the work")], questions: [], answered: [], lastEventId: "5" };
  waiting.details["t1"] = { ...summary, after: [], checks: [], doneBy: "accept", openerMayAccept: false, instructions: [], reports: [], asks: { result: `It follows ${id}.`, commit: "c1", files: [] } };
  waiting.inbox = () => ({ body: { items: [{ kind: "task", task: summary }] } });
  waiting.tasks = [named];
  const accept = await openTask(waiting);
  await accept.waitFor(`id:task-approval >> id:chip:${id}`);
  // And in the step panel, where the shown step has no chat.
  const stepped = makeStandIn();
  chained(stepped, "done", {
    state: "pending",
    chain: [{ kind: "review", doer: "agent", changes: false, reviews: true }],
    progress: [{ kind: "review", doer: "agent", state: "passed", runs: 1, failures: 0, sentBack: 0, startedAt: 1_000, endedAt: 2_000 }],
    links: [{ number: 1, kind: "review", state: "passed", startedAt: 1_000, endedAt: 2_000, commit: "c1", findings: [] }],
    detail: { asks: { result: `It follows ${id}.`, commit: "c1", files: [] } },
  });
  stepped.tasks = [named];
  const panel = await openTask(stepped);
  await panel.waitFor(`id:step-panel >> id:approval >> id:chip:${id}`);
});

const MANY = ["code", "check", "Screenshots in four themes", "review", "look", "merge", "ship", "close"];
const LONG = "Screenshots in four themes";
/** Eight steps, the long one among them; `present` says how many have begun (the last of them is the present one). */
function many(w: StandIn, present: number): void {
  const exec = (kind: string): boolean => kind === "check" || kind === LONG;
  const chain = MANY.map((kind) => ({ kind, doer: exec(kind) ? "exec" : "agent", ...(exec(kind) ? { commands: ["bun test"] } : {}), changes: kind === "code", reviews: kind === "review" }));
  const progress = MANY.map((kind, index) => ({ kind, doer: chain[index]?.["doer"], state: index < present - 1 ? "passed" : index === present - 1 ? "running" : "later", runs: index < present ? 1 : 0, failures: 0, sentBack: 0 }));
  const links = MANY.slice(0, present).map((kind, index) => ({ number: index + 1, kind, state: index < present - 1 ? "passed" : "open", startedAt: 1_000 * (index + 1), ...(index < present - 1 ? { endedAt: 1_000 * (index + 1) + 500 } : {}) }));
  chained(w, "first", { chain, progress, links });
  w.details["t1/links/3/output"] = { number: 3, kind: LONG, state: "open", output: "light: 14 pages" };
}

// The long tab is as wide as what it shows (its name cut at 132, at 100 %, and its mark), its underline ends there and the next
// tab follows after 24; the limit grows with the text size and never past it. Shown first (the present step) and another chosen.
for (const [scale, limit] of [["100", 132], ["125", 165]] as const) {
  for (const chosen of ["first", "other"] as const) {
    test(`many steps and a long name at ${scale} %, ${chosen === "first" ? "the long tab first shown" : "another tab chosen"}: the tab ends at its text`, async () => {
      const w = makeStandIn();
      many(w, 3);
      const app = await openTask(w, { scale });
      await app.waitFor("id:step-tabs-scroll");
      expect(tabIds(app, MANY)).toHaveLength(MANY.length);
      expect(shownTab(app, MANY)).toBe(LONG);
      if (chosen === "other") {
        await app.press("id:step:check");
        expect(shownTab(app, MANY)).toBe("check");
      }
      const name = app.layout(`id:step-name:${LONG}`);
      const tab = app.layout(`id:step:${LONG}`);
      expect(name).toBeDefined();
      expect(tab).toBeDefined();
      const drawn = name?.width ?? 0;
      expect(drawn).toBeLessThanOrEqual(limit);
      // The tab is the name, the gap and the running mark (6 and 6), and nothing more: no blank tail after the cut name.
      expect(tab?.width ?? 0).toBeLessThanOrEqual(drawn + 12 + 0.5);
      if (chosen === "first") {
        expect(Math.abs((app.layout(`id:step-line:${LONG}`)?.width ?? 0) - (tab?.width ?? 0))).toBeLessThan(1);
      }
      // The next tab follows after 24, under the fade.
      const next = app.layout("id:step-later:review");
      expect(Math.abs((next?.x ?? 0) - ((tab?.x ?? 0) + (tab?.width ?? 0)) - 24)).toBeLessThan(1);
      // A cut name is whole at the head of its step, only when the long step is the one shown.
      if (chosen === "first") {
        await app.waitFor("id:step-title");
        expect(app.texts().filter((text) => text === LONG).length).toBeGreaterThan(0);
      } else {
        expect(app.shows("id:step-title")).toBe(false);
      }
    });
  }
}

test("a cut name is said whole at the head of its own step too, and only when it is cut", async () => {
  const w = makeStandIn();
  const chain = [{ kind: LONG, doer: "agent", changes: true, reviews: false }, { kind: "check", doer: "exec", commands: ["bun test"], changes: false, reviews: false }];
  const progress = [{ kind: LONG, doer: "agent", state: "running", runs: 1, failures: 0, sentBack: 0 }, { kind: "check", doer: "exec", state: "later", runs: 0, failures: 0, sentBack: 0 }];
  chained(w, "first", { chain, progress, links: [{ number: 1, kind: LONG, state: "open", startedAt: 1_000 }] });
  const app = await openTask(w);
  await app.waitFor("id:step-tabs");
  await app.waitFor("id:step-title");
  expect(app.shows("id:messages") || app.shows("id:message-field")).toBe(true);
  expect(app.texts().filter((text) => text === LONG).length).toBeGreaterThan(0);
  const short = makeStandIn();
  chained(short, "first");
  const other = await openTask(short);
  await other.waitFor("id:step-tabs");
  expect(other.shows("id:step-title")).toBe(false);
});

for (const theme of ["light", "dark", "paper", "paper-dark"]) {
  test(`the tabs and a step are drawn on the ${theme} theme`, async () => {
    const w = makeStandIn();
    failedCheck(w);
    const app = await openTask(w, { theme });
    await app.waitFor("id:link-log");
    expect(app.shows("id:step-line:check")).toBe(true);
    expect(app.viewStyle("id:step-line:check")?.backgroundColor).toBeDefined();
  });
}

test("a running step has the mark of the desktop, a failed one the cross named failed, a cut-off run neither", async () => {
  const w = makeStandIn();
  chained(w, "first");
  const first = await openTask(w);
  await first.waitFor("id:step-tabs");
  expect(first.shows("id:step-mark:code:now")).toBe(true);
  expect(first.shows("id:step-mark:code:failed")).toBe(false);
  const failed = makeStandIn();
  failedCheck(failed);
  const second = await openTask(failed);
  await second.waitFor("id:step-tabs");
  expect(second.shows("id:step-mark:check:failed")).toBe(true);
  expect(second.accessibility("id:step-mark:check:failed")?.label).toBe("failed");
  expect(second.shows("id:step-mark:code:now")).toBe(false);
  // The restart cut the first run off: the new run is the step's mark, the cut one has none of its own.
  const restarted = makeStandIn();
  chained(restarted, "restarted");
  const third = await openTask(restarted);
  await third.waitFor("id:step-tabs");
  expect(third.shows("id:step-mark:code:now")).toBe(true);
  expect(third.shows("id:step-mark:code:failed")).toBe(false);
  expect(third.shows("id:step-count:code")).toBe(false);
});

test("the log of a running check follows what the commands write, and is not read any more once the step ends", async () => {
  const w = makeStandIn();
  const links = [
    { number: 1, kind: "code", state: "passed", startedAt: NOW - 5 * MINUTE, endedAt: NOW - 3 * MINUTE, commit: "c1" },
    { number: 2, kind: "check", state: "open", startedAt: NOW - MINUTE },
  ];
  const progress = [
    { kind: "code", doer: "agent", state: "passed", runs: 1, failures: 0, sentBack: 0 },
    { kind: "check", doer: "exec", state: "running", runs: 1, failures: 0, sentBack: 0, startedAt: NOW - MINUTE },
    { kind: "review", doer: "agent", state: "later", runs: 0, failures: 0, sentBack: 0 },
  ];
  chained(w, "first", { links, progress });
  const ended = task("t1", { title: "Task t1", state: "pending", model: "anthropic/sonnet", progress: [progress[0], { ...progress[1], state: "passed" }, progress[2]] });
  w.chatStreams["chat-t1"] = { body: "", parts: [{ delay: 6_000, body: event(6, { type: "task", task: ended }) }] };
  let output = "first line";
  w.details["t1/links/2/output"] = { number: 2, kind: "check", state: "open", get output() { return output; } };
  const app = await openTask(w);
  await app.waitFor("id:link-log");
  expect(shownTab(app, KINDS)).toBe("check");
  expect(app.texts()).toContain("first line");
  output = "first line\nsecond line";
  await app.clock?.runFor(1_100);
  await app.waitUntil(() => app.texts().some((text) => text.includes("second line")));
  // Still reading while it runs: more seconds, more reads.
  const reads = (): number => app.requests().filter((request) => request.url.endsWith("/links/2/output")).length;
  const before = reads();
  await app.clock?.runFor(2_100);
  expect(reads()).toBeGreaterThan(before);
  // The step ends by an event: the chain stands at its end, the chat is the present step again, and no read of the log is made.
  w.details["t1"] = { ...(w.details["t1"] as Record<string, unknown>), state: "pending", links: [links[0], { ...links[1], state: "passed", endedAt: NOW }] };
  output = "first line\nsecond line\nthe end";
  await app.clock?.runFor(3_000);
  await app.waitUntil(() => !app.shows("id:link-log"));
  const settled = reads();
  await app.clock?.runFor(5_000);
  expect(reads()).toBe(settled);
});

test("the images the code step made are shown under the state line once it ended, as the desktop shows them", async () => {
  const w = makeStandIn();
  chained(w, "done");
  w.details["t1/links/1/files"] = { commit: "c1", files: ["shot.png", "notes.md"] };
  const app = await openTask(w);
  await app.waitFor("id:message:m2");
  await app.waitFor("id:file:shot.png");
  expect(app.shows("id:file:notes.md")).toBe(false);
  expect(shownTab(app, KINDS)).toBe("code");
  // A code step that still runs has none.
  const running = makeStandIn();
  chained(running, "first");
  running.details["t1/links/1/files"] = { commit: "c1", files: ["shot.png"] };
  const second = await openTask(running);
  await second.waitFor("id:message:m2");
  expect(second.shows("id:file:shot.png")).toBe(false);
});

test("an earlier round of a record that was gone back into is a row of its own and can be shown", async () => {
  const w = makeStandIn();
  const links = [
    { number: 1, kind: "code", state: "passed", startedAt: 1_000, endedAt: 2_000, commit: "c1" },
    { number: 2, kind: "check", state: "failed", startedAt: 2_100, endedAt: 3_000, reenteredAt: [4_100] },
  ];
  const progress = [
    { kind: "code", doer: "agent", state: "passed", runs: 1, failures: 0, sentBack: 0 },
    { kind: "check", doer: "exec", state: "failed", runs: 2, failures: 2, sentBack: 0, startedAt: 4_100, endedAt: 5_000 },
    { kind: "review", doer: "agent", state: "later", runs: 0, failures: 0, sentBack: 0 },
  ];
  chained(w, "failedTwice", { links: [links[0] ?? {}, { ...links[1], endedAt: 5_000 }], progress });
  w.details["t1/links/2/output"] = { number: 2, kind: "check", state: "failed", output: "the log" };
  const app = await openTask(w);
  await app.waitFor("id:link-log");
  expect(app.shows("id:run:2:1")).toBe(true);
  expect(app.shows("id:run:2:2")).toBe(false);
  await app.press("id:run:2:1");
  await app.waitFor("id:run:2:2");
  expect(app.shows("id:run:2:1")).toBe(false);
  // The earlier round says nothing of how it ended: not red.
  expect(app.spanStyle("id:step-head >> text:ended").color).toBe(INK);
});

test("eight steps and fifteen runs, at 90 and 125 percent of the Fonts setting: every tab is there and the page holds", async () => {
  const names = ["code", "check", "review", "look", "docs", "ship", "merge", "close"];
  const chain = names.map((kind) => ({ kind, doer: kind === "check" ? "exec" : "agent", ...(kind === "check" ? { commands: ["bun test"] } : {}), changes: kind === "code", reviews: kind === "review" }));
  const progress = names.map((kind, index) => ({ kind, doer: index === 1 ? "exec" : "agent", state: index === 1 ? "failed" : index === 0 ? "passed" : "later", runs: index < 2 ? 8 : 0, failures: index === 1 ? 7 : 0, sentBack: 0 }));
  const links = Array.from({ length: 15 }, (_, index) => ({ number: index + 1, kind: index % 2 === 0 ? "check" : "code", state: index === 14 ? "failed" : "returned", returnedBy: "failure", startedAt: 1_000 * (index + 1), endedAt: 1_000 * (index + 1) + 500 }));
  for (const scale of ["90", "125"]) {
    const w = makeStandIn();
    chained(w, "failedTwice", { chain, progress, links, state: "pending" });
    w.details["t1/links/15/output"] = { number: 15, kind: "check", state: "failed", output: "boom" };
    const keychain = new Map<string, string>([[SERVER, TOKEN]]);
    const app = await open("./App.tsx", {
      platform: "ios",
      clock: { time: NOW },
      storage: { settings: JSON.stringify({ address: SERVER }), scale },
      network: routes(w),
      modules: { "nsh-keychain": { "Keychain.get": (service: string, account: string) => (service === SERVICE ? (keychain.get(account) ?? null) : null), "Keychain.set": () => undefined, "Keychain.delete": () => undefined } },
    });
    await app.waitFor("id:row:task:t1");
    await app.press("id:row:task:t1");
    await app.waitFor("id:step-tabs");
    expect(names.filter((kind) => app.shows(`id:step:${kind}`) || app.shows(`id:step-later:${kind}`))).toHaveLength(8);
    await app.waitFor("id:link-log");
    // The earlier runs of the step are rows, the shown one is the line.
    expect(app.shows("id:run:13")).toBe(true);
    const tabs = app.layout("id:step-tabs");
    const row = app.layout("id:step:check");
    expect(tabs === null || row === null ? 0 : row.height).toBeGreaterThanOrEqual(44);
    app.dispose();
  }
});

test("a step not begun cannot be pressed and is dimmed for a screen reader", async () => {
  const w = makeStandIn();
  chained(w, "first");
  const app = await openTask(w);
  await app.waitFor("id:step-later:check");
  expect(app.accessibility("id:step-later:check")?.disabled).toBe(true);
  expect(app.enabled("id:step-later:check")).toBe(false);
  expect(shownTab(app, KINDS)).toBe("code");
  expect(app.shows("id:step-panel")).toBe(false);
});

test("the edge fade of the tabs: the measured widths of the tabs and of the strip decide it, by the shared stripFade", async () => {
  const few = makeStandIn();
  chained(few, "goneBack");
  const narrow = await openTask(few);
  await narrow.waitFor("id:step-tabs-row");
  const rowNarrow = narrow.layout("id:step-tabs-row")?.width ?? 0;
  const stripNarrow = narrow.layout("id:step-tabs-scroll")?.width ?? 0;
  expect(stripNarrow).toBeGreaterThan(0);
  expect(rowNarrow).toBeGreaterThan(0);
  expect(rowNarrow).toBeLessThanOrEqual(stripNarrow);
  expect(stripFade(rowNarrow, stripNarrow)).toBe(0);
  const names = ["code", "check", "Screenshots in four themes", "review", "look", "docs", "merge", "close"];
  const chain = names.map((kind) => ({ kind, doer: "agent", changes: kind === "code", reviews: kind === "review" }));
  const progress = names.map((kind, index) => ({ kind, doer: "agent", state: index === 0 ? "running" : "later", runs: index === 0 ? 1 : 0, failures: 0, sentBack: 0 }));
  const many = makeStandIn();
  chained(many, "first", { chain, progress });
  const wide = await openTask(many);
  await wide.waitFor("id:step-tabs-row");
  const rowWide = wide.layout("id:step-tabs-row")?.width ?? 0;
  const stripWide = wide.layout("id:step-tabs-scroll")?.width ?? 0;
  expect(rowWide).toBeGreaterThan(stripWide);
  expect(stripFade(rowWide, stripWide)).toBe(28);
});

/** The visible row of the list is the last of the sixty, or the one a message that came meanwhile makes the last. */
const LAST = (row: { readonly id: string } | undefined): boolean => row?.id === "m59" || row?.id === "m60";

for (const [where, distance] of [["at the end of the chat", 0], ["in the middle of the chat", -600]] as const) {
  test(`the place of the chat ${where} is the same after another step, also when a message came meanwhile`, async () => {
    for (const meanwhile of [false, true]) {
      const w = makeStandIn();
      longChat(w);
      w.chatStreams["chat-t1"] = {
        body: "",
        parts: meanwhile ? [{ delay: 2_000, body: event(6, { type: "message", message: { id: "m60", from: "agent", text: "Message number 60", attachments: [], time: NOW } }) }] : [],
      };
      const app = await openTask(w);
      await app.waitFor("id:message:m59");
      if (distance !== 0) await app.scroll("id:messages", distance);
      const before = visibleRow(app);
      expect(before).toBeDefined();
      await app.press("id:step:check");
      await app.waitFor("id:link-log");
      if (meanwhile) {
        await app.clock?.runFor(2_500);
        // Delivered while the other step stands: the newest message is m60 (the list is hidden, a marker says it), asserted before the way back.
        expect(app.layout("id:chat-latest:m60")).not.toBeNull();
      }
      await app.press("id:step:code");
      await app.waitFor("id:messages");
      const after = visibleRow(app);
      if (distance === 0) {
        // At the end it stays at the end: the last message is the one in view.
        expect(LAST(after)).toBe(true);
      } else {
        // In the middle: the same row, in the same place.
        expect(before?.id).not.toBe("m59");
        expect(after?.id).toBe(before?.id);
        expect(Math.abs((after?.y ?? 0) - (before?.y ?? 0))).toBeLessThanOrEqual(1);
      }
      app.dispose();
    }
  });
}

test("the chat of a review opens above the task, and the way back returns to the task at the step that was shown", async () => {
  const w = makeStandIn();
  chained(w, "done", { links: withFindings(FOUND) });
  const app = await openTask(w);
  await app.press("id:step:review");
  await app.waitFor("id:step-chat");
  expect(app.count("id:task-page")).toBe(1);
  await app.press("id:step-chat");
  await app.waitFor("id:message:r1");
  // Above the task: the task's page is still made, under it, and not in view.
  expect(app.shows("id:step-tabs")).toBe(false);
  expect(app.shows("id:step-line:review")).toBe(false);
  expect(app.texts()).toContain("Task t1");
  // The button.
  await app.press("id:back");
  await app.waitFor("id:step-line:review");
  expect(app.shows("id:message:r1")).toBe(false);
  expect(app.shows("id:findings-list")).toBe(true);
  expect(shownTab(app, KINDS)).toBe("review");
});

test("the chat of an agent step opens above the task too, and back returns to that step", async () => {
  const w = makeStandIn();
  // The chain's own code step is the chat; make the check step an agent step that another task runs.
  const agentLinks = sentOf("done").links.map((link) => (link["kind"] === "check" ? { ...link, taskId: "t-r1" } : link));
  chained(w, "done", { links: agentLinks, chain: sentOf("done").chain.map((item) => (item["kind"] === "check" ? { kind: "check", doer: "agent", changes: false, reviews: false } : item)) });
  const app = await openTask(w);
  await app.press("id:step:check");
  await app.waitFor("id:step-chat");
  await app.press("id:step-chat");
  await app.waitFor("id:message:r1");
  expect(app.shows("id:step-tabs")).toBe(false);
  await app.press("id:back");
  await app.waitFor("id:step-line:check");
  expect(shownTab(app, KINDS)).toBe("check");
});

test("an approval that was given says what the desktop says: approved by you; one that waits names the link", async () => {
  for (const [state, words] of [["passed", "approved by you"], ["open", "waiting for you to approve the approve link"]] as const) {
    const w = makeStandIn();
    const progress = [
      { kind: "code", doer: "agent", state: "passed", runs: 1, failures: 0, sentBack: 0, startedAt: 1_000, endedAt: 2_000 },
      { kind: "approve", doer: "person", state: state === "open" ? "waiting" : "passed", runs: 1, failures: 0, sentBack: 0, startedAt: 2_100 },
    ];
    const links = [
      { number: 1, kind: "code", state: "passed", startedAt: 1_000, endedAt: 2_000, commit: "c1" },
      { number: 2, kind: "approve", state, startedAt: 2_100, ...(state === "open" ? { asks: { result: "The module is done.", commit: "c1", files: [] } } : { endedAt: 3_000 }) },
    ];
    chained(w, "done", { state: state === "open" ? "pending" : "working", chain: APPROVAL_CHAIN, progress, links });
    const app = await openTask(w);
    await app.waitFor("id:step-tabs");
    if (state === "passed") await app.press("id:step:approve");
    await app.waitFor("id:step-result");
    expect(app.texts()).toContain(words);
    expect(app.texts()).not.toContain("passed");
    app.dispose();
  }
});

// The names of the steps: the four built-in kinds by their ids, a project's own kind as it named it; the ids of the tabs stay the kinds.
for (const [languages, names] of [[undefined, ["Code", "Checks", "Review"]], [["zh-Hans-CN"], ["代码", "测试", "审查"]]] as const) {
  test(`the tabs name the built-in steps ${languages === undefined ? "in English" : "in Chinese"}: the text, the name for a screen reader and the one of a step to come`, async () => {
    const w = makeStandIn();
    chained(w, "first");
    const app = await openTask(w, languages === undefined ? {} : { languages: [...languages] });
    await app.waitFor("id:step-tabs");
    expect(app.accessibility("id:step:code")?.label).toBe(names[0]);
    expect(app.accessibility("id:step-later:check")?.label).toBe(names[1]);
    expect(app.accessibility("id:step-later:review")?.label).toBe(names[2]);
    for (const name of names) expect(app.texts()).toContain(name);
  });
}

test("a project's own step keeps its name, also when it is spelled like a built-in one, and merge has its name", async () => {
  const w = makeStandIn();
  const kinds = ["code", "Review", "merge", "look"];
  const chain = kinds.map((kind) => ({ kind, doer: "agent", changes: kind === "code", reviews: false }));
  const progress = kinds.map((kind, index) => ({ kind, doer: "agent", state: index === 0 ? "running" : "later", runs: index === 0 ? 1 : 0, failures: 0, sentBack: 0 }));
  chained(w, "first", { chain, progress, links: [{ number: 1, kind: "code", state: "open", startedAt: 1_000 }] });
  const app = await openTask(w);
  await app.waitFor("id:step-tabs");
  expect(app.accessibility("id:step:code")?.label).toBe("Code");
  expect(app.accessibility("id:step-later:Review")?.label).toBe("Review");
  expect(app.accessibility("id:step-later:merge")?.label).toBe("Merge");
  expect(app.accessibility("id:step-later:look")?.label).toBe("look");
});

test("in Chinese merge is 合并, and a project's own step spelled like a built-in one keeps its own spelling", async () => {
  const w = makeStandIn();
  const kinds = ["code", "Review", "merge", "Merge", "look"];
  const chain = kinds.map((kind) => ({ kind, doer: "agent", changes: kind === "code", reviews: false }));
  const progress = kinds.map((kind, index) => ({ kind, doer: "agent", state: index === 0 ? "running" : "later", runs: index === 0 ? 1 : 0, failures: 0, sentBack: 0 }));
  chained(w, "first", { chain, progress, links: [{ number: 1, kind: "code", state: "open", startedAt: 1_000 }] });
  const app = await openTask(w, { languages: ["zh-Hans-CN"] });
  await app.waitFor("id:step-tabs");
  expect(app.accessibility("id:step:code")?.label).toBe("代码");
  expect(app.accessibility("id:step-later:Review")?.label).toBe("Review");
  expect(app.accessibility("id:step-later:merge")?.label).toBe("合并");
  expect(app.accessibility("id:step-later:Merge")?.label).toBe("Merge");
  expect(app.accessibility("id:step-later:look")?.label).toBe("look");
});

for (const [languages, one, two, none] of [[undefined, "1 finding", "2 findings", "no findings"], [["zh-Hans-CN"], "1 个问题", "2 个问题", "没有发现问题"]] as const) {
  test(`a review's result is its count of findings ${languages === undefined ? "in English" : "in Chinese"}: one, two and none, in the shown run and the earlier ones`, async () => {
    const w = makeStandIn();
    chained(w, "done", { links: withFindings(FOUND) });
    const app = await openTask(w, languages === undefined ? {} : { languages: [...languages] });
    await app.press("id:step:review");
    await app.waitFor("id:findings-list");
    expect(app.spanStyle("id:step-head >> text:" + two).color).toBe(INK);
    const one_ = makeStandIn();
    chained(one_, "done", { links: withFindings(FOUND.slice(0, 1)) });
    const single = await openTask(one_, languages === undefined ? {} : { languages: [...languages] });
    await single.press("id:step:review");
    await single.waitFor("id:findings-list");
    expect(single.texts()).toContain(one);
    const empty = makeStandIn();
    chained(empty, "done", { links: withFindings([]) });
    const nothing = await openTask(empty, languages === undefined ? {} : { languages: [...languages] });
    await nothing.press("id:step:review");
    await nothing.waitFor("id:step-head");
    expect(nothing.texts()).toContain(none);
  });

  test(`the earlier runs of a review say their count too ${languages === undefined ? "in English" : "in Chinese"}, red only for a run that failed`, async () => {
    const w = makeStandIn();
    const base = withFindings(FOUND);
    const first = base.find((link) => link["kind"] === "review") as Record<string, unknown>;
    const number = Number(first["number"]);
    const earlier = { ...first, state: "returned", returnedBy: "failure" };
    const latest = { ...first, number: number + 1, startedAt: Number(first["startedAt"]) + 10_000, endedAt: Number(first["endedAt"]) + 10_000, findings: FOUND.slice(0, 1) };
    chained(w, "done", { links: [...base.filter((link) => link !== first), earlier, latest] });
    const app = await openTask(w, languages === undefined ? {} : { languages: [...languages] });
    await app.press("id:step:review");
    await app.waitFor("id:run:" + String(number));
    expect(app.texts()).toContain(one);
    expect(app.spanStyle("id:run-result:" + String(number) + " >> text:" + two).color).toBe(ERR);
  });
}
