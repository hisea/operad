import { describe, expect, test } from "bun:test";
import type { MessageItem, MessageToolItem } from "../../src/api/operad-api";
import { buildRun, livePieces, messagePieces, runWords, withStep, type LiveStep, type Step } from "../../src/logic/transcript";
import { WORDS } from "../../src/logic/words";

const call = (name: string, summary: string, extra: Partial<MessageToolItem> = {}): MessageToolItem => ({ kind: "tool", name, summary, result: "ok", ...extra });
const failed = (name: string, summary: string, error: string): MessageToolItem => call(name, summary, { result: "failed", error });
const refused = (name: string, summary: string, reason: string): MessageToolItem => call(name, summary, { result: "refused", reason });
const thinking = (text: string): Step => ({ kind: "thinking", text });
const words = (text: string): MessageItem => ({ kind: "text", text });

describe("a run's counts", () => {
  test("count every step, thinking and calls, however the lines fold them", () => {
    const run = buildRun([thinking("a"), call("read_file", "a.ts"), call("read_file", "b.ts"), call("read_file", "c.ts"), thinking("b")]);
    expect(run.steps).toBe(5);
    expect(run.lines.length).toBe(3);
    expect(run.failed).toBe(0);
    expect(run.refused).toBe(0);
  });

  test("count the failed and the refused calls apart", () => {
    const run = buildRun([call("a", "1"), failed("b", "2", "no"), failed("b", "3", "no"), refused("c", "4", "not allowed"), call("a", "5")]);
    expect(run.steps).toBe(5);
    expect(run.failed).toBe(2);
    expect(run.refused).toBe(1);
  });

  test("are said as the design words them: the count, then a failed and a refused count only when there are any", () => {
    expect(runWords(buildRun([call("a", "1")]))).toEqual({ count: "1 step", problems: [] });
    expect(runWords(buildRun([call("a", "1"), call("b", "2")])).count).toBe("2 steps");
    expect(runWords(buildRun([failed("a", "1", "x")])).problems).toEqual(["1 failed"]);
    expect(runWords(buildRun([refused("a", "1", "x")])).problems).toEqual(["1 refused"]);
    expect(runWords(buildRun([failed("a", "1", "x"), failed("a", "2", "x"), refused("a", "3", "x")])).problems).toEqual(["2 failed", "1 refused"]);
  });
});

describe("a run's lines", () => {
  test("fold the calls of one tool in a row into one line: the first summary and the count", () => {
    const run = buildRun([call("read_file", "a.ts"), call("read_file", "b.ts"), call("read_file", "c.ts")]);
    expect(run.lines).toHaveLength(1);
    const line = run.lines[0];
    expect(line?.kind).toBe("calls");
    if (line?.kind !== "calls") return;
    expect(line.name).toBe("read_file");
    expect(line.summary).toBe("a.ts");
    expect(line.count).toBe(3);
    expect(line.calls.map((each) => each.summary)).toEqual(["a.ts", "b.ts", "c.ts"]);
  });

  test("keep a single call as its own line, and a tool again after another as a new line", () => {
    const run = buildRun([call("read_file", "a.ts"), call("run_command", "ls"), call("read_file", "b.ts"), call("read_file", "c.ts")]);
    expect(run.lines.map((line) => line.kind)).toEqual(["call", "call", "calls"]);
  });

  test("do not fold a thinking into the calls around it", () => {
    const run = buildRun([call("read_file", "a.ts"), thinking("hm"), call("read_file", "b.ts")]);
    expect(run.lines.map((line) => line.kind)).toEqual(["call", "thinking", "call"]);
  });

  test("keep a failed call on its own line with its error, even between calls of its tool", () => {
    const run = buildRun([call("run_command", "ls"), failed("run_command", "nsh test", "no display to draw on"), call("run_command", "pwd")]);
    expect(run.lines).toHaveLength(3);
    expect(run.lines[1]).toMatchObject({ kind: "call", failed: true, summary: "nsh test", error: "no display to draw on" });
    expect(run.lines[0]).toMatchObject({ kind: "call", failed: false });
  });

  test("leave a refused call out of the lines, with its reason, and do not fold across it", () => {
    const run = buildRun([call("run_command", "ls"), refused("run_command", "security find-generic-password", "Reading the keychain is not allowed"), call("run_command", "pwd")]);
    expect(run.lines.map((line) => line.kind)).toEqual(["call", "call"]);
    expect(run.refusals).toEqual([{ key: "1", name: "run_command", summary: "security find-generic-password", reason: "Reading the keychain is not allowed" }]);
  });

  test("say the reason of a refusal from its error when the server sent no reason, and a call with no summary has an empty one", () => {
    const run = buildRun([call("run_command", "", { result: "refused", error: "denied by the access profile" })]);
    expect(run.refusals[0]?.reason).toBe("denied by the access profile");
    expect(run.refusals[0]?.summary).toBe("");
  });

  test("hold a run of 140 steps in a few lines, with every step counted", () => {
    const steps: Step[] = [];
    for (let at = 0; at < 140; at += 1) {
      if (at % 20 === 0) steps.push(thinking(`plan ${at}`));
      else if (at % 7 === 0) steps.push(failed("run_command", `cmd ${at}`, "failed"));
      else steps.push(call(["read_file", "run_command", "grep"][Math.floor(at / 10) % 3] ?? "grep", `x${at}`));
    }
    const run = buildRun(steps);
    expect(run.steps).toBe(140);
    expect(run.failed).toBe(steps.filter((step) => step.kind === "tool" && step.result === "failed").length);
    expect(run.lines.length).toBeLessThan(140);
    const counted = run.lines.reduce((sum, line) => sum + (line.kind === "calls" ? line.count : 1), 0);
    expect(counted).toBe(140);
    expect(runWords(run).count).toBe("140 steps");
  });
});

