import { describe, expect, test } from "bun:test";
import type { LinkProgress, TaskDetail, TaskLink } from "../../src/api/operad-api";
import { chooseRun, chooseStep, fieldShown, logEnd, nameCut, nameLimit, NAME_WIDTH, otherRuns, shownStep, stepContent, stepLine, stepTabs } from "../../src/logic/phonesteps";
import { linkRecord, linkView, runResult } from "../../src/logic/chain";
import chains from "./server-chains.json";

interface Sent {
  readonly state: "queued" | "working" | "pending" | "done";
  readonly step?: TaskDetail["step"];
  readonly progress: readonly LinkProgress[];
  readonly chain: NonNullable<TaskDetail["chain"]>;
  readonly links: readonly TaskLink[];
}
const sent = (name: string): Sent => (chains as unknown as Record<string, Sent>)[name] as Sent;
const task = (name: string) => ({ state: sent(name).state, progress: sent(name).progress });
const link = (name: string, at: number): TaskLink => sent(name).links[at] as TaskLink;

type Row = readonly [id: string, count: number | undefined, mark: "now" | "failed" | undefined, later: boolean];
const TABS: Readonly<Record<string, readonly Row[]>> = {
  queued: [["code", undefined, undefined, true], ["check", undefined, undefined, true], ["review", undefined, undefined, true]],
  prepare: [["code", undefined, undefined, true], ["check", undefined, undefined, true], ["review", undefined, undefined, true]],
  first: [["code", undefined, "now", false], ["check", undefined, undefined, true], ["review", undefined, undefined, true]],
  failedTwice: [["code", 2, undefined, false], ["check", 2, "failed", false], ["review", undefined, undefined, true]],
  goneBack: [["code", 2, "now", false], ["check", undefined, undefined, false], ["review", undefined, "failed", false]],
  // The run the restart cut off is neutral: the new run's mark is the step's.
  restarted: [["code", undefined, "now", false], ["check", undefined, undefined, true], ["review", undefined, undefined, true]],
  done: [["code", undefined, undefined, false], ["check", undefined, undefined, false], ["review", undefined, undefined, false]],
};

describe("the tabs, from the server's own chains", () => {
  for (const [name, rows] of Object.entries(TABS)) {
    test(name, () => {
      const tabs = stepTabs(task(name), sent(name));
      expect(tabs.map((tab): Row => [tab.id, tab.count, tab.mark, tab.later])).toEqual([...rows]);
    });
  }
  test("a task with no chain, or whose links are not read, has none", () => {
    expect(stepTabs({ state: "working" }, { links: [] })).toEqual([]);
    expect(stepTabs({ state: "working", progress: sent("first").progress }, undefined)).toEqual([]);
  });
});

