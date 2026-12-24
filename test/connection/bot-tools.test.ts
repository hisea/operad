/** A bot's session: the tools it is given, what it opens, what it is told, and how its credential lives and ends. */

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  clearBotCredentials,
  createSessionToken,
  issueBotTools,
  listSessionTokens,
  openBotFeeds,
  revokeBotTokens,
  verifySessionToken,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot, waitUntil } from "../support.ts";
import { httpFixture } from "./http-support.ts";
import { fixture, listen, ok, post, refused, type Fixture, chatTexts } from "./support.ts";

afterAll(cleanupTempRoots);

const BOT_TOOLS = [
  "add_knowledge_note",
  "add_project",
  "change_schedule",
  "close_task",
  "doctor",
  "list_inbox",
  "list_projects",
  "list_scheduled",
  "list_tasks",
  "open_task",
  "pause_scheduled",
  "propose_mcp_server",
  "propose_memory_change",
  "propose_settings_change",
  "propose_skill_change",
  "queue_status",
  "read_manual",
  "read_memory_file",
  "read_memory_result",
  "read_project_settings",
  "read_task",
  "remove_project",
  "rename_task",
  "reply_to_task",
  "resume_scheduled",
  "run_scheduled_now",
  "search_manual",
  "search_memory",
  "today",
  "write_memory",
];

function botToken(f: Fixture, bot = "ada"): string {
  return createSessionToken(f.store, { session: `bot:${bot}`, projects: [], bot }).token;
}

