import { describe, expect, test } from "bun:test";
import type { LinkProgress, TaskLink } from "../../src/api/operad-api";
import { linkPills, runRows } from "../../src/logic/chain";
import chains from "./server-chains.json";

/**
 * The chains of seven tasks as the server sends them: `server-chains.json` is a copy of the output of the server's own functions
 * (`chainProgress`, `taskChainView`, `taskLinksView`), kept equal to it by `test/tasks/desktop-chain-fixture.test.ts` at the repo's root.
 * One table says, for each task, the pills (word, count, state, disabled) and the rows of each step (icon, result).
 */

interface Sent {
  readonly state: string;
  readonly progress: readonly LinkProgress[];
  readonly chain: readonly { readonly kind: string; readonly doer: string }[];
  readonly links: readonly TaskLink[];
}

type Pill = readonly [word: string, count: number | undefined, state: "now" | "failed" | "", disabled: boolean];
type Row = readonly [key: string, icon: string, result: string | undefined];

const TABLE: Readonly<Record<string, { readonly pills: readonly Pill[]; readonly rows: Readonly<Record<string, readonly Row[]>> }>> = {
  // Nothing began: every step of the progress is a pill that cannot be chosen, and no step has a row.
  queued: {
    pills: [["code", undefined, "", true], ["check", undefined, "", true], ["review", undefined, "", true]],
    rows: { code: [], check: [], review: [] },
  },
  // In prepare the first step already runs in the progress, but it has no record: still a disabled pill.
  prepare: {
    pills: [["code", undefined, "", true], ["check", undefined, "", true], ["review", undefined, "", true]],
    rows: { code: [], check: [], review: [] },
  },
  first: {
    pills: [["code", undefined, "now", false], ["check", undefined, "", true], ["review", undefined, "", true]],
    rows: { code: [["1", "state-working", undefined]], check: [], review: [] },
  },
  // The check failed, the code was entered again (two runs), the check failed again: its pill says 2 and the cross.
  failedTwice: {
    pills: [["code", 2, "", false], ["check", 2, "failed", false], ["review", undefined, "", true]],
    rows: {
      code: [["1:2", "state-done", "passed"], ["1:1", "state-queued", undefined]],
      check: [["3", "state-failed", "failed"], ["2", "state-failed", "failed"]],
      review: [],
    },
  },
  // The review sent the work back: the code step is entered again and runs; the review's run failed.
  goneBack: {
    pills: [["code", 2, "now", false], ["check", undefined, "", false], ["review", undefined, "failed", false]],
    rows: {
      code: [["1:2", "state-working", undefined], ["1:1", "state-queued", undefined]],
      check: [["2", "state-done", "passed"]],
      review: [["3", "state-failed", "failed"]],
    },
  },
  // A restart in the middle: the run it cut off (stoppedByRestart) has its row, neutral, and is not counted.
  restarted: {
    pills: [["code", undefined, "now", false], ["check", undefined, "", true], ["review", undefined, "", true]],
    rows: { code: [["2", "state-working", undefined], ["1", "state-queued", undefined]], check: [], review: [] },
  },
  done: {
    pills: [["code", undefined, "", false], ["check", undefined, "", false], ["review", undefined, "", false]],
    rows: {
      code: [["1", "state-done", "passed"]],
      check: [["2", "state-done", "passed"]],
      review: [["3", "state-done", "passed"]],
    },
  },
};

describe("the chains the server sends: pills and rows", () => {
  for (const [name, expected] of Object.entries(TABLE)) {
    test(name, () => {
      const sent = (chains as unknown as Record<string, Sent>)[name];
      if (sent === undefined) throw new Error(`no chain ${name}`);
      const detail = { chain: sent.chain.map((item) => ({ ...item })) as never, links: sent.links };
      const pills = linkPills({ state: sent.state as never, progress: sent.progress }, detail);
      expect(pills.map((pill): Pill => [pill.kind, pill.count, pill.dot ?? "", pill.number === undefined])).toEqual(expected.pills as Pill[]);
      for (const [kind, rows] of Object.entries(expected.rows)) {
        const made = runRows(detail, kind, 100_000).map((row): Row => [row.key, row.icon.name, row.result]);
        expect(made).toEqual(rows as Row[]);
      }
    });
  }
});
