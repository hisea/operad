/**
 * What an agent can never propose loosening (ADR 0002 D9): an agent cannot
 * relax its own limits. Each entry is data: an id, the setting it guards, the
 * rule in words and a function that says whether a change loosens it. A change
 * that any entry calls loosening is refused, with one line saying only the
 * person changes that, by editing the file. Tightening is allowed.
 */

import type { ChainLink } from "./chain.ts";
import { chainsOf } from "./settings-chains.ts";
import {
  PROJECT_SETTINGS_FILE,
  type CheckCommand,
  type FailedRerun,
  type ProjectAccess,
  type ProjectSettings,
} from "./project-settings.ts";

/** One thing a change may not loosen. */
export interface NeverLoosened {
  readonly id: string;
  /** The setting named in the refusal. */
  readonly setting: string;
  /** What counts as loosening it, in words. */
  readonly rule: string;
  /** True when `after` loosens what `before` set. */
  readonly loosens: (before: ProjectSettings, after: ProjectSettings) => boolean;
  /** The field with no clear tighter direction, when the loosening depends on one. */
  readonly field?: (before: ProjectSettings, after: ProjectSettings) => string | undefined;
}

interface CheckLoosening {
  readonly field?: string | undefined;
}

function runOf(command: CheckCommand): string {
  return typeof command === "string" ? command : command.run;
}

function failedOf(command: CheckCommand): FailedRerun | undefined {
  return typeof command === "string" ? undefined : command.failed;
}

function compareFailed(before: FailedRerun, after: FailedRerun): CheckLoosening | undefined {
  for (const key of ["match", "rerun", "stress", "rule"] as const) {
    if (before[key] !== after[key]) return { field: `failed.${key}` };
  }
  return after.max > before.max ? {} : undefined;
}

function compareCheckCommand(before: CheckCommand, after: CheckCommand): CheckLoosening | undefined {
  const oldFailed = failedOf(before);
  const newFailed = failedOf(after);
  if (oldFailed === undefined && newFailed === undefined) return undefined;
  if (oldFailed === undefined || newFailed === undefined) return { field: "failed" };
  return compareFailed(oldFailed, newFailed);
}

function checkListLoosening(
  before: readonly CheckCommand[],
  after: readonly CheckCommand[],
): CheckLoosening | undefined {
  const remaining = [...after];
  for (const old of before) {
    const index = remaining.findIndex((item) => runOf(item) === runOf(old));
    const next = remaining[index];
    if (index === -1 || next === undefined) return {};
    remaining.splice(index, 1);
    const found = compareCheckCommand(old, next);
    if (found !== undefined) return found;
  }
  return undefined;
}

function queueOfCheck(command: CheckCommand): string | undefined {
  return typeof command === "string" ? undefined : command.queue;
}

/** The queues of a list's entries by command text, each command's entries in order, repeats kept. */
function queuesByCommand(list: readonly CheckCommand[]): Map<string, (string | undefined)[]> {
  const found = new Map<string, (string | undefined)[]>();
  for (const command of list) {
    const queues = found.get(runOf(command)) ?? [];
    queues.push(queueOfCheck(command));
    found.set(runOf(command), queues);
  }
  return found;
}

/** Whether an entry of one list names another queue than its counterpart did, or a new entry names one. */
function listQueueChanged(
  before: readonly CheckCommand[],
  after: readonly CheckCommand[],
): boolean {
  const old = queuesByCommand(before);
  for (const [run, queues] of queuesByCommand(after)) {
    const was = old.get(run) ?? [];
    const changed = queues.some((queue, index) =>
      index < was.length ? was[index] !== queue : queue !== undefined,
    );
    if (changed) return true;
  }
  return false;
}

/** The checks and the merged check are compared each on its own. */
function checkQueueChanged(before: ProjectSettings, after: ProjectSettings): boolean {
  return (
    listQueueChanged(before.checks ?? [], after.checks ?? []) ||
    listQueueChanged(before.mergedCheck?.commands ?? [], after.mergedCheck?.commands ?? [])
  );
}

function dropped(before: readonly string[], after: readonly string[]): boolean {
  return before.some((item) => !after.includes(item));
}

function added(before: readonly string[], after: readonly string[]): boolean {
  return after.some((item) => !before.includes(item));
}

const DENYING = ["denyPaths", "denyCommands", "askCommands", "askPaths"] as const;
const GRANTING = ["readPaths", "allowMcp"] as const;

function accessList(access: ProjectAccess | undefined, key: keyof ProjectAccess): readonly string[] {
  return access?.[key] ?? [];
}

function guardedLinks(chain: readonly ChainLink[]): readonly string[] {
  return chain
    .filter((link) => link.doer === "person" || link.reviews)
    .map((link) => `${link.kind}:${link.doer === "person" ? "person" : "review"}`);
}

