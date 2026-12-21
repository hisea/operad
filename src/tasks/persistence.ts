/** Encoding a task as a store object and reading it back. */

import type { JsonObject, JsonValue, Store, StoredObject } from "../store/index.ts";
import { isRecord } from "../platform/support.ts";
import type { ChainDoer, ChainLink } from "./chain.ts";
import type { LinkReturnCause, TaskLink, TaskLinkState } from "./links.ts";
import { TaskRuleError } from "./errors.ts";
import type { CheckCommand, FailedRerun } from "./project-settings.ts";
import type {
  AcceptedBy,
  ChainRun,
  OpenerKind,
  Task,
  TaskDoneRule,
  TaskFinding,
  TaskFindingSeverity,
  TaskMessage,
  TaskMessageSender,
  TaskOwnerKind,
  TaskReport,
  TaskReview,
  TaskRules,
  TaskStart,
  TaskState,
  TaskStep,
} from "./types.ts";

export const TASK_OBJECT_TYPE = "task";

const DEFAULT_PAGE_LIMIT = 1000;

function text(value: unknown, label: string): string {
  if (typeof value !== "string") throw new TaskRuleError(`${label} in the stored task is not a string`);
  return value;
}

function number(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TaskRuleError(`${label} in the stored task is not a number`);
  }
  return value;
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function strings(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new TaskRuleError(`${label} in the stored task is not an array`);
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      throw new TaskRuleError(`${label} in the stored task holds a non-string`);
    }
    result.push(item);
  }
  return result;
}

function decodeStart(value: unknown): TaskStart | undefined {
  if (value === null || value === undefined) return undefined;
  if (!isRecord(value)) throw new TaskRuleError("start in the stored task is not an object");
  if (value.kind === "at") {
    return { kind: "at", at: number(value.at, "start.at") };
  }
  if (value.kind === "repeat") {
    const from = optionalNumber(value.from);
    return {
      kind: "repeat",
      everyMs: number(value.everyMs, "start.everyMs"),
      ...(from === undefined ? {} : { from }),
    };
  }
  if (value.kind === "calendar") {
    if (!Array.isArray(value.days) || typeof value.time !== "string") {
      throw new TaskRuleError("start in the stored task has no days or time");
    }
    return {
      kind: "calendar",
      days: value.days.filter((day): day is number => typeof day === "number"),
      time: value.time,
      ...(typeof value.zone === "string" ? { zone: value.zone } : {}),
    };
  }
  throw new TaskRuleError("start in the stored task has an unknown kind");
}

function decodeSender(value: unknown): TaskMessageSender | undefined {
  if (!isRecord(value)) return undefined;
  if (value.type === "person" || value.type === "server") return { type: value.type };
  if (value.type === "session" && typeof value.id === "string" && value.id.length > 0) {
    return { type: "session", id: value.id };
  }
  return undefined;
}

function encodeSender(sender: TaskMessageSender): JsonObject {
  return sender.type === "session" ? { type: "session", id: sender.id } : { type: sender.type };
}

function decodeMessages(value: unknown): TaskMessage[] {
  if (!Array.isArray(value)) throw new TaskRuleError("messages in the stored task are not an array");
  const messages: TaskMessage[] = [];
  for (const item of value) {
    if (!isRecord(item)) throw new TaskRuleError("a message in the stored task is not an object");
    const sender = decodeSender(item.sender);
    messages.push({
      text: text(item.text, "message.text"),
      time: number(item.time, "message.time"),
      ...(sender === undefined ? {} : { sender }),
      ...(typeof item.added === "string" && item.added.length > 0 ? { added: item.added } : {}),
      ...(item.note === true ? { note: true } : {}),
      ...(item.delivered === true ? { delivered: true } : {}),
    });
  }
  return messages;
}

function decodeReports(value: unknown): TaskReport[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new TaskRuleError("reports in the stored task are not an array");
  return value.map((item) => {
    if (!isRecord(item)) throw new TaskRuleError("a report in the stored task is not an object");
    return {
      text: text(item.text, "report.text"),
      time: number(item.time, "report.time"),
      silent: item.silent === true,
    };
  });
}

