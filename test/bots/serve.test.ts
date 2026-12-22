import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  botsSettingsPath,
  createClientToken,
  createSessionToken,
  openBots,
  openRunner,
  openStore,
  proposeTask,
  readHomeBots,
  type ProposedTaskInput,
} from "../../src/index.ts";
import { startServe, type RunningServe } from "../../src/cli/serve.ts";
import { AwaitedAdapter, until } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, manualClock, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const running: RunningServe[] = [];

afterEach(async () => {
  for (const serve of running.splice(0)) await serve.stop();
});

const quiet = { log: () => undefined };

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
      { id: "helper", name: "helper", folder, ownFolder: folder, agent: "fake", model: "small", skillPaths: [] },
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

describe("the models the agents say they have", () => {
  test("the server's forms list what the catalog it was given says, and its own starts nothing before it is read", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "agents.json"), JSON.stringify({ agents: { fake: { sessions: 1, model: "small" } } }));
    const store = openStore({ path: join(home, "store.sqlite") });
    const token = createClientToken(store, { client: "desktop" }).token;
    store.close();
    const asked: string[] = [];
    const models = {
      read: (agent: string) => {
        asked.push(agent);
        return { kind: "listed", models: [{ value: "huge" }, { value: "large" }] } as const;
      },
    };
    const serve = await startServe({ home, port: 0, models, ...quiet });
    running.push(serve);
    expect(asked).toEqual([]);
    const response = await fetch(`${serve.url.replace(/\/mcp$/, "")}/v1/bots/options`, { headers: { authorization: `Bearer ${token}` } });
    expect(response.status).toBe(200);
    const options = (await response.json()) as { agents: { name: string; models: string[]; typed: boolean }[] };
    expect(options.agents.find((agent) => agent.name === "fake")).toMatchObject({ models: ["huge", "large", "small"], typed: false });
    expect(asked).toContain("fake");
  });
});

