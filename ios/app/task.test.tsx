// Headless tests of the opened task page (`nsh test task.test.tsx`): the chat
// live from its stream, the question docked at the foot, a pending task and its
// buttons, the message field, the keyboard, the themes and Chinese. The server
// is a stand-in (./stand-in.ts) and the keychain a map.
import { expect, open, test, type App } from "nsh/test";
import { event, makeStandIn, routes, SERVER, task, TOKEN, type StandIn } from "./stand-in";

const SERVICE = "io.operad.ios.next";
const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const MINUTE = 60_000;

interface Options {
  readonly theme?: string;
  readonly languages?: string[];
}

function openApp(w: StandIn, options: Options = {}): Promise<App> {
  const keychain = new Map<string, string>([[SERVER, TOKEN]]);
  return open("./App.tsx", {
    platform: "ios",
    clock: { time: NOW },
    storage: { settings: JSON.stringify({ address: SERVER }), ...(options.theme === undefined ? {} : { theme: options.theme }) },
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

const detailOf = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  ...task(id, { title: `Task ${id}` }),
  after: [],
  checks: [],
  doneBy: "accept",
  openerMayAccept: false,
  instructions: [],
  reports: [],
  ...extra,
});

const person = (id: string, text: string, time = NOW - 10 * MINUTE) => ({ id, from: "person", text, attachments: [], time });
const agent = (id: string, text: string, extra: Record<string, unknown> = {}) => ({ id, from: "agent", text, attachments: [], time: NOW - 5 * MINUTE, ...extra });

interface ChatOptions {
  readonly messages?: readonly unknown[];
  readonly questions?: readonly unknown[];
  readonly answered?: readonly unknown[];
  readonly state?: string;
  readonly summary?: Record<string, unknown>;
}

/** Puts a task, its detail and its chat in the stand-in, and the task in the Inbox. */
function withTask(w: StandIn, id: string, options: ChatOptions = {}): void {
  const summary = task(id, { title: `Task ${id}`, state: options.state ?? "working", step: "work", model: "anthropic/sonnet", updatedAt: NOW - MINUTE, ...options.summary });
  w.chats[`chat-${id}`] = {
    id: `chat-${id}`,
    kind: "task",
    owner: id,
    agent: "claude",
    task: summary,
    messages: options.messages ?? [person("m1", "Do the work")],
    questions: options.questions ?? [],
    answered: options.answered ?? [],
    lastEventId: "5",
  };
  w.details[id] ??= detailOf(id, summary);
  w.inbox = () => ({ body: { items: [{ kind: "task", task: summary }] } });
}

async function openTask(w: StandIn, id: string, options: Options = {}): Promise<App> {
  const app = await openApp(w, options);
  await app.waitFor(`id:row:task:${id}`);
  await app.press(`id:row:task:${id}`);
  await app.waitFor("id:task-page");
  return app;
}

const clockOf = (app: App) => {
  if (app.clock === null) throw new Error("the test needs a clock");
  return app.clock;
};

test("an opened task shows the person's message, the agent's Markdown with its code and link, and the reply's time and tokens", async () => {
  const w = makeStandIn();
  withTask(w, "t1", {
    messages: [
      person("m1", "手机的 token 作废以后，要能重新配对。"),
      agent("m2", "The server now refuses a **revoked** token. See [the notes](https://example.test/notes).\n\n```ts\nconst x = 1;\n```", { tookMs: 48_000, tokens: 12_000 }),
    ],
  });
  const app = await openTask(w, "t1");
  await app.waitFor("id:message:m2");
  expect(app.texts()).toContain("Task t1");
  expect(app.texts()).toContain("t1");
  expect(app.texts()).toContain("手机的 token 作废以后，要能重新配对。");
  expect(app.shows("id:message:m1")).toBe(true);
  expect(app.shows("id:code-block")).toBe(true);
  expect(app.texts()).toContain("claude");
  expect(app.texts()).toContain("48s · 12k tokens");
  expect(app.shows("id:copy:m2")).toBe(true);
});

/** An agent's reply with steps: thinking, calls (two of one tool in a row), a failed call and a refused one, then words. */
const withSteps = agent("m2", "The module is in desktop/native/.", {
  items: [
    { kind: "thinking", text: "The brief asks for the whole change, so I need the diff first." },
    { kind: "tool", name: "run_command", summary: "git diff --stat main...HEAD", result: "ok" },
    { kind: "tool", name: "read_file", summary: "desktop/app/pages.tsx", result: "ok" },
    { kind: "tool", name: "read_file", summary: "desktop/app/chat.tsx", result: "ok" },
    { kind: "tool", name: "run_command", summary: "nsh test desktop/app --trace", result: "failed", error: "nsh: no display to draw on" },
    { kind: "tool", name: "run_command", summary: "security find-generic-password -s operad", result: "refused", reason: "Reading the keychain is not allowed for this task." },
    { kind: "text", text: "The module is in desktop/native/." },
  ],
});

test("an agent's steps are folded into one line with their counts, open to their list when pressed, and a refused call shows its reason either way", async () => {
  const w = makeStandIn();
  withTask(w, "t1", { messages: [person("m1", "Look"), withSteps] });
  const app = await openTask(w, "t1");
  await app.waitFor("id:run:1:0");
  expect(app.texts()).toContain("6 steps");
  expect(app.texts()).toContain("1 failed");
  expect(app.texts()).toContain("1 refused");
  // Folded: no list, but the refused call and its reason are there.
  expect(app.shows("id:run:1:0:list")).toBe(false);
  expect(app.shows("id:refused:1:0:5")).toBe(true);
  expect(app.texts()).toContain("Reading the keychain is not allowed for this task.");
  expect(app.accessibility("id:run:1:0")?.expanded).toBe(false);
  await app.press("id:run:1:0");
  expect(app.shows("id:run:1:0:list")).toBe(true);
  expect(app.accessibility("id:run:1:0")?.expanded).toBe(true);
  expect(app.texts()).toContain("Thinking");
  expect(app.texts()).toContain("git diff --stat main...HEAD");
  // The two reads in a row are one line with their count; the failed call has its word and its error line.
  expect(app.texts()).toContain("×2");
  expect(app.texts()).toContain("failed");
  expect(app.texts()).toContain("nsh: no display to draw on");
  await app.press("id:run:1:0");
  expect(app.shows("id:run:1:0:list")).toBe(false);
});

test("the chat is live: a step and the words of a reply arrive from the stream, the working line gives way to the words, and the message replaces them", async () => {
  const w = makeStandIn();
  withTask(w, "t1", { messages: [person("m1", "Do the work")] });
  const reply = agent("m2", "All done here.", { time: NOW });
  w.chatStreams["chat-t1"] = {
    body: "",
    parts: [
      { delay: 1_000, body: `data: ${JSON.stringify({ type: "item", index: 0, at: 0, item: { kind: "tool", name: "read_file", summary: "a.ts", result: "running" } })}\n\n` },
      { delay: 2_000, body: `data: ${JSON.stringify({ type: "output", from: 0, text: "Looking at the" })}\n\n` },
      { delay: 3_000, body: `data: ${JSON.stringify({ type: "output", from: 14, text: " tests." })}\n\n` },
      { delay: 4_000, body: event(6, { type: "message", message: reply }) },
    ],
  };
  const app = await openTask(w, "t1");
  await app.waitFor("id:working-line");
  expect(app.texts()).toContain("Thinking");
  expect(w.chatOpened).toEqual(["5"]);
  await clockOf(app).runFor(1_000);
  await app.waitFor("id:output");
  expect(app.texts()).toContain("1 step");
  expect(app.texts()).toContain("Reading");
  await clockOf(app).runFor(2_000);
  await app.waitUntil(() => app.texts().includes("Looking at the tests."));
  // The words arrive: the working line is not drawn beside them.
  expect(app.shows("id:working-line")).toBe(false);
  await clockOf(app).runFor(1_000);
  await app.waitFor("id:message:m2");
  expect(app.shows("id:output")).toBe(false);
  expect(app.texts()).toContain("All done here.");
});

const question = {
  id: "q1",
  text: "When a phone's token is revoked, what should the app do with the chats it already shows?",
  askedAt: NOW - 2 * MINUTE,
  freeText: true,
  choices: [
    { label: "Clear them and show Pair", description: "Nothing from the server stays on the phone." },
    { label: "Keep them, read only", description: "The person can still read, but not send." },
  ],
};

/** A working task that asks `question`, with the question in the Inbox. */
function asking(w: StandIn, extra: Record<string, unknown> = {}): void {
  withTask(w, "t1", { questions: [{ ...question, ...extra }], messages: [person("m1", "Do the work"), agent("m2", "I have a question.")] });
  const summary = task("t1", { title: "Task t1", state: "working", step: "work", updatedAt: NOW });
  w.inbox = () => ({ body: { items: [{ kind: "question", chat: "chat-t1", question: { ...question, ...extra }, task: summary }] } });
  w.answers["/v1/chats/chat-t1/questions/q1/answer"] = () => ({ body: { chat: "chat-t1", question: "q1" } });
}

const openAsking = async (w: StandIn, options: Options = {}): Promise<App> => {
  const app = await openApp(w, options);
  await app.waitFor("id:row:question:chat-t1:q1");
  await app.press("id:row:question:chat-t1:q1");
  await app.waitFor("id:question-card:q1");
  return app;
};

test("the question is docked at the foot with its options and its answer field, in place of the message field, and an option sends its label", async () => {
  const w = makeStandIn();
  asking(w);
  const app = await openAsking(w);
  expect(app.texts()).toContain(question.text);
  expect(app.texts()).toContain("Clear them and show Pair");
  expect(app.texts()).toContain("Nothing from the server stays on the phone.");
  expect(app.shows("id:answer:q1")).toBe(true);
  expect(app.shows("id:message-field")).toBe(false);
  expect(app.viewStyle("id:question-card:q1")?.cornerRadii).toEqual([20, 20, 20, 20]);
  expect(app.viewStyle("id:choice:q1:0")?.cornerRadii).toEqual([12, 12, 12, 12]);
  // The chat above it is still there and the dock is below it.
  const dock = app.layout("id:question-dock");
  const list = app.layout("id:messages");
  expect(dock !== null && list !== null && dock.y >= list.y + list.height - 1).toBe(true);
  await app.press("id:choice:q1:1");
  await app.waitUntil(() => w.posts.length === 1);
  expect(w.posts[0]?.path).toBe("/v1/chats/chat-t1/questions/q1/answer");
  expect(JSON.parse(w.posts[0]?.body ?? "{}")).toEqual({ choice: "Keep them, read only" });
  // The answer shows in place and the message field takes the dock's place.
  await app.waitFor("id:ended:q1");
  expect(app.texts()).toContain("Answered: Keep them, read only");
  await app.waitFor("id:message-field");
  expect(app.shows("id:question-card:q1")).toBe(false);
});

test("a half-written answer stays when the question's item changes and when the page is left and opened again", async () => {
  const w = makeStandIn();
  asking(w);
  w.streams.push({ body: "", parts: [{ body: event(1, { type: "question", chat: "chat-t1", question: "q1" }), delay: 5_000 }] });
  const app = await openAsking(w);
  await app.type("id:answer:q1", "half-written");
  // The Inbox's item for the question changes under the open page (a change on the stream reads the Inbox again).
  w.inbox = () => ({ body: { items: [{ kind: "question", chat: "chat-t1", question: { ...question, text: "Changed text?" }, task: task("t1", { title: "Task t1", state: "working", updatedAt: NOW }) }] } });
  await clockOf(app).runFor(5_000);
  await app.waitUntil(() => w.inboxReads >= 2);
  expect(app.value("id:answer:q1")).toBe("half-written");
  await app.press("id:back");
  await app.waitFor("id:inbox-list");
  await app.press("id:row:question:chat-t1:q1");
  await app.waitFor("id:answer:q1");
  expect(app.value("id:answer:q1")).toBe("half-written");
  await app.press("id:submit-answer:q1");
  await app.waitUntil(() => w.posts.length === 1);
  expect(JSON.parse(w.posts[0]?.body ?? "{}")).toEqual({ text: "half-written" });
  // Once answered the draft is gone: the question does not come back with its words.
  await app.waitFor("id:message-field");
});

test("the server's refusal of an answer is shown in its words and the answer stays in the field", async () => {
  const w = makeStandIn();
  asking(w);
  w.answers["/v1/chats/chat-t1/questions/q1/answer"] = () => ({ status: 409, body: { message: "The question is closed." } });
  const app = await openAsking(w);
  await app.type("id:answer:q1", "my answer");
  await app.press("id:submit-answer:q1");
  await app.waitFor("id:answer-refusal:q1");
  expect(app.texts()).toContain("The question is closed.");
  expect(app.value("id:answer:q1")).toBe("my answer");
  expect(app.shows("id:question-card:q1")).toBe(true);
});

test("a question with several choices is answered with the ones picked and the typed words; a yes or no question has two buttons", async () => {
  const w = makeStandIn();
  asking(w, { multiple: true });
  const app = await openAsking(w);
  await app.press("id:choice:q1:0");
  await app.press("id:choice:q1:1");
  expect(app.accessibility("id:choice:q1:0")?.selected).toBe(true);
  await app.press("id:choice:q1:0");
  expect(app.accessibility("id:choice:q1:0")?.selected).toBe(false);
  await app.type("id:answer:q1", "and more");
  await app.press("id:submit-answer:q1");
  await app.waitUntil(() => w.posts.length === 1);
  expect(JSON.parse(w.posts[0]?.body ?? "{}")).toEqual({ choices: ["Keep them, read only"], text: "and more" });

  const yn = makeStandIn();
  asking(yn, { choices: undefined, freeText: undefined });
  const second = await openAsking(yn);
  expect(second.shows("id:answer:q1")).toBe(false);
  await second.press("id:yes:q1");
  await second.waitUntil(() => yn.posts.length === 1);
  expect(JSON.parse(yn.posts[0]?.body ?? "{}")).toEqual({ allow: true });
});

const pendingDetail = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  check: { passed: true, current: true },
  review: { id: "r1", state: "done", commit: "abc", findings: [] },
  links: [{ number: 1, kind: "check", state: "passed", startedAt: 1_000, endedAt: 229_000 }],
  ...extra,
});

