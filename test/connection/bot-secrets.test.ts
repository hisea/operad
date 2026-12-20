/** A secret of a bot's tool server on every way a session reaches operad: by what it emits, and by operad's own tools. */

import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  createBot,
  findBot,
  saveBot,
  createSessionToken,
  openBotMcp,
  removeBot,
  writeMcpSecrets,
  type BotMcp,
  type Store,
} from "../../src/index.ts";
import { tellBot } from "../../src/connection/bot-feed.ts";
import { cleanupTempRoots, waitUntil } from "../support.ts";
import { fixture, ok } from "./support.ts";

afterAll(cleanupTempRoots);

const SECRET = "s3cret-value-9f2c";

async function world(secretOnFile = true, sessions = 1) {
  let botMcp: BotMcp | undefined;
  let storeRef: Store | undefined;
  const f = await fixture({
    secretsFor: (chat) => botMcp?.secretsFor(chat) ?? [],
    // As the runner does: a chat has a bot only while the bot is there.
    botOf: (chat) => {
      const id = botMcp?.botOf(chat);
      return id !== undefined && storeRef !== undefined && findBot(storeRef, id) !== undefined ? id : undefined;
    },
    sessions,
    secretsOfGrant: (grant) => botMcp?.secretsOfGrant(grant) ?? [],
  });
  storeRef = f.store;
  const home = join(f.root, "bot-home");
  createBot({ store: f.store, home }, { name: "ada", agent: "fake" });
  if (secretOnFile) await writeMcpSecrets(home, "ada", { files: { API_KEY: SECRET } });
  botMcp = openBotMcp({
    store: f.store,
    chats: f.chats,
    home,
    log: (line) => f.logged.push(line),
    probe: () => Promise.resolve({ ok: false, reason: "not looked at" }),
    addServer: () => Promise.resolve(),
  });
  // The bot's own chat has had no session.
  f.chats.open({ id: "bot-ada", agent: "fake", folder: join(f.root, "ada") });
  const token = createSessionToken(f.store, { session: "bot:ada", projects: [], bot: "ada" }).token;
  const sent: string[] = [];
  f.chats.watchOutput("bot-ada", (output) => sent.push(JSON.stringify(output)));
  f.chats.watchItems("bot-ada", (item) => sent.push(JSON.stringify(item)));
  const everything = async (): Promise<string> =>
    JSON.stringify(f.store.readSync({})) + JSON.stringify(await f.chats.get("bot-ada")) + sent.join("\n") + f.logged.join("\n");
  return { f, home, token, botMcp, everything };
}

describe("what a session says through operad's own tools", () => {
  test("has the secret of its bot masked in every text of every call, before the tool runs", async () => {
    const { f, token, everything } = await world();
    const opened = await ok(f, "open_task", { project: "alpha", title: `title ${SECRET}`, text: `do it with ${SECRET}` }, token);
    const id = String(opened.task);
    await ok(f, "rename_task", { task: id, title: `renamed ${SECRET}` }, token);
    await ok(f, "reply_to_task", { task: id, text: `a message with ${SECRET}` }, token);
    await ok(
      f,
      "propose_mcp_server",
      { name: "notes", command: "npx", args: ["-y", "notes@2.0.1"], reason: `to use ${SECRET}` },
      token,
    );
    const said = await everything();
    expect(said).not.toContain(SECRET);
    expect(said).toContain("renamed ***");
    expect(f.home.get(id)?.title).toBe("renamed ***");
    await f.stop();
  });

  test("masks the arguments of a tool nobody thought of: the mask is where the call arrives", async () => {
    const { f, token } = await world();
    const answer = await ok(f, "search_memory", { query: `find ${SECRET}` }, token).catch((error: unknown) => String(error));
    expect(JSON.stringify(answer)).not.toContain(SECRET);
    await f.stop();
  });

  test("finds the bot through the task a session works on, when its grant names no bot", async () => {
    const { f, token } = await world();
    const task = String((await ok(f, "open_task", { title: "owned", text: "x" }, token)).task);
    const working = createSessionToken(f.store, { session: task, projects: ["alpha"] }).token;
    const opened = await ok(f, "open_task", { project: "alpha", title: `by task ${SECRET}`, text: "x" }, working);
    expect(f.alpha.tasks.get(String(opened.task))?.title).toBe("by task ***");
    await f.stop();
  });

  test("masks nothing for a session of no bot, and a value removed from the file stops being masked", async () => {
    const { f, home, token } = await world();
    const lead = await ok(f, "open_task", { project: "alpha", title: `lead ${SECRET}`, text: "x" });
    expect(f.alpha.tasks.get(String(lead.task))?.title).toBe(`lead ${SECRET}`);
    await writeMcpSecrets(home, "ada", {});
    const later = await ok(f, "open_task", { project: "alpha", title: `later ${SECRET}`, text: "x" }, token);
    expect(f.home.get(String(later.task))?.title).toBe(`later ${SECRET}`);
    await f.stop();
  });
});