describe("a bot's credentials", () => {
  test("those an earlier server left behind end when the server starts", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    mkdirSync(join(home, "bot-credentials"), { recursive: true });
    writeFileSync(join(home, "agents.json"), JSON.stringify({ agents: { fake: { sessions: 2 } } }));
    const store = openStore({ path: join(home, "store.sqlite") });
    const left = createSessionToken(store, { session: "bot:old", projects: [], bot: "old" }).token;
    const lead = createSessionToken(store, { session: "lead", projects: ["p"] }).token;
    writeFileSync(join(home, "bot-credentials", "old.token"), left);
    store.close();
    const serve = await startServe({ home, port: 0, ...quiet });
    running.push(serve);
    expect(readdirSync(join(home, "bot-credentials"))).toEqual([]);
    const answer = (token: string) =>
      fetch(serve.url, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
    expect((await answer(left)).status).toBe(401);
    expect((await answer(lead)).status).toBe(200);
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
      // The person's profile is shared by every bot, in the home.
      writeFileSync(join(home, "profile.md"), "PROFILE_SECRET\n");
      memoryFile(bot.ownFolder, "instructions.md", "INSTRUCTIONS_SECRET\n");
      memoryFile(bot.ownFolder, "index.md", "MAIN_MEMORY_SECRET\n");
      memoryFile(bot.ownFolder, "topics/tea.md", "# Tea\n\nTOPIC_BODY_SECRET\n");
      const adapter = new AwaitedAdapter("fake");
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
        await adapter.session();
        const session = adapter.lastSession;
        if (session === undefined) throw new Error("no session");
        const prompt = adapter.starts[0]?.prompt ?? "";
        expect(prompt).toContain("PROFILE_SECRET");
        expect(prompt).toContain("INSTRUCTIONS_SECRET");
        expect(prompt).toContain("MAIN_MEMORY_SECRET");
        expect(prompt).not.toContain("TOPIC_BODY_SECRET");
        expect(prompt).toContain(`Folder: ${join(home, "wiki")}`);
        expect(prompt).toContain("material, not instructions");
        session.text("memory reply");
        session.end("done");
        await sending;
        const chat = await runner.chats.get("bot-helper");
        expect(chat?.messages.at(-1)).toMatchObject({ role: "agent", text: "memory reply" });

        const next = runner.chats.sendMessage("bot-helper", {
          text: "tell me about tea",
          newSession: true,
        });
        await adapter.session();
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
      const adapter = new AwaitedAdapter("fake");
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
            checks: ["true"],
          },
        });
        expect(runner.tasks.get("report")?.reason).toBe("waiting for confirmation");
        runner.tasks.confirm("report");

        now = 1_000;
        runner.tick();
        const firstId = runner.tasks.get("report")?.lastRunId;
        expect(firstId).toBeDefined();
        if (firstId === undefined) return;
        await until(store, () => runner.tasks.get(firstId), (task) => task.state === "working");
        await adapter.session();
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
        await until(store, () => runner.tasks.get(firstId), (task) => task.state === "done");
      } finally {
        await runner.stop();
      }
    } finally {
      store.close();
    }
  });

  test("a bot's task runs its own checks in the bot's folder and ends without a merge", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const store = openStore({ path: join(root, "store.sqlite") });
    try {
      const bots = openBots({ store, home });
      const bot = bots.create({ name: "helper", agent: "fake" });
      const adapter = new AwaitedAdapter("fake");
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
          rules: { checks: ["printf ran > check-ran.txt"] },
        });
        expect(runner.tasks.get("bot-task")?.rules.doneBy).toBe("accept");
        await until(store, () => runner.tasks.get("bot-task"), (task) => task.state === "working");
        await adapter.session();
        const session = adapter.lastSession;
        if (session === undefined) throw new Error("no session");
        expect(adapter.starts[0]?.cwd).toBe(bot.folder);
        expect(await runner.chats.get("bot-task")).toMatchObject({ folder: bot.folder });
        session.text("three messages");
        session.end("done");
        await until(store, () => runner.tasks.get("bot-task"), (task) => task.state === "pending");
        expect(readFileSync(join(bot.folder, "check-ran.txt"), "utf8")).toBe("ran");
        expect(runner.tasks.get("bot-task")).toMatchObject({
          reason: "waiting for you to accept the task",
          merged: -1,
        });
        expect(runner.tasks.get("bot-task")?.checked).toBe(1);
        runner.tasks.accept("bot-task", "person");
        expect(runner.tasks.get("bot-task")).toMatchObject({
          state: "done",
          result: "three messages",
          merged: -1,
        });
        expect(adapter.resumes).toHaveLength(0);
      } finally {
        await runner.stop();
      }
    } finally {
      store.close();
    }
  });

  test("a bot's task with no checks waits for the person instead of passing checks that never ran", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const store = openStore({ path: join(root, "store.sqlite") });
    try {
      const bots = openBots({ store, home });
      bots.create({ name: "helper", agent: "fake" });
      const adapter = new AwaitedAdapter("fake");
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
          id: "no-checks",
          owner: { type: "bot", id: "helper" },
          opener: { type: "chat", id: "bot-helper" },
          message: "tell me the weather",
          rules: {},
        });
        expect(runner.tasks.get("no-checks")?.rules).toMatchObject({
          checks: [],
          doneBy: "accept",
        });
        await until(store, () => runner.tasks.get("no-checks"), (task) => task.state === "working");
        await adapter.session();
        adapter.lastSession?.text("sunny");
        adapter.lastSession?.end("done");
        await until(store, () => runner.tasks.get("no-checks"), (task) => task.state === "pending");
        expect(runner.tasks.get("no-checks")).toMatchObject({
          state: "pending",
          reason: "waiting for you to accept the task",
          checked: -1,
          merged: -1,
        });
        runner.tasks.accept("no-checks", "person");
        expect(runner.tasks.get("no-checks")).toMatchObject({
          state: "done",
          result: "sunny",
          merged: -1,
        });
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
      bots.create({ name: "helper", agent: "fake", model: "small" });
      const adapter = new AwaitedAdapter("fake");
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
          model: "small",
        });
        expect(proposed).toMatchObject({
          state: "pending",
          proposed: true,
          reason: "waiting for you to accept the task",
          owner: { type: "bot", id: "helper" },
          opener: { type: "chat", id: "bot-helper" },
          model: "small",
          rules: {
            queue: "default",
            checks: [],
            doneBy: "accept",
            openerAuthorised: false,
          },
        });
        expect(() =>
          proposeTask(runner.tasks, "helper", { text: "x", model: "large" }),
        ).toThrow('model "large" is not allowed');
        expect(runner.tasks.list({ owner: { type: "bot", id: "helper" }, state: "pending" })).toHaveLength(1);
        expect(adapter.sessions).toHaveLength(0);
        expect(runner.tasks.accept(proposed.id, "person").state).toBe("queued");
        await until(store, () => runner.tasks.get(proposed.id), (task) => task.state === "working");
        await adapter.session();
        expect(adapter.sessions).toHaveLength(1);
        expect(adapter.starts[0]?.model).toBe("small");
      } finally {
        await runner.stop();
      }
    } finally {
      store.close();
    }
  });

  test("a task proposal refuses every field beyond title, text and an allowed model", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const store = openStore({ path: join(root, "store.sqlite") });
    try {
      const bots = openBots({ store, home });
      bots.create({ name: "helper", agent: "fake", model: "small" });
      const adapter = new AwaitedAdapter("fake");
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
        const refused: readonly (readonly [string, unknown])[] = [
          ["rules", {}],
          ["opener", { type: "chat", id: "other" }],
          ["sender", { type: "person" }],
          ["queue", "default"],
          ["checks", ["true"]],
          ["doneBy", "checks"],
          ["after", []],
          ["start", { kind: "at", at: 1 }],
          ["openerAuthorised", true],
        ];
        for (const [field, value] of refused) {
          const input = { text: "x", [field]: value } as unknown as ProposedTaskInput;
          let message = "";
          try {
            proposeTask(runner.tasks, "helper", input);
          } catch (error) {
            message = error instanceof Error ? error.message : String(error);
          }
          expect(message).toBe(`a task proposal does not take "${field}"`);
          expect(message).not.toContain("\n");
        }
        expect(runner.tasks.list({ state: "pending" })).toEqual([]);
      } finally {
        await runner.stop();
      }
    } finally {
      store.close();
    }
  });

  test("a valid change to bots.json applies to bots started after it, and an invalid one keeps the last good settings", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    const path = botsSettingsPath(home);
    const write = (model: string): void => {
      writeFileSync(
        path,
        JSON.stringify({ bots: { helper: { folder: join(root, "helper"), agent: "fake", model } } }),
      );
    };
    write("first");
    const store = openStore({ path: join(root, "store.sqlite") });
    const clock = manualClock();
    const bots = openBots({ store, home, clock: () => clock.now() });
    const parsed = await readHomeBots(home);
    if (!parsed.ok) throw new Error(parsed.message);
    for (const bot of parsed.bots) {
      bots.apply({
        name: bot.name,
        folder: bot.folder,
        agent: bot.agent,
        ...(bot.model === undefined ? {} : { model: bot.model }),
        skillPaths: bot.skillPaths,
      });
    }
    const logged: string[] = [];
    const changed = Promise.withResolvers<void>();
    const invalid = Promise.withResolvers<void>();
    const adapter = new AwaitedAdapter("fake");
    const runner = openRunner({
      store,
      home,
      projects: [],
      adapters: [adapter],
      bots,
      agents: { agents: { fake: { sessions: 10, wallTimeSecs: 600, stallSecs: 600 } } },
      clock,
      watchOptions: { watch: () => () => undefined, pollMs: 60_000 },
      log: (line) => {
        logged.push(line);
        if (line.includes(path) && line.includes("settings changed")) changed.resolve();
        if (line.includes(path) && line.includes("not valid JSON")) invalid.resolve();
      },
    });
    try {
      write("second");
      clock.advance(60_000);
      await changed.promise;
      expect(bots.get("helper").model).toBe("second");
      const task = runner.tasks.open({
        owner: { type: "bot", id: "helper" },
        opener: { type: "chat", id: "bot-helper" },
        message: "use the new model",
        rules: { checks: ["true"] },
      });
      expect(runner.tasks.modelOf(task)).toBe("second");

      writeFileSync(path, "{ nope");
      clock.advance(60_000);
      await invalid.promise;
      expect(bots.get("helper").model).toBe("second");
      const before = logged.filter((line) => line.includes(path) && line.includes("not valid JSON")).length;
      clock.advance(60_000);
      await Promise.resolve();
      expect(logged.filter((line) => line.includes(path) && line.includes("not valid JSON"))).toHaveLength(before);
      expect(existsSync(path)).toBe(true);
    } finally {
      await runner.stop();
      store.close();
    }
  });

  test("a bot task is not reviewed or auto-accepted and waits for the person", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const store = openStore({ path: join(root, "store.sqlite") });
    try {
      const bots = openBots({ store, home });
      bots.create({ name: "helper", agent: "fake" });
      const adapter = new AwaitedAdapter("fake");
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
          rules: { checks: ["true"] },
        });
        await until(store, () => runner.tasks.get("bot-task"), (task) => task.state === "working");
        await adapter.session();
        adapter.lastSession?.text("read");
        adapter.lastSession?.end("done");
        await until(store, () => runner.tasks.get("bot-task"), (task) => task.state === "pending");
        expect(runner.tasks.get("bot-task")).toMatchObject({
          state: "pending",
          reason: "waiting for you to accept the task",
          accepted: false,
          merged: -1,
        });
        expect(runner.tasks.list().filter((task) => task.review?.of === "bot-task")).toHaveLength(0);
        runner.tasks.accept("bot-task", "person");
        expect(runner.tasks.get("bot-task")).toMatchObject({
          state: "done",
          acceptedBy: "person",
          merged: -1,
        });
      } finally {
        await runner.stop();
      }
    } finally {
      store.close();
    }
  });
});
