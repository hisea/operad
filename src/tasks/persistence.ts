/** Encoding a task as a store object and reading it back. */

import {
  TASK_MESSAGE_OBJECT_TYPE,
  TASK_RETURN_OBJECT_TYPE,
  TASK_TEXT_FIELDS,
  TASK_TEXT_OBJECT_TYPE,
  taskMessageId,
  taskReturnId,
  taskTextId,
} from "../store/index.ts";
import type { JsonObject, JsonValue, ObjectRef, ObjectWrite, Store } from "../store/index.ts";
import { isRecord } from "../platform/support.ts";
import type { ChainDoer, ChainLink } from "./chain.ts";
import type { LinkReturnCause, TaskLink, TaskLinkState } from "./links.ts";
import { TaskIndex, type TaskView } from "./task-index.ts";
import { TaskRuleError } from "./errors.ts";
import { currentReason } from "./waiting.ts";
import type { CheckCommand, FailedRerun } from "./project-settings.ts";
import type {
  AcceptedBy,
  ChainRun,
  OpenerKind,
  Task,
  TaskChange,
  TaskDoneRule,
  TaskFinding,
  TaskFindingSeverity,
  TaskMessage,
  TaskMessageSender,
  TaskOwnerKind,
  TaskReport,
  TaskReview,
  TaskRules,
  TaskSentBack,
  TaskStart,
  TaskState,
  TaskStep,
} from "./types.ts";

export const TASK_OBJECT_TYPE = "task";

const PAGE_LIMIT = 1000;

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

function decodeMessage(item: unknown): TaskMessage {
  if (!isRecord(item)) throw new TaskRuleError("a message in the stored task is not an object");
  const sender = decodeSender(item.sender);
  return {
    text: text(item.text, "message.text"),
    time: number(item.time, "message.time"),
    ...(sender === undefined ? {} : { sender }),
    ...(typeof item.added === "string" && item.added.length > 0 ? { added: item.added } : {}),
    ...(item.note === true ? { note: true } : {}),
    ...(item.delivered === true ? { delivered: true } : {}),
    ...(item.offered === true ? { offered: true } : {}),
  };
}

function decodeMessages(value: unknown): TaskMessage[] {
  if (!Array.isArray(value)) throw new TaskRuleError("messages in the stored task are not an array");
  return value.map(decodeMessage);
}

function encodeMessage(message: TaskMessage): JsonObject {
  return {
    text: message.text,
    time: message.time,
    ...(message.sender === undefined ? {} : { sender: encodeSender(message.sender) }),
    ...(message.added === undefined ? {} : { added: message.added }),
    ...(message.note === true ? { note: true } : {}),
    ...(message.delivered === true ? { delivered: true } : {}),
    ...(message.offered === true ? { offered: true } : {}),
  };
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

function decodeChange(value: unknown): TaskChange | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new TaskRuleError("change in the stored task is not an object");
  return {
    files: number(value.files, "change.files"),
    added: number(value.added, "change.added"),
    removed: number(value.removed, "change.removed"),
  };
}