async function toolNames(f: Fixture, token: string): Promise<string[]> {
  const response = await post(f.server.url, token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  const body = (await response.json()) as { result: { tools: { name: string }[] } };
  return body.result.tools.map((tool) => tool.name).sort();
}

describe("the tools of a bot's session", () => {
  test("are exactly these: the ones that read and open tasks, talk to them, close them and keep their schedules, the five that search its own memory and propose changes to it and a tool server of another maker, the two that read and write its own memory when the person says so, the two that add and remove projects, the two that read a project's settings and propose a change to them, and the two that read the user manual", async () => {
    const f = await fixture();
    expect(await toolNames(f, botToken(f))).toEqual(BOT_TOOLS);
    await f.stop();
  });

  test("never include the person's: a call to one is refused by name, whatever the session says", async () => {
    const f = await fixture();
    const token = botToken(f);
    for (const name of [
      "accept_task",
      "dismiss_findings",
      "answer_question",
      "open_review",
      "report_on_task",
      "move_task_to_front",
      "run_checks_again",
    ]) {
      const response = await post(f.server.url, token, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: {} },
      });
      const body = (await response.json()) as { error?: { message: string } };
      expect(body.error?.message, name).toBe(`unknown tool "${name}"`);
    }
    await f.stop();
  });

  test("do not come to a session that names itself a bot's chat: the token's own record decides", async () => {
    const f = await fixture();
    const named = createSessionToken(f.store, { session: "bot-ada", projects: ["alpha"] }).token;
    expect(await toolNames(f, named)).toContain("accept_task");
    expect(await toolNames(f, named)).toContain("propose_settings_change");
    const real = botToken(f);
    expect(await toolNames(f, real)).not.toContain("accept_task");
    await f.stop();
  });

  test("see every project, though the token names none", async () => {
    const f = await fixture();
    const projects = await ok(f, "list_projects", {}, botToken(f));
    expect((projects.projects as { project: string }[]).map((item) => item.project)).toEqual(["alpha", "beta"]);
    await f.stop();
  });

  test("tell a bot that what happens to its tasks comes to its chat", async () => {
    const f = await fixture();
    const response = await post(f.server.url, botToken(f), { jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    const body = (await response.json()) as { result: { instructions: string } };
    expect(body.result.instructions).toContain("arrives as a message in this chat");
    expect(body.result.instructions).not.toContain("<channel>");
    await f.stop();
  });
});

describe("a task a bot opens", () => {
  test("starts with no step of approval, under its project's rules, and the bot is its opener", async () => {
    const f = await fixture();
    const token = botToken(f);
    const receipt = await ok(f, "open_task", { project: "beta", title: "look", text: "look at it" }, token);
    const task = f.beta.tasks.get(String(receipt.task));
    expect(task?.state).toBe("working");
    expect(task?.opener).toEqual({ type: "session", id: "bot:ada" });
    const read = await ok(f, "read_task", { task: receipt.task }, token);
    expect(read.opened_by_you).toBe(true);
    await f.stop();
  });

  test("keeps its project's rules: done by checks alone is refused where the project waits for acceptance, and nothing the bot has accepts it", async () => {
    const f = await fixture();
    const token = botToken(f);
    expect(await refused(f, "open_task", { project: "alpha", title: "x", text: "x", done: "checks" }, token)).toContain(
      "done",
    );
    const receipt = await ok(f, "open_task", { project: "alpha", title: "y", text: "y" }, token);
    const id = String(receipt.task);
    f.alpha.tasks.finishWork(id);
    f.alpha.tasks.checkPassed(id);
    expect(f.alpha.tasks.get(id)?.state).toBe("pending");
    const inbox = await ok(f, "list_inbox", {}, token);
    expect(inbox.inbox).toEqual([expect.objectContaining({ task: id, waits_for: "person" })]);
    await f.stop();
  });

  test("can be read, answered, renamed and closed by the bot in a later session, which has the same id", async () => {
    const f = await fixture();
    const first = botToken(f);
    const id = String((await ok(f, "open_task", { project: "alpha", title: "one", text: "x" }, first)).task);
    // The first session ended; the next gets a new token and the same session id.
    revokeBotTokens(f.store);
    const second = botToken(f);
    expect((await ok(f, "read_task", { task: id }, second)).opened_by_you).toBe(true);
    expect(await ok(f, "rename_task", { task: id, title: "two" }, second)).toEqual({ task: id, title: "two" });
    expect((await ok(f, "reply_to_task", { task: id, text: "more" }, second)).task).toBe(id);
    expect(await ok(f, "close_task", { task: id }, second)).toMatchObject({ task: id, state: "closed" });
    await f.stop();
  });
});

describe("what happens to a bot's tasks", () => {
  test("reaches its chat as messages from the server, as it reaches a lead", async () => {
    const f = await fixture();
    f.chats.open({ id: "bot-ada", agent: "fake", folder: f.root });
    const feeds = openBotFeeds({ store: f.store, chats: f.chats, served: f.served, log: (line) => f.logged.push(line) });
    const id = String((await ok(f, "open_task", { project: "alpha", title: "one", text: "x" }, botToken(f))).task);
    f.alpha.tasks.finishWork(id);
    f.alpha.tasks.checkPassed(id);
    await chatTexts(f, "bot-ada", 1);
    const message = (await f.chats.get("bot-ada"))?.messages[0];
    expect(message?.sender).toEqual({ type: "server" });
    expect(message?.text).toContain(`${id} "one" is pending`);
    // The bot answers it in a session of its own.
    await waitUntil(() => f.adapter.sessions.length > 0);
    feeds.close();
    await f.stop();
  });

  test("is not also sent down the bot's own event stream: nothing in its session reads a channel", async () => {
    const f = await fixture();
    f.chats.open({ id: "bot-ada", agent: "fake", folder: f.root });
    const feeds = openBotFeeds({ store: f.store, chats: f.chats, served: f.served, log: (line) => f.logged.push(line) });
    const token = botToken(f);
    const stream = await listen(f, token);
    const id = String((await ok(f, "open_task", { project: "alpha", title: "one", text: "x" }, token)).task);
    f.alpha.tasks.finishWork(id);
    f.alpha.tasks.checkPassed(id);
    await chatTexts(f, "bot-ada", 1);
    // The stream was open first, so a message it would carry is already in it; ending the token ends the stream.
    revokeBotTokens(f.store);
    expect(await stream.next()).toBeUndefined();
    feeds.close();
    await f.stop();
  });

  test("is told once: a feed opened again after a restart repeats nothing", async () => {
    const f = await fixture();
    f.chats.open({ id: "bot-ada", agent: "fake", folder: f.root });
    const first = openBotFeeds({ store: f.store, chats: f.chats, served: f.served, log: (line) => f.logged.push(line) });
    const id = String((await ok(f, "open_task", { project: "alpha", title: "one", text: "x" }, botToken(f))).task);
    f.alpha.tasks.finishWork(id);
    f.alpha.tasks.checkPassed(id);
    await chatTexts(f, "bot-ada", 1);
    first.close();
    const again = openBotFeeds({ store: f.store, chats: f.chats, served: f.served, log: (line) => f.logged.push(line) });
    f.alpha.tasks.close(id);
    await chatTexts(f, "bot-ada", 2);
    const texts = (await f.chats.get("bot-ada"))?.messages.map((message) => message.text) ?? [];
    expect(texts.filter((text) => text.includes("is pending"))).toHaveLength(1);
    expect(texts.some((text) => text.includes("is closed"))).toBe(true);
    again.close();
    await f.stop();
  });

  test("does not reach a lead's session, nor another bot's chat", async () => {
    const f = await fixture();
    f.chats.open({ id: "bot-ada", agent: "fake", folder: f.root });
    f.chats.open({ id: "bot-bob", agent: "fake", folder: f.root });
    const feeds = openBotFeeds({ store: f.store, chats: f.chats, served: f.served, log: (line) => f.logged.push(line) });
    const mine = f.alpha.openTask({
      owner: { type: "project", id: "alpha" },
      opener: { type: "session", id: "lead" },
      message: "a lead's",
    });
    f.alpha.tasks.startQueued(undefined, { owner: { type: "project", id: "alpha" }, prepare: false });
    const bobs = String((await ok(f, "open_task", { project: "beta", title: "bob's", text: "x" }, botToken(f, "bob"))).task);
    f.alpha.tasks.finishWork(mine.id);
    f.alpha.tasks.checkPassed(mine.id);
    f.beta.tasks.finishWork(bobs);
    f.beta.tasks.checkPassed(bobs);
    await chatTexts(f, "bot-bob", 1);
    expect((await f.chats.get("bot-ada"))?.messages).toEqual([]);
    expect((await f.chats.get("bot-bob"))?.messages[0]?.text).toContain(bobs);
    feeds.close();
    await f.stop();
  });
});

describe("the credential of a bot's session", () => {
  async function issued() {
    const root = await tempRoot();
    const f = await fixture();
    const directory = join(root, "credentials");
    const options = { store: f.store, url: () => f.server.url, directory, bridge: { command: "operad-bridge", args: [] } };
    return { f, options, directory };
  }

  test("is a token bound to the bot, kept in a file only its owner reads, and in no argument", async () => {
    const { f, options, directory } = await issued();
    const tools = issueBotTools(options, "ada");
    if (tools === undefined) throw new Error("no tools");
    const [file] = readdirSync(directory);
    const path = join(directory, file ?? "");
    const token = readFileSync(path, "utf8");
    expect(verifySessionToken(f.store, token)).toMatchObject({ session: "bot:ada", bot: "ada", projects: [] });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(tools.operad.args).toEqual(["mcp", "--url", f.server.url, "--token-file", path]);
    // The tools the agent lets pass as the server's own are the ones the server offers this bot.
    expect([...tools.operad.tools].sort()).toEqual(BOT_TOOLS);
    expect(JSON.stringify(tools.operad)).not.toContain(token);
    await f.stop();
  });

  test("reaches the server through the real bridge: its tools list and a task opens, with the credential only in the file", async () => {
    const root = await tempRoot();
    const f = await fixture();
    const directory = join(root, "credentials");
    const tools = issueBotTools({ store: f.store, url: () => f.server.url, directory }, "ada");
    if (tools === undefined) throw new Error("no tools");
    const [file] = readdirSync(directory);
    const token = readFileSync(join(directory, file ?? ""), "utf8");
    const child = Bun.spawn([tools.operad.command, ...tools.operad.args], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { PATH: process.env["PATH"] ?? "" },
    });
    const reader = child.stdout.getReader();
    let buffer = "";
    type Answer = { id?: number; result?: { tools?: { name: string }[]; structuredContent?: { task?: string } } };
    const answer = async (id: number): Promise<Answer> => {
      for (;;) {
        const at = buffer.indexOf("\n");
        if (at >= 0) {
          const line = buffer.slice(0, at);
          buffer = buffer.slice(at + 1);
          const message = JSON.parse(line) as Answer;
          if (message.id === id) return message;
          continue;
        }
        const chunk = await reader.read();
        if (chunk.done) throw new Error("the bridge ended");
        buffer += new TextDecoder().decode(chunk.value);
      }
    };
    const send = (message: unknown): void => {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    };
    send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(((await answer(1)).result?.tools ?? []).map((tool) => tool.name).sort()).toEqual(BOT_TOOLS);
    send({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "open_task", arguments: { project: "beta", title: "via bridge", text: "x" } },
    });
    const opened = (await answer(2)).result?.structuredContent?.task;
    expect(f.beta.tasks.get(String(opened))?.opener).toEqual({ type: "session", id: "bot:ada" });
    child.kill();
    await child.exited;
    expect(tools.operad.args.join(" ")).not.toContain(token);
    await f.stop();
  });

  test("ends with the session: the token stops working and the file is gone", async () => {
    const { f, options, directory } = await issued();
    const tools = issueBotTools(options, "ada");
    const [file] = readdirSync(directory);
    const token = readFileSync(join(directory, file ?? ""), "utf8");
    tools?.end();
    expect(verifySessionToken(f.store, token)).toBeUndefined();
    expect(readdirSync(directory)).toEqual([]);
    await f.stop();
  });

  test("an older session's end leaves the newer session's credential alone", async () => {
    const { f, options, directory } = await issued();
    const older = issueBotTools(options, "ada");
    const newer = issueBotTools(options, "ada");
    older?.end();
    const files = readdirSync(directory);
    expect(files).toHaveLength(1);
    const token = readFileSync(join(directory, files[0] ?? ""), "utf8");
    expect(verifySessionToken(f.store, token)?.bot).toBe("ada");
    newer?.end();
    expect(existsSync(join(directory, files[0] ?? ""))).toBe(false);
    await f.stop();
  });

  test("lists the two settings tools for a session of the bot's chat and not for one of its tasks", async () => {
    const { f, options } = await issued();
    for (const [chat, listed] of [[undefined, true], ["261219-abcd", false]] as const) {
      const tools = issueBotTools(options, "ada", chat);
      for (const name of ["read_project_settings", "propose_settings_change"]) {
        expect(tools?.operad.tools?.includes(name), `${chat} ${name}`).toBe(listed);
      }
      tools?.end();
    }
    await f.stop();
  });

  test("is not made while the server does not listen", async () => {
    const { f, options, directory } = await issued();
    expect(issueBotTools({ ...options, url: () => undefined }, "ada")).toBeUndefined();
    expect(existsSync(directory)).toBe(false);
    expect(listSessionTokens(f.store).filter((grant) => grant.bot !== undefined)).toEqual([]);
    await f.stop();
  });

  test("an earlier server's tokens and files end when the server starts", async () => {
    const { f, options, directory } = await issued();
    issueBotTools(options, "ada");
    const lead = createSessionToken(f.store, { session: "lead-2", projects: ["alpha"] }).token;
    revokeBotTokens(f.store);
    clearBotCredentials(directory);
    expect(listSessionTokens(f.store).map((grant) => grant.session).sort()).toEqual(["lead", "lead-2"]);
    expect(readdirSync(directory)).toEqual([]);
    expect(verifySessionToken(f.store, lead)?.session).toBe("lead-2");
    await f.stop();
  });

  test("a bot's token names the bot and no project; any other token names a project", async () => {
    const f = await fixture();
    expect(() => createSessionToken(f.store, { session: "bot:x", projects: ["alpha"], bot: "x" })).toThrow("no project");
    expect(() => createSessionToken(f.store, { session: "bot:x", projects: [], bot: " " })).toThrow("the bot");
    expect(() => createSessionToken(f.store, { session: "other", projects: [] })).toThrow("at least one project");
    await f.stop();
  });

  test("is listed and can be revoked from the apps as a task's is: revoking ends its access at once", async () => {
    const f = await httpFixture();
    const token = createSessionToken(f.store, { session: "bot:ada", projects: [], bot: "ada" }).token;
    const tools = async (): Promise<Response> => post(f.server.url, token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    const listed = (await f.api.listSessionTokens()).sessions;
    expect(listed.map((item) => item.name).sort()).toEqual(["bot:ada", "lead"]);
    expect(listed.find((item) => item.name === "bot:ada")?.projects).toEqual([]);
    expect((await tools()).status).toBe(200);
    expect((await f.api.revokeSessionToken("bot:ada")).name).toBe("bot:ada");
    expect((await tools()).status).toBe(401);
    expect(verifySessionToken(f.store, token)).toBeUndefined();
    expect((await f.api.listSessionTokens()).sessions.map((item) => item.name)).toEqual(["lead"]);
    await f.stop();
  });
});
