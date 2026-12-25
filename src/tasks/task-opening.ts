/**
 * Opening a task (ADR 0002 D3 to D5, D8): what its opener gave is checked
 * against the project's queues and models, it gets its id, its place in the
 * order of opening and its chain, and the first record of it is made. The only
 * place that makes a new task; a run of a repeating task is made here too, and
 * saved with its template by `repeat-schedule.ts`.
 */

import { isRecord } from "../platform/support.ts";
import type { ObjectWrite, Store } from "../store/index.ts";
import { TaskRuleError } from "./errors.ts";
import { chainForNewTask } from "./links.ts";
import { openingChainRun } from "./chain-run.ts";
import { outsideChainProblem } from "./chain.ts";
import { WAITING_FOR_ACCEPTANCE } from "./waiting.ts";
import { saveTask, taskMap } from "./persistence.ts";
import {
  assertAfterExists,
  assertBoolean,
  assertChecks,
  assertDoneBy,
  assertName,
  assertOpener,
  assertOwner,
  assertStart,
  isRepeatingStart,
  normalizeAfter,
  normalizeTitle,
} from "./rules.ts";
import { DEFAULT_PROJECT_QUEUE, queueAllowedModels } from "./project-settings.ts";
import type {
  OpenTaskInput,
  Task,
  TaskDoneRule,
  TaskMessage,
  TaskRuleInput,
  TaskStart,
  TasksOptions,
} from "./types.ts";
import { changeTask, requireText } from "./task-record.ts";
import type { QueuePlaces } from "./queue-places.ts";

const TASK_ID_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";
const TASK_ID_RANDOM_LENGTH = 4;
const MAX_TASK_ID_ATTEMPTS = 100;

