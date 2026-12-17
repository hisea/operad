import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createClientToken,
  FakeAdapter,
  openBots,
  openRunner,
  openStore,
  proposeTask,
  readHomeBots,
} from "../../src/index.ts";
import { startServe, type RunningServe } from "../../src/cli/serve.ts";
import { cleanupTempRoots, tempRoot, waitUntil } from "../support.ts";

afterAll(cleanupTempRoots);

const running: RunningServe[] = [];

afterEach(async () => {
  for (const serve of running.splice(0)) await serve.stop();
});

const quiet = { log: () => undefined };

async function waitFor(check: () => boolean): Promise<void> {
  await waitUntil(check);
}

function memoryFile(folder: string, path: string, text: string): void {
  const full = join(folder, "memory", path);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, text);
}

describe("bots from the home settings", () => {
  test("a bot from the home settings is running after serve starts, and its chat replies", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const folder = join(root, "helper");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "agents.json"), JSON.stringify({ agents: { fake: { sessions: 2 } } }));
    writeFileSync(
      join(home, "bots.json"),
      JSON.stringify({
        bots: {
          helper: { folder, agent: "fake", model: "small" },
        },
      }),
    );
    const parsed = await readHomeBots(home);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.bots).toEqual([
      { id: "helper", name: "helper", folder, agent: "fake", model: "small", skillPaths: [] },
    ]);

    const store = openStore({ path: join(home, "store.sqlite") });
    const token = createClientToken(store, { client: "desktop" }).token;
    store.close();

    const serve = await startServe({ home, port: 0, ...quiet });
    running.push(serve);
    expect(serve.bots.find("helper")).toMatchObject({
      id: "helper",
      folder,
      agent: "fake",
      model: "small",
    });

    const response = await fetch(`${serve.url.replace(/\/mcp$/, "")}/v1/chats/bot-helper/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ text: "hello" }),
    });
    expect(response.status).toBe(202);
    const events = serve.chats.stream("bot-helper", { after: 0 });
    let reply = "";
    for await (const event of events) {
      if (event.type === "message" && event.message.role === "agent") {
        reply = event.message.text;
        break;
      }
    }
    expect(reply).toBe("Written.");
    const chat = await serve.chats.get("bot-helper");
    expect(chat?.messages.map((message) => [message.role, message.text])).toEqual([
      ["person", "hello"],
      ["agent", "Written."],
    ]);
  });
});

describe("a bot's chat memory and tasks", () => {
  test("a message to its chat gets a reply with its memory snapshot loaded", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const store = openStore({ path: join(root, "store.sqlite") });
    try {
      const bots = openBots({ store, home });
      const bot = bots.create({ name: "helper", agent: "fake", model: "small" });
      memoryFile(bot.folder, "profile.md", "PROFILE_SECRET\n");
      memoryFile(bot.folder, "instructions.md", "INSTRUCTIONS_SECRET\n");
      memoryFile(bot.folder, "index.md", "MAIN_MEMORY_SECRET\n");
      memoryFile(bot.folder, "topics/tea.md", "# Tea\n\nTOPIC_BODY_SECRET\n");
      const adapter = new FakeAdapter("fake");
      const runner = openRunner({
        store,
        home,
        projects: [],
        adapters: [adapter],
        bots,
        agents: { agents: { fake: { sessions: 2, wallTimeSecs: 600, stallSecs: 600 } } },
        clock: () => 0,
        log: () => undefined,
      });
      try {
        runner.chats.open({ id: "bot-helper", agent: "fake", folder: bot.folder });
        const sending = runner.chats.sendMessage("bot-helper", { text: "hello" });
        await waitFor(() => adapter.sessions.length === 1);
        const session = adapter.lastSession;
        if (session === undefined) throw new Error("no session");
        const prompt = adapter.starts[0]?.prompt ?? "";
        expect(prompt).toContain("PROFILE_SECRET");
        expect(prompt).toContain("INSTRUCTIONS_SECRET");
        expect(prompt).toContain("MAIN_MEMORY_SECRET");
        expect(prompt).not.toContain("TOPIC_BODY_SECRET");
        session.text("memory reply");
        session.end("done");
        await sending;
        const chat = await runner.chats.get("bot-helper");
        expect(chat?.messages.at(-1)).toMatchObject({ role: "agent", text: "memory reply" });

        const next = runner.chats.sendMessage("bot-helper", {
          text: "tell me about tea",
          newSession: true,
        });
        await waitFor(() => adapter.sessions.length === 2);
        expect(adapter.starts[1]?.prompt).toContain("TOPIC_BODY_SECRET");
        adapter.lastSession?.text("tea reply");
        adapter.lastSession?.end("done");
        await next;
      } finally {
        await runner.stop();
      }
    } finally {
      store.close();
    }
  });

  test("a repeating task opens on time from the injected clock and skips while the previous run is not ended", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    let now = 0;
    const clock = (): number => now;
    const store = openStore({ path: join(root, "store.sqlite"), clock });
    try {
      const bots = openBots({ store, home, clock });
      const bot = bots.create({ name: "helper", agent: "fake" });
      const adapter = new FakeAdapter("fake");
      const runner = openRunner({
        store,
        home,
        projects: [],
        adapters: [adapter],
        bots,
        agents: { agents: { fake: { sessions: 10, wallTimeSecs: 600, stallSecs: 600 } } },
        clock,
        log: () => undefined,
      });
      try {
        runner.tasks.open({
          id: "report",
          owner: { type: "bot", id: "helper" },
          opener: { type: "chat", id: "bot-helper" },
          title: "report",
          message: "report the news",
          rules: {
            start: { kind: "repeat", everyMs: 1_000, from: 1_000 },
            doneBy: "checks",
            checks: [],
          },
        });
        expect(runner.tasks.get("report")?.reason).toBe("waiting for confirmation");
        runner.tasks.confirm("report");

        now = 1_000;
        runner.tick();
        const firstId = runner.tasks.get("report")?.lastRunId;
        expect(firstId).toBeDefined();
        if (firstId === undefined) return;
        await waitFor(() => runner.tasks.get(firstId)?.state === "working");
        await waitFor(() => adapter.sessions.length === 1);
        expect(adapter.starts[0]?.cwd).toBe(bot.folder);
        expect(adapter.starts[0]?.prompt).toContain("report the news");

        now = 2_000;
        runner.tick();
        expect(runner.tasks.get("report")?.lastSkip).toBe("skipped 1 times, next at 3000");
        expect(runner.tasks.get("report")?.lastRunId).toBe(firstId);
        expect(runner.tasks.list({ owner: { type: "bot", id: "helper" }, state: "working" })).toHaveLength(1);
        expect(adapter.sessions).toHaveLength(1);

        adapter.lastSession?.text("all quiet");
        adapter.lastSession?.end("done");
        await waitFor(() => runner.tasks.get(firstId)?.state === "done");
      } finally {
        await runner.stop();
      }
    } finally {
      store.close();
    }
  });

  test("a bot's task runs in the bot's folder and ends without a merge", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const store = openStore({ path: join(root, "store.sqlite") });
    try {
      const bots = openBots({ store, home });
      const bot = bots.create({ name: "helper", agent: "fake" });
      const adapter = new FakeAdapter("fake");
      const runner = openRunner({
        store,
        home,
        projects: [],
        adapters: [adapter],
        bots,
        agents: { agents: { fake: { sessions: 10, wallTimeSecs: 600, stallSecs: 600 } } },
        clock: () => 0,
        log: () => undefined,
      });
      try {
        runner.tasks.open({
          id: "bot-task",
          owner: { type: "bot", id: "helper" },
          opener: { type: "chat", id: "bot-helper" },
          message: "read the mail",
          rules: {},
        });
        expect(runner.tasks.get("bot-task")?.rules.doneBy).toBe("checks");
        await waitFor(() => runner.tasks.get("bot-task")?.state === "working");
        await waitFor(() => adapter.sessions.length === 1);
        const session = adapter.lastSession;
        if (session === undefined) throw new Error("no session");
        expect(adapter.starts[0]?.cwd).toBe(bot.folder);
        expect(await runner.chats.get("bot-task")).toMatchObject({ folder: bot.folder });
        session.text("three messages");
        session.end("done");
        await waitFor(() => runner.tasks.get("bot-task")?.state === "done");
        const done = runner.tasks.get("bot-task");
        expect(done).toMatchObject({ result: "three messages", merged: -1 });
        expect(adapter.resumes).toHaveLength(0);
      } finally {
        await runner.stop();
      }
    } finally {
      store.close();
    }
  });

  test("a bot can propose a task that waits in the inbox until the person accepts it", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const store = openStore({ path: join(root, "store.sqlite") });
    try {
      const bots = openBots({ store, home });
      bots.create({ name: "helper", agent: "fake" });
      const adapter = new FakeAdapter("fake");
      const runner = openRunner({
        store,
        home,
        projects: [],
        adapters: [adapter],
        bots,
        agents: { agents: { fake: { sessions: 10, wallTimeSecs: 600, stallSecs: 600 } } },
        clock: () => 0,
        log: () => undefined,
      });
      try {
        const proposed = proposeTask(runner.tasks, "helper", {
          title: "read mail",
          text: "read the mail",
        });
        expect(proposed).toMatchObject({
          state: "pending",
          proposed: true,
          reason: "waiting for acceptance",
          owner: { type: "bot", id: "helper" },
        });
        expect(runner.tasks.list({ owner: { type: "bot", id: "helper" }, state: "pending" })).toHaveLength(1);
        expect(adapter.sessions).toHaveLength(0);
        expect(runner.tasks.accept(proposed.id, "person").state).toBe("queued");
        await waitFor(() => runner.tasks.get(proposed.id)?.state === "working");
        expect(adapter.sessions).toHaveLength(1);
      } finally {
        await runner.stop();
      }
    } finally {
      store.close();
    }
  });
});