/** A pending task t1 with its check, its review and a queued task that waits for it. */
function pending(w: StandIn, detail: Record<string, unknown> = {}): void {
  withTask(w, "t1", { state: "pending", messages: [person("m1", "Do the work"), agent("m2", "Done, the checks pass.", { tookMs: 228_000, tokens: 86_000 })] });
  w.details["t1"] = detailOf("t1", { title: "Task t1", state: "pending", ...pendingDetail(detail) });
  w.queued = [task("t5", { title: "Desktop on nsh: shell, pairing, pages, inbox", state: "queued", reason: "waiting for t1" })];
  w.answers["/v1/tasks/t1/done"] = () => ({ body: task("t1", { title: "Task t1", state: "working", step: "merge" }) });
  w.answers["/v1/tasks/t1/run-checks-again"] = () => ({ body: task("t1", { title: "Task t1", state: "working", step: "check" }) });
  w.answers["/v1/tasks/t1/close"] = () => ({ body: task("t1", { title: "Task t1", state: "closed" }) });
}

test("a pending task shows the card of Checks, Review and After it, and Run checks again and Done above the message field", async () => {
  const w = makeStandIn();
  pending(w);
  const app = await openTask(w, "t1");
  await app.waitFor("id:meta-after");
  expect(app.texts()).toContain("Checks");
  expect(app.texts()).toContain("passed");
  expect(app.texts()).toContain("3m 48s");
  expect(app.texts()).toContain("Review");
  expect(app.texts()).toContain("no findings");
  expect(app.texts()).toContain("After it");
  expect(app.texts()).toContain("Desktop on nsh: shell, pairing, pages, inbox");
  expect(app.texts()).toContain("Pending");
  expect(app.viewStyle("id:task-card")?.cornerRadii).toEqual([20, 20, 20, 20]);
  const again = app.layout("id:runChecksAgain");
  const done = app.layout("id:done");
  const field = app.layout("id:message-field");
  expect(again !== null && done !== null && field !== null).toBe(true);
  if (again === null || done === null || field === null) return;
  expect(again.height).toBe(52);
  expect(done.height).toBe(52);
  expect(again.y).toBe(done.y);
  expect(done.y + done.height).toBeLessThanOrEqual(field.y);
  expect(field.height).toBe(52);
  // Close is in More, not among the buttons.
  expect(app.shows("id:close")).toBe(false);
  expect(app.shows("id:more")).toBe(true);
});