function decodeReview(value: unknown): TaskReview | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new TaskRuleError("review in the stored task is not an object");
  return { of: text(value.of, "review.of"), commit: text(value.commit, "review.commit") };
}

function decodeFindings(value: unknown): TaskFinding[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw new TaskRuleError("findings in the stored task are not an array");
  }
  return value.map((item) => {
    if (!isRecord(item)) {
      throw new TaskRuleError("a finding in the stored task is not an object");
    }
    const severity = text(item.severity, "finding.severity");
    if (
      severity !== "critical" &&
      severity !== "major" &&
      severity !== "minor" &&
      severity !== "nit"
    ) {
      throw new TaskRuleError("finding.severity in the stored task is not known");
    }
    return {
      severity: severity as TaskFindingSeverity,
      file: text(item.file, "finding.file"),
      line: number(item.line, "finding.line"),
      summary: text(item.summary, "finding.summary"),
      fix: text(item.fix, "finding.fix"),
    };
  });
}

function decodeWaived(value: unknown): string[] {
  if (Array.isArray(value)) return strings(value, "waived");
  return [];
}

function decodeFailedRerun(value: unknown): FailedRerun {
  if (!isRecord(value)) {
    throw new TaskRuleError("a failed rerun in the stored task is not an object");
  }
  const stress = optionalText(value.stress);
  const rule = optionalText(value.rule);
  return {
    match: text(value.match, "failed.match"),
    rerun: text(value.rerun, "failed.rerun"),
    max: number(value.max, "failed.max"),
    ...(stress === undefined ? {} : { stress }),
    ...(rule === undefined ? {} : { rule }),
  };
}

function decodeCommand(value: unknown): CheckCommand {
  if (typeof value === "string" && value.length > 0) return value;
  if (!isRecord(value) || typeof value.run !== "string" || value.run.length === 0) {
    throw new TaskRuleError("a chain command in the stored task is not a command");
  }
  return {
    run: value.run,
    ...(value.failed === undefined ? {} : { failed: decodeFailedRerun(value.failed) }),
  };
}

function decodeChain(value: unknown): readonly ChainLink[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new TaskRuleError("chain in the stored task is not an array");
  return value.map((item) => {
    if (!isRecord(item)) throw new TaskRuleError("a chain link in the stored task is not an object");
    const doer = text(item.doer, "chain.doer");
    if (doer !== "agent" && doer !== "exec" && doer !== "person") {
      throw new TaskRuleError("chain.doer in the stored task is not known");
    }
    const queue = optionalText(item.queue);
    const brief = optionalText(item.brief);
    if (item.commands !== undefined && !Array.isArray(item.commands)) {
      throw new TaskRuleError("chain.commands in the stored task is not an array");
    }
    const commands =
      item.commands === undefined ? undefined : item.commands.map(decodeCommand);
    const commit = item.commit === "server" ? "server" : undefined;
    return {
      kind: text(item.kind, "chain.kind"),
      doer: doer as ChainDoer,
      ...(queue === undefined ? {} : { queue }),
      ...(brief === undefined ? {} : { brief }),
      ...(commands === undefined ? {} : { commands }),
      ...(item.inWorkTree === true ? { inWorkTree: true } : {}),
      changes: item.changes === true,
      reviews: item.reviews === true,
      ...(commit === undefined ? {} : { commit }),
    };
  });
}

function encodeCommand(command: CheckCommand): JsonValue {
  if (typeof command === "string") return command;
  return {
    run: command.run,
    ...(command.failed === undefined
      ? {}
      : {
          failed: {
            match: command.failed.match,
            rerun: command.failed.rerun,
            max: command.failed.max,
            ...(command.failed.stress === undefined ? {} : { stress: command.failed.stress }),
            ...(command.failed.rule === undefined ? {} : { rule: command.failed.rule }),
          },
        }),
  };
}

