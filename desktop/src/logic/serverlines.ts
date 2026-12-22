/**
 * The server's lines in the app's language (ADR 0002 D2). The server sends a
 * code with its data and the English text; a code this app does not know shows
 * the server's English text, as an older server that sends no code does.
 */
import type { Message, ServerLine } from "../api/operad-api";
import { dateTimeText, nextLine, shownZone, whenText, withTimesRead, type Reading } from "./scheduled";
import { wordsLanguage } from "./words";

const zh = {
  waitingForAcceptance: "等你处理",
  waitingForYouToAccept: "等你验收任务",
  waitingForApproval: (kind: string): string => `等你批准 ${approvalKindZh(kind)} 环节`,
  waitingForConfirmation: "等待确认",
  waitingToMerge: "等待合并",
  reviewClean: "审查没有问题",
  reviewNoFindings: "审查没有给出问题",
  reviewCouldNotOpen: "审查无法打开",
  reviewClosed: "审查已关闭",
  reviewStopped: "审查已停止",
  checksRunAgain: "重新测试",
  checksChangedRunAgain: "测试已更改，重新测试",
  checksFailed: "测试失败",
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
  reviewWaits: (detail: string): string => `等待审查：${detail}`,
  prepareFailed: (detail: string): string => `准备失败：${detail}`,
  checkFailed: (times: number, detail: string): string => `失败 ${times} 次：${detail}`,
  reviewProblems: (times: number): string => `审查发现重要问题 ${times} 次`,
  personFiles: (files: readonly string[]): string => `改动文件只能由你验收：${files.join(", ")}`,
  couldNotAccept: (detail: string): string => `审查后无法验收：${detail}`,
  reviewFailed: (detail: string): string => `审查失败：${detail}`,
  mergeFailed: (detail: string): string => `合并失败：${detail}`,
  stepFailed: (detail: string): string => `步骤失败：${detail}`,
  taskConflicts: (branch: string, files: readonly string[]): string =>
    files.length === 0
      ? `任务与最新的 ${branch} 冲突。把最新的 main 合并进任务分支，解决冲突，然后继续。`
      : `任务与最新的 ${branch} 在以下文件中冲突：${files.join(", ")}。把最新的 main 合并进任务分支，解决冲突，然后继续。`,
  mergeCheckFailed: (reason: string, log: string): string =>
    `合并后的分支测试失败：${reason}\n\n日志：${log}\n\n修复失败并继续。`,
  worktreeUncommitted: "任务工作树有未提交的改动。提交后继续。",
  cannotMergeUntilChecks: "任务在最新改动通过测试之前无法合并。",
  approvalAnotherCommit: "批准的是另一个提交。",
  checksNotRunAgain: "任务的测试没有在要合并的版本上通过；请重新测试。",
  checksNotPassed: (detail: string): string => `任务的测试没有在要合并的版本上通过：${detail}`,
  noCommitToMerge: "任务没有可合并的提交。",
  cancelled: "已取消",
  continueTask: "继续任务。",
  networkContinue: "上一轮因网络错误停止了。从工作树里已有的内容继续。",
  workAndCommit: "在这个文件夹里工作，完成前提交你的改动。",
  workHere: "在这个文件夹里工作。",
  readOnlyReview: (commit: string): string => `只读：不要改动任何文件。要审查的提交是 ${commit}。`,
  commitLine: (commit: string): string => `提交：${commit}`,
  reviewPrompt: (id: string, rest: string): string =>
    `请对照任务的说明和消息审查任务 ${id} 的全部改动。${rest === "" ? "" : `\n\n${rest}`}`,
  reviewFindings: (id: string, findings: string): string =>
    `这些是对任务 ${id} 的审查发现：${findings === "" ? "" : `\n${findings}`}`,
  taskFailedPrompt: (reason: string, log: string, commit: boolean): string =>
    `任务失败：${reason}。${commit ? "修复它并提交。" : "修复它。"}${log === "" ? "" : `\n\n日志末尾：\n${log}`}`,
  checksFailedPrompt: (reason: string, log: string, commit: boolean): string =>
    `测试失败：${reason}。${commit ? "修复它并提交。" : "修复它。"}${log === "" ? "" : `\n\n日志末尾：\n${log}`}`,
  nodeNoAnswer: (node: string): string => `Worker 节点 “${node}” 没有应答`,
  nodeCouldNotTake: (node: string): string => `Worker 节点 “${node}” 无法接收要检查的内容`,
  agentStopped: (detail: string): string => `Agent 已停止：${detail}`,
  claudeDownloadFailed: (reason: string): string =>
    `无法启动 Claude：所需文件下载失败${reason === "" ? "" : `：${reason}`}`,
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
  dreamingFailed: (detail: string): string => `梦境整理失败：${detail}。`,
  dreamingEnded: (proposals: number): string => `梦境整理结束：${proposals} 个提议。`,
  acceptedAfterReview: (id: string): string => `已按审查 ${id} 验收。`,
  acceptedRelayed: (session: string): string => `你已验收，由 ${session} 转达。`,
  mergedInto: (branch: string): string => `已合并到 ${branch}。`,
  unfinishedCommitted: (commit: string): string => `未完成的改动已提交为 ${commit}。`,
  mergedUnchecked: (branch: string): string => `未通过测试就合并到了 ${branch}。`,
  toolServersOff: (reason: string): string => `其他来源的工具服务已关闭：${reason}。`,
  toolServerOff: (server: string, reason: string): string => `工具服务 “${server}” 已关闭：${reason}。`,
  changedWithoutProposal: (paths: readonly string[], task: string | undefined): string =>
    `未经提议而变化:${paths.join(", ")}${task === undefined ? "" : `(任务 ${task})`}。`,
  settingsChanged: (file: string, restarted: boolean): string => `已更改 ${file}。${restarted ? "服务器重新启动了。" : ""}`,
  settingsDeclined: (file: string, restarted: boolean): string => `未更改 ${file}。${restarted ? "服务器重新启动了。" : ""}`,
  settingsOutOfDate: (file: string, restarted: boolean): string =>
    `未更改 ${file}：展示之后文件已变化。${restarted ? "服务器重新启动了。" : ""}`,
  proposalApplied: (subject: string): string => `已应用:${proposalSubjectZh(subject)}`,
  proposalDeclined: (subject: string): string => `未应用:${proposalSubjectZh(subject)}`,
  proposalExpired: "未应用:服务器在回答前重新启动了",
  proposalOutOfDate: (subject: string): string => `未应用:${proposalSubjectZh(subject)} 在提议之后已变化`,
  projectAddedNew: (id: string, path: string): string =>
    `已添加:项目 ${id}(${path})。该仓库中的 .operad/project.json 是新文件,没有提交任何内容。`,
  projectAddedKept: (id: string, path: string): string =>
    `已添加:项目 ${id}(${path})。保留了它自己的 .operad/project.json,未作改动。`,
  projectRemoved: (id: string, path: string): string => `已移除:项目 ${id}。文件夹 ${path} 保留。`,
  projectNotAdded: (path: string): string => `未添加:${path}。`,
  projectNotRemoved: (id: string): string => `未移除:${id}。`,
  projectNotDone: "未完成:服务器在回答前重新启动了。",
  projectNotAddedChanged: (detail: string): string => `未添加:${projectReasonText(detail)}。如果对方仍想添加,请再问一次。`,
  projectNotRemovedChanged: (detail: string): string => `未移除:${projectReasonText(detail)}。如果对方仍想移除,请再问一次。`,
  toolServerAdded: (server: string): string => `已添加:工具服务 "${server}"。`,
  toolServerNotAdded: (server: string): string => `未添加:工具服务 "${server}"。`,
  toolServerNotAddedReason: (server: string, reason: string): string =>
    `未添加:工具服务 "${server}": ${toolServerNotAddedReasonText(reason)}`,
  toolServerNotAddedRestarted: "未添加:服务重新启动前没有得到回答。",
  personWrote: (line: string, wrote: string): string => `${line}对方写道:${wrote}`,
  taskStatus: (name: string, state: string, reason: string | undefined, body: string | undefined): string =>
    `${name} ${taskStateZh(state)}${reason === undefined ? "" : `：${reason}`}${body === undefined ? "" : `\n\n${body}`}`,
  taskReports: (name: string, body: string | undefined): string => `${name} 报告：${body === undefined ? "" : `\n\n${body}`}`,
  repeatCouldNotOpen: (detail: string): string => `无法打开重复任务：${repeatProblemZh(detail)}`,
  repeatCouldNotOpenAt: (at: string, detail: string): string => `无法打开重复任务：在 ${at}：${repeatProblemZh(detail)}`,
};

