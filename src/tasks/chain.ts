/**
 * The pure chain of a project's task kinds (docs/backlog/task-kinds.md).
 * Nothing here reads a file or touches a task: settings, a first kind and an
 * optional per-task then override expand to the links a runner can follow.
 */

import { TaskRuleError } from "./errors.ts";
import {
  ProjectSettingsError,
  type CheckCommand,
  type ProjectKind,
  type ProjectSettings,
} from "./project-settings.ts";

export type ChainDoer = "agent" | "exec" | "person";

/** One link of a task's chain, with everything the runner needs to open it. */
export interface ChainLink {
  readonly kind: string;
  readonly doer: ChainDoer;
  readonly queue?: string | undefined;
  readonly brief?: string | undefined;
  readonly commands?: readonly CheckCommand[] | undefined;
  /**
   * True for an exec link that runs in the chain's work tree: every one but the
   * project's check, which runs on the commit in a tree of its own.
   */
  readonly inWorkTree?: boolean | undefined;
  /** True when this link may change files. */
  readonly changes: boolean;
  /** True when this link's result is a findings list and it may only read. */
  readonly reviews: boolean;
  readonly commit?: "server" | undefined;
}

/** One line saying where a part of the generated default chain came from. */
export interface GeneratedDefaultSource {
  readonly part: string;
  readonly from: string;
}

/** The generated default chain with where each part came from and what it cannot express yet. */
export interface GeneratedDefaultChain {
  readonly links: readonly ChainLink[];
  readonly sources: readonly GeneratedDefaultSource[];
  readonly unexpressed: readonly string[];
}

export const GENERATED_DEFAULT_FIRST_KIND = "code";
/** The kind of the project's check, in the generated chain and in `kinds`. */
export const GENERATED_CHECK_KIND = "check";
export const GENERATED_WORK_BRIEF = "work.md";
export const GENERATED_REVIEW_BRIEF = "review.md";

/** The line that refuses a chain the runner does not follow yet. */
export const KINDS_BEYOND_DEFAULT = "kinds beyond the default are not run yet";

/**
 * Present behaviour the generated default chain cannot express yet: the input
 * for step 2b, kept complete rather than tidy.
 */
export const GENERATED_DEFAULT_UNEXPRESSED: readonly string[] = [
  'doneBy: "checks" (a task becomes done by itself once checks pass) and doneBy: "accept" (a task waits for acceptance after the chain)',
  "the server accepts a reviewed task when its review is clean",
  "review.rounds (how many rounds with major findings the automatic review sends back before waiting)",
  "review of a task that changed no code is not opened, and a review task itself is not reviewed",
  "only one automatic review per commit, and a new review opens after rework",
  "openerMayAccept (an authorised opener may accept a task as done)",
  "acceptByPerson (changed files matching its globs are accepted only by the person)",
  "pastReviewFindings (a person may accept past critical or major findings; an opener may not)",
  "a latest review must read the commit being merged; stale reviews refuse acceptance",
  "minor and nit review findings become follow-ups until dismissed with dismissFindings",
  "a review with no parsable findings leaves the task waiting; a failed or closed review releases it",
  "a person's reply stops an automatic review round and starts a new series",
  "a task's own checks override the project's checks",
  "a task's own queue, model, start rule, task dependencies (after), title and brief",
  "prepare commands and the prepare step, including nothing-to-do answers and prepare conflicts",
  "the check of the merged main branch (mergedCheck.commands) and its batch size",
  "checksQueue waiting, queue places for check runs, and a merge check going before a task's check",
  "check.rerun, check.flakyTask, check.loadLimit and check.flakyLoadLimit (failed test rerun and flaky tracking)",
  "commandTimeoutSecs and stallSecs",
  "queues: places, agent order and task model selection, and defaultQueue",
  "remote, mainBranch and worktreeRoot",
  "access rules added to task agents",
  "merging is not a link: the merge queue, merge conflicts and rework, and the project's checks gating the merge",
  "Done, Close, Reply, Move to front and Run checks again actions while a link runs or waits",
  "a person going past a failed check (pastFailedChecks) only on the exact merged content",
  "a task whose work changed nothing ends done with its last message as the result",
  "the fixed steps prepare, work, check, merge and review, and the task states and reasons shown for them",
  "one worktree and branch shared by a chain, and brief composition for work and review",
  "the review task's instructions block, its range line and its findings parsing",
  "bot tasks work without a merge and review only project tasks",
];

function linkOfKind(name: string, kind: ProjectKind): ChainLink {
  if (kind.doer === "agent") {
    return {
      kind: name,
      doer: "agent",
      queue: kind.queue,
      brief: kind.brief,
      changes: kind.reviews ? false : kind.changes,
      reviews: kind.reviews,
      ...(kind.commit === undefined ? {} : { commit: kind.commit }),
    };
  }
  if (kind.doer === "exec") {
    return {
      kind: name,
      doer: "exec",
      queue: kind.queue,
      commands: kind.run,
      changes: false,
      reviews: false,
    };
  }
  return {
    kind: name,
    doer: "person",
    changes: false,
    reviews: false,
  };
}

