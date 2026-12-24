// Headless tests of the opened task page (`nsh test task.test.tsx`): the chat
// live from its stream, the question docked at the foot, a pending task and its
// buttons, the message field, the keyboard, the themes and Chinese. The server
// is a stand-in (./stand-in.ts) and the keychain a map.
import { expect, open, test, type App } from "nsh/test";
import { openPhone } from "./test-app";
import { OTHER_SERVER, SERVER, TOKEN, event, makeStandIn, routes, type StandIn } from "./stand-in";
import { bot, chat, message, task, taskDetail } from "../../desktop/test/fixtures";
import type { AnsweredQuestion, LinkProgress, Message, Question, TaskDetail, TaskState, TaskSummary } from "../../desktop/src/api/operad-api";

const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const MINUTE = 60_000;

interface Options {
  // A second server the phone can be paired with.
  readonly other?: StandIn;
  readonly theme?: string;
  readonly languages?: string[];
  readonly fontScale?: number;
}

function openApp(w: StandIn, options: Options = {}): Promise<App> {
  return openPhone("./App.tsx", w, {
    clock: { time: NOW },
    storage: { settings: JSON.stringify({ address: SERVER }), ...(options.theme === undefined ? {} : { theme: options.theme }) },
    network: { ...routes(w), ...(options.other === undefined ? {} : routes(options.other, OTHER_SERVER)) },
    languages: options.languages,
    ...(options.fontScale === undefined ? {} : { fontScale: options.fontScale }),
  });
}

const detailOf = (id: string, extra: Partial<TaskDetail> = {}): TaskDetail => taskDetail(task(id, { title: `Task ${id}` }), extra);

const person = (id: string, text: string, time = NOW - 10 * MINUTE) => message(id, text, { from: "person", time });
const agent = (id: string, text: string, extra: Partial<Message> = {}) => message(id, text, { time: NOW - 5 * MINUTE, ...extra });

interface ChatOptions {
  readonly messages?: readonly Message[];
  readonly questions?: readonly Question[];
  readonly answered?: readonly AnsweredQuestion[];
  readonly state?: TaskState;
  readonly agent?: string;
  readonly summary?: Partial<TaskSummary>;
}