function repeatProblemZh(problem: string): string {
  return problem === "start.everyMs must be a positive whole number" ? "start.everyMs 必须是正整数" : problem;
}

function approvalKindZh(kind: string): string {
  switch (kind) {
    case "code":
    case "Code":
      return "代码";
    case "check":
    case "Checks":
      return "测试";
    case "review":
    case "Review":
      return "审查";
    case "merge":
    case "Merge":
      return "合并";
    default:
      return kind;
  }
}

function taskStateZh(state: string): string {
  switch (state) {
    case "pending":
      return "待处理";
    case "done":
      return "完成";
    case "closed":
      return "已关闭";
    default:
      return state;
  }
}

function taskNameZh(line: ServerLine): string {
  const id = line.id ?? "";
  return line.title === undefined ? id : `${id} “${line.title}”`;
}

/** A proposal's subject in Chinese: "memory file topics/tea.md", "3 memory files" or "skill pdf". */
function proposalSubjectZh(subject: string): string {
  if (subject.startsWith("memory file ")) return `记忆文件 ${subject.slice("memory file ".length)}`;
  const files = /^(\d+) memory files$/.exec(subject);
  if (files !== null) return `${files[1] ?? ""} 个记忆文件`;
  if (subject.startsWith("skill ")) return `技能 ${subject.slice("skill ".length)}`;
  return subject;
}

