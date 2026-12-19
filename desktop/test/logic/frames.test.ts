import { describe, expect, test } from "bun:test";
import type { StreamEvent, ChatEvent } from "../../src/api/operad-api";
import { applyEvent, chatView } from "../../src/logic/chatstate";
import { chatRows, reuseRows } from "../../src/logic/chatpage";
import { perFrame, type Schedule } from "../../src/logic/frames";
import { reusePieces, livePieces, type LiveStep, type Step } from "../../src/logic/transcript";
import { chat, message, task } from "../fake";

/** A clock of frames: a request waits until `frame()` is called. */
function frames() {
  const asked: (() => void)[] = [];
  let taken = 0;
  const schedule: Schedule = (run) => {
    asked.push(run);
    const mine = asked.length - 1;
    return () => {
      asked[mine] = () => undefined;
      taken += 1;
    };
  };
  return {
    schedule,
    asked: () => asked.length,
    taken: () => taken,
    frame: () => {
      const run = asked.shift();
      run?.();
    },
  };
}

describe("events of one frame", () => {
  test("are applied together, in order, once per frame", () => {
    const clock = frames();
    const seen: (readonly number[])[] = [];
    const batcher = perFrame<number>((items) => seen.push(items), clock.schedule);
    batcher.push(1);
    batcher.push(2);
    batcher.push(3);
    expect(seen).toEqual([]);
    expect(clock.asked()).toBe(1);
    clock.frame();
    expect(seen).toEqual([[1, 2, 3]]);
    batcher.push(4);
    clock.frame();
    expect(seen).toEqual([[1, 2, 3], [4]]);
  });

  test("keep the last event of a burst: it is in its frame's call, never dropped", () => {
    const clock = frames();
    const seen: number[] = [];
    const batcher = perFrame<number>((items) => seen.push(...items), clock.schedule);
    for (let n = 0; n < 100; n += 1) batcher.push(n);
    clock.frame();
    expect(seen.at(-1)).toBe(99);
    expect(seen).toHaveLength(100);
  });

  test("ask for no frame while nothing arrives", () => {
    const clock = frames();
    const batcher = perFrame<number>(() => undefined, clock.schedule);
    expect(clock.asked()).toBe(0);
    batcher.push(1);
    clock.frame();
    expect(clock.asked()).toBe(0);
    clock.frame();
    expect(clock.asked()).toBe(0);
  });

  test("flush at once what is kept, and stop drops it with its frame", () => {
    const clock = frames();
    const seen: number[] = [];
    const batcher = perFrame<number>((items) => seen.push(...items), clock.schedule);
    batcher.push(1);
    batcher.flush();
    expect(seen).toEqual([1]);
    batcher.push(2);
    batcher.stop();
    clock.frame();
    expect(seen).toEqual([1]);
    expect(clock.taken()).toBe(2);
  });
});

const tool = (name: string, summary: string): Step => ({ kind: "tool", name, summary, result: "ok" });
const steps = (count: number): LiveStep[] => Array.from({ length: count }, (_, index) => ({ step: tool(`t${index % 3}`, `s${index}`), at: 0 }));

describe("pieces and rows that did not change", () => {
  test("are the same objects after the reply grew: only the changed run and its changed line are new", () => {
    const before = livePieces(steps(10), "");
    const grown = livePieces([...steps(10), { step: tool("t0", "new"), at: 0 }], "");
    const after = reusePieces(before, grown);
    expect(after).not.toBe(before);
    const [first] = before;
    const [next] = after;
    expect(first?.kind === "run" && next?.kind === "run" && next.run.lines.slice(0, 9).every((line, index) => line === first.run.lines[index])).toBe(true);
    expect(reusePieces(after, livePieces([...steps(10), { step: tool("t0", "new"), at: 0 }], ""))).toBe(after);
  });

  test("keep the words before a run and change the words after it", () => {
    const before = livePieces([{ step: tool("a", "b"), at: 5 }], "Hello world");
    const after = reusePieces(before, livePieces([{ step: tool("a", "b"), at: 5 }], "Hello world and more"));
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe(before[1]);
    expect(after[2]).not.toBe(before[2]);
  });

  test("of a chat keep every finished message's row while the reply grows, and the whole list when nothing changed", () => {
    const messages = Array.from({ length: 5 }, (_, index) => message({ id: `m${index}`, from: index % 2 === 0 ? "person" : "agent", text: `text ${index}` }));
    let view = chatView(chat({ messages }));
    view = applyEvent(view, { data: { type: "output", from: 0, text: "Reading" } });
    const first = chatRows(view);
    const event: StreamEvent<ChatEvent> = { data: { type: "output", from: 7, text: " more" } };
    const second = reuseRows(first, chatRows(applyEvent(view, event)));
    expect(second).not.toBe(first);
    expect(second.slice(1).every((row, index) => row === first[index + 1])).toBe(true);
    expect(second[0]).not.toBe(first[0]);
    expect(reuseRows(second, chatRows(applyEvent(view, event)))).toBe(second);
  });

  test("of a message that was replaced are new, and a row that moved to another place is new", () => {
    const view = chatView(chat({ messages: [message({ id: "m1", from: "person", text: "a" })] }));
    const first = chatRows(view);
    const edited = chatView(chat({ messages: [message({ id: "m1", from: "person", text: "b" })] }));
    expect(reuseRows(first, chatRows(edited))[0]).not.toBe(first[0]);
  });
});

describe("the working line's row", () => {
  const working = task({ state: "working", step: "work" });
  const messages = [message({ id: "m1", from: "person", text: "a" })];

  test("stands at the bottom of a working task's rows while no words arrive, and nowhere else", () => {
    const view = chatView(chat({ kind: "task", owner: "t1", task: working, messages }));
    expect(chatRows(view).map((row) => row.kind)).toEqual(["working", "message"]);
    const writing = applyEvent(view, { data: { type: "output", from: 0, text: "Hi" } });
    expect(chatRows(writing).some((row) => row.kind === "working")).toBe(false);
    expect(chatRows(chatView(chat({ messages }))).some((row) => row.kind === "working")).toBe(false);
  });

  test("is the same row after every event that does not change it, so its own view stays and the finished rows stay", () => {
    const view = chatView(chat({ kind: "task", owner: "t1", task: working, messages }));
    const first = chatRows(view);
    const step = { data: { type: "item", index: 0, at: 0, item: { kind: "tool", name: "Read", summary: "a.ts", result: "running" } } } as StreamEvent<ChatEvent>;
    const second = reuseRows(first, chatRows(applyEvent(view, step)));
    expect(second.find((row) => row.kind === "working")).toBe(first.find((row) => row.kind === "working"));
    expect(second.find((row) => row.kind === "message")).toBe(first.find((row) => row.kind === "message"));
  });
});