function encodeChain(chain: readonly ChainLink[]): JsonValue {
  return chain.map((link) => ({
    kind: link.kind,
    doer: link.doer,
    ...(link.queue === undefined ? {} : { queue: link.queue }),
    ...(link.brief === undefined ? {} : { brief: link.brief }),
    ...(link.commands === undefined ? {} : { commands: link.commands.map(encodeCommand) }),
    ...(link.inWorkTree === true ? { inWorkTree: true } : {}),
    changes: link.changes,
    reviews: link.reviews,
    ...(link.commit === undefined ? {} : { commit: link.commit }),
  }));
}

function decodeTask(stored: StoredObject): Task {
  const data = stored.data;
  const after = strings(data.after, "after");
  const checks = strings(data.checks, "checks");
  const start = decodeStart(data.start);
  const rules: TaskRules = {
    after,
    queue: text(data.queue, "queue"),
    checks,
    doneBy: text(data.doneBy, "doneBy") as TaskDoneRule,
    openerAuthorised: data.openerAuthorised === true,
    ...(start === undefined ? {} : { start }),
  };
  const reason = optionalText(data.reason);
  const step = optionalText(data.step) as TaskStep | undefined;
  const lastFailure = optionalText(data.lastFailure);
  const acceptedBy = optionalText(data.acceptedBy) as AcceptedBy | undefined;
  const result = optionalText(data.result);
  const mergingRevision = optionalNumber(data.mergingRevision);
  const prepareRun = optionalNumber(data.prepareRun) ?? 0;
  const failures = optionalNumber(data.failures);
  const failedRevision = optionalNumber(data.failedRevision);
  const unchecked = optionalNumber(data.unchecked);
  const prepareCancelled = data.prepareCancelled === true ? true : undefined;
  const prepareAgain = data.prepareAgain === true ? true : undefined;
  const changed = typeof data.changed === "boolean" ? data.changed : undefined;
  const model = optionalText(data.model);
  const agentModel = optionalText(data.agentModel);
  const agent = optionalText(data.agent);
  const lastAgent = optionalText(data.lastAgent);
  const paused = data.paused === true ? true : undefined;
  const confirmed = typeof data.confirmed === "boolean" ? data.confirmed : undefined;
  const proposed = data.proposed === true ? true : undefined;
  const localOnly = data.localOnly === true ? true : undefined;
  const repeatAfter = optionalNumber(data.repeatAfter);
  const seriesId = optionalText(data.seriesId);
  const lastRunId = optionalText(data.lastRunId);
  const lastSkip = optionalText(data.lastSkip);
  const queueFront = optionalNumber(data.queueFront);
  const chain = decodeChain(data.chain);
  const links = decodeLinks(data.links);
  const chainRun = decodeChainRun(data.chainRun);
  const title = optionalText(data.title);
  const brief = optionalText(data.brief);
  const openerText = optionalText(data.openerText);
  const review = decodeReview(data.review);
  const treeOf = optionalText(data.treeOf);
  const findings = decodeFindings(data.findings);
  const reviewSeries = optionalNumber(data.reviewSeries);
  const createdOrder = optionalNumber(data.createdOrder);
  const reports = decodeReports(data.reports);
  return {
    id: stored.id,
    ...(title === undefined ? {} : { title }),
    ...(brief === undefined ? {} : { brief }),
    ...(openerText === undefined ? {} : { openerText }),
    ...(review === undefined ? {} : { review }),
    ...(treeOf === undefined ? {} : { treeOf }),
    ...(findings === undefined ? {} : { findings }),
    ...(data.reviewAutomatic === true ? { reviewAutomatic: true } : {}),
    ...(data.reviewHandled === true ? { reviewHandled: true } : {}),
    ...(data.reviewCancelled === true ? { reviewCancelled: true } : {}),
    ...(data.followUpsDismissed === true ? { followUpsDismissed: true } : {}),
    ...(reviewSeries === undefined ? {} : { reviewSeries }),
    ...(createdOrder === undefined ? {} : { createdOrder }),
    ...(reports === undefined ? {} : { reports }),
    owner: {
      type: text(data.ownerType, "ownerType") as TaskOwnerKind,
      id: text(data.ownerId, "ownerId"),
    },
    opener: {
      type: text(data.openerType, "openerType") as OpenerKind,
      id: text(data.openerId, "openerId"),
    },
    rules,
    state: text(data.state, "state") as TaskState,
    messages: decodeMessages(data.messages),
    head: number(data.head, "head"),
    checked: number(data.checked, "checked"),
    merged: number(data.merged, "merged"),
    fails: number(data.fails, "fails"),
    waived: decodeWaived(data.waived),
    accepted: data.accepted === true,
    prepareRun,
    createdAt: number(data.createdAt, "createdAt"),
    updatedAt: number(data.updatedAt, "updatedAt"),
    ...(prepareCancelled === undefined ? {} : { prepareCancelled }),
    ...(prepareAgain === undefined ? {} : { prepareAgain }),
    ...(reason === undefined ? {} : { reason }),
    ...(step === undefined ? {} : { step }),
    ...(lastFailure === undefined ? {} : { lastFailure }),
    ...(acceptedBy === undefined ? {} : { acceptedBy }),
    ...(result === undefined ? {} : { result }),
    ...(mergingRevision === undefined ? {} : { mergingRevision }),
    ...(changed === undefined ? {} : { changed }),
    ...(model === undefined ? {} : { model }),
    ...(agentModel === undefined ? {} : { agentModel }),
    ...(agent === undefined ? {} : { agent }),
    ...(lastAgent === undefined ? {} : { lastAgent }),
    ...(confirmed === undefined ? {} : { confirmed }),
    ...(paused === undefined ? {} : { paused }),
    ...(proposed === undefined ? {} : { proposed }),
    ...(localOnly === undefined ? {} : { localOnly }),
    ...(repeatAfter === undefined ? {} : { repeatAfter }),
    ...(seriesId === undefined ? {} : { seriesId }),
    ...(lastRunId === undefined ? {} : { lastRunId }),
    ...(lastSkip === undefined ? {} : { lastSkip }),
    ...(queueFront === undefined ? {} : { queueFront }),
    ...(chain === undefined ? {} : { chain }),
    ...(links === undefined ? {} : { links }),
    ...(chainRun === undefined ? {} : { chainRun }),
    ...(failures === undefined ? {} : { failures }),
    ...(failedRevision === undefined ? {} : { failedRevision }),
    ...(unchecked === undefined ? {} : { unchecked }),
    ...(data.unworked === true ? { unworked: true } : {}),
  };
}

