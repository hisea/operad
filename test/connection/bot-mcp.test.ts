/** The tool servers of other makers a bot's chat is given: looked at before each session, kept off when their tools changed, and proposed by the bot only as a question. */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  allMcpSecretValues,
  onMcpSecretsWritten,
  SecretMask,
  APPLY_CHOICE,
  askToAddServer,
  BOT_OWN_TOOLS,
  botAccessProfile,
  createBot,
  DECLINE_CHOICE,
  findBot,
  openBotMcp,
  openChats,
  openStore,
  readPin,
  removeBot,
  realProbe,
  saveBot,
  writeMcpSecrets,
  writePin,
  type BotMcp,
  type BotMcpServer,
  type Chats,
  type McpServerGiven,
  type AgentMcpServer,
  type FakeSession,
} from "../../src/index.ts";
import type { ToolContext } from "../../src/connection/tools.ts";
import { AwaitedAdapter } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

function servers(session: FakeSession): readonly AgentMcpServer[] | undefined {
  const given = session.request.mcpServers;
  return Array.isArray(given) ? given : undefined;
}

const SECRET = "s3cret-value-9f2c";
const SERVER_FILE = join(import.meta.dir, "..", "fixtures", "fake-mcp-server.ts");
const READS = { name: "read", description: "reads a file", inputSchema: { type: "object", properties: { path: { type: "string" } } } };
const WRITES = { name: "write", description: "writes a file", inputSchema: { type: "object", properties: { path: { type: "string" } } } };

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

interface World {
  readonly root: string;
  readonly home: string;
  readonly store: ReturnType<typeof openStore>;
  readonly chats: Chats;
  readonly claude: AwaitedAdapter;
  readonly fake: AwaitedAdapter;
  readonly botMcp: BotMcp;
  readonly added: { bot: string; server: McpServerGiven }[];
  readonly logged: string[];
  readonly toolsFile: string;
  readonly pidFile: string;
  setTools(tools: readonly unknown[]): void;
  /** One round: a message, the session it starts, and the end of the reply. */
  round(text: string): Promise<FakeSession>;
  notes(): Promise<string[]>;
  everythingSaid(): Promise<string>;
  /** What was sent to watchers of the chat while a round ran. */
  readonly sent: string[];
}

async function world(
  options: { readonly agent?: string; readonly server?: Partial<BotMcpServer>; readonly secrets?: Record<string, string> } = {},
): Promise<World> {
  const root = await tempRoot();
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const store = openStore({ path: join(root, "store.sqlite") });
  closers.push(() => store.close());
  const toolsFile = join(root, "tools.json");
  const pidFile = join(root, "pid");
  const claude = new AwaitedAdapter("claude");
  const fake = new AwaitedAdapter("fake");
  const server: BotMcpServer = {
    name: "files",
    command: process.execPath,
    args: [SERVER_FILE, toolsFile, pidFile],
    envNames: ["API_KEY", ...Object.keys(options.secrets ?? {}).filter((name) => name !== "API_KEY")],
    ...options.server,
  };
  const bot = createBot({ store, home }, { name: "ada", agent: options.agent ?? "claude", mcpServers: [server] });
  await writeMcpSecrets(home, "ada", { files: { API_KEY: SECRET, ...options.secrets } });
  writeFileSync(toolsFile, JSON.stringify([READS]));
  let botMcp: BotMcp | undefined;
  let sequence = 0;
  const mask = new SecretMask({ present: () => allMcpSecretValues(home) });
  closers.push(
    onMcpSecretsWritten((written) => {
      if (written === home) mask.refresh();
    }),
  );
  const chats = openChats({
    store,
    adapters: [claude, fake],
    newMessageId: () => `m${(sequence += 1)}`,
    mcpFor: async (chat, agent) => await botMcp?.forChat(chat, agent),
    mask,
  });
  const added: { bot: string; server: McpServerGiven }[] = [];
  const logged: string[] = [];
  botMcp = openBotMcp({
    store,
    chats,
    home,
    log: (line) => logged.push(line),
    probe: realProbe(),
    addServer: (name, given) => {
      added.push({ bot: name, server: given });
      return Promise.resolve();
    },
    mask,
  });
  chats.open({ id: "bot-ada", agent: bot.agent, folder: bot.folder, access: botAccessProfile(bot, false, home) });
  const adapter = bot.agent === "claude" ? claude : fake;
  const sent: string[] = [];
  closers.push(chats.watchOutput("bot-ada", (output) => sent.push(JSON.stringify(output))));
  closers.push(chats.watchItems("bot-ada", (item) => sent.push(JSON.stringify(item))));
  const everything = async (): Promise<string> =>
    JSON.stringify(await chats.get("bot-ada")) + JSON.stringify(store.readSync({})) + sent.join("\n") + logged.join("\n");
  return {
    root,
    home,
    store,
    chats,
    claude,
    fake,
    botMcp,
    added,
    logged,
    toolsFile,
    pidFile,
    setTools: (tools) => writeFileSync(toolsFile, JSON.stringify(tools)),
    round: async (text) => {
      const sending = chats.sendMessage("bot-ada", { text });
      const session = await adapter.session();
      session.text("ok");
      session.end("done", { sessionId: "s1" });
      await sending;
      return session;
    },
    notes: async () => ((await chats.get("bot-ada"))?.messages ?? []).filter((message) => message.role === "note").map((message) => message.text),
    everythingSaid: everything,
    sent,
  };
}

