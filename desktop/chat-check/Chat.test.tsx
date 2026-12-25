// `nsh test`: the chat page on a fake of the generated client (./App.tsx).
// The test plays the server: it answers each request and sends each chat
// stream's events. The app's clock is manual: only `app.wait` moves it.
import { expect, open, test } from "nsh/test";
import { MOTION_MS } from "../src/logic/motion";
import { chat as fixtureChat, message, task as fixtureTask, taskDetail } from "../test/fixtures";
import type { ChainLink, Chat, ChatSkill, ChatTools, LinkProgress, Message, MessageToolItem, TaskLink, TaskState, TaskSummary } from "../src/api/operad-api";
import { toTop } from "../test/to-top";
import { inTurn, packageBlocks, packageSeries, type DiagramColors, type DiagramFills } from "../src/logic/diagramtheme";

interface Call {
  readonly name: string;
  readonly args: readonly unknown[];
}

type Answer = { readonly value: unknown } | { readonly refusal: { readonly status: number; readonly message: string } };

const task = (state: TaskState, extra: Partial<TaskSummary> = {}): TaskSummary =>
  fixtureTask("t9", { title: "Fix the login page", state, chat: "chat-task-aaaa", ...extra });

/** The box of a view the page drew; a test that asks for one that is not there fails. */
const boxOf = (app: { layout: (id: string) => { x: number; y: number; width: number; height: number } | null }, id: string) => {
  const found = app.layout(id);
  if (found === null) throw new Error(`no layout: ${id}`);
  return found;
};

// A person's message and the reply to it: nothing runs, so the field's button is Send.
const answered = [message("m1", "Fix the login page", { from: "person" }), message("m0", "Done.")];

const chat = (extra: Partial<Chat> = {}): Chat =>
  fixtureChat({ id: "chat-task-aaaa", owner: "scout", messages: [message("m1", "Fix the login page", { from: "person" })], ...extra });

interface World {
  read: unknown;
  readonly calls: Call[];
  readonly routes: unknown[];
  /** The refusal lines the page reported after a send was refused. */
  readonly refusals: string[];
  /** What the page says is selected in its messages, each time the test asks. */
  readonly selected: (readonly string[])[];
  /** How often the page made its parts, each time the test asks. */
  readonly builds: Record<string, number>[];
  /** The movements the page started, by name, each time the test asks. */
  readonly motion: string[][];
  /** The pictures drawn and refused, each time the test asks. */
  readonly pictures: { readonly ground?: string; readonly ink?: string; readonly refused?: string }[][];
  /** The package's SVGs the test asked for, with the colors they were drawn with. */
  readonly svgs: { readonly svg: string; readonly colors: DiagramColors; readonly fills: DiagramFills }[];
  /** Answers by request name; a request with none gets `{}`. */
  readonly answers: Record<string, (args: readonly unknown[]) => Answer | Promise<Answer>>;
}

function world(read: unknown = chat()): World {
  return { read, calls: [], routes: [], refusals: [], selected: [], builds: [], motion: [], pictures: [], svgs: [], answers: {} };
}

async function openChat(
  w: World,
  viewport?: {
    readonly width?: number;
    readonly height?: number;
    readonly time?: number;
    readonly reducedMotion?: boolean;
    readonly clipboardFails?: boolean;
    /** The files of this computer by path, as the app's file system reads them. */
    readonly files?: Readonly<Record<string, Uint8Array>>;
  },
) {
  const app = await open("./App.tsx", {
    platform: "macos",
    ...(viewport?.width === undefined ? {} : { width: viewport.width }),
    ...(viewport?.height === undefined ? {} : { height: viewport.height }),
    ...(viewport?.reducedMotion === undefined ? {} : { reducedMotion: viewport.reducedMotion }),
    clock: viewport?.time === undefined ? {} : { time: viewport.time },
    ...(viewport?.clipboardFails !== true && viewport?.files === undefined
      ? {}
      : {
          modules: {
            ...(viewport?.files === undefined
              ? {}
              : {
                  "fs/promises": {
                    stat: async (path: string) => ({ size: (viewport.files?.[path] ?? new Uint8Array()).length }),
                    readFile: async (path: string) => {
                      const bytes = viewport.files?.[path];
                      if (bytes === undefined) throw new Error("no such file");
                      return bytes;
                    },
                  },
                }),
            // A clipboard that says it could not write.
            ...(viewport?.clipboardFails === true ? { nsh: { "Clipboard.writeText": () => "failed" } } : {}),
          },
        }),
    host: {
      handlers: {
        call: (data: unknown) => {
          const call = data as Call;
          w.calls.push(call);
          if (call.name === "readChat") return w.answers["readChat"]?.(call.args) ?? { value: w.read };
          return w.answers[call.name]?.(call.args) ?? { value: {} };
        },
        go: (route: unknown) => void w.routes.push(route),
        refusal: (message: unknown) => void w.refusals.push(String(message)),
        builds: (counts: unknown) => void w.builds.push({ ...(counts as Record<string, number>) }),
        motion: (names: unknown) => void w.motion.push(Array.isArray(names) ? names.map(String) : []),
        pictures: (all: unknown) => void w.pictures.push((all as World["pictures"][number]).map((one) => ({ ...one }))),
        svg: (got: unknown) => void w.svgs.push(got as World["svgs"][number]),
        selected: (texts: unknown) => void w.selected.push(Array.isArray(texts) ? texts.map(String) : []),
      },
    },
  });
  const named = (name: string): Call[] => w.calls.filter((call) => call.name === name);
  /** Sends one event on the n-th stream (from 1). */
  const push = (connect: number, data: unknown, id?: string): Promise<void> =>
    app.host.send("event", { connect, text: `${id === undefined ? "" : `id: ${id}\n`}data: ${JSON.stringify(data)}\n\n` });
  const end = (connect: number): Promise<void> => app.host.send("event", { connect, end: true });
  return { app, named, push, end };
}

test("reads the chat, follows from its last event id and applies the events in order", async () => {
  const w = world(chat({ kind: "task", owner: "261217-aaaa", task: task("working", { step: "work" }) }));
  const { app, named, push } = await openChat(w);
  await app.waitFor("id:message:m1");
  await app.waitUntil(() => named("chatEvents").length === 1);
  expect(named("chatEvents")[0]?.args).toEqual(["chat-task-aaaa", "5", null]);

  await push(1, { type: "output", from: 0, text: "Reading the" });
  await app.waitFor("text:Reading the");
  await push(1, { type: "output", from: 8, text: "login form" });
  await app.waitFor("text:Reading login form");
  await push(1, { type: "message", message: message("m2", "The form posts twice.") }, "6");
  await app.waitFor("id:message:m2");
  await app.waitFor("id:output", { state: "gone" });
  // The same message again (the read and the stream overlap) is shown once.
  await push(1, { type: "message", message: message("m2", "The form posts twice.") }, "7");
  await push(1, { type: "task", task: task("pending", { reason: "waits to be accepted" }) }, "8");
  await app.waitFor("text:Pending, waits to be accepted");
  expect(app.count("id:message:m2")).toBe(1);
  await push(1, { type: "question", question: { id: "q1", text: "Keep the old form?", askedAt: 1 } }, "9");
  await app.waitFor("text:Keep the old form?");
  await push(1, { type: "question-end", question: "q1", reason: "closed" }, "10");
  await app.waitFor("text:No longer open");
  expect(app.shows("id:yes:q1")).toBe(false);
});

test("a message the running agent has not taken yet is shown at once, and once when it is taken", async () => {
  const w = world(chat({ kind: "task", owner: "t9", task: task("working", { step: "work" }) }));
  const { app, named, push } = await openChat(w);
  await app.waitUntil(() => named("chatEvents").length === 1);
  const sent = message("t9/00000001", "Also the docs", { from: "person" });
  await push(1, { type: "task", task: task("working", { step: "work", offered: [sent] }) }, "6");
  await app.waitFor("id:message:t9/00000001");
  expect(app.shows("id:message:m1")).toBe(true);
  // The agent took it: the chat's own message has the same id.
  await push(1, { type: "message", message: sent }, "7");
  await push(1, { type: "message", message: message("m3", "Done.") }, "8");
  await app.waitFor("id:message:m3");
  expect(app.count("id:message:t9/00000001")).toBe(1);
  await push(1, { type: "task", task: task("pending", { reason: "waits to be accepted" }) }, "9");
  await app.waitFor("text:Pending, waits to be accepted");
  expect(app.count("id:message:t9/00000001")).toBe(1);
});

test("an agent's reply shows its time and tokens under it, and a reply that has neither shows no line", async () => {
  const w = world(
    chat({
      messages: [
        message("m1", "Fix the login page", { from: "person" }),
        message("m2", "Done.", { tookMs: 228_000, tokens: 86_000 }),
        message("m3", "Also done.", { tookMs: 45_000 }),
        message("m4", "Nothing known."),
      ],
    }),
  );
  const { app } = await openChat(w);
  await app.waitFor("id:message:m4");
  expect(app.shows("text:3m 48s · 86k tokens")).toBe(true);
  expect(app.shows("text:45s")).toBe(true);
  expect(app.shows("id:stat:m4")).toBe(false);
  expect(app.shows("id:stat:m1")).toBe(false);
});

test("a reply whose context reached 75% or 90% shows a card with Save memory, which saves the chat's memory; a reply without a hint shows none", async () => {
  const w = world(
    chat({
      messages: [
        message("m1", "Fix the login page", { from: "person" }),
        message("m2", "Done.", { memoryHint: 75 }),
        message("m3", "Also done.", { memoryHint: 90 }),
        message("m4", "Nothing known."),
      ],
    }),
  );
  w.answers["saveMemory"] = () => ({ value: { chat: "chat-task-aaaa", message: "m5" } });
  const { app, named } = await openChat(w);
  await app.waitFor("id:message:m4");
  expect(app.shows("id:memory-hint:m2")).toBe(true);
  expect(app.shows("text:Save what matters before the chat is compacted.")).toBe(true);
  expect(app.shows("id:memory-hint:m3")).toBe(true);
  expect(app.shows("text:The chat will be compacted soon.")).toBe(true);
  expect(app.shows("id:memory-hint:m4")).toBe(false);
  expect(app.shows("id:memory-hint:m1")).toBe(false);
  await app.press("id:save-memory:m3");
  await app.waitUntil(() => named("saveMemory").length === 1);
  expect(named("saveMemory")[0]?.args[0]).toBe("chat-task-aaaa");
});

test("a refused read shows the server's line instead of the chat, and follows nothing", async () => {
  const w = world();
  w.answers["readChat"] = () => ({ refusal: { status: 404, message: 'chat "chat-task-aaaa" is not known' } });
  const { app, named } = await openChat(w);
  await app.waitFor('text:chat "chat-task-aaaa" is not known');
  expect(app.shows("id:message:m1")).toBe(false);
  expect(app.shows("text:…")).toBe(false);
  expect(named("chatEvents")).toEqual([]);
});

test("after the stream ends it reconnects with the last id it saw and applies what came after", async () => {
  const w = world();
  const { app, named, push, end } = await openChat(w);
  await app.waitUntil(() => named("chatEvents").length === 1);
  await push(1, { type: "message", message: message("m2", "First part.") }, "6");
  await push(1, { type: "output", from: 0, text: "Second pa" });
  await app.waitFor("text:Second pa");
  await end(1);
  await app.waitFor("text:Reconnecting…");
  await app.wait(500);
  await app.waitUntil(() => named("chatEvents").length === 2);
  expect(named("chatEvents")[1]?.args).toEqual(["chat-task-aaaa", "6", null]);
  // The reply so far is sent again from its start on each connect.
  await push(2, { type: "output", from: 0, text: "Second part" });
  await app.waitFor("text:Second part");
  await push(2, { type: "message", message: message("m3", "Second part, done.") }, "7");
  await app.waitFor("id:message:m3");
  await app.waitFor("text:Reconnecting…", { state: "gone" });
  expect(app.count("id:message:m2")).toBe(1);
  expect(app.shows("id:output")).toBe(false);
});

test("the list rests at the bottom: the newest message is lowest", async () => {
  const w = world();
  const { app, named, push } = await openChat(w);
  await app.waitUntil(() => named("chatEvents").length === 1);
  await push(1, { type: "message", message: message("m2", "Second.") }, "6");
  await app.waitFor("id:message:m2");
  const first = app.layout("id:message:m1");
  const second = app.layout("id:message:m2");
  const list = app.layout("id:messages");
  expect(first !== null && second !== null && list !== null).toBe(true);
  if (first === null || second === null || list === null) return;
  expect(second.y).toBeGreaterThan(first.y);
  // Few messages rest against the list's bottom, not its top.
  expect(Math.round(list.y + list.height - (second.y + second.height))).toBeLessThan(40);
});

test("a question is answered in place and stays, read only, with its answer", async () => {
  const w = world(chat({ questions: [{ id: "q1", text: "Which port?", askedAt: 1, choices: [{ label: "8766" }, { label: "9000" }] }] }));
  w.answers["answerQuestion"] = (args) => ({ value: { chat: args[0], question: args[1] } });
  const { app, named, push } = await openChat(w);
  await app.waitFor("text:9000");
  await app.press("text:9000");
  await app.waitFor("text:Answered: 9000");
  expect(named("answerQuestion")[0]?.args).toEqual(["chat-task-aaaa", "q1", { choice: "9000" }]);
  await push(1, { type: "question-end", question: "q1", reason: "answered" }, "6");
  expect(app.shows("text:8766")).toBe(false);
  expect(app.count("text:Answered: 9000")).toBe(1);
});

/** The ids of the rows in the order they stand on the page, top to bottom. */
const orderOf = (app: { layout(selector: string): { readonly y: number } | null }, ids: readonly string[]): string[] =>
  ids
    .map((id) => ({ id, y: app.layout(`id:${id}`)?.y }))
    .filter((row): row is { id: string; y: number } => row.y !== undefined)
    .sort((a, b) => a.y - b.y)
    .map((row) => row.id);

const SIX = ["message:m1", "ended:q1", "message:m2", "message:m3", "message:m4", "message:m5"];

for (const [name, here] of [
  ["an open question's card stays in the dock while the chat goes on above it; answered, it stays where it was asked, live and read again", true],
  ["a question answered elsewhere, as the stream says, leaves the dock and stays where it was asked", false],
] as const) {
  test(name, async () => {
    const w = world(chat({ questions: [{ id: "q1", text: "Which port?", askedAt: 2, after: "m1", choices: [{ label: "8766" }, { label: "9000" }] }] }));
    w.answers["answerQuestion"] = (args) => ({ value: { chat: args[0], question: args[1] } });
    const { app, push } = await openChat(w);
    await app.waitFor("id:question-card:q1");
    // A message that comes while it is open is drawn in the chat above the dock, which keeps the card and no message field.
    await push(1, { type: "message", message: message("m2", "Fixed it.", { from: "person" }) }, "6");
    await app.waitFor("id:message:m2");
    expect(app.shows("id:question-card:q1")).toBe(true);
    expect(app.shows("id:message-field")).toBe(false);
    expect(app.shows("id:ended:q1")).toBe(false);
    if (here) {
      await app.press("text:9000");
      await app.waitFor("id:ended:q1");
    }
    await push(1, { type: "question-end", question: "q1", reason: "answered" }, "7");
    await app.waitFor("id:question-card:q1", { state: "gone" });
    await push(1, { type: "message", message: message("m3", "Next?") }, "8");
    await push(1, { type: "message", message: message("m4", "More", { from: "person" }) }, "9");
    await push(1, { type: "message", message: message("m5", "Done.") }, "10");
    await app.waitFor("id:message:m5");
    expect(orderOf(app, SIX)).toEqual(SIX);
    expect(app.count("id:ended:q1")).toBe(1);
  });
}

test("a chat read again puts an answered question after the message before it", async () => {
  const w = world(
    chat({
      messages: [
        message("m1", "Fix the login page", { from: "person" }),
        message("m2", "Fixed it.", { from: "person" }),
        message("m3", "Next?"),
        message("m4", "More", { from: "person" }),
        message("m5", "Done."),
      ],
      answered: [{ id: "q1", text: "Which port?", answer: { choices: ["9000"] }, after: "m1", answeredAt: 2 }],
    }),
  );
  const { app } = await openChat(w);
  await app.waitFor("id:message:m5");
  expect(app.shows("text:Answered: 9000")).toBe(true);
  expect(orderOf(app, SIX)).toEqual(SIX);
});

test("a chat read again puts a question the agent closed after the message before it, with its line", async () => {
  const w = world(
    chat({
      messages: [message("m1", "Fix the login page", { from: "person" }), message("m2", "Fixed it."), message("m3", "Next?", { from: "person" })],
      closed: [{ id: "q1", text: "Keep it?", after: "m2", closedAt: 2 }],
    }),
  );
  const { app } = await openChat(w);
  await app.waitFor("id:message:m3");
  expect(app.shows("id:ended:q1 >> text:No longer open")).toBe(true);
  const order = ["message:m2", "ended:q1", "message:m3"];
  expect(orderOf(app, ["message:m1", ...order])).toEqual(["message:m1", ...order]);
});

test("a reply is sent once and shown once; a reply that opened a new task opens its chat", async () => {
  const w = world();
  w.answers["sendMessage"] = (args) => {
    const body = args[1] as { text: string };
    return { value: { chat: "chat-task-aaaa", delivered: true, message: message("m-sent", body.text, { from: "person" }) } };
  };
  const { app, named, push } = await openChat(w);
  await app.waitUntil(() => named("chatEvents").length === 1);
  await app.type("id:draft", "Use the new form");
  await app.press("id:send");
  await app.waitFor("id:message:m-sent");
  expect(named("sendMessage").map((call) => call.args)).toEqual([["chat-task-aaaa", { text: "Use the new form" }]]);
  expect(app.value("id:draft")).toBe("");
  await push(1, { type: "message", message: message("m-sent", "Use the new form", { from: "person" }) }, "6");
  expect(app.count("id:message:m-sent")).toBe(1);

  w.answers["sendMessage"] = () => ({ value: { chat: "chat-new", delivered: true } });
  await app.type("id:draft", "One more thing");
  await app.press("id:send");
  await app.waitUntil(() => w.routes.length === 1);
  expect(w.routes).toEqual([{ page: "chat", chat: "chat-new" }]);
});

test("a refused reply shows the server's line and keeps the draft", async () => {
  const w = world();
  w.answers["sendMessage"] = () => ({ refusal: { status: 409, message: "the chat is stopped" } });
  const { app } = await openChat(w);
  await app.waitFor("id:draft");
  await app.type("id:draft", "Go on");
  await app.press("id:send");
  await app.waitFor("text:the chat is stopped");
  expect(app.value("id:draft")).toBe("Go on");
});

test("Chinese typed through an input method is sent once it is committed, never while it composes", async () => {
  const w = world();
  w.answers["sendMessage"] = (args) => ({ value: { chat: "chat-task-aaaa", delivered: true, message: message("m-zh", (args[1] as { text: string }).text, { from: "person" }) } });
  const { app, named } = await openChat(w);
  await app.waitFor("id:draft");
  await app.type("id:draft", "你");
  await app.compose("id:draft", "hao");
  await app.press("id:send");
  expect(named("sendMessage")).toEqual([]);
  await app.compose("id:draft", "");
  await app.clear("id:draft");
  await app.type("id:draft", "你好");
  await app.submit("id:draft");
  await app.waitFor("id:message:m-zh");
  expect(named("sendMessage").map((call) => call.args)).toEqual([["chat-task-aaaa", { text: "你好" }]]);
});

test("a task's chat shows the task's state and its actions (Close behind More with risk notice)", async () => {
  const w = world(chat({ kind: "task", owner: "261217-aaaa", task: task("pending", { reason: "waits to be accepted" }) }));
  w.answers["doneTask"] = () => ({ value: task("done") });
  const { app, named } = await openChat(w);
  await app.waitFor("text:Fix the login page");
  expect(app.shows("text:Pending, waits to be accepted")).toBe(true);
  expect(app.shows("id:runChecksAgain:t9")).toBe(true);
  // Close is behind the More menu, never directly on the page.
  expect(app.shows("id:close:t9")).toBe(false);
  expect(app.shows("id:more:t9")).toBe(true);
  await app.press("id:more:t9");
  await app.waitFor("id:close:t9");
  await app.press("id:close:t9");
  await app.waitFor("id:risk-close:t9");
  expect(app.shows("text:A closed task cannot be opened again.")).toBe(true);
  const above = app.layout("id:state-line:t9");
  const below = app.layout("id:risk-close:t9");
  if (above === null || below === null) throw new Error("no layout");
  expect(below.y - (above.y + above.height)).toBe(24);
  expect(app.shows("id:done:t9")).toBe(false);
  await app.press("id:cancel-close:t9");
  await app.waitFor("id:done:t9");
  await app.press("id:done:t9");
  await app.waitFor("text:Done");
  expect(named("doneTask")[0]?.args).toEqual(["t9", {}]);
  expect(app.shows("id:done:t9")).toBe(false);
  expect(app.shows("id:more:t9")).toBe(false);
});

test("an agent's message is Markdown: its links are not live, its mermaid blocks are drawn, its attachments named", async () => {
  const text = [
    "See [the guide](https://example.com/guide).",
    "",
    "```mermaid",
    "flowchart TD",
    "  A[开始] --> B[完成]",
    "```",
    "",
    "```ts",
    "const port = 8766;",
    "```",
  ].join("\n");
  const w = world(chat({ messages: [message("m1", text, { attachments: [{ name: "plan.pdf", type: "application/pdf", size: 10 }] })] }));
  const { app } = await openChat(w);
  await app.waitFor("id:message:m1");
  await app.waitFor("id:diagram");
  expect(app.count("id:diagram")).toBe(1);
  expect(app.shows("text:plan.pdf")).toBe(true);
  expect(app.texts().some((line) => line.includes("const port = 8766;"))).toBe(true);
  expect(app.viewStyle("id:code-block")?.cornerRadii).toEqual([12, 12, 12, 12]);
  await app.press("text:the guide");
  expect(app.openedUrls()).toEqual([]);
});

const fenced = (source: string): string => ["```mermaid", source, "```"].join("\n");
const SOURCE = "flowchart TD\n  A --> B";
const MERMAID = ["Here is the flow.", "", fenced(SOURCE)].join("\n");
/** A chain of `count` boxes from left to right: wider than a column from a few boxes on. */
const chainOf = (count: number): string => ["flowchart LR", ...Array.from({ length: count }, (_, at) => `  N${at}[Box ${at}] --> N${at + 1}[Box ${at + 1}]`)].join("\n");
type App = Awaited<ReturnType<typeof openChat>>["app"];
const showsCode = (app: App, first = "flowchart TD"): boolean => app.texts().some((line) => line.includes(first));

/** What the page drew and refused, each asked anew. */
async function picturesOf(app: App, w: World): Promise<World["pictures"][number]> {
  const before = w.pictures.length;
  await app.host.send("ask-pictures", null);
  await app.waitUntil(() => w.pictures.length > before);
  return w.pictures.at(-1) ?? [];
}

/** Waits until the page has drawn or refused `count` pictures. */
async function drawn(app: App, w: World, count: number): Promise<World["pictures"][number]> {
  let found = await picturesOf(app, w);
  // A frame of the app's clock at a time: the package draws on a thread of its own.
  while (found.length < count) {
    await app.wait(16);
    found = await picturesOf(app, w);
  }
  return found;
}

test("a mermaid block shows as code while its picture is made, and the picture takes its place", async () => {
  const w = world(chat({ messages: [message("m1", fenced(chainOf(80)))] }));
  const { app } = await openChat(w);
  await app.waitFor("id:message:m1");
  expect(showsCode(app, "flowchart LR")).toBe(true);
  expect(app.shows("id:diagram")).toBe(false);
  // Nothing of the package's own: its empty box is not seen.
  expect(app.shows("id:drawing")).toBe(false);
  await app.waitFor("id:diagram");
  expect(showsCode(app, "flowchart LR")).toBe(false);
  expect(app.texts("id:diagram").join("")).toBe("");
});

test("a mermaid block the package refuses stays code, with none of the package's words", async () => {
  const broken = "flowchart TD\n  A -->";
  const w = world(chat({ messages: [message("m1", fenced(broken))] }));
  const { app } = await openChat(w);
  await app.waitFor("id:message:m1");
  expect([...new Set((await drawn(app, w, 1)).map((one) => one.refused))]).toEqual(["parse"]);
  expect(app.shows("id:diagram")).toBe(false);
  expect(app.texts().some((line) => line.includes("Mermaid"))).toBe(false);
  expect(showsCode(app)).toBe(true);
  // The block's 12 above and 16 at its side, and the text view's own 1 around its lines.
  const code = boxOf(app, "id:code-block");
  const lines = boxOf(app, `id:code-block >> text:${broken}`);
  expect(lines.y - code.y).toBe(12 + 1);
  expect(lines.x - code.x).toBe(16 + 1);
  expect(code.height).toBe(lines.height + 2 * (12 + 1));
});

test("a source past the package's default limit is not drawn", async () => {
  const w = world(chat({ messages: [message("m1", fenced(`flowchart TD\n  A --> B\n%% ${"x".repeat(129 * 1024)}`))] }));
  const { app } = await openChat(w);
  await app.waitFor("id:message:m1");
  expect([...new Set((await drawn(app, w, 1)).map((one) => one.refused))]).toEqual(["source_too_large"]);
  expect(app.shows("id:diagram")).toBe(false);
});

test("while a reply is written its mermaid block shows as code; once the message comes it is drawn", async () => {
  const w = world();
  const { app, named, push } = await openChat(w);
  await app.waitUntil(() => named("chatEvents").length === 1);
  await push(1, { type: "output", from: 0, text: MERMAID });
  await app.waitFor("id:output");
  await app.waitUntil(() => showsCode(app));
  expect(await picturesOf(app, w)).toEqual([]);
  expect(app.shows("id:diagram")).toBe(false);
  await push(1, { type: "message", message: message("m2", MERMAID) }, "6");
  await app.waitFor("id:diagram");
});

test("a picture takes the colors of the ground it is on, and follows a change of theme at once", async () => {
  const w = world(chat({ messages: [message("m1", fenced(SOURCE), { from: "person" }), message("m2", fenced("flowchart TD\n  C --> D"))] }));
  const { app } = await openChat(w);
  await app.waitFor("id:message:m2");
  const grounds = (all: World["pictures"][number]): string[] => all.map((one) => `${one.ground ?? ""} ${one.ink ?? ""}`).sort();
  // The person's message stands on `fill`, the agent's on the sheet.
  expect(grounds(await drawn(app, w, 2))).toEqual(["#efeff3 #1a1a1e", "#f9f9fb #1a1a1e"]);
  await app.setColorScheme("dark");
  expect(grounds((await drawn(app, w, 4)).slice(2))).toEqual(["#1c1c21 #ededf0", "#282830 #ededf0"]);
  await app.host.send("theme", "paper");
  expect(grounds((await drawn(app, w, 6)).slice(4)).every((one) => !one.includes("#ededf0") && !one.includes("#1a1a1e"))).toBe(true);
  expect(app.count("id:diagram")).toBe(2);
  expect(app.shows("id:code-block")).toBe(false);
});

test("a picture keeps its own proportions and is at most as wide as the column", async () => {
  const messages = [message("m1", fenced(SOURCE)), message("m2", fenced(chainOf(8)))];
  const measure = async (width: number) => {
    const { app } = await openChat(world(chat({ messages })), { width, height: 900 });
    await app.waitFor("id:message:m2 >> id:diagram");
    await app.waitFor("id:message:m1 >> id:diagram");
    await app.wait(100);
    return {
      column: boxOf(app, "id:message:m2").width,
      small: boxOf(app, "id:message:m1 >> id:diagram"),
      wide: boxOf(app, "id:message:m2 >> id:diagram"),
    };
  };
  const narrow = await measure(390);
  const broad = await measure(600);
  for (const one of [narrow, broad]) {
    expect(one.wide.width).toBe(one.column);
    // Narrower than the column: its own size, not stretched to it.
    expect(one.small.width).toBeLessThan(one.column);
  }
  expect(broad.wide.width).toBeGreaterThan(narrow.wide.width);
  expect(broad.small.width).toBe(narrow.small.width);
  expect(broad.small.height).toBe(narrow.small.height);
  // Its height follows its width.
  expect(Math.abs(broad.wide.height / broad.wide.width - narrow.wide.height / narrow.wide.width)).toBeLessThan(0.01);
});

test("in a message of the person's, which fits its content, a picture makes the message wide enough for itself", async () => {
  const messages = [message("m1", fenced(SOURCE), { from: "person" }), message("m2", fenced(chainOf(8)), { from: "person" })];
  const { app } = await openChat(world(chat({ messages })), { width: 1000, height: 900 });
  await app.waitFor("id:message:m1 >> id:diagram");
  await app.waitFor("id:message:m2 >> id:diagram");
  await app.wait(100);
  // The message is at most 490 wide, with 16 at each side.
  expect(boxOf(app, "id:message:m2 >> id:diagram").width).toBe(490 - 32);
  expect(boxOf(app, "id:message:m1").width).toBe(boxOf(app, "id:message:m1 >> id:diagram").width + 32);
  expect(boxOf(app, "id:message:m1 >> id:diagram").width).toBeGreaterThan(150);
});