/** Puts a task, its detail and its chat in the stand-in, and the task in the Inbox. */
function withTask(w: StandIn, id: string, options: ChatOptions = {}): void {
  const summary = task(id, { title: `Task ${id}`, state: options.state ?? "working", step: "work", model: "anthropic/sonnet", updatedAt: NOW - MINUTE, ...options.summary });
  w.chats[`chat-${id}`] = chat({
    id: `chat-${id}`,
    kind: "task",
    owner: id,
    agent: options.agent ?? "claude",
    task: summary,
    messages: options.messages ?? [person("m1", "Do the work")],
    questions: options.questions ?? [],
    answered: options.answered ?? [],
  });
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

// True when the row is drawn inside the message list's own box: seen, not only made.
function isInView(app: App, row: string): boolean {
  const box = app.layout("id:messages");
  const at = app.layout(row);
  return box !== null && at !== null && at.y >= box.y - 1 && at.y + at.height <= box.y + box.height + 1;
}

const clockOf = (app: App) => {
  if (app.clock === null) throw new Error("the test needs a clock");
  return app.clock;
};

test("a task page shows the model's display name beside its value", async () => {
  const w = makeStandIn();
  withTask(w, "t1", { summary: { model: "anthropic/sonnet", modelDisplayName: "Sonnet 5.6" } });
  const app = await openTask(w, "t1");
  expect(app.texts()).toContain("Sonnet 5.6");
  expect(app.shows("id:state-model:t1")).toBe(true);
});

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
  expect(app.accessibility("id:mark:m2")?.label).toBe("claude");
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
  expect(app.layout("id:run:1:0:chevron")?.width).toBe(14);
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
  // The list's steps start 12 after its 1px line; every row has 4 above and below.
  const at = (selector: string) => {
    const found = app.layout(selector);
    if (found === null) throw new Error(`no layout for ${selector}`);
    return found;
  };
  const list = at("id:run:1:0:list");
  const thought = at("id:thought:1:0:0");
  expect(thought.x - list.x).toBe(1 + 12);
  const words = at("id:thought:1:0:0 >> text:The brief asks for the whole change, so I need the diff first.");
  expect(at("id:thought:1:0:0 >> text:Thinking").y - thought.y).toBe(4);
  expect(thought.y + thought.height - (words.y + words.height)).toBe(4);
  const one = at("id:call:1:0:1");
  expect(at("id:call:1:0:1 >> text:run_command").y - one.y).toBe(4);
  const two = at("id:calls:1:0:2");
  expect(at("id:calls:1:0:2 >> text:read_file").y - two.y).toBe(4);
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

for (const [language, word, answered] of [
  ["en-US", "Allow all in this chat", "Answered: Allow all in this chat"],
  ["zh-Hans-CN", "这个对话里都允许", "已回答：这个对话里都允许"],
] as const) {
  test(`a command question offers to allow all in the chat, whole at the largest text size, and sends the server's label: ${language}`, async () => {
    const w = makeStandIn();
    asking(w, { text: "Run this command? pwd", choices: [{ label: "allow_once" }, { label: "Allow all in this chat" }, { label: "reject_once" }] });
    const app = await openAsking(w, { languages: [language], fontScale: 1.5 });
    const row = app.layout("id:choice:q1:1");
    const label = app.layout(`id:choice:q1:1 >> text:${word}`);
    if (row === null || label === null) throw new Error("no choice");
    // The words wrap inside their row, which grows: none of them is cut.
    expect(label.x).toBeGreaterThanOrEqual(row.x);
    expect(label.x + label.width).toBeLessThanOrEqual(row.x + row.width);
    expect(label.y).toBeGreaterThanOrEqual(row.y);
    expect(label.y + label.height).toBeLessThanOrEqual(row.y + row.height);
    await app.press("id:choice:q1:1");
    await app.waitUntil(() => w.posts.length === 1);
    expect(JSON.parse(w.posts[0]?.body ?? "{}")).toEqual({ choice: "Allow all in this chat" });
    await app.waitFor("id:ended:q1");
    expect(app.texts()).toContain(answered);
  });
}

for (const [labels, words] of [
  [["Add", "Don't add"], ["添加", "不添加"]],
  [["Remove", "Cancel"], ["移除", "取消"]],
] as const) {
  test(`a question of the server with rows offers ${words.join(" and ")} in Chinese, sends the server's label and says the answer in Chinese`, async () => {
    const w = makeStandIn();
    asking(w, { details: [{ label: "Folder", value: "/work/harbor" }], choices: labels.map((label) => ({ label })) });
    const app = await openAsking(w, { languages: ["zh-Hans-CN"] });
    expect(app.shows(`id:choice:q1:0 >> text:${words[0]}`)).toBe(true);
    expect(app.shows(`id:choice:q1:1 >> text:${words[1]}`)).toBe(true);
    await app.press("id:choice:q1:0");
    await app.waitUntil(() => w.posts.length === 1);
    expect(JSON.parse(w.posts[0]?.body ?? "{}")).toEqual({ choice: labels[0] });
    await app.waitFor("id:ended:q1");
    expect(app.texts()).toContain(`已回答：${words[0]}`);
  });
}

test("an agent's own choices named as the server's are shown as they came, in Chinese too", async () => {
  const w = makeStandIn();
  asking(w, { choices: [{ label: "Add" }, { label: "Cancel" }] });
  const app = await openAsking(w, { languages: ["zh-Hans-CN"] });
  expect(app.shows("id:choice:q1:0 >> text:Add")).toBe(true);
  expect(app.shows("id:choice:q1:1 >> text:Cancel")).toBe(true);
});

test("a command question's choices are words, and the server's label is sent", async () => {
  const w = makeStandIn();
  asking(w, { text: "Run this command? pwd", choices: [{ label: "allow_once" }, { label: "reject_once" }] });
  const app = await openAsking(w, { languages: ["zh-Hans-CN"] });
  expect(app.shows("id:choice:q1:0 >> text:只允许这一次")).toBe(true);
  expect(app.shows("id:choice:q1:1 >> text:不允许")).toBe(true);
  await app.press("id:choice:q1:1");
  await app.waitUntil(() => w.posts.length === 1);
  expect(JSON.parse(w.posts[0]?.body ?? "{}")).toEqual({ choice: "reject_once" });
  await app.waitFor("id:ended:q1");
  expect(app.texts()).toContain("已回答：不允许");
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

const pendingDetail = (extra: Partial<TaskDetail> = {}): Partial<TaskDetail> => ({
  check: { passed: true, current: true },
  review: { id: "r1", state: "done", commit: "abc", findings: [] },
  links: [{ number: 1, kind: "check", state: "passed", startedAt: 1_000, endedAt: 229_000 }],
  ...extra,
});

/** A pending task t1 with its check, its review and a queued task that waits for it. */
function pending(w: StandIn, detail: Partial<TaskDetail> = {}): void {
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

test("Done on a failed chain shows its reason from the server's Chinese line", async () => {
  const w = makeStandIn();
  const progress: LinkProgress[] = [{ kind: "Test", doer: "exec", state: "failed", runs: 1, failures: 1, sentBack: 0 }];
  withTask(w, "t1", {
    state: "pending",
    summary: {
      progress,
      reason: "check failed 3 times: boom",
      reasonLine: { code: "check-failed", text: "check failed 3 times: boom", times: 3, detail: "boom" },
    },
  });
  const app = await openTask(w, "t1", { languages: ["zh-CN"] });
  await app.waitFor("id:done");
  await app.press("id:done");
  await app.waitFor("id:risk-done");
  expect(app.texts()).toContain("失败 3 次：boom");
  expect(app.texts()).not.toContain("check failed 3 times: boom");
});

test("Close is in More and asks before it closes the task", async () => {
  const w = makeStandIn();
  pending(w);
  const app = await openTask(w, "t1");
  await app.waitFor("id:more");
  await app.press("id:more");
  // The menu's ground: the item the keyboard is on has ink at 10%.
  await app.keyboard.press("ArrowDown");
  const alphas = ["moveToFront", "close"].map((id) => app.viewStyle(`id:more:${id}`)?.backgroundColor?.slice(7));
  expect(alphas.filter((alpha) => alpha !== undefined)).toEqual(["1a"]);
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
    body: { chat: "chat-t1", delivered: true, message: message("m-sent", JSON.parse(body).text, { from: "person", time: NOW }) },
  });
  const app = await openTask(w, "t1");
  await app.waitFor("id:draft");
  expect(app.shows("id:message-field")).toBe(true);
  // No model menu, no context ring, no waiting messages, no add-a-file button.
  expect(app.shows("id:model-name")).toBe(false);
  expect(app.shows("id:context-ring")).toBe(false);
  expect(app.layout("id:message-field")?.height).toBe(52);
  // The tab bar is gone, not hidden: it leaves no space under the field.
  expect(app.layout("id:tabs")).toBeNull();
  expect(app.layout("id:send")?.width).toBe(44);
  // No button adds a file: files come with a later server step, for both clients.
  expect(app.shows("id:add-file")).toBe(false);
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

test("what is written while a message is sent stays in the field, and a refused message comes back in front of it", async () => {
  const w = makeStandIn();
  withTask(w, "t1", { messages: [person("m1", "Do the work")] });
  let refuse = true;
  w.answers["/v1/chats/chat-t1/messages"] = () => (refuse ? { delay: 1_000, status: 409, body: { message: "The task is closed." } } : { delay: 1_000, body: { chat: "chat-t1", delivered: true } });
  const app = await openTask(w, "t1");
  await app.waitFor("id:draft");
  await app.type("id:draft", "first");
  await app.press("id:send");
  expect(app.value("id:draft")).toBe("");
  await app.type("id:draft", "second");
  await app.press("id:send");
  await clockOf(app).runFor(1_000);
  await app.waitFor("id:send-refusal");
  expect(app.value("id:draft")).toBe("first\n\nsecond");
  expect(w.posts.length).toBe(1);
  refuse = false;
  await app.press("id:send");
  await app.type("id:draft", "third");
  await clockOf(app).runFor(1_000);
  expect(w.posts.length).toBe(2);
  expect(app.value("id:draft")).toBe("third");
});

/** A chat of `count` messages, the person's and an agent's by turns. */
function longChat(count: number): Message[] {
  return Array.from({ length: count }, (_, index) =>
    index % 2 === 0 ? person(`m${index}`, `Message number ${index}`, NOW - (count - index) * MINUTE) : agent(`m${index}`, `Message number ${index}`, { time: NOW - (count - index) * MINUTE }),
  );
}

const numbersShown = (app: App): number[] =>
  app
    .texts()
    .filter((line) => line.startsWith("Message number "))
    .map((line) => Number(line.slice("Message number ".length)));

test("a long chat opens at its end and draws only what is near the screen", async () => {
  const w = makeStandIn();
  withTask(w, "t1", { messages: longChat(400) });
  const app = await openTask(w, "t1");
  await app.waitFor("id:message:m399");
  expect(isInView(app, "id:message:m399")).toBe(true);
  const shown = numbersShown(app);
  expect(shown).toContain(399);
  expect(shown.length).toBeLessThan(40);
  expect(shown).not.toContain(0);
  // Further up there are rows nobody has drawn yet.
  await app.scroll("id:messages", -3_000);
  await app.waitUntil(() => numbersShown(app).some((number) => number < 380));
  expect(numbersShown(app).length).toBeLessThan(40);
});

test("a new message does not move a person who reads further up, and shows at the end for one who is there", async () => {
  const w = makeStandIn();
  withTask(w, "t1", { messages: longChat(200) });
  w.chatStreams["chat-t1"] = {
    body: "",
    parts: [
      { delay: 1_000, body: event(6, { type: "message", message: agent("m200", "Message number 200", { time: NOW }) }) },
      { delay: 2_000, body: event(7, { type: "message", message: agent("m201", "Message number 201", { time: NOW }) }) },
    ],
  };
  const app = await openTask(w, "t1");
  await app.waitFor("id:message:m199");
  // At the end: the new message shows.
  await clockOf(app).runFor(1_000);
  await app.waitFor("id:message:m200");
  await app.waitUntil(() => isInView(app, "id:message:m200"));
  await app.waitUntil(() => numbersShown(app).includes(200));
  // Reading further up: what is on screen stays where it is when another arrives.
  await app.scroll("id:messages", -1_500);
  const anchor = numbersShown(app).find((number) => app.shows(`id:message:m${number}`));
  expect(anchor).toBeDefined();
  const before = app.layout(`id:message:m${anchor ?? 0}`);
  expect(before).not.toBeNull();
  await clockOf(app).runFor(1_000);
  await app.wait(0);
  const after = app.layout(`id:message:m${anchor ?? 0}`);
  expect(after?.y).toBe(before?.y);
  expect(numbersShown(app)).not.toContain(201);
  // The message did arrive: it is at the end.
  await app.scroll("id:messages", 100_000);
  await app.waitFor("id:message:m201");
});

test("a read that ends after the page was left is dropped: no stream opens and nothing shows", async () => {
  const w = makeStandIn();
  withTask(w, "t1", { messages: [person("m1", "Do the work")] });
  w.chatDelay = 5_000;
  const app = await openApp(w);
  await app.waitFor("id:row:task:t1");
  await app.press("id:row:task:t1");
  await app.waitFor("id:task-page");
  await app.press("id:back");
  await app.waitFor("id:inbox-list");
  await clockOf(app).runFor(10_000);
  expect(w.chatReads).toBe(1);
  expect(w.chatOpened).toEqual([]);
  expect(app.shows("id:task-page")).toBe(false);
  expect(app.shows("id:inbox-list")).toBe(true);
});

test("a read of a chat that ends after the server changed is dropped: only the new page's stream opens", async () => {
  const w = makeStandIn();
  withTask(w, "t1", { messages: [person("m1", "Do the work")] });
  w.chatDelay = 20_000;
  w.streams.push({ body: "", parts: [{ body: event(1, { type: "task", task: "t1", owner: { type: "project", id: "p1" } }), delay: 1_000 }] });
  const app = await openTask(w, "t1");
  // The server refuses the token meanwhile: the app returns to Pair and pairs again.
  w.refuse = true;
  await clockOf(app).runFor(1_000);
  await app.waitFor("id:pair");
  w.refuse = false;
  w.chatDelay = 0;
  await app.type("id:address", SERVER);
  await app.type("id:token", TOKEN);
  await app.press("id:pair-button");
  await app.waitFor("id:row:task:t1");
  await app.press("id:row:task:t1");
  await app.waitFor("id:message:m1");
  expect(w.chatOpened.length).toBe(1);
  // The first page's read ends now; it opens no stream and shows nothing.
  await clockOf(app).runFor(20_000);
  expect(w.chatOpened.length).toBe(1);
  expect(w.chatReads).toBe(2);
});

test("a chat that cannot be read says so in the server's words and reads again when asked", async () => {
  const w = makeStandIn();
  withTask(w, "t1", { messages: [person("m1", "Do the work")] });
  const chat = w.chats["chat-t1"];
  delete w.chats["chat-t1"];
  const app = await openApp(w);
  await app.waitFor("id:row:task:t1");
  await app.press("id:row:task:t1");
  await app.waitFor("id:chat-error");
  expect(app.texts()).toContain("no such chat");
  // The title and the way back are there; the message field is not.
  expect(app.texts()).toContain("Task t1");
  expect(app.shows("id:message-field")).toBe(false);
  w.chats["chat-t1"] = chat;
  await app.press("id:retry-chat");
  await app.waitFor("id:message:m1");
  expect(app.shows("id:chat-error")).toBe(false);
});

test("a stream that ends shows Reconnecting… under the title and reads on from the last event", async () => {
  const w = makeStandIn();
  withTask(w, "t1", { messages: [person("m1", "Do the work")] });
  w.chatStreams["chat-t1"] = { body: event(6, { type: "message", message: agent("m2", "Hello.", { time: NOW }) }), end: true };
  const app = await openTask(w, "t1");
  await app.waitFor("id:reconnecting");
  await app.waitFor("id:message:m2");
  expect(app.texts()).toContain("Reconnecting…");
  w.chatStreams["chat-t1"] = { body: "" };
  await clockOf(app).runFor(500);
  await app.waitUntil(() => !app.shows("id:reconnecting"));
  expect(w.chatOpened).toEqual(["5", "6"]);
});

test("a task that runs a chain shows its state, its steps as tabs, and the chat of the code step", async () => {
  const w = makeStandIn();
  const progress: LinkProgress[] = [
    { kind: "work", doer: "agent", state: "passed", runs: 1, failures: 0, sentBack: 0 },
    { kind: "check", doer: "exec", state: "running", runs: 1, failures: 0, sentBack: 0 },
    { kind: "review", doer: "agent", state: "later", runs: 0, failures: 0, sentBack: 0 },
  ];
  withTask(w, "t1", { state: "working", summary: { progress }, messages: [person("m1", "Do the work"), agent("m2", "Built it.")] });
  w.details["t1"] = detailOf("t1", { title: "Task t1", state: "working", progress, check: { passed: true, current: true }, review: { id: "r1", state: "done", commit: "abc", findings: [] }, links: [{ number: 1, kind: "work", state: "passed", startedAt: 1_000, endedAt: 60_000, taskId: "t1-work" }, { number: 2, kind: "check", state: "running", startedAt: 61_000 }, { number: 3, kind: "review", state: "later", startedAt: 0, reviewTaskId: "r1" }] });
  const app = await openTask(w, "t1");
  await app.waitFor("id:message:m2");
  // One bar of three segments, the chain's, and the state of the link it stands at.
  expect(app.count("id:steps:t1")).toBe(1);
  expect(app.shows("id:state-text:t1")).toBe(true);
  // Its steps are tabs under the bar (steps.test.tsx draws each of the server's chains); the code step is the chat.
  expect(app.shows("id:step-tabs")).toBe(true);
  expect(app.shows("id:step:work")).toBe(true);
  expect(app.shows("id:step:check")).toBe(true);
  // The chain says in its links what was checked and reviewed: the card of a plain task is not drawn for it.
  expect(app.shows("id:task-card")).toBe(false);
  expect(app.texts()).toContain("Built it.");
});

test("a queued task that has no chat of its own yet shows its instructions as the chat will", async () => {
  const w = makeStandIn();
  withTask(w, "t1", { state: "queued", messages: [] });
  w.details["t1"] = detailOf("t1", { title: "Task t1", state: "queued", instructions: ["Write the module"], createdAt: NOW - MINUTE });
  const app = await openTask(w, "t1");
  await app.waitFor("text:Write the module");
  expect(app.texts()).toContain("Queued");
  expect(app.shows("id:more:moveToFront")).toBe(false);
  await app.press("id:more");
  expect(app.shows("id:more:moveToFront")).toBe(true);
});

test("a reply to a done task opens the new task's chat", async () => {
  const w = makeStandIn();
  withTask(w, "t1", { state: "done", messages: [person("m1", "Do the work"), agent("m2", "Done.")] });
  withTask(w, "t2", { state: "working", messages: [person("m9", "A follow-up")] });
  w.inbox = () => ({ body: { items: [{ kind: "task", task: task("t1", { title: "Task t1", state: "done" }) }] } });
  w.answers["/v1/chats/chat-t1/messages"] = () => ({ body: { chat: "chat-t2", delivered: true, task: task("t2", { title: "Task t2", state: "working" }) } });
  const app = await openTask(w, "t1");
  await app.type("id:draft", "A follow-up");
  await app.press("id:send");
  await app.waitFor("id:message:m9");
  expect(app.texts()).toContain("t2");
  expect(app.value("id:draft")).toBe("");
});

// The ring of the card shadow and of the soft shadow of each theme (owner, 2026-12-20): a card and the question card or the message field are told apart by it.
for (const [id, ground, lift, cardRing, softRing] of [
  ["light", "#f9f9fb", "#ffffffff", "#14141e1a", "#14141e1a"],
  ["dark", "#1c1c21", "#212126ff", "#ffffff12", "#ffffff1a"],
  ["paper", "#fbf8f2", "#fffdf9ff", "#3c28141a", "#3c28141a"],
  ["paper-dark", "#231e19", "#28231dff", "#fff0dc12", "#fff0dc1a"],
] as const) {
  test(`the task page, its card and its question are drawn on the ${id} theme`, async () => {
    const w = makeStandIn();
    pending(w);
    const app = await openTask(w, "t1", { theme: id });
    await app.waitFor("id:task-card");
    expect(JSON.stringify(app.viewStyle("id:task-page")).toLowerCase()).toContain(ground);
    // The card and the field are raised: they carry a shadow and the theme's lift.
    expect(app.viewStyle("id:task-card")?.boxShadow).toBeDefined();
    expect(app.viewStyle("id:message-field")?.boxShadow).toBeDefined();
    const asked = makeStandIn();
    asking(asked);
    const second = await openAsking(asked, { theme: id });
    expect(JSON.stringify(second.viewStyle("id:task-page")).toLowerCase()).toContain(ground);
    expect(second.viewStyle("id:question-card:q1")?.boxShadow).toBeDefined();
    // The raised surfaces are the theme's own lift.
    expect(second.viewStyle("id:question-card:q1")?.backgroundColor).toBe(lift);
    expect(app.viewStyle("id:task-card")?.backgroundColor).toBe(lift);
    // Each kind has its own ring: the card's, then the soft one of the question card and the field.
    expect(app.viewStyle("id:task-card")?.boxShadow?.[0]?.color).toBe(cardRing);
    expect(app.viewStyle("id:message-field")?.boxShadow?.[0]?.color).toBe(softRing);
    expect(second.viewStyle("id:question-card:q1")?.boxShadow?.[0]?.color).toBe(softRing);
  });
}

test("the task page in Chinese follows the phone's language: the buttons, the card, the field and the question", async () => {
  const w = makeStandIn();
  pending(w);
  const app = await openTask(w, "t1", { languages: ["zh-Hans-CN"] });
  await app.waitFor("id:meta-after");
  expect(app.texts()).toContain("测试");
  expect(app.texts()).toContain("通过");
  expect(app.texts()).toContain("没有发现问题");
  expect(app.texts()).toContain("之后");
  expect(app.texts()).toContain("重新测试");
  expect(app.texts()).toContain("完成");
  expect(app.texts()).not.toContain("Done");
  expect(app.texts()).toContain("待处理");
  expect(app.shows("label:发送")).toBe(true);

  const asked = makeStandIn();
  asking(asked);
  const second = await openAsking(asked, { languages: ["zh-Hans-CN"] });
  expect(second.shows("id:submit-answer:q1")).toBe(true);
  expect(second.texts()).toContain("回答");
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
  const page = app.layout("id:task-page")?.height ?? 0;
  expect(raised.y + raised.height).toBeLessThanOrEqual(page - 300);
  expect(rest.y + rest.height).toBeGreaterThan(page - 300);
  expect(app.layout("id:foot")?.height ?? 0).toBeGreaterThan(height);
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
  const screen = second.layout("id:task-page")?.height ?? 0;
  expect(lifted.y + lifted.height).toBeLessThanOrEqual(screen - 300);
  expect(card.y + card.height).toBeGreaterThan(screen - 300);
});

test("with the keyboard up, a press on an option of the question sends the answer at once", async () => {
  const w = makeStandIn();
  asking(w);
  const app = await openAsking(w);
  await app.setKeyboardHeight(300);
  await app.press("id:choice:q1:1");
  await app.waitUntil(() => w.posts.length === 1);
  expect(JSON.parse(w.posts[0]?.body ?? "{}")).toEqual({ choice: "Keep them, read only" });
});

test("a half-written answer is never shown on another server: the same chat and question there start with an empty field", async () => {
  const w = makeStandIn();
  asking(w);
  const other = makeStandIn();
  asking(other);
  w.streams.push({ body: "", parts: [{ body: event(1, { type: "question", chat: "chat-t1", question: "q1" }), delay: 5_000 }] });
  const app = await openAsking(w, { other });
  await app.type("id:answer:q1", "half-written");
  w.refuse = true;
  await clockOf(app).runFor(5_000);
  await app.waitFor("id:pair");
  await app.type("id:address", OTHER_SERVER);
  await app.type("id:token", TOKEN);
  await app.press("id:pair-button");
  await app.waitFor("id:row:question:chat-t1:q1");
  await app.press("id:row:question:chat-t1:q1");
  await app.waitFor("id:answer:q1");
  expect(app.value("id:answer:q1")).toBe("");
});

test("a half-written answer stays when the server refuses the token and the phone is paired with the same server again", async () => {
  const w = makeStandIn();
  asking(w);
  w.streams.push({ body: "", parts: [{ body: event(1, { type: "question", chat: "chat-t1", question: "q1" }), delay: 5_000 }] });
  const app = await openAsking(w);
  await app.type("id:answer:q1", "half-written");
  w.refuse = true;
  await clockOf(app).runFor(5_000);
  await app.waitFor("id:pair");
  w.refuse = false;
  await app.type("id:address", SERVER);
  await app.type("id:token", TOKEN);
  await app.press("id:pair-button");
  await app.waitFor("id:row:question:chat-t1:q1");
  await app.press("id:row:question:chat-t1:q1");
  await app.waitFor("id:answer:q1");
  expect(app.value("id:answer:q1")).toBe("half-written");
});

test("a half-written answer is dropped when its question ends: the question asked again starts with an empty field", async () => {
  const w = makeStandIn();
  asking(w);
  w.chatStreams["chat-t1"] = {
    body: "",
    parts: [
      { delay: 1_000, body: event(6, { type: "question-end", question: "q1", reason: "answered" }) },
      { delay: 2_000, body: event(7, { type: "question", question: { ...question } }) },
    ],
  };
  const app = await openAsking(w);
  await app.type("id:answer:q1", "half-written");
  await clockOf(app).runFor(1_000);
  await app.waitUntil(() => !app.shows("id:question-card:q1"));
  await clockOf(app).runFor(1_000);
  await app.waitFor("id:answer:q1");
  expect(app.value("id:answer:q1")).toBe("");
});

test("an answer that was sent leaves no draft: the question asked again starts with an empty field", async () => {
  const w = makeStandIn();
  asking(w);
  w.chatStreams["chat-t1"] = { body: "", parts: [{ delay: 3_000, body: event(6, { type: "question", question: { ...question } }) }] };
  const app = await openAsking(w);
  await app.type("id:answer:q1", "half-written");
  await app.press("id:submit-answer:q1");
  await app.waitUntil(() => w.posts.length === 1);
  await app.waitFor("id:message-field");
  await clockOf(app).runFor(3_000);
  await app.waitFor("id:answer:q1");
  expect(app.value("id:answer:q1")).toBe("");
});

test("a reply to a pending task says the task is working again, and the send button stays quiet beside a filled Done", async () => {
  const w = makeStandIn();
  pending(w);
  w.answers["/v1/chats/chat-t1/messages"] = (body) => ({
    body: { chat: "chat-t1", delivered: true, message: message("m-sent", JSON.parse(body).text, { from: "person", time: NOW }) },
  });
  const app = await openTask(w, "t1");
  await app.waitFor("id:draft");
  await app.type("id:draft", "One more thing");
  const quiet = app.viewStyle("id:send")?.backgroundColor;
  await app.press("id:send");
  await app.waitFor("id:status");
  expect(app.texts()).toContain("Sent to claude. The task is working again.");
  const working = makeStandIn();
  withTask(working, "t1", { messages: [person("m1", "Do the work")] });
  const other = await openTask(working, "t1");
  await other.waitFor("id:draft");
  await other.type("id:draft", "One more thing");
  expect(other.viewStyle("id:send")?.backgroundColor).not.toEqual(quiet);
});

test("a failed check shows the last twelve lines of its log; Copy puts a reply's words on the clipboard", async () => {
  const w = makeStandIn();
  const lines = Array.from({ length: 20 }, (_, i) => `log line ${i + 1}`);
  pending(w, { check: { passed: false, current: true, reason: "2 tests failed", logTail: lines.join("\n") } });
  const app = await openTask(w, "t1");
  await app.waitFor("id:check-log");
  expect(app.texts().some((text) => text.includes("log line 20") && text.includes("log line 9") && !text.includes("log line 8\n"))).toBe(true);
  await app.press("id:copy:m2");
  expect(app.clipboard()).toBe("Done, the checks pass.");
});

test("a question that changes while its card is open: its text, choices and way of answering follow it, and a pick no longer offered is dropped", async () => {
  const w = makeStandIn();
  const asked = { id: "q1", text: "Which ones?", askedAt: NOW, freeText: true, multiple: true, choices: [{ label: "First" }, { label: "Second" }, { label: "Third" }] };
  withTask(w, "t1", { questions: [asked] });
  w.answers["/v1/chats/chat-t1/questions/q1/answer"] = () => ({ body: { chat: "chat-t1", question: "q1" } });
  const app = await open("./question-check.tsx", { platform: "ios", clock: { time: NOW }, network: routes(w) });
  await app.waitFor("id:choice:q1:2");
  expect(app.texts()).toContain("Which ones?");
  await app.press("id:choice:q1:0");
  await app.press("id:choice:q1:2");
  await app.type("id:answer:q1", "my words");
  // One choice goes: the card shows the new text, two choices, and the third pick is not one any more.
  await app.press("id:change-fewer");
  expect(app.texts()).toContain("Which two?");
  expect(app.shows("id:choice:q1:2")).toBe(false);
  expect(app.accessibility("id:choice:q1:0")?.selected).toBe(true);
  expect(app.value("id:answer:q1")).toBe("my words");
  await app.press("id:submit-answer:q1");
  await app.waitUntil(() => w.posts.length === 1);
  expect(JSON.parse(w.posts[0]?.body ?? "{}")).toEqual({ choices: ["First"], text: "my words" });
});

test("a question that changes into one with a single choice and no words loses its answer field, and a press sends the choice", async () => {
  const w = makeStandIn();
  const asked = { id: "q1", text: "Which ones?", askedAt: NOW, freeText: true, multiple: true, choices: [{ label: "First" }, { label: "Second" }, { label: "Third" }] };
  withTask(w, "t1", { questions: [asked] });
  w.answers["/v1/chats/chat-t1/questions/q1/answer"] = () => ({ body: { chat: "chat-t1", question: "q1" } });
  const app = await open("./question-check.tsx", { platform: "ios", clock: { time: NOW }, network: routes(w) });
  await app.waitFor("id:answer:q1");
  await app.press("id:change-single");
  expect(app.texts()).toContain("Only one?");
  expect(app.shows("id:answer:q1")).toBe(false);
  expect(app.shows("id:choice:q1:1")).toBe(false);
  await app.press("id:choice:q1:0");
  await app.waitUntil(() => w.posts.length === 1);
  // The press is a single choice's: it sends at once, in the shape of the question as it is now (one choice, not several).
  expect(JSON.parse(w.posts[0]?.body ?? "{}")).toEqual({ choice: "Second" });
});

for (const [language, field] of [
  ["en-US", "Message claude…"],
  ["zh-Hans", "给 claude 发消息…"],
] as const) {
  test(`${language}: a task's chat still names its agent in the field and signs its replies with it`, async () => {
    const w = makeStandIn();
    withTask(w, "t1", { messages: [person("m1", "Do the work"), agent("m2", "On it.")] });
    w.bots = [bot({ name: "Tech Lead", agent: "pi" })];
    const app = await openTask(w, "t1", { languages: [language] });
    await app.waitFor("id:who:m2");
    expect(app.shows(`text:${field}`)).toBe(true);
    expect(app.shows("id:mark:m2 >> id:agent-mark:claude")).toBe(true);
    expect(app.accessibility("id:mark:m2")).toMatchObject({ role: "image", label: "claude" });
    expect(app.layout("id:mark:m2")).toMatchObject({ width: 22, height: 22 });
    expect(app.layout("id:mark:m2 >> id:agent-mark:claude")).toMatchObject({ width: 13, height: 13 });
    expect(app.shows("id:who:m2 >> text:claude")).toBe(false);
    expect(app.shows("id:who:m2 >> text:Tech Lead")).toBe(false);
  });
}

test("a note in a chat comes from its server code, and an unknown code shows the server's English", async () => {
  const w = makeStandIn();
  withTask(w, "t1", {
    messages: [
      person("m1", "Do the work"),
      message("m2", "Accepted after review r1.", { from: "note", line: { code: "accepted-after-review", text: "Accepted after review r1.", id: "r1" }, time: NOW - 4 * MINUTE }),
      message("m3", "A future line.", { from: "note", line: { code: "future-note", text: "A future line." }, time: NOW - 3 * MINUTE }),
      message("m4", "The task conflicts with the latest main. Merge the latest main into the task branch, resolve the conflict, and continue.", { from: "note", line: {
          code: "task-conflicts",
          text: "The task conflicts with the latest main. Merge the latest main into the task branch, resolve the conflict, and continue.",
          branch: "main",
        }, time: NOW - 2 * MINUTE }),
    ],
  });
  const app = await openTask(w, "t1", { languages: ["zh-CN"] });
  await app.waitFor("id:task-page");
  expect(app.texts()).toContain("已按审查 r1 验收。");
  expect(app.texts()).toContain("A future line.");
  expect(app.texts()).toContain("任务与最新的 main 冲突。把最新的 main 合并进任务分支，解决冲突，然后继续。");
  expect(app.texts()).not.toContain("Accepted after review r1.");
});

test("a person's message sent by the server uses its line code in Chinese, falls back to English, and stays English in English", async () => {
  for (const [locale, known] of [
    ["zh-CN", "已按审查 r1 验收。"],
    ["en-US", "Accepted after review r1."],
  ] as const) {
    const w = makeStandIn();
    withTask(w, "t1", {
      messages: [
        person("m1", "Do the work"),
        message("m2", "Accepted after review r1.", { from: "person", sender: { type: "server" }, line: { code: "accepted-after-review", text: "Accepted after review r1.", id: "r1" }, time: NOW - 4 * MINUTE }),
        message("m3", "A future line.", { from: "person", sender: { type: "server" }, line: { code: "future-note", text: "A future line." }, time: NOW - 3 * MINUTE }),
        message("m4", 't1 "one" is closed', { from: "person", sender: { type: "server" }, line: { code: "task-status", text: 't1 "one" is closed', id: "t1", title: "one", state: "closed" }, time: NOW - 2 * MINUTE }),
      ],
    });
    const app = await openTask(w, "t1", { languages: [locale] });
    await app.waitFor("id:task-page");
    expect(app.texts()).toContain(known);
    expect(app.texts()).toContain("A future line.");
    expect(app.texts()).toContain(locale === "zh-CN" ? "t1 “one” 已关闭" : 't1 "one" is closed');
    if (locale === "zh-CN") expect(app.texts()).not.toContain("Accepted after review r1.");
    else expect(app.texts()).not.toContain("已按审查 r1 验收。");
  }
});

for (const language of ["en-US", "zh-Hans"] as const) {
  test(`${language}: a task's reply by an agent with no mark keeps the circle with its first letter`, async () => {
    const w = makeStandIn();
    withTask(w, "t1", { agent: "newcomer", messages: [person("m1", "Do the work"), agent("m2", "On it.")] });
    const app = await openTask(w, "t1", { languages: [language] });
    await app.waitFor("id:who:m2");
    expect(app.shows("id:mark:m2 >> text:N")).toBe(true);
    expect(app.accessibility("id:mark:m2")?.label).toBe("newcomer");
    expect(app.shows("id:who:m2 >> text:newcomer")).toBe(false);
  });
}

// What a task reported and its result (records.ts).

const report = (text: string, silent = false, time = NOW - 7 * MINUTE) => ({ text, silent, time });
const REPORT = `report:0:${NOW - 7 * MINUTE}`;

// Whether the first is drawn above the second.
function above(app: App, first: string, second: string): boolean {
  const one = app.layout(first);
  const two = app.layout(second);
  return one !== null && two !== null && one.y + one.height <= two.y + 1;
}

// A task t1 whose detail has `extra`, with the person's message before the reports and the agent's after them.
function reporting(w: StandIn, extra: Partial<TaskDetail>, options: ChatOptions = {}): void {
  withTask(w, "t1", { state: "done", messages: [person("m1", "Do the work"), agent("m2", "Built it.")], ...options });
  w.details["t1"] = detailOf("t1", { title: "Task t1", state: options.state ?? "done", ...extra });
}

test("a report of the task's agent stands among the messages at its time, with its code and its link", async () => {
  const w = makeStandIn();
  reporting(w, { reports: [report("Half **done**, see [the notes](https://example.test/notes).\n\n```ts\nconst x = 1;\n```")] });
  const app = await openTask(w, "t1");
  await app.waitFor(`id:message:${REPORT}`);
  expect(app.texts()).toContain("Report");
  expect(app.shows("id:code-block")).toBe(true);
  await app.press("text:the notes");
  expect(app.openedUrls()).toEqual(["https://example.test/notes"]);
  expect(above(app, "id:message:m1", `id:message:${REPORT}`)).toBe(true);
  expect(above(app, `id:message:${REPORT}`, "id:message:m2")).toBe(true);
});

test("in a report and in the result a task's id is a chip that opens the task, and a web link opens outside", async () => {
  const w = makeStandIn();
  const named = "261220-3zrd";
  const other = task(named, { title: "Fix the pairing", state: "done", chat: "chat-named" });
  w.tasks = [other];
  w.chats["chat-named"] = chat({ id: "chat-named", kind: "task", owner: "p1", task: other, messages: [agent("n1", "Paired.")] });
  w.details[named] = detailOf(named, other);
  reporting(w, {
    reports: [report(`Waits for ${named}.\n\nSee [the notes](https://example.test/notes).`)],
    result: `Follows ${named}.\n\nSee [the log](https://example.test/log).`,
  });
  const app = await openTask(w, "t1");
  const rows = [
    { row: `id:message:${REPORT}`, link: "text:the notes" },
    { row: "id:message:result", link: "text:the log" },
  ];
  for (const { row, link } of rows) {
    await app.waitFor(`${row} >> id:chip:${named}`);
    await app.press(link);
    await app.press(`${row} >> id:chip:${named}`);
    await app.waitFor("id:message:n1");
    await app.press("id:back");
    await app.waitFor(row);
  }
  expect(app.openedUrls()).toEqual(["https://example.test/notes", "https://example.test/log"]);
});

test("a silent report is shown too, in the quieter type", async () => {
  const w = makeStandIn();
  reporting(w, { reports: [report("told", false, NOW - 8 * MINUTE), report("kept quiet", true)] });
  const app = await openTask(w, "t1");
  const loud = `id:bubble:report:0:${NOW - 8 * MINUTE}`;
  const quiet = `id:bubble:report:1:${NOW - 7 * MINUTE}`;
  await app.waitFor(quiet);
  expect(app.texts()).toContain("kept quiet");
  // The quiet type is smaller: the same one line takes less height.
  expect(app.layout(quiet)?.height ?? Infinity).toBeLessThan(app.layout(loud)?.height ?? 0);
});

test("the result stands after the chat's messages, and Chinese names the reports 报告", async () => {
  const w = makeStandIn();
  reporting(w, { reports: [report("halfway")], result: "Merged as c1." });
  const app = await openTask(w, "t1", { languages: ["zh-Hans"] });
  await app.waitFor("id:message:result");
  expect(app.texts()).toContain("报告");
  expect(app.texts()).toContain("Merged as c1.");
  expect(above(app, "id:message:m2", "id:message:result")).toBe(true);
});

test("a result that is the agent's last message appears once", async () => {
  const w = makeStandIn();
  reporting(w, { reports: [report("halfway")], result: "Built it.\n" });
  const app = await openTask(w, "t1");
  await app.waitFor("text:halfway");
  expect(app.shows("id:message:result")).toBe(false);
  expect(app.count("text:Built it.")).toBe(1);
});

test("a result the approval of a pending task shows is not shown again", async () => {
  const w = makeStandIn();
  const result = "The change is ready.";
  reporting(w, { result, asks: { result, files: [] }, reports: [report("halfway")] }, { state: "pending" });
  const app = await openTask(w, "t1");
  await app.waitFor("text:halfway");
  expect(app.shows("id:task-approval")).toBe(true);
  expect(app.shows("id:message:result")).toBe(false);
});

test("a long report and a long result fold like the other long texts and open when pressed", async () => {
  const w = makeStandIn();
  const lines = (word: string): string => Array.from({ length: 9 }, (_, i) => `${word} ${i + 1}`).join("\n\n");
  reporting(w, { reports: [report(lines("step"))], result: lines("line") });
  const app = await openTask(w, "t1");
  await app.waitFor("id:message:result");
  const shown = (word: string): boolean => app.texts().some((text) => text.includes(word));
  expect(shown("line 9")).toBe(false);
  expect(shown("step 9")).toBe(false);
  await app.press("id:fold:result");
  await app.waitUntil(() => shown("line 9"));
  expect(shown("step 9")).toBe(false);
  await app.press(`id:fold:${REPORT}`);
  await app.waitUntil(() => shown("step 9"));
});

test("a report made while the page is open is shown when the agent's report call ends", async () => {
  const w = makeStandIn();
  reporting(w, {}, { state: "working" });
  const call = (result: string) => ({ type: "item", index: 0, at: 0, item: { kind: "tool", name: "mcp__operad__report_on_task", summary: "t1", result } });
  w.chatStreams["chat-t1"] = {
    body: "",
    parts: [{ delay: 1_000, body: `data: ${JSON.stringify(call("ok"))}\n\n` }],
  };
  const app = await openTask(w, "t1");
  await app.waitFor("id:message:m2");
  w.details["t1"] = detailOf("t1", { title: "Task t1", state: "working", reports: [report("just now", false, NOW)] });
  await clockOf(app).runFor(1_000);
  await app.waitFor("text:just now");
});

test("a report is read when a message arrives, and the result when the task changes", async () => {
  const w = makeStandIn();
  reporting(w, {}, { state: "working" });
  w.chatStreams["chat-t1"] = {
    body: "",
    parts: [
      { delay: 1_000, body: event(6, { type: "message", message: agent("m3", "Still going.", { time: NOW }) }) },
      { delay: 4_000, body: event(7, { type: "task", task: task("t1", { title: "Task t1", state: "done" }) }) },
    ],
  };
  const app = await openTask(w, "t1");
  await app.waitFor("id:message:m2");
  w.details["t1"] = detailOf("t1", { title: "Task t1", state: "working", reports: [report("with the message")] });
  await clockOf(app).runFor(1_000);
  await app.waitFor("text:with the message");
  w.details["t1"] = detailOf("t1", { title: "Task t1", state: "done", reports: [report("with the message")], result: "All merged." });
  await clockOf(app).runFor(3_000);
  await app.waitFor("text:All merged.");
});

test("a message the running agent has not taken yet is shown at once, and once when it is taken", async () => {
  const w = makeStandIn();
  const sent = person("t1/00000001", "Also the docs", NOW);
  withTask(w, "t1", { summary: { offered: [sent] } });
  w.chatStreams["chat-t1"] = {
    body: "",
    parts: [{ delay: 1_000, body: event(6, { type: "message", message: sent }) + event(7, { type: "message", message: agent("m3", "Done.", { time: NOW }) }) }],
  };
  const app = await openTask(w, "t1");
  await app.waitFor("id:message:t1/00000001");
  expect(app.shows("id:message:m1")).toBe(true);
  // Not from the stream, which brings the reply with it.
  expect(app.shows("id:message:m3")).toBe(false);
  // The agent took it: the chat's own message has the same id.
  await clockOf(app).runFor(1_000);
  await app.waitFor("id:message:m3");
  expect(app.count("id:message:t1/00000001")).toBe(1);
});

test("the reports stay when a reply is sent", async () => {
  const w = makeStandIn();
  reporting(w, { reports: [report("halfway")] }, { state: "pending" });
  w.answers["/v1/chats/chat-t1/messages"] = () => ({ body: { chat: "chat-t1", delivered: true, message: person("m3", "Go on", NOW) } });
  const app = await openTask(w, "t1");
  await app.waitFor("text:halfway");
  await app.type("id:draft", "Go on");
  await app.press("id:send");
  await app.waitFor("id:message:m3");
  expect(app.texts()).toContain("halfway");
});

// A chat of 120 messages is read as a server reads it: its newest ones first, the ones before them when they are asked.
test("older messages come when scrolled to, the place stays", async () => {
  const w = makeStandIn();
  const messages = Array.from({ length: 120 }, (_, index) => agent(`m${index}`, `Message number ${index}`, { time: NOW - (200 - index) * MINUTE }));
  withTask(w, "t1", { messages });
  // A report from between the first two messages.
  w.details["t1"] = detailOf("t1", { state: "working", reports: [{ text: "halfway", silent: false, time: NOW - 199.5 * MINUTE }] });
  const app = await openTask(w, "t1");
  // The chat opens at its end, on its newest messages only.
  await app.waitFor("id:message:m119");
  expect(isInView(app, "id:message:m119")).toBe(true);
  expect(w.chatReads).toBe(1);
  // The older ones come 5 seconds after they are asked, so that the place can be read before they do.
  w.chatDelay = 5_000;
  await app.scroll("id:messages", -100_000);
  await app.waitUntil(() => w.chatReads === 2);
  // The 80th is in the run of the agent that began before it: its name stands over it while it is the first held, and stays.
  const before = app.layout("id:message:m80");
  const next = app.layout("id:message:m81")?.y;
  expect(before).not.toBeNull();
  expect(app.shows("id:message:m79")).toBe(false);
  // What was reported before the messages the page holds is not put above them.
  expect(app.shows("text:halfway")).toBe(false);
  await clockOf(app).runFor(5_000);
  await app.waitFor("id:message:m79");
  expect(app.layout("id:message:m80")).toEqual(before);
  expect(app.layout("id:message:m81")?.y).toBe(next);
  w.chatDelay = 0;
  // Up to the chat's start, where the report stands.
  await app.scroll("id:messages", -100_000);
  await app.waitUntil(() => w.chatReads === 3);
  await app.scroll("id:messages", -100_000);
  await app.waitFor("id:message:m0");
  await app.waitFor("text:halfway");
});