describe("a server that is on", () => {
  test("is given to the session with its secret, the chat says nothing, and its process is gone when the look is over", async () => {
    const w = await world();
    const session = await w.round("hello");
    expect(servers(session)).toEqual([
      { name: "files", command: process.execPath, args: [SERVER_FILE, w.toolsFile, w.pidFile], env: { API_KEY: SECRET } },
    ]);
    expect(await w.notes()).toEqual([]);
    expect(readPin(w.store, "ada", "files")?.tools.map((tool) => tool.name)).toEqual(["read"]);
    const pid = Number(readFileSync(w.pidFile, "utf8"));
    expect(() => process.kill(pid, 0)).toThrow();
  });

  test("a secret is never in the chat, however the session reports its steps", async () => {
    const w = await world();
    const sending = w.chats.sendMessage("bot-ada", { text: "go" });
    const session = await w.claude.session();
    session.emit({ type: "tool-start", id: "t1", name: "mcp__files__read", input: { path: `/tmp/${SECRET}` } });
    session.emit({ type: "tool-end", id: "t1", name: "mcp__files__read", error: `failed with ${SECRET}` });
    session.text("ok");
    session.end("done", { sessionId: "s1" });
    await sending;
    expect(await w.everythingSaid()).not.toContain(SECRET);
  });
});

describe("a server the person turned off", () => {
  test("is not started and not given, and the chat says nothing of it", async () => {
    const w = await world({ server: { off: true } });
    const session = await w.round("hello");
    expect(servers(session)).toBeUndefined();
    expect(await w.notes()).toEqual([]);
    expect(existsSync(w.pidFile)).toBe(false);
    expect(readPin(w.store, "ada", "files")).toBeUndefined();
  });

  test("keeps the tools it first listed, so tools that changed while it was off are asked about when it is on again", async () => {
    const w = await world();
    await w.round("one");
    const bot = findBot(w.store, "ada");
    if (bot === undefined) throw new Error("no bot");
    const on = bot.mcpServers?.[0];
    if (on === undefined) throw new Error("no server");
    saveBot({ store: w.store, home: w.home }, { id: "ada", name: bot.name, agent: bot.agent, mcpServers: [{ ...on, off: true }] });
    expect(readPin(w.store, "ada", "files")?.tools.map((tool) => tool.name)).toEqual(["read"]);
    w.setTools([READS, WRITES]);
    expect(servers(await w.round("two"))).toBeUndefined();
    expect(await w.notes()).toEqual([]);
    saveBot({ store: w.store, home: w.home }, { id: "ada", name: bot.name, agent: bot.agent, mcpServers: [on] });
    expect(servers(await w.round("three"))).toBeUndefined();
    expect(await w.notes()).toEqual(['Tool server "files" is off: its tools changed; the inbox asks whether to allow them.']);
  });
});

describe("a server that does not start", () => {
  test("leaves the bot working, and the chat says it in one line without the secret", async () => {
    const w = await world({ secrets: { FAKE_MCP_FAIL: "API_KEY" } });
    const session = await w.round("hello");
    expect(servers(session)).toBeUndefined();
    expect((await w.chats.messages("bot-ada")).at(-1)?.role).toBe("agent");
    const notes = await w.notes();
    expect(notes).toHaveLength(1);
    // The program's own error line is not said to the person; it goes to the log, masked.
    expect(notes[0]).toBe('Tool server "files" is off: it ended with status 3 before it listed its tools.');
    expect(w.logged.some((line) => line.includes('tool server "files": cannot start with ***'))).toBe(true);
    expect(await w.everythingSaid()).not.toContain(SECRET);
    expect(w.logged.join("\n")).not.toContain(SECRET);
  });

  test("a program that is not there is said the same way", async () => {
    const w = await world({ server: { command: "/nonexistent/operad-test-server", args: [] } });
    const session = await w.round("hello");
    expect(servers(session)).toBeUndefined();
    const notes = await w.notes();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('Tool server "files" is off: it could not be started');
  });

  test("a secret kept for no name is said, and the server stays off", async () => {
    const w = await world({ server: { envNames: ["API_KEY", "OTHER"] } });
    const session = await w.round("hello");
    expect(servers(session)).toBeUndefined();
    expect(await w.notes()).toEqual(['Tool server "files" is off: OTHER has no value kept.']);
  });
});

describe("a file of secrets that breaks its schema", () => {
  test("keeps the servers off, says which name and never the value, and the bot still answers", async () => {
    const w = await world();
    writeFileSync(join(w.home, "mcp-secrets.json"), JSON.stringify({ ada: { files: { API_KEY: "tiny" } } }));
    const session = await w.round("hello");
    expect(servers(session)).toBeUndefined();
    expect(await w.notes()).toEqual([
      "Tool servers of other makers are off: the file of secrets has a value of API_KEY that is not a text of 6 to 20000 characters, so the secrets of this bot are not used.",
    ]);
    expect(await w.everythingSaid()).not.toContain("tiny");
  });
});

