/**
 * The server's lines in the app's language (ADR 0002 D2). The server sends a
 * code with its data and the English text; a code this app does not know shows
 * the server's English text, as an older server that sends no code does.
 */
import type { Message, ServerLine } from "../api/operad-api";
import { dateTimeText, withTimesRead, type Reading } from "./scheduled";
import { wordsLanguage } from "./words";

const zh = {
  waitingForAcceptance: "等你处理",
  waitingForConfirmation: "等待确认",
  waitingToMerge: "等待合并",
  reviewClean: "审查没有问题",
  reviewNoFindings: "审查没有给出问题",
  reviewCouldNotOpen: "审查无法打开",
  reviewClosed: "审查已关闭",
  tasks: (ids: readonly string[]): string => `等待任务：${ids.join(", ")}`,
  projectNotServed: (id: string): string => `项目 “${id}” 未由这台服务器提供`,
  startsAt: (at: string): string => `在 ${at} 开始`,
  nextAt: (at: string): string => `下一次：${at}`,
  skipped: (times: number, at: string): string => `跳过 ${times} 次，下一次：${at}`,
  place: (queue: string): string => `在队列 “${queue}” 里等待空位`,
  queueFull: (queue: string): string => `队列 “${queue}” 已满`,
  noAgents: (queue: string): string => `队列 “${queue}” 没有 Agent`,
  noSettings: (queue: string): string => `队列 “${queue}” 没有设置`,
  notInSettings: (queue: string): string => `队列 “${queue}” 不在项目设置里`,
  unknownNode: (queue: string, node: string): string => `队列 “${queue}” 指定了 Worker 节点 “${node}”，但这台服务器不知道它`,
  waitingAgent: (line: ServerLine): string => {
    const holders = line.holders ?? [];
    const running = holders.length === 0 ? "" : `（正在运行：${holders.join(", ")}）`;
    return `在队列 “${line.queue ?? ""}” 里等待 Agent：等待 ${line.agent ?? ""}：${line.used ?? 0}/${line.limit ?? 0} 个会话正在使用${running}`;
  },
  noModel: (line: ServerLine): string => {
    const models = line.models ?? [];
    return `队列 “${line.queue ?? ""}” 里没有 Agent 支持模型 “${line.model ?? ""}”；可用模型：${models.length === 0 ? "无" : models.join(", ")}`;
  },
  afterClosed: (tasks: readonly string[]): string => `任务 ${tasks.join(", ")} 已关闭`,
  prepareFailed: (detail: string): string => `准备失败：${detail}`,
  checkFailed: (times: number, detail: string): string => `失败 ${times} 次：${detail}`,
  reviewProblems: (times: number): string => `审查发现重要问题 ${times} 次`,
  personFiles: (files: readonly string[]): string => `改动文件只能由你验收：${files.join(", ")}`,
  couldNotAccept: (detail: string): string => `审查后无法验收：${detail}`,
  reviewFailed: (detail: string): string => `审查失败：${detail}`,
  mergeFailed: (detail: string): string => `合并失败：${detail}`,
  nodeNoAnswer: (node: string): string => `Worker 节点 “${node}” 没有应答`,
  nodeCouldNotTake: (node: string): string => `Worker 节点 “${node}” 无法接收要检查的内容`,
  agentStopped: (detail: string): string => `Agent 已停止：${detail}`,
  linkClosed: (kind: string): string => `${kind} 已关闭`,
  linkFailed: (kind: string, detail: string): string => `${kind} 失败：${detail}`,
  linkChanged: (kind: string, files: readonly string[]): string =>
    files.length === 0 ? `${kind} 改了文件` : `${kind} 改了文件：${files.join(", ")}`,
  linkNotOpened: (kind: string): string => `${kind} 无法打开`,
  reviewStarted: "回顾开始：正在读最近的对话。",
  nothingToDo: "没有要做的事。",
  workTreeKept: "工作树因为有未提交的改动而保留。",
  reviewBotFailed: (detail: string): string => `回顾失败：${detail}。`,
  reviewEnded: (proposals: number, expired: number): string => {
    const said = proposals === 0 ? "没有要提议的" : `${proposals} 个提议`;
    const removed = expired === 0 ? "" : `；删除了 ${expired} 行过期的记忆`;
    return `回顾结束：${said}${removed}。`;
  },
  acceptedAfterReview: (id: string): string => `已按审查 ${id} 验收。`,
  acceptedRelayed: (session: string): string => `你已验收，由 ${session} 转达。`,
  mergedInto: (branch: string): string => `已合并到 ${branch}。`,
  mergedUnchecked: (branch: string): string => `未通过测试就合并到了 ${branch}。`,
  toolServersOff: (reason: string): string => `其他来源的工具服务已关闭：${reason}。`,
  toolServerOff: (server: string, reason: string): string => `工具服务 “${server}” 已关闭：${reason}。`,
  changedWithoutProposal: (paths: readonly string[], task: string | undefined): string =>
    `未经提议而变化:${paths.join(", ")}${task === undefined ? "" : `(任务 ${task})`}。`,
  settingsChanged: (file: string, restarted: boolean): string => `已更改 ${file}。${restarted ? "服务器重新启动了。" : ""}`,
  settingsDeclined: (file: string, restarted: boolean): string => `未更改 ${file}。${restarted ? "服务器重新启动了。" : ""}`,
  settingsOutOfDate: (file: string, restarted: boolean): string =>
    `未更改 ${file}：展示之后文件已变化。${restarted ? "服务器重新启动了。" : ""}`,
};