describe("a message's pieces", () => {
  test("are its words alone when it has no steps, and nothing when it has no words either", () => {
    expect(messagePieces({ text: "Done." })).toEqual([{ kind: "words", text: "Done." }]);
    expect(messagePieces({ text: "" })).toEqual([]);
  });

  test("put the steps between two pieces of words as one run each, in order", () => {
    const pieces = messagePieces({
      text: "First.\n\nSecond.",
      items: [words("First."), thinking("t"), call("a", "1"), words("Second."), call("b", "2"), call("b", "3")],
    });
    expect(pieces.map((piece) => piece.kind)).toEqual(["words", "run", "words", "run"]);
    const runs = pieces.flatMap((piece) => (piece.kind === "run" ? [piece] : []));
    expect(runs.map((piece) => piece.ordinal)).toEqual([0, 1]);
    expect(runs.map((piece) => piece.run.steps)).toEqual([2, 2]);
  });

  test("do not part two runs by a piece of blanks", () => {
    const pieces = messagePieces({ text: "", items: [call("a", "1"), words("\n\n"), call("a", "2")] });
    expect(pieces).toHaveLength(1);
    expect(pieces[0]?.kind === "run" && pieces[0].run.steps).toBe(2);
  });

  test("show a refusal right before an agent message with no words: the run and its reason, nothing else", () => {
    const pieces = messagePieces({
      text: "",
      items: [thinking("try"), call("run_command", "ls"), refused("run_command", "security find-generic-password -s operad", "Reading the keychain is not allowed for this task.")],
    });
    expect(pieces).toHaveLength(1);
    const piece = pieces[0];
    expect(piece?.kind).toBe("run");
    if (piece?.kind !== "run") return;
    expect(piece.run.steps).toBe(3);
    expect(piece.run.refused).toBe(1);
    expect(piece.run.refusals[0]?.reason).toBe("Reading the keychain is not allowed for this task.");
  });

  test("keep the whole words after the steps when the server left steps out", () => {
    const pieces = messagePieces({ text: "All the words.", items: [words("All"), call("a", "1"), words(" the")], itemsOmitted: 12 });
    expect(pieces.map((piece) => piece.kind)).toEqual(["run", "words"]);
    expect(pieces[1]).toEqual({ kind: "words", text: "All the words." });
  });

  test("keep the message's words when its steps came with none", () => {
    const pieces = messagePieces({ text: "Fixed it.", items: [call("a", "1")] });
    expect(pieces.map((piece) => piece.kind)).toEqual(["run", "words"]);
  });
});

