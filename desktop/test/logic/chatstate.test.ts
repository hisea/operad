import { describe, expect, test } from "bun:test";
import { applyEvent, chatView, followChat, includesOf, type ChatView } from "../../src/logic/chatstate";
import { livePieces } from "../../src/logic/transcript";
import { chat, fakeClient, fakeStream, message, question } from "../fake";

describe("the chat's events", () => {
  test("are applied in order: output grows and is cut, the agent's message replaces it", () => {
    let view: ChatView = chatView(chat());
    view = applyEvent(view, { data: { type: "output", from: 0, text: "abc" } });
    view = applyEvent(view, { data: { type: "output", from: 2, text: "Z!" } });
    expect(view.output).toBe("abZ!");
    view = applyEvent(view, { id: "6", data: { type: "message", message: message({ id: "m2", text: "abZ!" }) } });
    expect(view.output).toBe("");
    expect(view.lastEventId).toBe("6");
    // The same message again (seen in the read and the stream) is shown once.
    view = applyEvent(view, { id: "7", data: { type: "message", message: message({ id: "m2", text: "abZ!" }) } });
    expect(view.messages.map((item) => item.id)).toEqual(["m1", "m2"]);
    view = applyEvent(view, { id: "8", data: { type: "question", question: question() } });
    view = applyEvent(view, { id: "9", data: { type: "question-end", question: "q1", reason: "answered" } });
    expect(view.questions).toEqual([]);
    expect(view.ended).toEqual([{ id: "q1", text: "Which database?", reason: "answered" }]);
  });

  test("a step item is kept with the words written before it; thinking that grows is one step", () => {
    let view = applyEvent(chatView(chat()), { data: { type: "item", index: 0, at: 0, item: { kind: "thinking", text: "weigh" } } });
    view = applyEvent(view, { data: { type: "item", index: 0, at: 0, item: { kind: "thinking", text: "weigh it" } } });
    expect(view.steps).toEqual([{ step: { kind: "thinking", text: "weigh it" }, at: 0 }]);
    view = applyEvent(view, { data: { type: "output", from: 0, text: "Reading" } });
    view = applyEvent(view, { data: { type: "item", index: 1, at: 7, item: { kind: "tool", name: "read_file", summary: "a.ts", result: "ok" } } });
    expect(view.steps.map((step) => step.at)).toEqual([0, 7]);
    // The same replay again changes nothing.
    view = applyEvent(view, { data: { type: "item", index: 0, at: 0, item: { kind: "thinking", text: "weigh it" } } });
    expect(view.steps).toHaveLength(2);
    expect(view.lastEventId).toBe("5");
  });

  test("a thought of exactly 4000 characters followed by the same cut at 3999 stays one step", () => {
    const exact = "a".repeat(4_000);
    const cut = `${"a".repeat(3_999)}…`;
    let view = applyEvent(chatView(chat()), { data: { type: "item", index: 0, at: 0, item: { kind: "thinking", text: exact } } });
    view = applyEvent(view, { data: { type: "item", index: 0, at: 0, item: { kind: "thinking", text: cut } } });
    expect(view.steps).toEqual([{ step: { kind: "thinking", text: cut }, at: 0 }]);
  });

  test("a late joiner places words and steps in order from the item's at", () => {
    let view = applyEvent(chatView(chat()), { data: { type: "item", index: 0, at: 5, item: { kind: "thinking", text: "hm" } } });
    view = applyEvent(view, { data: { type: "item", index: 1, at: 11, item: { kind: "tool", name: "bash", summary: "ls", result: "ok" } } });
    view = applyEvent(view, { data: { type: "output", from: 0, text: "Hello world" } });
    const pieces = livePieces(view.steps, view.output);
    expect(pieces.map((piece) => piece.kind)).toEqual(["words", "run", "words", "run"]);
    expect(pieces[0]).toEqual({ kind: "words", text: "Hello" });
    expect(pieces[2]).toEqual({ kind: "words", text: "world" });
  });

  test("a running call counts as one step, names itself as latest, and its end replaces it", () => {
    let view = applyEvent(chatView(chat()), {
      data: {
        type: "item",
        index: 0,
        at: 0,
        item: { kind: "tool", name: "bash", summary: "ls", result: "running" },
      },
    });
    const running = livePieces(view.steps, view.output)[0];
    expect(running?.kind === "run" && running.run.steps).toBe(1);
    expect(running?.kind === "run" && running.run.failed).toBe(0);
    expect(running?.kind === "run" && running.run.refused).toBe(0);
    expect(running?.kind === "run" && running.run.latest).toBe("bash ls");
    view = applyEvent(view, {
      data: {
        type: "item",
        index: 0,
        at: 0,
        item: { kind: "tool", name: "bash", summary: "ls", result: "ok" },
      },
    });
    expect(view.steps).toEqual([
      { step: { kind: "tool", name: "bash", summary: "ls", result: "ok" }, at: 0 },
    ]);
  });

  test("the agent's message replaces the steps sent, and a person's message leaves them", () => {
    let view = applyEvent(chatView(chat()), { data: { type: "item", index: 0, at: 0, item: { kind: "tool", name: "read_file", result: "ok" } } });
    view = applyEvent(view, { id: "6", data: { type: "message", message: message({ id: "m9", from: "person" }) } });
    expect(view.steps).toHaveLength(1);
    view = applyEvent(view, { id: "7", data: { type: "message", message: message({ id: "m10", text: "Done." }) } });
    expect(view.steps).toEqual([]);
  });

  test("a person's message leaves the agent's reply so far", () => {
    let view = applyEvent(chatView(chat()), { data: { type: "output", from: 0, text: "half" } });
    view = applyEvent(view, { id: "6", data: { type: "message", message: message({ id: "m9", from: "person" }) } });
    expect(view.output).toBe("half");
  });

  test("following across three reconnects keeps the steps and their order", async () => {
    const replay = [
      { type: "output" as const, from: 0, text: "I will look." },
      { type: "item" as const, index: 0, at: 0, item: { kind: "thinking" as const, text: "weigh it" } },
      { type: "item" as const, index: 1, at: 12, item: { kind: "tool" as const, name: "read_file", summary: "a.ts", result: "ok" as const } },
    ];
    const streams = Array.from({ length: 4 }, () => {
      const stream = fakeStream();
      for (const event of replay) stream.push(event);
      stream.end();
      return stream;
    });
    let calls = 0;
    const fake = fakeClient({
      chatEvents: async () => {
        calls += 1;
        return (streams.shift() ?? fakeStream()).response;
      },
    });
    const stop = new AbortController();
    let view: ChatView = chatView(chat());
    const counts: number[] = [];
    let waited = 0;
    await followChat({
      client: fake.client,
      chat: "c1",
      from: "5",
      signal: stop.signal,
      onEvent: (event) => {
        view = applyEvent(view, event);
      },
      wait: async () => {
        waited += 1;
        counts.push(view.steps.length);
        if (waited === 4) stop.abort();
      },
    });
    expect(calls).toBe(4);
    expect(counts).toEqual([2, 2, 2, 2]);
    expect(view.steps).toEqual([
      { step: { kind: "thinking", text: "weigh it" }, at: 0 },
      { step: { kind: "tool", name: "read_file", summary: "a.ts", result: "ok" }, at: 12 },
    ]);
  });

  test("following reconnects with the last event id after the stream ends", async () => {
    const first = fakeStream();
    const second = fakeStream();
    const streams = [first, second];
    const fake = fakeClient({ chatEvents: async () => (streams.shift() ?? fakeStream()).response });
    const stop = new AbortController();
    const seen: string[] = [];
    const states: string[] = [];
    let waited = 0;
    let done: () => void = () => undefined;
    const twoSeen = new Promise<void>((resolve) => (done = resolve));
    const following = followChat({
      client: fake.client,
      chat: "c1",
      from: "5",
      signal: stop.signal,
      onEvent: (event) => {
        seen.push(event.id ?? "-");
        if (seen.length === 2) done();
      },
      onState: (state) => states.push(state),
      wait: async () => {
        waited += 1;
      },
    });
    expect((await fake.next("chatEvents")).args.slice(0, 2)).toEqual(["c1", "5"]);
    first.push({ type: "message", message: message({ id: "m2" }) }, "6");
    first.end();
    expect((await fake.next("chatEvents")).args.slice(0, 2)).toEqual(["c1", "6"]);
    second.push({ type: "message", message: message({ id: "m3" }) }, "7");
    await twoSeen;
    stop.abort();
    second.end();
    await following;
    expect(seen).toEqual(["6", "7"]);
    expect(waited).toBe(1);
    expect(states.slice(0, 3)).toEqual(["live", "reconnecting", "live"]);
  });
});