function encodeStart(start: TaskStart | undefined): JsonValue {
  if (start === undefined) return null;
  if (start.kind === "at") return { kind: "at", at: start.at };
  if (start.kind === "calendar") {
    return {
      kind: "calendar",
      days: [...start.days],
      time: start.time,
      ...(start.zone === undefined ? {} : { zone: start.zone }),
    };
  }
  return {
    kind: "repeat",
    everyMs: start.everyMs,
    ...(start.from === undefined ? {} : { from: start.from }),
  };
}

function decodeLinkState(value: unknown): TaskLinkState {
  if (
    value === "open" ||
    value === "passed" ||
    value === "failed" ||
    value === "returned" ||
    value === "stoppedByPerson" ||
    value === "stoppedByRestart"
  ) {
    return value;
  }
  throw new TaskRuleError("a link state in the stored task is not known");
}

function decodeReturnCause(value: unknown): LinkReturnCause | undefined {
  if (value === undefined) return undefined;
  if (value === "failure" || value === "person") return value;
  throw new TaskRuleError("a link return cause in the stored task is not known");
}

function decodeChainRun(value: unknown): ChainRun | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new TaskRuleError("chainRun in the stored task is not an object");
  return {
    position: number(value.position, "chainRun.position"),
    rounds: number(value.rounds, "chainRun.rounds"),
    news: number(value.news, "chainRun.news"),
  };
}

