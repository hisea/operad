// What the card of /queues, /today and /doctor says (src/logic/commandcard.ts), as tables of cases, and when the open
// card reads again. The views of both apps draw what these give.
import { describe, expect, test } from "bun:test";
import { OperadApiError, type DoctorCheck, type OperadClient, type QueuesAnswer, type QueueTask, type TodayAnswer, type Usage } from "../../src/api/operad-api";
import { commandsFor } from "../../src/logic/botmenu";
import type { Change, ReadClock } from "../../src/logic/changes";
import {
  bytesText,
  cardChangeIn,
  cardScope,
  cardsOf,
  cardTouched,
  CommandCards,
  doctorView,
  elapsedText,
  PLANS_RECENT_MS,
  queuesView,
  todayView,
  WAITING_SHOWN,
  withCardRow,
  type CardName,
} from "../../src/logic/commandcard";
import { readUsage } from "../../src/logic/usage";
import type { Cell, Cells } from "../../src/logic/chatsession";
import { task as fixtureTask } from "../fixtures";
import { taskReasonLine } from "../../../src/connection/lines";

// A clock the test moves by hand: a run ends every wait there is.
class ManualReadClock implements ReadClock {
  private readonly timers: (() => void)[] = [];
  setTimeout(tick: () => void): unknown {
    return this.timers.push(tick) - 1;
  }
  clearTimeout(handle: unknown): void {
    this.timers[handle as number] = () => undefined;
  }
  run(): void {
    for (const tick of this.timers.splice(0)) tick();
  }
}

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;

const queued = (id: string, held: boolean | undefined, extra: Partial<QueueTask> = {}): QueueTask => ({
  id,
  title: `Title ${id}`,
  state: held === false ? "queued" : "working",
  queue: "claude",
  since: NOW - 5 * MINUTE,
  waitsFor: [],
  ...(held === undefined ? {} : { held }),
  ...extra,
});

const queues = (tasks: readonly QueueTask[], extra: Partial<QueuesAnswer> = {}): QueuesAnswer => ({
  projects: [{ project: "operad", queues: [{ name: "claude", places: 2, used: 1, tasks }] }],
  agents: [],
  nodes: [],
  ...extra,
});

const rowsOf = (answer: QueuesAnswer, opened: ReadonlySet<string> = new Set()) => queuesView(answer, [], {}, opened, NOW).groups[0]?.queues[0];

// Every reason the server can give a task that /v1/queues lists (queued or working), in the server's own words, with the
// code its mapping gives it. "place": the card words it; "server": the card shows the server's own line.
const WAITS: readonly { readonly reason: string; readonly code: string; readonly shows: "place" | "server"; readonly begins?: string }[] = [
  { reason: 'waiting for a place in queue "claude"', code: "waiting-for-place", shows: "place" },
  { reason: 'queue "claude" is full', code: "queue-full", shows: "place" },
  { reason: 'queue "claude" has no agents', code: "queue-has-no-agents", shows: "server" },
  { reason: 'queue "claude" has no settings', code: "queue-has-no-settings", shows: "server" },
  { reason: 'queue "claude" is not in the project settings', code: "queue-not-in-settings", shows: "server" },
  { reason: 'queue "claude" names worker node "mini", which the home does not know', code: "queue-names-unknown-node", shows: "server" },
  { reason: 'no agent in queue "claude" allows model "opus"; allowed models: sonnet, haiku', code: "no-agent-for-model", shows: "server" },
  { reason: 'worker node "mini" does not answer', code: "worker-node-does-not-answer", shows: "server" },
  { reason: "waiting for tasks: a, b", code: "waiting-for-tasks", shows: "server" },
  { reason: "starts at 1800000600000", code: "starts-at", shows: "server", begins: "starts at " },
  { reason: "next at 1800000600000", code: "next-at", shows: "server", begins: "Next: " },
  { reason: "skipped 2 times, next at 1800000600000", code: "skipped-times-next-at", shows: "server", begins: "skipped 2 times, Next: " },
  { reason: "could not open repeat: no such queue", code: "repeat-could-not-open", shows: "server" },
  { reason: "waiting for confirmation", code: "waiting-for-confirmation", shows: "server" },
  { reason: "paused", code: "paused", shows: "server" },
  { reason: "waiting to merge", code: "waiting-to-merge", shows: "server" },
  { reason: "checks run again", code: "checks-run-again", shows: "server" },
  { reason: "checks changed, run again", code: "checks-changed-run-again", shows: "server" },
];

describe("what a queued task waits for", () => {
  for (const wait of WAITS) {
    test(wait.code, () => {
      const reasonLine = taskReasonLine(wait.reason);
      expect(reasonLine.code).toBe(wait.code);
      const status = rowsOf(queues([queued("t", false, { reason: wait.reason, reasonLine })]))?.rows[0]?.status;
      if (wait.shows === "place") expect(status).toBe("waiting for a place");
      else if (wait.begins === undefined) expect(status).toBe(wait.reason);
      else {
        // A time in the server's line is read as a time of day.
        expect(status).toStartWith(wait.begins);
        expect(status).not.toContain("1800000600000");
      }
    });
  }
});