describe("a message told again as the start of a new session", () => {
  const first = message({ id: "m1", from: "person", text: "one" });
  const reply = message({ id: "m2", from: "agent", text: "ok" });
  const second = message({ id: "m3", from: "person", text: "two" });
  const told = (view: ChatView, newSession: boolean): ChatView =>
    applyEvent(view, { id: "9", data: { type: "message", message: { ...second, ...(newSession ? { newSession: true } : {}) } } });

  test("gets the line before it once, and the message is not there twice", () => {
    const held = chatView(chat({ messages: [first, reply, second] }));
    const marked = told(told(held, true), true);
    expect(marked.begins).toEqual(["m2"]);
    expect(marked.messages.map((one) => one.id)).toEqual(["m1", "m2", "m3"]);
    expect(chatView(chat({ messages: marked.messages })).begins).toEqual(["m2"]);
  });

  test("without the mark changes nothing", () => {
    const held = chatView(chat({ messages: [first, reply, second] }));
    expect(told(held, false).begins).toEqual([]);
  });
});

describe("a round that waits for a place", () => {
  const place = (waits: boolean, runs: boolean) => ({ data: { type: "place" as const, waits, runs } });

  test("the view says so from the read or an event, and that it has its place until its reply comes", () => {
    let view = chatView(chat({ waitsForPlace: true }));
    expect(view.waitsForPlace).toBe(true);
    view = applyEvent(view, place(false, true));
    expect([view.waitsForPlace, view.gotPlace]).toEqual([undefined, true]);
    view = applyEvent(view, { id: "6", data: { type: "message", message: message({ id: "m2", from: "agent", text: "Done." }) } });
    expect(view.gotPlace).toBeUndefined();
    view = applyEvent(view, place(true, false));
    expect(view.waitsForPlace).toBe(true);
    // It gave way, or its server went: nothing of it runs.
    view = applyEvent(view, place(false, false));
    expect([view.waitsForPlace, view.gotPlace]).toEqual([undefined, undefined]);
  });

  test("what a connect tells of a round that never waited changes nothing", () => {
    const view = chatView(chat({ waitsForPlace: false }));
    expect(applyEvent(view, place(false, true))).toBe(view);
  });

  test("the stream is asked only for what the server that answered the read knows", () => {
    const { waiting: _none, ...older } = chat();
    expect(includesOf(older)).toEqual({});
    expect(includesOf({ waiting: [] })).toEqual({ include: ["waiting"] });
    expect(includesOf({ waiting: [], waitsForPlace: false })).toEqual({ include: ["waiting", "place"] });
  });
});