function localTaskDate(time: number): string {
  const date = new Date(time);
  const year = String(date.getFullYear() % 100).padStart(2, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}

function randomTaskIdSuffix(): string {
  const bytes = new Uint8Array(TASK_ID_RANDOM_LENGTH);
  crypto.getRandomValues(bytes);
  let suffix = "";
  for (const byte of bytes) {
    suffix += TASK_ID_ALPHABET.charAt(byte % TASK_ID_ALPHABET.length);
  }
  return suffix;
}

interface NormalizedRules {
  readonly after: readonly string[];
  readonly start?: TaskStart | undefined;
  readonly queue: string;
  readonly checks: readonly string[];
  readonly doneBy: TaskDoneRule;
  readonly openerAuthorised: boolean;
}

function normalizeRules(
  input: TaskRuleInput,
  defaultQueue: string,
  label = "rules",
): NormalizedRules {
  if (!isRecord(input)) throw new TaskRuleError(`${label} must be an object`);
  const queue =
    input.queue === undefined
      ? requireText(defaultQueue, "queue")
      : requireText(input.queue, `${label}.queue`);
  const after = normalizeAfter(input.after, `${label}.after`);
  const checks = assertChecks(input.checks);
  const doneBy = input.doneBy ?? "accept";
  assertDoneBy(doneBy);
  const openerAuthorised = input.openerAuthorised ?? false;
  assertBoolean(openerAuthorised, `${label}.openerAuthorised`);
  const start = input.start;
  if (start !== undefined) assertStart(start);
  return {
    after,
    queue,
    checks,
    doneBy,
    openerAuthorised,
    ...(start === undefined ? {} : { start }),
  };
}

/** What the server itself says of a task it opens. */
export interface OpeningOptions {
  readonly seriesId?: string | undefined;
  readonly waived?: readonly string[] | undefined;
  readonly proposed?: boolean | undefined;
  readonly localOnly?: true | undefined;
  readonly confirmed?: true | undefined;
  /** Stored in the task's own write. */
  readonly also?: readonly ObjectWrite[] | undefined;
}

/**
 * The rules of a task a trigger opened, whatever the settings and the caller
 * say: nobody accepts it as its opener, and only a person accepts its work. A
 * review or a link of it ends by itself as any does.
 */
function outsideRules(rules: NormalizedRules, input: OpenTaskInput): NormalizedRules {
  if (input.opener.type !== "trigger") return rules;
  const link = input.review !== undefined || input.treeOf !== undefined;
  return { ...rules, openerAuthorised: false, ...(link ? {} : { doneBy: "accept" as const }) };
}

export class TaskOpening {
  private readonly generateId: () => string;

  constructor(
    private readonly store: Store,
    private readonly clock: () => number,
    private readonly places: QueuePlaces,
    options: TasksOptions,
  ) {
    this.generateId =
      options.newId ??
      (() => `${localTaskDate(this.clock())}-${randomTaskIdSuffix()}`);
  }

  private generateUniqueId(map: ReadonlyMap<string, Task>): string {
    for (let attempt = 0; attempt < MAX_TASK_ID_ATTEMPTS; attempt += 1) {
      const id = this.generateId();
      if (!map.has(id)) return id;
    }
    throw new TaskRuleError(
      `could not generate a unique task id after ${MAX_TASK_ID_ATTEMPTS} attempts`,
    );
  }

  openAt(
    input: OpenTaskInput,
    at: number | undefined,
    seededMessages?: readonly TaskMessage[],
    internal: OpeningOptions = {},
  ): Task {
    return saveTask(this.store, this.openingTask(input, at, seededMessages, internal), "tasks:open", internal.also);
  }

  /** The task an opening makes, not yet saved. */
  openingTask(
    input: OpenTaskInput,
    at: number | undefined,
    seededMessages: readonly TaskMessage[] | undefined,
    internal: OpeningOptions,
  ): Task {
    if (!isRecord(input)) throw new TaskRuleError("open needs a task input object");
    assertOwner(input.owner);
    assertOpener(input.opener);
    const message = requireText(input.message, "message");
    const settings = this.places.settingsForOwner(input.owner);
    const defaultQueue = settings?.defaultQueue ?? DEFAULT_PROJECT_QUEUE;
    const rules = outsideRules(normalizeRules(input.rules, defaultQueue), input);
    const noQueues =
      settings !== undefined && Object.keys(settings.queues).length === 0;
    const defaultFallback =
      input.owner.type === "project" && rules.queue === DEFAULT_PROJECT_QUEUE && noQueues;
    if (
      settings !== undefined &&
      input.owner.type === "project" &&
      settings.queues[rules.queue] === undefined &&
      !defaultFallback
    ) {
      throw new TaskRuleError(`queue "${rules.queue}" is not in the project settings`);
    }
    if (
      settings !== undefined &&
      input.owner.type === "project" &&
      settings.queues[rules.queue]?.agents.length === 0
    ) {
      throw new TaskRuleError(`queue "${rules.queue}" has no agents`);
    }
    const model = input.model === undefined ? undefined : requireText(input.model, "model");
    if (model !== undefined) {
      const allowed = queueAllowedModels(this.places.queueConfigForOwner(input.owner, rules.queue));
      if (!allowed.includes(model)) {
        const list = allowed.length === 0 ? "none" : allowed.join(", ");
        throw new TaskRuleError(
          `model "${model}" is not allowed in queue "${rules.queue}"; allowed models: ${list}`,
        );
      }
    }
    const now = at ?? this.clock();
    const map = taskMap(this.store);
    const maxOrder = map.maxCreatedOrder();
    let id: string;
    if (input.id !== undefined) {
      assertName(input.id, "task id");
      if (map.has(input.id)) {
        throw new TaskRuleError(`task "${input.id}" already exists`);
      }
      id = input.id;
    } else {
      id = this.generateUniqueId(map);
    }
    assertAfterExists(rules.after, (dep) => map.has(dep));
    const repeating = isRepeatingStart(rules.start) && internal.seriesId === undefined;
    const chain = chainForNewTask(input, settings, rules);
    const chainRun = chain === undefined ? undefined : openingChainRun(input, settings);
    // Checked again here: the kinds may have changed since the settings were read.
    if (input.opener.type === "trigger" && input.review === undefined && input.treeOf === undefined) {
      const problem =
        chain === undefined || settings?.kinds === undefined
          ? "a project with no kinds can have no trigger"
          : outsideChainProblem(chain);
      if (problem !== undefined) throw new TaskRuleError(problem);
    }
    const task: Task = {
      id,
      ...(input.title === undefined ? {} : { title: normalizeTitle(input.title) }),
      ...(input.brief === undefined ? {} : { brief: requireText(input.brief, "brief") }),
      ...(input.openerText === undefined
        ? {}
        : { openerText: requireText(input.openerText, "openerText") }),
      ...(input.review === undefined
        ? {}
        : {
            review: {
              of: requireText(input.review.of, "review.of"),
              commit: requireText(input.review.commit, "review.commit"),
            },
          }),
      ...(input.treeOf === undefined ? {} : { treeOf: requireText(input.treeOf, "treeOf") }),
      ...(input.reviewAutomatic === true ? { reviewAutomatic: true } : {}),
      ...(input.reviewSeries === undefined ? {} : { reviewSeries: input.reviewSeries }),
      createdOrder: maxOrder + 1,
      owner: input.owner,
      opener: input.opener,
      rules,
      ...(model === undefined ? {} : { model }),
      state: internal.proposed === true ? "pending" : "queued",
      messages:
        seededMessages !== undefined
          ? [...seededMessages]
          : [{ text: message, time: now, ...(input.sender === undefined ? {} : { sender: input.sender }) }],
      head: 0,
      checked: -1,
      merged: -1,
      fails: 0,
      waived: internal.waived === undefined ? [] : [...internal.waived],
      accepted: false,
      prepareRun: 0,
      createdAt: now,
      updatedAt: now,
      ...(repeating ? { confirmed: internal.confirmed === true } : {}),
      ...(internal.proposed === true ? { proposed: true } : {}),
      ...(internal.localOnly === true ? { localOnly: true } : {}),
      ...(internal.seriesId === undefined ? {} : { seriesId: internal.seriesId }),
      ...(chain === undefined ? {} : { chain }),
      ...(chainRun === undefined ? {} : { chainRun }),
    };
    const initial =
      internal.proposed === true
        ? changeTask(task, now, { reason: WAITING_FOR_ACCEPTANCE })
        : this.places.refreshDependencyState(task, map, now);
    return initial;
  }
}