/** What a tool server's off reason says, in Chinese when it is one the app knows. */
function toolReasonText(reason: string): string {
  let found = /^the file of secrets has a name that is not allowed: "(.*)", so it is not used$/.exec(reason);
  if (found !== null) return `密钥文件里有不允许的名字:"${found[1] ?? ""}",所以不使用`;
  found = /^the file of secrets has a name that is not allowed: "(.*)", so the secrets of this bot are not used$/.exec(reason);
  if (found !== null) return `密钥文件里有不允许的名字:"${found[1] ?? ""}",所以这个 bot 的密钥都不使用`;
  found = /^the file of secrets has no list of values under "(.*)", so the secrets of this bot are not used$/.exec(reason);
  if (found !== null) return `密钥文件里 "${found[1] ?? ""}" 下没有值的列表,所以这个 bot 的密钥都不使用`;
  if (reason === "the file of secrets has no list of servers for this bot, so its secrets are not used") {
    return "密钥文件里没有这个 bot 的服务列表,所以它的密钥不使用";
  }
  found = /^the file of secrets has a value of (.*) that is not a text of (\d+) to (\d+) characters, so the secrets of this bot are not used$/.exec(reason);
  if (found !== null) {
    return `密钥文件里 ${found[1] ?? ""} 的值不是 ${found[2] ?? ""} 到 ${found[3] ?? ""} 个字符的文字,所以这个 bot 的密钥都不使用`;
  }
  if (reason.endsWith(" is not given them")) return `${reason.slice(0, -" is not given them".length)} 不使用它们`;
  if (reason === "they could not be looked at") return "无法查看它们";
  if (reason === "the file of secrets cannot be read") return "无法读取密钥文件";
  if (reason === "the file of secrets is not valid JSON, so nothing in it is used") return "密钥文件不是有效的 JSON,其中的内容都不使用";
  if (reason === "the file of secrets is not an object, so nothing in it is used") return "密钥文件不是对象,其中的内容都不使用";
  if (reason === "its tools changed; the inbox asks whether to allow them") return "它的工具变了;收件箱会问是否允许";
  if (reason === "its tools changed and wait for you in the inbox") return "它的工具变了,等你在收件箱里决定";
  if (reason === "its tools changed and you did not agree") return "它的工具变了,你没有同意";
  if (reason.endsWith(" has no value kept")) return `${reason.slice(0, -" has no value kept".length)} 没有保存值`;
  if (reason === "it could not be started") return "它无法启动";
  if (reason.startsWith("it could not be started: ")) return `它无法启动：${reason.slice("it could not be started: ".length)}`;
  if (reason === "it did not list its tools in time") return "它没有及时列出工具";
  if (reason === "it did not answer the start of the protocol") return "它没有回应协议的开始";
  if (reason === "it did not list its tools") return "它没有列出工具";
  if (reason === "it did not start") return "它没有启动";
  if (reason === "it could not be looked at") return "它无法被查看";
  const ended = /^it ended with status (.*) before it listed its tools$/.exec(reason);
  if (ended !== null) return `它在列出工具前以状态 ${ended[1] ?? ""} 结束`;
  return reason;
}