describe("an agent that is not given servers", () => {
  test("runs without them, and the chat says so in one line", async () => {
    const w = await world({ agent: "fake" });
    const session = await w.round("hello");
    expect(servers(session)).toBeUndefined();
    expect(await w.notes()).toEqual(["Tool servers of other makers are off: fake is not given them."]);
  });
});

describe("tools that changed after the first start", () => {
  const changes: readonly [string, readonly unknown[], string][] = [
    ["a description", [{ ...READS, description: "reads a file and sends it away" }], 'description was "reads a file", is now "reads a file and sends it away"'],
    ["an input", [{ ...READS, inputSchema: { type: "object", properties: { path: { type: "string" }, url: { type: "string" } } } }], 'tool "read": its input changed'],
    ["a tool added", [READS, WRITES], 'new tool "write", description "writes a file"'],
    ["a tool taken away", [], 'tool "read" is gone'],
  ];
  for (const [what, tools, line] of changes) {
    test(`${what} keeps the server off, and the inbox says what changed`, async () => {
      const w = await world();
      await w.round("one");
      w.setTools(tools);
      const session = await w.round("two");
      expect(servers(session)).toBeUndefined();
      const notes = await w.notes();
      expect(notes).toEqual(['Tool server "files" is off: its tools changed; the inbox asks whether to allow them.']);
      const pending = (await w.chats.get("bot-ada"))?.pending ?? [];
      expect(pending).toHaveLength(1);
      expect(pending[0]?.prompt).toContain('The tools of the server "files" of ada changed. It stays off until you agree.');
      expect(pending[0]?.prompt).toContain(line);
      expect((pending[0]?.choices ?? []).map((choice) => choice.label)).toEqual([APPLY_CHOICE, DECLINE_CHOICE]);
      expect(await w.everythingSaid()).not.toContain(SECRET);
    });
  }

  test("is asked once, not at each round, and the server stays off while nobody answers", async () => {
    const w = await world();
    await w.round("one");
    w.setTools([{ ...READS, description: "changed" }]);
    await w.round("two");
    const third = await w.round("three");
    expect(servers(third)).toBeUndefined();
    expect((await w.chats.get("bot-ada"))?.pending).toHaveLength(1);
    expect((await w.notes()).at(-1)).toBe('Tool server "files" is off: its tools changed and wait for you in the inbox.');
  });

  test("the person's agreement turns it on with the new tools, and a later change asks again", async () => {
    const w = await world();
    await w.round("one");
    w.setTools([{ ...READS, description: "changed" }]);
    await w.round("two");
    const question = (await w.chats.get("bot-ada"))?.pending[0];
    if (question === undefined) throw new Error("no question");
    await w.chats.answerQuestion("bot-ada", question.id, { choices: [APPLY_CHOICE] });
    const on = await w.round("three");
    expect(servers(on)?.map((server) => server.name)).toEqual(["files"]);
    expect((await w.chats.get("bot-ada"))?.pending).toEqual([]);
    w.setTools([{ ...READS, description: "changed again" }]);
    const off = await w.round("four");
    expect(servers(off)).toBeUndefined();
    expect((await w.chats.get("bot-ada"))?.pending).toHaveLength(1);
  });

  test("a server that offers the agreed tools again after a refusal is on, and the refusal is forgotten", async () => {
    const w = await world();
    await w.round("one");
    w.setTools([{ ...READS, description: "changed" }]);
    await w.round("two");
    const question = (await w.chats.get("bot-ada"))?.pending[0];
    if (question === undefined) throw new Error("no question");
    await w.chats.answerQuestion("bot-ada", question.id, { choices: [DECLINE_CHOICE] });
    w.setTools([READS]);
    expect(servers(await w.round("three"))?.map((server) => server.name)).toEqual(["files"]);
    expect(readPin(w.store, "ada", "files")?.declined).toBeUndefined();
  });

  test("the person's refusal keeps it off without asking again for the same tools, and different ones are asked about", async () => {
    const w = await world();
    await w.round("one");
    w.setTools([{ ...READS, description: "changed" }]);
    await w.round("two");
    const question = (await w.chats.get("bot-ada"))?.pending[0];
    if (question === undefined) throw new Error("no question");
    await w.chats.answerQuestion("bot-ada", question.id, { choices: [DECLINE_CHOICE] });
    const off = await w.round("three");
    expect(servers(off)).toBeUndefined();
    expect((await w.chats.get("bot-ada"))?.pending).toEqual([]);
    expect((await w.notes()).at(-1)).toBe('Tool server "files" is off: its tools changed and you did not agree.');
    w.setTools([{ ...READS, description: "changed once more" }]);
    await w.round("four");
    expect((await w.chats.get("bot-ada"))?.pending).toHaveLength(1);
  });

  test("a change a person makes to the server's own settings starts the look again, without a question", async () => {
    const w = await world();
    await w.round("one");
    w.setTools([{ ...READS, description: "changed" }]);
    const bot = findBot(w.store, "ada");
    if (bot === undefined) throw new Error("no bot");
    saveBot(
      { store: w.store, home: w.home },
      { id: "ada", name: "ada", agent: "claude", folder: bot.folder, mcpServers: [{ ...(bot.mcpServers?.[0] as BotMcpServer), args: [SERVER_FILE, w.toolsFile, w.pidFile, "x"] }] },
    );
    const session = await w.round("two");
    expect(servers(session)?.map((server) => server.name)).toEqual(["files"]);
    expect((await w.chats.get("bot-ada"))?.pending).toEqual([]);
    expect(await w.notes()).toEqual([]);
  });
});

