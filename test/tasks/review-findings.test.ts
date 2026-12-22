/** Which findings block of a review's result is read (ADR 0002 D6). */

import { describe, expect, test } from "bun:test";
import type { TaskFinding } from "../../src/index.ts";
import { parseFindingsBlock } from "../../src/tasks/findings.ts";

const MAJOR: TaskFinding = { severity: "major", file: "src/a.ts", line: 12, summary: "missing test", fix: "add one" };
const MINOR: TaskFinding = { severity: "minor", file: "src/b.ts", line: 4, summary: "later cleanup", fix: "split the helper" };

const fenced = (value: unknown): string => `Checked the task.\n\n\`\`\`findings\n${JSON.stringify(value)}\n\`\`\``;

const CASES: readonly (readonly [name: string, result: string, findings: readonly TaskFinding[] | undefined])[] = [
  ["no block at all", "No block here.", undefined],
  ["nothing said", "", undefined],
  ["a fenced block", fenced([MINOR]), [MINOR]],
  ["an array wrapped in findings tags", `Checked the task.\n\n<findings>${JSON.stringify([MINOR])}</findings>`, [MINOR]],
  ["an array after a findings line with no fence", `Checked the task.\n\nfindings\n${JSON.stringify([MINOR])}`, [MINOR]],
  ["a broken array in findings tags", "Checked.\n\n<findings>[{\"severity\":\"major\",\"file\":\"a\"</findings>", undefined],
  ["a broken array after a findings line", "Checked.\n\nfindings\n[{\"severity\":\"major\",\"file\":\"a\"", undefined],
  ["a finding with an unknown severity", fenced([{ ...MAJOR, severity: "blocker" }]), undefined],
  ["a block that is not a list", fenced(MAJOR), undefined],
  ["the last block wins over an earlier quoted one", `${fenced([MAJOR])}\n\nOn second look the findings are empty.\n\n${fenced([])}`, []],
];

describe("the findings of a review's result", () => {
  test.each(CASES)("%s", (_name, result, findings) => {
    expect(parseFindingsBlock(result)).toEqual(findings === undefined ? undefined : [...findings]);
  });
});