describe("the list \"/\"", () => {
  const rows: readonly { readonly name: string; readonly text: string; readonly cards: readonly CardName[]; readonly found: readonly string[] }[] = [
    { name: "all three in a chat with no menu", text: "/", cards: ["/queues", "/today", "/doctor"], found: ["/queues", "/today", "/doctor"] },
    { name: "narrowed by what is typed", text: "/to", cards: ["/queues", "/today", "/doctor"], found: ["/today"] },
    { name: "one the server has no read for is left out", text: "/", cards: ["/today"], found: ["/today"] },
    { name: "none without the slash", text: "queues", cards: ["/queues"], found: [] },
  ];
  for (const row of rows) {
    test(row.name, () => expect(commandsFor(row.text, undefined, [], row.cards).map((command): string => command.name)).toEqual([...row.found]));
  }

  test("a skill with the name of an offered command is not listed beside it", () => {
    expect(commandsFor("/", undefined, [{ name: "today" }, { name: "usage" }], ["/today"]).map((command): string => command.name)).toEqual(["/today", "/usage"]);
  });
});

describe("which project a chat's card is about", () => {
  const rows: readonly { readonly name: string; readonly chat: Parameters<typeof cardScope>[0]; readonly project: string | undefined }[] = [
    { name: "a project's chat", chat: { kind: "project", owner: "operad" }, project: "operad" },
    { name: "a task of a project", chat: { kind: "task", owner: "t1", task: { owner: { type: "project", id: "operad" } } }, project: "operad" },
    { name: "a bot's chat", chat: { kind: "bot", owner: "b1" }, project: undefined },
    { name: "a bot's task", chat: { kind: "task", owner: "t1", task: { owner: { type: "bot", id: "b1" } } }, project: undefined },
    { name: "a chat not read yet", chat: undefined, project: undefined },
  ];
  for (const row of rows) {
    test(row.name, () => expect(cardScope(row.chat).project).toBe(row.project));
  }
});

describe("the card in the chat's list", () => {
  test("it is the last row; with no card the list has the chat's rows and nothing else", () => {
    const rows = [{ key: "m1" }];
    expect(withCardRow(rows, false)).toBe(rows);
    expect(withCardRow(rows, true).map((row) => row.key)).toEqual(["m1", "card"]);
  });
});