function decodeLinks(value: unknown): readonly TaskLink[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new TaskRuleError("links in the stored task are not an array");
  return value.map((item) => {
    if (!isRecord(item)) throw new TaskRuleError("a link in the stored task is not an object");
    if (item.reenteredAt !== undefined && !Array.isArray(item.reenteredAt)) {
      throw new TaskRuleError("link.reenteredAt in the stored task is not an array");
    }
    const reenteredAt =
      item.reenteredAt === undefined
        ? undefined
        : item.reenteredAt.map((time) => number(time, "link.reenteredAt"));
    const earlierFailures =
      item.earlierFailures === undefined ? undefined : number(item.earlierFailures, "link.earlierFailures");
    const endedAt = item.endedAt === undefined ? undefined : number(item.endedAt, "link.endedAt");
    const commit = optionalText(item.commit);
    const startCommit = optionalText(item.startCommit);
    const reviewTaskId = optionalText(item.reviewTaskId);
    const taskId = optionalText(item.taskId);
    const returnedTo =
      item.returnedTo === undefined ? undefined : number(item.returnedTo, "link.returnedTo");
    const returnedBy = decodeReturnCause(item.returnedBy);
    const state = decodeLinkState(item.state);
    return {
      id: text(item.id, "link.id"),
      number: number(item.number, "link.number"),
      kind: text(item.kind, "link.kind"),
      state,
      startedAt: number(item.startedAt, "link.startedAt"),
      ...(endedAt === undefined ? {} : { endedAt }),
      ...(commit === undefined ? {} : { commit }),
      ...(startCommit === undefined ? {} : { startCommit }),
      ...(reviewTaskId === undefined ? {} : { reviewTaskId }),
      ...(taskId === undefined ? {} : { taskId }),
      ...(reenteredAt === undefined ? {} : { reenteredAt }),
      ...(earlierFailures === undefined ? {} : { earlierFailures }),
      ...(returnedTo === undefined ? {} : { returnedTo }),
      ...(returnedBy === undefined ? {} : { returnedBy }),
    };
  });
}

function encodeLinks(links: readonly TaskLink[]): JsonValue {
  return links.map((link) => ({
    id: link.id,
    number: link.number,
    kind: link.kind,
    state: link.state,
    startedAt: link.startedAt,
    ...(link.endedAt === undefined ? {} : { endedAt: link.endedAt }),
    ...(link.commit === undefined ? {} : { commit: link.commit }),
    ...(link.startCommit === undefined ? {} : { startCommit: link.startCommit }),
    ...(link.reviewTaskId === undefined ? {} : { reviewTaskId: link.reviewTaskId }),
    ...(link.taskId === undefined ? {} : { taskId: link.taskId }),
    ...(link.reenteredAt === undefined ? {} : { reenteredAt: [...link.reenteredAt] }),
    ...(link.earlierFailures === undefined ? {} : { earlierFailures: link.earlierFailures }),
    ...(link.returnedTo === undefined ? {} : { returnedTo: link.returnedTo }),
    ...(link.returnedBy === undefined ? {} : { returnedBy: link.returnedBy }),
  }));
}