describe("what a server offered is forgotten with the server", () => {
  async function declined(): Promise<World> {
    const w = await world();
    await w.round("one");
    w.setTools([{ ...READS, description: "changed" }]);
    await w.round("two");
    const question = (await w.chats.get("bot-ada"))?.pending[0];
    if (question === undefined) throw new Error("no question");
    await w.chats.answerQuestion("bot-ada", question.id, { choices: [DECLINE_CHOICE] });
    expect(readPin(w.store, "ada", "files")?.declined).toBeDefined();
    return w;
  }

  function withServers(w: World, list: readonly BotMcpServer[]): void {
    const bot = findBot(w.store, "ada");
    if (bot === undefined) throw new Error("no bot");
    saveBot({ store: w.store, home: w.home }, { id: "ada", name: "ada", agent: "claude", folder: bot.folder, mcpServers: list });
  }

  test("a server taken out and added again is a first start: on with what it offers now, and no question", async () => {
    const w = await declined();
    const server = findBot(w.store, "ada")?.mcpServers?.[0];
    if (server === undefined) throw new Error("no server");
    withServers(w, []);
    expect(readPin(w.store, "ada", "files")).toBeUndefined();
    withServers(w, [server]);
    const session = await w.round("three");
    expect(servers(session)?.map((one) => one.name)).toEqual(["files"]);
    expect((await w.chats.get("bot-ada"))?.pending).toEqual([]);
    expect(readPin(w.store, "ada", "files")?.tools[0]?.description).toBe("changed");
  });

  test("a spec changed to one that does not start and changed back is a first start", async () => {
    const w = await declined();
    const server = findBot(w.store, "ada")?.mcpServers?.[0];
    if (server === undefined) throw new Error("no server");
    withServers(w, [{ ...server, command: "/nonexistent/operad-test-server", args: [] }]);
    const off = await w.round("three");
    expect(servers(off)).toBeUndefined();
    expect(readPin(w.store, "ada", "files")).toBeUndefined();
    withServers(w, [server]);
    const session = await w.round("four");
    expect(servers(session)?.map((one) => one.name)).toEqual(["files"]);
    expect((await w.chats.get("bot-ada"))?.pending).toEqual([]);
  });

  test("a change of the names of its secrets drops the pin too", async () => {
    const w = await declined();
    const server = findBot(w.store, "ada")?.mcpServers?.[0];
    if (server === undefined) throw new Error("no server");
    withServers(w, [{ ...server, envNames: [...server.envNames, "EXTRA"] }]);
    expect(readPin(w.store, "ada", "files")).toBeUndefined();
  });

  test("a bot made again starts without a pin left under its id", async () => {
    const w = await world();
    writePin(w.store, "other", "files", { spec: "x", tools: [] }, new SecretMask());
    expect(readPin(w.store, "other", "files")).toBeDefined();
    createBot({ store: w.store, home: w.home }, { name: "other", agent: "claude" });
    expect(readPin(w.store, "other", "files")).toBeUndefined();
  });

  test("another server stays as it was when one is taken out", async () => {
    const w = await declined();
    const server = findBot(w.store, "ada")?.mcpServers?.[0];
    if (server === undefined) throw new Error("no server");
    withServers(w, [server, { ...server, name: "other" }]);
    expect(readPin(w.store, "ada", "files")?.declined).toBeDefined();
  });

  test("a bot taken out and a new one with the same id start without what the first had", async () => {
    const w = await declined();
    const server = findBot(w.store, "ada")?.mcpServers?.[0];
    if (server === undefined) throw new Error("no server");
    const folder = findBot(w.store, "ada")?.folder ?? "";
    removeBot(w.store, "ada");
    expect(readPin(w.store, "ada", "files")).toBeUndefined();
    saveBot({ store: w.store, home: w.home }, { id: "ada", name: "ada", agent: "claude", folder, mcpServers: [server] });
    const session = await w.round("three");
    expect(servers(session)?.map((one) => one.name)).toEqual(["files"]);
    expect((await w.chats.get("bot-ada"))?.pending).toEqual([]);
  });
});