describe("the reply being written", () => {
  const live = (step: Step, at: number): LiveStep => ({ step, at });

  test("places each step after the words that came before it", () => {
    const pieces = livePieces([live(call("a", "1"), 12), live(call("a", "2"), 12), live(call("b", "3"), 23)], "I will look.\n\nThen fix.");
    expect(pieces.map((piece) => piece.kind)).toEqual(["words", "run", "words", "run"]);
    expect(pieces[0]).toEqual({ kind: "words", text: "I will look." });
    expect(pieces[2]).toEqual({ kind: "words", text: "Then fix." });
  });

  test("is one run before any words, and shows no words while there are none", () => {
    const pieces = livePieces([live(call("a", "1"), 0)], "");
    expect(pieces).toHaveLength(1);
    expect(pieces[0]?.kind).toBe("run");
  });

  test("the last run says the latest step after its count, and an earlier run says none", () => {
    const pieces = livePieces([live(call("read_file", "a.ts"), 0), live(call("run_command", "bun test"), 5)], "Hello");
    const runs = pieces.flatMap((piece) => (piece.kind === "run" ? [piece.run] : []));
    expect(runs).toHaveLength(2);
    expect(runs[0]?.latest).toBeUndefined();
    expect(runs[1]?.latest).toBe("run_command bun test");
  });

  test("the latest step is the word for thinking when the agent is thinking, and a run that words follow says none", () => {
    expect(livePieces([live(thinking("hm"), 0)], "")[0]).toMatchObject({ run: { latest: WORDS.thinking } });
    const after = livePieces([live(call("a", "1"), 0)], "Done.");
    expect(after[0]).toMatchObject({ kind: "run" });
    expect(after[0]?.kind === "run" && after[0].run.latest).toBeUndefined();
  });

  test("a stored message shows no latest step", () => {
    const piece = messagePieces({ text: "", items: [call("a", "1")] })[0];
    expect(piece?.kind === "run" && piece.run.latest).toBeUndefined();
  });

  test("grows: each step sent adds to the count of the last run", () => {
    let steps: readonly LiveStep[] = [];
    const counts: number[] = [];
    for (const [index, step] of [call("a", "1"), call("a", "2"), failed("b", "3", "bad"), thinking("x")].entries()) {
      steps = withStep(steps, index, step, 0);
      const piece = livePieces(steps, "")[0];
      counts.push(piece?.kind === "run" ? piece.run.steps : -1);
    }
    expect(counts).toEqual([1, 2, 3, 4]);
  });
});

describe("a step sent by the stream", () => {
  test("thinking that grows replaces its item at the same index, not adds a step", () => {
    let steps = withStep([], 0, thinking("The brief"), 0);
    steps = withStep(steps, 0, thinking("The brief asks for"), 0);
    steps = withStep(steps, 0, thinking("The brief asks for the diff"), 0);
    expect(steps).toHaveLength(1);
    expect(steps[0]?.step).toEqual(thinking("The brief asks for the diff"));
  });

  test("steps at later indexes are kept in order, with their words position", () => {
    let steps = withStep([], 0, thinking("one"), 0);
    steps = withStep(steps, 1, call("a", "1"), 12);
    steps = withStep(steps, 2, thinking("one more"), 12);
    expect(steps).toHaveLength(3);
    expect(steps.map((step) => step.at)).toEqual([0, 12, 12]);
    expect(withStep([], 1, call("a", "1"), 0)).toHaveLength(0);
  });

  test("a thought of exactly 4000 characters followed by the same cut at 3999 stays one step", () => {
    const exact = "a".repeat(4_000);
    const cut = `${"a".repeat(3_999)}…`;
    let steps = withStep([], 0, thinking(exact), 0);
    steps = withStep(steps, 0, thinking(cut), 0);
    expect(steps).toHaveLength(1);
    expect(steps[0]?.step).toEqual(thinking(cut));
  });

  test("a call sent once, or replayed after a reconnect, replaces its own step", () => {
    const one = withStep([], 0, call("a", "1"), 0);
    expect(withStep(one, 0, call("a", "1"), 0)).toHaveLength(1);
    expect(withStep(one, 1, call("a", "2"), 0)).toHaveLength(2);
  });
});