describe("/queues", () => {
  test("what holds a place comes first, then three that wait, then the rest behind the count", () => {
    const waiting = ["w1", "w2", "w3", "w4", "w5"].map((id) => queued(id, false));
    const queue = rowsOf(queues([...waiting, queued("h1", true)]));
    expect(WAITING_SHOWN).toBe(3);
    expect(queue?.rows.map((row) => row.task)).toEqual(["h1", "w1", "w2", "w3"]);
    expect(queue?.more).toBe(2);
    const opened = rowsOf(queues([...waiting, queued("h1", true)]), new Set(["operad/claude"]));
    expect(opened?.rows).toHaveLength(6);
    expect(opened?.more).toBe(0);
  });

  const lines: readonly { readonly name: string; readonly task: QueueTask; readonly status: string }[] = [
    { name: "a working task says Working", task: queued("t", true, { step: "work" }), status: "Working" },
    { name: "a step other than the agent's work is named", task: queued("t", true, { step: "check" }), status: "Running checks" },
    { name: "one with no reason waits for a place", task: queued("t", false), status: "waiting for a place" },
    {
      name: "one that waits for tasks says which, in the present",
      task: queued("t", false, { reason: "waiting for tasks: a, b", reasonLine: { code: "waiting-for-tasks", text: "waiting for tasks: a, b", tasks: ["a", "b"] } }),
      status: "waiting for tasks: a, b",
    },
    // An older server does not say `held`.
    { name: "an older server: queued waits", task: queued("t", undefined, { state: "queued" }), status: "waiting for a place" },
    { name: "an older server: working holds", task: queued("t", undefined), status: "Working" },
  ];
  for (const row of lines) {
    test(row.name, () => expect(rowsOf(queues([row.task]))?.rows[0]?.status).toBe(row.status));
  }

  test("a task in two queues shows each queue's command, and its own queue in the other", () => {
    const task = queued("t", true, { step: "check", checks: ["bun test"] });
    const view = queuesView(
      {
        ...queues([]),
        projects: [{ project: "operad", queues: [{ name: "claude", places: 1, used: 1, tasks: [task] }, { name: "checks", places: 1, used: 1, tasks: [task] }] }],
      },
      [],
      {},
      new Set(),
      NOW,
    );
    expect(view.groups[0]?.queues.map((queue) => [queue.rows[0]?.own, queue.rows[0]?.commands])).toEqual([
      [undefined, ["bun test"]],
      ["Queue claude", ["bun test"]],
    ]);
    // In one queue only, no command is shown.
    expect(rowsOf(queues([task]))?.rows[0]?.commands).toEqual([]);
  });

  test("the projects are named over their queues only where the chat is not of one", () => {
    expect(queuesView(queues([]), [], {}, new Set(), NOW).groups[0]?.heading).toBe("operad");
    expect(queuesView(queues([]), [], { project: "operad" }, new Set(), NOW).groups[0]?.heading).toBeUndefined();
  });

  const nodes: readonly { readonly name: string; readonly node: QueuesAnswer["nodes"]; readonly line: string }[] = [
    { name: "connected", node: [{ name: "mini", fingerprint: "f", joinedAt: 0, online: true, ready: true }], line: "Online" },
    { name: "away", node: [{ name: "mini", fingerprint: "f", joinedAt: 0, online: false, ready: false, lastSeenAt: NOW - 12 * MINUTE }], line: "Last seen 12m ago" },
    { name: "never seen", node: [], line: "Offline" },
  ];
  for (const row of nodes) {
    test(`a worker node ${row.name}`, () => {
      const answer = queues([], { projects: [{ project: "operad", queues: [{ name: "pi", places: 1, used: 0, workerNode: "mini", tasks: [] }] }], nodes: row.node });
      expect(rowsOf(answer)?.node?.line).toBe(row.line);
    });
  }

  test("each agent says how many sessions run and what is left of its tightest window", () => {
    const usage: readonly Usage[] = [{ id: "claude", title: "Claude", windows: [{ label: "7d", leftPercent: 80 }, { label: "5h", leftPercent: 62 }], stale: false }];
    const view = queuesView(queues([], { agents: [{ name: "claude", used: 3 }, { name: "pi", used: 0 }] }), usage, {}, new Set(), NOW);
    expect(view.agents).toEqual([
      { agent: "claude", name: "Claude", used: 3, left: "62% left", room: "100% left" },
      { agent: "pi", name: "pi", used: 0, room: "100% left" },
    ]);
  });

  const spans: readonly (readonly [number, string])[] = [
    [0, "0m"],
    [59_000, "0m"],
    [12 * MINUTE + 59_000, "12m"],
    [80 * MINUTE, "1h 20m"],
    [-5 * MINUTE, "0m"],
  ];
  for (const [ms, text] of spans) {
    test(`${ms} ms is ${text}`, () => expect(elapsedText(ms)).toBe(text));
  }
});

describe("/today", () => {
  const summary = fixtureTask("a", { title: "A", state: "pending", reason: "waiting for you to accept the task" });
  const day: TodayAnswer["projects"][number] = {
    project: "operad",
    working: 3,
    opened: 5,
    waiting: [
      { kind: "task", task: summary },
      { kind: "question", chat: "c-b", question: { id: "q", text: "Which one?", askedAt: NOW }, task: fixtureTask("b", { title: "B" }) },
      { kind: "login", prompt: "Log in", url: "https://example.test" },
    ],
    waitingCount: 3,
    merged: [{ id: "c", title: "C", endedAt: new Date(2026, 11, 22, 16, 42).getTime(), tookMs: 130 * MINUTE }],
    mergedCount: 4,
    sentBack: [{ id: "d", title: "D", state: "working", step: "work", times: 3, by: { check: 3, review: 0 } }],
    sentBackCount: 2,
  };

  test("the counts, then what waits, what was merged and what was sent back, with the server's counts", () => {
    const [group] = todayView({ projects: [day] }, {});
    expect(group?.heading).toBe("operad");
    expect(group?.counts).toEqual([
      { label: "Working", value: 3 },
      { label: "Opened today", value: 5 },
    ]);
    expect(group?.sections.map((section) => [section.heading, section.count])).toEqual([
      ["Waiting for you", 3],
      ["Merged today", 4],
      ["Sent back most", 2],
    ]);
    expect(group?.sections[0]?.rows.map((row) => [row.task, row.chat, row.note])).toEqual([
      ["a", summary.chat, "waiting for you to accept the task"],
      ["b", "c-b", "asks a question"],
    ]);
    expect(group?.sections[1]?.rows[0]).toMatchObject({ time: "16:42", took: "2h 10m" });
    expect(group?.sections[2]?.rows[0]?.note).toBe("sent back 3 times");
  });

  test("a day with nothing has the counts and no list", () => {
    const idle = { ...day, waiting: [], waitingCount: 0, merged: [], mergedCount: 0, sentBack: [], sentBackCount: 0 };
    expect(todayView({ projects: [idle] }, { project: "operad" })[0]).toMatchObject({ sections: [] });
    expect(todayView({ projects: [idle] }, { project: "operad" })[0]?.heading).toBeUndefined();
  });
});

