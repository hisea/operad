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
}

function commandKey(command: CheckCommand): string {
  return typeof command === "string" ? command : JSON.stringify(command);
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
    rule: "a check command is removed or changed: only adding commands tightens",
    loosens: (before, after) =>
      dropped((before.checks ?? []).map(commandKey), (after.checks ?? []).map(commandKey)),
  },
  {
    id: "mergedCheck",
    setting: "mergedCheck",
    rule: "a command of the check of the merged main branch is removed or changed",
    loosens: (before, after) =>
      dropped(
        (before.mergedCheck?.commands ?? []).map(commandKey),
        (after.mergedCheck?.commands ?? []).map(commandKey),
      ),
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
  return found === undefined ? undefined : refusalLine(found);
}