/** A project request's reason in Chinese when it is one the app knows (ADR 0002 D2). */
function projectReasonText(reason: string): string {
  let found = /^\.operad\/project\.json in the folder is not valid JSON: ([\s\S]*)$/.exec(reason);
  if (found !== null) return `文件夹里的 .operad/project.json 不是有效的 JSON:${found[1] ?? ""}`;
  found = /^\.operad\/project\.json in the folder breaks project\.schema\.json: ([\s\S]*)$/.exec(reason);
  if (found !== null) return `文件夹里的 .operad/project.json 违反 project.schema.json:${found[1] ?? ""}`;
  found = /^\.operad\/project\.json in the folder is refused: ([\s\S]*)$/.exec(reason);
  if (found !== null) return `文件夹里的 .operad/project.json 被拒绝:${found[1] ?? ""}`;
  if (reason === ".operad/project.json in the folder changed after it was shown") {
    return "文件夹里的 .operad/project.json 在展示之后已变化";
  }
  found = /^projects\.json is not valid JSON: ([\s\S]*)$/.exec(reason);
  if (found !== null) return `projects.json 不是有效的 JSON:${found[1] ?? ""}`;
  if (reason === "projects.json must be a JSON object") return "projects.json 必须是 JSON 对象";
  if (reason === "projects.json: projects must be an object") return "projects.json:projects 必须是对象";
  if (reason === "name the folder whole, from the root or from ~") return "请写出完整的文件夹路径,从根目录或 ~ 开始";
  if (reason === "the request was answered already") return "这个请求已经回答过了";
  if (reason === "projects cannot be added on this server") return "这台服务器不能添加项目";
  if (reason === "these tools are for a bot's own session") return "这些工具只用于机器人自己的会话";
  found = /^the agent is one of: (.*)$/.exec(reason);
  if (found !== null) return `代理是其中之一:${found[1] ?? ""}`;
  found = /^there is no chat "(.*)" to ask the person in$/.exec(reason);
  if (found !== null) return `没有可以向对方提问的聊天 "${found[1] ?? ""}"`;
  found = /^there is no project "(.*)" in projects\.json$/.exec(reason);
  if (found !== null) return `projects.json 里没有项目 "${found[1] ?? ""}"`;
  found = /^project "(.*)" is not in projects\.json any more$/.exec(reason);
  if (found !== null) return `项目 "${found[1] ?? ""}" 已不在 projects.json 里`;
  found = /^project "(.*)" has a task that has not ended; wait until every task of it is done or closed$/.exec(reason);
  if (found !== null) return `项目 "${found[1] ?? ""}" 有任务尚未结束;请等它的每个任务都完成或关闭`;
  found = /^project "(.*)" has a task that has not ended$/.exec(reason);
  if (found !== null) return `项目 "${found[1] ?? ""}" 有任务尚未结束`;
  found = /^there is a project named "(.*)" already$/.exec(reason);
  if (found !== null) return `已有名为 "${found[1] ?? ""}" 的项目`;
  found = /^"(.*)" is not a project name: letters, digits, \. _ - only, starting with a letter or digit$/.exec(reason);
  if (found !== null) return `"${found[1] ?? ""}" 不是项目名:只能用字母、数字和 . _ -,且以字母或数字开头`;
  found = /^(.*) is gone$/.exec(reason);
  if (found !== null) return `${found[1] ?? ""} 已不存在`;
  found = /^(.*) is not the same folder any more$/.exec(reason);
  if (found !== null) return `${found[1] ?? ""} 已不是同一个文件夹`;
  found = /^(.*) is not the folder that was shown: another repository is there now$/.exec(reason);
  if (found !== null) return `${found[1] ?? ""} 不是展示过的文件夹:现在那里是另一个仓库`;
  found = /^(.*) is a linked worktree or a submodule, not a repository of its own$/.exec(reason);
  if (found !== null) return `${found[1] ?? ""} 是链接的工作树或子模块,不是独立的仓库`;
  found = /^(.*) is not the top folder of a git repository$/.exec(reason);
  if (found !== null) return `${found[1] ?? ""} 不是 git 仓库的顶层文件夹`;
  found = /^(.*) has no commit yet$/.exec(reason);
  if (found !== null) return `${found[1] ?? ""} 还没有提交`;
  found = /^(.*) is inside operad's own folder$/.exec(reason);
  if (found !== null) return `${found[1] ?? ""} 在 operad 自己的文件夹里`;
  found = /^(.*) is inside the worktrees of project "(.*)"$/.exec(reason);
  if (found !== null) return `${found[1] ?? ""} 在项目 "${found[2] ?? ""}" 的工作树里`;
  found = /^(.*) is a project already, named "(.*)"$/.exec(reason);
  if (found !== null) return `${found[1] ?? ""} 已经是项目,名为 "${found[2] ?? ""}"`;
  found = /^(.*) has no \.operad\/project\.json: name the agent and the model to write one$/.exec(reason);
  if (found !== null) return `${found[1] ?? ""} 没有 .operad/project.json:请给出代理和模型,以便写一个`;
  found = /^(.*) is not a folder$/.exec(reason);
  if (found !== null) return `${found[1] ?? ""} 不是文件夹`;
  found = /^(.*) is not a git repository$/.exec(reason);
  if (found !== null) return `${found[1] ?? ""} 不是 git 仓库`;
  found = /^(.*) does not exist$/.exec(reason);
  if (found !== null) return `${found[1] ?? ""} 不存在`;
  return reason;
}

