/**
 * What the question about a proposal shows a person: what changes, why, and
 * for each file the lines that change. The same words as a settings change.
 */

import type { BotProposal } from "./proposals.ts";

/** Most changed lines of each side that a question shows for one file; the rest is counted. */
const SHOWN_LINES = 40;

/** What a proposal changes, as a person reads it: "memory file topics/tea.md", "3 memory files" or "skill pdf". */
export function proposalSubject(proposal: BotProposal): string {
  if (proposal.kind === "skill") return `skill ${proposal.skill ?? ""}`.trim();
  const only = proposal.changes[0];
  return proposal.changes.length === 1 && only !== undefined
    ? `memory file ${only.path}`
    : `${proposal.changes.length} memory files`;
}

function linesOf(text: string): string[] {
  return text.length === 0 ? [] : text.split(/\r?\n/u);
}

/** The lines a change removes and the lines it adds: what the two texts do not share at either end. */
export function proposedLines(
  before: string | null,
  after: string | null,
): { readonly removed: readonly string[]; readonly added: readonly string[] } {
  const old = linesOf(before ?? "");
  const next = linesOf(after ?? "");
  let head = 0;
  while (head < old.length && head < next.length && old[head] === next[head]) head += 1;
  let tail = 0;
  while (
    tail < old.length - head &&
    tail < next.length - head &&
    old[old.length - 1 - tail] === next[next.length - 1 - tail]
  ) {
    tail += 1;
  }
  return { removed: old.slice(head, old.length - tail), added: next.slice(head, next.length - tail) };
}

function limited(lines: readonly string[], sign: "-" | "+"): readonly string[] {
  const shown = lines.slice(0, SHOWN_LINES).map((line) => `${sign} ${line}`);
  return lines.length > SHOWN_LINES ? [...shown, `${sign} (${lines.length - SHOWN_LINES} more lines)`] : shown;
}

/** The text of the question: the change, the reason, and each file with its changed lines. */
export function proposalQuestionText(proposal: BotProposal, reason: string | undefined): string {
  const parts = [`Change ${proposalSubject(proposal)} of ${proposal.bot}?`];
  if (reason !== undefined && reason.trim().length > 0) parts.push(reason.trim());
  for (const change of proposal.changes) {
    const { removed, added } = proposedLines(change.before, change.after);
    const state = change.before === null ? " (new file)" : change.after === null ? " (removed)" : "";
    parts.push([`${change.path}${state}`, ...limited(removed, "-"), ...limited(added, "+")].join("\n"));
  }
  return parts.join("\n\n");
}