describe("the step shown", () => {
  test("nothing chosen: the present step; a chosen step is its latest run, or the run chosen", () => {
    expect(shownStep(sent("failedTwice"), {})?.kind).toBe("check");
    expect(shownStep(sent("goneBack"), {})?.kind).toBe("code");
    expect(shownStep(sent("goneBack"), { kind: "check" })?.number).toBe(2);
    expect(shownStep(sent("failedTwice"), { kind: "check" })?.number).toBe(3);
    expect(shownStep(sent("failedTwice"), { kind: "check", run: 2 })?.number).toBe(2);
    // A step with no run falls back to the present one.
    expect(shownStep(sent("first"), { kind: "review" })?.kind).toBe("code");
  });
  test("a tap on the shown tab or on one not begun changes nothing; a tap on another chooses it", () => {
    const tabs = stepTabs(task("failedTwice"), sent("failedTwice"));
    const chosen = { kind: "code" };
    expect(chooseStep(chosen, tabs[0] as (typeof tabs)[number], "code")).toBe(chosen);
    expect(chooseStep(chosen, tabs[2] as (typeof tabs)[number], "code")).toBe(chosen);
    expect(chooseStep(chosen, tabs[1] as (typeof tabs)[number], "code")).toEqual({ kind: "check" });
  });
  test("a tap on an earlier run shows it in the same place; the latest run is followed again", () => {
    const detail = sent("failedTwice");
    const shown = link("failedTwice", 2);
    expect(chooseRun(detail, shown, 2, 2_100)).toEqual({ kind: "check", run: 2, at: 2_100 });
    expect(chooseRun(detail, shown, 3, 4_100)).toEqual({ kind: "check" });
  });
  test("an earlier round of a record that was gone back into can be chosen, is neutral, and is not among the other runs while shown", () => {
    // The server's failedTwice: the code record 1 began at 1000 and was entered again at 3100.
    const detail = sent("failedTwice");
    const record = link("failedTwice", 0);
    expect(chooseRun(detail, record, 1, 1_000)).toEqual({ kind: "code", run: 1, at: 1_000 });
    expect(chooseRun(detail, record, 1, 3_100)).toEqual({ kind: "code" });
    const first = shownStep(detail, { kind: "code", run: 1, at: 1_000 }) as TaskLink;
    const second = shownStep(detail, { kind: "code", run: 1, at: 3_100 }) as TaskLink;
    expect(second.state).toBe("passed");
    expect(first.state).not.toBe("passed");
    expect(first.reenteredAt).toBeUndefined();
    expect(first.endedAt).toBe(3_100);
    const line = stepLine(detail, first, 0);
    expect([line.failed, line.text === "passed"]).toEqual([false, false]);
    expect(otherRuns(detail, first, 0).map((row) => row.key)).toEqual(["1:2"]);
    expect(otherRuns(detail, second, 0).map((row) => row.key)).toEqual(["1:1"]);
    // Another round of a check record: the earlier one is chosen by its time, not by the record's number.
    const check = { ...link("failedTwice", 2), reenteredAt: [4_600] };
    const again: Sent = { ...detail, links: [...detail.links.slice(0, 2), check] };
    expect(shownStep(again, { kind: "check", run: 3, at: 4_100 })?.endedAt).toBe(4_600);
    expect(shownStep(again, { kind: "check", run: 3, at: 4_600 })?.reenteredAt).toEqual([4_600]);
  });
  test("what shows each step: the chat for the code, output for the commands, findings for the review", () => {
    const detail = sent("goneBack");
    expect(stepContent(detail, shownStep(detail, { kind: "code" }))).toBe("own");
    expect(stepContent(detail, shownStep(detail, { kind: "check" }))).toBe("exec");
    expect(stepContent(detail, shownStep(detail, { kind: "review" }))).toBe("review");
    expect(fieldShown("own")).toBe(true);
    expect(fieldShown("exec")).toBe(false);
    expect(fieldShown("review")).toBe(false);
  });
});

describe("the line of a run and the earlier runs", () => {
  test("a failed check is red; a run that works says working", () => {
    const failed = stepLine(sent("failedTwice"), link("failedTwice", 2), 10_000);
    expect([failed.text, failed.failed, failed.took]).toEqual(["failed", true, "1s"]);
    expect(stepLine(sent("first"), link("first", 0), 5_000).text).toBe("Working");
  });
  test("a review with findings is not red for them, and a run cut off has no result and is not red", () => {
    const found = { severity: "major", file: "a.ts", line: 1, summary: "s", fix: "f" } as const;
    const detail: Sent = { ...sent("done"), links: sent("done").links.map((one) => (one.kind === "review" ? { ...one, findings: [found] } : one)) };
    const review = detail.links.find((one) => one.kind === "review") as TaskLink;
    const line = stepLine(detail, review, 0);
    expect([line.text, line.failed]).toEqual(["1 finding", false]);
    const cutLine = stepLine(sent("restarted"), link("restarted", 0), 0);
    expect(cutLine.failed).toBe(false);
  });
  test("the other runs are every run of the step but the shown one, newest first", () => {
    const detail = sent("failedTwice");
    expect(otherRuns(detail, link("failedTwice", 2), 0).map((row) => row.key)).toEqual(["2"]);
    expect(otherRuns(detail, link("failedTwice", 1), 0).map((row) => row.key)).toEqual(["3"]);
    expect(otherRuns(sent("first"), link("first", 0), 0)).toEqual([]);
  });
});