/** The list of what an agent's change may never loosen. */
export const NEVER_LOOSENED: readonly NeverLoosened[] = [
  {
    id: "acceptByPerson",
    setting: "acceptByPerson",
    rule: "a pattern is taken out: only adding patterns tightens",
    loosens: (before, after) => dropped(before.acceptByPerson ?? [], after.acceptByPerson ?? []),
  },
  {
    id: "openerMayAccept",
    setting: "openerMayAccept",
    rule: "false or absent becomes true",
    loosens: (before, after) => before.openerMayAccept !== true && after.openerMayAccept === true,
  },
  {
    id: "access-limits",
    setting: "access",
    rule: "an entry of denyPaths, denyCommands, askCommands or askPaths is taken out",
    loosens: (before, after) =>
      DENYING.some((key) => dropped(accessList(before.access, key), accessList(after.access, key))),
  },
  {
    id: "access-grants",
    setting: "access",
    rule: "an entry is added to readPaths or allowMcp",
    loosens: (before, after) =>
      GRANTING.some((key) => added(accessList(before.access, key), accessList(after.access, key))),
  },
  {
    id: "checks",
    setting: "checks",
    rule: "a check command is removed or changed, or a failed-test rerun limit is raised",
    loosens: (before, after) => checkListLoosening(before.checks ?? [], after.checks ?? []) !== undefined,
    field: (before, after) => checkListLoosening(before.checks ?? [], after.checks ?? [])?.field,
  },
  {
    id: "mergedCheck",
    setting: "mergedCheck",
    rule: "a command of the check of the merged main branch is removed or changed, or a limit is raised",
    loosens: (before, after) =>
      checkListLoosening(before.mergedCheck?.commands ?? [], after.mergedCheck?.commands ?? []) !== undefined,
    field: (before, after) =>
      checkListLoosening(before.mergedCheck?.commands ?? [], after.mergedCheck?.commands ?? [])?.field,
  },
  {
    id: "check-rerun",
    setting: "check.rerun",
    rule: "a failed command is run again more times",
    loosens: (before, after) => (after.check?.rerun ?? 0) > (before.check?.rerun ?? 0),
  },
  {
    id: "doneBy",
    setting: "doneBy",
    rule: 'a task waits to be accepted ("accept") and becomes done by itself ("checks")',
    loosens: (before, after) => before.doneBy !== "checks" && after.doneBy === "checks",
  },
  {
    id: "review-removed",
    setting: "review",
    rule: "the project's review is taken out",
    loosens: (before, after) => before.review !== undefined && after.review === undefined,
  },
  {
    id: "review-added",
    setting: "review",
    rule: "a project whose tasks wait to be accepted gets a review, and a clean review merges by itself",
    loosens: (before, after) =>
      before.review === undefined && after.review !== undefined && before.doneBy !== "checks",
  },
  {
    id: "review-rounds",
    setting: "review.rounds",
    rule: "the rounds with major findings are raised",
    loosens: (before, after) =>
      before.review !== undefined &&
      after.review !== undefined &&
      after.review.rounds > before.review.rounds,
  },
  {
    id: "chain-person-and-review-links",
    setting: "kinds",
    rule: "a person link or a review link is removed from a chain, or stops being one",
    loosens: (before, after) => {
      const now = chainsOf(after);
      for (const [name, chain] of chainsOf(before)) {
        const guarded = guardedLinks(chain);
        if (guarded.length === 0) continue;
        const kept = now.get(name);
        if (kept === undefined) return true;
        const still = guardedLinks(kept);
        if (guarded.some((link) => !still.includes(link))) return true;
      }
      return false;
    },
  },
  {
    id: "checkQueue",
    setting: "checks",
    rule: "a check names another queue to run in, or none",
    loosens: checkQueueChanged,
  },
  {
    id: "workerNode",
    setting: "workerNode",
    rule: "a queue names another machine to run its commands on, or none",
    loosens: (before, after) =>
      Object.entries(after.queues).some(
        ([name, queue]) => queue.workerNode !== before.queues[name]?.workerNode,
      ) ||
      Object.entries(before.queues).some(
        ([name, queue]) => queue.workerNode !== after.queues[name]?.workerNode,
      ),
  },
];

/** The refusal line of one entry. */
export function refusalLine(entry: NeverLoosened): string {
  return `${entry.setting}: only the person changes that, by editing ${PROJECT_SETTINGS_FILE}`;
}

/** The first line of refusal when the change loosens something an agent may not, else undefined. */
export function looseningRefusal(before: ProjectSettings, after: ProjectSettings): string | undefined {
  const found = NEVER_LOOSENED.find((entry) => entry.loosens(before, after));
  if (found === undefined) return undefined;
  const field = found.field?.(before, after);
  return field === undefined
    ? refusalLine(found)
    : `${found.setting}.${field}: only the person changes that, by editing ${PROJECT_SETTINGS_FILE}`;
}