describe("what a task of a bot writes to the bot's chat", () => {
  test("is masked while the bot's own chat has had no session, and so is the log line of a reply that fails", async () => {
    const { f, everything } = await world();
    Object.assign(f.adapter, { start: () => Promise.reject(new Error(`could not start with ${SECRET}`)) });
    await tellBot(f.chats, "ada", `The task asks: use ${SECRET}?`, (line: string) => f.logged.push(line), "task t1");
    // The failed reply is logged once its round has ended.
    await waitUntil(() => f.logged.some((line) => line.includes("failed")));
    expect(f.logged.some((line) => line.includes("the reply to task t1 failed: could not start with ***"))).toBe(true);
    const messages = (await f.chats.messages("bot-ada")).map((message) => message.text).join("\n");
    expect(messages).toContain("The task asks: use ***?");
    expect(await everything()).not.toContain(SECRET);
    await f.stop();
  });
});

describe("the reason a server gives for being off", () => {
  test("loses the secrets of every server of the bot, and is cut short", async () => {
    const { f, home } = await world();
    const other = "other-secret-77aa";
    await writeMcpSecrets(home, "ada", { files: { API_KEY: SECRET }, other: { TOKEN: other } });
    const bot = findBot(f.store, "ada");
    if (bot === undefined) throw new Error("no bot");
    saveBot(
      { store: f.store, home },
      {
        id: "ada",
        name: "ada",
        agent: "claude",
        folder: bot.folder,
        mcpServers: [
          { name: "files", command: "node", args: ["a.js"], envNames: ["API_KEY"] },
          { name: "other", command: "node", args: ["b.js"], envNames: ["TOKEN"] },
        ],
      },
    );
    const looking = openBotMcp({
      store: f.store,
      chats: f.chats,
      home,
      log: () => undefined,
      probe: (spec) =>
        Promise.resolve({ ok: false, reason: spec.args.includes("a.js") ? `it said ${other} ${"x".repeat(500)}` : "no" }),
      addServer: () => Promise.resolve(),
    });
    const mcp = await looking.forChat("bot-ada", "claude");
    const line = mcp?.lines.find((one) => one.includes('"files"')) ?? "";
    expect(line).toContain("it said ***");
    expect(line).not.toContain(other);
    expect(line.length).toBeLessThan(260);
    await f.stop();
  });
});

describe("a value taken away or changed while a session runs", () => {
  for (const [what, after] of [
    ["removed", {}],
    ["changed", { files: { API_KEY: "a-new-value-31ce" } }],
  ] as const) {
    test(`is still masked in what the session says through the tools until it ends, then no longer kept: ${what}`, async () => {
      const { f, home, token } = await world();
      const sending = f.chats.sendMessage("bot-ada", { text: "go" });
      await waitUntil(() => f.adapter.lastSession !== undefined);
      await writeMcpSecrets(home, "ada", after);
      const during = await ok(f, "open_task", { title: `during ${SECRET}`, text: "x" }, token);
      expect(f.home.get(String(during.task))?.title).toBe("during ***");
      expect(JSON.stringify(f.store.readSync({}))).not.toContain(SECRET);
      f.adapter.lastSession?.end("done");
      await sending;
      expect(f.chats.valuesToMask("bot-ada")).not.toContain(SECRET);
      const later = await ok(f, "open_task", { title: `later ${SECRET}`, text: "x" }, token);
      expect(f.home.get(String(later.task))?.title).toBe(`later ${SECRET}`);
      await f.stop();
    });
  }

  test("a session that ends by a failure no longer keeps it either", async () => {
    const { f } = await world();
    const sending = f.chats.sendMessage("bot-ada", { text: "go" });
    await waitUntil(() => f.adapter.lastSession !== undefined);
    expect(f.chats.valuesToMask("bot-ada")).toContain(SECRET);
    f.adapter.lastSession?.end("failed", { message: "broke" });
    await sending.catch(() => undefined);
    await writeMcpSecrets(join(f.root, "bot-home"), "ada", {});
    expect(f.chats.valuesToMask("bot-ada")).not.toContain(SECRET);
    await f.stop();
  });
});