test("Done and Run checks again make their calls, and the task then shows what the server answered", async () => {
  const w = makeStandIn();
  pending(w);
  const app = await openTask(w, "t1");
  await app.waitFor("id:done");
  await app.press("id:runChecksAgain");
  await app.waitUntil(() => w.posts.length === 1);
  expect(w.posts[0]?.path).toBe("/v1/tasks/t1/run-checks-again");
  await app.waitUntil(() => app.texts().includes("Running checks"));
  expect(app.shows("id:done")).toBe(false);

  const second = makeStandIn();
  pending(second);
  const again = await openTask(second, "t1");
  await again.waitFor("id:done");
  await again.press("id:done");
  await again.waitUntil(() => second.posts.length === 1);
  expect(second.posts[0]?.path).toBe("/v1/tasks/t1/done");
  expect(JSON.parse(second.posts[0]?.body ?? "{}")).toEqual({});
  // The task that waited for it starts after it: the line says so.
  await again.waitFor("id:status");
  expect(again.texts()).toContain("Merging. When it is merged, Desktop on nsh: shell, pairing, pages, inbox starts.");
});

test("a refusal of the server is shown in its words above the buttons", async () => {
  const w = makeStandIn();
  pending(w);
  w.answers["/v1/tasks/t1/done"] = () => ({ status: 409, body: { message: "task \"t1\" is not waiting for you" } });
  const app = await openTask(w, "t1");
  await app.waitFor("id:done");
  await app.press("id:done");
  await app.waitFor("id:refusal");
  expect(app.texts()).toContain('task "t1" is not waiting for you');
  expect(app.shows("id:done")).toBe(true);
});