const check = (code: string, extra: Partial<DoctorCheck> = {}): DoctorCheck => ({ code, state: "ok", check: code, text: `${code} text`, line: `ok ${code}`, ...extra });
const answerOf = (checks: readonly DoctorCheck[]) => doctorView({ checks, checkedAt: NOW, ageMs: 0 }, NOW);

test("/doctor: an agent that is off is not counted as ready; with none ready the row says what the server says", () => {
  const agent = (name: string, state: "ok" | "off") => check("agent", { agent: name, state, text: state === "ok" ? `/bin/${name}` : "not installed" });
  const rowOf = (checks: readonly DoctorCheck[]) => answerOf(checks).rows.find((row) => row.key === "agents");
  expect(rowOf([agent("claude", "ok"), agent("codex", "off"), agent("grok", "off")])).toMatchObject({ value: "claude", side: "1 ready" });
  expect(rowOf([agent("claude", "off"), agent("codex", "off")])).toMatchObject({ value: "claude, codex", side: "not installed" });
});

describe("/doctor", () => {
  const problems: readonly { readonly name: string; readonly check: DoctorCheck; readonly area: string; readonly title: string; readonly advice?: string }[] = [
    {
      name: "a token Telegram refuses",
      check: check("telegram", { state: "failed", problem: "token-refused", bot: "Assistant" }),
      area: "Telegram",
      title: "Telegram refuses the token of the bot Assistant",
      advice: "Paste a new token in Settings, Telegram.",
    },
    {
      name: "a project's folder that is gone",
      check: check("project", { state: "failed", problem: "no-folder", project: "harbor", path: "~/code/harbor" }),
      area: "Projects",
      title: "The folder of harbor is missing",
      advice: "It was at ~/code/harbor. Put the folder back, or remove the project.",
    },
    { name: "a failure the app has no words for", check: check("store", { state: "failed", check: "store", text: "it is corrupt" }), area: "Database", title: "store: it is corrupt" },
    { name: "a code the app does not know", check: check("new-thing", { state: "failed", check: "new thing", line: "FAIL new thing: broken" }), area: "new thing", title: "FAIL new thing: broken" },
  ];
  for (const row of problems) {
    test(row.name, () => {
      const view = answerOf([row.check]);
      expect(view).toMatchObject({ head: "1 problem", bad: true });
      expect(view.problems[0]).toMatchObject({ area: row.area, title: row.title });
      expect(view.problems[0]?.advice).toBe(row.advice);
    });
  }

  test("what is well has one row for each thing, in the board's order", () => {
    const view = answerOf([
      check("disk", { usedBytes: 12.4 * 1024 ** 3, freeBytes: 212 * 1024 ** 3, storeBytes: 48 * 1024 ** 2 }),
      check("project", { project: "operad" }),
      check("tailnet", { connected: true, address: "operad.example.ts.net" }),
      check("telegram", { connected: true }),
      check("bot", { bot: "Assistant" }),
      check("agent", { agent: "claude" }),
      check("agent", { agent: "codex" }),
      check("store"),
      check("server", { version: "0.9.2", since: NOW - 76 * 60 * MINUTE }),
    ]);
    expect(view).toMatchObject({ head: "No problems", bad: false, problems: [] });
    expect(view.rows.map((row) => [row.name, row.value, row.side])).toEqual([
      ["Server", "0.9.2", "up 3d 4h"],
      ["Database", "No errors", "48 MB"],
      ["Agents", "claude, codex", "2 ready"],
      ["Bots", "Assistant", "1 running"],
      ["Telegram", "Connected", undefined],
      ["Tailscale", "Running", "operad.example.ts.net"],
      ["Projects", "operad", "1 folder found"],
      ["Disk", "12.4 GB used by operad", "212 GB free"],
    ]);
  });

  test("an area that is off says so in the server's words, and a code not known shows the server's line", () => {
    const view = answerOf([check("telegram", { state: "off", text: "off; no token is set" }), check("new-thing", { check: "new thing", line: "ok new thing: fine" })]);
    expect(view.rows.map((row) => [row.name, row.value])).toEqual([
      ["Telegram", "off; no token is set"],
      ["new thing", "ok new thing: fine"],
    ]);
  });

  const sizes: readonly (readonly [number, string])[] = [
    [0, "0 B"],
    [1024, "1 KB"],
    [48 * 1024 ** 2, "48 MB"],
    [12.4 * 1024 ** 3, "12.4 GB"],
    [212 * 1024 ** 3, "212 GB"],
  ];
  for (const [bytes, text] of sizes) {
    test(`${bytes} bytes are ${text}`, () => expect(bytesText(bytes)).toBe(text));
  }
});