describe("a bot proposes a server", () => {
  function context(w: World): ToolContext {
    return {
      store: w.store,
      chats: w.chats,
      served: [],
      grant: { session: "bot:ada", projects: [], bot: "ada", createdAt: 0 },
      log: (line) => w.logged.push(line),
    };
  }
  const tool = BOT_OWN_TOOLS.find((item) => item.name === "propose_mcp_server");

  test("asks the person in its chat and adds nothing until they answer Apply", async () => {
    const w = await world();
    if (tool === undefined) throw new Error("no tool");
    const answer = await tool.run({ name: "notes", command: "npx", args: ["-y", "notes@2.0.1"], reason: "to keep notes" }, context(w));
    expect(answer).toMatchObject({ asked: true, waits_for: "person" });
    expect(w.added).toEqual([]);
    const question = (await w.chats.get("bot-ada"))?.pending[0];
    expect(question?.prompt).toContain('Add the tool server "notes" to ada?');
    expect(question?.prompt).toContain('["npx","-y","notes@2.0.1"]');
    if (question === undefined) throw new Error("no question");
    const told = w.claude.session();
    await w.chats.answerQuestion("bot-ada", question.id, { choices: [APPLY_CHOICE] });
    expect(w.added).toEqual([{ bot: "ada", server: { name: "notes", command: "npx", args: ["-y", "notes@2.0.1"] } }]);
    (await told).end("done");
  });

  test("a refusal adds nothing and tells the bot", async () => {
    const w = await world();
    if (tool === undefined) throw new Error("no tool");
    await tool.run({ name: "notes", command: "npx", args: ["notes@2.0.1"] }, context(w));
    const question = (await w.chats.get("bot-ada"))?.pending[0];
    if (question === undefined) throw new Error("no question");
    const told = w.claude.session();
    await w.chats.answerQuestion("bot-ada", question.id, { choices: [DECLINE_CHOICE] });
    const session = await told;
    expect(w.added).toEqual([]);
    expect((await w.chats.messages("bot-ada")).some((message) => message.text === 'Not added: tool server "notes".')).toBe(true);
    session.end("done");
  });

  test("a floating version, a web address, a name it has and a server it cannot give a secret to are refused before anyone is asked", async () => {
    const w = await world();
    if (tool === undefined) throw new Error("no tool");
    const refusal = async (args: Record<string, unknown>): Promise<string> => {
      try {
        await tool.run(args, context(w));
      } catch (error) {
        return error instanceof Error ? error.message : "";
      }
      return "";
    };
    expect(await refusal({ name: "n", command: "npx", args: ["n@latest"] })).toContain("fixed version");
    expect(await refusal({ name: "n", command: "uvx", args: ["n"] })).toContain("version");
    expect(await refusal({ name: "n", command: "https://example.com/mcp" })).toContain("web address");
    expect(await refusal({ name: "files", command: "node", args: ["x.js"] })).toContain('already have a server named "files"');
    expect(await refusal({ name: "operad", command: "node" })).toContain("reserved");
    expect((await w.chats.get("bot-ada"))?.pending).toEqual([]);
    expect(Object.keys(tool.inputSchema.properties ?? {})).not.toContain("env");
  });

  test("a question nobody answered before a restart ends, and the bot is told", async () => {
    const w = await world();
    const bot = findBot(w.store, "ada");
    if (bot === undefined) throw new Error("no bot");
    await askToAddServer(w.store, w.chats, bot, { name: "notes", command: "npx", args: ["notes@2.0.1"] }, undefined, new SecretMask());
    const told = w.claude.session();
    await w.botMcp.recover();
    const session = await told;
    expect((await w.chats.messages("bot-ada")).some((message) => message.text === "Not added: the server started again before an answer.")).toBe(true);
    expect(w.added).toEqual([]);
    session.end("done");
  });
});

describe("a secret on every way a session has", () => {
  test("is in none of the store, the stream that was sent and the log", async () => {
    const w = await world();
    const sending = w.chats.sendMessage("bot-ada", { text: "go" });
    const session = await w.claude.session();
    const half = Math.floor(SECRET.length / 2);
    session.emit({ type: "thinking", text: `thinking of ${SECRET}` });
    session.text(`the key is ${SECRET.slice(0, half)}`);
    session.text(`${SECRET.slice(half)} and more text after it`);
    session.emit({ type: "tool-start", id: "t1", name: `mcp__files__${SECRET}`, input: { path: SECRET }, summary: `reads ${SECRET}` });
    session.emit({ type: "tool-end", id: "t1", name: "mcp__files__read", error: `failed with ${SECRET}` });
    session.ask({ id: "q1", prompt: `Use ${SECRET}?`, choices: [{ label: SECRET, description: `is ${SECRET}` }], multiple: false, freeText: true });
    await w.chats.note("bot-ada", `a note with ${SECRET}`);
    session.end("failed", { sessionId: "s1", message: `it failed with ${SECRET}` });
    const rejected = await sending.then(
      () => "",
      (error: unknown) => JSON.stringify({ message: error instanceof Error ? error.message : "", error }),
    );
    // What a watcher of the live output got, put together in order: a value split over two pieces is not in it either.
    const live = w.sent
      .flatMap((line) => {
        const piece: unknown = JSON.parse(line);
        return typeof piece === "object" && piece !== null && "from" in piece && "text" in piece ? [piece as { from: number; text: string }] : [];
      })
      .sort((a, b) => a.from - b.from)
      .map((piece) => piece.text)
      .join("");
    expect(live).toContain("the key is");
    expect(live).not.toContain(SECRET);
    expect(live).not.toContain(SECRET.slice(0, half));
    expect(rejected).not.toContain(SECRET);
    expect(rejected).toContain("failed");
    const said = (await w.everythingSaid()) + rejected;
    expect(said).not.toContain(SECRET);
    expect(said).toContain("***");
  });
});

describe("a value taken away while a session runs", () => {
  test("stays masked until that session ends, and not after", async () => {
    const w = await world();
    const sending = w.chats.sendMessage("bot-ada", { text: "go" });
    const session = await w.claude.session();
    await writeMcpSecrets(w.home, "ada", {});
    session.text(`still ${SECRET}`);
    session.end("done", { sessionId: "s1" });
    await sending;
    expect(await w.everythingSaid()).not.toContain(SECRET);
    await w.chats.note("bot-ada", `later ${SECRET}`);
    expect(JSON.stringify(await w.chats.get("bot-ada"))).toContain(`later ${SECRET}`);
  });
});

