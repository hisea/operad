import { describe, expect, test } from "bun:test";
import { applyEvent, chatView, followChat, type ChatView } from "../../src/logic/chatstate";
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
    let view = applyEvent(chatView(chat()), { data: { type: "item", item: { kind: "thinking", text: "weigh" } } });
    view = applyEvent(view, { data: { type: "item", item: { kind: "thinking", text: "weigh it" } } });
    expect(view.steps).toEqual([{ step: { kind: "thinking", text: "weigh it" }, at: 0 }]);
    view = applyEvent(view, { data: { type: "output", from: 0, text: "Reading" } });
    view = applyEvent(view, { data: { type: "item", item: { kind: "tool", name: "read_file", summary: "a.ts", result: "ok" } } });
    expect(view.steps.map((step) => step.at)).toEqual([0, 7]);
    expect(view.lastEventId).toBe("5");
  });

  test("the agent's message replaces the steps sent, and a person's message leaves them", () => {
    let view = applyEvent(chatView(chat()), { data: { type: "item", item: { kind: "tool", name: "read_file", result: "ok" } } });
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