test("accepting past findings asks again, with the server's reason, and Done anyway sends the confirmation", async () => {
  const w = makeStandIn();
  pending(w, { review: { id: "r1", state: "done", commit: "abc", findings: [{ severity: "major", file: "src/a.ts", line: 12, summary: "The token is logged", fix: "Do not log it" }, { severity: "nit", file: "src/b.ts", line: 3, summary: "A name", fix: "" }] } });
  const reason = 'task "t1" has major or critical findings; reply to the task to fix them, or a person can confirm to accept past them';
  w.answers["/v1/tasks/t1/done"] = (body) =>
    JSON.parse(body).pastReviewFindings === true ? { body: task("t1", { state: "working", step: "merge" }) } : { status: 409, body: { message: reason } };
  const app = await openTask(w, "t1");
  await app.waitFor("id:finding:0");
  expect(app.texts()).toContain("The token is logged");
  expect(app.texts()).toContain("src/a.ts:12");
  await app.press("id:done");
  await app.waitFor("id:risk-done");
  expect(app.texts()).toContain(reason);
  // While the question stands, the buttons of the call stand aside.
  expect(app.shows("id:done")).toBe(false);
  expect(w.posts.length).toBe(1);
  await app.press("id:cancel-done");
  expect(app.shows("id:risk-done")).toBe(false);
  expect(app.shows("id:done")).toBe(true);
  await app.press("id:done");
  await app.waitFor("id:confirm-done");
  await app.press("id:confirm-done");
  await app.waitUntil(() => w.posts.length === 3);
  expect(JSON.parse(w.posts[2]?.body ?? "{}")).toEqual({ pastReviewFindings: true });
});