describe("when the open card reads again", () => {
  const change = (event: Record<string, unknown>): Change => ({ events: [event as unknown as Change["events"][number]], reconnected: false });
  const taskIn = (project: string) => change({ type: "task", task: "t", owner: { type: "project", id: project } });
  const rows: readonly { readonly name: string; readonly card: CardName; readonly change: Change; readonly read: boolean }[] = [
    { name: "queues at a queues event", card: "/queues", change: change({ type: "queues" }), read: true },
    { name: "queues at a task of the chat's project", card: "/queues", change: taskIn("operad"), read: true },
    { name: "queues not at another project's task", card: "/queues", change: taskIn("atlas"), read: false },
    { name: "today at a question", card: "/today", change: change({ type: "question" }), read: true },
    { name: "today not at a topic", card: "/today", change: change({ type: "topics" }), read: false },
    { name: "doctor at a login", card: "/doctor", change: change({ type: "login" }), read: true },
    { name: "doctor not at a task", card: "/doctor", change: taskIn("operad"), read: false },
    { name: "any after the stream was away", card: "/doctor", change: { events: [], reconnected: true }, read: true },
  ];
  for (const row of rows) {
    test(row.name, () => expect(cardTouched(row.card, row.change, { project: "operad" })).toBe(row.read));
  }

  test("a time that runs changes at the next minute; a card with none, never", () => {
    expect(cardChangeIn({ name: "/queues", data: { name: "/queues", answer: queues([queued("t", true)]), usage: [] } }, NOW)).toBeGreaterThan(0);
    expect(cardChangeIn({ name: "/today", data: { name: "/today", answer: { projects: [] } } }, NOW)).toBeUndefined();
    expect(cardChangeIn({ name: "/queues" }, NOW)).toBeUndefined();
  });
});

const cells: Cells = {
  signal: <T>(initial: T): Cell<T> => {
    let value = initial;
    const read = (() => value) as Cell<T>;
    Object.assign(read, {
      set: (next: T) => void (value = next),
      update: (with_: (now: T) => T) => void (value = with_(value)),
    });
    return read;
  },
  computed: <T>(of: (previous: T | undefined) => T) => () => of(undefined),
  untracked: <T>(run: () => T) => run(),
};

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
};

describe("the commands a server offers", () => {
  const fails = (status: number) => () => Promise.reject(new OperadApiError(status, "no"));
  const ok = () => Promise.resolve({});
  const clientOf = (answers: Record<string, () => Promise<unknown>>): OperadClient => answers as unknown as OperadClient;

  test("a read the server does not know (404) or cannot do (503) leaves its command out, asked once", async () => {
    let asked = 0;
    const client = clientOf({ listQueues: fails(404), listToday: () => (asked++, ok()), readDoctor: fails(503) });
    expect(await cardsOf(client)).toEqual(["/today", "/usage"]);
    expect(await cardsOf(client)).toEqual(["/today", "/usage"]);
    expect(asked).toBe(1);
  });

  test("a read that failed for another reason keeps its command, and is asked again", async () => {
    let asked = 0;
    const client = clientOf({ listQueues: ok, listToday: () => (asked++, Promise.reject(new Error("away"))), readDoctor: ok });
    expect(await cardsOf(client)).toEqual(["/queues", "/today", "/doctor", "/usage"]);
    await cardsOf(client);
    expect(asked).toBe(2);
  });
});

test("/usage shows what was read before at once, reads afresh, and asks again only after a reconnect or Try again", async () => {
  const usage = (left: number): Usage => ({ id: "codex", title: "Codex", windows: [{ label: "5h", leftPercent: left }], stale: false });
  let asked = 0;
  let left = 60;
  let answer: () => void = () => undefined;
  const client = {
    readAgentUsage: () => {
      asked += 1;
      const said = { usage: [usage(left)] };
      return new Promise((done) => (answer = () => done(said)));
    },
  } as unknown as OperadClient;
  const clock = new ManualReadClock();
  const cards = new CommandCards(cells, client, () => ({}), clock);
  const shown = () => {
    const data = cards.state()?.data;
    return data?.name === "/usage" ? data.usage[0]?.windows[0]?.leftPercent : undefined;
  };
  cards.open("/usage");
  expect(shown()).toBeUndefined();
  answer();
  await settle();
  expect(shown()).toBe(60);
  cards.close();
  left = 41;
  cards.open("/usage");
  expect(shown()).toBe(60);
  answer();
  await settle();
  expect(shown()).toBe(41);
  // Only the end of a reading, and a reconnect, change what the card shows.
  cards.changed({ reconnected: false, events: [{ type: "queues" }, { type: "agents" }, { type: "projects" }] } as unknown as Change);
  clock.run();
  await settle();
  expect(asked).toBe(2);
  cards.changed({ reconnected: true, events: [] });
  clock.run();
  await settle();
  expect(asked).toBe(3);
  answer();
  await settle();
  cards.changed({ reconnected: false, events: [{ type: "usage" }] });
  clock.run();
  await settle();
  expect(asked).toBe(4);
});