/** The reason of a tool server that was not added, in Chinese when it is one the app knows. */
function toolServerNotAddedReasonText(reason: string): string {
  return reason === "the server is gone" ? "服务已经没有了" : reason;
}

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

/** `at` before a time unless the time already says `at`, as `tomorrow at 09:00` does. */
function atTime(when: string): string {
  return when.includes(" at ") ? when : `at ${when}`;
}

/** One server line in the language in use; an unknown code is the server's English. */
export function serverLineText(line: ServerLine, reading: Reading = {}): string {
  const language = reading.language ?? wordsLanguage();
  const now = reading.now ?? Date.now();
  const at = line.at;
  if (at !== undefined) {
    const zone = shownZone(line.zone, reading);
    const said = zone === undefined ? "" : ` (${zone})`;
    if (line.code === "next-at") {
      const when = whenText(at, now, reading);
      const body = language === "en" ? `${nextLine(at, now, reading) ?? when}` : zh.nextAt(when);
      return `${body}${said}`;
    }
    if (line.code === "skipped-times-next-at") {
      const when = whenText(at, now, reading);
      const times = line.times ?? 0;
      const body = language === "en" ? `skipped ${times} times, ${nextLine(at, now, reading) ?? when}` : zh.skipped(times, when);
      return `${body}${said}`;
    }
    if (line.code === "starts-at") {
      const when = `${whenText(at, now, reading)}${said}`;
      return language === "en" ? `starts ${atTime(when)}` : zh.startsAt(when);
    }
    if (line.code === "repeat-could-not-open") {
      const when = `${whenText(at, now, reading)}${said}`;
      return language === "en"
        ? `could not open repeat ${atTime(when)}: ${line.detail ?? ""}`
        : zh.repeatCouldNotOpenAt(when, line.detail ?? "");
    }
  }
  if (language === "en") return withTimesRead(line.text, reading);
  switch (line.code) {
    case "waiting-for-acceptance":
      return zh.waitingForAcceptance;
    case "waiting-for-you-to-accept":
      return zh.waitingForYouToAccept;
    case "waiting-for-approval":
      return zh.waitingForApproval(line.kind ?? "");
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
    case "review-stopped":
      return zh.reviewStopped;
    case "checks-run-again":
      return zh.checksRunAgain;
    case "checks-changed-run-again":
      return zh.checksChangedRunAgain;
    case "checks-failed":
      return zh.checksFailed;
    case "waiting-for-tasks":
      return zh.tasks(line.tasks ?? []);
    case "project-not-served":
      return zh.projectNotServed(line.id ?? "");
    case "skipped-times-next-at":
    case "next-at":
    case "starts-at":
    case "repeat-could-not-open":
      if (line.code === "repeat-could-not-open") return zh.repeatCouldNotOpen(line.detail ?? "");
      return withTimesRead(line.text, reading);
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
    case "review-waits":
      return zh.reviewWaits(line.detail ?? "");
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
    case "step-failed":
      return zh.stepFailed(line.detail ?? "");
    case "task-conflicts":
      return zh.taskConflicts(line.branch ?? "", line.files ?? []);
    case "merge-check-failed":
      return zh.mergeCheckFailed(line.reason ?? "", line.detail ?? "");
    case "worktree-uncommitted":
      return zh.worktreeUncommitted;
    case "cannot-merge-until-checks":
      return zh.cannotMergeUntilChecks;
    case "approval-another-commit":
      return zh.approvalAnotherCommit;
    case "checks-not-run-again":
      return zh.checksNotRunAgain;
    case "checks-not-passed":
      return zh.checksNotPassed(line.detail ?? "");
    case "no-commit-to-merge":
      return zh.noCommitToMerge;
    case "cancelled":
      return zh.cancelled;
    case "continue-task":
      return zh.continueTask;
    case "network-continue":
      return zh.networkContinue;
    case "work-and-commit":
      return zh.workAndCommit;
    case "work-here":
      return zh.workHere;
    case "read-only-review":
      return zh.readOnlyReview(line.detail ?? "");
    case "commit-line":
      return zh.commitLine(line.detail ?? "");
    case "review-prompt":
      return zh.reviewPrompt(line.id ?? "", line.detail ?? "");
    case "review-findings":
      return zh.reviewFindings(line.id ?? "", line.detail ?? "");
    case "task-failed-prompt":
    case "task-failed-prompt-commit":
      return zh.taskFailedPrompt(line.reason ?? "", line.detail ?? "", line.code.endsWith("-commit"));
    case "checks-failed-prompt":
    case "checks-failed-prompt-commit":
      return zh.checksFailedPrompt(line.reason ?? "", line.detail ?? "", line.code.endsWith("-commit"));
    case "worker-node-does-not-answer":
      return zh.nodeNoAnswer(line.node ?? "");
    case "worker-node-could-not-take":
      return zh.nodeCouldNotTake(line.node ?? "");
    case "agent-stopped": {
      const detail = line.detail ?? "";
      const nested = line.reasonLines?.[0];
      if (nested !== undefined && detail.endsWith(nested.text)) {
        const translated = serverLineText(nested, reading);
        return zh.agentStopped(`${detail.slice(0, detail.length - nested.text.length)}${translated}`);
      }
      return zh.agentStopped(detail);
    }
    case "claude-download-failed":
      return zh.claudeDownloadFailed(line.detail ?? "");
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
    case "bot-dreaming-failed":
      return zh.dreamingFailed(line.detail ?? "");
    case "bot-dreaming-ended":
      return zh.dreamingEnded(line.proposals ?? 0);
    case "accepted-after-review":
      return zh.acceptedAfterReview(line.id ?? "");
    case "accepted-by-relayed":
      return zh.acceptedRelayed(line.session ?? "");
    case "merged-into":
      return zh.mergedInto(line.branch ?? "");
    case "unfinished-committed":
      return zh.unfinishedCommitted(line.id ?? "");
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
    case "proposal-applied":
      return withPersonWrote(zh.proposalApplied(line.detail ?? ""), line);
    case "proposal-declined":
      return withPersonWrote(zh.proposalDeclined(line.detail ?? ""), line);
    case "proposal-expired":
      return withPersonWrote(zh.proposalExpired, line);
    case "proposal-out-of-date":
      return withPersonWrote(zh.proposalOutOfDate(line.detail ?? ""), line);
    case "project-added-new":
      return withPersonWrote(zh.projectAddedNew(line.id ?? "", line.path ?? ""), line);
    case "project-added-kept":
      return withPersonWrote(zh.projectAddedKept(line.id ?? "", line.path ?? ""), line);
    case "project-removed":
      return withPersonWrote(zh.projectRemoved(line.id ?? "", line.path ?? ""), line);
    case "project-not-added":
      return withPersonWrote(zh.projectNotAdded(line.path ?? ""), line);
    case "project-not-removed":
      return withPersonWrote(zh.projectNotRemoved(line.id ?? ""), line);
    case "project-not-done":
      return withPersonWrote(zh.projectNotDone, line);
    case "project-not-added-changed":
      return withPersonWrote(zh.projectNotAddedChanged(line.detail ?? ""), line);
    case "project-not-removed-changed":
      return withPersonWrote(zh.projectNotRemovedChanged(line.detail ?? ""), line);
    case "tool-server-added":
      return withPersonWrote(zh.toolServerAdded(line.toolServer ?? ""), line);
    case "tool-server-not-added":
      return withPersonWrote(zh.toolServerNotAdded(line.toolServer ?? ""), line);
    case "tool-server-not-added-reason":
      return withPersonWrote(zh.toolServerNotAddedReason(line.toolServer ?? "", line.reason ?? ""), line);
    case "tool-server-not-added-restarted":
      return withPersonWrote(zh.toolServerNotAddedRestarted, line);
    case "task-status": {
      const reason = line.reasonLines?.[0];
      return zh.taskStatus(
        taskNameZh(line),
        line.state ?? "",
        reason === undefined ? undefined : serverLineText(reason, reading),
        line.detail,
      );
    }
    case "task-reports":
      return zh.taskReports(taskNameZh(line), line.detail);
    default:
      return withTimesRead(line.text, reading);
  }
}

function withPersonWrote(text: string, line: ServerLine): string {
  return line.personWrote === undefined ? text : zh.personWrote(text, line.personWrote);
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
