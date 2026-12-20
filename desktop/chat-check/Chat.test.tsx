// `nsh test`: the chat page on a fake of the generated client (./App.tsx).
// The test plays the server: it answers each request and sends each chat
// stream's events. The app's clock is manual: only `app.wait` moves it.
import { expect, open, test } from "nsh/test";

interface Call {
  readonly name: string;
  readonly args: readonly unknown[];
}

type Answer = { readonly value: unknown } | { readonly refusal: { readonly status: number; readonly message: string } };

const message = (id: string, text: string, extra: Record<string, unknown> = {}) => ({ id, from: "agent", text, attachments: [], time: 1, ...extra });

const task = (state: string, extra: Record<string, unknown> = {}) => ({
  id: "t9",
  title: "Fix the login page",
  owner: { type: "project", id: "p1" },
  state,
  queue: "default",
  chat: "chat-task-aaaa",
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});

const chat = (extra: Record<string, unknown> = {}) => ({
  id: "chat-task-aaaa",
  kind: "bot",
  owner: "scout",
  agent: "claude",
  messages: [message("m1", "Fix the login page", { from: "person" })],
  questions: [],
  answered: [],
  lastEventId: "5",
  ...extra,
});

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
  /** Answers by request name; a request with none gets `{}`. */
  readonly answers: Record<string, (args: readonly unknown[]) => Answer | Promise<Answer>>;
}

function world(read: unknown = chat()): World {
  return { read, calls: [], routes: [], refusals: [], selected: [], builds: [], answers: {} };
}

/** Stands in for the native module's mermaid: what it answers each source with, and the sources it was given. */
interface Drawing {
  readonly sources: string[];
  readonly draw: (source: string) => string;
}

