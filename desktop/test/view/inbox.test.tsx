import { afterEach, describe, expect, test } from "bun:test";
import { appears, button, cleanup, fireEvent, render, screen, text } from "./dom";
import type { Inbox } from "../../src/api/operad-api";
import { InboxPage } from "../../src/mainview/pages/lists";
import { fakeClient, question, task } from "./fake";

afterEach(() => cleanup());

const gone = (value: string): Promise<true> => appears(() => (screen.queryAllByText(value).length === 0 ? true : undefined));

describe("the inbox page", () => {
  test("shows pending tasks and questions, and answers a question with a choice", async () => {
    const inbox: Inbox = {
      items: [
        { kind: "task", task: task({ id: "t1", title: "Review the parser", reason: "the review is clean" }) },
        {
          kind: "question",
          chat: "chat-t2",
          question: question({ id: "q7", text: "Which database?", choices: [{ label: "SQLite", description: "one file" }, { label: "Postgres" }] }),
          task: task({ id: "t2", title: "Store the sessions", state: "working", step: "work", reason: undefined, chat: "chat-t2" }),
        },
      ],
    };
    let counted = -1;
    const fake = fakeClient({
      readInbox: async () => inbox,
      answerQuestion: async (chat, id) => ({ chat, question: id }),
    });
    render(<InboxPage client={fake.client} go={() => undefined} onCount={(count) => (counted = count)} />);
    expect(await text("the review is clean")).toBeDefined();
    expect(screen.getByText("Which database?")).toBeDefined();
    expect(counted).toBe(2);
    fireEvent.click(await button(/SQLite/));
    const call = await fake.next("answerQuestion");
    expect(call.args.slice(0, 3)).toEqual(["chat-t2", "q7", { choice: "SQLite" }]);
    expect(await gone("Which database?")).toBe(true);
    expect(counted).toBe(1);
  });

  test("a yes or no question sends allow", async () => {
    const fake = fakeClient({
      readInbox: async () => ({ items: [{ kind: "question", chat: "chat-b", question: question({ id: "q1", text: "Delete the branch?" }) }] }),
      answerQuestion: async (chat, id) => ({ chat, question: id }),
    });
    render(<InboxPage client={fake.client} go={() => undefined} />);
    fireEvent.click(await button("No"));
    expect((await fake.next("answerQuestion")).args.slice(0, 3)).toEqual(["chat-b", "q1", { allow: false }]);
  });

  test("a question that takes text sends the text, several choices send choices", async () => {
    const fake = fakeClient({
      readInbox: async () => ({
        items: [
          { kind: "question", chat: "chat-a", question: question({ id: "q1", text: "What name?", freeText: true }) },
          {
            kind: "question",
            chat: "chat-b",
            question: question({ id: "q2", text: "Which checks?", multiple: true, choices: [{ label: "unit" }, { label: "lint" }] }),
          },
        ],
      }),
      answerQuestion: async (chat, id) => ({ chat, question: id }),
    });
    render(<InboxPage client={fake.client} go={() => undefined} />);
    const field = await appears(() => screen.queryAllByRole("textbox", { name: "Answer" })[0]);
    fireEvent.change(field, { target: { value: "operad" } });
    const named = await appears(() => screen.queryAllByRole("region", { name: "What name?" })[0]);
    fireEvent.click(await button("Answer", named));
    expect((await fake.next("answerQuestion")).args.slice(0, 3)).toEqual(["chat-a", "q1", { text: "operad" }]);
    fireEvent.click(await appears(() => screen.queryAllByRole("checkbox", { name: "lint" })[0]));
    const checks = await appears(() => screen.queryAllByRole("region", { name: "Which checks?" })[0]);
    fireEvent.click(await button("Answer", checks));
    expect((await fake.next("answerQuestion")).args.slice(0, 3)).toEqual(["chat-b", "q2", { choices: ["lint"] }]);
  });

  test("a refused answer keeps the question and shows why", async () => {
    const fake = fakeClient({
      readInbox: async () => ({ items: [{ kind: "question", chat: "chat-b", question: question({ id: "q1", text: "Go on?" }) }] }),
      answerQuestion: async () => Promise.reject(new Error('the question "q1" is no longer open')),
    });
    render(<InboxPage client={fake.client} go={() => undefined} />);
    fireEvent.click(await button("Yes"));
    expect(await text('the question "q1" is no longer open')).toBeDefined();
    expect(screen.getByText("Go on?")).toBeDefined();
  });

  test("a login link waiting in the inbox names the item to the shell, never its URL", async () => {
    const opened: string[] = [];
    const fake = fakeClient({
      readInbox: async () => ({ items: [{ kind: "login", prompt: "Log in to Tailscale", url: "https://login.tailscale.com/a/abc" }] }),
    });
    render(<InboxPage client={fake.client} go={() => undefined} openInboxLink={(item) => opened.push(item)} />);
    expect(await text("Log in to Tailscale")).toBeDefined();
    fireEvent.click(await button("Open the link"));
    expect(opened).toEqual(["login"]);
  });

  test("Done on a pending task takes it out of the inbox", async () => {
    const fake = fakeClient({
      readInbox: async () => ({ items: [{ kind: "task", task: task({ id: "t1", title: "Review the parser" }) }] }),
      doneTask: async (id) => task({ id, title: "Review the parser", state: "done", reason: undefined }),
    });
    render(<InboxPage client={fake.client} go={() => undefined} />);
    fireEvent.click(await button("Done"));
    expect((await fake.next("doneTask")).args.slice(0, 2)).toEqual(["t1", {}]);
    expect(await gone("Review the parser")).toBe(true);
  });
});