function encodeTask(task: Task): JsonObject {
  const data: { [key: string]: JsonValue } = {
    ownerType: task.owner.type,
    ownerId: task.owner.id,
    openerType: task.opener.type,
    openerId: task.opener.id,
    after: [...task.rules.after],
    start: encodeStart(task.rules.start),
    queue: task.rules.queue,
    checks: [...task.rules.checks],
    doneBy: task.rules.doneBy,
    openerAuthorised: task.rules.openerAuthorised,
    state: task.state,
    messages: task.messages.map((message) => ({
      text: message.text,
      time: message.time,
      ...(message.sender === undefined ? {} : { sender: encodeSender(message.sender) }),
      ...(message.added === undefined ? {} : { added: message.added }),
      ...(message.note === true ? { note: true } : {}),
      ...(message.delivered === true ? { delivered: true } : {}),
    })),
    head: task.head,
    checked: task.checked,
    merged: task.merged,
    fails: task.fails,
    waived: [...task.waived],
    accepted: task.accepted,
    prepareRun: task.prepareRun,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
  if (task.title !== undefined) data.title = task.title;
  if (task.brief !== undefined) data.brief = task.brief;
  if (task.openerText !== undefined) data.openerText = task.openerText;
  if (task.review !== undefined) data.review = { of: task.review.of, commit: task.review.commit };
  if (task.treeOf !== undefined) data.treeOf = task.treeOf;
  if (task.findings !== undefined) {
    data.findings = task.findings.map((finding) => ({ ...finding }));
  }
  if (task.reviewAutomatic === true) data.reviewAutomatic = true;
  if (task.reviewHandled === true) data.reviewHandled = true;
  if (task.reviewCancelled === true) data.reviewCancelled = true;
  if (task.followUpsDismissed === true) data.followUpsDismissed = true;
  if (task.reviewSeries !== undefined) data.reviewSeries = task.reviewSeries;
  if (task.createdOrder !== undefined) data.createdOrder = task.createdOrder;
  if (task.reports !== undefined) data.reports = task.reports.map((report) => ({ ...report }));
  if (task.reason !== undefined) data.reason = task.reason;
  if (task.step !== undefined) data.step = task.step;
  if (task.lastFailure !== undefined) data.lastFailure = task.lastFailure;
  if (task.acceptedBy !== undefined) data.acceptedBy = task.acceptedBy;
  if (task.result !== undefined) data.result = task.result;
  if (task.mergingRevision !== undefined) data.mergingRevision = task.mergingRevision;
  if (task.changed !== undefined) data.changed = task.changed;
  if (task.model !== undefined) data.model = task.model;
  if (task.agentModel !== undefined) data.agentModel = task.agentModel;
  if (task.prepareCancelled === true) data.prepareCancelled = true;
  if (task.prepareAgain === true) data.prepareAgain = true;
  if (task.agent !== undefined) data.agent = task.agent;
  if (task.lastAgent !== undefined) data.lastAgent = task.lastAgent;
  if (task.confirmed !== undefined) data.confirmed = task.confirmed;
  if (task.paused === true) data.paused = true;
  if (task.proposed === true) data.proposed = true;
  if (task.localOnly === true) data.localOnly = true;
  if (task.repeatAfter !== undefined) data.repeatAfter = task.repeatAfter;
  if (task.seriesId !== undefined) data.seriesId = task.seriesId;
  if (task.lastRunId !== undefined) data.lastRunId = task.lastRunId;
  if (task.lastSkip !== undefined) data.lastSkip = task.lastSkip;
  if (task.queueFront !== undefined) data.queueFront = task.queueFront;
  if (task.chain !== undefined) data.chain = encodeChain(task.chain);
  if (task.links !== undefined) data.links = encodeLinks(task.links);
  if (task.chainRun !== undefined) {
    const { position, rounds, news } = task.chainRun;
    data.chainRun = { position, rounds, news };
  }
  if (task.failures !== undefined) data.failures = task.failures;
  if (task.failedRevision !== undefined) data.failedRevision = task.failedRevision;
  if (task.unchecked !== undefined) data.unchecked = task.unchecked;
  if (task.unworked === true) data.unworked = true;
  return data;
}

/** Saves one task's whole object row with the cause of the change. */
export function saveTask(store: Store, task: Task, cause: string): Task {
  const stored = store.put(TASK_OBJECT_TYPE, task.id, encodeTask(task), cause);
  return decodeTask(stored);
}

/** Reads one task, or undefined when it does not exist. */
export function readTask(store: Store, id: string): Task | undefined {
  const stored = store.get(TASK_OBJECT_TYPE, id);
  return stored === undefined ? undefined : decodeTask(stored);
}

/** Reads every task matching a top-level filter, following store pages. */
export function readTasks(
  store: Store,
  where: Readonly<Record<string, string>> = {},
): readonly Task[] {
  const tasks: Task[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = store.list(TASK_OBJECT_TYPE, {
      ...(Object.keys(where).length === 0 ? {} : { where }),
      ...(cursor === undefined ? {} : { cursor }),
      limit: DEFAULT_PAGE_LIMIT,
    });
    for (const stored of page.objects) tasks.push(decodeTask(stored));
    if (page.next === undefined) return tasks;
    cursor = page.next;
  }
}

/** Reads all tasks into a map by id. */
export function taskMap(store: Store): Map<string, Task> {
  return new Map(readTasks(store).map((task) => [task.id, task]));
}