async function openChat(
  w: World,
  drawing?: Drawing,
  viewport?: { readonly width?: number; readonly height?: number; readonly time?: number; readonly reducedMotion?: boolean; readonly clipboardFails?: boolean },
) {
  const app = await open("./App.tsx", {
    platform: "macos",
    ...(viewport?.width === undefined ? {} : { width: viewport.width }),
    ...(viewport?.height === undefined ? {} : { height: viewport.height }),
    ...(viewport?.reducedMotion === undefined ? {} : { reducedMotion: viewport.reducedMotion }),
    clock: viewport?.time === undefined ? {} : { time: viewport.time },
    ...(drawing === undefined && viewport?.clipboardFails !== true
      ? {}
      : {
          modules: {
            ...(drawing === undefined
              ? {}
              : {
                  "nsh-mermaid": {
                    "Mermaid.render": (source: string) => {
                      drawing.sources.push(source);
                      return drawing.draw(source);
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
        left: () => markLeft(),
        refusal: (message: unknown) => void w.refusals.push(String(message)),
        builds: (counts: unknown) => void w.builds.push({ ...(counts as Record<string, number>) }),
        selected: (texts: unknown) => void w.selected.push(Array.isArray(texts) ? texts.map(String) : []),
      },
    },
  });
  const named = (name: string): Call[] => w.calls.filter((call) => call.name === name);
  let markLeft: () => void = () => undefined;
  const left = new Promise<void>((resolve) => {
    markLeft = resolve;
  });
  /** Sends one event on the n-th stream (from 1). */
  const push = (connect: number, data: unknown, id?: string): Promise<void> =>
    app.host.send("event", { connect, text: `${id === undefined ? "" : `id: ${id}\n`}data: ${JSON.stringify(data)}\n\n` });
  const end = (connect: number): Promise<void> => app.host.send("event", { connect, end: true });
  return { app, named, push, end, left };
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

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>';
const MERMAID = ["Here is the flow.", "", "```mermaid", "flowchart TD", "  A --> B", "```"].join("\n");
const showsCode = (app: Awaited<ReturnType<typeof openChat>>["app"]): boolean => app.texts().some((line) => line.includes("flowchart TD"));

test("a mermaid block the native module refuses shows as code, with no diagram", async () => {
  const drawing: Drawing = {
    sources: [],
    draw: () => {
      throw new Error("the diagram could not be drawn");
    },
  };
  const w = world(chat({ messages: [message("m1", MERMAID)] }));
  const { app } = await openChat(w, drawing);
  await app.waitFor("id:message:m1");
  await app.waitUntil(() => drawing.sources.length === 1);
  await app.wait(0);
  expect(drawing.sources).toEqual(["flowchart TD\n  A --> B"]);
  expect(app.shows("id:diagram")).toBe(false);
  expect(showsCode(app)).toBe(true);
});

test("while a reply is written its mermaid block shows as code; once the message comes it is drawn", async () => {
  const drawing: Drawing = { sources: [], draw: () => SVG };
  const w = world();
  const { app, named, push } = await openChat(w, drawing);
  await app.waitUntil(() => named("chatEvents").length === 1);
  await push(1, { type: "output", from: 0, text: MERMAID });
  await app.waitFor("id:output");
  await app.waitUntil(() => showsCode(app));
  expect(drawing.sources).toEqual([]);
  expect(app.shows("id:diagram")).toBe(false);
  await push(1, { type: "message", message: message("m2", MERMAID) }, "6");
  await app.waitFor("id:diagram");
  expect(drawing.sources).toEqual(["flowchart TD\n  A --> B"]);
});

test("a page left mid-stream asks for nothing more", async () => {
  const w = world();
  const { app, named, end } = await openChat(w);
  await app.waitUntil(() => named("chatEvents").length === 1);
  await app.host.send("leave");
  await end(1);
  await app.wait(60_000);
  expect(named("chatEvents").length).toBe(1);
  expect(w.calls.map((call) => call.name)).toEqual(["readChat", "chatEvents"]);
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
  expect(w.calls.map((call) => call.name)).toEqual(["readChat", "chatEvents", "sendMessage"]);
});

test("a page left before the server refuses the reply shows no refusal", async () => {
  const w = world();
  const { app, named, left } = await openChat(w);
  w.answers["sendMessage"] = async () => {
    await app.host.send("leave");
    await left;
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
    value: {
      ...task("working", { step: "work" }),
      after: [],
      checks: [],
      doneBy: "accept",
      openerMayAccept: false,
      instructions: ["Fix the bug"],
      brief: ".operad/brief/work.md",
      reports: [],
    },
  });
  const { app } = await openChat(w);
  await app.waitFor("id:brief:m1");
  expect(app.shows("id:brief:m1 >> text:Brief")).toBe(true);
  expect(app.shows("id:brief:m1 >> text:.operad/brief/work.md")).toBe(true);
  expect(app.shows("id:message:m1 >> text:Fix the bug")).toBe(true);
  expect(app.shows("id:brief-body:m1")).toBe(false);
  expect(app.texts().some((line) => line.includes("Never skip tests"))).toBe(false);
  expect(app.texts().some((line) => line.includes("Commit your changes"))).toBe(false);
  await app.press("id:brief:m1");
  await app.waitFor("id:brief-body:m1");
  expect(app.texts().some((line) => line.includes("Never skip tests"))).toBe(true);
  expect(app.texts().some((line) => line.includes("Commit your changes before finishing."))).toBe(true);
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
  w.answers["readTask"] = () => ({ value: { ...task("working", { step: "work" }), after: [], checks: [], doneBy: "accept", openerMayAccept: false, instructions: ["Fix the bug"], brief: ".operad/brief/work.md", reports: [] } });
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
  expect(app.viewStyle("id:send")?.backgroundColor).toBe("#f4f4f6ff");
  await app.type("id:draft", "hello");
  await app.waitUntil(() => app.viewStyle("id:send")?.backgroundColor !== "#f4f4f6ff");
});

test("an agent's message shows a round first-letter mark and a Copy button that copies its Markdown source", async () => {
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
  // Round mark with uppercase first letter before agent name; none on person messages.
  expect(app.shows("id:mark:m2 >> text:C")).toBe(true);
  expect(app.viewStyle("id:mark:m2")?.cornerRadii).toEqual([9999, 9999, 9999, 9999]);
  expect(app.viewStyle("id:mark:m2")?.backgroundColor).toBe("#f4f4f6ff");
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

test("a task chat shows Checks and After it metadata rows from readTask and queued tasks", async () => {
  const w = world(chat({ kind: "task", owner: "t9", task: task("pending", { reason: "Waiting for acceptance" }) }));
  w.answers["readTask"] = () => ({
    value: {
      ...task("pending", { reason: "Waiting for acceptance" }),
      after: [],
      checks: ["bun test"],
      doneBy: "accept",
      openerMayAccept: false,
      instructions: [],
      reports: [],
      check: { passed: false, current: true, reason: "test failed", logTail: "assertion failed at line 42" },
    },
  });
  w.answers["listTasks"] = () => ({
    value: {
      tasks: [task("queued", { id: "t10", title: "Next step", reason: "waiting for tasks: t9" })],
    },
  });
  const { app } = await openChat(w);
  await app.waitFor("id:meta-checks");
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
      value: {
        ...pendingTask,
        after: [],
        checks: ["bun test"],
        doneBy: "accept",
        openerMayAccept: false,
        instructions: ["Fix the bug"],
        brief: ".operad/brief/work.md",
        reports: [],
        check: { passed: true, current: true },
      },
    };
  };
  const { app, named, push } = await openChat(w);
  await app.waitFor("id:detail-error");
  expect(app.shows("id:detail-error >> text:task store unavailable")).toBe(true);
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
      value: {
        ...pendingTask,
        after: [],
        checks: ["bun test"],
        doneBy: "accept",
        openerMayAccept: false,
        instructions: ["Fix the bug"],
        brief: ".operad/brief/work.md",
        reports: [],
        check: { passed: true, current: true },
      },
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
    value: {
      ...task("pending", { reason: "its checks failed twice" }),
      after: [],
      checks: ["bun test"],
      doneBy: "accept",
      openerMayAccept: false,
      instructions: [],
      reports: [],
      check: {
        passed: false,
        current: true,
        reason: "2 tests failed in verify.sh",
        logTail: logLines.join("\n"),
      },
    },
  });
  const { app } = await openChat(w, undefined, { width: 700, height: 500 });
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
  await app.scroll("id:messages", -100_000);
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
    value: {
      ...pendingTask,
      after: [],
      checks: ["bun test"],
      doneBy: "accept",
      openerMayAccept: false,
      instructions: [],
      reports: [],
      check: { passed: false, current: true, reason: "test failed", logTail: "FAIL old.test.ts" },
    },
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

const step = (name: string, summary: string, extra: Record<string, unknown> = {}) => ({ kind: "tool", name, summary, result: "ok", ...extra });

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
  const { app } = await openChat(w, undefined, { width: 700, height: 500 });
  await app.waitFor("id:messages");
  await app.scroll("id:messages", -100_000);
  await app.waitFor("id:run:1:0");
  await app.waitUntil(() => app.layout("id:run:1:0")?.clipped === false);
  expect(app.shows("id:run:1:0 >> text:140 steps")).toBe(true);
  expect(app.shows("id:run:1:0:list")).toBe(false);
  await app.press("id:run:1:0");
  await app.waitFor("id:run:1:0:list");
  const list = app.layout("id:run:1:0:list");
  // All 140 call lines are laid out in the page, far past the old 13-line cap.
  expect(list !== null && list.height > 140 * 20).toBe(true);
  // The run's line sticks to the top of the scrolling area on the sheet's background.
  expect(app.viewStyle("id:run:1:0")?.backgroundColor).toBe("#ffffffff");
  // Both ends of the run are reachable by scrolling the page.
  await app.waitFor("id:call:1:0:139");
  await app.waitUntil(() => app.layout("id:call:1:0:139")?.clipped === false);
  await app.scroll("id:messages", -100_000);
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
  // A failed call shows its summary, "failed" and the error line under it.
  expect(app.shows("id:call:1:0:4 >> text:nsh test")).toBe(true);
  expect(app.shows("id:call:1:0:4 >> text:failed")).toBe(true);
  expect(app.shows("id:call:1:0:4:why")).toBe(true);
  expect(app.shows("text:nsh: no display to draw on")).toBe(true);
});

test("the header scrolls with the page under the fixed top bar; once the title leaves view the top bar shows it with the id, steps, state and an edge line, and restores on return", async () => {
  const messages = Array.from({ length: 20 }, (_, index) =>
    message(`m${index + 1}`, `Message ${index + 1}: a long chat page.`, { from: index % 2 === 0 ? "person" : "agent", time: 1_000_000 + index * 60_000 }),
  );
  const w = world(chat({ kind: "task", owner: "t9", task: task("pending", { title: "Fix the login page", reason: "waiting for acceptance" }), messages }));
  const { app } = await openChat(w, undefined, { width: 1000, height: 600 });
  await app.waitFor("id:message:m20");
  // Opening at the newest message leaves the big title above the viewport: second form.
  expect(app.layout("id:title")?.clipped).toBe(true);
  expect(app.shows("id:toolbar-task >> text:Fix the login page")).toBe(true);
  expect(app.shows("id:toolbar-task >> text:Pending")).toBe(true);
  expect(app.shows("id:toolbar >> id:steps:t9")).toBe(true);
  expect(app.shows("id:toolbar-task >> id:id:t9")).toBe(true);
  expect(app.viewStyle("id:toolbar")?.borderWidths).toEqual([0, 0, 1, 0]);
  expect(app.viewStyle("id:toolbar")?.borderColors?.[2]).toBe("#e6e6eaff");
  const field = app.layout("id:message-field");
  // Scrolling back until the big title is in view restores the first form and removes the line.
  await app.scroll("id:messages", -100_000);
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
    value: {
      ...queuedTask,
      after: [],
      checks: [],
      doneBy: "accept",
      openerMayAccept: false,
      instructions: ["First instruction", "Second instruction"],
      reports: [],
    },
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
    value: {
      ...startedTask,
      after: [],
      checks: [],
      doneBy: "accept",
      openerMayAccept: false,
      instructions: ["First instruction", "Second instruction"],
      reports: [],
    },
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
  const { app } = await openChat(w, undefined, { width: 700, height: 600 });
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
  const { app: shortApp } = await openChat(shortWorld, undefined, { width: 700, height: 600 });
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
  const opened = await openChat(w, undefined, { width: 1000, height: 800 });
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
  await app.press("id:run:40:0");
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
  await app.press("id:run:40:0");
  await app.waitFor("id:run:40:0:list", { state: "gone" });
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
  w.answers["readTask"] = () => ({ value: { ...task("working"), after: [], checks: [], doneBy: "accept", openerMayAccept: true, instructions: [], reports: [], updatedAt: (reads += 1) } });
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
  const w = world(chat({ model: "anthropic/opus", context: { used: 38_000, window: 100_000 } }));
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
  // Nothing of the bot chat's field is drawn: no file, no menu, no waiting strip.
  expect(app.shows("id:attach")).toBe(false);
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
    value: {
      ...running,
      after: [],
      checks: [],
      doneBy: "accept",
      openerMayAccept: false,
      instructions: [],
      reports: [],
      links: [{ number: 1, kind: "code", state: "open", startedAt: 869_750 }],
    },
  });
  const { app, push } = await openChat(w, undefined, { time: 1_000_000 });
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
  const { app } = await openChat(w, undefined, { reducedMotion: true });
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
    value: {
      ...running,
      after: [],
      checks: [],
      doneBy: "accept",
      openerMayAccept: false,
      instructions: [],
      reports: [],
      links: [{ number: 1, kind: "code", state: "open", startedAt: 0 }],
    },
  });
  const { app, push } = await openChat(w, undefined, { width: 1000, height: 600, time: 100_000 });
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
  await app.scroll("id:messages", -100_000);
  await app.waitUntil(() => {
    const now = app.layout("id:working-line");
    return now === null || now.clipped;
  });
  await app.scroll("id:messages", 100_000);
  await app.waitUntil(() => app.layout("id:working-line")?.clipped === false);
  expect(app.accessibility("id:working-line")?.role).toBe("status");
});