test("the fills the text colors are chosen for are the package's own", async () => {
  const w = world();
  const { app } = await openChat(w);
  await app.waitFor("id:message:m1");
  // The package's SVG of a source drawn as the page draws it, in lower case, and what the app chose for it.
  const svgOf = async (source: string) => {
    const before = w.svgs.length;
    await app.host.send("ask-svg", source);
    await app.waitUntil(() => w.svgs.length > before);
    const got = w.svgs.at(-1);
    if (got === undefined) throw new Error("no svg");
    return { ...got, svg: got.svg.toLowerCase() };
  };
  type Fill = DiagramFills["blocks"][number];
  const bytes = (fill: Fill): number[] => [fill.r, fill.g, fill.b].map((part) => Math.round(part * 255));
  const hexOfFill = (fill: Fill): string => `#${bytes(fill).map((part) => part.toString(16).padStart(2, "0")).join("")}`;
  const found = (svg: string, pattern: RegExp): string[] => [...svg.matchAll(pattern)].map((one) => one[1] ?? "");
  for (const scheme of ["light", "dark"] as const) {
    await app.setColorScheme(scheme);
    // Fourteen slices, the second too small to draw: the CSS tells the others by the color the package gives each.
    const values = Array.from({ length: 14 }, (_, at) => (at === 1 ? 0.1 : 100));
    const pie = await svgOf(["pie", ...values.map((value, at) => `  "n${at}" : ${value}`)].join("\n"));
    const own = packageBlocks(pie.colors);
    const drawn = values.map((_, at) => own[at % 12] ?? pie.fills.active);
    expect(found(pie.svg, /<path[^>]*fill="(#[0-9a-f]{6})"[^>]*class="piecircle"/g)).toEqual(drawn.filter((_, at) => at !== 1).map(hexOfFill));
    expect(found(pie.svg, /<g class="legend"[^>]*><rect[^>]*style="(fill:rgb\([^)]*\);stroke:rgb\([^)]*\))"/g)).toEqual(
      drawn.map((fill) => `fill:rgb(${bytes(fill).join(", ")});stroke:rgb(${bytes(fill).join(", ")})`),
    );
    expect(found(pie.svg, /<text[^>]*class="(slice)"/g).length).toBe(13);
    own.forEach((fill, at) => expect(pie.svg).toContain(`#merman path.piecircle[fill="${hexOfFill(fill)}"]{fill:${hexOfFill(inTurn(pie.fills.blocks, at))}}`));

    // Past the twelfth slice the package's colors come round again. The export keeps them and the CSS apart, so the
    // colors seen are worked out here as the renderer applies the two selectors that go by place: to a path after a
    // path, and to a legend after a legend. The second wins over the plain one both times.
    const pieOf = async (sizes: readonly number[]) => {
      const got = await svgOf(["pie", ...sizes.map((size, at) => `  "n${at}" : ${size}`)].join("\n"));
      const set = (selector: string): string | undefined => {
        const at = got.svg.indexOf(`${selector}{fill:`);
        return at < 0 ? undefined : got.svg.slice(at + selector.length + 6, at + selector.length + 13);
      };
      // Each kind stands in one run, so each but the first has one of its kind before it.
      expect(found(got.svg, /((?:<path[^>]*class="piecircle"\/>)+)/g).length).toBe(1);
      expect(found(got.svg, /((?:<g class="legend"[^>]*><rect[^>]*\/><text[^>]*>[^<]*<\/text><\/g>)+)/g).length).toBe(1);
      const slices = found(got.svg, /<path[^>]*fill="(#[0-9a-f]{6})"[^>]*class="piecircle"/g).map(
        (drawn, at) => (at > 0 ? set(`#merman path.piecircle+path.piecircle[fill="${drawn}"]`) : undefined) ?? set(`#merman path.piecircle[fill="${drawn}"]`),
      );
      // The legend's selector by place begins its rule, without `#merman`: so it comes before the plain one and stays.
      const legend = found(got.svg, /<g class="legend"[^>]*><rect[^>]*style="([^"]*)"/g).map(
        (style, at) => (at > 0 ? set(`}g.legend+g.legend rect[style="${style}"]`) : undefined) ?? set(`#merman rect[style="${style}"]`),
      );
      // The package's edge between two slices, 2px of the ground, which holds apart what no selector can.
      expect(got.svg).toContain(`#merman .piecircle{stroke:${got.colors.bg};stroke-width:2px;`);
      return { slices, legend, blocks: got.fills.blocks };
    };
    const twins = (slices: readonly (string | undefined)[]): number[] => slices.flatMap((fill, at) => (fill === slices[(at + 1) % slices.length] ? [at] : []));
    for (const count of [13, 25]) {
      const round = await pieOf(Array.from({ length: count }, () => 100));
      expect(round.slices.length).toBe(count);
      expect(round.legend).toEqual(round.slices);
      expect(twins(round.slices)).toEqual([]);
      expect(round.slices.slice(0, 12)).toEqual(Array.from({ length: 12 }, (_, at) => hexOfFill(inTurn(round.blocks, at))));
    }
    const gap = await pieOf(Array.from({ length: 14 }, (_, at) => (at === 5 ? 0.1 : 100)));
    expect(gap.slices).toEqual(gap.legend.filter((_, at) => at !== 5));
    expect(twins(gap.slices)).toEqual([]);
    // Without the first, the second and the fourteenth meet at the top in one color, with the edge between them.
    const headless = await pieOf(Array.from({ length: 14 }, (_, at) => (at === 0 ? 0.1 : 100)));
    expect(headless.slices).toEqual(headless.legend.slice(1));
    expect(twins(headless.slices)).toEqual([12]);

    // Each state of a bar is a class of its own, and each date stands in a tick of the grid.
    const gantt = await svgOf(
      "gantt\n  dateFormat YYYY-MM-DD\n  section A\n  one :done, 2026-01-01, 10d\n  two :active, 2026-01-11, 10d\n  three :crit, 2026-01-21, 10d\n  four :crit, done, 2026-02-01, 10d\n  five :crit, active, 2026-02-11, 10d",
    );
    expect(found(gantt.svg, /<rect[^>]*class="task ([a-z]+0)"/g)).toEqual(["done0", "active0", "crit0", "donecrit0", "activecrit0"]);
    expect(gantt.svg).toMatch(/<g class="grid"[^>]*>(.|\n)*<g class="tick"/);
    expect(gantt.svg).toContain(`#merman rect.crit0,#merman rect.crit1,#merman rect.crit2,#merman rect.crit3{fill:${hexOfFill(gantt.fills.critical)};`);

    // A task of twenty people: a dot for each of them stands between its box and its text.
    const crew = Array.from({ length: 20 }, (_, at) => `p${at}`).join(", ");
    const journey = await svgOf(["journey", ...Array.from({ length: 8 }, (_, at) => `  section S${at}\n    Task ${at}: 3: ${crew}`)].join("\n"));
    expect(journey.svg).toMatch(/<rect[^>]*class="task task-type-0"\/>(<circle[^>]*class="actor-\d+"[^>]*><title>p\d+<\/title><\/circle>){20}<g><text[^>]*class="task"/);
    expect(found(journey.svg, /<rect[^>]*class="journey-section section-type-(\d)"/g)).toEqual(["0", "1", "2", "3", "4", "5", "6", "7"]);
    // The package writes the theme's text color on both kinds of text, in a `style` attribute, and the app leaves it.
    const texts = found(journey.svg, /<text[^>]*class="(?:journey-section section-type-\d|task)" style="[^"]*?fill:(#[0-9a-f]{6})/g);
    expect(texts).toEqual(Array.from({ length: 16 }, () => journey.fills.blockText));

    // A chart's series are drawn in the package's shades of the accent, a bar's inside in a paler one.
    const chart = await svgOf("xychart-beta\n  x-axis [a, b]\n  bar [1, 2]\n  bar [2, 3]\n  bar [3, 4]\n  line [1, 2]\n  line [2, 1]");
    const series = packageSeries(chart.colors).slice(0, 5);
    const bg = [1, 3, 5].map((at) => parseInt(chart.colors.bg.slice(at, at + 2), 16));
    const paler = (fill: Fill): string => `#${bytes(fill).map((part, at) => Math.round(part * 0.25 + (bg[at] ?? 0) * 0.75).toString(16).padStart(2, "0")).join("")}`;
    const bars = new Set(found(chart.svg, /<path d="[^"]*" (fill="#[0-9a-f]{6}" stroke="#[0-9a-f]{6}")/g));
    expect([...bars]).toEqual(series.slice(0, 3).map((fill) => `fill="${paler(fill)}" stroke="${hexOfFill(fill)}"`));
    expect([...new Set(found(chart.svg, /<path d="[^"]*" fill="none" stroke="(#[0-9a-f]{6})"/g))]).toEqual(series.slice(3).map(hexOfFill));
    expect([...new Set(found(chart.svg, /<circle[^>]*r="[^"]*" fill="(#[0-9a-f]{6})" stroke=/g))]).toEqual(series.slice(3).map(hexOfFill));

    // What the other rules select.
    const er = await svgOf("erDiagram\n  A {\n    string id\n    string name\n  }");
    expect(er.svg).toMatch(/<g[^>]*class="row-rect-odd"[^>]*><path d="[^"]*" stroke="none"/);
    expect(er.svg).toMatch(/<g[^>]*class="row-rect-even"[^>]*><path d="[^"]*" stroke="none"/);
    const state = await svgOf("stateDiagram-v2\n  state Working {\n    a --> b\n  }\n  note right of Working : n");
    expect(state.svg).toMatch(/<g class="node statediagram-note"[^>]*><g[^>]*><path d="[^"]*" stroke="none"/);
    expect(state.svg).toMatch(/class="[^"]*statediagram-cluster[^"]*"(.|\n)*<rect[^>]*class="inner"/);
    const sequence = await svgOf("sequenceDiagram\n  A->>B: hi\n  Note over A: n");
    expect(sequence.svg).toMatch(/<rect[^>]*class="note"/);
    const flow = await svgOf("flowchart TD\n  subgraph S\n    A\n  end");
    expect(flow.svg).toMatch(/<g class="cluster[^"]*"[^>]*><rect/);
  }
});

test("a page left mid-stream asks for nothing more", async () => {
  const w = world();
  const { app, named, end } = await openChat(w);
  await app.waitUntil(() => named("chatEvents").length === 1);
  await app.host.send("leave");
  await end(1);
  await app.wait(60_000);
  expect(named("chatEvents").length).toBe(1);
  // A bot's message field asks as it is made: which of the card's reads the server has, and, for its skills button, readChatTools.
  expect(w.calls.map((call) => call.name)).toEqual(["readChat", "readDoctor", "listQueues", "listToday", "readChatTools", "chatEvents"]);
});

test("a page left while a reply is sent does nothing with the answer: no new chat is opened", async () => {
  const w = world();
  const { app, named } = await openChat(w);
  // The page is left before the answer comes: the leave is sent first.
  const leaving: Promise<void>[] = [];
  w.answers["sendMessage"] = async () => {
    const left = app.host.send("leave");
    leaving.push(left);
    await left;
    return { value: { chat: "chat-new", delivered: true } };
  };
  await app.waitFor("id:draft");
  await app.type("id:draft", "One more thing");
  await app.press("id:send");
  await Promise.all(leaving);
  await app.waitFor("id:draft", { state: "gone" });
  await app.wait(60_000);
  expect(named("sendMessage").length).toBe(1);
  expect(w.routes).toEqual([]);
  expect(w.calls.map((call) => call.name)).toEqual(["readChat", "readDoctor", "listQueues", "listToday", "readChatTools", "chatEvents", "sendMessage"]);
});

test("a page left before the server refuses the reply shows no refusal", async () => {
  const w = world();
  const { app, named } = await openChat(w);
  w.answers["sendMessage"] = async () => {
    await app.host.send("leave");
    return { refusal: { status: 409, message: "the chat is stopped" } };
  };
  await app.waitFor("id:draft");
  await app.type("id:draft", "Go on");
  await app.press("id:send");
  await app.waitFor("id:draft", { state: "gone" });
  await app.wait(60_000);
  expect(named("sendMessage").length).toBe(1);
  expect(app.shows("text:the chat is stopped")).toBe(false);
  expect(w.refusals).toEqual([]);
});

test("the brief embedded in the first task message folds into one Brief line and opens as Markdown", async () => {
  const w = world(
    chat({
      kind: "task",
      owner: "t9",
      task: task("working", { step: "work" }),
      messages: [
        message("m1", "Fix the bug\n\n---\n\n## Rules\n\nNever skip tests.", {
          from: "person",
          added: "Commit your changes before finishing.",
        }),
      ],
    }),
  );
  w.answers["readTask"] = () => ({
    delay: 1_000,
    value: taskDetail(task("working", { step: "work" }), { instructions: ["Fix the bug"], brief: ".operad/brief/work.md" }),
  });
  const { app, named, push } = await openChat(w);
  await app.waitFor("id:brief:m1");
  // Before readTask answers: the person's text is shown, the brief is folded and its file is not yet named.
  expect(app.shows("id:message:m1 >> text:Fix the bug")).toBe(true);
  expect(app.shows("id:brief:m1 >> text:Brief")).toBe(true);
  expect(app.shows("id:brief:m1 >> text:.operad/brief/work.md")).toBe(false);
  expect(app.shows("id:brief-body:m1")).toBe(false);
  expect(app.texts().some((line) => line.includes("Never skip tests"))).toBe(false);
  expect(app.texts().some((line) => line.includes("Commit your changes"))).toBe(false);
  await app.wait(1_000);
  await app.waitFor("id:brief:m1 >> text:.operad/brief/work.md");
  expect(app.shows("id:message:m1 >> text:Fix the bug")).toBe(true);
  expect(app.shows("id:brief-body:m1")).toBe(false);
  expect(app.texts().some((line) => line.includes("Never skip tests"))).toBe(false);
  expect(app.texts().some((line) => line.includes("Commit your changes"))).toBe(false);
  await app.press("id:brief:m1");
  await app.waitFor("id:brief-body:m1");
  expect(app.texts().some((line) => line.includes("Never skip tests"))).toBe(true);
  expect(app.texts().some((line) => line.includes("Commit your changes before finishing."))).toBe(true);
  // Events of the running task leave it open, and once folded it stays folded.
  await app.waitUntil(() => named("chatEvents").length === 1);
  await push(1, { type: "message", message: message("m2", "Looking at the tests.") }, "6");
  await push(1, { type: "item", index: 0, at: 0, item: step("read_file", "a.ts") }, "7");
  await app.waitFor("id:message:m2");
  await app.waitFor("id:run:2:0");
  expect(app.shows("id:brief-body:m1")).toBe(true);
  await app.press("id:brief:m1");
  await app.waitFor("id:brief-body:m1", { state: "gone" });
  await push(1, { type: "item", index: 1, at: 0, item: step("run_command", "bun test") }, "8");
  await app.waitFor("id:run:2:0 >> text:2 steps");
  expect(app.shows("id:brief-body:m1")).toBe(false);
});

test("a chip in a task's brief is a chip too, in the brief's small text, and does not make its line taller", async () => {
  const brief = (text: string) =>
    world(
      chat({
        kind: "task",
        owner: "t9",
        task: task("working", { step: "work" }),
        messages: [message("m1", "Fix the bug", { from: "person", added: text })],
      }),
    );
  const w = brief(`After ${A}.`);
  w.answers["readTask"] = () => ({ value: taskDetail(task("working", { step: "work" }), { instructions: ["Fix the bug"], brief: ".operad/brief/work.md" }) });
  const { app } = await openChat(w);
  await app.host.send("known", [held(A, "done")]);
  await app.waitFor("id:brief:m1");
  await app.press("id:brief:m1");
  await app.waitFor("id:brief-body:m1");
  await app.waitFor(chipOf(A));
  const plain = brief("After 261219-cccc.");
  plain.answers["readTask"] = w.answers["readTask"] ?? (() => ({ value: {} }));
  const other = await openChat(plain);
  await other.app.waitFor("id:brief:m1");
  await other.app.press("id:brief:m1");
  await other.app.waitFor("id:brief-body:m1");
  expect(app.layout("id:brief-body:m1")?.height).toBe(other.app.layout("id:brief-body:m1")?.height);
});

test("a task's id in a finding's summary or fix is a chip; the file name is not", async () => {
  const findingsJson = JSON.stringify([{ severity: "major", file: `desktop/app/${A}.tsx`, line: 3, summary: `Breaks what ${A} did`, fix: `Ask ${B} first.` }]);
  const w = world(chat({ messages: [message("m1", ["Look.", "", "```findings", findingsJson, "```"].join("\n"))] }));
  const { app } = await openChat(w);
  await app.waitFor("id:findings-list");
  await app.host.send("known", [held(A, "done"), held(B, "working", { step: "work" })]);
  await app.waitUntil(() => app.count(`id:finding:0 >> ${chipOf(A)}`) === 1 && app.count(`id:finding:0 >> ${chipOf(B)}`) === 1);
  expect(app.shows(`id:finding:0 >> text:desktop/app/${A}.tsx:3`)).toBe(true);
  await app.press(`id:finding:0 >> ${idOf(A)}`);
  await app.waitUntil(() => w.routes.length === 1);
  expect(w.routes).toHaveLength(1);
});

test("a review findings block renders as an ordered list (not raw JSON), and empty renders no findings", async () => {
  const findingsJson = JSON.stringify([
    { severity: "minor", file: "desktop/app/pages.tsx", line: 341, summary: "Model name is cut", fix: "Show after last slash." },
    { severity: "major", file: "desktop/app/pages.tsx", line: 212, summary: "Long lists are cut off", fix: "Wrap in Scroll." },
  ]);
  const text = ["Two things must change.", "", "```findings", findingsJson, "```"].join("\n");
  const w = world(chat({ messages: [message("m1", text)] }));
  const { app } = await openChat(w);
  await app.waitFor("id:findings-list");
  expect(app.shows("id:finding:0 >> text:major")).toBe(true);
  expect(app.shows("id:finding:0 >> text:Long lists are cut off")).toBe(true);
  expect(app.shows("id:finding:0 >> text:desktop/app/pages.tsx:212")).toBe(true);
  expect(app.shows("id:finding:1 >> text:minor")).toBe(true);
  expect(app.shows("id:finding:1 >> text:Model name is cut")).toBe(true);
  // Never shows raw JSON syntax.
  expect(app.texts().some((line) => line.includes('"severity"'))).toBe(false);

  // Empty findings array renders "no findings".
  const clean = world(chat({ messages: [message("m1", "All good.\n\n```findings\n[]\n```")] }));
  const { app: cleanApp } = await openChat(clean);
  await cleanApp.waitFor("id:findings-empty");
  expect(cleanApp.shows("text:no findings")).toBe(true);
});

test("speakers: session and server messages show sender name and fold after 6 lines; agent runs share one header", async () => {
  const longLines = ["Line 1", "Line 2", "Line 3", "Line 4", "Line 5", "Line 6", "Line 7 hidden"].join("\n");
  const w = world(
    chat({
      kind: "task",
      owner: "t9",
      agent: "pi",
      task: task("done"),
      messages: [
        message("m1", longLines, { from: "person", sender: { type: "session", id: "s1" }, time: 1_000_000 }),
        message("m2", "Server note to agent", { from: "person", sender: { type: "server" }, time: 1_060_000 }),
        message("m3", "First agent paragraph.", { from: "agent", time: 1_120_000 }),
        message("m4", "Second agent paragraph.", { from: "agent", time: 1_180_000 }),
      ],
    }),
  );
  const { app } = await openChat(w);
  await app.waitFor("id:fold:m1");
  const header = boxOf(app, "id:message:m1 >> text:p1");
  expect(boxOf(app, "id:bubble:m1").y - (header.y + header.height)).toBe(8);
  const who = boxOf(app, "id:who:m3");
  // The message's own gap is 10 and the speaker line takes 2 back.
  expect(boxOf(app, "id:message:m3 >> text:First agent paragraph.").y - (who.y + who.height)).toBe(8);
  expect(app.shows("id:message:m1 >> text:p1")).toBe(true);
  expect(app.texts().some((line) => line.includes("Line 7 hidden"))).toBe(false);
  expect(app.viewStyle("id:bubble:m1")?.cornerRadii).toEqual([16, 16, 16, 16]);
  await app.press("id:fold:m1");
  await app.waitUntil(() => app.texts().some((line) => line.includes("Line 7 hidden")));
  expect(app.shows("id:message:m2 >> text:operad")).toBe(true);
  // Agent messages within 5 minutes show the speaker header once.
  expect(app.shows("id:who:m3")).toBe(true);
  expect(app.shows("id:who:m4")).toBe(false);
});

test("while a question is open it docks at the chat's foot in place of the message field, and the field returns once answered", async () => {
  const w = world(
    chat({
      messages: answered,
      questions: [
        { id: "q1", text: "Which port?", askedAt: 1, choices: [{ label: "8766" }, { label: "9000" }], freeText: true },
      ],
    }),
  );
  w.answers["answerQuestion"] = (args) => ({ value: { chat: args[0], question: args[1] } });
  const { app, named } = await openChat(w);
  await app.waitFor("id:question-dock");
  expect(app.shows("id:question-card:q1")).toBe(true);
  expect(app.shows("id:message-field")).toBe(false);
  expect(app.shows("id:draft")).toBe(false);
  // Docked at the foot below the messages list, not inside it.
  const list = app.layout("id:messages");
  const dock = app.layout("id:question-dock");
  expect(list !== null && dock !== null).toBe(true);
  if (list !== null && dock !== null) {
    expect(dock.y).toBeGreaterThanOrEqual(list.y + list.height - 1);
  }
  // Free-text answer field and Answer button live inside the docked block.
  await app.type("id:answer:q1", "8080");
  await app.press("id:submit-answer:q1");
  await app.waitFor("id:message-field");
  expect(named("answerQuestion")[0]?.args).toEqual(["chat-task-aaaa", "q1", { text: "8080" }]);
  expect(app.shows("id:question-dock")).toBe(false);
  expect(app.shows("id:ended:q1")).toBe(true);
  expect(app.shows("id:ended:q1 >> text:Answered: 8080")).toBe(true);
  expect(app.shows("id:draft")).toBe(true);
  // A raised card: lift fill with its shadow, radius 20, no outline; the send button is round and grey while the field is empty.
  expect(app.viewStyle("id:message-field")?.borderWidths ?? [0, 0, 0, 0]).toEqual([0, 0, 0, 0]);
  expect(app.viewStyle("id:message-field")?.cornerRadii).toEqual([20, 20, 20, 20]);
  expect(app.viewStyle("id:message-field")?.backgroundColor).toBe("#ffffffff");
  expect(app.viewStyle("id:message-field")?.boxShadow?.length).toBeGreaterThan(0);
  expect(app.viewStyle("id:send")?.cornerRadii).toEqual([9999, 9999, 9999, 9999]);
  expect(app.layout("id:send")?.width).toBe(32);
  expect(app.viewStyle("id:send")?.backgroundColor).toBe("#efeff3ff");
  await app.type("id:draft", "hello");
  await app.waitUntil(() => app.viewStyle("id:send")?.backgroundColor !== "#efeff3ff");
});

test("a docked question keeps its typed answer and pick across live events, then sends what was typed", async () => {
  const choices = [{ label: "Keep them" }, { label: "Clear them" }];
  const w = world(
    chat({
      kind: "task",
      owner: "t9",
      task: task("working", { step: "work" }),
      questions: [{ id: "q1", text: "Keep old chats?", askedAt: 1, freeText: true, multiple: true, choices }],
    }),
  );
  w.answers["answerQuestion"] = (args) => ({ value: { chat: args[0], question: args[1] } });
  const { app, named, push } = await openChat(w);
  await app.waitFor("id:answer:q1");
  await app.type("id:answer:q1", "half-written");
  await app.press("id:choice:q1:0");
  expect(app.accessibility("id:choice:q1:0")?.selected).toBe(true);
  expect(app.viewStyle("id:choice:q1:0")?.cornerRadii).toEqual([12, 12, 12, 12]);
  await app.waitUntil(() => named("chatEvents").length === 1);
  await push(1, { type: "message", message: message("m2", "Looking at the tests.") }, "6");
  await push(1, { type: "item", index: 0, at: 0, item: step("read_file", "a.ts") }, "7");
  await app.waitFor("id:message:m2");
  await app.waitFor("id:run:2:0");
  expect(app.accessibility("id:choice:q1:0")?.selected).toBe(true);
  await app.press("id:submit-answer:q1");
  await app.waitUntil(() => named("answerQuestion").length === 1);
  expect(named("answerQuestion")[0]?.args).toEqual(["chat-task-aaaa", "q1", { choices: ["Keep them"], text: "half-written" }]);
});

test("an agent's message shows its agent's mark in a round and a Copy button that copies its Markdown source", async () => {
  const markdown = "Fix **the parser** with `bun test`.";
  const w = world(
    chat({
      agent: "claude",
      messages: [
        message("m1", "Please fix the parser", { from: "person", time: 1_000_000 }),
        message("m2", markdown, { from: "agent", time: 1_060_000, tookMs: 228_000, tokens: 86_000 }),
        message("m3", "Plain follow-up.", { from: "agent", time: 1_700_000 }),
      ],
    }),
  );
  const { app } = await openChat(w);
  await app.waitFor("id:message:m3");
  // The agent's mark before the bot's name (this is a bot's chat); none on person messages.
  expect(app.shows("id:mark:m2 >> id:agent-mark:claude")).toBe(true);
  expect(app.shows("id:mark:m2 >> text:S")).toBe(false);
  expect(app.shows("id:who:m2 >> text:scout")).toBe(true);
  expect(app.shows("id:who:m2 >> text:claude")).toBe(false);
  expect(app.viewStyle("id:mark:m2")?.cornerRadii).toEqual([9999, 9999, 9999, 9999]);
  expect(app.viewStyle("id:mark:m2")?.backgroundColor).toBe("#efeff3ff");
  const markLayout = app.layout("id:mark:m2");
  expect(markLayout?.width).toBe(22);
  expect(markLayout?.height).toBe(22);
  expect(app.shows("id:mark:m1")).toBe(false);
  // Copy button labelled "Copy" under every agent message, never under person messages.
  expect(app.shows("id:copy:m1")).toBe(false);
  expect(app.accessibility("id:copy:m2")?.name).toBe("Copy");
  expect(app.accessibility("id:copy:m3")?.name).toBe("Copy");
  // Right end shows stats when known and stays empty otherwise.
  expect(app.shows("id:stat:m2")).toBe(true);
  expect(app.shows("id:reply-line:m2 >> text:3m 48s · 86k tokens")).toBe(true);
  expect(app.shows("id:stat:m3")).toBe(false);
  // Pressing Copy puts the message's Markdown source on the clipboard.
  await app.press("id:copy:m2");
  await app.waitUntil(() => app.clipboard() === markdown);
  expect(app.clipboard()).toBe(markdown);
});

test("a task's chat signs an agent's message with the agent's mark, which carries its name", async () => {
  const w = world(chat({ kind: "task", owner: "t9", task: task("pending"), agent: "claude", messages: [message("m1", "Done.", { from: "agent", time: 1_060_000 })] }));
  const { app } = await openChat(w);
  await app.waitFor("id:message:m1");
  expect(app.shows("id:mark:m1 >> id:agent-mark:claude")).toBe(true);
  expect(app.accessibility("id:mark:m1")?.label).toBe("claude");
  expect(app.shows("id:who:m1 >> text:claude")).toBe(false);
});

test("a task chat shows Checks and After it metadata rows from readTask and queued tasks", async () => {
  const w = world(chat({ kind: "task", owner: "t9", task: task("pending", { reason: "Waiting for acceptance" }) }));
  w.answers["readTask"] = () => ({
    value: taskDetail(task("pending", { reason: "Waiting for acceptance" }), { checks: ["bun test"], check: { passed: false, current: true, reason: "test failed", logTail: "assertion failed at line 42" } }),
  });
  w.answers["listTasks"] = () => ({
    value: {
      tasks: [task("queued", { id: "t10", title: "Next step", reason: "waiting for tasks: t9" })],
    },
  });
  const { app } = await openChat(w);
  await app.waitFor("id:meta-checks");
  // The steps line stands 12 under the title, and the facts table 24 under the steps line.
  const title = app.layout("id:title-wrap");
  const line = app.layout("id:state-line:t9");
  const facts = app.layout("id:task-metadata");
  if (title === null || line === null || facts === null) throw new Error("no layout");
  expect(line.y - (title.y + title.height)).toBe(12);
  expect(facts.y - (line.y + line.height)).toBe(24);
  expect(app.shows("id:meta-checks >> text:failed")).toBe(true);
  expect(app.shows("id:check-failure >> text:test failed")).toBe(true);
  expect(app.shows("id:check-failure >> text:assertion failed at line 42")).toBe(true);
  await app.waitFor("id:meta-after");
  expect(app.shows("id:meta-after >> text:After it")).toBe(true);
  expect(app.shows("id:meta-after >> text:Next step")).toBe(true);
});

test("a failed readTask shows the error while keeping the brief folded, and reloads on the next task event", async () => {
  let attempts = 0;
  const pendingTask = task("pending", { reason: "Waiting for acceptance" });
  const w = world(
    chat({
      kind: "task",
      owner: "t9",
      task: pendingTask,
      messages: [
        message("m1", "Fix the bug\n\n---\n\n## Rules\n\nNever skip tests.", {
          from: "person",
        }),
      ],
    }),
  );
  w.answers["readTask"] = () => {
    attempts += 1;
    if (attempts === 1) {
      return { refusal: { status: 503, message: "task store unavailable" } };
    }
    return {
      value: taskDetail(pendingTask, { checks: ["bun test"], instructions: ["Fix the bug"], brief: ".operad/brief/work.md", check: { passed: true, current: true } }),
    };
  };
  const { app, named, push } = await openChat(w);
  await app.waitFor("id:detail-error");
  expect(app.shows("id:detail-error >> text:task store unavailable")).toBe(true);
  const above = app.layout("id:state-line:t9");
  const below = app.layout("id:detail-error");
  if (above === null || below === null) throw new Error("no layout");
  expect(below.y - (above.y + above.height)).toBe(24);
  expect(app.shows("id:brief:m1")).toBe(true);
  expect(app.shows("id:brief-body:m1")).toBe(false);
  expect(app.texts().some((line) => line.includes("Never skip tests"))).toBe(false);

  // The next event about this task reads the detail again.
  await app.waitUntil(() => named("chatEvents").length === 1);
  await push(1, { type: "task", task: { ...pendingTask, updatedAt: 2 } }, "6");
  await app.waitFor("id:detail-error", { state: "gone" });
  await app.waitFor("id:meta-checks");
  expect(app.shows("id:meta-checks >> text:passed")).toBe(true);
  expect(app.shows("id:brief:m1 >> text:.operad/brief/work.md")).toBe(true);
  expect(attempts).toBe(2);
});

test("answering a task question shows 'Sent to <agent>. The task goes on.'", async () => {
  const w = world(
    chat({
      kind: "task",
      owner: "t9",
      agent: "claude",
      task: task("working", { step: "work" }),
      questions: [{ id: "q1", text: "Keep the old form?", askedAt: 1, choices: [{ label: "Yes" }, { label: "No" }] }],
    }),
  );
  w.answers["answerQuestion"] = (args) => ({ value: { chat: args[0], question: args[1] } });
  const { app } = await openChat(w);
  await app.waitFor("text:Yes");
  await app.press("text:Yes");
  await app.waitFor("id:status-notice");
  expect(app.shows("id:status-notice >> text:Sent to claude. The task goes on.")).toBe(true);
  const above = app.layout("id:state-line:t9");
  const below = app.layout("id:status-notice");
  if (above === null || below === null) throw new Error("no layout");
  expect(below.y - (above.y + above.height)).toBe(24);
});

test("sending a reply to a pending task shows 'Sent to <agent>. The task is working again.'", async () => {
  const w = world(
    chat({
      kind: "task",
      owner: "t9",
      agent: "pi",
      task: task("pending", { reason: "Waiting for acceptance" }),
    }),
  );
  w.answers["sendMessage"] = () => ({
    value: { chat: "chat-task-aaaa", delivered: true, message: message("m-sent", "Try the other approach", { from: "person" }) },
  });
  const { app } = await openChat(w);
  await app.waitFor("id:draft");
  await app.type("id:draft", "Try the other approach");
  await app.press("id:send");
  await app.waitFor("id:status-notice");
  expect(app.shows("id:status-notice >> text:Sent to pi. The task is working again.")).toBe(true);
});

test("a task whose detail could not be read is read again when its page is left and opened again", async () => {
  let attempts = 0;
  const pendingTask = task("pending", { reason: "Waiting for acceptance" });
  const w = world(chat({ kind: "task", owner: "t9", task: pendingTask, messages: [message("m1", "Fix the bug\n\n---\n\n## Rules\n\nNever skip tests.", { from: "person" })] }));
  w.answers["readTask"] = () => {
    attempts += 1;
    if (attempts === 1) return { refusal: { status: 503, message: "task store unavailable" } };
    return { value: taskDetail(pendingTask, { instructions: ["Fix the bug"], brief: ".operad/brief/work.md", check: { passed: true, current: true } }) };
  };
  const { app } = await openChat(w);
  await app.waitFor("id:detail-error");
  await app.host.send("leave", null);
  await app.waitFor("id:detail-error", { state: "gone" });
  await app.host.send("return", null);
  await app.waitFor("id:message:m1");
  await app.waitUntil(() => attempts === 2);
  await app.waitFor("id:meta-checks >> text:passed");
  expect(attempts).toBe(2);
  expect(app.shows("id:detail-error")).toBe(false);
  expect(app.shows("id:brief:m1 >> text:.operad/brief/work.md")).toBe(true);
  expect(app.shows("id:brief-body:m1")).toBe(false);
  expect(app.texts().some((line) => line.includes("Never skip tests"))).toBe(false);
});

test("a failed readTask shows Try again beside the error while keeping the brief folded, and Try again reloads it", async () => {
  let attempts = 0;
  const pendingTask = task("pending", { reason: "Waiting for acceptance" });
  const w = world(
    chat({
      kind: "task",
      owner: "t9",
      task: pendingTask,
      messages: [
        message("m1", "Fix the bug\n\n---\n\n## Rules\n\nNever skip tests.", {
          from: "person",
        }),
      ],
    }),
  );
  w.answers["readTask"] = () => {
    attempts += 1;
    if (attempts === 1) {
      return { refusal: { status: 503, message: "task store unavailable" } };
    }
    return {
      value: taskDetail(pendingTask, { checks: ["bun test"], instructions: ["Fix the bug"], brief: ".operad/brief/work.md", check: { passed: true, current: true } }),
    };
  };
  const { app } = await openChat(w);
  await app.waitFor("id:detail-error");
  expect(app.shows("id:detail-error >> text:task store unavailable")).toBe(true);
  expect(app.shows("id:retry-detail >> text:Try again")).toBe(true);
  expect(app.shows("id:brief:m1")).toBe(true);
  expect(app.shows("id:brief-body:m1")).toBe(false);
  expect(app.texts().some((line) => line.includes("Never skip tests"))).toBe(false);

  await app.press("id:retry-detail");
  await app.waitFor("id:detail-error", { state: "gone" });
  await app.waitFor("id:meta-checks");
  expect(app.shows("id:meta-checks >> text:passed")).toBe(true);
  expect(app.shows("id:brief:m1 >> text:.operad/brief/work.md")).toBe(true);
  expect(app.texts().some((line) => line.includes("Never skip tests"))).toBe(false);
  expect(attempts).toBe(2);
});

test("a refused readChat shows Try again beside the error, and Try again reloads the chat", async () => {
  let attempts = 0;
  const w = world();
  w.answers["readChat"] = () => {
    attempts += 1;
    if (attempts === 1) return { refusal: { status: 503, message: "chat store unavailable" } };
    return { value: w.read };
  };
  const { app, named } = await openChat(w);
  await app.waitFor("id:chat-error");
  expect(app.shows("id:chat-error >> text:chat store unavailable")).toBe(true);
  expect(app.shows("id:retry-chat >> text:Try again")).toBe(true);
  expect(named("chatEvents")).toEqual([]);
  await app.press("id:retry-chat");
  await app.waitFor("id:message:m1");
  await app.waitUntil(() => named("chatEvents").length === 1);
  expect(attempts).toBe(2);
});

test("a 200-line failed check log keeps its own bounded box while the header scrolls with the page and the message field stays", async () => {
  const logLines = Array.from({ length: 200 }, (_, index) =>
    index === 199 ? "FAIL test/final-line.test.ts: expected true, got false" : `log line ${index + 1}`,
  );
  const messages = Array.from({ length: 20 }, (_, index) =>
    message(`m${index + 1}`, `Message ${index + 1}: checking the layout in a small window.`, {
      from: index % 2 === 0 ? "person" : "agent",
      time: 1_000_000 + index * 60_000,
    }),
  );
  const w = world(
    chat({
      kind: "task",
      owner: "t9",
      task: task("pending", { reason: "its checks failed twice" }),
      messages,
    }),
  );
  w.answers["readTask"] = () => ({
    value: taskDetail(task("pending", { reason: "its checks failed twice" }), { checks: ["bun test"], check: {
        passed: false,
        current: true,
        reason: "2 tests failed in verify.sh",
        logTail: logLines.join("\n"),
      } }),
  });
  const { app } = await openChat(w, { width: 700, height: 500 });
  await app.waitFor("id:message:m20");
  // The page opens at the newest message: the big title has scrolled out above,
  // and the message field stays at the foot.
  expect(app.layout("id:title")?.clipped).toBe(true);
  const fieldBefore = app.layout("id:message-field");
  expect(fieldBefore !== null && fieldBefore.clipped === false && fieldBefore.y + fieldBefore.height <= 500).toBe(true);
  const list = app.layout("id:messages");
  expect(list !== null && list.height > 80).toBe(true);
  expect(app.layout("id:message:m20")?.clipped).toBe(false);
  // Scrolling up reaches the header in the same scroll view as the messages.
  await toTop(app);
  await app.waitUntil(() => app.layout("id:title")?.clipped === false);
  expect(app.layout("id:check-reason")?.clipped).toBe(false);
  expect(app.shows("id:check-reason >> text:2 tests failed in verify.sh")).toBe(true);
  // Check log scroll box is bounded (~12 lines = 240px max).
  const logBox = app.layout("id:check-log-scroll");
  expect(logBox !== null && logBox.height > 0 && logBox.height <= 240).toBe(true);
  // Scroll the page to the failed-check box; the header goes away with the content.
  const logBefore = app.layout("id:check-log-scroll");
  const viewport = app.layout("id:messages");
  if (logBefore !== null && viewport !== null) {
    const delta = Math.max(0, Math.ceil(logBefore.y + logBefore.height - (viewport.y + viewport.height)));
    if (delta > 0) await app.scroll("id:messages", delta);
  }
  await app.waitUntil(() => app.layout("id:check-log-scroll")?.clipped === false);
  expect(app.layout("id:title")?.clipped).toBe(true);
  const fieldAfter = app.layout("id:message-field");
  expect(fieldAfter !== null && fieldBefore !== null && fieldAfter.clipped === false && fieldAfter.y === fieldBefore.y).toBe(true);
  // The last line of the 200-line log is reachable because the log box opened at its end.
  await app.waitUntil(() => app.layout("id:check-log-end")?.clipped === false);
  expect(app.texts().some((line) => line.includes("FAIL test/final-line.test.ts"))).toBe(true);
  // And the log box itself scrolls up to read earlier lines.
  await app.scroll("id:check-log-scroll", -600);
  await app.waitUntil(() => app.layout("id:check-log-end")?.clipped === true);
});

test("a task that is working again hides an earlier failed check from its header", async () => {
  const pendingTask = task("pending", { reason: "its checks failed" });
  const w = world(chat({ kind: "task", owner: "t9", task: pendingTask }));
  w.answers["readTask"] = () => ({
    value: taskDetail(pendingTask, { checks: ["bun test"], check: { passed: false, current: true, reason: "test failed", logTail: "FAIL old.test.ts" } }),
  });
  const { app, named, push } = await openChat(w);
  await app.waitFor("id:check-failure");
  expect(app.shows("id:meta-checks >> text:failed")).toBe(true);
  await app.waitUntil(() => named("chatEvents").length === 1);
  // Task starts working again (server still carries the earlier failed check record).
  await push(1, { type: "task", task: task("working", { step: "work" }) }, "6");
  await app.waitFor("id:check-failure", { state: "gone" });
  expect(app.shows("id:meta-checks")).toBe(false);
});

test("Done on a task with a waiting task shows 'Merging. When it is merged, <next> starts.'", async () => {
  const w = world(
    chat({
      kind: "task",
      owner: "t9",
      agent: "claude",
      task: task("pending", { reason: "Waiting for acceptance" }),
    }),
  );
  w.answers["listTasks"] = () => ({
    value: {
      tasks: [task("queued", { id: "261217-ndk3", title: "Next step", reason: "waiting for tasks: t9" })],
    },
  });
  w.answers["doneTask"] = () => ({ value: task("working", { step: "merge" }) });
  const { app } = await openChat(w);
  await app.waitFor("id:meta-after");
  await app.press("id:done:t9");
  await app.waitFor("id:status:t9");
  expect(app.shows("id:status:t9 >> text:Merging. When it is merged, Next step starts.")).toBe(true);
});

const step = (name: string, summary: string, extra: Partial<MessageToolItem> = {}): MessageToolItem => ({ kind: "tool", name, summary, result: "ok", ...extra });

test("a run of 140 steps is one folded line whose opened list has no inner scroll and is reachable by scrolling the page; folding keeps its line in view", async () => {
  const items = Array.from({ length: 140 }, (_, index) => step(index % 2 === 0 ? "read_file" : "run_command", `call ${index + 1}`));
  const later = Array.from({ length: 40 }, (_, index) => `Later paragraph ${index + 1}.`).join("\n\n");
  const w = world(
    chat({
      kind: "task",
      owner: "t9",
      task: task("working", { step: "work" }),
      messages: [
        message("m1", "Fix the login page", { from: "person" }),
        message("m2", "Done.", { items }),
        message("m3", later, { from: "agent", time: 2_000_000 }),
      ],
    }),
  );
  const { app } = await openChat(w, { width: 700, height: 500 });
  await app.waitFor("id:messages");
  await toTop(app);
  await app.waitFor("id:run:1:0");
  await app.waitUntil(() => app.layout("id:run:1:0")?.clipped === false);
  expect(app.shows("id:run:1:0 >> text:140 steps")).toBe(true);
  expect(app.shows("id:run:1:0:list")).toBe(false);
  const pressed = app.layout("id:run:1:0")?.y;
  await app.press("id:run:1:0");
  await app.waitFor("id:run:1:0:list");
  // The pressed line stays where it was, so the run opens downward from it.
  expect(app.layout("id:run:1:0")?.y).toBe(pressed);
  const list = app.layout("id:run:1:0:list");
  // All 140 call lines are laid out in the page, far past the old 13-line cap.
  expect(list !== null && list.height > 140 * 20).toBe(true);
  // The run's line sticks to the top of the scrolling area on the sheet's background.
  expect(app.viewStyle("id:run:1:0")?.backgroundColor).toBe("#f9f9fbff");
  // Both ends of the run are reachable by scrolling the page.
  await app.waitFor("id:call:1:0:139");
  await app.scroll("id:messages", Math.round((app.layout("id:call:1:0:139")?.y ?? 0) - 300));
  await app.waitUntil(() => app.layout("id:call:1:0:139")?.clipped === false);
  await toTop(app);
  await app.waitFor("id:call:1:0:0");
  await app.waitUntil(() => app.layout("id:call:1:0:0")?.clipped === false);
  // Folding from the middle of the run keeps the reader at its line, not far away.
  await app.waitFor("id:call:1:0:70");
  const middle = app.layout("id:call:1:0:70");
  const viewport = app.layout("id:messages");
  if (middle !== null && viewport !== null) {
    const delta = Math.max(0, Math.ceil(middle.y - viewport.y - 100));
    if (delta > 0) await app.scroll("id:messages", delta);
  }
  await app.waitUntil(() => app.layout("id:call:1:0:70")?.clipped === false);
  expect(Math.round(app.layout("id:run:1:0")?.y ?? -1)).toBe(56);
  await app.press("id:run:1:0");
  await app.waitFor("id:call:1:0:70", { state: "gone" });
  await app.waitUntil(() => app.layout("id:run:1:0")?.clipped === false);
  expect(Math.round(app.layout("id:run:1:0")?.y ?? -1)).toBeLessThan(200);
});

test("Return opens a focused run line too", async () => {
  const w = world(
    chat({
      messages: [
        message("m1", "Fix the login page", { from: "person" }),
        message("m2", "Done.", { items: [step("read_file", "a.ts")] }),
      ],
    }),
  );
  const { app } = await openChat(w);
  await app.waitFor("id:run:1:0");
  await app.keyboard.press("tab");
  await app.keyboard.press("enter");
  await app.waitFor("id:run:1:0:list");
});

test("a refusal right before an agent message with no words shows the run and its reason without a click", async () => {
  const reason = "Reading the keychain is not allowed for this task.";
  const w = world(
    chat({
      messages: [
        message("m1", "Fix the login page", { from: "person" }),
        message("m2", "", {
          items: [
            { kind: "thinking", text: "try" },
            step("run_command", "ls"),
            step("run_command", "security find-generic-password -s operad", { result: "refused", reason }),
          ],
        }),
      ],
    }),
  );
  const { app } = await openChat(w);
  await app.waitFor("id:run:1:0");
  expect(app.shows("id:message:m2 >> text:3 steps")).toBe(true);
  expect(app.viewStyle("id:refused:1:0:2")?.cornerRadii).toEqual([16, 16, 16, 16]);
  // A notice card: 12 above its first line and 16 at its side (and its 1px edge; the dot and the 10 after it).
  const refused = app.layout("id:refused:1:0:2");
  const word = app.layout("id:refused:1:0:2 >> text:refused");
  if (refused === null || word === null) throw new Error("no layout");
  expect(word.y - refused.y).toBe(1 + 12);
  expect(word.x - refused.x).toBe(1 + 16 + 6 + 10);
  const summary = app.layout("id:refused:1:0:2 >> text:security find-generic-password -s operad");
  const why = app.layout(`id:refused:1:0:2 >> text:${reason}`);
  if (summary === null || why === null) throw new Error("no layout");
  expect(refused.x + refused.width - (summary.x + summary.width)).toBe(1 + 16);
  expect(refused.y + refused.height - (why.y + why.height)).toBe(1 + 12);
  expect(app.viewStyle("id:message:m1")?.cornerRadii).toEqual([16, 16, 16, 16]);
  expect(app.shows("id:refused:1:0:2 >> text:refused")).toBe(true);
  expect(app.shows("id:refused:1:0:2 >> text:security find-generic-password -s operad")).toBe(true);
  expect(app.shows(`id:refused:1:0:2 >> text:${reason}`)).toBe(true);
  expect(app.shows("id:run:1:0:list")).toBe(false);
  expect(app.shows("text:Thinking")).toBe(false);
});

test("an opened run shows failed calls with their error line, folds calls of one tool into ×N, and clamps thinking until clicked", async () => {
  const thought = ["Line one.", "Line two.", "Line three.", "Line four.", "Line five.", "Line six.", "Line seven."].join("\n");
  const w = world(
    chat({
      messages: [
        message("m1", "Fix the login page", { from: "person" }),
        message("m2", "Done.", {
          items: [
            { kind: "thinking", text: thought },
            step("read_file", "a.ts"),
            step("read_file", "b.ts"),
            step("read_file", "c.ts"),
            step("run_command", "nsh test", { result: "failed", error: "nsh: no display to draw on" }),
          ],
        }),
      ],
    }),
  );
  const { app } = await openChat(w);
  await app.waitFor("id:run:1:0");
  expect(app.shows("id:run:1:0 >> text:5 steps")).toBe(true);
  expect(app.shows("id:run:1:0 >> text:1 failed")).toBe(true);
  await app.press("id:run:1:0");
  await app.waitFor("id:run:1:0:list");
  const steps = boxOf(app, "id:run:1:0:list");
  const thinking = boxOf(app, "id:thought:1:0:0");
  // The line at the list's left takes 1, then 12.
  expect(thinking.x - steps.x).toBe(1 + 12);
  expect(boxOf(app, "id:thought:1:0:0 >> text:Thinking").y - thinking.y).toBe(4);
  // 4 above the thought's two parts and 4 under them: Thinking is 18, three lines of 20.
  expect(thinking.height).toBe(4 + 18 + 3 * 20 + 4);
  const folded = boxOf(app, "id:calls:1:0:1 >> text:read_file");
  expect(folded.y - boxOf(app, "id:calls:1:0:1").y).toBe(4);
  // Thinking shows three lines until clicked.
  const closed = app.layout("id:thought:1:0:0");
  expect(closed !== null && closed.height > 0).toBe(true);
  await app.press("id:thought:1:0:0");
  await app.waitUntil(() => {
    const open = app.layout("id:thought:1:0:0");
    return open !== null && closed !== null && open.height > closed.height + 20;
  });
  expect(app.shows("id:thought:1:0:0 >> text:Thinking")).toBe(true);
  // Calls of one tool in a row fold into one line with ×3; a click opens them.
  expect(app.shows("id:calls:1:0:1 >> text:read_file")).toBe(true);
  expect(app.shows("id:calls:1:0:1 >> text:a.ts")).toBe(true);
  expect(app.shows("id:calls:1:0:1 >> text:×3")).toBe(true);
  expect(app.shows("text:b.ts")).toBe(false);
  await app.press("id:calls:1:0:1");
  await app.waitFor("id:calls:1:0:1:open");
  expect(app.shows("text:b.ts")).toBe(true);
  expect(app.shows("text:c.ts")).toBe(true);
  const failed = boxOf(app, "id:call:1:0:4");
  expect(boxOf(app, "id:call:1:0:4 >> text:run_command").y - failed.y).toBe(4);
  // A failed call shows its summary, "failed" and the error line under it.
  expect(app.shows("id:call:1:0:4 >> text:nsh test")).toBe(true);
  expect(app.shows("id:call:1:0:4 >> text:failed")).toBe(true);
  expect(app.shows("id:call:1:0:4:why")).toBe(true);
  expect(app.shows("text:nsh: no display to draw on")).toBe(true);
});

test("a chat's column starts 16 under the toolbar", async () => {
  const messages = Array.from({ length: 20 }, (_, index) => message(`m${index + 1}`, `Message ${index + 1}`, { from: index % 2 === 0 ? "person" : "agent", time: 1_000_000 + index * 60_000 }));
  const w = world(chat({ kind: "task", owner: "t9", task: task("pending", { title: "Fix the login page", reason: "waiting for acceptance" }), messages }));
  const { app } = await openChat(w, { width: 1000, height: 600 });
  await app.waitFor("id:message:m20");
  // At the oldest end of the list, its head stands at the top of the column.
  await toTop(app);
  await app.waitFor("id:title");
  expect(boxOf(app, "id:title").y - boxOf(app, "id:messages").y).toBe(16);
  // And 16 stands under the newest message at the other end.
  await app.scroll("id:messages", 100_000);
  await app.waitFor("id:message:m20");
  const list = boxOf(app, "id:messages");
  const last = boxOf(app, "id:message:m20");
  expect(list.y + list.height - (last.y + last.height)).toBe(16);
});

test("the header scrolls with the page under the fixed top bar; once the title leaves view the top bar shows it with the id, steps, state and an edge line, and restores on return", async () => {
  const messages = Array.from({ length: 20 }, (_, index) =>
    message(`m${index + 1}`, `Message ${index + 1}: a long chat page.`, { from: index % 2 === 0 ? "person" : "agent", time: 1_000_000 + index * 60_000 }),
  );
  const w = world(chat({ kind: "task", owner: "t9", task: task("pending", { title: "Fix the login page", reason: "waiting for acceptance" }), messages }));
  const { app } = await openChat(w, { width: 1000, height: 600 });
  await app.waitFor("id:message:m20");
  // Opening at the newest message leaves the big title above the viewport: second form.
  expect(app.layout("id:title")?.clipped).toBe(true);
  expect(app.shows("id:toolbar-task >> text:Fix the login page")).toBe(true);
  expect(app.shows("id:toolbar-task >> text:Pending")).toBe(true);
  expect(app.shows("id:toolbar >> id:steps:t9")).toBe(true);
  expect(app.shows("id:toolbar-task >> id:id:t9")).toBe(true);
  // No chain: the bars and the state word stay, and there is no strip of steps.
  expect(app.shows("id:toolbar-state")).toBe(true);
  expect(app.shows("id:link-strip")).toBe(false);
  expect(app.viewStyle("id:toolbar")?.borderWidths).toEqual([0, 0, 1, 0]);
  expect(app.viewStyle("id:toolbar")?.borderColors?.[2]).toBe("#e2e2e8ff");
  const field = app.layout("id:message-field");
  // Scrolling back until the big title is in view restores the first form and removes the line.
  await toTop(app);
  await app.waitUntil(() => app.layout("id:title")?.clipped === false);
  await app.waitUntil(() => !app.shows("id:toolbar-title"));
  expect(app.shows("id:id:t9")).toBe(true);
  expect(app.shows("id:toolbar-task")).toBe(false);
  expect(app.viewStyle("id:toolbar")?.borderWidths).toBeUndefined();
  const fieldAgain = app.layout("id:message-field");
  expect(field !== null && fieldAgain !== null && fieldAgain.y === field.y && fieldAgain.clipped === false).toBe(true);
  // Scrolling down again brings the second form and line back while the field stays.
  await app.scroll("id:messages", 100_000);
  await app.waitFor("id:toolbar-title");
  expect(app.viewStyle("id:toolbar")?.borderWidths).toEqual([0, 0, 1, 0]);
  expect(app.layout("id:message-field")?.clipped).toBe(false);
});

test("a queued task with no chat shows its instructions as person messages in order, and a started task shows each once", async () => {
  const queuedTask = task("queued", { title: "Not started yet" });
  const queued = world(chat({ kind: "task", owner: "t9", task: queuedTask, messages: [] }));
  queued.answers["readTask"] = () => ({
    value: taskDetail(queuedTask, { instructions: ["First instruction", "Second instruction"] }),
  });
  const { app: queuedApp, named: queuedNamed, push: queuedPush } = await openChat(queued);
  await queuedApp.waitFor("id:message:instruction:0");
  await queuedApp.waitFor("id:message:instruction:1");
  expect(queuedApp.shows("id:message:instruction:0 >> text:First instruction")).toBe(true);
  expect(queuedApp.shows("id:message:instruction:1 >> text:Second instruction")).toBe(true);
  const first = queuedApp.layout("id:message:instruction:0");
  const second = queuedApp.layout("id:message:instruction:1");
  expect(first !== null && second !== null && first.y < second.y).toBe(true);
  // When the chat begins, the real messages replace the instructions without showing them twice.
  await queuedApp.waitUntil(() => queuedNamed("chatEvents").length === 1);
  await queuedPush(1, { type: "message", message: message("m1", "First instruction", { from: "person" }) }, "6");
  await queuedPush(1, { type: "message", message: message("m2", "Second instruction", { from: "person" }) }, "7");
  await queuedApp.waitFor("id:message:m2");
  expect(queuedApp.shows("id:message:instruction:0")).toBe(false);
  expect(queuedApp.shows("id:message:instruction:1")).toBe(false);
  expect(queuedApp.count("text:First instruction")).toBe(1);
  expect(queuedApp.count("text:Second instruction")).toBe(1);

  const startedTask = task("working", { title: "Already started", step: "work" });
  const started = world(
    chat({
      kind: "task",
      owner: "t9",
      task: startedTask,
      messages: [
        message("m1", "First instruction", { from: "person", time: 10 }),
        message("m2", "Second instruction", { from: "person", time: 20 }),
      ],
    }),
  );
  started.answers["readTask"] = () => ({
    value: taskDetail(startedTask, { instructions: ["First instruction", "Second instruction"] }),
  });
  const { app: startedApp } = await openChat(started);
  await startedApp.waitFor("id:message:m2");
  expect(startedApp.shows("id:message:instruction:0")).toBe(false);
  expect(startedApp.shows("id:message:instruction:1")).toBe(false);
  expect(startedApp.count("text:First instruction")).toBe(1);
  expect(startedApp.count("text:Second instruction")).toBe(1);
});

test("a long task title wraps to two lines inside the 760px column; a short title stays on one line", async () => {
  const longTitle = "Stop tests wait for the process to be gone and get their bound back; the real serve stop is tested again and again and once more";
  expect(longTitle.length).toBeGreaterThanOrEqual(120);
  const longTask = task("pending", { title: longTitle });
  const w = world(chat({ kind: "task", owner: "t9", task: longTask }));
  const { app } = await openChat(w, { width: 700, height: 600 });
  await app.waitFor("id:title");
  const wrap = app.layout("id:title-wrap");
  const title = app.layout("id:title");
  expect(wrap !== null && wrap.width <= 760).toBe(true);
  expect(title !== null && title.width <= 760).toBe(true);
  expect(wrap !== null && title !== null && title.x >= wrap.x && title.x + title.width <= wrap.x + wrap.width + 1).toBe(true);
  // Two lines, not one unbroken line: one line is about 34px at 26px/1.3.
  expect(title !== null && title.height > 44).toBe(true);
  expect(title !== null && title.height <= 70).toBe(true);

  const shortTask = task("pending", { title: "Short title" });
  const shortWorld = world(chat({ kind: "task", owner: "t9", task: shortTask }));
  const { app: shortApp } = await openChat(shortWorld, { width: 700, height: 600 });
  await shortApp.waitFor("id:title");
  const shortTitle = shortApp.layout("id:title");
  expect(shortTitle !== null && shortTitle.height <= 36).toBe(true);
  expect(shortTitle !== null && shortTitle.width <= 760).toBe(true);
});

test("while the agent works the last run shows the latest finished step and its count grows as events arrive", async () => {
  const w = world();
  const { app, named, push } = await openChat(w);
  await app.waitUntil(() => named("chatEvents").length === 1);
  await push(1, { type: "output", from: 0, text: "I will look." });
  await app.waitFor("text:I will look.");
  await push(1, { type: "item", index: 0, at: 12, item: step("read_file", "a.ts") }, "6");
  await app.waitFor("id:run:1:0");
  expect(app.shows("id:run:1:0 >> text:1 step")).toBe(true);
  expect(app.shows("id:run:1:0:latest")).toBe(true);
  expect(app.shows("text:read_file a.ts")).toBe(true);
  await push(1, { type: "item", index: 1, at: 12, item: step("run_command", "bun test") }, "7");
  await app.waitFor("id:run:1:0 >> text:2 steps");
  expect(app.shows("id:run:1:0:latest")).toBe(true);
  expect(app.shows("text:run_command bun test")).toBe(true);
  await push(1, { type: "item", index: 2, at: 12, item: { kind: "thinking", text: "weighing it" } }, "8");
  await app.waitFor("id:run:1:0 >> text:3 steps");
  expect(app.shows("id:run:1:0:latest")).toBe(true);
  expect(app.shows("text:Thinking")).toBe(true);
});

// A long chat with a long reply running: 40 finished messages, a reply of 300 steps, then 600 events
// (a thought that grows, a new call, more words), each kind a third of them.
const BUSY_MESSAGES = Array.from({ length: 40 }, (_, index) =>
  index % 2 === 0
    ? message(`b${index}`, `Question ${index}`, { from: "person" })
    : message(`b${index}`, `## Answer ${index}\n\nA paragraph with **bold** text and \`code\`.\n\n- one\n- two`),
);

async function startBusyReply(w: World) {
  const opened = await openChat(w, { width: 1000, height: 800 });
  const { app, named, push } = opened;
  await app.waitUntil(() => named("chatEvents").length === 1);
  await push(1, { type: "output", from: 0, text: "Starting." });
  await app.waitFor("text:Starting.");
  for (let index = 0; index < 300; index += 1) {
    await push(1, { type: "item", index, at: 9, item: index % 5 === 0 ? { kind: "thinking", text: `thought ${index}` } : step(`tool_${index % 4}`, `file-${index}.ts`) });
  }
  await app.waitFor("id:run:40:0 >> text:300 steps");
  return opened;
}

// The n-th of the 600 events of the busy reply, as the stream would send it.
function busyEvent(n: number): unknown {
  if (n % 3 === 0) return { type: "item", index: 0, at: 9, item: { kind: "thinking", text: `thought 0 ${"grown ".repeat(n / 3 + 1)}` } };
  if (n % 3 === 1) return { type: "item", index: 300 + (n - 1) / 3, at: 9, item: step("tool_9", `new-${n}.ts`) };
  return { type: "output", from: 9, text: ` and words ${"w".repeat(n)}` };
}

const work = (app: { workCounts(): { ops: number; commits: number; mountItems: number; layouts: number } }) => app.workCounts();

test("busy chat: 600 events of a long reply build few views, and the numbers are printed", async () => {
  const w = world(chat({ messages: BUSY_MESSAGES }));
  const { app, push } = await startBusyReply(w);
  const before = work(app);
  for (let n = 0; n < 600; n += 1) await push(1, busyEvent(n));
  await app.waitFor("id:run:40:0 >> text:500 steps");
  const after = work(app);
  const used = { ops: after.ops - before.ops, commits: after.commits - before.commits, mountItems: after.mountItems - before.mountItems, layouts: after.layouts - before.layouts };
  console.log(`BUSY ${JSON.stringify(used)}`);
  // Before this work: 1,126,793 ops, 1,495,113 mount items and 757,792 layouts for the same events.
  expect(used.ops).toBeLessThan(5000);
  expect(used.mountItems).toBeLessThan(5000);
  expect(used.layouts).toBeLessThan(2000);
  // Events that arrive together are one update: never more commits than events.
  expect(used.commits).toBeLessThanOrEqual(600);
});

test("busy chat: one event of the reply changes its own row only, and a task event changes the header only", async () => {
  const w = world(chat({ kind: "task", owner: "t9", task: task("working"), messages: BUSY_MESSAGES }));
  const { app, push } = await startBusyReply(w);
  const steady = async (data: unknown, shown: string): Promise<number> => {
    const before = work(app).ops;
    await push(1, data);
    await app.waitFor(shown);
    return work(app).ops - before;
  };
  expect(await steady({ type: "output", from: 9, text: " first words" }, "text:first words")).toBeLessThan(60);
  expect(await steady({ type: "item", index: 0, at: 9, item: { kind: "thinking", text: "a longer thought" } }, "id:run:40:0 >> text:300 steps")).toBeLessThan(60);
  expect(await steady({ type: "item", index: 300, at: 9, item: step("tool_9", "one-more.ts") }, "id:run:40:0 >> text:301 steps")).toBeLessThan(60);
  expect(await steady({ type: "task", task: task("pending", { reason: "waits to be accepted" }) }, "text:Pending, waits to be accepted")).toBeLessThan(400);
});

test("busy chat: an opened run of 300 steps stays open, shows its new steps and builds only them", async () => {
  const w = world(chat({ messages: BUSY_MESSAGES }));
  const { app, push } = await startBusyReply(w);
  await app.press("id:run:40:0 >> text:300 steps");
  await app.waitFor("id:run:40:0:list");
  await app.waitFor("id:thought:40:0:0");
  const opening = work(app).ops;
  await push(1, { type: "item", index: 0, at: 9, item: { kind: "thinking", text: "thought zero grown" } });
  await app.waitFor("text:thought zero grown");
  const grown = work(app).ops - opening;
  await push(1, { type: "item", index: 300, at: 9, item: step("tool_9", "late.ts") });
  await app.waitFor("text:late.ts");
  // The run is still open, and each event touched one line of it, not its 300.
  expect(app.shows("id:run:40:0:list")).toBe(true);
  expect(grown).toBeLessThan(150);
  expect(work(app).ops - opening - grown).toBeLessThan(300);
  // Folding it again is the person's own click.
  await app.press("id:run:40:0 >> text:301 steps");
  await app.waitFor("id:run:40:0:list", { state: "gone" });
});

test("a run opened above the button's place does not bring the button under the pointer: a second press there folds the run; the button waits for the next scroll, and a message records no movement", async () => {
  const w = world(chat({ messages: BUSY_MESSAGES }));
  const { app, push } = await startBusyReply(w);
  const line = boxOf(app, "id:run:40:0");
  await app.press("id:run:40:0");
  await app.waitFor("id:run:40:0:list");
  expect(app.shows("id:jump")).toBe(false);
  expect(boxOf(app, "id:run:40:0").y).toBe(line.y);
  // The same place again: the line's centre, where the button would have come up.
  await app.press("id:run:40:0");
  await app.waitFor("id:run:40:0:list", { state: "gone" });
  await app.press("id:run:40:0");
  await app.waitFor("id:run:40:0:list");
  await push(1, { type: "item", index: 300, at: 9, item: step("tool_9", "late.ts") });
  await app.waitFor("text:late.ts");
  expect(app.shows("id:jump")).toBe(false);
  expect(await moves(app, w)).not.toContain("jump-in");
  await app.scroll("id:messages", -30);
  await app.waitFor("id:jump");
  expect((await moves(app, w)).filter((name) => name === "jump-in")).toEqual(["jump-in"]);
});

test("a button that a new message brings stands there with no movement", async () => {
  const w = world(chat({ messages: BUSY_MESSAGES }));
  const { app, push } = await openChat(w, { width: 700, height: 500 });
  await app.waitFor("id:messages");
  await app.scroll("id:messages", -150);
  expect(app.shows("id:jump")).toBe(false);
  await push(1, { type: "message", message: message("late", "One.\n\nTwo.\n\nThree.\n\nFour.\n\nFive.\n\nSix.\n\nSeven.\n\nEight.") }, "99");
  await app.waitFor("id:jump");
  expect(await moves(app, w)).toEqual([]);
});

test("the line of a run stays where it was pressed when the run folds, whether it stands in the page or sticks at its top", async () => {
  const items = Array.from({ length: 60 }, (_, index) => step(index % 2 === 0 ? "read_file" : "run_command", `call ${index + 1}`));
  const later = Array.from({ length: 40 }, (_, index) => `Later paragraph ${index + 1}.`).join("\n\n");
  const w = world(chat({ messages: [message("m1", "Fix the login page", { from: "person" }), message("m2", "Done.", { items }), message("m3", later, { time: 2_000_000 })] }));
  const { app } = await openChat(w, { width: 700, height: 500 });
  await app.waitFor("id:messages");
  await toTop(app);
  await app.waitFor("id:run:1:0");
  const inPage = boxOf(app, "id:run:1:0").y;
  await app.press("id:run:1:0");
  await app.waitFor("id:run:1:0:list");
  await app.press("id:run:1:0");
  await app.waitFor("id:run:1:0:list", { state: "gone" });
  expect(boxOf(app, "id:run:1:0").y).toBe(inPage);
  await app.press("id:run:1:0");
  await app.waitFor("id:run:1:0:list");
  await app.scroll("id:messages", 600);
  const stuck = boxOf(app, "id:run:1:0").y;
  expect(stuck).toBe(boxOf(app, "id:messages").y);
  await app.press("id:run:1:0");
  await app.waitFor("id:run:1:0:list", { state: "gone" });
  await app.waitUntil(() => app.layout("id:run:1:0")?.clipped === false);
  expect(boxOf(app, "id:run:1:0").y).toBe(stuck);
});

test("busy chat: a reader who scrolled up stays where they are, and one at the end stays at the end", async () => {
  const w = world(chat({ messages: BUSY_MESSAGES }));
  const { app, push } = await startBusyReply(w);
  const atEnd = async (text: string): Promise<void> => {
    await push(1, { type: "output", from: 9, text });
    await app.waitFor(`text:${text.trim()}`);
    const at = app.layout(`text:${text.trim()}`);
    expect(at !== null && at.y >= 0 && at.y + at.height <= 800).toBe(true);
  };
  await atEnd(" fresh1");
  await atEnd(" fresh2");
  await app.scroll("id:messages", -600);
  const mark = app.layout("text:Question 38");
  expect(mark).not.toBeNull();
  await push(1, { type: "output", from: 9, text: " three" });
  await push(1, { type: "item", index: 300, at: 9, item: step("tool_9", "x.ts") });
  await app.waitFor("id:run:40:0 >> text:301 steps");
  expect(app.layout("text:Question 38")?.y).toBe(mark?.y);
});

test("busy chat: text selected in a finished message stays selected while events arrive", async () => {
  const w = world(chat({ kind: "task", owner: "t9", task: task("working"), messages: BUSY_MESSAGES }));
  const { app, push } = await startBusyReply(w);
  const asked = async (): Promise<readonly string[]> => {
    const before = w.selected.length;
    await app.host.send("ask-selection", null);
    await app.waitUntil(() => w.selected.length > before);
    return w.selected.at(-1) ?? [];
  };
  await app.drag("id:message:b39 >> text:Answer 39", "id:message:b39 >> text:two");
  const chosen = await asked();
  expect(chosen).toHaveLength(1);
  expect(chosen[0]).toContain("A paragraph with bold text and code.");
  for (let n = 0; n < 6; n += 1) await push(1, busyEvent(n));
  await push(1, { type: "task", task: task("pending", { reason: "waits" }) });
  await app.waitFor("id:run:40:0 >> text:302 steps");
  // The message was not made again: its selection is as it was.
  expect(await asked()).toEqual(chosen);
});

test("busy task chat: 600 events of the reply make no part of the page again, and a task event makes the header once", async () => {
  const w = world(chat({ kind: "task", owner: "t9", task: task("working"), messages: BUSY_MESSAGES }));
  // The server's detail of the task changes in what the page does not show with every task event, as it does for real.
  let reads = 0;
  w.answers["readTask"] = () => ({ value: taskDetail(task("working"), { openerMayAccept: true, updatedAt: (reads += 1) }) });
  const { app, push } = await startBusyReply(w);
  const built = async (): Promise<Record<string, number>> => {
    const before = w.builds.length;
    await app.host.send("ask-builds", null);
    await app.waitUntil(() => w.builds.length > before);
    return w.builds.at(-1) ?? {};
  };
  const before = await built();
  const work0 = work(app);
  for (let n = 0; n < 600; n += 1) await push(1, busyEvent(n));
  await app.waitFor("id:run:40:0 >> text:500 steps");
  const after = await built();
  const used = { ops: work(app).ops - work0.ops, mountItems: work(app).mountItems - work0.mountItems, layouts: work(app).layouts - work0.layouts };
  console.log(`BUSYTASK ${JSON.stringify(used)}`);
  for (const part of ["list", "header", "toolbar", "foot", "rows", "actions", "notice"]) expect([part, after[part]]).toEqual([part, before[part]]);
  // A task event that changes the task changes the header and the toolbar once each, the foot at most once, and the list and its rows not at all.
  await push(1, { type: "task", task: task("pending", { reason: "waits to be accepted" }) });
  await app.waitFor("text:Pending, waits to be accepted");
  const changed = await built();
  expect(changed["header"]).toBe((after["header"] ?? 0) + 1);
  expect(changed["toolbar"]).toBe((after["toolbar"] ?? 0) + 1);
  expect(changed["foot"]).toBeLessThanOrEqual((after["foot"] ?? 0) + 1);
  expect(changed["list"]).toBe(after["list"]);
  expect(changed["rows"]).toBe(after["rows"]);
});

test("busy chat: the last event of a burst is shown, and events that arrive together are one update", async () => {
  const w = world(chat({ messages: BUSY_MESSAGES }));
  const { app, push } = await startBusyReply(w);
  const before = work(app);
  // 40 events in one piece of the stream: the reader hands them over together.
  const text = Array.from({ length: 40 }, (_, n) => `data: ${JSON.stringify({ type: "output", from: 9, text: ` word${n}` })}\n\n`).join("");
  await app.host.send("event", { connect: 1, text });
  await app.waitFor("text:word39");
  const used = { ops: work(app).ops - before.ops, layouts: work(app).layouts - before.layouts, commits: work(app).commits - before.commits };
  console.log(`BURST ${JSON.stringify(used)}`);
  expect(used.commits).toBeLessThanOrEqual(2);
  // One change of the view, not 40: the events applied one by one cost 132 ops.
  expect(used.ops).toBeLessThan(60);
  // Nothing more arrives: nothing more is drawn.
  const settled = work(app).commits;
  await app.wait(1000);
  expect(work(app).commits).toBe(settled);
  // The last event of one more burst is shown too, after a pause.
  await push(1, { type: "output", from: 9, text: " the end" });
  await app.waitFor("text:the end");
});

test("the message field shows the model's name and a ring that says how much context is used", async () => {
  const w = world(chat({ messages: answered, model: "anthropic/opus", context: { used: 38_000, window: 100_000 } }));
  const { app, push } = await openChat(w);
  await app.waitFor("id:message-field");
  expect(app.texts()).toContain("opus");
  expect(app.accessibility("id:context-ring")?.label).toBe("Context used: 38%");
  // The ring sits after the model's name and before the send button, in the field's last row.
  const name = app.layout("id:model-name");
  const ring = app.layout("id:context-ring");
  const send = app.layout("id:send");
  expect(name !== null && ring !== null && send !== null).toBe(true);
  if (name !== null && ring !== null && send !== null) {
    expect(ring.width).toBe(14);
    expect(name.x + name.width).toBeLessThanOrEqual(ring.x);
    expect(ring.x + ring.width).toBeLessThanOrEqual(send.x);
  }
  // The model's menu and the strip of waiting messages are other steps: not drawn here.
  expect(app.shows("id:model-menu")).toBe(false);

  // A reply that comes with new numbers moves the ring; one with none takes it away, never to 0%.
  await push(1, { type: "message", message: message("m2", "ok", { context: { used: 90_000, window: 100_000 } }) }, "6");
  await app.waitUntil(() => app.accessibility("id:context-ring")?.label === "Context used: 90%");
  await push(1, { type: "message", message: message("m3", "again") }, "7");
  await app.waitUntil(() => !app.shows("id:context-ring"));
  expect(app.texts()).toContain("opus");
});

test("without numbers the field has no ring, and over the window the ring shows as full", async () => {
  const none = await openChat(world(chat({ model: "opus" })));
  await none.app.waitFor("id:message-field");
  expect(none.app.shows("id:context-ring")).toBe(false);
  expect(none.app.texts().some((line) => line.includes("%"))).toBe(false);

  const over = await openChat(world(chat({ model: "opus", context: { used: 130_000, window: 100_000 } })));
  await over.app.waitFor("id:context-ring");
  expect(over.app.accessibility("id:context-ring")?.label).toBe("Context used: 100%");
});

test("an opened running task ends with a working line: action, object and time, hidden while words arrive and when not running", async () => {
  const running = task("working", { step: "work" });
  const w = world(chat({ kind: "task", owner: "t9", task: running }));
  w.answers["readTask"] = () => ({
    value: taskDetail(running, { links: [{ number: 1, kind: "code", state: "open", startedAt: 869_750 }] }),
  });
  const { app, push } = await openChat(w, { time: 1_000_000 });
  await app.waitFor("id:working-line");
  // Under the last message, above the message field, in the reading column; the dot is 6px in step.
  const line = app.layout("id:working-line");
  const last = app.layout("id:message:m1");
  const field = app.layout("id:message-field");
  const dot = app.layout("id:working-dot");
  expect(line !== null && last !== null && field !== null && dot !== null).toBe(true);
  if (line !== null && last !== null && field !== null && dot !== null) {
    expect(line.y).toBeGreaterThan(last.y);
    expect(line.y).toBeLessThan(field.y);
    expect(line.height).toBe(20);
    expect(dot.width).toBe(6);
    expect(dot.height).toBe(6);
    // 2 beside the dot and 8 after it: the word starts 18 in, as "N steps" does on a run's line.
    expect(dot.x - line.x).toBe(2);
    expect(boxOf(app, "id:working-word").x - line.x).toBe(18);
  }
  expect(app.viewStyle("id:working-dot")?.backgroundColor).toBe("#35569eff");
  expect(app.spanStyle("id:working-word >> text:Thinking").color).toBe("#4d4d56ff");
  expect(app.spanStyle("id:working-word >> text:Thinking").fontSize).toBe(13);
  expect(app.spanStyle("id:working-time >> text:2m 10s").color).toBe("#5b5b65ff");
  expect(app.spanStyle("id:working-time >> text:2m 10s").fontSize).toBe(13);
  expect(app.accessibility("id:working-line")).toMatchObject({ role: "status", label: "Thinking", name: "Thinking" });

  // The latest tool call names the action and its object, shortened from the work tree; time keeps moving.
  await push(1, { type: "item", index: 0, at: 0, item: step("Read", "/w/project/.operad-worktrees/t9/desktop/app/App.tsx", { result: "running" }) });
  await app.waitUntil(() => app.texts().includes("Reading"));
  expect(app.shows("id:working-object")).toBe(true);
  expect(app.texts()).toContain("desktop/app/App.tsx");
  expect(app.spanStyle("id:working-line >> text:desktop/app/App.tsx >> nth=0").fontFamily?.includes("JetBrains Mono")).toBe(true);
  expect(app.spanStyle("id:working-line >> text:desktop/app/App.tsx >> nth=0").fontSize).toBe(12);
  expect(app.spanStyle("id:working-line >> text:desktop/app/App.tsx >> nth=0").color).toBe("#5b5b65ff");
  // The screen reader hears the action word only, not the file or the time.
  expect(app.accessibility("id:working-line")).toMatchObject({ role: "status", label: "Reading", name: "Reading" });
  await app.wait(1000);
  await app.waitUntil(() => app.texts().includes("2m 11s"));
  expect(app.accessibility("id:working-line")?.label).toBe("Reading");

  // Words arriving take the place of the line (the caret stands for it).
  await push(1, { type: "output", from: 0, text: "I am reading it." });
  await app.waitFor("text:I am reading it.");
  await app.waitFor("id:working-line", { state: "gone" });
  await push(1, { type: "message", message: message("m2", "I am reading it.") }, "6");
  await app.waitFor("id:message:m2");
  await app.waitFor("id:working-line");

  // The check and review use the app's existing words, with no action.
  await push(1, { type: "task", task: { ...running, step: "check" } }, "7");
  await app.waitFor("text:Running checks");
  expect(app.shows("id:working-line >> id:working-object")).toBe(false);
  await push(1, { type: "task", task: { ...running, step: "review" } }, "8");
  await app.waitFor("id:working-line >> text:in review");

  // A task that is not running has no line.
  await push(1, { type: "task", task: { ...running, state: "pending" } }, "9");
  await app.waitFor("id:working-line", { state: "gone" });
});

test("a running task with a question open keeps its working line still under the question", async () => {
  const running = task("working", { step: "work" });
  const w = world(chat({ kind: "task", owner: "t9", task: running, questions: [{ id: "q1", text: "Which one?", askedAt: 1 }] }));
  const { app } = await openChat(w, { reducedMotion: true });
  await app.waitFor("id:working-line");
  expect(app.viewStyle("id:working-dot")?.opacity).toBe(1);
  expect(app.shows("id:question-dock")).toBe(true);
  expect(app.accessibility("id:working-line")?.role).toBe("status");
});

test("the working line is inside the scrolling list after the last message, follows the end, and scrolls away with it", async () => {
  const running = task("working", { step: "work" });
  const messages = Array.from({ length: 20 }, (_, index) =>
    message(`m${index + 1}`, `Message ${index + 1}`, { from: index % 2 === 0 ? "person" : "agent", time: 1_000_000 + index * 60_000 }),
  );
  const w = world(chat({ kind: "task", owner: "t9", task: running, messages }));
  w.answers["readTask"] = () => ({
    value: taskDetail(running, { links: [{ number: 1, kind: "code", state: "open", startedAt: 0 }] }),
  });
  const { app, push } = await openChat(w, { width: 1000, height: 600, time: 100_000 });
  await app.waitFor("id:working-line");
  expect(app.shows("id:messages >> id:working-line")).toBe(true);
  const line = app.layout("id:working-line");
  const last = app.layout("id:message:m20");
  expect(line !== null && last !== null && line.y > last.y).toBe(true);
  expect(line?.clipped).toBe(false);

  // At the end, a new message keeps the list at the end: the line stays visible under it.
  await push(1, { type: "message", message: message("m21", "Newest") }, "6");
  await app.waitFor("id:message:m21");
  await app.waitFor("id:working-line");
  expect(app.layout("id:working-line")?.clipped).toBe(false);

  // Scrolled back, the line goes with the messages and comes back at the end.
  await toTop(app);
  await app.waitUntil(() => {
    const now = app.layout("id:working-line");
    return now === null || now.clipped;
  });
  await app.scroll("id:messages", 100_000);
  await app.waitUntil(() => app.layout("id:working-line")?.clipped === false);
  expect(app.accessibility("id:working-line")?.role).toBe("status");
});

// A task's id in a chat's text is a chip (boards Chat and ChipCopy; 261219-7tv3).
const held = (id: string, state: TaskState, extra: Partial<TaskSummary> = {}) => task(state, { id, chat: `chat-${id}`, ...extra });
const A = "261219-aaaa";
const B = "261219-bbbb";
const chipOf = (id: string) => `id:chip:${id}`;
const idOf = (id: string) => `id:chip-id:${id}`;
const stepsOf = (id: string) => `id:chip-steps:${id}`;

/** A chat whose first message is `text`, shown with the tasks the app holds. */
async function openChips(text: string, tasks: readonly TaskSummary[], messages: readonly Message[] = [], clipboardFails = false) {
  const w = world(chat({ messages: [message("m1", text), ...messages] }));
  const opened = await openChat(w, { width: 900, height: 600, time: 1_000_000, ...(clipboardFails ? { clipboardFails } : {}) });
  await opened.app.waitFor("id:message:m1");
  if (tasks.length > 0) {
    await opened.app.host.send("known", tasks);
    await opened.app.waitFor(chipOf(tasks[0]?.id ?? ""));
  }
  return { ...opened, w };
}

type Layouts = ReturnType<Awaited<ReturnType<typeof openChat>>["app"]["layoutTree"]>;

/** The frames of the bars inside the steps of a task, left to right. */
function barFrames(tree: Layouts, id: string): readonly { readonly testID: string | null | undefined; readonly width: number; readonly height: number; readonly x: number }[] {
  const find = (nodes: Layouts): Layouts[number] | undefined => {
    for (const node of nodes) {
      if (node.testID === `steps:${id}`) return node;
      const inner = find(node.children);
      if (inner !== undefined) return inner;
    }
    return undefined;
  };
  const steps = find(tree);
  return (steps?.children ?? []).map((bar) => ({ testID: bar.testID, width: bar.frame.width, height: bar.frame.height, x: bar.frame.x }));
}

test("a task's id in the text, or the whole of an inline code span, is a chip when the app holds the task; nothing else is", async () => {
  const text = `See ${A} and \`${B}\` but not 261219-cccc, work/${A}, ${A}-M24, \`work/${A}\`, ${A}.ts or a [link ${A}](https://example.com).\n\n\`\`\`\n${A}\n\`\`\``;
  const { app } = await openChips(text, [held(A, "working", { step: "check" }), held(B, "done")]);
  expect(app.count(chipOf(A))).toBe(1);
  expect(app.count(chipOf(B))).toBe(1);
  expect(app.count("id:chip-id:261219-cccc")).toBe(0);
  // The words stay as written, a mark standing where a chip does.
  const line = app.texts().find((item) => item.startsWith("See "));
  expect(line).toContain(`but not 261219-cccc, work/${A}, ${A}-M24, work/${A}, ${A}.ts or a link ${A}.`);
});

test("the chip is as the board draws it: 21px, fill, radius 6, steps 7 by 4 and 2 apart in 34px, the id 8px after them, mono 12px", async () => {
  const { app } = await openChips(`See ${A}.`, [held(A, "working", { step: "check" })]);
  const chip = app.layout(chipOf(A));
  const steps = app.layout(`${chipOf(A)} >> id:steps:${A}`);
  const id = app.layout(`${chipOf(A)} >> text:${A}`);
  expect(chip?.height).toBe(21);
  expect(app.viewStyle(chipOf(A))).toMatchObject({ backgroundColor: "#efeff3ff", cornerRadii: [6, 6, 6, 6] });
  expect(chip !== null && steps !== null && id !== null).toBe(true);
  if (chip !== null && steps !== null && id !== null) {
    expect(steps.x).toBe(chip.x + 8);
    expect(steps.width).toBe(34);
    expect(id.x).toBe(steps.x + steps.width + 8);
    expect(chip.width).toBe(id.x + id.width + 8 - chip.x);
  }
  const bars = barFrames(app.layoutTree(), A);
  expect(bars.map((bar) => bar.testID)).toEqual(["bar:done", "bar:done", "bar:now", "bar:todo"]);
  for (const [index, bar] of bars.entries()) {
    expect([bar.width, bar.height]).toEqual([7, 4]);
    if (index > 0) expect(bar.x - (bars[index - 1]?.x ?? 0)).toBe(9);
  }
  expect(app.spanStyle(`${chipOf(A)} >> text:${A}`)).toMatchObject({ fontFamily: "'JetBrains Mono', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', monospace", fontSize: 12, color: "#1a1a1eff" });
});

test("a chip does not make its line taller", async () => {
  const withChip = await openChips(`See ${A}.`, [held(A, "done")]);
  const without = await openChips(`See ${A}.`, []);
  expect(withChip.app.layout("id:message:m1")?.height).toBe(without.app.layout("id:message:m1")?.height);
});

test("the steps and their colors are the task's now, and follow it while the chat is open", async () => {
  const { app } = await openChips(`See ${A}.`, [held(A, "working", { step: "work", updatedAt: 2 })]);
  const color = (selector: string) => app.viewStyle(selector)?.backgroundColor;
  const bars = (kind: string) => app.count(`${chipOf(A)} >> id:bar:${kind}`);
  // Working at its second step: one bar done, one now, two to come; the bars are the colors of the other steps' (past, step, faint).
  expect([bars("done"), bars("now"), bars("todo")]).toEqual([1, 1, 2]);
  expect(color(`${chipOf(A)} >> id:bar:done`)).toBe("#7e7e88ff");
  expect(color(`${chipOf(A)} >> id:bar:now`)).toBe("#35569eff");
  expect(app.accessibility(chipOf(A))?.children[0]?.label).toBe(`${A}, Working`);
  await app.host.send("known", [held(A, "pending", { updatedAt: 3, reason: "waits" })]);
  await app.waitUntil(() => bars("done") === 3);
  expect([bars("now"), bars("todo")]).toEqual([0, 1]);
  expect(color(`${chipOf(A)} >> id:bar:todo`)).toBe("#dcdce2ff");
  expect(app.accessibility(chipOf(A))?.children[0]?.label).toBe(`${A}, Pending`);
  await app.host.send("known", [held(A, "done", { updatedAt: 4 })]);
  await app.waitUntil(() => bars("done") === 4);
  expect(app.accessibility(chipOf(A))?.children[0]?.label).toBe(`${A}, Done`);
});

test("a click on the id opens the task with the way back to this chat; Return and Space do too, and the chip is one stop of the keyboard", async () => {
  const { app, w } = await openChips(`See ${A}.`, [held(A, "working", { step: "work" })]);
  await app.press(idOf(A));
  await app.waitUntil(() => w.routes.length === 1);
  expect(w.routes).toHaveLength(1);
  expect(w.routes[0]).toMatchObject({ page: "chat", chat: `chat-${A}`, from: { page: "task", chat: "chat-task-aaaa" } });
  await app.keyboard.press("tab");
  await app.keyboard.press("enter");
  await app.waitUntil(() => w.routes.length === 2);
  expect(w.routes).toHaveLength(2);
  expect(w.routes[1]).toEqual(w.routes[0]);
  await app.keyboard.press("tab");
  await app.keyboard.press("enter");
  expect(w.routes).toHaveLength(2);
  await app.keyboard.press("shift+tab");
  await app.keyboard.press("space");
  await app.waitUntil(() => w.routes.length === 3);
  expect(w.routes).toHaveLength(3);
  // The second stop is the reply's own Copy: the id was never copied.
  expect(app.clipboard()).not.toBe(A);
});

test("under the pointer the chip is tinted; over the steps they become the copy mark and the width does not move; leaving brings the steps back", async () => {
  const { app } = await openChips(`See ${A}, then more words after it.`, [held(A, "working", { step: "work", updatedAt: 2 })]);
  const rest = app.layout(chipOf(A));
  const after = app.layout("id:message:m1");
  expect(app.count(`${chipOf(A)} >> id:steps:${A}`)).toBe(1);
  await app.hover(idOf(A));
  expect(app.viewStyle(chipOf(A))?.backgroundColor).toBe("#1a1a1e1c");
  expect(app.count(`${chipOf(A)} >> id:steps:${A}`)).toBe(1);
  expect(app.count(`id:chip-copy-mark:${A}`)).toBe(0);
  await app.hover(stepsOf(A));
  expect(app.viewStyle(chipOf(A))?.backgroundColor).toBe("#1a1a1e1c");
  expect(app.count(`${chipOf(A)} >> id:steps:${A}`)).toBe(0);
  expect(app.count(`id:chip-copy-mark:${A}`)).toBe(1);
  const mark = app.layout(`id:chip-copy-mark:${A}`);
  const part = app.layout(stepsOf(A));
  expect(mark?.width).toBe(12);
  expect(mark?.height).toBe(12);
  // Centered in the 34px the steps take, which stay where they were.
  expect(part !== null && mark !== null && mark.x - (part.x + 8)).toBe(11);
  expect(app.layout(chipOf(A))).toEqual(rest);
  expect(app.layout("id:message:m1")).toEqual(after);
  await app.hover(idOf(A));
  expect(app.count(`${chipOf(A)} >> id:steps:${A}`)).toBe(1);
  expect(app.count(`id:chip-copy-mark:${A}`)).toBe(0);
  await app.hover("id:messages");
  expect(app.viewStyle(chipOf(A))?.backgroundColor).toBe("#efeff3ff");
});

test("a click on the steps copies the id and opens nothing; the check mark stands a second, a second click starts the second again, and the width never moves", async () => {
  const { app, w } = await openChips(`See ${A}, then more words after it.`, [held(A, "working", { step: "work" })]);
  const rest = app.layout(chipOf(A));
  await app.press(stepsOf(A));
  expect(app.clipboard()).toBe(A);
  expect(w.routes).toHaveLength(0);
  expect(app.count(`id:chip-copied:${A}`)).toBe(1);
  expect(app.count(`id:chip-copy-mark:${A}`)).toBe(0);
  expect(app.layout(chipOf(A))).toEqual(rest);
  // The check mark is `ok`, the id stays ink.
  expect(app.spanStyle(`${chipOf(A)} >> text:${A}`).color).toBe("#1a1a1eff");
  await app.wait(600);
  await app.press(stepsOf(A));
  await app.wait(600);
  expect(app.count(`id:chip-copied:${A}`)).toBe(1);
  await app.wait(400);
  // The check goes out in its fade (100 ms) before it is gone.
  expect(app.count(`id:chip-copied:${A}`)).toBe(1);
  await app.clock?.runFor(100);
  await app.waitFor(`id:chip-copied:${A}`, { state: "gone" });
  // With the pointer on the steps: the copy mark, then the steps once it leaves.
  await app.hover(stepsOf(A));
  expect(app.count(`id:chip-copy-mark:${A}`)).toBe(1);
  expect(app.layout(chipOf(A))).toEqual(rest);
  await app.hover("id:messages");
  expect(app.count(`${chipOf(A)} >> id:steps:${A}`)).toBe(1);
  expect(app.layout(chipOf(A))).toEqual(rest);
  expect(w.routes).toHaveLength(0);
});

test("when the copy fails there is no check mark, and one a copy before left goes", async () => {
  const { app } = await openChips(`See ${A}.`, [held(A, "working", { step: "work" })], [], true);
  await app.press(stepsOf(A));
  expect(app.clipboard()).toBeNull();
  expect(app.count(`id:chip-copied:${A}`)).toBe(0);
  await app.rightClick(chipOf(A));
  await app.press("id:chip-copy:" + A);
  expect(app.clipboard()).toBeNull();
  expect(app.count(`id:chip-copied:${A}`)).toBe(0);
});

test("the steps may change while the pointer is on them: the copy mark stays until it leaves", async () => {
  const { app } = await openChips(`See ${A}.`, [held(A, "working", { step: "work", updatedAt: 2 })]);
  await app.hover(stepsOf(A));
  expect(app.count(`id:chip-copy-mark:${A}`)).toBe(1);
  await app.host.send("known", [held(A, "done", { updatedAt: 3 })]);
  await app.wait(50);
  expect(app.count(`id:chip-copy-mark:${A}`)).toBe(1);
  expect(app.count(`${chipOf(A)} >> id:bar:done`)).toBe(0);
  await app.hover(idOf(A));
  expect(app.count(`${chipOf(A)} >> id:bar:done`)).toBe(4);
});

test("the chip's menu has Copy, which copies the id and opens nothing", async () => {
  const { app, w } = await openChips(`See ${A}.`, [held(A, "working", { step: "work" })]);
  await app.rightClick(chipOf(A));
  expect(app.count("id:chip-copy:" + A)).toBe(1);
  expect(app.texts()).toContain("Copy");
  // A menu item: 8 above its word and 10 at its side.
  const item = app.layout("id:chip-copy:" + A);
  const word = app.layout("id:chip-copy:" + A + " >> text:Copy");
  if (item === null || word === null) throw new Error("no layout");
  expect(word.y - item.y).toBe(8);
  expect(word.x - item.x).toBe(10);
  await app.press("id:chip-copy:" + A);
  expect(app.clipboard()).toBe(A);
  expect(w.routes).toHaveLength(0);
  expect(app.count(`id:chip-copied:${A}`)).toBe(1);
  await app.wait(1000);
  expect(app.count(`id:chip-copied:${A}`)).toBe(0);
});

// How often the page made its parts, as it counts them, once the test asked.
async function built(
  app: { readonly host: { send(name: string, data?: unknown): Promise<void> }; waitUntil(condition: () => boolean): Promise<void> },
  w: World,
): Promise<Record<string, number>> {
  const before = w.builds.length;
  await app.host.send("ask-builds", null);
  await app.waitUntil(() => w.builds.length > before);
  return w.builds.at(-1) ?? {};
}

test("a reply being written: a chip appears once the id is whole, and no event makes an earlier chip again", async () => {
  const { app, w, push } = await openChips(`Earlier ${A} and ${B}.`, [held(A, "done"), held(B, "working", { step: "work" })]);
  await app.waitUntil(() => w.calls.some((call) => call.name === "chatEvents"));
  const start = await built(app, w);
  expect(start["chips"]).toBe(2);
  await push(1, { type: "output", from: 0, text: "Now looking at 261219-aa" });
  await app.waitFor("text:Now looking at 261219-aa");
  expect(app.count(chipOf(A))).toBe(1);
  await push(1, { type: "output", from: 24, text: "aa, then more" });
  await app.waitUntil(() => app.count(chipOf(A)) === 2);
  const whole = await built(app, w);
  expect(whole["chips"]).toBe(3);
  let at = 37;
  for (let n = 0; n < 80; n += 1) {
    const text = ` word${n}`;
    await push(1, { type: "output", from: at, text });
    at += text.length;
  }
  await app.waitUntil(() => app.texts().some((line) => line.endsWith("word79")));
  const after = await built(app, w);
  console.log(`CHIPS ${JSON.stringify(after)}`);
  // 80 events of the reply: no chip of the earlier message was made again, and the one in the reply was not either.
  expect(after["chips"]).toBe(3);
  expect(app.count(chipOf(A))).toBe(2);
});

test("the person's messages, the agent's replies and operad's messages show chips; an id the app does not know stays text, and goes back to text when the app forgets it", async () => {
  const { app } = await openChips(`Agent: ${A}.`, [], [
    message("m2", `Person: ${A}.`, { from: "person" }),
    message("m3", `Session: ${A}, and 261219-cccc.`, { from: "person", sender: { type: "session", id: "s1" } }),
    message("m4", `Server: \`${A}\`.`, { from: "person", sender: { type: "server" } }),
  ]);
  await app.waitFor("id:message:m4");
  expect(app.count(chipOf(A))).toBe(0);
  await app.host.send("known", [held(A, "done")]);
  await app.waitUntil(() => app.count(chipOf(A)) === 4);
  expect(app.count("id:chip-id:261219-cccc")).toBe(0);
  expect(app.texts().some((line) => line.includes("261219-cccc"))).toBe(true);
  await app.host.send("forget", null);
  await app.waitUntil(() => app.count(chipOf(A)) === 0);
  expect(app.texts().filter((line) => line.includes(A)).length).toBe(4);
});

test("selecting and copying text over a chip gives the id as it was written, with a code span's too", async () => {
  const { app, w } = await openChips(`Before ${A} and \`${B}\` after.`, [held(A, "done"), held(B, "done")]);
  const line = app.texts().find((item) => item.startsWith("Before ")) ?? "";
  await app.drag(`id:message:m1 >> text:${line}`, { x: -400, y: 0 });
  const before = w.selected.length;
  await app.host.send("ask-selection", null);
  await app.waitUntil(() => w.selected.length > before);
  const chosen = w.selected.at(-1) ?? [];
  expect(chosen).toHaveLength(1);
  expect(chosen[0]).toContain(`Before ${A} and ${B} after.`);
});

test("a task's event draws the steps of that task's chips and nothing else of the messages", async () => {
  const { app, w } = await openChips(`Earlier ${A} and ${B}, and ${A} again.\n\nA second paragraph with \`${A}\`.`, [held(A, "working", { step: "work", updatedAt: 2 }), held(B, "working", { step: "check", updatedAt: 2 })]);
  const before = await built(app, w);
  expect(before["chips"]).toBe(4);
  const work0 = work(app);
  await app.host.send("known", [held(A, "done", { updatedAt: 3 })]);
  await app.waitUntil(() => app.count(`${chipOf(A)} >> id:bar:done`) === 12);
  const used = { ops: work(app).ops - work0.ops, mountItems: work(app).mountItems - work0.mountItems, layouts: work(app).layouts - work0.layouts };
  console.log(`TASKEVENT ${JSON.stringify(used)}`);
  const after = await built(app, w);
  // Three chips of A drew their steps again; the chip of B, the messages, the list and the rows did not, and no text was read again.
  expect(after["steps"]).toBe((before["steps"] ?? 0) + 3);
  expect(after["read"]).toBe(before["read"]);
  for (const part of ["chips", "list", "rows", "header", "toolbar", "foot"]) expect([part, after[part]]).toEqual([part, before[part]]);
  expect(app.count(`${chipOf(B)} >> id:bar:done`)).toBe(2);
  // The same task noted again, or noted with what no chip shows, draws nothing.
  const quiet = work(app);
  await app.host.send("known", [held(A, "done", { updatedAt: 3 }), held(A, "done", { updatedAt: 3, model: "other" }), held(B, "working", { step: "check", updatedAt: 1 })]);
  expect(work(app).ops).toBe(quiet.ops);
  expect((await built(app, w))["steps"]).toBe(after["steps"]);
});

// --- the message field of a bot's chat: files and Stop --------------------------------------------------------------------

type Opened = Awaited<ReturnType<typeof openChat>>["app"];

// The 1 by 1 picture of fixtures/dot.png: a picture the app can draw.
const DOT = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 218, 99, 100, 96, 248, 95, 15, 0, 2, 135, 1, 128, 235, 71, 186, 146, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130];

/** A bot's chat whose last message is answered, and a server that keeps each upload under the next id: u1, u2. */
function botWorld(extra: Record<string, unknown> = {}): World {
  const w = world(chat({ messages: answered, ...extra }));
  let made = 0;
  w.answers["uploadFile"] = (args) => {
    made += 1;
    const name = (args[2] as { name: string }).name;
    const blob = (args[1] as { blob: { size: number; type: string } }).blob;
    return { value: { id: `u${made}`, name, type: blob.type === "" ? "application/octet-stream" : blob.type, size: blob.size, picture: name.endsWith(".png") } };
  };
  w.answers["removeUpload"] = (args) => ({ value: { id: args[1], name: "x", type: "x", size: 1, picture: false } });
  return w;
}

const bytes = (size: number, first = 7): Uint8Array => new Uint8Array(size).fill(first);

/** Whether a control has the keyboard focus: the ring in `now`. */
const ringed = (app: Opened, id: string): boolean => (app.viewStyle(`id:${id}`)?.boxShadow ?? []).some((shadow) => shadow.color.startsWith("#35569e"));

test("Add a file opens the system's dialog; each file picked is kept at once and its chip says its name and size", async () => {
  const w = botWorld();
  const { app, named } = await openChat(w);
  app.onPick(() => [
    { name: "narrow-window.png", type: "image/png", data: bytes(482 * 1024) },
    { name: "steps.log", data: bytes(1200, 1) },
  ]);
  await app.waitFor("id:add-file");
  expect(app.accessibility("id:add-file")?.label).toBe("Add a file");
  await app.press("id:add-file");
  await app.waitUntil(() => app.texts().includes("482 KB") && app.texts().includes("1 KB"));
  expect(app.texts()).toContain("narrow-window.png");
  expect(app.texts()).toContain("steps.log");
  const pick = app.picks()[0];
  expect(pick?.kind).toBe("files");
  expect(pick?.multiple).toBe(true);
  expect(pick?.maxSize).toBe(25 * 1024 * 1024);
  expect(named("uploadFile").map((call) => [call.args[0], call.args[2]])).toEqual([
    ["chat-task-aaaa", { name: "narrow-window.png" }],
    ["chat-task-aaaa", { name: "steps.log" }],
  ]);
  expect(named("uploadFile").map((call) => (call.args[1] as { blob: { size: number; first: number } }).blob)).toMatchObject([{ size: 482 * 1024, first: 7 }, { size: 1200, first: 1 }]);
});

test("a file says it uploads, and Send is off until it is kept; then the message carries it", async () => {
  const w = botWorld();
  w.answers["sendMessage"] = () => ({ value: { chat: "chat-task-aaaa", delivered: true, message: message("m-sent", "see this", { from: "person", attachments: [{ name: "steps.log", type: "text/plain", size: 1200 }] }) } });
  const { app, named } = await openChat(w);
  // The server is slow to answer: what the page shows meanwhile is seen from inside the answer.
  const seen = { line: "", role: "", disabled: false, sent: -1, draft: "" };
  w.answers["uploadFile"] = async () => {
    await app.waitUntil(() => app.texts().includes("uploading…"));
    seen.line = app.texts().includes("uploading…") ? "uploading…" : "";
    seen.role = app.accessibility("id:chip-line:file-1")?.role ?? "";
    await app.type("id:draft", "see this");
    seen.disabled = app.accessibility("id:send")?.disabled === true;
    // A button that is off takes no press: the step says so.
    await app.press("id:send").catch(() => undefined);
    await app.submit("id:draft");
    seen.sent = named("sendMessage").length;
    seen.draft = app.value("id:draft") ?? "";
    return { value: { id: "u1", name: "steps.log", type: "text/plain", size: 1200, picture: false } };
  };
  app.onPick(() => [{ name: "steps.log", data: bytes(1200) }]);
  await app.waitFor("id:add-file");
  await app.press("id:add-file");
  await app.waitUntil(() => app.texts().includes("1 KB") && !app.texts().includes("uploading…"));
  expect(seen).toEqual({ line: "uploading…", role: "status", disabled: true, sent: 0, draft: "see this" });
  expect(app.accessibility("id:send")?.disabled).toBe(false);
  await app.press("id:send");
  await app.waitFor("id:message:m-sent");
  expect(named("sendMessage").map((call) => call.args)).toEqual([["chat-task-aaaa", { text: "see this", uploads: ["u1"] }]]);
  // What was sent leaves the field: the text and the chip.
  expect(app.value("id:draft")).toBe("");
  expect(app.shows("id:chips")).toBe(false);
});

test("a message may be only files; the chip of a file that failed stays after the others are sent", async () => {
  const w = botWorld();
  w.answers["sendMessage"] = () => ({ value: { chat: "chat-task-aaaa", delivered: true, message: message("m-sent", "", { from: "person" }) } });
  const { app, named } = await openChat(w);
  app.onPick(() => [
    { name: "a.txt", data: bytes(10) },
    { name: "trace.zip", data: bytes(26 * 1024 * 1024) },
  ]);
  await app.waitFor("id:add-file");
  await app.press("id:add-file");
  await app.waitUntil(() => app.texts().includes("10 B") && app.texts().includes("Too large, 25 MB at most"));
  await app.press("id:send");
  await app.waitFor("id:message:m-sent");
  expect(named("sendMessage").map((call) => call.args)).toEqual([["chat-task-aaaa", { uploads: ["u1"] }]]);
  expect(app.shows("id:chip:file-1")).toBe(false);
  expect(app.shows("id:chip:file-2")).toBe(true);
});

test("a file over 25 MB is not uploaded and says why; a server that refuses the size says the same, any other refusal in its own words", async () => {
  const w = botWorld();
  const { app, named } = await openChat(w);
  app.onPick(() => [{ name: "trace.zip", data: bytes(25 * 1024 * 1024 + 1) }]);
  await app.waitFor("id:add-file");
  await app.press("id:add-file");
  await app.waitUntil(() => app.texts().includes("Too large, 25 MB at most"));
  expect(named("uploadFile")).toHaveLength(0);
  // The line is the error's; the chip has a Remove button all the same.
  expect(app.shows("id:remove:file-1")).toBe(true);

  w.answers["uploadFile"] = () => ({ refusal: { status: 413, message: "a file may be at most 25 MB" } });
  app.onPick(() => [{ name: "again.zip", data: bytes(100) }]);
  await app.press("id:add-file");
  await app.waitUntil(() => app.count("text:Too large, 25 MB at most") === 2);
  // The server also refuses with 413 for the eleventh file or the hundredth megabyte: its own words, not "too large".
  w.answers["uploadFile"] = () => ({ refusal: { status: 413, message: "a message may carry at most 10 files" } });
  app.onPick(() => [{ name: "eleven.txt", data: bytes(100) }]);
  await app.press("id:add-file");
  await app.waitFor("text:a message may carry at most 10 files");
  expect(app.count("text:Too large, 25 MB at most")).toBe(2);
  w.answers["uploadFile"] = () => ({ refusal: { status: 409, message: "the chat is gone" } });
  app.onPick(() => [{ name: "other.txt", data: bytes(100) }]);
  await app.press("id:add-file");
  await app.waitFor("text:the chat is gone");
});

test("a chip is taken back: what the server kept is deleted, and an upload still on its way is deleted when it ends", async () => {
  const w = botWorld();
  const { app, named } = await openChat(w);
  app.onPick(() => [{ name: "narrow-window.png", type: "image/png", data: bytes(482 * 1024) }]);
  await app.waitFor("id:add-file");
  await app.press("id:add-file");
  await app.waitUntil(() => app.texts().includes("482 KB"));
  expect(app.accessibility("id:remove:file-1")?.label).toBe("Remove, narrow-window.png");
  await app.press("id:remove:file-1");
  await app.waitUntil(() => !app.shows("id:chip:file-1"));
  expect(named("removeUpload").map((call) => call.args)).toEqual([["chat-task-aaaa", "u1"]]);

  // The chip is taken back while the server still keeps the file: from inside the answer.
  w.answers["uploadFile"] = async () => {
    await app.waitUntil(() => app.texts().includes("uploading…"));
    await app.press("id:remove:file-2");
    return { value: { id: "u9", name: "slow.bin", type: "application/octet-stream", size: 50, picture: false } };
  };
  app.onPick(() => [{ name: "slow.bin", data: bytes(50) }]);
  await app.press("id:add-file");
  await app.waitUntil(() => !app.shows("id:chip:file-2"));
  await app.waitUntil(() => named("removeUpload").length === 2);
  expect(named("removeUpload")[1]?.args).toEqual(["chat-task-aaaa", "u9"]);
  expect(app.shows("id:chip:file-2")).toBe(false);
});

test("when a chip is removed the focus goes to the next chip's Remove, else the one before, else the text", async () => {
  const w = botWorld();
  const { app } = await openChat(w);
  app.onPick(() => [
    { name: "a.txt", data: bytes(10) },
    { name: "b.txt", data: bytes(11) },
    { name: "c.txt", data: bytes(12) },
  ]);
  await app.waitFor("id:add-file");
  await app.press("id:add-file");
  await app.waitUntil(() => app.texts().includes("12 B"));
  await app.press("id:remove:file-2");
  // The focus is on the Remove of c.txt: Return takes that file back.
  await app.keyboard.press("enter");
  await app.waitUntil(() => !app.shows("id:chip:file-3"));
  expect(app.shows("id:chip:file-1")).toBe(true);
  // And on the one before it, when the last was taken back.
  await app.keyboard.press("enter");
  await app.waitUntil(() => !app.shows("id:chip:file-1"));
  // With no chip left the text has it: what is typed goes in.
  await app.keyboard.press("x");
  await app.waitUntil(() => app.value("id:draft") === "x");
});

test("the text and the files stay when the page is left and come back; one whose reply is sent while it is away is gone", async () => {
  const w = botWorld();
  const { app, named } = await openChat(w);
  app.onPick(() => [{ name: "steps.log", data: bytes(1200) }]);
  await app.waitFor("id:add-file");
  await app.type("id:draft", "half a thought");
  await app.press("id:add-file");
  await app.waitUntil(() => app.texts().includes("1 KB"));
  await app.waitUntil(() => named("uploadFile").length === 1);
  await app.host.send("leave", null);
  await app.waitFor("id:draft", { state: "gone" });
  await app.host.send("return", null);
  await app.waitFor("id:draft");
  expect(app.value("id:draft")).toBe("half a thought");
  expect(app.texts()).toContain("steps.log");
  expect(app.texts()).toContain("1 KB");
  // The file is kept on the server once: coming back does not upload it again.
  expect(named("uploadFile")).toHaveLength(1);
});

test("a send that ends after the page was left empties the field", async () => {
  const w = botWorld();
  const { app } = await openChat(w);
  // The page is left before the server answers.
  w.answers["sendMessage"] = async () => {
    await app.host.send("leave", null);
    return { value: { chat: "chat-task-aaaa", delivered: true, message: message("m-sent", "on my way", { from: "person" }) } };
  };
  await app.waitFor("id:draft");
  await app.type("id:draft", "on my way");
  await app.press("id:send");
  await app.waitFor("id:draft", { state: "gone" });
  await app.host.send("return", null);
  await app.waitFor("id:draft");
  expect(app.value("id:draft")).toBe("");
});

test("a failed send keeps the text and the files, and sends them as they were once it can", async () => {
  const w = botWorld();
  w.answers["sendMessage"] = () => ({ refusal: { status: 409, message: "the chat is stopped" } });
  const { app, named } = await openChat(w);
  app.onPick(() => [{ name: "narrow-window.png", type: "image/png", data: bytes(482 * 1024) }]);
  await app.waitFor("id:add-file");
  await app.press("id:add-file");
  await app.waitUntil(() => app.texts().includes("482 KB"));
  await app.type("id:draft", "look at this");
  await app.press("id:send");
  await app.waitFor("text:the chat is stopped");
  expect(app.value("id:draft")).toBe("look at this");
  expect(app.shows("id:chip:file-1")).toBe(true);
  expect(app.texts()).toContain("482 KB");
  expect(named("removeUpload")).toHaveLength(0);

  w.answers["sendMessage"] = () => ({ value: { chat: "chat-task-aaaa", delivered: true, message: message("m-sent", "look at this", { from: "person" }) } });
  await app.press("id:send");
  await app.waitFor("id:message:m-sent");
  expect(named("sendMessage").map((call) => call.args)).toEqual([
    ["chat-task-aaaa", { text: "look at this", uploads: ["u1"] }],
    ["chat-task-aaaa", { text: "look at this", uploads: ["u1"] }],
  ]);
  expect(app.shows("id:chips")).toBe(false);
});

test("files dropped on the chat are kept as picked ones are; one too large or unreadable says so, and a task's chat takes none", async () => {
  const w = botWorld();
  const files = { "/home/me/notes.txt": bytes(2048, 3), "/home/me/big.bin": bytes(26 * 1024 * 1024), "/home/me/shot one.png": bytes(500, 5) };
  const { app, named } = await openChat(w, { files });
  await app.waitFor("id:message-field");
  await app.dropFiles("id:messages", ["file:///home/me/notes.txt", "file:///home/me/big.bin", "file:///home/me/shot%20one.png", "file:///elsewhere/secret.txt", "https://example.com/a.png"]);
  await app.waitUntil(() => app.count("id:chip:file-1") + app.count("id:chip:file-2") + app.count("id:chip:file-3") + app.count("id:chip:file-4") === 4);
  expect(app.texts()).toContain("notes.txt");
  expect(app.texts()).toContain("2 KB");
  expect(app.texts()).toContain("shot one.png");
  expect(app.texts()).toContain("Too large, 25 MB at most");
  expect(app.texts()).toContain("secret.txt");
  expect(app.texts()).toContain("failed");
  expect(named("uploadFile").map((call) => call.args[2])).toEqual([{ name: "notes.txt" }, { name: "shot one.png" }]);

  const taskWorld = botWorld({ kind: "task", owner: "261217-aaaa", task: task("working") });
  const other = await openChat(taskWorld, { files });
  await other.app.waitFor("id:draft");
  await other.app.dropFiles("id:messages", ["file:///home/me/notes.txt"]);
  expect(other.app.shows("id:chips")).toBe(false);
  expect(other.named("uploadFile")).toHaveLength(0);
});

test("a picture pasted into the field is kept with a small picture of it; text pasted with it goes in", async () => {
  const w = botWorld();
  const { app, named } = await openChat(w);
  await app.waitFor("id:draft");
  await app.paste("id:draft", { text: "this one", files: ["fixtures/dot.png"] });
  await app.waitUntil(() => app.shows("id:chip:file-1") && app.texts().includes("70 B"));
  expect(app.texts()).toContain("dot.png");
  await app.waitFor("id:preview:file-1");
  expect(app.value("id:draft")).toBe("this one");
  expect(named("uploadFile").map((call) => [call.args[2], (call.args[1] as { blob: { size: number; type: string } }).blob])).toMatchObject([[{ name: "dot.png" }, { size: 70, type: "image/png" }]]);
});

test("while a reply runs and the field is empty the button is Stop; two presses make one stop, and then it is Send again", async () => {
  const w = world(chat());
  const { app, named } = await openChat(w);
  // A second press while the stop is asked for: from inside the answer.
  const seen = { stops: -1, stillStop: false };
  // The press that asks can be done before the answer's own press is: the test goes on only when the answer is made,
  // or its wait for Send runs beside that press.
  let answered = (): void => undefined;
  const answer = new Promise<void>((done) => (answered = done));
  w.answers["stopChat"] = async () => {
    await app.press("id:stop");
    seen.stops = named("stopChat").length;
    seen.stillStop = app.shows("id:stop");
    answered();
    return { value: { chat: "chat-task-aaaa", stopped: true } };
  };
  await app.waitFor("id:stop");
  expect(app.accessibility("id:stop")?.label).toBe("Stop");
  expect(app.shows("id:send")).toBe(false);
  // Text typed is a message to send, to wait for the reply: the button is Send.
  await app.type("id:draft", "and also");
  await app.waitFor("id:send");
  expect(app.shows("id:stop")).toBe(false);
  await app.clear("id:draft");
  await app.waitFor("id:stop");
  await app.press("id:stop");
  await answer;
  await app.waitFor("id:send");
  expect(seen).toEqual({ stops: 1, stillStop: true });
  expect(app.shows("id:stop")).toBe(false);
  expect(app.viewStyle("id:send")?.backgroundColor).toBe("#efeff3ff");
  expect(named("stopChat").map((call) => call.args)).toEqual([["chat-task-aaaa"]]);
});

test("the button is Stop while the stream brings the reply and Send when it is written; a stop that is refused says why and stays", async () => {
  const w = botWorld();
  w.answers["stopChat"] = () => ({ refusal: { status: 500, message: "the agent did not stop" } });
  const { app, push, named } = await openChat(w);
  await app.waitFor("id:send");
  await app.waitUntil(() => named("chatEvents").length === 1);
  await push(1, { type: "output", from: 0, text: "Reading the" });
  await app.waitFor("id:stop");
  await app.press("id:stop");
  await app.waitFor("text:the agent did not stop");
  expect(app.shows("id:stop")).toBe(true);
  await push(1, { type: "message", message: message("m2", "Reading the login form.") }, "6");
  await app.waitFor("id:send");
  expect(app.shows("id:stop")).toBe(false);
});

test("the files of a message show in it: a picture as a small one that opens and shrinks again, any other file by its name and size", async () => {
  const attachments = [
    { name: "narrow-window.png", type: "image/png", size: 70, picture: true },
    { name: "trace.zip", type: "application/zip", size: 3000 },
  ];
  const w = botWorld({ messages: [message("m2", "Here they are.", { from: "person", attachments }), message("m3", "Thanks.")] });
  w.answers["readMessageFile"] = () => ({ value: { bytes: DOT } });
  const { app, named } = await openChat(w);
  await app.waitFor("id:picture:m2:0");
  expect(named("readMessageFile").map((call) => call.args)).toEqual([["chat-task-aaaa", "m2", "0"]]);
  expect(app.accessibility("id:picture:m2:0")).toMatchObject({ label: "narrow-window.png", expanded: false });
  expect(app.layout("id:picture:m2:0")).toMatchObject({ width: 162, height: 98 });
  expect(app.shows("id:file:m2:1")).toBe(true);
  expect(app.texts()).toContain("trace.zip");
  expect(app.texts()).toContain("3 KB");
  await app.press("id:picture:m2:0");
  await app.waitUntil(() => app.accessibility("id:picture:m2:0")?.expanded === true);
  await app.press("id:picture:m2:0");
  await app.waitUntil(() => app.accessibility("id:picture:m2:0")?.expanded === false);
  expect(app.layout("id:picture:m2:0")).toMatchObject({ width: 162, height: 98 });
  // The server's bytes were read once.
  expect(named("readMessageFile")).toHaveLength(1);
});

test("a picture that cannot be read stays a file with its name and size", async () => {
  const attachments = [{ name: "gone.png", type: "image/png", size: 2048, picture: true }];
  const w = botWorld({ messages: [message("m2", "Look.", { from: "person", attachments }), message("m3", "Thanks.")] });
  w.answers["readMessageFile"] = () => ({ refusal: { status: 404, message: "no such file" } });
  const { app } = await openChat(w);
  await app.waitFor("id:file:m2:0");
  expect(app.texts()).toContain("gone.png");
  expect(app.texts()).toContain("2 KB");
  expect(app.shows("id:picture:m2:0")).toBe(false);
});

test("the field is the board's: the add button 32px, a chip 40px high with a 28px picture and a 24px Remove, the model's name after the add button", async () => {
  const w = botWorld({ model: "anthropic/opus" });
  const { app } = await openChat(w);
  app.onPick(() => [{ name: "narrow-window.png", type: "image/png", data: bytes(482 * 1024) }]);
  await app.waitFor("id:add-file");
  expect(app.layout("id:add-file")).toMatchObject({ width: 32, height: 32 });
  expect(app.viewStyle("id:add-file")?.cornerRadii).toEqual([9999, 9999, 9999, 9999]);
  await app.press("id:add-file");
  await app.waitUntil(() => app.texts().includes("482 KB"));
  expect(app.layout("id:chip:file-1")?.height).toBe(40);
  expect(app.layout("id:remove:file-1")).toMatchObject({ width: 24, height: 24 });
  expect(app.viewStyle("id:chip:file-1")?.cornerRadii).toEqual([12, 12, 12, 12]);
  // 6 before the picture and 4 after Remove; the edge is a ring inside, which adds nothing to them.
  const held = boxOf(app, "id:chip:file-1");
  const fileName = boxOf(app, "id:chip-name:file-1");
  const remove = boxOf(app, "id:remove:file-1");
  // 6, the picture of 28 and 8, then the name.
  expect(fileName.x - held.x).toBe(6 + 28 + 8);
  expect(held.x + held.width - (remove.x + remove.width)).toBe(4);
  expect(String(JSON.stringify(app.viewStyle("id:chip:file-1")?.boxShadow))).toContain("inset");
  expect(app.viewStyle("id:chip:file-1")?.borderWidths).toBeUndefined();
  const chip = app.layout("id:chip:file-1");
  const input = app.layout("id:draft");
  expect(chip !== null && input !== null && chip.y + chip.height <= input.y).toBe(true);
  const add = app.layout("id:add-file");
  const name = app.layout("id:model-name");
  expect(add !== null && name !== null && add.x + add.width <= name.x).toBe(true);
});

test("a picture of a message is read once: the page opened again, or the row drawn again, shows it without reading it again", async () => {
  const attachments = [{ name: "narrow-window.png", type: "image/png", size: 70, picture: true }];
  const w = botWorld({ messages: [message("m2", "Here.", { from: "person", attachments }), message("m3", "Thanks.")] });
  w.answers["readMessageFile"] = () => ({ value: { bytes: DOT } });
  const { app, named } = await openChat(w);
  await app.waitFor("id:picture:m2:0");
  await app.host.send("leave", null);
  await app.waitFor("id:picture:m2:0", { state: "gone" });
  await app.host.send("return", null);
  await app.waitFor("id:picture:m2:0");
  expect(named("readMessageFile")).toHaveLength(1);
});

// --- waiting messages, the menu on the model's name, and "/" in a bot's chat -----------------------------------------

const person = (id: string, text: string, extra: Record<string, unknown> = {}) => message(id, text, { from: "person", ...extra });

/** A bot's chat on a server that tells of waiting messages: two wait. */
function waitingWorld(extra: Record<string, unknown> = {}): World {
  return botWorld({ waiting: [person("w1", "Also show the picture at half size on a narrow window."), person("w2", "And keep the alt text.")], ...extra });
}

const SETTINGS = {
  model: { value: "anthropic/opus", isDefault: true },
  effort: { isDefault: true },
  access: { value: "plan", isDefault: true },
  options: { models: ["anthropic/opus", "anthropic/sonnet"], typed: false, efforts: ["low", "high"], access: ["plan", "edits", "full"] },
};

/** A bot's chat on a server that has the menu. */
function menuWorld(extra: Record<string, unknown> = {}, settings: Record<string, unknown> = SETTINGS): World {
  return botWorld({ model: "anthropic/opus", context: { used: 38, window: 100 }, settings, ...extra });
}

test("the messages that wait show above the field in their order with the line that counts them, and the events follow them", async () => {
  const w = waitingWorld();
  const { app, named, push } = await openChat(w);
  await app.waitFor("id:waiting:w1");
  expect(named("chatEvents")[0]?.args).toEqual(["chat-task-aaaa", "5", { include: "waiting" }]);
  expect(app.texts()).toContain("2 queued");
  expect(app.texts()).toContain("Sent when this reply ends");
  expect(app.texts()).toContain("Also show the picture at half size on a narrow window.");
  const first = app.layout("id:waiting:w1");
  const second = app.layout("id:waiting:w2");
  const field = app.layout("id:message-field");
  expect(first !== null && second !== null && field !== null && first.y < second.y && second.y + second.height <= field.y).toBe(true);
  expect(app.accessibility("id:edit:w2")?.label).toBe("Edit, And keep the alt text.");
  expect(app.accessibility("id:withdraw:w2")?.label).toBe("Withdraw, And keep the alt text.");
  expect(app.accessibility("id:send-now:w2")?.label).toBe("Send, And keep the alt text.");

  // Another client adds one, changes one and withdraws one.
  await push(1, { type: "waiting", message: person("w3", "A third.") }, "6");
  await app.waitFor("id:waiting:w3");
  expect(app.texts()).toContain("3 queued");
  await push(1, { type: "waiting-edit", message: "w3", text: "A third, changed." }, "7");
  await app.waitFor("text:A third, changed.");
  await push(1, { type: "waiting-end", message: "w1", reason: "withdrawn" }, "8");
  await app.waitFor("id:waiting:w1", { state: "gone" });
  expect(app.texts()).toContain("2 queued");
  // One that was sent comes as a message too: it leaves the strip and joins the chat.
  await push(1, { type: "waiting-end", message: "w2", reason: "sent" }, "9");
  await push(1, { type: "message", message: person("w2", "And keep the alt text.") }, "10");
  await app.waitFor("id:message:w2");
  expect(app.shows("id:waiting:w2")).toBe(false);
  expect(app.count("id:message:w2")).toBe(1);
  await push(1, { type: "waiting-end", message: "w3", reason: "withdrawn" }, "11");
  await app.waitFor("id:waiting", { state: "gone" });
});

test("a message sent while a reply runs waits: the answer's message shows above the field and the field is empty", async () => {
  const w = botWorld({ waiting: [] });
  w.answers["sendMessage"] = () => ({ value: { chat: "chat-task-aaaa", delivered: false, waiting: person("w9", "Then do the second part.") } });
  const { app } = await openChat(w);
  await app.waitFor("id:draft");
  await app.type("id:draft", "Then do the second part.");
  await app.press("id:send");
  await app.waitFor("id:waiting:w9");
  expect(app.texts()).toContain("1 queued");
  expect(app.value("id:draft")).toBe("");
  expect(app.shows("id:message:w9")).toBe(false);
});

test("Withdraw takes a waiting message back; a refusal says why and leaves the line", async () => {
  const w = waitingWorld();
  w.answers["withdrawWaiting"] = (args) => (args[1] === "w2" ? { refusal: { status: 409, message: "the message was sent" } } : { value: person("w1", "x") });
  const { app, named } = await openChat(w);
  await app.waitFor("id:withdraw:w1");
  await app.press("id:withdraw:w1");
  await app.waitFor("id:waiting:w1", { state: "gone" });
  expect(named("withdrawWaiting").map((call) => call.args)).toEqual([["chat-task-aaaa", "w1"]]);
  await app.press("id:withdraw:w2");
  await app.waitFor("text:the message was sent");
  expect(app.shows("id:waiting:w2")).toBe(true);
});

test("Send sends a waiting message now: it joins the chat; where the agent cannot take it, it stays", async () => {
  const w = waitingWorld();
  w.answers["sendWaiting"] = (args) =>
    args[1] === "w1"
      ? { value: { chat: "chat-task-aaaa", sent: true, message: person("w1", "Also show the picture at half size on a narrow window.") } }
      : { value: { chat: "chat-task-aaaa", sent: false, message: person("w2", "And keep the alt text.") } };
  const { app, named } = await openChat(w);
  await app.waitFor("id:send-now:w1");
  await app.press("id:send-now:w1");
  await app.waitFor("id:message:w1");
  expect(app.shows("id:waiting:w1")).toBe(false);
  await app.press("id:send-now:w2");
  await app.waitUntil(() => named("sendWaiting").length === 2);
  expect(app.shows("id:waiting:w2")).toBe(true);
  expect(app.shows("id:message:w2")).toBe(false);
  expect(named("sendWaiting").map((call) => call.args)).toEqual([
    ["chat-task-aaaa", "w1"],
    ["chat-task-aaaa", "w2"],
  ]);
});

test("Edit turns the line into a field: Return saves the new text, Esc leaves it as it was, a refusal keeps the field, nothing empty is saved", async () => {
  const w = waitingWorld();
  w.answers["changeWaiting"] = (args) => {
    const text = (args[2] as { text: string }).text;
    return text === "refused" ? { refusal: { status: 409, message: "the message was sent" } } : { value: person("w2", text) };
  };
  const { app, named } = await openChat(w);
  await app.waitFor("id:edit:w2");
  await app.press("id:edit:w2");
  await app.waitFor("id:waiting-edit:w2");
  expect(app.value("id:waiting-edit:w2")).toBe("And keep the alt text.");
  // Esc: no request, the line as it was.
  await app.keyboard.press("escape");
  await app.waitFor("id:waiting-edit:w2", { state: "gone" });
  expect(named("changeWaiting")).toHaveLength(0);
  expect(app.texts()).toContain("And keep the alt text.");
  // Nothing empty is saved.
  await app.press("id:edit:w2");
  await app.waitFor("id:waiting-edit:w2");
  const kept = app.value("id:waiting-edit:w2") ?? "";
  for (let at = 0; at < kept.length; at += 1) await app.keyboard.press("backspace");
  await app.waitUntil(() => app.accessibility("id:save:w2")?.disabled === true);
  await app.submit("id:waiting-edit:w2");
  expect(named("changeWaiting")).toHaveLength(0);
  // A refusal keeps the field and its text.
  await app.type("id:waiting-edit:w2", "refused");
  await app.press("id:save:w2");
  await app.waitFor("text:the message was sent");
  expect(app.shows("id:waiting-edit:w2")).toBe(true);
  // Return saves.
  await app.press("id:cancel:w2");
  await app.press("id:edit:w2");
  await app.waitFor("id:waiting-edit:w2");
  await app.type("id:waiting-edit:w2", " And the caption.");
  await app.submit("id:waiting-edit:w2");
  await app.waitFor("text:And keep the alt text. And the caption.");
  expect(app.shows("id:waiting-edit:w2")).toBe(false);
  expect(named("changeWaiting").map((call) => call.args).at(-1)).toEqual(["chat-task-aaaa", "w2", { text: "And keep the alt text. And the caption." }]);
});

test("Chinese typed into the field of a waiting message is saved once it is committed, never while an input method composes", async () => {
  const w = waitingWorld();
  w.answers["changeWaiting"] = (args) => ({ value: person("w2", (args[2] as { text: string }).text) });
  const { app, named } = await openChat(w);
  await app.waitFor("id:edit:w2");
  await app.press("id:edit:w2");
  await app.waitFor("id:waiting-edit:w2");
  await app.type("id:waiting-edit:w2", " 你");
  await app.compose("id:waiting-edit:w2", "hao");
  await app.press("id:save:w2");
  expect(named("changeWaiting")).toEqual([]);
  await app.keyboard.press("enter");
  expect(named("changeWaiting")).toEqual([]);
  expect(app.shows("id:waiting-edit:w2")).toBe(true);
  await app.compose("id:waiting-edit:w2", "");
  await app.clear("id:waiting-edit:w2");
  await app.type("id:waiting-edit:w2", "你好");
  await app.submit("id:waiting-edit:w2");
  await app.waitFor("id:waiting-edit:w2", { state: "gone" });
  expect(named("changeWaiting").map((call) => call.args)).toEqual([["chat-task-aaaa", "w2", { text: "你好" }]]);
});

test("the line being edited goes when another client withdraws that message", async () => {
  const w = waitingWorld();
  const { app, push } = await openChat(w);
  await app.waitFor("id:edit:w1");
  await app.press("id:edit:w1");
  await app.waitFor("id:waiting-edit:w1");
  await push(1, { type: "waiting-end", message: "w1", reason: "withdrawn" }, "6");
  await app.waitFor("id:waiting-edit:w1", { state: "gone" });
  expect(app.shows("id:waiting:w2")).toBe(true);
});

test("an older server that tells nothing of waiting messages: no strip, no menu, and the stream is asked for nothing more", async () => {
  const w = botWorld();
  const { app, named } = await openChat(w);
  await app.waitFor("id:draft");
  await app.waitUntil(() => named("chatEvents").length === 1);
  expect(named("chatEvents")[0]?.args).toEqual(["chat-task-aaaa", "5", null]);
  expect(app.shows("id:waiting")).toBe(false);
  expect(app.shows("id:model-menu")).toBe(false);
});

test("the model's name opens a menu with the model, effort and access in force and the context used", async () => {
  const w = menuWorld();
  const { app } = await openChat(w);
  await app.waitFor("id:model-menu");
  expect(app.texts()).toContain("opus");
  expect(app.accessibility("id:model-menu")?.label).toBe("Model, opus");
  // Closed, the name has no fill; open, it keeps the fill (board Composer, state 5).
  expect(app.viewStyle("id:model-menu")?.backgroundColor ?? "#00000000").not.toBe("#efeff3ff");
  await app.press("id:model-menu");
  await app.waitFor("id:menu:model");
  expect(app.viewStyle("id:model-menu")?.backgroundColor).toBe("#efeff3ff");
  // "Context used" and the percentage stand as two columns: the name takes the width, the value is at the right end.
  expect(app.accessibility("id:menu-context")?.label).toBe("Context used: 38%");
  expect(app.texts()).toContain("Context used");
  expect(app.texts()).toContain("38%");
  const column = app.layout("id:menu-context-name");
  const value = app.layout("id:menu-context-value");
  const row = app.layout("id:menu-context");
  expect(column !== null && value !== null && row !== null).toBe(true);
  if (column !== null && value !== null && row !== null) {
    expect(Math.abs(column.y - value.y)).toBeLessThan(3);
    expect(column.x + column.width).toBeLessThanOrEqual(value.x);
    // The name takes what is left; the value is only as wide as its text.
    expect(value.width).toBeLessThan(row.width / 4);
    // The value ends where the row's padding (10px) does.
    expect(Math.abs(row.x + row.width - 10 - (value.x + value.width))).toBeLessThan(2);
    // 8 above the words (under the row's 1px line) and 4 below them.
    expect(column.y - row.y).toBe(1 + 8);
    expect(row.y + row.height - (column.y + column.height)).toBe(4);
  }
  expect(app.shows("id:menu:effort")).toBe(true);
  expect(app.shows("id:menu:access")).toBe(true);
  expect(app.texts()).toContain("Default");
  expect(app.texts()).toContain("Ask first");
});

test("a choice of the menu is sent for this chat and shows as the server says it runs; Default puts the bot's own back", async () => {
  const w = menuWorld();
  let made: Record<string, unknown> = SETTINGS;
  w.answers["changeChatSettings"] = (args) => {
    const body = args[1] as Record<string, string | null>;
    if (body["effort"] === "high") made = { ...SETTINGS, effort: { value: "high", isDefault: false } };
    else if (body["effort"] === null) made = SETTINGS;
    return { value: made };
  };
  const { app, named } = await openChat(w);
  await app.waitFor("id:model-menu");
  await app.press("id:model-menu");
  await app.waitFor("id:menu:effort");
  await app.press("id:menu:effort");
  await app.waitFor("id:choice:effort:high");
  await app.press("id:choice:effort:high");
  await app.waitUntil(() => named("changeChatSettings").length === 1);
  expect(named("changeChatSettings").map((call) => call.args)).toEqual([["chat-task-aaaa", { effort: "high" }]]);
  await app.press("id:model-menu");
  await app.waitFor("id:menu-value:effort");
  expect(app.texts()).toContain("high");
  await app.press("id:menu:effort");
  await app.waitFor("id:choice:effort:default");
  expect(app.accessibility("id:choice:effort:high")?.checked).toBe("true");
  await app.press("id:choice:effort:default");
  await app.waitUntil(() => named("changeChatSettings").length === 2);
  expect(named("changeChatSettings")[1]?.args).toEqual(["chat-task-aaaa", { effort: null }]);
});

const AGENT_SETTINGS = {
  ...SETTINGS,
  agent: { value: "claude", isDefault: true },
  options: {
    ...SETTINGS.options,
    botAccess: "edits",
    agents: [
      { name: "claude", access: ["plan", "edits", "full"], choosable: true },
      { name: "pi", access: ["plan", "edits", "full"], choosable: true },
      { name: "codex", access: ["full"], choosable: false },
      { name: "agy", access: ["plan", "full"], choosable: false },
    ],
  },
};

test("Agent is the first list, above Model, with the marks; an agent that cannot carry the access is dimmed with why, and a choice shows at once", async () => {
  const w = menuWorld({}, AGENT_SETTINGS);
  w.answers["changeChatSettings"] = () => ({
    value: { ...AGENT_SETTINGS, agent: { value: "pi", isDefault: false }, model: { isDefault: true } },
  });
  const { app, named } = await openChat(w);
  await app.waitFor("id:model-menu");
  await app.press("id:model-menu");
  await app.waitFor("id:menu:agent");
  expect(app.layout("id:menu:agent")?.y ?? 0).toBeLessThan(app.layout("id:menu:model")?.y ?? 0);
  expect(app.shows("id:agent-mark:claude")).toBe(true);
  await app.press("id:menu:agent");
  await app.waitFor("id:choice:agent:codex");
  expect(app.shows("id:agent-mark:pi")).toBe(true);
  expect(app.accessibility("id:choice:agent:codex")?.disabled).toBe(true);
  expect(app.texts()).toContain("codex works only with full access.");
  expect(app.texts()).toContain('agy does not support this bot\'s access, "Edit its folder".');
  await app.press("id:choice:agent:pi");
  await app.waitUntil(() => named("changeChatSettings").length === 1);
  expect(named("changeChatSettings")[0]?.args).toEqual(["chat-task-aaaa", { agent: "pi" }]);
  // The earlier agent's model is not said of the new one.
  await app.waitUntil(() => app.accessibility("id:model-menu")?.label === "Model, Model");
  await app.press("id:model-menu");
  await app.waitFor("id:menu-value:agent");
  expect(app.texts()).toContain("pi");
});

test("a message refused for an agent this computer does not have says so in the app's words", async () => {
  const w = menuWorld({}, AGENT_SETTINGS);
  w.answers["sendMessage"] = () => ({ refusal: { status: 409, message: 'this server does not run an agent named "codex"', field: "agent" } });
  const { app } = await openChat(w);
  await app.waitFor("id:draft");
  await app.type("id:draft", "hello");
  await app.press("id:send");
  await app.waitFor("text:codex is not installed on this computer.");
  expect(app.value("id:draft")).toBe("hello");
});

test("access has the three levels in the words of the bot's settings; what the agent cannot carry is dimmed and not chosen", async () => {
  const w = menuWorld({}, { ...SETTINGS, options: { ...SETTINGS.options, access: ["plan", "edits"] } });
  const { app, named } = await openChat(w);
  await app.waitFor("id:model-menu");
  await app.press("id:model-menu");
  await app.waitFor("id:menu:access");
  await app.press("id:menu:access");
  await app.waitFor("id:choice:access:full");
  expect(app.texts()).toContain("Edit its folder");
  expect(app.texts()).toContain("Full access");
  expect(app.accessibility("id:choice:access:full")?.disabled).toBe(true);
  expect(app.accessibility("id:choice:access:edits")?.disabled).toBe(false);
  // The bot's own is in force: Default is the one marked, and the row above says which level it is.
  expect(app.accessibility("id:choice:access:default")?.checked).toBe("true");
  expect(app.accessibility("id:choice:access:plan")?.checked).toBe("false");
  expect(app.texts()).toContain("Ask first");
  await app.press("id:choice:access:full").catch(() => undefined);
  expect(named("changeChatSettings")).toHaveLength(0);
});

test("a choice the server refuses says why and the menu still shows what runs", async () => {
  const w = menuWorld();
  w.answers["changeChatSettings"] = () => ({ refusal: { status: 409, message: "claude cannot carry full access here" } });
  const { app } = await openChat(w);
  await app.waitFor("id:model-menu");
  await app.press("id:model-menu");
  await app.waitFor("id:menu:access");
  await app.press("id:menu:access");
  await app.waitFor("id:choice:access:full");
  await app.press("id:choice:access:full");
  await app.waitFor("text:claude cannot carry full access here");
  expect(app.accessibility("id:model-menu")?.label).toBe("Model, opus");
});

test("an agent that lists no models and takes no efforts has only access in the menu", async () => {
  const w = menuWorld({}, { ...SETTINGS, options: { models: [], typed: true, efforts: [], access: ["full"] } });
  const { app } = await openChat(w);
  await app.waitFor("id:model-menu");
  await app.press("id:model-menu");
  await app.waitFor("id:menu:access");
  expect(app.shows("id:menu:model")).toBe(false);
  expect(app.shows("id:menu:effort")).toBe(false);
});

test("the slash at the start of the line lists /model, /effort, /new and /reflect only, with the keys; text that follows narrows the list", async () => {
  const w = menuWorld();
  const { app } = await openChat(w);
  await app.waitFor("id:draft");
  expect(app.shows("id:commands")).toBe(false);
  await app.type("id:draft", "/");
  await app.waitFor("id:commands");
  expect(app.shows("id:command:/model")).toBe(true);
  expect(app.shows("id:command:/effort")).toBe(true);
  expect(app.shows("id:command:/reflect")).toBe(true);
  expect(app.shows("id:command:/new")).toBe(true);
  expect(app.shows("id:command:/review")).toBe(false);
  expect(app.shows("text:/retry")).toBe(false);
  expect(app.shows("text:/status")).toBe(false);
  expect(app.accessibility("id:commands")?.label).toBe("Commands");
  expect(app.texts()).toContain("Choose the model");
  expect(app.texts()).toContain("Choose the effort");
  expect(app.texts()).toContain("New topic");
  expect(app.texts()).toContain("Read the recent chats and propose what to remember.");
  expect(app.texts()).not.toContain("Start a new chat");
  expect(app.texts()).toContain("↑↓ Select");
  // The keys under the list stand 12 apart.
  const first = app.layout("id:commands >> text:↑↓ Select");
  const second = app.layout("id:commands >> text:↵ Confirm");
  if (first === null || second === null) throw new Error("no layout");
  expect(second.x - (first.x + first.width)).toBe(12);
  expect(app.texts()).toContain("↵ Confirm");
  expect(app.texts()).toContain("Esc Close");
  expect(app.accessibility("id:command:/model")?.selected).toBe(true);
  await app.type("id:draft", "ne");
  await app.waitFor("id:command:/model", { state: "gone" });
  expect(app.shows("id:command:/new")).toBe(true);
  // Not at the start of the line: no list.
  await app.type("id:draft", "w now");
  await app.waitFor("id:commands", { state: "gone" });
});

test("the arrows move the mark and Return confirms it: /effort opens the menu at the efforts; Esc puts the list away and keeps the text", async () => {
  const w = menuWorld();
  const { app } = await openChat(w);
  await app.waitFor("id:draft");
  await app.type("id:draft", "/");
  await app.waitFor("id:commands");
  await app.keyboard.press("down");
  await app.waitUntil(() => app.accessibility("id:command:/effort")?.selected === true);
  await app.keyboard.press("up");
  await app.waitUntil(() => app.accessibility("id:command:/model")?.selected === true);
  await app.keyboard.press("up");
  await app.waitUntil(() => app.accessibility("id:command:/usage")?.selected === true);
  await app.keyboard.press("down");
  await app.keyboard.press("down");
  await app.waitUntil(() => app.accessibility("id:command:/effort")?.selected === true);
  await app.keyboard.press("escape");
  await app.waitFor("id:commands", { state: "gone" });
  expect(app.value("id:draft")).toBe("/");
  await app.type("id:draft", "e");
  await app.waitFor("id:commands");
  await app.submit("id:draft");
  await app.waitFor("id:choice:effort:high");
  expect(app.value("id:draft")).toBe("");
});

test("/model opens the menu at the models", async () => {
  const w = menuWorld();
  const { app } = await openChat(w);
  await app.waitFor("id:draft");
  await app.type("id:draft", "/mod");
  await app.waitFor("id:command:/model");
  await app.submit("id:draft");
  await app.waitFor("id:choice:model:anthropic/sonnet");
  expect(app.shows("id:choice:effort:high")).toBe(false);
});

test("/new makes a new topic of the bot and opens it: the chat itself starts no new session", async () => {
  const w = menuWorld();
  w.answers["makeTopic"] = () => ({ value: { chat: "bot-scout.topic-1", bot: "scout", lastAt: 1, fromTelegram: false, closed: false } });
  const { app, named } = await openChat(w);
  await app.waitFor("id:draft");
  await app.type("id:draft", "/new");
  await app.waitFor("id:command:/new");
  await app.submit("id:draft");
  await app.waitUntil(() => w.routes.length === 1);
  expect(named("makeTopic").map((call) => call.args[0])).toEqual(["scout"]);
  expect(w.routes).toEqual([{ page: "topic", bot: "scout", name: "scout", chat: "bot-scout.topic-1" }]);
  expect(app.value("id:draft")).toBe("");
  expect(app.shows("id:session-begins")).toBe(false);
  expect(named("sendMessage")).toHaveLength(0);
});

test("a chat that is told a new session begins on the next message shows the line when it is opened", async () => {
  const w = menuWorld({ newSession: true });
  const { app } = await openChat(w);
  await app.waitFor("id:session-begins");
});

test("/new that is refused says why and opens nothing", async () => {
  const w = menuWorld();
  w.answers["makeTopic"] = () => ({ refusal: { status: 404, message: "there is no bot \"scout\"" } });
  const { app } = await openChat(w);
  await app.waitFor("id:draft");
  await app.type("id:draft", "/new");
  await app.waitFor("id:command:/new");
  await app.submit("id:draft");
  await app.waitFor('text:there is no bot "scout"');
  expect(w.routes).toEqual([]);
  expect(app.shows("id:session-begins")).toBe(false);
});

test("/reflect starts reflecting on the bot and sends nothing; a refusal says why", async () => {
  const w = menuWorld();
  w.answers["startReview"] = () => ({ value: { started: true } });
  const { app, named } = await openChat(w);
  await app.waitFor("id:draft");
  await app.type("id:draft", "/refl");
  await app.waitFor("id:command:/reflect");
  await app.submit("id:draft");
  await app.waitUntil(() => named("startReview").length === 1);
  expect(named("startReview").map((call) => call.args[0])).toEqual(["scout"]);
  expect(app.value("id:draft")).toBe("");
  expect(named("sendMessage")).toHaveLength(0);
  w.answers["startReview"] = () => ({ refusal: { status: 409, message: "Bots cannot reflect on this server." } });
  await app.type("id:draft", "/reflect");
  await app.waitFor("id:command:/reflect");
  await app.submit("id:draft");
  await app.waitFor("text:Bots cannot reflect on this server.");
});

test("/review is no command: it sends the line as text and starts nothing", async () => {
  const w = menuWorld();
  w.answers["sendMessage"] = () => ({ value: { chat: "chat-task-aaaa", delivered: true, message: person("m-review", "/review") } });
  const { app, named } = await openChat(w);
  await app.waitFor("id:draft");
  await app.type("id:draft", "/review");
  expect(app.shows("id:commands")).toBe(false);
  await app.submit("id:draft");
  await app.waitFor("id:message:m-review");
  expect(named("sendMessage").map((call) => call.args)).toEqual([["chat-task-aaaa", { text: "/review" }]]);
  expect(named("startReview")).toHaveLength(0);
  expect(named("makeTopic")).toHaveLength(0);
});

test("text that starts with a slash and is no command is sent as text", async () => {
  const w = menuWorld();
  w.answers["sendMessage"] = () => ({ value: { chat: "chat-task-aaaa", delivered: true, message: person("m-slash", "/usr/bin is where it lives") } });
  const { app, named } = await openChat(w);
  await app.waitFor("id:draft");
  await app.type("id:draft", "/usr/bin is where it lives");
  expect(app.shows("id:commands")).toBe(false);
  await app.submit("id:draft");
  await app.waitFor("id:message:m-slash");
  expect(named("sendMessage").map((call) => call.args)).toEqual([["chat-task-aaaa", { text: "/usr/bin is where it lives" }]]);
  expect(named("makeTopic")).toHaveLength(0);
  // A name that no command starts is text too.
  await app.type("id:draft", "/zzz");
  expect(app.shows("id:commands")).toBe(false);
  await app.submit("id:draft");
  await app.waitUntil(() => named("sendMessage").length === 2);
  expect(named("sendMessage")[1]?.args).toEqual(["chat-task-aaaa", { text: "/zzz" }]);
});

test("on an older server the slash lists nothing and Return sends the text", async () => {
  const w = botWorld();
  w.answers["sendMessage"] = () => ({ value: { chat: "chat-task-aaaa", delivered: true, message: person("m-old", "/new") } });
  const { app, named } = await openChat(w);
  await app.waitFor("id:draft");
  await app.type("id:draft", "/new");
  expect(app.shows("id:commands")).toBe(false);
  await app.submit("id:draft");
  await app.waitFor("id:message:m-old");
  expect(named("sendMessage").map((call) => call.args)).toEqual([["chat-task-aaaa", { text: "/new" }]]);
  expect(named("makeTopic")).toHaveLength(0);
});

test("the body of a picture that breaks after the answer came leaves a file with its name, like a refused request", async () => {
  const attachments = [{ name: "broken.png", type: "image/png", size: 2048, picture: true }];
  const w = botWorld({ messages: [message("m2", "Look.", { from: "person", attachments }), message("m3", "Thanks.")] });
  w.answers["readMessageFile"] = () => ({ value: { breaks: true } });
  const { app, named } = await openChat(w);
  await app.waitFor("id:file:m2:0");
  await app.waitUntil(() => named("readMessageFile").length === 1);
  expect(app.shows("id:picture:m2:0")).toBe(false);
  expect(app.texts()).toContain("broken.png");
  expect(app.texts()).toContain("2 KB");
});

test("the strip, the model's name and the list of commands are the board's sizes", async () => {
  const w = waitingWorld({ model: "anthropic/opus", settings: SETTINGS });
  const { app } = await openChat(w);
  await app.waitFor("id:waiting:w1");
  expect(app.layout("id:waiting:w1")?.height).toBe(36);
  expect(app.layout("id:edit:w1")?.height).toBe(26);
  expect(app.layout("id:withdraw:w1")?.height).toBe(26);
  const strip = app.layout("id:waiting");
  const field = app.layout("id:message-field");
  expect(strip !== null && field !== null && strip.x - field.x).toBe(12);
  expect(strip !== null && field !== null && field.width - strip.width).toBe(24);
  const count = boxOf(app, "id:waiting-count");
  expect(count.x - boxOf(app, "id:waiting").x).toBe(2 + 12);
  // A waiting message stands 16 in (the board), 4 further than the line that counts them.
  expect(boxOf(app, "id:waiting-text:w1").x - boxOf(app, "id:waiting").x).toBe(2 + 16);
  expect(app.layout("id:model-menu")?.height).toBe(28);
  await app.type("id:draft", "/");
  await app.waitFor("id:commands");
  expect(app.layout("id:commands")?.width).toBe(360);
  expect(app.layout("id:command:/model")?.height).toBe(34);
  const list = app.layout("id:commands");
  expect(list !== null && field !== null && list.y + list.height <= field.y).toBe(true);
});

test("a chain's strip is made once while it stands: scroll steps and the events of the task make no new one, and the chat's list is not made again", async () => {
  const messages = Array.from({ length: 30 }, (_, index) => message(`m${index + 1}`, `Message ${index + 1}: a long chat page.`, { from: index % 2 === 0 ? "person" : "agent", time: 1_000_000 + index * 60_000 }));
  const progress: LinkProgress[] = [
    { kind: "code", doer: "agent", state: "passed", runs: 1, failures: 0, sentBack: 0 },
    { kind: "check", doer: "exec", state: "passed", runs: 1, failures: 0, sentBack: 0 },
  ];
  const running = task("working", { step: "check", title: "Fix the login page", progress });
  const w = world(chat({ kind: "task", owner: "t9", task: running, messages }));
  w.answers["readTask"] = () => ({
    value: taskDetail(running, { chain: [
        { kind: "code", doer: "agent", changes: true, reviews: false },
        { kind: "check", doer: "exec", changes: false, reviews: false, commands: ["bun test"] },
      ], links: [
        { number: 1, kind: "code", state: "passed", startedAt: 0, endedAt: 1_000, commit: "c" },
        { number: 2, kind: "check", state: "passed", startedAt: 1_000, endedAt: 1_500 },
      ] }),
  });
  const { app, push } = await openChat(w, { width: 1000, height: 600, time: 2_000 });
  await app.waitFor("id:message:m30");
  await app.waitFor("id:link-strip");
  const first = await built(app, w);
  expect(first["strip"]).toBe(1);
  for (let step = 0; step < 4; step += 1) await app.scroll("id:messages", -30);
  await push(1, { type: "task", task: { ...running, updatedAt: 2 } }, "2");
  await push(1, { type: "task", task: { ...running, updatedAt: 3 } }, "3");
  for (let step = 0; step < 4; step += 1) await app.scroll("id:messages", 30);
  expect(app.shows("id:link-strip")).toBe(true);
  const later = await built(app, w);
  expect(later["strip"]).toBe(first["strip"]);
  expect(later["list"]).toBe(first["list"]);
  // The chain says it all in the strip: not the four bars, nor the state word, in the toolbar.
  expect(app.shows("id:toolbar-state")).toBe(false);
  expect(app.shows("id:toolbar >> id:steps:t9")).toBe(false);
  // The chain's steps are a block of the header: 24 under the state line, as the facts of a task are.
  await toTop(app);
  await app.waitUntil(() => app.layout("id:chain")?.clipped === false);
  const stateLine = boxOf(app, "id:state-line:t9");
  expect(boxOf(app, "id:chain").y - (stateLine.y + stateLine.height)).toBe(24);
});

test("a bot's chat and a project's own chat have no strip of steps, at the end of a long chat or anywhere in it", async () => {
  const messages = Array.from({ length: 30 }, (_, index) => message(`m${index + 1}`, `Message ${index + 1}: a long chat page.`, { from: index % 2 === 0 ? "person" : "agent", time: 1_000_000 + index * 60_000 }));
  for (const kind of ["bot", "project"] as const) {
    const { app } = await openChat(world(chat({ kind, owner: kind === "bot" ? "scout" : "p1", messages })), { width: 1000, height: 600 });
    await app.waitFor("id:message:m30");
    expect(app.shows("id:link-strip")).toBe(false);
    await app.scroll("id:messages", -400);
    expect(app.shows("id:link-strip")).toBe(false);
    await toTop(app);
    expect([kind, app.shows("id:link-strip"), app.shows("id:links")]).toEqual([kind, false, false]);
  }
});

const LONG_MODELS = Array.from({ length: 300 }, (_, at) => `provider/model-${String(at).padStart(3, "0")}`);

test("a long list of models scrolls in the menu at its greatest height and keeps the agent's order", async () => {
  const w = menuWorld({}, { ...SETTINGS, model: { value: "provider/model-250", isDefault: false }, options: { models: LONG_MODELS, typed: false, efforts: ["low"], access: ["plan", "edits", "full"] } });
  const { app } = await openChat(w);
  await app.waitFor("id:model-menu");
  await app.press("id:model-menu");
  await app.press("id:menu:model");
  await app.waitFor("id:choice:model:default");
  const view = (id: string) => app.layout(`id:choice:model:${id}`);
  // Without a search the chosen model stands first in its group (the brief of the model list), the others in the
  // agent's order after it: Default, model-250 and then model-000 are in view, the end of the list is further down.
  expect(view("default")?.clipped).toBe(false);
  expect(view("provider/model-250")?.clipped).toBe(false);
  expect(view("provider/model-000")?.clipped).toBe(false);
  expect(view("provider/model-299")?.clipped).toBe(true);
  expect(view("provider/model-250")?.y).toBeLessThan(view("provider/model-000")?.y ?? 0);
  expect(view("provider/model-000")?.y).toBeLessThan(view("provider/model-001")?.y ?? 0);
  expect(view("provider/model-001")?.y).toBeLessThan(view("provider/model-002")?.y ?? 0);
  expect(app.accessibility("id:choice:model:provider/model-250")?.checked).toBe("true");
  // The rows in view fill no more than the greatest height, 320px.
  const shown = ["default", LONG_MODELS[250] ?? "", ...LONG_MODELS.slice(0, 14)].map(view).filter((box) => box !== null && box.clipped === false);
  const top = shown[0];
  const bottom = shown[shown.length - 1];
  expect((bottom?.y ?? 0) + (bottom?.height ?? 0) - (top?.y ?? 0)).toBeLessThanOrEqual(320);
  expect(shown.length).toBeLessThanOrEqual(10);
});

test("a list of models that arrives while the menu is open is shown in it, without opening it again", async () => {
  const settings = (models: readonly string[]) => ({ ...SETTINGS, model: { value: "anthropic/opus", isDefault: false }, options: { models, typed: false, efforts: ["low"], access: ["plan", "edits", "full"] } });
  const w = menuWorld({}, settings(["anthropic/opus"]));
  const { app } = await openChat(w);
  await app.waitFor("id:model-menu");
  await app.press("id:model-menu");
  await app.press("id:menu:model");
  await app.waitFor("id:choice:model:default");
  expect(app.shows("id:choice:model:anthropic/sonnet")).toBe(false);
  w.read = menuWorld({}, settings(["anthropic/opus", "anthropic/sonnet"])).read;
  await app.host.send("models", null);
  await app.waitFor("id:choice:model:anthropic/sonnet");
  expect(app.shows("id:choice:model:default")).toBe(true);
});

test("a short list of models in the menu keeps the agent's order, the chosen model first in its group", async () => {
  const w = menuWorld({}, { ...SETTINGS, model: { value: "anthropic/sonnet", isDefault: false } });
  const { app } = await openChat(w);
  await app.waitFor("id:model-menu");
  await app.press("id:model-menu");
  await app.press("id:menu:model");
  await app.waitFor("id:choice:model:default");
  const y = (id: string) => app.layout(`id:choice:model:${id}`)?.y ?? 0;
  expect(y("anthropic/sonnet")).toBeLessThan(y("anthropic/opus"));
});

// --- Motion: the rules of motion (../src/logic/motion.ts) on the chat page ----------------------------------------------------

// The names of the movements the page started so far (`ask-motion`).
async function moves(app: Awaited<ReturnType<typeof openChat>>["app"], w: World): Promise<string[]> {
  const before = w.motion.length;
  await app.host.send("ask-motion", null);
  await app.waitUntil(() => w.motion.length > before);
  return w.motion.at(-1) ?? [];
}

const strippedWorld = (): World => {
  const messages = Array.from({ length: 30 }, (_, index) => message(`m${index + 1}`, `Message ${index + 1}: a long chat page.`, { from: index % 2 === 0 ? "person" : "agent", time: 1_000_000 + index * 60_000 }));
  const progress: LinkProgress[] = [
    { kind: "code", doer: "agent", state: "passed", runs: 1, failures: 0, sentBack: 0 },
    { kind: "check", doer: "exec", state: "passed", runs: 1, failures: 0, sentBack: 0 },
  ];
  const running = task("working", { step: "check", title: "Fix the login page", progress });
  const w = world(chat({ kind: "task", owner: "t9", task: running, messages }));
  w.answers["readTask"] = () => ({
    value: taskDetail(running, { chain: [
        { kind: "code", doer: "agent", changes: true, reviews: false },
        { kind: "check", doer: "exec", changes: false, reviews: false, commands: ["bun test"] },
      ], links: [
        { number: 1, kind: "code", state: "passed", startedAt: 0, endedAt: 1_000, commit: "c" },
        { number: 2, kind: "check", state: "passed", startedAt: 1_000, endedAt: 1_500 },
      ] }),
  });
  return w;
};

for (const reducedMotion of [false, true]) {
  test(`motion, strip (reduced motion ${reducedMotion ? "on" : "off"}): it fades in when a person's scroll brings it, not when the chat opens at its end, and a scroll step or an event of the task moves nothing`, async () => {
    const w = strippedWorld();
    const { app, push } = await openChat(w, { width: 1000, height: 600, time: 2_000, reducedMotion });
    await app.waitFor("id:message:m30");
    await app.waitFor("id:link-strip");
    // The chat opened at its end: the strip stands there with no movement.
    expect(await moves(app, w)).toEqual([]);
    await toTop(app);
    await app.waitUntil(() => !app.shows("id:link-strip"));
    // The person's scroll took the end more than a screen away: the button to it comes in.
    const away = reducedMotion ? [] : ["jump-in"];
    expect(await moves(app, w)).toEqual(away);
    await app.scroll("id:messages", 100_000);
    await app.waitFor("id:link-strip");
    // The one fade of the table (120 ms); with reduced motion it comes at once.
    const brought = await moves(app, w);
    expect(brought).toEqual(reducedMotion ? [] : ["jump-in", "strip", "jump-out"]);
    // Scroll steps that do not cross it, and the task's own events, start nothing.
    for (let step = 0; step < 4; step += 1) await app.scroll("id:messages", -30);
    await push(1, { type: "task", task: { ...task("working", { step: "check" }), updatedAt: 2 } }, "2");
    for (let step = 0; step < 4; step += 1) await app.scroll("id:messages", 30);
    expect(await moves(app, w)).toEqual(brought);
    // Idle: nothing runs of its own, so the clock moving does not draw.
    const idle = work(app);
    await app.clock?.runFor(5_000);
    expect(work(app).commits).toBe(idle.commits);
  });
}

const runWorld = (): World =>
  world(
    chat({
      kind: "task",
      owner: "t9",
      task: task("working", { step: "work" }),
      messages: [
        message("m1", "Fix the login page", { from: "person" }),
        message("m2", "Done.", { items: Array.from({ length: 12 }, (_, index) => step(index % 2 === 0 ? "read_file" : "run_command", `call ${index + 1}`)) }),
        message("m3", "Later.", { from: "agent", time: 2_000_000 }),
      ],
    }),
  );

for (const reducedMotion of [false, true]) {
  test(`motion, steps (reduced motion ${reducedMotion ? "on" : "off"}): opening a run is one movement by a person; closing it keeps its place and moves nothing; a message that arrives moves nothing; the rows above stay where they are`, async () => {
    const w = runWorld();
    const { app, push } = await openChat(w, { width: 700, height: 500, reducedMotion });
    await app.waitFor("id:messages");
    await toTop(app);
    await app.waitFor("id:run:1:0");
    await app.waitUntil(() => app.layout("id:run:1:0")?.clipped === false);
    expect(await moves(app, w)).toEqual([]);
    // The rows above the run (the person's message and the agent's name over the run) stay as they are from each other, and the run's own list begins under its line.
    const apart = (): number | undefined => {
      const above = app.layout("id:message:m1");
      const who = app.layout("id:who:m2");
      return above === null || who === null ? undefined : Math.round(who.y - above.y);
    };
    const before = apart();
    expect(before).toBeDefined();
    await app.press("id:run:1:0");
    await app.waitFor("id:run:1:0:list");
    // At the start of the movement as at its end, what is above the opened run has not moved from it.
    expect(apart()).toBe(before);
    await app.clock?.runFor(300);
    expect(apart()).toBe(before);
    expect(await moves(app, w)).toEqual(reducedMotion ? [] : ["open", "content"]);
    // Closing keeps the reader at the run (the page's own scroll), so the height does not move.
    await app.press("id:run:1:0");
    await app.waitFor("id:run:1:0:list", { state: "gone" });
    expect(await moves(app, w)).toEqual(reducedMotion ? [] : ["open", "content"]);
    // A new message is drawn at once, with no movement.
    await push(1, { type: "message", message: message("m4", "A new message.") }, "6");
    await app.waitFor("id:message:m4");
    expect(await moves(app, w)).toEqual(reducedMotion ? [] : ["open", "content"]);
  });
}

for (const reducedMotion of [false, true]) {
  test(`motion, the list of commands (reduced motion ${reducedMotion ? "on" : "off"}): it comes in with the menu's motion and goes out in 100 ms; with reduced motion it comes and goes at once`, async () => {
    const w = menuWorld();
    const { app } = await openChat(w, { reducedMotion });
    await app.waitFor("id:draft");
    await app.type("id:draft", "/");
    await app.waitFor("id:commands");
    expect(app.shows("id:command:/new")).toBe(true);
    // A headless step waits until the app is quiet, which includes the end of a motion of nsh's animated values: the list is drawn in full
    // after the step and gone after the next. What is held is what the app started (`started`), and that it is gone in the end.
    expect(await moves(app, w)).toEqual(reducedMotion ? [] : ["popup-in"]);
    // The clock is paused, so the exit holds at its start: Escape begins it, and the list is still there to be pressed.
    app.clock?.pause();
    await app.keyboard.press("Escape");
    if (reducedMotion) {
      // With reduced motion the list is gone at once: the next press goes to the field.
      expect(app.shows("id:commands")).toBe(false);
      await app.press("id:draft");
      expect(app.value("id:draft")).toBe("/");
    } else {
      expect(app.shows("id:commands")).toBe(true);
      await expect(app.press("id:command:/model")).rejects.toMatchObject({ code: "ERR_NSH_TEST_COVERED" });
      // No choice is made: a press that reached the command would have opened the model menu or taken the command into the draft.
      expect(app.shows("id:menu:model")).toBe(false);
      expect(app.value("id:draft")).toBe("/");
      expect(app.shows("id:commands")).toBe(true);
      // Past the exit the list is gone.
      await app.clock?.runFor(MOTION_MS.popupOut + 50);
    }
    app.clock?.resume();
    await app.waitFor("id:commands", { state: "gone" });
    expect(app.value("id:draft")).toBe("/");
    expect(await moves(app, w)).toEqual(reducedMotion ? [] : ["popup-in", "popup-out"]);
    // Typed again, it comes again.
    await app.type("id:draft", "n");
    await app.waitFor("id:commands");
    expect(app.shows("id:command:/new")).toBe(true);
  });
}

for (const reducedMotion of [false, true]) {
  test(`motion, the fold of a long message (reduced motion ${reducedMotion ? "on" : "off"}): a person's press is one movement with its content fading in; closing moves the height only`, async () => {
    const longLines = ["Line 1", "Line 2", "Line 3", "Line 4", "Line 5", "Line 6", "Line 7 hidden"].join("\n");
    const w = world(
      chat({
        kind: "task",
        owner: "t9",
        agent: "pi",
        task: task("done"),
        messages: [message("m1", longLines, { from: "person", sender: { type: "session", id: "s1" }, time: 1_000_000 }), message("m2", "After it.", { from: "agent", time: 1_120_000 })],
      }),
    );
    const { app } = await openChat(w, { reducedMotion });
    await app.waitFor("id:fold:m1");
    expect(await moves(app, w)).toEqual([]);
    const before = app.layout("id:bubble:m1");
    await app.press("id:fold:m1");
    await app.waitUntil(() => app.texts().some((line) => line.includes("Line 7 hidden")));
    expect(await moves(app, w)).toEqual(reducedMotion ? [] : ["open", "content"]);
    await app.clock?.runFor(300);
    expect(app.texts().some((line) => line.includes("Line 7 hidden"))).toBe(true);
    await app.press("id:fold:m1");
    await app.waitUntil(() => !app.texts().some((line) => line.includes("Line 7 hidden")));
    expect(await moves(app, w)).toEqual(reducedMotion ? [] : ["open", "content", "close"]);
    // The bubble is as it was when it closes.
    expect(app.layout("id:bubble:m1")?.height).toBe(before?.height);
  });
}

for (const [name, read] of [
  ["a bot's chat", chat({ messages: answered })],
  ["a task's chat", chat({ kind: "task", owner: "t9", task: task("done"), messages: answered })],
] as const) {
  test(`${name}: the message field has 12, 10, 10 and 16 inside, its input 12 and 8 of its own, and 24 under it`, async () => {
    const { app } = await openChat(world(read), { width: 900, height: 700 });
    await app.waitFor("id:message-field");
    const field = boxOf(app, "id:message-field");
    const input = boxOf(app, "id:draft");
    const send = boxOf(app, "id:send");
    // The input's own 12 above and 8 below are taken back outside it, so its box starts at the field's top.
    expect(input.y - field.y).toBe(12 - 12);
    expect(input.height).toBe(12 + 22 + 8);
    expect(input.x - field.x).toBe(16);
    expect(field.x + field.width - (send.x + send.width)).toBe(10);
    expect(field.y + field.height - (send.y + send.height)).toBe(10);
    // 12 of the field, the line of 22 (board ComposerExpand), then 12 to the row.
    expect(send.y - field.y).toBe(12 + 22 + 12);
    expect(700 - (field.y + field.height)).toBe(24);
  });
}

// The message field's card and the line on its top right corner (boards ComposerExpand*): one part for every field.

const EXPAND = "id:expand";

/** Which line the corner shows: its colour token and width. */
const lineOf = (app: Opened): string | undefined =>
  ["ink", "now"].flatMap((color) => ["3", "3.5", "4"].map((width) => `${color}:${width}`)).find((look) => app.shows(`id:expand-line:${look}`));

const fieldHeight = (app: Opened): number => boxOf(app, "id:message-field").height;

const KINDS = [
  ["a bot's chat", () => chat({ messages: answered }), 0],
  ["a project's chat", () => chat({ kind: "project", owner: "p1", messages: answered }), 0],
  ["a task's chat", () => chat({ kind: "task", owner: "t9", task: task("done"), messages: answered }), 56],
] as const;

/** The movements of the field the page started so far. */
async function boxMoves(app: Opened, w: World): Promise<string[]> {
  await app.host.send("ask-motion");
  await app.waitUntil(() => w.motion.length > 0);
  return (w.motion.at(-1) ?? []).filter((name) => name === "open" || name === "close");
}

for (const [name, read, toolbar] of KINDS) {
  test(`${name}: a press on the corner makes the field half the chat area, in two window sizes, and another press takes it back`, async () => {
    for (const height of [700, 520]) {
      const { app } = await openChat(world(read()), { width: 900, height });
      await app.waitFor("id:message-field");
      expect(boxOf(app, "id:chat-area").height).toBe(height - toolbar);
      const before = fieldHeight(app);
      await app.press(EXPAND);
      const half = Math.round((height - toolbar) / 2);
      expect(fieldHeight(app)).toBe(half);
      const field = boxOf(app, "id:message-field");
      const input = boxOf(app, "id:draft");
      const send = boxOf(app, "id:send");
      // The text fills the card: all of it but 12 above the row, the row of 32 and 10 below, less its own 8 taken back.
      expect(input.height).toBe(half - 12 - 32 - 10 + 8);
      expect(field.y + field.height - (send.y + send.height)).toBe(10);
      expect(height - (field.y + field.height)).toBe(24);
      await app.press(EXPAND);
      expect(fieldHeight(app)).toBe(before);
    }
  });
}

test("the expanded field follows the window's size", async () => {
  const { app } = await openChat(world(chat({ messages: answered })), { width: 900, height: 700 });
  await app.waitFor("id:message-field");
  await app.press(EXPAND);
  expect(fieldHeight(app)).toBe(350);
  await app.setViewport(900, 500);
  await app.waitUntil(() => fieldHeight(app) === 250);
});

test("the corner is 32 by 32 on the card's top right, and the text and the files stay 24 clear of the right", async () => {
  const w = botWorld();
  const { app } = await openChat(w, { width: 900, height: 700 });
  app.onPick(() => [{ name: "steps.log", data: bytes(1200) }]);
  await app.waitFor("id:add-file");
  await app.press("id:add-file");
  await app.waitFor("id:chips");
  const field = boxOf(app, "id:message-field");
  const corner = boxOf(app, EXPAND);
  expect([corner.width, corner.height, corner.x + corner.width - (field.x + field.width), corner.y - field.y]).toEqual([32, 32, 0, 0]);
  for (const id of ["id:draft", "id:chips"]) {
    const part = boxOf(app, id);
    expect(field.x + field.width - (part.x + part.width)).toBe(10 + 24);
  }
});

test("not expanded, the field grows with its text to six lines and then scrolls inside", async () => {
  const { app } = await openChat(world(chat({ messages: answered })), { width: 900, height: 700 });
  await app.waitFor("id:draft");
  const linesOf = async (count: number): Promise<number> => {
    await app.clear("id:draft");
    await app.type("id:draft", Array.from({ length: count }, (_, at) => `line ${at}`).join("\n"));
    return boxOf(app, "id:draft").height;
  };
  expect(await linesOf(1)).toBe(20 + 22);
  expect(await linesOf(5)).toBe(20 + 5 * 22);
  expect(await linesOf(6)).toBe(20 + 6 * 22);
  expect(await linesOf(7)).toBe(20 + 6 * 22);
  expect(await linesOf(30)).toBe(20 + 6 * 22);
  // Expanded, the same text has the room of half the chat.
  await app.press(EXPAND);
  expect(boxOf(app, "id:draft").height).toBe(350 - 46);
});

test("the text, its selection, the focus and the files are kept when the field grows and when it goes back", async () => {
  const w = botWorld();
  const { app } = await openChat(w, { width: 900, height: 700 });
  app.onPick(() => [{ name: "steps.log", data: bytes(1200) }]);
  await app.waitFor("id:add-file");
  await app.press("id:add-file");
  await app.waitFor("id:chips");
  await app.type("id:draft", "keep this");
  await app.press(EXPAND);
  expect(app.value("id:draft")).toBe("keep this");
  // The files stay above the text (whose box reaches 12 up, over its own padding).
  const chips = boxOf(app, "id:chips");
  expect(chips.y + chips.height <= boxOf(app, "id:draft").y + 12).toBe(true);
  // The keys still reach the text.
  await app.keyboard.press("y");
  expect(app.value("id:draft")).toBe("keep thisy");
  await app.keyboard.press("Meta+a");
  await app.press(EXPAND);
  expect(app.texts()).toContain("steps.log");
  // What was selected is still selected: the key replaces it.
  await app.keyboard.press("z");
  expect(app.value("id:draft")).toBe("z");
});

test("files that need more than half a low window keep the text's line and the buttons inside the card", async () => {
  const w = botWorld();
  const { app } = await openChat(w, { width: 640, height: 360 });
  app.onPick(() => Array.from({ length: 4 }, (_, at) => ({ name: `a-rather-long-file-name-${at}.log`, data: bytes(1200) })));
  await app.waitFor("id:add-file");
  await app.press("id:add-file");
  await app.waitFor("id:chips");
  await app.press(EXPAND);
  const field = boxOf(app, "id:message-field");
  const send = boxOf(app, "id:send");
  // 12 under the files, and the 88 of the card without them.
  expect(field.height).toBe(boxOf(app, "id:chips").height + 12 + 88);
  expect(field.y + field.height - (send.y + send.height)).toBe(10);
  expect(boxOf(app, "id:draft").height).toBe(20 + 22);
});

test("from the keyboard the corner expands and collapses, keeps the focus, and shows it by its line alone", async () => {
  const { app } = await openChat(world(chat({ messages: answered })), { width: 900, height: 700 });
  await app.waitFor("id:draft");
  await app.type("id:draft", "x");
  await app.keyboard.press("Shift+Tab");
  expect(lineOf(app)).toBe("now:3.5");
  expect(ringed(app, "expand")).toBe(false);
  expect(ringed(app, "message-field")).toBe(false);
  await app.keyboard.press("Enter");
  expect(fieldHeight(app)).toBe(350);
  expect(lineOf(app)).toBe("now:3.5");
  await app.keyboard.press("Space");
  expect(fieldHeight(app) < 100).toBe(true);
  // Escape does nothing to it.
  await app.keyboard.press("Enter");
  await app.keyboard.press("Escape");
  expect(fieldHeight(app)).toBe(350);
  // Tab goes on to the text: the field has its ring again, and the line its colour.
  await app.keyboard.press("Tab");
  expect(ringed(app, "message-field")).toBe(true);
  expect(lineOf(app)).toBe("now:3");
});

test("the corner arc's colour follows its state: at rest, under the pointer, held, and while the field has the focus", async () => {
  const { app } = await openChat(world(chat({ messages: answered })), { width: 900, height: 700 });
  await app.waitFor("id:message-field");
  expect(lineOf(app)).toBe("ink:3");
  await app.hover(EXPAND);
  expect(lineOf(app)).toBe("ink:3.5");
  await app.dragAndHold(EXPAND, { x: 0, y: 0 });
  expect(lineOf(app)).toBe("ink:4");
  await app.drop();
  await app.hover("id:send");
  await app.type("id:draft", "x");
  expect(lineOf(app)).toBe("now:3");
  expect(ringed(app, "message-field")).toBe(true);
});

test("the corner tells a screen reader what it does and whether the field is expanded, and a tooltip says the same", async () => {
  const { app } = await openChat(world(chat({ messages: answered })), { width: 900, height: 700 });
  await app.waitFor("id:message-field");
  expect(app.accessibility(EXPAND)).toMatchObject({ label: "Expand the message box", expanded: false });
  await app.hover(EXPAND);
  await app.wait(2_000);
  expect(app.texts()).toContain("Expand the message box");
  await app.press(EXPAND);
  expect(app.accessibility(EXPAND)).toMatchObject({ label: "Collapse the message box", expanded: true });
});

test("sending takes a bot's field back, and the text stays when refused; Return on an empty field and a command do not", async () => {
  const w = menuWorld();
  w.answers["sendMessage"] = () => ({ value: { chat: "chat-task-aaaa", delivered: true, message: message("m-sent", "go", { from: "person" }) } });
  const { app } = await openChat(w, { width: 900, height: 700 });
  await app.waitFor("id:draft");
  await app.press(EXPAND);
  await app.submit("id:draft");
  expect(fieldHeight(app)).toBe(350);
  await app.type("id:draft", "/model");
  await app.submit("id:draft");
  expect(fieldHeight(app)).toBe(350);
  await app.keyboard.press("Escape");
  await app.keyboard.press("Escape");
  const accept = w.answers["sendMessage"];
  w.answers["sendMessage"] = () => ({ refusal: { status: 409, message: "not now" } });
  await app.type("id:draft", "first line\nsecond line");
  await app.submit("id:draft");
  await app.waitFor("text:not now");
  // Not expanded: the text box is as high as its two lines.
  expect(boxOf(app, "id:draft").height).toBe(20 + 2 * 22);
  expect(app.value("id:draft")).toBe("first line\nsecond line");
  w.answers["sendMessage"] = accept;
  await app.press(EXPAND);
  expect(fieldHeight(app)).toBe(350);
  await app.type("id:draft", "go");
  await app.submit("id:draft");
  await app.waitFor("id:message:m-sent");
  expect(fieldHeight(app) < 100).toBe(true);
});

test("sending takes a task's field back, by the button too, and the text stays when the server refuses it", async () => {
  const w = world(chat({ kind: "task", owner: "t9", task: task("done"), messages: answered }));
  w.answers["sendMessage"] = () => ({ refusal: { status: 409, message: "not now" } });
  const { app } = await openChat(w, { width: 900, height: 700 });
  await app.waitFor("id:draft");
  await app.type("id:draft", "once more");
  await app.press(EXPAND);
  await app.press("id:send");
  await app.waitFor("text:not now");
  expect(fieldHeight(app) < 100).toBe(true);
  expect(app.value("id:draft")).toBe("once more");
});

/** Each send is answered a second of the app's clock after it is made: taken, or refused. */
function lateSends(w: World) {
  const sends = { taken: false };
  w.answers["sendMessage"] = () => ({
    delay: 1_000,
    ...(sends.taken ? { value: { chat: "chat-task-aaaa", delivered: true } } : { refusal: { status: 503, message: "the server is busy" } }),
  });
  return sends;
}

test("what is written while a task's message is sent stays; a refused message comes back in front of it", async () => {
  const w = world(chat({ kind: "task", owner: "t9", task: task("working"), messages: answered }));
  const sends = lateSends(w);
  const { app, named } = await openChat(w);
  const posted = () => named("sendMessage").map((call) => call.args[1]);
  await app.waitFor("id:draft");
  await app.type("id:draft", "first");
  await app.press("id:send");
  expect(app.value("id:draft")).toBe("");
  await app.type("id:draft", "second");
  await app.press("id:send");
  await app.wait(1_000);
  await app.waitFor("text:the server is busy");
  expect(app.value("id:draft")).toBe("first\n\nsecond");
  expect(posted()).toEqual([{ text: "first" }]);
  sends.taken = true;
  await app.press("id:send");
  await app.type("id:draft", "third");
  await app.wait(1_000);
  await app.waitUntil(() => posted().length === 2);
  expect(app.value("id:draft")).toBe("third");
});

test("what is written and picked while a bot's message is sent stays; a refused one comes back with its files, also to a page left meanwhile", async () => {
  const w = botWorld();
  const sends = lateSends(w);
  const { app } = await openChat(w);
  await app.waitFor("id:add-file");
  app.onPick(() => [{ name: "1.txt", data: bytes(4) }, { name: "2.txt", data: bytes(4) }]);
  await app.press("id:add-file");
  await app.waitFor("text:4 B");
  await app.type("id:draft", "with a file");
  await app.press("id:send");
  expect(app.value("id:draft")).toBe("");
  expect(app.shows("id:chip:file-1")).toBe(false);
  await app.press("id:add-file");
  await app.waitFor("id:chip:file-3");
  await app.type("id:draft", "more");
  await app.wait(1_000);
  await app.waitFor("text:the server is busy");
  expect(app.value("id:draft")).toBe("with a file\n\nmore");
  expect(app.shows("id:chip:file-1")).toBe(true);
  expect(app.shows("id:chip:file-3")).toBe(true);

  // The page is left during the send: a refused message is there when it is opened again, a taken one is not.
  for (const taken of [false, true]) {
    sends.taken = taken;
    await app.type("id:draft", "kept");
    await app.press("id:send");
    await app.host.send("leave", null);
    await app.waitFor("id:draft", { state: "gone" });
    await app.wait(1_000);
    await app.host.send("return", null);
    await app.waitFor("id:draft");
    expect(app.value("id:draft")).toBe(taken ? "" : "with a file\n\nmorekept");
    expect(app.shows("id:chip:file-1")).toBe(!taken);
  }
});

test("the choice holds for the window: a page left and opened again has the expanded field", async () => {
  const { app } = await openChat(world(chat({ messages: answered })), { width: 900, height: 700 });
  await app.waitFor("id:message-field");
  await app.press(EXPAND);
  await app.host.send("leave", null);
  await app.waitFor("id:message-field", { state: "gone" });
  await app.host.send("return", null);
  await app.waitFor("id:message-field");
  await app.waitUntil(() => fieldHeight(app) === 350);
  expect(app.accessibility(EXPAND)?.expanded).toBe(true);
});

test("the field grows and goes back with the app's motion, and at once with reduced motion", async () => {
  for (const reducedMotion of [false, true]) {
    const w = world(chat({ messages: answered }));
    const { app } = await openChat(w, { width: 900, height: 700, reducedMotion });
    await app.waitFor("id:message-field");
    await app.press(EXPAND);
    await app.press(EXPAND);
    expect(await boxMoves(app, w)).toEqual(reducedMotion ? [] : ["open", "close"]);
  }
});

test("waiting messages stay on the expanded field, outside its half", async () => {
  const { app } = await openChat(waitingWorld(), { width: 900, height: 700 });
  await app.waitFor("id:waiting:w2");
  await app.press(EXPAND);
  expect(fieldHeight(app)).toBe(350);
  const waiting = boxOf(app, "id:waiting");
  expect(waiting.y + waiting.height).toBe(boxOf(app, "id:message-field").y);
});

test("the '/' list opens just over the card, over the waiting messages", async () => {
  const { app } = await openChat(menuWorld({ waiting: [person("w1", "Then this.")] }), { width: 900, height: 700 });
  await app.waitFor("id:waiting:w1");
  await app.type("id:draft", "/");
  await app.waitFor("id:commands");
  await app.wait(MOTION_MS.popupIn);
  const list = boxOf(app, "id:commands");
  expect(list.y + list.height).toBe(boxOf(app, "id:message-field").y - 8);
});

test("over an expanded field in a low window the '/' list stays in the chat area and scrolls inside, keeping the marked row in view", async () => {
  const { app } = await openChat(menuWorld(), { width: 900, height: 360 });
  await app.waitFor("id:draft");
  await app.press(EXPAND);
  await app.type("id:draft", "/");
  await app.waitFor("id:commands");
  await app.wait(MOTION_MS.popupIn);
  const list = boxOf(app, "id:commands");
  expect(list.y >= boxOf(app, "id:chat-area").y).toBe(true);
  expect(list.y + list.height).toBe(boxOf(app, "id:message-field").y - 8);
  // The keys under the rows stay, and the rows give way.
  expect(app.layout("id:command-keys")?.clipped).toBe(false);
  expect(app.layout("id:command:/reflect")?.clipped).toBe(true);
  for (let at = 0; at < 3; at += 1) await app.keyboard.press("ArrowDown");
  await app.waitUntil(() => app.layout("id:command:/reflect")?.clipped === false);
});

test("the button that jumps to the latest stands over the field, goes up as the field grows and never reaches the corner line", async () => {
  const w = world(chat({ messages: BUSY_MESSAGES }));
  const { app } = await openChat(w, { width: 700, height: 600 });
  await app.waitFor("id:messages");
  await app.scroll("id:messages", -600);
  await app.waitFor("id:jump");
  const clear = (): number => boxOf(app, "id:message-field").y - (boxOf(app, "id:jump").y + boxOf(app, "id:jump").height);
  const low = boxOf(app, "id:jump").y;
  expect(clear()).toBe(12);
  await app.type("id:draft", "one\ntwo\nthree\nfour");
  expect(clear()).toBe(12);
  expect(boxOf(app, "id:jump").y).toBe(low - 3 * 22);
  await app.press(EXPAND);
  expect(clear()).toBe(12);
  expect(boxOf(app, "id:jump").y + boxOf(app, "id:jump").height <= boxOf(app, EXPAND).y).toBe(true);
});

test("at the end of a chat, expanding and collapsing the field keeps the end in view", async () => {
  const w = world(chat({ messages: BUSY_MESSAGES }));
  const { app } = await openChat(w, { width: 700, height: 600 });
  await app.waitFor("id:messages");
  const under = (): number => boxOf(app, "id:message-field").y - (boxOf(app, "id:message:b39").y + boxOf(app, "id:message:b39").height);
  const before = under();
  await app.press(EXPAND);
  await app.wait(1_000);
  expect(under()).toBe(before);
  expect(app.shows("id:jump")).toBe(false);
  await app.press(EXPAND);
  await app.wait(1_000);
  expect(under()).toBe(before);
  expect(app.shows("id:jump")).toBe(false);
});

// --- A turn that runs in a chat with no task shows the working line, as a task's chat does ---------------------

/** A bot's chat whose last message is the person's: a turn runs. */
const turnWorld = (extra: Partial<Chat> = {}): World => world(chat({ messages: [message("m1", "Status?", { from: "person" })], waiting: [], ...extra }));

test("the working line of a turn goes when reply text arrives, and stays gone once the text is the message", async () => {
  const { app, push } = await openChat(turnWorld());
  await app.waitFor("id:working-line");
  await push(1, { type: "output", from: 0, text: "Hel" });
  await app.waitUntil(() => app.shows("text:Hel"));
  expect(app.count("id:working-line")).toBe(0);
  await push(1, { type: "message", message: message("m2", "Done.") }, "6");
  await app.waitFor("id:message:m2");
  expect(app.count("id:working-line")).toBe(0);
});

test("the working line of a turn goes when the turn ends with a failure line", async () => {
  const { app, push } = await openChat(turnWorld());
  await app.waitFor("id:working-line");
  await push(1, { type: "message", message: message("m2", "It failed.", { failed: true }) }, "6");
  await app.waitFor("id:message:m2");
  expect(app.count("id:working-line")).toBe(0);
});

test("the working line of a turn goes when the person stops it", async () => {
  const w = turnWorld();
  w.answers["stopChat"] = () => ({ value: { chat: "chat-task-aaaa", stopped: true } });
  const { app } = await openChat(w);
  await app.waitFor("id:working-line");
  await app.press("id:stop");
  await app.waitFor("id:working-line", { state: "gone" });
});

test("the working line of a turn goes when the agent asks a question, and a task's chat is unchanged", async () => {
  const { app, push } = await openChat(turnWorld());
  await app.waitFor("id:working-line");
  await push(1, { type: "question", question: { id: "q1", text: "Keep going?", askedAt: 1 } }, "6");
  await app.waitFor("id:question-card:q1");
  expect(app.count("id:working-line")).toBe(0);

  const own = task("working", { step: "work" });
  const { app: tasks } = await openChat(world(chat({ kind: "task", owner: "t9", task: own, messages: [message("m1", "Go", { from: "person" })], waiting: [] })));
  await tasks.waitFor("id:working-line");
  expect(tasks.count("id:working-line")).toBe(1);
});

test("a chat with no turn running shows no working line", async () => {
  const { app } = await openChat(world(chat({ messages: answered, waiting: [] })));
  await app.waitFor("id:message:m0");
  expect(app.count("id:working-line")).toBe(0);
});

// --- A bot's skills in the list "/" ------------------------------------------

/** A bot's chat with settings, and a server that says these skills of it; none set answers as an older server does. */
function skillListWorld(skills?: ChatSkill[]): World {
  const w = world(
    chat({
      messages: answered,
      waiting: [],
      settings: { model: { isDefault: true }, effort: { isDefault: true }, access: { isDefault: true }, options: { models: ["a/one"], typed: false, efforts: ["low"], access: ["plan"] } },
    }),
  );
  w.answers["readChatTools"] = () => (skills === undefined ? { refusal: { status: 404, message: "no such call" } } : { value: { skills, toolServers: [] } });
  return w;
}

test('"/" lists the bot\'s skills after the commands, and choosing one puts its name in the field and sends nothing', async () => {
  const w = skillListWorld([{ name: "pdf", description: "Reads PDF files." }, { name: "new", description: "Named like a command." }]);
  const { app, named } = await openChat(w);
  await app.waitFor("id:draft");
  // The field has read once, for its skills button.
  await app.waitUntil(() => named("readChatTools").length === 1);
  const before = named("readChatTools").length;
  await app.type("id:draft", "/");
  await app.waitFor("id:command:/pdf");
  expect(app.shows("id:command:/pdf >> text:Reads PDF files.")).toBe(true);
  expect(app.layout("id:command:/pdf")?.y ?? 0).toBeGreaterThan(app.layout("id:command:/reflect")?.y ?? 0);
  expect(app.shows("id:command:/new >> text:Named like a command.")).toBe(false);
  await app.type("id:draft", "p");
  await app.waitFor("id:command:/model", { state: "gone" });
  await app.press("id:command:/pdf");
  await app.waitFor("id:commands", { state: "gone" });
  expect(app.value("id:draft")).toBe("/pdf ");
  // The caret is at the end: what is typed next follows the name.
  await app.keyboard.press("x");
  expect(app.value("id:draft")).toBe("/pdf x");
  expect(named("sendMessage")).toEqual([]);
  expect(named("readChatTools").length).toBe(before + 1);
  // Asked again the next time, so a skill added since shows.
  w.answers["readChatTools"] = () => ({ value: { skills: [{ name: "tea" }], toolServers: [] } });
  for (let left = "/pdf x".length; left > 0; left -= 1) await app.keyboard.press("Backspace");
  await app.type("id:draft", "/");
  await app.waitFor("id:command:/tea");
  expect(named("readChatTools").length).toBe(before + 2);
});

test("a long list of skills scrolls, and the arrows keep the marked row in view", async () => {
  const { app } = await openChat(skillListWorld(Array.from({ length: 30 }, (_, index) => ({ name: `skill-${String(index).padStart(2, "0")}` }))));
  await app.waitFor("id:draft");
  await app.type("id:draft", "/skill");
  await app.waitFor("id:command:/skill-00");
  expect(app.layout("id:command-rows")?.height ?? 999).toBeLessThanOrEqual(240);
  await app.keyboard.press("ArrowUp");
  const box = boxOf(app, "id:command-rows");
  const last = boxOf(app, "id:command:/skill-29");
  expect(last.y + last.height).toBeLessThanOrEqual(box.y + box.height + 1);
  // Return chooses the marked skill.
  await app.keyboard.press("Enter");
  expect(app.value("id:draft")).toBe("/skill-29 ");
});

test("a server that says nothing of skills lists only the commands", async () => {
  const { app, named } = await openChat(skillListWorld());
  await app.waitFor("id:draft");
  await app.waitUntil(() => named("readChatTools").length === 1);
  await app.type("id:draft", "/");
  await app.waitFor("id:command:/model");
  await app.waitUntil(() => named("readChatTools").length === 2);
  expect(app.shows("id:command:/pdf")).toBe(false);
  expect(app.shows("id:command:/reflect")).toBe(true);
});

// --- The skills menu (board ComposerSkills) ----------------------------------

const SKILLS: ChatSkill[] = [
  { name: "review", description: "Read the recent chats and propose what to remember." },
  { name: "learn-link", description: "Fetch a page, a post or a video, write a summary in two languages and file it in the wiki with its tags and the notes it relates to." },
  { name: "weread" },
];
const SERVERS: ChatTools["toolServers"] = [
  { name: "wiki", state: "on" },
  { name: "calendar", state: "waiting" },
  { name: "linear", state: "off" },
];

/** A claude bot whose chat has the skills and tool servers given; `takes` is what the server's options say of claude. */
function skillWorld(skills: ChatSkill[] | null = SKILLS, servers = SERVERS, takes = true): World {
  const w = skillListWorld();
  w.answers["readChatTools"] = () => (skills === null ? { refusal: { status: 404, message: "no such call" } } : { value: { skills, toolServers: servers } });
  w.answers["readBotOptions"] = () => ({ value: { agents: [{ name: "claude", access: ["plan", "edits", "full"], efforts: ["low"], skills: takes, models: ["opus"], typed: false }], skills: [], folder: "" } });
  return w;
}

async function openSkills(w: World) {
  const opened = await openChat(w, { width: 1000, height: 800 });
  await opened.app.waitFor("id:skills-menu");
  await opened.app.press("id:skills-menu");
  await opened.app.waitFor("id:skills-popup");
  return opened;
}

const marked = (app: Opened): string | undefined => SKILLS.map((skill) => skill.name).find((name) => app.accessibility(`id:skill-row:${name}`)?.selected === true);

test("the skills button stands between the plus and the model's name, and its menu lists the skills and the tool servers over the field", async () => {
  const { app } = await openSkills(skillWorld());
  const plus = boxOf(app, "id:add-file");
  const button = boxOf(app, "id:skills-menu");
  expect([button.width, button.height]).toEqual([32, 32]);
  expect(button.x).toBe(plus.x + plus.width + 2);
  expect(boxOf(app, "id:model-menu").x).toBeGreaterThan(button.x + button.width);
  const popup = boxOf(app, "id:skills-popup");
  const field = boxOf(app, "id:message-field");
  // 360 wide with 6 of padding, its bottom 8 above the field, 22 in from the field's left edge.
  expect(popup.width).toBe(360 - 12);
  expect(popup.x).toBe(field.x + 22 + 6);
  expect(popup.y + popup.height + 6 + 8).toBe(field.y);
  expect(app.shows("id:skill-row:review >> text:Read the recent chats and propose what to remember.")).toBe(true);
  // At most two lines of a description, 16 each.
  expect(boxOf(app, "id:skill-description:learn-link").height).toBe(32);
  expect(app.shows("id:skills-popup >> text:Tool servers")).toBe(true);
  expect(app.shows("id:manage-skills >> text:Manage skills")).toBe(true);
});

test("with messages waiting over the field, the skills menu still opens 8 above the field and 22 in", async () => {
  const w = skillWorld();
  w.read = chat({ messages: answered, waiting: ["First", "Second"].map((text, index) => message(`w${index}`, text, { from: "person", time: 2_000 + index })) });
  const { app } = await openSkills(w);
  const popup = boxOf(app, "id:skills-popup");
  const field = boxOf(app, "id:message-field");
  expect(boxOf(app, "id:waiting").height).toBeGreaterThan(0);
  expect(popup.x).toBe(field.x + 22 + 6);
  expect(popup.y + popup.height + 6 + 8).toBe(field.y);
});

test("choosing a skill puts its name in place of the /word, keeps the rest, closes the menu, sends nothing and leaves the caret at the end", async () => {
  const { app, named } = await openChat(skillWorld(), { width: 1000, height: 800 });
  await app.waitFor("id:skills-menu");
  await app.type("id:draft", "/old about tea");
  await app.press("id:skills-menu");
  await app.waitFor("id:skills-popup");
  await app.press("id:skill-row:learn-link");
  await app.waitFor("id:skills-popup", { state: "gone" });
  expect(app.value("id:draft")).toBe("/learn-link about tea");
  await app.keyboard.press("x");
  expect(app.value("id:draft")).toBe("/learn-link about teax");
  expect(named("sendMessage")).toEqual([]);
});

test("in the skills menu the arrows, Home and End mark a skill and Return chooses it", async () => {
  const { app, named } = await openSkills(skillWorld());
  expect(marked(app)).toBe("review");
  await app.keyboard.press("ArrowDown");
  expect(marked(app)).toBe("learn-link");
  await app.keyboard.press("ArrowUp");
  await app.keyboard.press("ArrowUp");
  expect(marked(app)).toBe("weread");
  await app.keyboard.press("Home");
  expect(marked(app)).toBe("review");
  await app.keyboard.press("End");
  expect(marked(app)).toBe("weread");
  await app.keyboard.press("Enter");
  await app.waitFor("id:skills-popup", { state: "gone" });
  expect(app.value("id:draft")).toBe("/weread ");
  expect(named("sendMessage")).toEqual([]);
});

test("Escape closes the skills menu and gives the focus back to its button", async () => {
  const { app } = await openSkills(skillWorld());
  await app.keyboard.press("Escape");
  await app.waitFor("id:skills-popup", { state: "gone" });
  // Return presses what has the focus.
  await app.keyboard.press("Enter");
  await app.waitFor("id:skills-popup");
});

test("the search narrows the skills and leaves the tool servers, says when no skill fits, and starts empty again", async () => {
  const { app } = await openSkills(skillWorld());
  await app.type("id:skill-search", "wiki");
  await app.waitFor("id:skill-row:review", { state: "gone" });
  expect(app.shows("id:skill-row:learn-link")).toBe(true);
  expect(app.shows("id:tool-server:linear")).toBe(true);
  await app.clear("id:skill-search");
  await app.type("id:skill-search", "zz");
  await app.waitFor("id:skills-empty");
  expect(app.shows("id:skills-popup >> text:Nothing here")).toBe(true);
  expect(app.shows("id:tool-server:wiki")).toBe(true);
  await app.keyboard.press("Escape");
  await app.waitFor("id:skills-popup", { state: "gone" });
  await app.press("id:skills-menu");
  await app.waitFor("id:skill-row:review");
  expect(app.value("id:skill-search")).toBe("");
});

test("a long list in the skills menu is 252 high and scrolls with the arrows", async () => {
  const { app } = await openSkills(skillWorld(Array.from({ length: 30 }, (_, index) => ({ name: `skill-${String(index).padStart(2, "0")}` }))));
  expect(boxOf(app, "id:skill-rows").height).toBe(252);
  await app.keyboard.press("End");
  const rows = boxOf(app, "id:skill-rows");
  const last = boxOf(app, "id:skill-row:skill-29");
  expect(last.y + last.height).toBeLessThanOrEqual(rows.y + rows.height + 1);
});

test("an agent that takes skills and has none, and no tool server, gets the menu with no search field", async () => {
  const w = skillWorld([], []);
  const { app } = await openSkills(w);
  expect(app.shows("id:skill-search")).toBe(false);
  expect(app.shows("id:skills-empty")).toBe(true);
  expect(app.shows("id:tool-servers-empty")).toBe(true);
  expect(app.shows("id:skills-popup >> text:Nothing here >> nth=1")).toBe(true);
  // The keyboard is in the menu: Return presses its row to the bot's settings.
  await app.keyboard.press("Enter");
  await app.waitUntil(() => w.routes.length === 1);
  expect(w.routes[0]).toMatchObject({ page: "botsettings", bot: "scout" });
});

for (const [name, made] of [
  ["a server that cannot say", () => skillWorld(null, [])],
  ["an agent that takes neither skills nor tool servers", () => skillWorld([], [], false)],
] as const) {
  test(`${name}: there is no skills button`, async () => {
    const { app, named } = await openChat(made());
    await app.waitUntil(() => named("readChatTools").length > 0);
    expect(app.shows("id:add-file")).toBe(true);
    expect(app.shows("id:skills-menu")).toBe(false);
  });
}

test("the skills menu's list is read again each time it opens", async () => {
  const w = skillWorld();
  const { app } = await openSkills(w);
  await app.keyboard.press("Escape");
  await app.waitFor("id:skills-popup", { state: "gone" });
  w.answers["readChatTools"] = () => ({ value: { skills: [{ name: "tea" }], toolServers: [{ name: "files", state: "on" }] } });
  await app.press("id:skills-menu");
  await app.waitFor("id:skill-row:tea");
  expect(app.shows("id:skill-row:review")).toBe(false);
  expect(app.shows("id:tool-server:files")).toBe(true);
});

test('the list "/" is away while the skills menu is open', async () => {
  const { app } = await openChat(skillWorld(), { width: 1000, height: 800 });
  await app.waitFor("id:skills-menu");
  await app.type("id:draft", "/");
  await app.waitFor("id:commands");
  await app.press("id:skills-menu");
  await app.waitFor("id:skills-popup");
  await app.waitFor("id:commands", { state: "gone" });
});

for (const height of [800, 560]) {
  test(`over an expanded message field the skills menu still opens 8 above it and stays in the chat area, in a window ${height} high`, async () => {
    const { app } = await openChat(skillWorld(SKILLS, Array.from({ length: 8 }, (_, at) => ({ name: `server-${at}`, state: "on" as const }))), { width: 1100, height });
    await app.waitFor("id:skills-menu");
    await app.press("id:expand");
    await app.press("id:skills-menu");
    await app.waitFor("id:skills-popup");
    await app.wait(MOTION_MS.popupIn);
    const popup = boxOf(app, "id:skills-popup");
    const field = boxOf(app, "id:message-field");
    expect(popup.y + popup.height + 6 + 8).toBe(field.y);
    expect(popup.y - 6).toBeGreaterThanOrEqual(boxOf(app, "id:chat-area").y);
    expect(popup.x).toBe(field.x + 22 + 6);
    // What gives way scrolls: the way to the bot's settings stays in the menu.
    expect(app.layout("id:manage-skills")?.clipped).toBe(false);
  });
}

// --- The button that jumps to the end of a chat or a running output (boards ChatJump) ---------------------------

/** A task chat of 40 messages whose task is a chain; `links` are its records, and `progress` how each link stands. */
function jumpWorld(progress: readonly LinkProgress[], links: readonly TaskLink[], chain: readonly ChainLink[]): World {
  const running = task("pending", { title: "Four icons", reason: "waiting for acceptance", progress });
  const w = world(
    chat({
      kind: "task",
      owner: "t9",
      task: running,
      messages: Array.from({ length: 40 }, (_, index) => message(`m${index + 1}`, `Message ${index + 1}: a long chat page.`, { from: index % 2 === 0 ? "person" : "agent", time: 1_000_000 + index * 60_000 })),
    }),
  );
  w.answers["readTask"] = () => ({ value: taskDetail(running, { chain, links }) });
  w.answers["readLinkFiles"] = () => ({ value: { files: [] } });
  w.answers["readLinkOutput"] = (args) => ({ value: { number: Number(args[1]), kind: "check", state: "passed", output: "all passed" } });
  return w;
}

const KINDS_OF_JUMP = [
  { kind: "code", doer: "agent" },
  { kind: "check", doer: "exec" },
  { kind: "review", doer: "agent" },
] as const;
const stripChain: ChainLink[] = KINDS_OF_JUMP.map(({ kind, doer }) => ({ kind, doer, changes: kind === "code", reviews: kind === "review", ...(doer === "exec" ? { commands: ["bun test"] } : {}) }));
const passed: LinkProgress[] = KINDS_OF_JUMP.map(({ kind, doer }) => ({ kind, doer, state: "passed", runs: 1, failures: 0, sentBack: 0, startedAt: 0, endedAt: 1_000 }));
const passedLinks: TaskLink[] = KINDS_OF_JUMP.map(({ kind }, index) => ({ number: index + 1, kind, state: "passed", startedAt: 0, endedAt: 1_000, commit: "c" }));

async function openStrip(w: World = jumpWorld(passed, passedLinks, stripChain)) {
  const opened = await openChat(w, { width: 1000, height: 800, time: 100_000 });
  await opened.app.waitFor("id:message:m40");
  await opened.app.waitFor("id:link-strip");
  return opened;
}

const later = (id: string, text = `A later message ${id}.`) => ({ type: "message", message: message(id, text, { time: 9_000_000 }) });
const listHeight = (app: Opened): number => boxOf(app, "id:messages").height;
/** Whether the message's row ends inside the list's view. */
const inView = (app: Opened, id: string): boolean => {
  const list = app.layout("id:messages");
  const row = app.layout(`id:message:${id}`);
  return list !== null && row !== null && !row.clipped && row.y + row.height <= list.y + list.height + 0.5;
};
const places = (app: Opened): string =>
  Array.from({ length: 41 }, (_, i) => `m${i + 1}`)
    .flatMap((id) => {
      const box = app.layout(`id:message:${id}`);
      return box === null || box.clipped ? [] : [`${id}@${box.y}`];
    })
    .join(" ");
const near = (value: number, wanted: number) => Math.abs(value - wanted) <= 1;

test("jump: nothing at the end or within one screen of it, the button from more than a screen away; it takes no room", async () => {
  const { app } = await openStrip();
  const height = listHeight(app);
  expect(app.shows("id:jump")).toBe(false);
  await app.scroll("id:messages", -(height - 10));
  expect(app.shows("id:jump")).toBe(false);
  await app.scroll("id:messages", -20);
  await app.waitFor("id:jump");
  expect(app.accessibility("id:jump")?.label).toBe("Jump to the latest");
  expect(app.shows("id:jump-dot")).toBe(false);
  expect(listHeight(app)).toBe(height);
  await app.scroll("id:messages", 30);
  await app.waitFor("id:jump", { state: "gone" });
});

test("jump: 32 round, on the reading column's centre, 12 above the message field, with a tooltip", async () => {
  const { app } = await openStrip();
  await toTop(app);
  await app.waitFor("id:jump");
  const button = boxOf(app, "id:jump");
  const field = boxOf(app, "id:message-field");
  const column = boxOf(app, "id:chat-header");
  expect([button.width, button.height]).toEqual([32, 32]);
  expect(near(button.x + 16, column.x + column.width / 2)).toBe(true);
  expect(near(field.y - (button.y + button.height), 12)).toBe(true);
  await app.hover("id:jump");
  await app.wait(1_000);
  await app.waitFor("text:Jump to the latest");
});

test("jump: a press from the top of a long chat, whose rows were never drawn, is at the very end, and new messages are followed again", async () => {
  const { app, push } = await openStrip();
  await toTop(app);
  await app.waitFor("id:jump");
  await app.press("id:jump");
  await app.waitFor("id:jump", { state: "gone" });
  expect(inView(app, "m40")).toBe(true);
  const list = boxOf(app, "id:messages");
  const last = boxOf(app, "id:message:m40");
  // The list's own 16 of padding stands under the last message.
  expect(near(list.y + list.height - (last.y + last.height), 16)).toBe(true);
  await push(1, later("m41"), "6");
  await app.waitFor("id:message:m41");
  expect(inView(app, "m41")).toBe(true);
  expect(app.shows("id:jump")).toBe(false);
});

test("jump: a message that comes while the person reads above moves nothing and puts the dot, which a press takes away", async () => {
  const { app, push } = await openStrip();
  await app.scroll("id:messages", -1_500);
  await app.waitFor("id:jump");
  const before = places(app);
  expect(before).not.toBe("");
  await push(1, later("m41", "A new message.\n\nWith more lines.\n\nAnd more."), "6");
  await app.waitFor("id:jump-dot");
  expect(places(app)).toBe(before);
  expect(app.accessibility("id:jump")?.label).toBe("Jump to the latest, new messages below");
  const button = app.layout("id:jump");
  const dot = app.layout("id:jump-dot");
  // 8 seen inside a ring of 2 in the sheet's colour, one point out at the top right.
  expect([dot?.width, dot?.height]).toEqual([12, 12]);
  expect([(dot?.x ?? 0) + (dot?.width ?? 0) - ((button?.x ?? 0) + 32), (button?.y ?? 0) - (dot?.y ?? 0)]).toEqual([3, 3]);
  expect(app.viewStyle("id:jump-dot")?.backgroundColor).toBe("#35569eff");
  await app.press("id:jump");
  await app.waitFor("id:jump", { state: "gone" });
  expect(inView(app, "m41")).toBe(true);
  await app.scroll("id:messages", -1_500);
  await app.waitFor("id:jump");
  expect(app.shows("id:jump-dot")).toBe(false);
});

test("jump: the keyboard reaches the button, and cmd+down goes to the end while no text field has the keyboard", async () => {
  const { app } = await openStrip();
  await toTop(app);
  await app.waitFor("id:jump");
  // A click in the message field gives it the keyboard: cmd+down is the field's own then.
  await app.press("id:draft");
  await app.keyboard.press("cmd+down");
  expect(app.shows("id:jump")).toBe(true);
  expect(inView(app, "m40")).toBe(false);
  // Shift+Tab from the field reaches the button, which stands just before it: its ring shows, and Return presses it.
  const ring = (): string => JSON.stringify(app.viewStyle("id:jump")?.boxShadow ?? null);
  const plain = ring();
  let reached = false;
  for (let step = 0; step < 4 && !reached; step += 1) {
    await app.keyboard.press("shift+tab");
    reached = ring() !== plain;
  }
  expect(reached).toBe(true);
  await app.keyboard.press("enter");
  await app.waitFor("id:jump", { state: "gone" });
  expect(inView(app, "m40")).toBe(true);
  // With the keyboard out of the field, cmd+down does the same.
  await toTop(app);
  await app.waitFor("id:jump");
  await app.keyboard.press("cmd+down");
  await app.waitFor("id:jump", { state: "gone" });
  expect(inView(app, "m40")).toBe(true);
});

test("jump: another link and back keeps the reading place, and the button and dot are right for it", async () => {
  const { app, push } = await openStrip();
  await app.scroll("id:messages", -1_500);
  await app.waitFor("id:jump");
  const place = app.layout("id:message:m20")?.y ?? Number.NaN;
  expect(Number.isNaN(place)).toBe(false);
  await app.press("id:link-strip >> id:link:3");
  await app.waitFor("id:link-panel:review");
  await push(1, later("m41"), "6");
  await app.press("id:chat-header >> id:link:1");
  await app.waitFor("id:message:m20");
  await app.waitUntil(() => near(app.layout("id:message:m20")?.y ?? -1000, place));
  await app.waitFor("id:jump-dot");
});

test("jump: a chat left at its end comes back to its end with what arrived, and no button", async () => {
  const { app, push } = await openStrip();
  // Just above the end: still following.
  await app.scroll("id:messages", -20);
  await app.press("id:link-strip >> id:link:3");
  await app.waitFor("id:link-panel:review");
  await push(1, later("m41"), "6");
  await app.press("id:chat-header >> id:link:1");
  await app.waitFor("id:message:m41");
  expect(inView(app, "m41")).toBe(true);
  expect(app.shows("id:jump")).toBe(false);
});

test("jump: a command's output has the button above the field; it goes to the end of the output, which follows again, and new output puts the dot", async () => {
  const lines = (count: number): string => Array.from({ length: count }, (_, i) => `line ${i + 1}`).join("\n");
  let output = lines(200);
  const w = jumpWorld(passed, passedLinks.map((link) => (link.number === 2 ? { ...link, state: "open" as const } : link)), stripChain);
  w.answers["readLinkOutput"] = () => ({ value: { number: 2, kind: "check", state: "open", output } });
  const { app } = await openChat(w, { width: 1000, height: 800, time: 100_000 });
  await app.waitFor("id:link-log");
  expect(app.shows("id:jump")).toBe(false);
  await app.scroll("id:link-log-scroll", -2_000);
  await app.waitFor("id:jump");
  const button = boxOf(app, "id:jump");
  const field = boxOf(app, "id:message-field");
  expect(near(field.y - (button.y + button.height), 12)).toBe(true);
  expect(app.shows("id:jump-dot")).toBe(false);
  const top = app.layout("id:link-log")?.y;
  output = lines(230);
  await app.wait(5_000);
  await app.waitFor("id:jump-dot");
  expect(app.layout("id:link-log")?.y).toBe(top);
  await app.press("id:jump");
  await app.waitFor("id:jump", { state: "gone" });
  const box = app.layout("id:link-log-scroll");
  const end = (): number => app.layout("id:link-log-end")?.y ?? Number.NaN;
  expect(end() <= (box?.y ?? 0) + (box?.height ?? 0)).toBe(true);
  output = lines(260);
  await app.wait(5_000);
  await app.waitUntil(() => end() <= (box?.y ?? 0) + (box?.height ?? 0) && app.texts().some((text) => text.includes("line 260")));
  expect(app.shows("id:jump")).toBe(false);
});

test("jump: a long page of a link, at its top as it opens, has the button, and the press reaches its end", async () => {
  const chain: ChainLink[] = [
    { kind: "Image", doer: "agent", changes: true, reviews: false },
    { kind: "Look", doer: "person", changes: false, reviews: false },
    { kind: "Page", doer: "agent", changes: true, reviews: false },
  ];
  const progress: LinkProgress[] = (["passed", "waiting", "later"] as const).map((state, index) => ({ kind: chain[index]?.kind ?? "", doer: chain[index]?.doer ?? "", state, runs: state === "later" ? 0 : 1, failures: 0, sentBack: 0 }));
  const result = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1} of the draft.`).join("\n\n");
  const links: TaskLink[] = [
    { number: 1, kind: "Image", state: "passed", startedAt: 0, endedAt: 1_000 },
    { number: 2, kind: "Look", state: "open", startedAt: 60_000, asks: { result, files: [] } },
  ];
  const { app } = await openChat(jumpWorld(progress, links, chain), { width: 1000, height: 800, time: 100_000 });
  await app.waitFor("id:link-panel:person");
  await app.waitFor("id:jump");
  await app.press("id:jump");
  await app.waitFor("id:jump", { state: "gone" });
  const list = boxOf(app, "id:link-scroll");
  const panel = boxOf(app, "id:link-panel:person");
  expect(near(panel.y + panel.height + 12, list.y + list.height)).toBe(true);
});

// A chat of 120 messages, read as a server reads it: its newest ones first, the ones before them when they are asked.
test("older messages come when scrolled to, the place stays", async () => {
  // The 80th and 81st are one run of the agent: the name stands over the 81st while it is the first one held, and stays.
  const messages = Array.from({ length: 120 }, (_, index) => message(`m${index + 1}`, `Message ${index + 1}: a long chat page.`, { from: index % 2 === 0 && index !== 80 ? "person" : "agent", time: 1_000_000 + index * 60_000 }));
  const w = world(chat({ messages }));
  const asked: unknown[] = [];
  w.answers["readChat"] = (args) => {
    const query = args[1] as { limit?: string; before?: string };
    asked.push(query);
    const end = query.before === undefined ? messages.length : messages.findIndex((entry) => entry.id === query.before);
    const from = Math.max(end - Number(query.limit ?? end), 0);
    const read = { value: { ...chat({ messages: messages.slice(from, end) }), ...(from > 0 ? { earlier: true } : {}) } };
    if (query.before === undefined) return read;
    // Older ones come later on the page's clock, so that the place can be read before they do.
    return { ...read, delay: 5_000 };
  };
  const { app } = await openChat(w, { width: 1000, height: 600 });
  // The chat opens at its end, on its newest messages only.
  await app.waitFor("id:message:m120");
  expect(asked).toEqual([{ limit: "40" }]);
  await app.scroll("id:messages", -100_000);
  await app.waitUntil(() => asked.length === 2);
  expect(asked[1]).toEqual({ limit: "40", before: "m81" });
  const before = boxOf(app, "id:message:m81");
  const next = boxOf(app, "id:message:m82").y;
  expect(app.shows("id:message:m80")).toBe(false);
  await app.wait(5_000);
  // What is read stays where it was, and the older ones are above it.
  expect(boxOf(app, "id:message:m81")).toEqual(before);
  expect(boxOf(app, "id:message:m82").y).toBe(next);
  await app.scroll("id:messages", -300);
  await app.waitFor("id:message:m75");
});

// A round of the step that works in the chat may have begun before the messages the page holds.
test("a round that began before the messages held reads all the earlier ones, then goes there", async () => {
  const messages = Array.from({ length: 120 }, (_, index) => message(`m${index + 1}`, `Message ${index + 1}: a long chat page.`, { from: index % 2 === 0 ? "person" : "agent", time: 1_000_000 + index * 60_000 }));
  const running = task("working", { step: "work", progress: [{ kind: "code", doer: "agent", state: "running", runs: 1, failures: 0, sentBack: 1 }] });
  const w = world(chat({ kind: "task", owner: "t9", task: running, messages }));
  w.answers["readTask"] = () => ({
    value: taskDetail(running, {
      chain: [{ kind: "code", doer: "agent", changes: true, reviews: false }],
      links: [{ number: 1, kind: "code", state: "open", startedAt: 1_000_000 + 4 * 60_000, reenteredAt: [1_000_000 + 100 * 60_000] }],
    }),
  });
  const asked: unknown[] = [];
  w.answers["readChat"] = (args) => {
    const query = args[1] as { limit?: string; before?: string };
    asked.push(query);
    const end = query.before === undefined ? messages.length : messages.findIndex((entry) => entry.id === query.before);
    const from = Math.max(end - Number(query.limit ?? end), 0);
    return { value: { ...chat({ kind: "task", owner: "t9", task: running, messages: messages.slice(from, end) }), ...(from > 0 ? { earlier: true } : {}) } };
  };
  const { app } = await openChat(w, { width: 1000, height: 600, time: 8_000_000 });
  await app.waitFor("id:message:m120");
  await app.press("id:run:1:2");
  await app.press("id:run:1:1");
  // All that is older, with no limit; the round began with the fifth message.
  await app.waitUntil(() => asked.length === 2);
  expect(asked[1]).toEqual({ before: "m81" });
  await app.waitFor("id:message:m5");
});