test("Done on failed checks asks first, without a call, and says why; Done anyway sends the confirmation", async () => {
  const w = makeStandIn();
  pending(w, { check: { passed: false, current: true, reason: "2 tests failed", logTail: "FAIL a.test.ts\nexpected 1 to be 2" } });
  const app = await openTask(w, "t1");
  await app.waitFor("id:check-failure");
  expect(app.texts()).toContain("failed");
  expect(app.texts()).toContain("2 tests failed");
  expect(app.shows("id:bar:bad")).toBe(true);
  // The failed check leaves Done raised and not filled: one filled button only.
  await app.press("id:done");
  await app.waitFor("id:risk-done");
  expect(w.posts.length).toBe(0);
  await app.press("id:confirm-done");
  await app.waitUntil(() => w.posts.length === 1);
  expect(JSON.parse(w.posts[0]?.body ?? "{}")).toEqual({ pastFailedChecks: true });
});

test("Close is in More and asks before it closes the task", async () => {
  const w = makeStandIn();
  pending(w);
  const app = await openTask(w, "t1");
  await app.waitFor("id:more");
  await app.press("id:more");
  await app.press("id:more:close");
  await app.waitFor("id:risk-close");
  expect(app.texts()).toContain("A closed task cannot be opened again.");
  expect(w.posts.length).toBe(0);
  await app.press("id:cancel-close");
  expect(app.shows("id:risk-close")).toBe(false);
  await app.press("id:more");
  await app.press("id:more:close");
  await app.press("id:confirm-close");
  await app.waitUntil(() => w.posts.length === 1);
  expect(w.posts[0]?.path).toBe("/v1/tasks/t1/close");
  await app.waitUntil(() => app.texts().includes("Closed"));
  // A closed task offers no action: the buttons and More go.
  expect(app.shows("id:done")).toBe(false);
  expect(app.shows("id:more")).toBe(false);
});