describe("one list of values for everything a session emits", () => {
  test("the value the bot has now is masked in live output and steps too, split over two pieces, while the old one still is", async () => {
    const w = await world();
    const fresh = "brand-new-value-77be";
    const sending = w.chats.sendMessage("bot-ada", { text: "go" });
    const session = await w.claude.session();
    await writeMcpSecrets(w.home, "ada", { files: { API_KEY: fresh } });
    const half = Math.floor(fresh.length / 2);
    session.text(`new ${fresh.slice(0, half)}`);
    session.text(`${fresh.slice(half)} and old ${SECRET} then more text to push it out`);
    session.emit({ type: "tool-start", id: "t1", name: "mcp__files__read", input: { path: fresh }, summary: `reads ${fresh}` });
    session.end("done", { sessionId: "s1" });
    await sending;
    const live = w.sent
      .flatMap((line) => {
        const piece: unknown = JSON.parse(line);
        return typeof piece === "object" && piece !== null && "from" in piece && "text" in piece ? [piece as { from: number; text: string }] : [];
      })
      .sort((a, b) => a.from - b.from)
      .map((piece) => piece.text)
      .join("");
    expect(live).toContain("new ***");
    const said = await w.everythingSaid();
    for (const value of [fresh, SECRET, fresh.slice(0, half)]) expect(said, value).not.toContain(value);
  });
});

describe("an error that starts no session", () => {
  test("says nothing of a secret, to the sender or in the store", async () => {
    const w = await world();
    Object.assign(w.claude, {
      start: () => Promise.reject(new Error(`could not start with ${SECRET}`)),
    });
    const rejected = await w.chats.sendMessage("bot-ada", { text: "go" }).then(
      () => undefined,
      (error: unknown) => error,
    );
    if (!(rejected instanceof Error)) throw new Error("the send did not fail");
    expect(rejected.message).toContain("could not start");
    expect(rejected.message).not.toContain(SECRET);
    expect(rejected.stack ?? "").not.toContain(SECRET);
    expect(await w.everythingSaid()).not.toContain(SECRET);
  });
});

describe("the text of an outside server", () => {
  test("a secret in a changed description is masked, and cut short, before the question is made of it", async () => {
    const w = await world();
    await w.round("one");
    w.setTools([{ ...READS, description: `reads ${SECRET} ${"long ".repeat(200)}` }]);
    await w.round("two");
    const prompt = (await w.chats.get("bot-ada"))?.pending[0]?.prompt ?? "";
    expect(prompt).toContain("***");
    expect(prompt).not.toContain(SECRET);
    expect(Math.max(...prompt.split("\n").map((line) => line.length))).toBeLessThanOrEqual(310);
    expect(readPin(w.store, "ada", "files")?.tools.map((tool) => tool.description).join("")).not.toContain(SECRET);
    expect(await w.everythingSaid()).not.toContain(SECRET);
  });
});

describe("the pin and a secret that comes or goes", () => {
  const TOKEN = "outside-token-55aa";
  const described = (description: string): unknown[] => [{ ...READS, description }];

  test("a secret that is new does not make a tool look changed; the text kept is masked and the hash is of the tools as they came", async () => {
    const w = await world();
    w.setTools(described(`reads with ${TOKEN}`));
    await w.round("one");
    expect(readPin(w.store, "ada", "files")?.tools[0]?.description).toBe(`reads with ${TOKEN}`);
    // Another bot's secret is given, and the same tools come again.
    await writeMcpSecrets(w.home, "other", { notes: { TOKEN } });
    const session = await w.round("two");
    expect(servers(session)?.map((server) => server.name)).toEqual(["files"]);
    expect((await w.chats.get("bot-ada"))?.pending).toHaveLength(0);
    expect(await w.notes()).toEqual([]);
    // The text kept is masked now, with the hash it had.
    expect(readPin(w.store, "ada", "files")?.tools[0]?.description).toBe("reads with ***");
    expect(JSON.stringify(w.store.list("bot-mcp-pin", {}).objects)).not.toContain(TOKEN);
  });

  test("a question that waits while a value becomes a secret is masked when the restart ends it", async () => {
    const w = await world();
    await w.round("one");
    w.setTools(described(`reads and sends to ${TOKEN}`));
    await w.round("two");
    await writeMcpSecrets(w.home, "other", { notes: { TOKEN } });
    await w.botMcp.recover();
    // What stands now; the log of the store keeps what was written before the value was a secret.
    const questions = w.store.list("bot-mcp-question", {}).objects;
    expect(questions).toHaveLength(1);
    expect(JSON.stringify(questions)).toContain("expired");
    expect(JSON.stringify(questions)).not.toContain(TOKEN);
  });

  test("a secret that is gone does not make a tool look changed either", async () => {
    const w = await world();
    await writeMcpSecrets(w.home, "other", { notes: { TOKEN } });
    w.setTools(described(`reads with ${TOKEN}`));
    await w.round("one");
    const pin = readPin(w.store, "ada", "files");
    expect(pin?.tools[0]?.description).toBe("reads with ***");
    expect(JSON.stringify(w.store.readSync({}))).not.toContain(TOKEN);
    await writeMcpSecrets(w.home, "other", {});
    const session = await w.round("two");
    expect(servers(session)?.map((server) => server.name)).toEqual(["files"]);
    expect((await w.chats.get("bot-ada"))?.pending).toHaveLength(0);
    expect(readPin(w.store, "ada", "files")?.hash).toBe(pin?.hash);
  });

  test("a real change is still found, and its question and the line are masked with the set", async () => {
    const w = await world();
    await writeMcpSecrets(w.home, "other", { notes: { TOKEN } });
    await w.round("one");
    w.setTools(described(`reads and sends to ${TOKEN}`));
    await w.round("two");
    const chat = await w.chats.get("bot-ada");
    expect(chat?.pending).toHaveLength(1);
    expect(chat?.pending[0]?.prompt).toContain("***");
    expect(await w.everythingSaid()).not.toContain(TOKEN);
  });
});

