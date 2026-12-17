import { afterEach, describe, expect, test } from "bun:test";
import { appears, button, cleanup, fireEvent, render, screen, text } from "./dom";
import { ChatPage } from "../../src/mainview/pages/chat";
import type { Route } from "../../src/mainview/ui";
import { chat, fakeClient, fakeStream, message, question, task, type FakeStream } from "./fake";

afterEach(() => cleanup());

const noWait = async (): Promise<void> => undefined;
const says = (selector: string, value: string): Promise<true> =>
  appears(() => (document.querySelector(selector)?.textContent?.includes(value) === true ? true : undefined));
const gone = (selector: string): Promise<true> => appears(() => (document.querySelector(selector) === null ? true : undefined));

/** A client whose chat streams are handed out in order, one per connect. */
function streaming(streams: readonly FakeStream[], read = chat()) {
  let connects = 0;
  return fakeClient({
    readChat: async () => read,
    chatEvents: async () => {
      const stream = streams[connects];
      connects += 1;
      if (stream === undefined) return new Promise<Response>(() => undefined);
      return stream.response;
    },
    answerQuestion: async (id, q) => ({ chat: id, question: q }),
    sendMessage: async (id, body) => ({ chat: id, delivered: true, message: message({ id: "m-sent", from: "person", text: body.text }) }),
    doneTask: async (id) => task({ id, state: "done", reason: undefined }),
  });
}

describe("the chat page", () => {
  test("shows the chat as read and applies the stream's events in order", async () => {
    const stream = fakeStream();
    const fake = streaming([stream], chat({ task: task({ state: "working", step: "work", reason: undefined }) }));
    render(<ChatPage client={fake.client} go={() => undefined} chat="chat-task-aaaa" wait={noWait} />);
    expect(await text("Fix the login page")).toBeDefined();
    const opened = await fake.next("chatEvents");
    expect(opened.args.slice(0, 2)).toEqual(["chat-task-aaaa", "5"]);

    stream.push({ type: "output", from: 0, text: "Reading the" });
    expect(await says('[aria-label="output"]', "Reading the")).toBe(true);
    stream.push({ type: "output", from: 8, text: "login form" });
    expect(await says('[aria-label="output"]', "Reading login form")).toBe(true);
    stream.push({ type: "message", message: message({ id: "m2", text: "The form posts twice." }) }, "6");
    expect(await text("The form posts twice.")).toBeDefined();
    expect(await gone('[aria-label="output"]')).toBe(true);
    stream.push({ type: "task", task: task({ state: "pending", reason: "waits to be accepted" }) }, "7");
    expect(await text("waits to be accepted")).toBeDefined();
    stream.push({ type: "question", question: question({ id: "q1", text: "Keep the old form?" }) }, "8");
    expect(await text("Keep the old form?")).toBeDefined();
    stream.push({ type: "question-end", question: "q1", reason: "closed" }, "9");
    expect(await text("No longer open")).toBeDefined();
    const texts = [...document.querySelectorAll(".message .text")].map((node) => node.textContent);
    expect(texts).toEqual(["Fix the login page", "The form posts twice."]);
  });

  test("after a reconnect it follows from the last event id and applies what came after", async () => {
    const first = fakeStream();
    const second = fakeStream();
    const fake = streaming([first, second]);
    render(<ChatPage client={fake.client} go={() => undefined} chat="chat-task-aaaa" wait={noWait} />);
    await fake.next("chatEvents");
    first.push({ type: "message", message: message({ id: "m2", text: "First part." }) }, "6");
    first.push({ type: "output", from: 0, text: "Second pa" });
    expect(await says('[aria-label="output"]', "Second pa")).toBe(true);
    first.end();
    const again = await fake.next("chatEvents");
    expect(again.args.slice(0, 2)).toEqual(["chat-task-aaaa", "6"]);
    // The reply so far is sent again from its start on each connect.
    second.push({ type: "output", from: 0, text: "Second part" });
    expect(await says('[aria-label="output"]', "Second part")).toBe(true);
    second.push({ type: "message", message: message({ id: "m3", text: "Second part, done." }) }, "7");
    expect(await text("Second part, done.")).toBeDefined();
    const texts = [...document.querySelectorAll(".message .text")].map((node) => node.textContent);
    expect(texts).toEqual(["Fix the login page", "First part.", "Second part, done."]);
  });

  test("a question is answered in place and stays, read only, with its answer", async () => {
    const stream = fakeStream();
    const fake = streaming([stream], chat({ questions: [question({ id: "q1", text: "Which port?", choices: [{ label: "8766" }, { label: "9000" }] })] }));
    render(<ChatPage client={fake.client} go={() => undefined} chat="chat-task-aaaa" wait={noWait} />);
    fireEvent.click(await button("9000"));
    expect((await fake.next("answerQuestion")).args.slice(0, 3)).toEqual(["chat-task-aaaa", "q1", { choice: "9000" }]);
    expect(await text("Answered: 9000")).toBeDefined();
    stream.push({ type: "question-end", question: "q1", reason: "answered" }, "6");
    expect(screen.queryAllByRole("button", { name: "9000" })).toEqual([]);
  });

  test("a reply is sent to the chat; a reply that opened a new task opens its chat", async () => {
    const routes: Route[] = [];
    const fake = streaming([fakeStream()]);
    render(<ChatPage client={fake.client} go={(route) => routes.push(route)} chat="chat-task-aaaa" wait={noWait} />);
    const field = await appears(() => screen.queryAllByRole("textbox", { name: "Send" })[0]);
    fireEvent.change(field, { target: { value: "Use the new form" } });
    fireEvent.click(await button("Send"));
    expect((await fake.next("sendMessage")).args.slice(0, 2)).toEqual(["chat-task-aaaa", { text: "Use the new form" }]);
    expect(await text("Use the new form")).toBeDefined();

    cleanup();
    const opened = fakeClient({
      readChat: async () => chat(),
      chatEvents: async () => new Promise<Response>(() => undefined),
      sendMessage: async () => ({ chat: "chat-new", delivered: true }),
    });
    render(<ChatPage client={opened.client} go={(route) => routes.push(route)} chat="chat-task-aaaa" wait={noWait} />);
    fireEvent.change(await appears(() => screen.queryAllByRole("textbox", { name: "Send" })[0]), { target: { value: "One more thing" } });
    fireEvent.click(await button("Send"));
    await opened.next("sendMessage");
    expect(await appears(() => (routes.length > 0 ? routes : undefined))).toEqual([{ page: "chat", chat: "chat-new" }]);
  });

  test("a task's chat has the task's actions", async () => {
    const fake = streaming([fakeStream()], chat({ task: task({ id: "t9", state: "pending" }) }));
    render(<ChatPage client={fake.client} go={() => undefined} chat="chat-task-aaaa" wait={noWait} />);
    fireEvent.click(await button("Done"));
    expect((await fake.next("doneTask")).args.slice(0, 2)).toEqual(["t9", {}]);
    expect(await says(".chat-task", "Done")).toBe(true);
  });
});