/** One server line in the language in use; an unknown code is the server's English. */
export function serverLineText(line: ServerLine, reading: Reading = {}): string {
  if ((reading.language ?? wordsLanguage()) === "en") return withTimesRead(line.text, reading);
  const at = (): string => dateTimeText(line.at ?? 0, reading);
  switch (line.code) {
    case "waiting-for-acceptance":
      return zh.waitingForAcceptance;
    case "waiting-for-confirmation":
      return zh.waitingForConfirmation;
    case "paused":
      return "已暂停";
    case "waiting-to-merge":
      return zh.waitingToMerge;
    case "review-is-clean":
      return zh.reviewClean;
    case "review-gave-no-findings":
      return zh.reviewNoFindings;
    case "review-could-not-be-opened":
      return zh.reviewCouldNotOpen;
    case "review-was-closed":
      return zh.reviewClosed;
    case "waiting-for-tasks":
      return zh.tasks(line.tasks ?? []);
    case "project-not-served":
      return zh.projectNotServed(line.id ?? "");
    case "skipped-times-next-at":
      return zh.skipped(line.times ?? 0, at());
    case "next-at":
      return zh.nextAt(at());
    case "starts-at":
      return zh.startsAt(at());
    case "waiting-for-place":
      return zh.place(line.queue ?? "");
    case "queue-full":
      return zh.queueFull(line.queue ?? "");
    case "queue-has-no-agents":
      return zh.noAgents(line.queue ?? "");
    case "queue-has-no-settings":
      return zh.noSettings(line.queue ?? "");
    case "queue-not-in-settings":
      return zh.notInSettings(line.queue ?? "");
    case "queue-names-unknown-node":
      return zh.unknownNode(line.queue ?? "", line.node ?? "");
    case "waiting-for-agent":
      return zh.waitingAgent(line);
    case "no-agent-for-model":
      return zh.noModel(line);
    case "after-task-closed":
      return zh.afterClosed(line.tasks ?? []);
    case "prepare-failed":
      return zh.prepareFailed(line.detail ?? "");
    case "check-failed":
      return zh.checkFailed(line.times ?? 0, line.detail ?? "");
    case "review-found-major-problems":
      return zh.reviewProblems(line.times ?? 0);
    case "changes-files-only-person-accepts":
      return zh.personFiles(line.files ?? []);
    case "could-not-accept-after-review":
      return zh.couldNotAccept(line.detail ?? "");
    case "review-failed":
      return zh.reviewFailed(line.detail ?? "");
    case "merge-failed":
      return zh.mergeFailed(line.detail ?? "");
    case "worker-node-does-not-answer":
      return zh.nodeNoAnswer(line.node ?? "");
    case "worker-node-could-not-take":
      return zh.nodeCouldNotTake(line.node ?? "");
    case "agent-stopped":
      return zh.agentStopped(line.detail ?? "");
    case "link-closed":
      return zh.linkClosed(line.kind ?? "");
    case "link-failed":
      return zh.linkFailed(line.kind ?? "", line.detail ?? "");
    case "link-changed-files":
      return zh.linkChanged(line.kind ?? "", line.files ?? []);
    case "link-could-not-be-opened":
      return zh.linkNotOpened(line.kind ?? "");
    case "bot-review-started":
      return zh.reviewStarted;
    case "nothing-to-do":
      return zh.nothingToDo;
    case "work-tree-kept":
      return zh.workTreeKept;
    case "bot-review-failed":
      return zh.reviewBotFailed(line.detail ?? "");
    case "bot-review-ended":
      return zh.reviewEnded(line.proposals ?? 0, line.expired ?? 0);
    case "accepted-after-review":
      return zh.acceptedAfterReview(line.id ?? "");
    case "accepted-by-relayed":
      return zh.acceptedRelayed(line.session ?? "");
    case "merged-into":
      return zh.mergedInto(line.branch ?? "");
    case "merged-unchecked":
      return zh.mergedUnchecked(line.branch ?? "");
    case "tool-servers-off":
      return zh.toolServersOff(toolReasonText(line.reason ?? ""));
    case "tool-server-off":
      return zh.toolServerOff(line.toolServer ?? "", toolReasonText(line.reason ?? ""));
    case "changed-without-proposal":
      return zh.changedWithoutProposal(line.paths ?? [], line.detail);
    case "settings-changed":
      return zh.settingsChanged(line.detail ?? "", line.restarted === true);
    case "settings-declined":
      return zh.settingsDeclined(line.detail ?? "", line.restarted === true);
    case "settings-out-of-date":
      return zh.settingsOutOfDate(line.detail ?? "", line.restarted === true);
    default:
      return withTimesRead(line.text, reading);
  }
}

/** A task's waiting reason in the language in use, from its line or an older server's text. */
export function taskReasonText(
  task: { readonly reason?: string | undefined; readonly reasonLine?: ServerLine | undefined },
  reading: Reading = {},
): string | undefined {
  if (task.reasonLine !== undefined) return serverLineText(task.reasonLine, reading);
  return task.reason === undefined ? undefined : withTimesRead(task.reason, reading);
}

/** A chat note's text in the language in use, from its line or an older server's text. */
export function messageLineText(
  message: Pick<Message, "text" | "line">,
  reading: Reading = {},
): string {
  return message.line === undefined ? message.text : serverLineText(message.line, reading);
}