describe("the row of tabs", () => {
  test("a name is cut at 132", () => {
    expect(nameCut(NAME_WIDTH)).toBe(true);
    expect(nameCut(NAME_WIDTH - 20)).toBe(false);
  });
  test("the limit grows with the text size, never below 132, and a name is cut at its own limit", () => {
    expect(nameLimit(1)).toBe(132);
    expect(nameLimit(1.25)).toBe(165);
    expect(nameLimit(0.85)).toBe(132);
    expect(nameCut(150, 1.25)).toBe(false);
    expect(nameCut(165, 1.25)).toBe(true);
    expect(nameCut(150, 1)).toBe(true);
  });
});

describe("the end of a log", () => {
  test("the last lines, none empty at the end", () => {
    const text = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");
    expect(logEnd(`${text}\n\n`).split("\n")).toHaveLength(12);
    expect(logEnd(text).split("\n")[11]).toBe("line 29");
    expect(logEnd("a\nb", 12)).toBe("a\nb");
  });
});

describe("the words of a step's line are the desktop's, for every kind and state", () => {
  // One step of each view, and a person's step of another name than the usual: the desktop's side is taken from its own
  // functions by the view of the step, never by a kind named here.
  const chain = [
    { kind: "code", doer: "agent", changes: true, reviews: false },
    { kind: "check", doer: "exec", commands: ["bun test"], changes: false, reviews: false },
    { kind: "approve", doer: "person", changes: false, reviews: false },
    { kind: "sign-off", doer: "person", changes: false, reviews: false },
    { kind: "review", doer: "agent", changes: false, reviews: true },
    { kind: "docs", doer: "agent", changes: false, reviews: false },
  ] as unknown as NonNullable<TaskDetail["chain"]>;
  const found = [{ severity: "major", file: "a.ts", line: 1, summary: "s", fix: "f" }] as const;
  const STATES: readonly (readonly [string, Partial<TaskLink>])[] = [
    ["open", {}],
    ["passed", {}],
    ["failed", {}],
    ["returned", { returnedBy: "failure" }],
    ["returned", { returnedBy: "person" }],
    ["stoppedByRestart", {}],
    ["stoppedByPerson", {}],
  ];
  const WITH_FINDINGS: readonly (readonly [string, Partial<TaskLink>])[] = [["no findings", { findings: [] }], ["findings", { findings: found }]];
  const run = (kind: string, state: string, more: Partial<TaskLink>): TaskLink => ({ number: 1, kind, state, startedAt: 1_000, ...(state === "open" ? {} : { endedAt: 2_000 }), ...more });
  for (const step of chain) {
    const rows = step.reviews ? [...STATES.map(([state, more]) => [state, more] as const), ...WITH_FINDINGS.map(([, more]) => ["passed", more] as const)] : STATES;
    for (const [state, more] of rows) {
      test(`${step.kind} ${state}${more.findings === undefined ? "" : ` with ${more.findings.length} findings`}${more.returnedBy === undefined ? "" : ` by ${more.returnedBy}`}`, () => {
        const link = run(step.kind, state, more);
        const detail = { chain, links: [link] };
        const line = stepLine(detail, link, 5_000);
        // A person's step says the record's words; the others their run's result, or the record's where a run has none.
        const desktop = linkView(detail, link) === "person" ? linkRecord(detail, link, 5_000).state : (runResult(detail, link).text ?? linkRecord(detail, link, 5_000).state);
        expect(line.text).toBe(desktop);
        expect(line.failed).toBe(runResult(detail, link).failed);
      });
    }
  }
  test("a person's step passed is approved by you, whatever its name, and waiting while open", () => {
    for (const kind of ["approve", "sign-off"]) {
      const passed = run(kind, "passed", {});
      const open = run(kind, "open", {});
      expect(stepLine({ chain, links: [passed] }, passed, 5_000).text).toBe("approved by you");
      expect(stepLine({ chain, links: [open] }, open, 5_000).text).toBe(`waiting for you to approve the ${kind} link`);
    }
  });
});