test("the card of /usage whose read ends after a later one of the same client shows the later one's", async () => {
  const answers: ((left: number) => Promise<void>)[] = [];
  const client = {
    readAgentUsage: () =>
      new Promise((done) =>
        answers.push(async (left) => {
          done({ usage: [{ id: "codex", title: "Codex", windows: [{ label: "5h", leftPercent: left }], stale: false }] });
          await settle();
        }),
      ),
  } as unknown as OperadClient;
  const cards = new CommandCards(cells, client, () => ({}), new ManualReadClock());
  cards.open("/usage");
  // The menu bar reads the plans of the same client while the card's read runs, and is answered first.
  const menuBar = readUsage(client);
  await answers[1]?.(41);
  await menuBar;
  await answers[0]?.(62);
  const data = cards.state()?.data;
  expect(data?.name === "/usage" ? data.usage[0]?.windows[0]?.leftPercent : undefined).toBe(41);
});

describe("the open card's reads", () => {
  const world = () => {
    const asked: string[] = [];
    let failing: string | undefined;
    const client = {
      listToday: (query: { readonly project?: string; readonly zone?: string }) => {
        asked.push(`today ${query.project ?? "all"} ${query.zone === undefined ? "no zone" : "zone"}`);
        return failing === undefined ? Promise.resolve({ projects: [] }) : Promise.reject(new Error(failing));
      },
      readDoctor: () => (asked.push("doctor"), Promise.resolve({ checks: [], checkedAt: NOW, ageMs: 0 })),
    } as unknown as OperadClient;
    const clock = new ManualReadClock();
    const cards = new CommandCards(cells, client, () => ({ project: "operad" }), clock);
    return { asked, cards, clock, fail: (line: string | undefined) => void (failing = line) };
  };

  test("another command takes the card's place, and a closed card reads nothing", async () => {
    const w = world();
    w.cards.open("/today");
    await settle();
    expect(w.asked).toEqual(["today operad zone"]);
    w.cards.open("/doctor");
    await settle();
    expect(w.cards.state()?.name).toBe("/doctor");
    w.cards.close();
    expect(w.cards.state()).toBeUndefined();
    w.cards.changed({ events: [], reconnected: true });
    w.clock.run();
    await settle();
    expect(w.asked).toEqual(["today operad zone", "doctor"]);
  });

  test("a read that ends after the card was closed does not open it again", async () => {
    const w = world();
    w.cards.open("/today");
    w.cards.close();
    await settle();
    expect(w.cards.state()).toBeUndefined();
  });

  test("a read that fails keeps what was shown and says why; Try again reads", async () => {
    const w = world();
    w.cards.open("/today");
    await settle();
    w.fail("the server is away");
    w.cards.changed({ events: [], reconnected: true });
    w.clock.run();
    await settle();
    expect(w.cards.state()).toMatchObject({ failure: "the server is away", data: { name: "/today" } });
    w.fail(undefined);
    w.cards.retry();
    w.clock.run();
    await settle();
    expect(w.cards.state()?.failure).toBeUndefined();
  });
});

/** A clock that runs only the waits that are due when the test moves it. */
class TimedClock implements ReadClock {
  private now = 0;
  private next = 0;
  private readonly timers = new Map<number, { readonly at: number; readonly tick: () => void }>();
  setTimeout(tick: () => void, ms: number): unknown {
    this.next += 1;
    this.timers.set(this.next, { at: this.now + ms, tick });
    return this.next;
  }
  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }
  advance(ms: number): void {
    this.now += ms;
    for (const [handle, timer] of [...this.timers]) {
      if (timer.at > this.now) continue;
      this.timers.delete(handle);
      timer.tick();
    }
  }
}