describe("two sessions of one bot at once", () => {
  for (const [what, after] of [
    ["removed", {}],
    ["changed", { files: { API_KEY: "a-new-value-31ce" } }],
  ] as const) {
    test(`each keeps what it started with for the bot: the old value stays masked until both have ended: ${what}`, async () => {
      const { f, home, token } = await world(true, 2);
      // The first session is the bot's own chat, the other one a task the bot owns.
      const task = String((await ok(f, "open_task", { title: "owned", text: "x" }, token)).task);
      f.chats.open({ id: task, agent: "fake", folder: join(f.root, "ada") });
      const first = f.chats.sendMessage("bot-ada", { text: "go" });
      const second = f.chats.sendMessage(task, { text: "go" });
      await waitUntil(() => f.adapter.sessions.length === 2);
      const [one, two] = f.adapter.sessions;
      if (one === undefined || two === undefined) throw new Error("no sessions");
      await writeMcpSecrets(home, "ada", after);
      // The first ends in any way; the other one still has the old value masked, in its tool calls and its text.
      one.end("failed", { message: "broke" });
      await first.catch(() => undefined);
      const call = await ok(f, "open_task", { title: `by the other ${SECRET}`, text: "x" }, token);
      expect(f.home.get(String(call.task))?.title).toBe("by the other ***");
      expect(f.chats.valuesToMask(task)).toContain(SECRET);
      two.text(`it says ${SECRET.slice(0, 8)}`);
      two.text(`${SECRET.slice(8)} and more text to push it out`);
      two.end("done", { sessionId: "s2" });
      await second;
      expect(JSON.stringify(f.store.readSync({}))).not.toContain(SECRET);
      expect(JSON.stringify(await f.chats.get(task))).not.toContain(SECRET);
      // Both have ended: the old value is let go.
      expect(f.chats.valuesToMask("bot-ada")).not.toContain(SECRET);
      expect(f.chats.valuesToMask(task)).not.toContain(SECRET);
      await f.stop();
    });
  }
});

describe("a bot taken out while its sessions run", () => {
  test("their values stay masked under the key they started with, and are let go when they end", async () => {
    const { f, home, token } = await world(true, 2);
    const task = String((await ok(f, "open_task", { title: "owned", text: "x" }, token)).task);
    f.chats.open({ id: task, agent: "fake", folder: join(f.root, "ada") });
    const first = f.chats.sendMessage("bot-ada", { text: "go" });
    const second = f.chats.sendMessage(task, { text: "go" });
    await waitUntil(() => f.adapter.sessions.length === 2);
    const [one, two] = f.adapter.sessions;
    if (one === undefined || two === undefined) throw new Error("no sessions");
    removeBot(f.store, "ada");
    await writeMcpSecrets(home, "ada", {});
    // The bot is gone, so a chat has no bot now: the part of each running session is still found and let go.
    expect(f.chats.valuesToMask(task)).toContain(SECRET);
    expect(f.chats.valuesToMask("bot-ada")).toContain(SECRET);
    one.end("done", { sessionId: "s1" });
    await first;
    expect(f.chats.valuesToMask(task)).toContain(SECRET);
    two.text(`it says ${SECRET.slice(0, 8)}`);
    two.text(`${SECRET.slice(8)} and more text to push it out`);
    two.end("done", { sessionId: "s2" });
    await second;
    expect(JSON.stringify(f.store.readSync({}))).not.toContain(SECRET);
    expect(f.chats.valuesToMask(task)).not.toContain(SECRET);
    expect(f.chats.valuesToMask("bot-ada")).not.toContain(SECRET);
    await f.stop();
  });
});