/**
 * The chain a project without `kinds` gets today: code, then its checks, then
 * its automatic review when the review setting would open one. `taskQueue`
 * names the task's queue for the code link; absent means the project default.
 */
export function generatedDefaultChain(
  settings: ProjectSettings,
  taskQueue?: string,
): GeneratedDefaultChain {
  const queue = taskQueue ?? settings.defaultQueue;
  const links: ChainLink[] = [
    {
      kind: GENERATED_DEFAULT_FIRST_KIND,
      doer: "agent",
      queue,
      brief: GENERATED_WORK_BRIEF,
      changes: true,
      reviews: false,
    },
    {
      kind: GENERATED_CHECK_KIND,
      doer: "exec",
      ...(settings.checksQueue === undefined ? {} : { queue: settings.checksQueue }),
      commands: settings.checks,
      changes: false,
      reviews: false,
    },
  ];
  const sources: GeneratedDefaultSource[] = [
    {
      part: "code.doer",
      from: "generated default for a project with no kinds (agent)",
    },
    {
      part: "code.queue",
      from: taskQueue === undefined ? "defaultQueue" : "the task's queue",
    },
    {
      part: "code.brief",
      from: `the work brief ${GENERATED_WORK_BRIEF}`,
    },
    {
      part: "check.commands",
      from: "checks",
    },
    {
      part: "check.doer",
      from: "generated default for a project with no kinds (exec)",
    },
    {
      part: "check.queue",
      from:
        settings.checksQueue === undefined
          ? "no checksQueue (absent: check runs take no queue place)"
          : "checksQueue",
    },
  ];
  if (settings.review !== undefined) {
    links.push({
      kind: "review",
      doer: "agent",
      queue: settings.review.queue,
      brief: GENERATED_REVIEW_BRIEF,
      changes: false,
      reviews: true,
    });
    sources.push(
      {
        part: "review.presence",
        from: "review (present: the project's review rule opens a review)",
      },
      {
        part: "review.queue",
        from: "review.queue",
      },
      {
        part: "review.brief",
        from: `the review brief ${GENERATED_REVIEW_BRIEF}`,
      },
      {
        part: "review.reviews",
        from: "review present (reviews: true)",
      },
    );
  } else {
    sources.push({
      part: "review",
      from: "review absent (no review link)",
    });
  }
  return {
    links,
    sources,
    unexpressed: [...GENERATED_DEFAULT_UNEXPRESSED],
  };
}

function requireKind(
  kinds: Readonly<Record<string, ProjectKind>>,
  name: string,
): ProjectKind {
  const kind = kinds[name];
  if (kind === undefined) throw new ProjectSettingsError("then", `"${name}" is not a kind`);
  return kind;
}

function overrideNames(thenOverride: readonly string[]): readonly string[] {
  if (!Array.isArray(thenOverride)) {
    throw new ProjectSettingsError("then", "must be an array of kind names");
  }
  return thenOverride.map((name, index) => {
    if (typeof name !== "string" || name.trim().length === 0) {
      throw new ProjectSettingsError("then", `then[${index}] must be a non-empty kind name`);
    }
    return name;
  });
}

/**
 * Expands a project's settings to one task's ordered links. `firstKind` is the
 * task's first kind or the project's `defaultKind`; `thenOverride` replaces
 * this chain's then links with the listed kinds after the first. Pure: no I/O.
 */
export function expandChain(
  settings: ProjectSettings,
  firstKind?: string,
  thenOverride?: readonly string[],
  taskQueue?: string,
): readonly ChainLink[] {
  if (settings.kinds === undefined) {
    const generated = generatedDefaultChain(settings, taskQueue);
    if (firstKind === undefined && thenOverride === undefined) return generated.links;
    const byName = new Map(generated.links.map((link) => [link.kind, link]));
    const first = firstKind ?? GENERATED_DEFAULT_FIRST_KIND;
    if (!byName.has(first)) {
      throw new ProjectSettingsError("then", `"${first}" is not a kind`);
    }
    if (thenOverride === undefined) {
      const at = generated.links.findIndex((link) => link.kind === first);
      return generated.links.slice(at);
    }
    const names = [first, ...overrideNames(thenOverride)];
    const seen = new Set<string>();
    const links: ChainLink[] = [];
    for (const name of names) {
      const link = byName.get(name);
      if (link === undefined) {
        throw new ProjectSettingsError("then", `"${name}" is not a kind`);
      }
      if (seen.has(name)) {
        throw new ProjectSettingsError(
          "then",
          `chain meets kind "${name}" twice: ${names.join(" -> ")}`,
        );
      }
      seen.add(name);
      links.push(link);
    }
    return links;
  }
  const kinds = settings.kinds;
  const first = firstKind ?? settings.defaultKind;
  if (first === undefined) {
    throw new ProjectSettingsError("defaultKind", "is not set and no kind was named");
  }
  requireKind(kinds, first);
  const names: string[] = [];
  if (thenOverride !== undefined) {
    names.push(first, ...overrideNames(thenOverride));
    const seen = new Set<string>();
    for (const name of names) {
      requireKind(kinds, name);
      if (seen.has(name)) {
        throw new ProjectSettingsError(
          "then",
          `chain meets kind "${name}" twice: ${names.join(" -> ")}`,
        );
      }
      seen.add(name);
    }
  } else {
    const seen = new Set<string>();
    let current: string | undefined = first;
    while (current !== undefined) {
      if (seen.has(current)) {
        throw new ProjectSettingsError(
          "then",
          `chain meets kind "${current}" twice: ${[...seen, current].join(" -> ")}`,
        );
      }
      const kind = requireKind(kinds, current);
      names.push(current);
      seen.add(current);
      current = kind.then;
    }
  }
  return names.map((name) => linkOfKind(name, requireKind(kinds, name)));
}