describe("/queues and the plans, which take long to read", () => {
  /** A read asked of the server, which the test ends. */
  interface Asked<T> {
    readonly answer: (value: T) => Promise<void>;
    readonly fail: (line: string) => Promise<void>;
  }
  type Plans = { readonly usage: readonly Usage[] };
  const held = <T>(list: Asked<T>[]): Promise<T> =>
    new Promise<T>((resolve, reject) =>
      list.push({
        answer: async (value) => (resolve(value), await settle()),
        fail: async (line) => (reject(new Error(line)), await settle()),
      }),
    );
  /** The read asked at place `at`, from 0. */
  const nth = <T>(list: readonly T[], at: number): T => {
    const found = list[at];
    if (found === undefined) throw new Error(`no read ${at}`);
    return found;
  };
  const world = () => {
    const queueReads: Asked<QueuesAnswer>[] = [];
    const planReads: Asked<Plans>[] = [];
    const client = { listQueues: () => held(queueReads), readAgentUsage: () => held(planReads) } as unknown as OperadClient;
    const clock = new TimedClock();
    const cards = new CommandCards(cells, client, () => ({}), clock);
    const shown = () => {
      const state = cards.state();
      const data = state?.data;
      if (data?.name !== "/queues") return undefined;
      const view = queuesView(data.answer, data.usage, {}, new Set(), NOW);
      return { tasks: view.groups[0]?.queues[0]?.rows.map((row) => row.task), agents: view.agents.map((agent) => [agent.left, agent.room]), failure: state?.failure };
    };
    const changed = async (): Promise<void> => {
      cards.changed({ reconnected: false, events: [{ type: "queues" }] } as unknown as Change);
      clock.advance(1000);
      await settle();
    };
    return { client, cards, clock, shown, changed, queueReads, planReads, queue: (at: number) => nth(queueReads, at), plan: (at: number) => nth(planReads, at) };
  };
  const answerOf = (...ids: readonly string[]) =>
    queues(
      ids.map((id) => queued(id, true)),
      {
        agents: [
          { name: "claude", used: 1 },
          { name: "pi", used: 0 },
        ],
      },
    );
  const plans = (left: number): Plans => ({ usage: [{ id: "claude", title: "Claude", windows: [{ label: "5h", leftPercent: left }], stale: false }] });
  const unread = [
    [undefined, "100% left"],
    [undefined, "100% left"],
  ];
  const read = [
    ["62% left", "100% left"],
    [undefined, "100% left"],
  ];

  test("the queues are shown while the plans are still being read, with a place kept for each agent", async () => {
    const w = world();
    w.cards.open("/queues");
    await w.queue(0).answer(answerOf("a"));
    expect(w.shown()).toEqual({ tasks: ["a"], agents: unread, failure: undefined });
  });

  test("the plans are put in when their read ends, and every agent keeps its place", async () => {
    const w = world();
    w.cards.open("/queues");
    await w.queue(0).answer(answerOf("a"));
    await w.plan(0).answer(plans(62));
    expect(w.shown()).toEqual({ tasks: ["a"], agents: read, failure: undefined });
  });

  test("plans that come first wait for the queues", async () => {
    const w = world();
    w.cards.open("/queues");
    await w.plan(0).answer(plans(62));
    expect(w.cards.state()).toEqual({ name: "/queues" });
    await w.queue(0).answer(answerOf("a"));
    expect(w.shown()?.agents).toEqual(read);
  });

  test("a closed card's read that ends before the next card's own is not kept", async () => {
    const w = world();
    w.cards.open("/queues");
    w.cards.close();
    w.cards.open("/queues");
    await w.plan(0).answer(plans(62));
    await w.queue(1).answer(answerOf("a"));
    expect(w.shown()?.agents).toEqual(unread);
  });

  test("a read of the queues that runs is the only one: what asks meanwhile waits for it to end", async () => {
    const w = world();
    w.cards.open("/queues");
    await w.changed();
    w.cards.retry();
    expect(w.queueReads).toHaveLength(1);
  });

  test("a read of the plans that fails leaves the queues as they are", async () => {
    const w = world();
    w.cards.open("/queues");
    await w.queue(0).answer(answerOf("a"));
    await w.plan(0).fail("no provider");
    expect(w.shown()).toEqual({ tasks: ["a"], agents: unread, failure: undefined });
  });

  test("a read of the queues that fails shows the failure, before and after the plans answer", async () => {
    const early = world();
    early.cards.open("/queues");
    await early.queue(0).fail("away");
    expect(early.cards.state()).toEqual({ name: "/queues", failure: "away" });
    await early.plan(0).answer(plans(62));
    expect(early.cards.state()).toEqual({ name: "/queues", failure: "away" });

    const late = world();
    late.cards.open("/queues");
    await late.plan(0).answer(plans(62));
    await late.queue(0).fail("away");
    expect(late.cards.state()).toEqual({ name: "/queues", failure: "away" });
  });

  test("plans that come while the queues are read again are not lost when that read fails", async () => {
    const w = world();
    w.cards.open("/queues");
    await w.queue(0).answer(answerOf("a"));
    await w.changed();
    await w.plan(0).answer(plans(62));
    await w.queue(1).fail("away");
    expect(w.shown()).toEqual({ tasks: ["a"], agents: read, failure: "away" });
  });

  test("a change of the queues shows at once while the plans are read, and starts no second read of them", async () => {
    const w = world();
    w.cards.open("/queues");
    await w.queue(0).answer(answerOf("a"));
    await w.changed();
    await w.queue(1).answer(answerOf("a", "b"));
    expect(w.shown()?.tasks).toEqual(["a", "b"]);
    expect(w.planReads).toHaveLength(1);
    await w.plan(0).answer(plans(62));
    expect(w.shown()).toEqual({ tasks: ["a", "b"], agents: read, failure: undefined });
  });

  test("a read of a closed card that ends after the card was opened again changes nothing", async () => {
    const w = world();
    w.cards.open("/queues");
    w.cards.open("/queues");
    await w.queue(1).answer(answerOf("new"));
    await w.plan(1).answer(plans(41));
    await w.queue(0).answer(answerOf("old"));
    await w.plan(0).answer(plans(62));
    const newest = {
      tasks: ["new"],
      agents: [
        ["41% left", "100% left"],
        [undefined, "100% left"],
      ],
      failure: undefined,
    };
    expect(w.shown()).toEqual(newest);
    // The next read of the queues takes what is known of the plans: still the later read's.
    await w.changed();
    await w.queue(2).answer(answerOf("new"));
    expect(w.shown()).toEqual(newest);
  });

  test("the card's read of the plans that ends after a later one of the same client puts in the later one's", async () => {
    const w = world();
    w.cards.open("/queues");
    await w.queue(0).answer(answerOf("a"));
    // The menu bar reads the plans of the same client while the card's read runs, and is answered first.
    const menuBar = readUsage(w.client);
    await w.plan(1).answer(plans(41));
    await menuBar;
    await w.plan(0).answer(plans(62));
    expect(w.shown()?.agents[0]).toEqual(["41% left", "100% left"]);
  });

  test("plans that answer after newer queues are put into those, not into the ones shown when the read began", async () => {
    const w = world();
    w.cards.open("/queues");
    await w.queue(0).answer(answerOf("old"));
    await w.changed();
    await w.queue(1).answer(answerOf("new"));
    await w.plan(0).answer(plans(62));
    expect(w.shown()).toEqual({ tasks: ["new"], agents: read, failure: undefined });
  });

  const ends: readonly { readonly name: string; readonly end:(asked: Asked<Plans>) => Promise<void> }[] = [
    { name: "worked", end: (asked) => asked.answer(plans(62)) },
    { name: "failed", end: (asked) => asked.fail("no provider") },
  ];
  for (const row of ends) {
    test(`the plans are read again only a minute after a read that ${row.name}`, async () => {
      const w = world();
      w.cards.open("/queues");
      await w.queue(0).answer(answerOf("a"));
      await row.end(w.plan(0));
      w.clock.advance(PLANS_RECENT_MS - 2000);
      await w.changed();
      await w.queue(1).answer(answerOf("a"));
      expect(w.planReads).toHaveLength(1);
      w.clock.advance(1000);
      await w.changed();
      expect(w.planReads).toHaveLength(2);
      await w.plan(1).answer(plans(41));
      expect(w.shown()?.agents[0]?.[0]).toBe("41% left");
    });
  }

  const told = { reconnected: false, events: [{ type: "usage" }] } satisfies Change;

  test("a reading that ended is read at once, however recent the card's last read, and reads no queue", async () => {
    const w = world();
    w.cards.open("/queues");
    await w.queue(0).answer(answerOf("a"));
    await w.plan(0).answer({ usage: [{ id: "claude", title: "Claude", windows: [], stale: false }] });
    w.clock.advance(1000);
    w.cards.changed(told);
    expect(w.planReads).toHaveLength(2);
    await w.plan(1).answer(plans(62));
    expect(w.shown()?.agents).toEqual(read);
    expect(w.queueReads).toHaveLength(1);
    expect(w.planReads).toHaveLength(2);
  });

  test("a reading that ended while the card reads the plans is read once after that read", async () => {
    const w = world();
    w.cards.open("/queues");
    await w.queue(0).answer(answerOf("a"));
    w.cards.changed(told);
    w.cards.changed(told);
    expect(w.planReads).toHaveLength(1);
    await w.plan(0).answer(plans(62));
    w.clock.advance(1000);
    expect(w.planReads).toHaveLength(2);
    await w.plan(1).answer(plans(41));
    w.clock.advance(1000);
    expect(w.planReads).toHaveLength(2);
    expect(w.shown()?.agents[0]?.[0]).toBe("41% left");
  });

  test("a closed card takes nothing, and the card opened next reads for itself", async () => {
    const w = world();
    w.cards.open("/queues");
    w.cards.close();
    await w.queue(0).answer(answerOf("a"));
    await w.plan(0).answer(plans(62));
    expect(w.cards.state()).toBeUndefined();
    w.cards.open("/queues");
    expect(w.planReads).toHaveLength(2);
  });

  test("a read of a card that was closed does not count for the card opened next", async () => {
    const w = world();
    w.cards.open("/queues");
    w.cards.open("/queues");
    expect(w.planReads).toHaveLength(2);
    await w.plan(0).fail("aborted");
    w.clock.advance(PLANS_RECENT_MS);
    await w.queue(1).answer(answerOf("a"));
    await w.changed();
    // The new card's own read still runs.
    expect(w.planReads).toHaveLength(2);
  });
});