test("the message field has the text and the send button, sends the person's words, and shows a refusal in the server's words", async () => {
  const w = makeStandIn();
  withTask(w, "t1", { messages: [person("m1", "Do the work")] });
  w.answers["/v1/chats/chat-t1/messages"] = (body) => ({
    body: { chat: "chat-t1", delivered: true, message: { id: "m-sent", from: "person", text: JSON.parse(body).text, attachments: [], time: NOW } },
  });
  const app = await openTask(w, "t1");
  await app.waitFor("id:draft");
  expect(app.shows("id:message-field")).toBe(true);
  // No model menu, no context ring, no waiting messages, no add-a-file button.
  expect(app.shows("id:model-name")).toBe(false);
  expect(app.shows("id:context-ring")).toBe(false);
  expect(app.layout("id:message-field")?.height).toBe(52);
  expect(app.layout("id:send")?.width).toBe(44);
  await app.type("id:draft", "Please also add a test");
  await app.press("id:send");
  await app.waitUntil(() => w.posts.length === 1);
  expect(JSON.parse(w.posts[0]?.body ?? "{}")).toEqual({ text: "Please also add a test" });
  await app.waitFor("id:message:m-sent");
  expect(app.value("id:draft")).toBe("");
  // An empty field sends nothing.
  await app.press("id:send");
  expect(w.posts.length).toBe(1);

  w.answers["/v1/chats/chat-t1/messages"] = () => ({ status: 409, body: { message: "The task is closed." } });
  await app.type("id:draft", "One more");
  await app.press("id:send");
  await app.waitFor("id:send-refusal");
  expect(app.texts()).toContain("The task is closed.");
  expect(app.value("id:draft")).toBe("One more");
});

test("the keyboard lifts the message field and the question above it", async () => {
  const w = makeStandIn();
  withTask(w, "t1", { messages: [person("m1", "Do the work")] });
  const app = await openTask(w, "t1");
  await app.waitFor("id:message-field");
  const height = app.layout("id:foot")?.height ?? 0;
  const rest = app.layout("id:message-field");
  await app.setKeyboardHeight(300);
  const raised = app.layout("id:message-field");
  expect(rest !== null && raised !== null).toBe(true);
  if (rest === null || raised === null) return;
  expect(raised.y + raised.height).toBeLessThanOrEqual(rest.y + rest.height - 300 + 40);
  expect(app.layout("id:foot")?.height ?? 0).toBeGreaterThanOrEqual(height);
  await app.setKeyboardHeight(0);
  expect(app.layout("id:message-field")?.y).toBe(rest.y);

  const asked = makeStandIn();
  asking(asked);
  const second = await openAsking(asked);
  const card = second.layout("id:question-card:q1");
  await second.setKeyboardHeight(300);
  const lifted = second.layout("id:question-card:q1");
  expect(card !== null && lifted !== null).toBe(true);
  if (card === null || lifted === null) return;
  expect(lifted.y + lifted.height).toBeLessThanOrEqual(card.y + card.height - 300 + 40);
});