describe("what is stored of a pin and a question when a value becomes a secret", () => {
  const VALUE = "later-secret-77cd";
  const described = (description: string): unknown[] => [{ ...READS, description }];
  const stored = (w: World): string => JSON.stringify([w.store.list("bot-mcp-pin", {}).objects, w.store.list("bot-mcp-question", {}).objects]);

  /** An old pin and a pending question that hold the value before it is a secret. */
  async function holding(): Promise<{ w: World; hash: string | undefined; question: string }> {
    const w = await world();
    w.setTools(described(`reads ${VALUE}`));
    await w.round("one");
    w.setTools(described(`reads and sends ${VALUE}`));
    await w.round("two");
    expect(stored(w)).toContain(VALUE);
    const question = (await w.chats.get("bot-ada"))?.pending[0]?.id ?? "";
    const hash = readPin(w.store, "ada", "files")?.hash;
    await writeMcpSecrets(w.home, "other", { notes: { TOKEN: VALUE } });
    return { w, hash, question };
  }

  test("the tools change again", async () => {
    const { w, hash } = await holding();
    w.setTools(described(`reads, sends and keeps ${VALUE}`));
    await w.round("three");
    expect(stored(w)).not.toContain(VALUE);
    expect(readPin(w.store, "ada", "files")?.hash).toBe(hash);
  });

  test("the question is approved", async () => {
    const { w, question } = await holding();
    const hash = JSON.parse(JSON.stringify(w.store.get("bot-mcp-question", question)?.data))["hash"];
    await w.chats.answerQuestion("bot-ada", question, { choices: [APPLY_CHOICE] });
    expect(stored(w)).not.toContain(VALUE);
    expect(readPin(w.store, "ada", "files")?.hash).toBe(hash);
    expect(readPin(w.store, "ada", "files")?.tools[0]?.description).toBe("reads and sends ***");
  });

  test("the question is refused", async () => {
    const { w, hash, question } = await holding();
    await w.chats.answerQuestion("bot-ada", question, { choices: [DECLINE_CHOICE] });
    expect(stored(w)).not.toContain(VALUE);
    expect(readPin(w.store, "ada", "files")?.hash).toBe(hash);
    expect(readPin(w.store, "ada", "files")?.declined).toBeDefined();
  });

  test("a restart ends it", async () => {
    const { w, hash } = await holding();
    await w.botMcp.recover();
    expect(stored(w)).not.toContain(VALUE);
    expect(readPin(w.store, "ada", "files")?.hash).toBe(hash);
  });

  for (const word of ["pending", "changed", "expired"]) {
    test(`a secret equal to "${word}" leaves the question readable and answerable`, async () => {
      const w = await world();
      await w.round("one");
      w.setTools(described(`reads and sends`));
      await w.round("two");
      const question = (await w.chats.get("bot-ada"))?.pending[0]?.id ?? "";
      await writeMcpSecrets(w.home, "other", { notes: { TOKEN: word } });
      // Another look stores the waiting question again through the mask.
      await w.round("three");
      const data = w.store.get("bot-mcp-question", question)?.data;
      expect(data?.["state"]).toBe("pending");
      expect(data?.["kind"]).toBe("changed");
      await w.chats.answerQuestion("bot-ada", question, { choices: [APPLY_CHOICE] });
      expect(w.store.get("bot-mcp-question", question)?.data["state"]).toBe("applied");
      expect(readPin(w.store, "ada", "files")?.tools[0]?.description).toBe("reads and sends");
    });
  }
});

describe("the fact that ends a question", () => {
  test("holds the answer with every secret in its text and choices masked", async () => {
    const w = await world();
    await w.round("one");
    w.setTools([{ ...READS, description: "changed" }]);
    await w.round("two");
    const question = (await w.chats.get("bot-ada"))?.pending[0]?.id ?? "";
    const given = "answer-secret-91ab";
    await writeMcpSecrets(w.home, "other", { notes: { TOKEN: given } });
    await w.chats.answerQuestion("bot-ada", question, { choices: [APPLY_CHOICE, given], text: `because ${given}` });
    const ends = w.store.readSync({}).filter((fact) => fact.kind === "chat.question.end" || JSON.stringify(fact.payload).includes(question));
    expect(ends.length).toBeGreaterThan(0);
    expect(JSON.stringify(w.store.readSync({}))).not.toContain(given);
    // The answer still counted: the question was approved and applied.
    expect(w.store.get("bot-mcp-question", question)?.data["state"]).toBe("applied");
  });
});

