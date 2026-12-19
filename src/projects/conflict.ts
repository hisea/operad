/**
 * Whether a conflict of a merge was settled in the file itself, for the commit
 * the server makes of an agent's work (docs/backlog/task-kinds.md, rule 11).
 */

import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "./git.ts";

/** How many characters a conflict mark has unless the file's attributes say another number. */
const MARK_SIZE = 7;

/** The lines of a text, without what ends them. */
function linesOf(text: string): readonly string[] {
  return text.split(/\r?\n/);
}

/** The text of one side of a conflict, or undefined when it is no regular file or no text. */
function sideText(tree: string, entries: readonly string[], stage: 2 | 3): string | undefined {
  for (const entry of entries) {
    const match = /^100\d{3} ([0-9a-f]+) (\d)\t/.exec(entry);
    if (match?.[1] === undefined || match[2] !== String(stage)) continue;
    const blob = git(tree, ["cat-file", "blob", match[1]], true);
    return blob.ok && !blob.out.includes("\u0000") ? blob.out : undefined;
  }
  return undefined;
}

/** The size of the marks git writes in a file, or undefined when its attributes let git write none. */
function markSize(tree: string, file: string): number | undefined {
  const asked = git(tree, ["check-attr", "-z", "merge", "conflict-marker-size", "--", file], true);
  if (!asked.ok) return undefined;
  const [, , merge = "", , , size = ""] = asked.out.split("\u0000");
  if (merge !== "unspecified" && merge !== "set" && merge !== "text") return undefined;
  return /^[1-9]\d*$/.test(size) ? Number(size) : MARK_SIZE;
}

/**
 * Whether a file git still reports as unmerged was settled by editing it. Only a
 * text both sides have can show it: git marked the conflict there, and none of
 * the marks is left. A line that looks like one may be a side's own text, so it
 * may stand in the file as often as in the side that has it most often, and no
 * more: a file that truly keeps such a line from both sides is refused, which is
 * the safe way round. That file, and any where git leaves one side in place or
 * nothing, is settled only once it was added or removed in git.
 */
export function settledInFile(tree: string, file: string): boolean {
  const listed = git(tree, ["--literal-pathspecs", "ls-files", "--unmerged", "-z", "--", file], true);
  if (!listed.ok) return false;
  const entries = listed.out.split("\u0000");
  const ours = sideText(tree, entries, 2);
  const theirs = sideText(tree, entries, 3);
  const size = markSize(tree, file);
  if (ours === undefined || theirs === undefined || size === undefined) return false;
  const path = join(tree, file);
  try {
    if (!lstatSync(path).isFile()) return false;
    const text = readFileSync(path, "utf8");
    if (text.includes("\u0000")) return false;
    const mark = new RegExp(`^(?:<{${size}}|\\|{${size}}|={${size}}|>{${size}})(?: |$)`);
    const times = (side: string, line: string): number => linesOf(side).filter((item) => item === line).length;
    return [...new Set(linesOf(text).filter((line) => mark.test(line)))].every(
      (line) => times(text, line) <= Math.max(times(ours, line), times(theirs, line)),
    );
  } catch {
    return false;
  }
}
