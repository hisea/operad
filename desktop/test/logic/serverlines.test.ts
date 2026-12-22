import { afterEach, describe, expect, test } from "bun:test";
import { messageLineText, serverLineText, taskReasonText } from "../../src/logic/serverlines";
import { setWordsLanguage } from "../../src/logic/words";

afterEach(() => setWordsLanguage("en"));

const line = (code: string, text: string, extra: Record<string, unknown> = {}) => ({ code, text, ...extra });

describe("the server's lines in the app's language", () => {
  test("English shows the server's text, whatever the code", () => {
    const unknown = line("new-code", "a new line");
    expect(serverLineText(unknown)).toBe("a new line");
    expect(serverLineText(line("check-failed", "check failed 2 times: boom", { times: 2, detail: "boom" }))).toBe("check failed 2 times: boom");
  });

  test("Chinese words every waiting reason from its code and data", () => {
    setWordsLanguage("zh-Hans");
    expect(serverLineText(line("waiting-for-acceptance", "waiting for acceptance"))).toBe("等你处理");
    expect(serverLineText(line("waiting-for-confirmation", "waiting for confirmation"))).toBe("等待确认");
    expect(serverLineText(line("paused", "paused"))).toBe("已暂停");
    expect(serverLineText(line("waiting-to-merge", "waiting to merge"))).toBe("等待合并");
    expect(serverLineText(line("waiting-for-tasks", "waiting for tasks: t1, t2", { tasks: ["t1", "t2"] }))).toBe("等待任务：t1, t2");
    expect(serverLineText(line("queue-full", 'queue "q" is full', { queue: "q" }))).toBe("队列 “q” 已满");
    expect(serverLineText(line("waiting-for-place", 'waiting for a place in queue "q"', { queue: "q" }))).toBe("在队列 “q” 里等待空位");
    expect(serverLineText(line("waiting-for-agent", "waiting", { queue: "q", agent: "claude", used: 1, limit: 1, holders: ["a"] }))).toBe(
      "在队列 “q” 里等待 Agent：等待 claude：1/1 个会话正在使用（正在运行：a）",
    );
    expect(serverLineText(line("no-agent-for-model", "no model", { queue: "q", model: "m", models: ["a", "b"] }))).toBe(
      "队列 “q” 里没有 Agent 支持模型 “m”；可用模型：a, b",
    );
    expect(serverLineText(line("after-task-closed", "after task a was closed", { tasks: ["a"] }))).toBe("任务 a 已关闭");
    expect(serverLineText(line("project-not-served", 'project "alpha" is not served', { id: "alpha" }))).toBe(
      "项目 “alpha” 未由这台服务器提供",
    );
    expect(serverLineText(line("prepare-failed", "prepare failed: boom", { detail: "boom" }))).toBe("准备失败：boom");
    expect(serverLineText(line("check-failed", "check failed 3 times: boom", { times: 3, detail: "boom" }))).toBe("失败 3 次：boom");
    expect(serverLineText(line("review-found-major-problems", "review", { times: 2 }))).toBe("审查发现重要问题 2 次");
    expect(serverLineText(line("changes-files-only-person-accepts", "files", { files: ["one.txt"] }))).toBe("改动文件只能由你验收：one.txt");
    expect(serverLineText(line("worker-node-does-not-answer", "node", { node: "linux" }))).toBe("Worker 节点 “linux” 没有应答");
    expect(serverLineText(line("link-failed", "code failed: stopped", { kind: "code", detail: "stopped" }))).toBe("code 失败：stopped");
    expect(serverLineText(line("link-changed-files", "package changed files: a.txt, b.txt", { kind: "package", files: ["a.txt", "b.txt"] }))).toBe(
      "package 改了文件：a.txt, b.txt",
    );
    expect(serverLineText(line("link-changed-files", "code changed files", { kind: "code" }))).toBe("code 改了文件");
    expect(serverLineText(line("link-closed", "the plan was closed", { kind: "plan" }))).toBe("plan 已关闭");
  });

  test("Chinese words the server's lines in chats from their codes and data", () => {
    setWordsLanguage("zh-Hans");
    expect(serverLineText(line("accepted-after-review", "Accepted after review r1.", { id: "r1" }))).toBe("已按审查 r1 验收。");
    expect(serverLineText(line("merged-into", "Merged into main.", { branch: "main" }))).toBe("已合并到 main。");
    expect(serverLineText(line("merged-unchecked", "Merged into main without passing its checks.", { branch: "main" }))).toBe(
      "未通过测试就合并到了 main。",
    );
    expect(serverLineText(line("nothing-to-do", "nothing to do"))).toBe("没有要做的事。");
    expect(serverLineText(line("bot-review-started", "Review started: reading the recent chats."))).toBe("回顾开始：正在读最近的对话。");
    expect(serverLineText(line("bot-review-ended", "Review ended: 2 proposals.", { proposals: 2, expired: 0 }))).toBe("回顾结束：2 个提议。");
    expect(serverLineText(line("bot-review-ended", "Review ended: nothing to propose; 1 expired line removed.", { proposals: 0, expired: 1 }))).toBe(
      "回顾结束：没有要提议的；删除了 1 行过期的记忆。",
    );
    expect(serverLineText(line("bot-review-failed", "Review failed: boom.", { detail: "boom" }))).toBe("回顾失败：boom。");
    expect(serverLineText(line("changed-without-proposal", "Changed without a proposal: a.md.", { paths: ["a.md"] }))).toBe(
      "未经提议而变化:a.md。",
    );
    expect(serverLineText(line("changed-without-proposal", "Changed without a proposal: a.md (task t7).", { paths: ["a.md"], detail: "t7" }))).toBe(
      "未经提议而变化:a.md(任务 t7)。",
    );
    expect(serverLineText(line("tool-server-off", "Tool server", { toolServer: "files", reason: "it could not be started" }))).toBe(
      "工具服务 “files” 已关闭：它无法启动。",
    );
    expect(serverLineText(line("tool-server-off", "Tool server", { toolServer: "files", reason: "it could not be started: boom" }))).toBe(
      "工具服务 “files” 已关闭：它无法启动：boom。",
    );
    for (const [reason, chinese] of [
      ['the file of secrets has a name that is not allowed: "x", so the secrets of this bot are not used', '密钥文件里有不允许的名字:"x",所以这个 bot 的密钥都不使用'],
      ['the file of secrets has a name that is not allowed: "x", so it is not used', '密钥文件里有不允许的名字:"x",所以不使用'],
      ['the file of secrets has no list of values under "files", so the secrets of this bot are not used', '密钥文件里 "files" 下没有值的列表,所以这个 bot 的密钥都不使用'],
      ["the file of secrets has no list of servers for this bot, so its secrets are not used", "密钥文件里没有这个 bot 的服务列表,所以它的密钥不使用"],
      ['the file of secrets has a value of API_KEY that is not a text of 6 to 20000 characters, so the secrets of this bot are not used', "密钥文件里 API_KEY 的值不是 6 到 20000 个字符的文字,所以这个 bot 的密钥都不使用"],
    ] as const) {
      expect(serverLineText(line("tool-servers-off", "Tool servers", { reason }))).toBe(`其他来源的工具服务已关闭：${chinese}。`);
    }
    expect(serverLineText(line("settings-changed", "Changed .operad/project.json.", { detail: ".operad/project.json", restarted: true }))).toBe(
      "已更改 .operad/project.json。服务器重新启动了。",
    );
  });

  test("a code the app does not know falls back to the server's English, and an older server's reason is read as before", () => {
    setWordsLanguage("zh-Hans");
    expect(serverLineText(line("future-code", "a future sentence"))).toBe("a future sentence");
    const at = Date.UTC(2026, 11, 22, 9, 5);
    expect(taskReasonText({ reason: `starts at ${at}` }, { language: "zh-Hans", zone: "UTC" })).toBe("starts at 12月22日 09:05");
    expect(taskReasonText({ reason: "waiting for acceptance", reasonLine: line("waiting-for-acceptance", "waiting for acceptance") })).toBe(
      "等你处理",
    );
    expect(messageLineText({ text: "Accepted after review r1.", line: line("accepted-after-review", "Accepted after review r1.", { id: "r1" }) })).toBe(
      "已按审查 r1 验收。",
    );
    expect(messageLineText({ text: "a plain note" })).toBe("a plain note");
  });

  test("times in a server line follow the app's language and the computer's zone", () => {
    const at = Date.UTC(2026, 11, 22, 9, 5);
    expect(serverLineText(line("starts-at", `starts at ${at}`, { at }), { language: "zh-Hans", zone: "UTC" })).toBe("在 12月22日 09:05 开始");
    expect(serverLineText(line("next-at", `next at ${at}`, { at }), { language: "en", zone: "UTC" })).toBe(`next at ${at}`);
    expect(serverLineText(line("skipped-times-next-at", `skipped 2 times, next at ${at}`, { times: 2, at }), { language: "zh-Hans", zone: "UTC" })).toBe(
      "跳过 2 次，下一次：12月22日 09:05",
    );
  });
});