function decodeSentBack(value: unknown): readonly TaskSentBack[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new TaskRuleError("sentBack in the stored task is not an array");
  return value.map((item) => {
    if (!isRecord(item)) throw new TaskRuleError("a sent back event in the stored task is not an object");
    const by = text(item.by, "sentBack.by");
    if (by !== "check" && by !== "review") throw new TaskRuleError("sentBack.by in the stored task is not known");
    return { at: number(item.at, "sentBack.at"), by };
  });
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

/**
 * A task from its row and what is beside it. A row the store's migration left
 * as it was still holds its messages or a long text, and those are read instead.
 */
function decodeTask(id: string, data: JsonObject, beside: Beside): Task {
  const textOf = (field: (typeof TASK_TEXT_FIELDS)[number]): unknown =>
    data[field] === undefined ? beside.texts.get(taskTextId(id, field))?.value : data[field];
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
  const stored = optionalText(data.reason);
  const reason = stored === undefined ? undefined : currentReason(stored);
  const step = optionalText(data.step) as TaskStep | undefined;
  const lastFailure = optionalText(data.lastFailure);
  const acceptedBy = optionalText(data.acceptedBy) as AcceptedBy | undefined;
  const result = optionalText(textOf("result"));
  const stepAt = optionalNumber(data.stepAt);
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
  const repeatTime = data.repeatTime === null ? null : optionalNumber(data.repeatTime);
  const lastRunId = optionalText(data.lastRunId);
  const lastSkip = optionalText(data.lastSkip);
  const queueFront = optionalNumber(data.queueFront);
  const chain = decodeChain(data.chain);
  const links = decodeLinks(data.links);
  const chainRun = decodeChainRun(data.chainRun);
  const title = optionalText(data.title);
  const brief = optionalText(data.brief);
  const change = decodeChange(data.change);
  const sentBack = decodeSentBack(data.sentBack);
  const openerText = optionalText(textOf("openerText"));
  const review = decodeReview(data.review);
  const treeOf = optionalText(data.treeOf);
  const findings = decodeFindings(textOf("findings"));
  const reviewSeries = optionalNumber(data.reviewSeries);
  const createdOrder = optionalNumber(data.createdOrder);
  const reports = decodeReports(data.reports);
  return {
    id,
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
    messages: data.messages === undefined ? [...beside.messages.values()].map(decodeMessage) : decodeMessages(data.messages),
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
    ...(change === undefined ? {} : { change }),
    ...(sentBack === undefined ? {} : { sentBack }),
    ...(mergingRevision === undefined ? {} : { mergingRevision }),
    ...(changed === undefined ? {} : { changed }),
    ...(stepAt === undefined ? {} : { stepAt }),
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
    ...(repeatTime === undefined ? {} : { repeatTime }),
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
    ...(data.checkUnplaced === true ? { checkUnplaced: true } : {}),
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

/** A task's own row: all of it but its messages and long texts (`encodeBeside`). */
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
  if (task.change !== undefined) {
    data.change = { files: task.change.files, added: task.change.added, removed: task.change.removed };
  }
  if (task.sentBack !== undefined) {
    data.sentBack = task.sentBack.map((event) => ({ at: event.at, by: event.by }));
  }
  if (task.review !== undefined) data.review = { of: task.review.of, commit: task.review.commit };
  if (task.treeOf !== undefined) data.treeOf = task.treeOf;
  if (task.reviewAutomatic === true) data.reviewAutomatic = true;
  if (task.reviewHandled === true) data.reviewHandled = true;
  if (task.reviewCancelled === true) data.reviewCancelled = true;
  if (task.followUpsDismissed === true) data.followUpsDismissed = true;
  if (task.reviewSeries !== undefined) data.reviewSeries = task.reviewSeries;
  if (task.createdOrder !== undefined) data.createdOrder = task.createdOrder;
  if (task.reports !== undefined) data.reports = task.reports.map((report) => ({ ...report }));
  if (task.reason !== undefined) data.reason = task.reason;
  if (task.step !== undefined) data.step = task.step;
  if (task.stepAt !== undefined) data.stepAt = task.stepAt;
  if (task.lastFailure !== undefined) data.lastFailure = task.lastFailure;
  if (task.acceptedBy !== undefined) data.acceptedBy = task.acceptedBy;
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
  if (task.repeatTime !== undefined) data.repeatTime = task.repeatTime;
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
  if (task.checkUnplaced === true) data.checkUnplaced = true;
  return data;
}


/** Rows of one type beside a task's own row, by their id and in its order. */
type Rows = ReadonlyMap<string, JsonObject>;

/** What the store holds beside a task's own row: its messages and its long texts. */
interface Beside {
  readonly messages: Rows;
  readonly texts: Rows;
}

const NO_ROWS: Rows = new Map();
const MESSAGE_PLACE = /^\d{8}$/;

/** Every row of `type` whose id starts with `prefix`, grouped by the task its id names. */
function readRows(store: Store, type: string, prefix: string | undefined): ReadonlyMap<string, Rows> {
  const byTask = new Map<string, Map<string, JsonObject>>();
  let cursor: string | undefined;
  for (;;) {
    const page = store.list(type, {
      ...(prefix === undefined ? {} : { prefix }),
      ...(cursor === undefined ? {} : { cursor }),
      limit: PAGE_LIMIT,
    });
    for (const { id, data } of page.objects) {
      const slash = id.lastIndexOf("/");
      if (slash < 1 || (type === TASK_MESSAGE_OBJECT_TYPE && !MESSAGE_PLACE.test(id.slice(slash + 1)))) continue;
      const task = id.slice(0, slash);
      const rows = byTask.get(task) ?? new Map<string, JsonObject>();
      rows.set(id, data);
      byTask.set(task, rows);
    }
    if (page.next === undefined) return byTask;
    cursor = page.next;
  }
}

/** Reads what is beside the row of one task, or of every task; the answer is by task. */
function readBeside(store: Store, task?: string): (id: string) => Beside {
  const prefix = task === undefined ? undefined : `${task}/`;
  const messages = readRows(store, TASK_MESSAGE_OBJECT_TYPE, prefix);
  const texts = readRows(store, TASK_TEXT_OBJECT_TYPE, prefix);
  return (id) => ({ messages: messages.get(id) ?? NO_ROWS, texts: texts.get(id) ?? NO_ROWS });
}

/** What a task has beside its own row, encoded. */
function encodeBeside(task: Task): Beside {
  const messages = new Map<string, JsonObject>();
  for (const [place, message] of task.messages.entries()) {
    messages.set(taskMessageId(task.id, place), encodeMessage(message));
  }
  const texts = new Map<string, JsonObject>();
  for (const field of TASK_TEXT_FIELDS) {
    const text = task[field];
    if (text === undefined) continue;
    texts.set(taskTextId(task.id, field), {
      value: typeof text === "string" ? text : text.map((finding) => ({ ...finding })),
    });
  }
  return { messages, texts };
}

/** Every object the store may hold for a task itself, also a text it no longer has. */
export function taskRowRefs(task: Task): readonly ObjectRef[] {
  return [
    { type: TASK_OBJECT_TYPE, id: task.id },
    ...TASK_TEXT_FIELDS.map((field) => ({ type: TASK_TEXT_OBJECT_TYPE, id: taskTextId(task.id, field) })),
    ...task.messages.map((_, place) => ({ type: TASK_MESSAGE_OBJECT_TYPE, id: taskMessageId(task.id, place) })),
    ...(task.sentBack ?? []).map((_, index) => ({ type: TASK_RETURN_OBJECT_TYPE, id: taskReturnId(task.id, index) })),
  ];
}

/** One task as the store holds it: its row's version and data, what is beside it, and what it decodes to. */
interface Entry {
  readonly version: number;
  readonly data: JsonObject;
  readonly beside: Beside;
  readonly task?: Task | undefined;
  readonly error?: unknown;
}

function entryOf(id: string, version: number, data: JsonObject, beside: Beside): Entry {
  try {
    return { version, data, beside, task: decodeTask(id, data, beside) };
  } catch (error) {
    return { version, data, beside, error };
  }
}

/** More changed tasks than this are read all at once instead of one by one. */
const READ_ALL_FROM = 32;

/**
 * The one in-memory copy of a store's tasks, with the index of them. Every read
 * asks the store first whether tasks may have changed (one cheap query); only
 * then it reads the facts since its last look and decodes again just the tasks
 * they name. A write through `saveTask` puts the task it wrote straight in.
 */
class TaskCopy {
  private stamp: string | undefined;
  /** The place in the log up to which the copy has looked; undefined before the first read. */
  private seen: number | undefined;
  private readonly entries = new Map<string, Entry>();
  private readonly index = new TaskIndex();
  /** The rows that could not be decoded: they are not in the index, and reading them says why. */
  private readonly broken = new Set<string>();

  constructor(private readonly store: Store) {}

  entry(id: string): Entry | undefined {
    this.refresh();
    return this.entries.get(id);
  }

  /** The index; it says why when a stored task cannot be read. */
  view(): TaskIndex {
    this.refresh();
    for (const id of this.broken) throw this.entries.get(id)?.error;
    return this.index;
  }

  /** The tasks whose rows hold these values, in id order. */
  select(where: Readonly<Record<string, string>>): readonly Task[] {
    this.refresh();
    const filters = Object.entries(where);
    const matches = (entry: Entry): boolean => filters.every(([field, value]) => entry.data[field] === value);
    for (const id of this.broken) {
      const entry = this.entries.get(id);
      if (entry !== undefined && matches(entry)) throw entry.error;
    }
    const { state, ownerType, ownerId } = where;
    const owner = ownerType === undefined || ownerId === undefined ? undefined : { type: ownerType as TaskOwnerKind, id: ownerId };
    const candidates = this.index.among(state as TaskState | undefined, owner);
    const tasks: Task[] = [];
    for (const task of candidates) {
      const entry = this.entries.get(task.id);
      if (entry !== undefined && matches(entry)) tasks.push(task);
    }
    return tasks;
  }

  /** Takes what was just written; an older row than the one held is one a listener has already passed. */
  remember(id: string, entry: Entry): void {
    if ((this.entries.get(id)?.version ?? 0) > entry.version) return;
    this.put(id, entry);
  }

  private put(id: string, entry: Entry): void {
    this.entries.set(id, entry);
    if (entry.task === undefined) this.broken.add(id);
    else this.broken.delete(id);
    this.index.set(id, entry.task);
  }

  private drop(id: string): void {
    this.entries.delete(id);
    this.broken.delete(id);
    this.index.set(id, undefined);
  }

  private refresh(): void {
    const stamp = this.store.changeStamp(TASK_OBJECT_TYPE);
    if (stamp === this.stamp) return;
    // Everything is read before anything is taken, so a failure leaves the copy as it was.
    const found = this.store.snapshot(() => this.read());
    for (const [id, entry] of found.entries) {
      if (entry === undefined) this.drop(id);
      else this.put(id, entry);
    }
    this.seen = found.seen;
    this.stamp = stamp;
  }

  /** What changed since the last look, or every task at the first one. */
  private read(): { readonly seen: number; readonly entries: ReadonlyMap<string, Entry | undefined> } {
    if (this.seen === undefined) {
      // The place is taken first, in the same snapshot as the rows.
      const seen = this.store.lastSeq();
      return { seen, entries: this.readRows() };
    }
    const seen = this.store.lastSeq();
    const changed = this.store.changedIds(TASK_OBJECT_TYPE, this.seen);
    if (changed.length >= READ_ALL_FROM) {
      const wanted = new Set(changed);
      const rows = this.readRows(wanted);
      return { seen, entries: new Map(changed.map((id) => [id, rows.get(id)])) };
    }
    const entries = new Map<string, Entry | undefined>();
    for (const id of changed) {
      const stored = this.store.get(TASK_OBJECT_TYPE, id);
      if (stored === undefined) entries.set(id, undefined);
      else if (this.entries.get(id)?.version !== stored.version) {
        entries.set(id, entryOf(id, stored.version, stored.data, readBeside(this.store, id)(id)));
      }
    }
    return { seen, entries };
  }

  /** Reads the wanted tasks, or every one, with a few queries for all of them. */
  private readRows(wanted?: ReadonlySet<string>): Map<string, Entry> {
    const besideOf = readBeside(this.store);
    const entries = new Map<string, Entry>();
    let cursor: string | undefined;
    for (;;) {
      const page = this.store.list(TASK_OBJECT_TYPE, {
        ...(cursor === undefined ? {} : { cursor }),
        limit: PAGE_LIMIT,
      });
      for (const stored of page.objects) {
        if (wanted?.has(stored.id) === false) continue;
        entries.set(stored.id, entryOf(stored.id, stored.version, stored.data, besideOf(stored.id)));
      }
      if (page.next === undefined) return entries;
      cursor = page.next;
    }
  }
}

const copies = new WeakMap<Store, TaskCopy>();

function copyOf(store: Store): TaskCopy {
  let copy = copies.get(store);
  if (copy === undefined) {
    copy = new TaskCopy(store);
    copies.set(store, copy);
  }
  return copy;
}

function taskOf(entry: Entry): Task {
  if (entry.task === undefined) throw entry.error;
  return entry.task;
}

/**
 * Saves one task with the cause of the change, in one store write: its row,
 * and only those of its messages and long texts that are new or changed, each
 * in a row of its own; rows of what it no longer has are deleted.
 */
export function saveTask(store: Store, task: Task, cause: string, also: readonly ObjectWrite[] = []): Task {
  const [saved] = saveTasks(store, [task], cause, also);
  if (saved === undefined) throw new TaskRuleError(`task "${task.id}" was not stored`);
  return saved;
}

/** Saves several tasks as `saveTask` saves one, all in one store write: every one of them is stored, or none. */
function withStepAt(task: Task, before: Task | undefined): Task {
  if (before !== undefined && (before.state !== task.state || before.step !== task.step)) {
    return { ...task, stepAt: task.updatedAt };
  }
  if (task.stepAt !== undefined) return task;
  if (before === undefined) return { ...task, stepAt: task.updatedAt };
  return { ...task, stepAt: before.stepAt ?? before.updatedAt ?? task.createdAt };
}

export function saveTasks(
  store: Store,
  tasks: readonly Task[],
  cause: string,
  also: readonly ObjectWrite[] = [],
): readonly Task[] {
  const copy = copyOf(store);
  const timed = tasks.map((task) => withStepAt(task, copy.entry(task.id)?.task));
  const pending = timed.map((task) => taskWrites(store, task));
  const returns: ObjectWrite[] = [];
  for (const task of timed) {
    const before = copy.entry(task.id)?.task;
    const events = task.sentBack ?? [];
    for (let index = before?.sentBack?.length ?? 0; index < events.length; index += 1) {
      const event = events[index];
      if (event === undefined) continue;
      returns.push({
        type: TASK_RETURN_OBJECT_TYPE,
        id: taskReturnId(task.id, index),
        data: { taskId: task.id, at: event.at, by: event.by },
      });
    }
  }
  const stored = store.putMany([...pending.flatMap((item) => item.writes), ...returns, ...also], cause);
  let end = 0;
  return pending.map(({ task, beside, writes }) => {
    // A task's own row is the last of its writes.
    end += writes.length;
    const row = stored[end - 1];
    if (row === undefined) throw new TaskRuleError(`task "${task.id}" was not stored`);
    const entry = entryOf(task.id, row.version, row.data, beside);
    copy.remember(task.id, entry);
    return taskOf(entry);
  });
}

function taskWrites(
  store: Store,
  task: Task,
): { readonly task: Task; readonly beside: Beside; readonly writes: readonly ObjectWrite[] } {
  const before = copyOf(store).entry(task.id)?.beside ?? readBeside(store, task.id)(task.id);
  const beside = encodeBeside(task);
  const writes: ObjectWrite[] = [
    ...changedRows(TASK_MESSAGE_OBJECT_TYPE, before.messages, beside.messages),
    ...changedRows(TASK_TEXT_OBJECT_TYPE, before.texts, beside.texts),
    { type: TASK_OBJECT_TYPE, id: task.id, data: encodeTask(task) },
  ];
  return { task, beside, writes };
}

/** The writes that make the rows of one type `after`: the new and changed ones, then the removals. */
function changedRows(type: string, before: Rows, after: Rows): readonly ObjectWrite[] {
  const writes: ObjectWrite[] = [];
  for (const [id, data] of after) {
    const old = before.get(id);
    if (old === undefined || JSON.stringify(old) !== JSON.stringify(data)) writes.push({ type, id, data });
  }
  for (const id of before.keys()) if (!after.has(id)) writes.push({ type, id, remove: true });
  return writes;
}

/** Reads one task, or undefined when it does not exist. */
export function readTask(store: Store, id: string): Task | undefined {
  const entry = copyOf(store).entry(id);
  return entry === undefined ? undefined : taskOf(entry);
}

/** Reads every task matching a top-level filter, in id order. */
export function readTasks(
  store: Store,
  where: Readonly<Record<string, string>> = {},
): readonly Task[] {
  return copyOf(store).select(where);
}

/** Reads one task straight from its row, without filling the in-memory copy. */
export function readTaskStored(store: Store, id: string): Task | undefined {
  const stored = store.get(TASK_OBJECT_TYPE, id);
  if (stored === undefined) return undefined;
  return taskOf(entryOf(id, stored.version, stored.data, readBeside(store, id)(id)));
}

/** Reads the tasks matching top-level filters straight from their rows, in id order. */
export function readTasksStored(store: Store, where: Readonly<Record<string, string>> = {}): readonly Task[] {
  const tasks: Task[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = store.list(TASK_OBJECT_TYPE, {
      where,
      ...(cursor === undefined ? {} : { cursor }),
      limit: PAGE_LIMIT,
    });
    for (const stored of page.objects) {
      tasks.push(taskOf(entryOf(stored.id, stored.version, stored.data, readBeside(store, stored.id)(stored.id))));
    }
    if (page.next === undefined) return tasks;
    cursor = page.next;
  }
}

/** All tasks by id and by what relates them, read-only. */
export function taskMap(store: Store): TaskView {
  return copyOf(store).view();
}
