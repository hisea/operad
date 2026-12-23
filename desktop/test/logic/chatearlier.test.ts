// A chat opened on its newest messages, both apps' (../../src/logic/): the older ones put before them, the rows'
// numbers while that happens, when the session reads, and the height a list takes a row to be.
import { describe, expect, test } from "bun:test";
import type { Chat, OperadClient } from "../../src/api/operad-api";
import { chatRows, messageSize } from "../../src/logic/chatpage";
import { CHAT_PAGE, ChatSession, type Cells } from "../../src/logic/chatsession";
import { chatView, withEarlier } from "../../src/logic/chatstate";
import { chat, fakeClient, message } from "../fake";

const said = (id: string, from: "person" | "agent" = "person", more: { newSession?: boolean } = {}) => message({ id, from, text: id, ...more });
const answered = (id: string, after: string) => ({ id, text: id, answer: { text: "yes" }, after, answeredAt: 1 });

/** A chat's newest messages, m3 and m4, as a server that left older ones out answers. */
const NEWEST: Chat = chat({ messages: [said("m3"), said("m4", "agent")], earlier: true });

describe("older messages put before the ones held", () => {
  const TABLE: readonly {
    readonly name: string;
    readonly read: Partial<Chat>;
    readonly messages: readonly string[];
    readonly earlier: boolean;
    readonly base: number;
    readonly ended?: readonly string[];
    readonly begins?: readonly string[];
  }[] = [
    { name: "with still older ones left", read: { messages: [said("m1"), said("m2")], earlier: true }, messages: ["m1", "m2", "m3", "m4"], earlier: true, base: -2 },
    { name: "the chat's first ones", read: { messages: [said("m1"), said("m2")] }, messages: ["m1", "m2", "m3", "m4"], earlier: false, base: -2 },
    { name: "one that is held already is added no second time", read: { messages: [said("m2"), said("m3")] }, messages: ["m2", "m3", "m4"], earlier: false, base: -1 },
    { name: "none", read: { messages: [] }, messages: ["m3", "m4"], earlier: false, base: 0 },
    { name: "a question that ended among them comes first", read: { messages: [said("m2")], answered: [answered("q1", "m2")] }, messages: ["m2", "m3", "m4"], earlier: false, base: -1, ended: ["q1"] },
    {
      name: "a new session that began with the first one held is placed after the one before it",
      read: { messages: [said("m2")] },
      messages: ["m2", "m3", "m4"],
      earlier: false,
      base: -1,
      begins: ["m2"],
    },
  ];
  for (const one of TABLE) {
    test(one.name, () => {
      const held = chatView(one.begins === undefined ? NEWEST : { ...NEWEST, messages: [said("m3", "person", { newSession: true }), said("m4", "agent")] });
      const next = withEarlier(held, chat(one.read));
      expect(next.messages.map((entry) => entry.id)).toEqual([...one.messages]);
      expect(next.earlier === true).toBe(one.earlier);
      expect(next.base ?? 0).toBe(one.base);
      expect(next.ended.map((entry) => entry.id)).toEqual([...(one.ended ?? [])]);
      expect([...next.begins]).toEqual([...(one.begins ?? [])]);
    });
  }
});

describe("the rows of a chat read in part", () => {
  const rows = (view: ReturnType<typeof chatView>) => chatRows(view).flatMap((row) => (row.kind === "message" ? [{ key: row.key, index: row.index, first: row.first }] : []));

  test("a message's row keeps its number as older ones come in, and no message is the first until the chat's first is held", () => {
    const held = chatView(NEWEST);
    expect(rows(held)).toEqual([
      { key: "message:m4", index: 1, first: false },
      { key: "message:m3", index: 0, first: false },
    ]);
    const whole = withEarlier(held, chat({ messages: [said("m1"), said("m2")] }));
    expect(rows(whole)).toEqual([
      { key: "message:m4", index: 1, first: false },
      { key: "message:m3", index: 0, first: false },
      { key: "message:m2", index: -1, first: false },
      { key: "message:m1", index: -2, first: true },
    ]);
  });

  test("the reply being written is numbered after the last message", () => {
    const view = { ...withEarlier(chatView(NEWEST), chat({ messages: [said("m1"), said("m2")] })), output: "writing" };
    const output = chatRows(view).find((row) => row.kind === "output");
    expect(output?.kind === "output" ? output.index : undefined).toBe(2);
  });

  // Each row's head as the page drew it: whether it stands under the sender named above it, and whether it is the chat's first.
  const heads = (view: ReturnType<typeof chatView>) => chatRows(view).flatMap((row) => (row.kind === "message" ? [`${row.message.id}${row.continued ? " continued" : ""}${row.first ? " first" : ""}`] : [])).reverse();

  test("a message that was at the top keeps its head when older ones of the same run come, and again with the ones before those", () => {
    const held = chatView(chat({ messages: [said("m5", "agent"), said("m6", "agent")], earlier: true }));
    expect(heads(held)).toEqual(["m5", "m6 continued"]);
    const more = withEarlier(held, chat({ messages: [said("m3", "agent"), said("m4", "agent")], earlier: true }));
    expect(heads(more)).toEqual(["m3", "m4 continued", "m5", "m6 continued"]);
    const all = withEarlier(more, chat({ messages: [said("m1"), said("m2", "agent")] }));
    expect(heads(all)).toEqual(["m1 first", "m2", "m3", "m4 continued", "m5", "m6 continued"]);
  });

  test("a person's message that was on the page does not turn into the chat's first when no older one of a person comes", () => {
    const held = chatView(chat({ messages: [said("m3", "agent"), said("m4")], earlier: true }));
    expect(heads(withEarlier(held, chat({ messages: [said("m2", "agent")] })))).toEqual(["m2", "m3", "m4"]);
  });
});