// A task's id in a chat's text is a chip (boards Chat and ChipCopy; 261219-7tv3).
const held = (id: string, state: string, extra: Record<string, unknown> = {}) => task(state, { id, chat: `chat-${id}`, ...extra });
const A = "261219-aaaa";
const B = "261219-bbbb";
const chipOf = (id: string) => `id:chip:${id}`;
const idOf = (id: string) => `id:chip-id:${id}`;
const stepsOf = (id: string) => `id:chip-steps:${id}`;

/** A chat whose first message is `text`, shown with the tasks the app holds. */
async function openChips(text: string, tasks: readonly Record<string, unknown>[], messages: readonly unknown[] = [], clipboardFails = false) {
  const w = world(chat({ messages: [message("m1", text), ...messages] }));
  const opened = await openChat(w, undefined, { width: 900, height: 600, time: 1_000_000, ...(clipboardFails ? { clipboardFails } : {}) });
  await opened.app.waitFor("id:message:m1");
  if (tasks.length > 0) {
    await opened.app.host.send("known", tasks);
    await opened.app.waitFor(chipOf(String((tasks[0] as { id: unknown }).id)));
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

test("the chip is as the board draws it: 21px, fill, radius 6, steps 7 by 4 and 2 apart in 34px, the id 7px after them, mono 12px", async () => {
  const { app } = await openChips(`See ${A}.`, [held(A, "working", { step: "check" })]);
  const chip = app.layout(chipOf(A));
  const steps = app.layout(`${chipOf(A)} >> id:steps:${A}`);
  const id = app.layout(`${chipOf(A)} >> text:${A}`);
  expect(chip?.height).toBe(21);
  expect(app.viewStyle(chipOf(A))).toMatchObject({ backgroundColor: "#f4f4f6ff", cornerRadii: [6, 6, 6, 6] });
  expect(chip !== null && steps !== null && id !== null).toBe(true);
  if (chip !== null && steps !== null && id !== null) {
    expect(steps.x).toBe(chip.x + 7);
    expect(steps.width).toBe(34);
    expect(id.x).toBe(steps.x + steps.width + 7);
    expect(chip.width).toBe(id.x + id.width + 7 - chip.x);
  }
  const bars = barFrames(app.layoutTree(), A);
  expect(bars.map((bar) => bar.testID)).toEqual(["bar:done", "bar:done", "bar:now", "bar:todo"]);
  for (const [index, bar] of bars.entries()) {
    expect([bar.width, bar.height]).toEqual([7, 4]);
    if (index > 0) expect(bar.x - (bars[index - 1]?.x ?? 0)).toBe(9);
  }
  expect(app.spanStyle(`${chipOf(A)} >> text:${A}`)).toMatchObject({ fontFamily: "JetBrains Mono", fontSize: 12, color: "#1a1a1eff" });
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
  expect(part !== null && mark !== null && mark.x - (part.x + 7)).toBe(11);
  expect(app.layout(chipOf(A))).toEqual(rest);
  expect(app.layout("id:message:m1")).toEqual(after);
  await app.hover(idOf(A));
  expect(app.count(`${chipOf(A)} >> id:steps:${A}`)).toBe(1);
  expect(app.count(`id:chip-copy-mark:${A}`)).toBe(0);
  await app.hover("id:messages");
  expect(app.viewStyle(chipOf(A))?.backgroundColor).toBe("#f4f4f6ff");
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
  expect(app.count(`id:chip-copied:${A}`)).toBe(0);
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
    message("m3", `Session: ${A}, and 261219-cccc.`, { from: "session" }),
    message("m4", `Server: \`${A}\`.`, { from: "server" }),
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