function commandKey(command: CheckCommand): string {
  return typeof command === "string" ? command : JSON.stringify(command);
}

/** Whether two expanded chains are the same list of links. */
export function chainEqual(left: readonly ChainLink[], right: readonly ChainLink[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((link, index) => {
    const other = right[index];
    if (other === undefined) return false;
    const leftCommands = link.commands ?? [];
    const rightCommands = other.commands ?? [];
    return (
      link.kind === other.kind &&
      link.doer === other.doer &&
      link.queue === other.queue &&
      link.brief === other.brief &&
      link.changes === other.changes &&
      link.reviews === other.reviews &&
      link.commit === other.commit &&
      leftCommands.length === rightCommands.length &&
      leftCommands.every((command, at) => commandKey(command) === commandKey(rightCommands[at] ?? ""))
    );
  });
}

/**
 * The chain stored when a project task opens: agent links and exec links in any
 * order, the project's automatic review, and person links anywhere. The first
 * link that is not a person's is an agent link, so a reply to work always has a
 * link to go to, and no link changes files after the review, so the review reads
 * everything that merges. `then` replaces the kinds' own order for this task.
 */
export function openingChain(
  settings: ProjectSettings,
  kind: string | undefined,
  taskQueue: string,
  then?: readonly string[],
): readonly ChainLink[] {
  const generated = generatedDefaultChain(settings, taskQueue).links;
  if (settings.kinds === undefined && then === undefined) {
    if (kind === undefined || kind === GENERATED_DEFAULT_FIRST_KIND) return generated;
  }
  let expanded: readonly ChainLink[];
  try {
    expanded = expandChain(settings, kind, then, taskQueue);
  } catch (error) {
    if (error instanceof ProjectSettingsError) throw new TaskRuleError(error.message);
    throw error;
  }
  if (chainEqual(expanded, generated)) return expanded;
  const isWork = (link: ChainLink): boolean =>
    link.doer === "agent" && !link.reviews && (link.commit === undefined || link.changes);
  const tail = generated.slice(1);
  const isGenerated = (link: ChainLink): boolean =>
    tail.some((known) => chainEqual([link], [known]));
  // The name `check` is the project's check, so it cannot stand for other commands.
  const isOwnExec = (link: ChainLink): boolean =>
    link.doer === "exec" && link.kind !== GENERATED_CHECK_KIND;
  const isPerson = (link: ChainLink): boolean => link.doer === "person";
  const first = expanded.find((link) => !isPerson(link));
  const review = expanded.findIndex((link) => link.reviews);
  if (
    first === undefined ||
    !isWork(first) ||
    (review >= 0 && expanded.slice(review).some((link) => isWork(link) && link.changes)) ||
    !expanded.every((link) => isPerson(link) || isWork(link) || isOwnExec(link) || isGenerated(link))
  ) {
    throw new TaskRuleError(KINDS_BEYOND_DEFAULT);
  }
  return expanded.map((link) => (isOwnExec(link) ? { ...link, inWorkTree: true } : link));
}

/**
 * Why a chain may not carry what came from outside (a trigger's task), or
 * undefined when it may: it begins with a link that changes no file, and a
 * person link stands before the first link that may change one. A review link
 * counts as one that may: it is told to change nothing and not held to it.
 */
export function outsideChainProblem(links: readonly ChainLink[]): string | undefined {
  const mayChange = (link: ChainLink): boolean => link.changes || link.reviews;
  const first = links[0];
  if (first === undefined) return "the chain has no link";
  if (mayChange(first)) {
    return `"${first.kind}" may change files, and a trigger's chain begins with a kind that has "changes": false`;
  }
  for (const link of links) {
    if (link.doer === "person") return undefined;
    if (mayChange(link)) return `"${link.kind}" may change files and no person link stands before it`;
  }
  return undefined;
}