const cells: Cells = {
  signal: <T>(first: T) => {
    let value = first;
    return Object.assign((): T => value, {
      set: (next: T) => {
        value = next;
      },
      update: (change: (now: T) => T) => {
        value = change(value);
      },
    });
  },
  computed: <T>(read: (previous: T | undefined) => T) => () => read(undefined),
  untracked: <T>(read: () => T) => read(),
};

describe("when the session reads older messages", () => {
  const OLDER = chat({ messages: [said("m1"), said("m2")] });

  /** A session on a chat whose newest messages are `first`, and what each later read of it asks. */
  async function opened(first: Chat, later: () => Promise<Chat> = () => Promise.resolve(OLDER)) {
    const queries: unknown[] = [];
    const fake = fakeClient({
      readChat: ((_id: string, query?: unknown) => {
        queries.push(query);
        return queries.length === 1 ? Promise.resolve(first) : later();
      }) as OperadClient["readChat"],
      chatEvents: () => new Promise(() => undefined),
    });
    const session = new ChatSession(cells, fake.client, "chat-b", { schedule: () => () => undefined });
    await Promise.resolve();
    return { session, queries };
  }
  const held = (session: ChatSession) => session.view()?.messages.map((entry) => entry.id);

  test("the chat is opened on its newest messages", async () => {
    const { queries } = await opened(NEWEST);
    expect(queries).toEqual([{ limit: String(CHAT_PAGE) }]);
  });

  test("the next few are asked from the first one held", async () => {
    const { session, queries } = await opened(NEWEST);
    await session.readEarlier();
    expect(queries[1]).toEqual({ before: "m3", limit: String(CHAT_PAGE) });
    expect(held(session)).toEqual(["m1", "m2", "m3", "m4"]);
  });

  test("all of them are asked with no limit", async () => {
    const { session, queries } = await opened(NEWEST);
    await session.readEarlier(true);
    expect(queries[1]).toEqual({ before: "m3" });
  });

  test("nothing is asked when nothing was left out, as with an older server", async () => {
    const { session, queries } = await opened(chat({ messages: [said("m3")] }));
    await session.readEarlier();
    expect(queries).toHaveLength(1);
  });

  test("one read is made at a time", async () => {
    let answer = (_: Chat): void => undefined;
    const { session, queries } = await opened(NEWEST, () => new Promise((resolve) => (answer = resolve)));
    const first = session.readEarlier();
    const second = session.readEarlier();
    expect(queries).toHaveLength(2);
    answer(OLDER);
    await Promise.all([first, second]);
    expect(held(session)).toEqual(["m1", "m2", "m3", "m4"]);
  });

  test("a read that fails changes nothing, and the next ask tries again", async () => {
    let reads = 0;
    const { session, queries } = await opened(NEWEST, () => ((reads += 1) === 1 ? Promise.reject(new Error("lost")) : Promise.resolve(OLDER)));
    await session.readEarlier();
    expect(held(session)).toEqual(["m3", "m4"]);
    await session.readEarlier();
    expect(queries).toHaveLength(3);
    expect(held(session)).toEqual(["m1", "m2", "m3", "m4"]);
  });

  test("an answer that comes after the page was left is not shown", async () => {
    let answer = (_: Chat): void => undefined;
    const { session } = await opened(NEWEST, () => new Promise((resolve) => (answer = resolve)));
    const read = session.readEarlier();
    session.dispose();
    answer(OLDER);
    await read;
    expect(held(session)).toEqual(["m3", "m4"]);
  });
});

describe("how tall a list takes a message to be", () => {
  const TABLE: readonly { readonly name: string; readonly lengths: readonly number[]; readonly size: number }[] = [
    { name: "no messages", lengths: [], size: 50 },
    { name: "short lines: as little as a list takes by itself", lengths: [0, 20], size: 50 },
    { name: "from the length of the words", lengths: [1000], size: 440 },
    { name: "the mean of them", lengths: [200, 2800], size: 640 },
    { name: "never past what a window holds", lengths: [100_000], size: 800 },
  ];
  for (const one of TABLE) {
    test(one.name, () => expect(messageSize(one.lengths.map((length) => ({ text: "a".repeat(length) })))).toBe(one.size));
  }
});