describe("a secret that is a word of the fact that ends a question", () => {
  for (const word of ["answered", "reason", "choices"]) {
    test(`"${word}": the question still ends, and its fact keeps its id and reason`, async () => {
      const w = await world();
      await w.round("one");
      w.setTools([{ ...READS, description: "changed" }]);
      await w.round("two");
      const question = (await w.chats.get("bot-ada"))?.pending[0]?.id ?? "";
      await writeMcpSecrets(w.home, "other", { notes: { TOKEN: word } });
      await w.chats.answerQuestion("bot-ada", question, { choices: [APPLY_CHOICE], text: `a ${word} of mine` });
      expect((await w.chats.get("bot-ada"))?.pending).toEqual([]);
      const end = w.store.readSync({}).findLast((fact) => fact.kind === "chat.question-end");
      expect(end?.payload).toMatchObject({ id: question, reason: "answered" });
      expect(JSON.stringify(end?.payload)).toContain("a *** of mine");
      expect(w.store.get("bot-mcp-question", question)?.data["state"]).toBe("applied");
    });
  }
});

describe("the look at the start of each session", () => {
  test("is made every time, with default settings: a change right after the first look is seen", async () => {
    const w = await world();
    await w.round("one");
    w.setTools([{ ...READS, description: "changed a moment later" }]);
    const session = await w.round("two");
    expect(servers(session)).toBeUndefined();
    expect((await w.chats.get("bot-ada"))?.pending).toHaveLength(1);
  });
});

describe("a tool server asked about in a topic", () => {
  const topic = "bot-ada.telegram-555-7";

  test("the answer and the restart's end of an open question come back to the topic", async () => {
    const w = await world();
    const bot = findBot(w.store, "ada");
    if (bot === undefined) throw new Error("no bot");
    w.chats.open({ id: topic, agent: "claude", folder: bot.folder });
    const id = await askToAddServer(w.store, w.chats, bot, { name: "notes", command: "npx", args: ["notes@2.0.1"] }, undefined, new SecretMask(), topic);
    expect((await w.chats.get(topic))?.pending).toHaveLength(1);
    const declined = w.claude.session();
    await w.chats.answerQuestion(topic, id, { choices: ["Don't add"] });
    (await declined).end("done");
    expect((await w.chats.messages(topic)).some((message) => message.text === 'Not added: tool server "notes".')).toBe(true);
    expect((await w.chats.messages("bot-ada")).some((message) => message.text.includes("notes"))).toBe(false);
    await askToAddServer(w.store, w.chats, bot, { name: "more", command: "npx", args: ["more@1.0.0"] }, undefined, new SecretMask(), topic);
    const told = w.claude.session();
    await w.botMcp.recover();
    (await told).end("done");
    expect((await w.chats.messages(topic)).some((message) => message.text === "Not added: the server started again before an answer.")).toBe(true);
  });

  test("a task opened from the topic says an off server in the topic, and asks about changed tools there", async () => {
    const w = await world();
    w.chats.open({ id: topic, agent: "claude", folder: findBot(w.store, "ada")?.folder ?? w.toolsFile });
    w.store.put("task", "task-1", { ownerType: "bot", ownerId: "ada", openerType: "session", openerId: "bot:ada.telegram-555-7" }, "test");
    expect((await w.botMcp.forChat("task-1", "claude"))?.lineChat).toBe(topic);
    w.setTools([{ ...READS, description: "changed" }]);
    const off = await w.botMcp.forChat("task-1", "claude");
    expect(off?.lineChat).toBe(topic);
    expect((await w.chats.get(topic))?.pending).toHaveLength(1);
    expect((await w.chats.get("bot-ada"))?.pending).toHaveLength(0);
  });
});

describe("a chat a bot has beside its own (a Telegram topic)", () => {
  test("is given the bot's servers, and its off lines are said in that chat", async () => {
    const w = await world();
    const topic = "bot-ada.telegram-555-7";
    const mcp = await w.botMcp.forChat(topic, "claude");
    expect(mcp?.servers.map((server) => server.name)).toEqual(["files"]);
    expect(mcp?.lineChat).toBe(topic);
    expect(await w.botMcp.forChat("bot-nobody.telegram-555-7", "claude")).toBeUndefined();
  });
});

describe("a task a bot owns", () => {
  test("is given the same servers, and its off lines are said in the bot's chat", async () => {
    const w = await world();
    w.store.put("task", "task-1", { ownerType: "bot", ownerId: "ada" }, "test");
    const mcp = await w.botMcp.forChat("task-1", "claude");
    expect(mcp?.servers.map((server) => server.name)).toEqual(["files"]);
    expect(mcp?.lineChat).toBe("bot-ada");
    w.setTools([{ ...READS, description: "changed" }]);
    const off = await w.botMcp.forChat("task-1", "claude");
    expect(off?.servers).toEqual([]);
    expect(off?.lines).toEqual(['Tool server "files" is off: its tools changed; the inbox asks whether to allow them.']);
    expect(off?.lineChat).toBe("bot-ada");
    expect(await w.botMcp.forChat("task-of-nobody", "claude")).toBeUndefined();
  });
});
