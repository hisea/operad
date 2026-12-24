/** Which findings block of a review's result is read (ADR 0002 D6). */

import { describe, expect, test } from "bun:test";
import type { TaskFinding } from "../../src/index.ts";
import { parseFindingsBlock } from "../../src/tasks/findings.ts";

const MAJOR: TaskFinding = { severity: "major", file: "src/a.ts", line: 12, summary: "missing test", fix: "add one" };
const MINOR: TaskFinding = { severity: "minor", file: "src/b.ts", line: 4, summary: "later cleanup", fix: "split the helper" };

const fenced = (value: unknown): string => `Checked the task.\n\n\`\`\`findings\n${JSON.stringify(value)}\n\`\`\``;
const jsonFenced = (content: string): string => `Checked the task.\n\n\`\`\`json\n${content}\n\`\`\``;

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
  ["a fenced json block of findings", jsonFenced(JSON.stringify([MINOR])), [MINOR]],
  ["a fenced json block with an empty array", jsonFenced("[]"), undefined],
  ["an empty json block does not hide an earlier findings block", `${fenced([MAJOR])}\n\n${jsonFenced("[]")}`, [MAJOR]],
  ["a json block that is not an array", jsonFenced(JSON.stringify(MAJOR)), undefined],
  ["a json block with an invalid finding", jsonFenced(JSON.stringify([MAJOR, { ...MINOR, severity: "blocker" }])), undefined],
  ["a json block with text after its array", jsonFenced(`${JSON.stringify([MINOR])} more`), undefined],
  ["a json block of another shape does not hide an earlier findings block", `${fenced([MAJOR])}\n\n${jsonFenced(JSON.stringify({ severity: "major" }))}`, [MAJOR]],
  ["an invalid json block does not hide an earlier findings block", `${fenced([MAJOR])}\n\n${jsonFenced(JSON.stringify([{ ...MAJOR, severity: "blocker" }]))}`, [MAJOR]],
  ["an earlier fenced findings block wins over a later json block", `${fenced([MAJOR])}\n\n${jsonFenced(JSON.stringify([MINOR]))}`, [MAJOR]],
  ["an earlier findings tag block wins over a later json block", `Checked.\n\n<findings>${JSON.stringify([MAJOR])}</findings>\n\n${jsonFenced(JSON.stringify([MINOR]))}`, [MAJOR]],
  ["an earlier findings heading block wins over a later json block", `Checked.\n\nfindings\n${JSON.stringify([MAJOR])}\n\n${jsonFenced(JSON.stringify([MINOR]))}`, [MAJOR]],
  ["a json block before an explicit block loses to it", `${jsonFenced(JSON.stringify([MINOR]))}\n\n${fenced([MAJOR])}`, [MAJOR]],
  ["the last valid json block wins over an earlier one", `${jsonFenced(JSON.stringify([MAJOR]))}\n\n${jsonFenced(JSON.stringify([MINOR]))}`, [MINOR]],
  ["an invalid json block after a valid one does not hide it", `${jsonFenced(JSON.stringify([MAJOR]))}\n\n${jsonFenced(JSON.stringify({ ok: true }))}`, [MAJOR]],
];

describe("the findings of a review's result", () => {
  test.each(CASES)("%s", (_name, result, findings) => {
    expect(parseFindingsBlock(result)).toEqual(findings === undefined ? undefined : [...findings]);
  });
});
