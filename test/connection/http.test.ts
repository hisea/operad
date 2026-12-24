import { afterAll, describe, expect, test } from "bun:test";
import { loadProjectSettings } from "../../src/tasks/project-settings.ts";
import { join } from "node:path";
import { OperadApiError } from "../../desktop/src/api/operad-api.ts";
import { API, routesOf } from "../../src/connection/api.ts";
import { openChats, BRIEF_WORK_PATH, revokeClientToken, verifyClientToken, getBot } from "../../src/index.ts";
import { holdMessages } from "../fixtures/held-session.ts";
import { until } from "../fixtures/runner-world.ts";
import { cleanupTempRoots } from "../support.ts";
import { post, writeSettings } from "./support.ts";
import { USAGE, chatEvent, follow, outputReaches, httpFixture, raw, toAcceptance, type HttpFixture } from "./http-support.ts";

afterAll(cleanupTempRoots);

async function refusedWith(promise: Promise<unknown>): Promise<{ status: number; message: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof OperadApiError) return { status: error.status, message: error.message };
    throw error;
  }
  throw new Error("the request was not refused");
}

async function openOne(f: HttpFixture, title = "one"): Promise<string> {
  return (await f.api.openTask("alpha", { title, text: `do ${title}` })).id;
}

/** Every route of the description with made-up path values. */
function everyRoute(): { method: string; path: string }[] {
  return routesOf(API).map((route) => ({
    method: route.method.toUpperCase(),
    path: route.path.replace(/\{[^}]+\}/g, "x"),
  }));
}

describe("client tokens", () => {
  test("no resource is served without a client token, with a wrong one, or with a session's", async () => {
    const f = await httpFixture();
    for (const { method, path } of everyRoute()) {
      for (const token of [undefined, "operad_wrong", f.session]) {
        const response = await raw(f, method, path, token, method === "POST" ? "{}" : undefined);
        expect(response.status, `${method} ${path}`).toBe(401);
        expect(((await response.json()) as { message: string }).message).toBe("this request has no valid token");
      }
    }
    await f.stop();
  });

  test("a client token is refused on MCP, for a call and for the event stream", async () => {
    const f = await httpFixture();
    const call = (token: string): Promise<Response> =>
      fetch(f.server.url, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
    expect((await call(f.token)).status).toBe(401);
    const events = await fetch(f.server.url, { headers: { authorization: `Bearer ${f.token}` } });
    expect(events.status).toBe(401);
    // The session's own token is served there.
    expect((await call(f.session)).status).toBe(200);
    await f.stop();
  });

  test("a revoked client token is refused, and its open stream ends", async () => {
    const f = await httpFixture();
    expect((await f.api.listProjects()).projects).toHaveLength(1);
    const stream = await follow(f, "bot-helper");
    revokeClientToken(f.store, "desktop");
    expect(verifyClientToken(f.store, f.token)).toBeUndefined();
    expect(await stream.next()).toBeUndefined();
    expect((await refusedWith(f.api.listProjects())).status).toBe(401);
    await f.stop();
  });

  test("only a hash of a client token is stored and nothing logs it", async () => {
    const f = await httpFixture();
    expect(JSON.stringify(f.store.get("client-token", "desktop"))).not.toContain(f.token);
    await raw(f, "POST", "/v1/projects/alpha/tasks", f.token, "{not json");
    expect(f.logged.join("\n")).not.toContain("operad_");
    await f.stop();
  });
});

describe("bots and projects", () => {
  test("lists and reads bots and projects, with their chats", async () => {
    const f = await httpFixture();
    expect(await f.api.listBots()).toEqual({
      bots: [
        {
          id: "helper",
          name: "helper",
          agent: "fake",
          model: "small",
          folder: join(f.root, "bots"),
          access: "edits",
          skillPaths: [],
          chat: "bot-helper",
        },
      ],
    });
    expect((await f.api.readBot("helper")).chat).toBe("bot-helper");
    expect(await f.api.listProjects()).toEqual({
      projects: [{ id: "alpha", chat: "project-alpha", queues: ["default"], defaultQueue: "default", doneBy: "accept" }],
    });
    expect((await f.api.readProject("alpha")).id).toBe("alpha");
    expect(await refusedWith(f.api.readProject("nope"))).toEqual({ status: 404, message: 'there is no project "nope"' });
    expect(await refusedWith(f.api.readBot("nope"))).toEqual({ status: 404, message: 'there is no bot "nope"' });
    await f.stop();
  });
});

describe("tasks", () => {
  test("opens a task from a project and lists and reads it", async () => {
    const f = await httpFixture();
    const opened = await f.api.openTask("alpha", { title: "one", text: "do one", checks: ["true"] });
    expect(opened).toMatchObject({ title: "one", owner: { type: "project", id: "alpha" }, state: "working", step: "work", queue: "default" });
    expect(opened.chat).toBe(opened.id);
    expect(f.alpha.tasks.get(opened.id)?.opener).toEqual({ type: "chat", id: "project-alpha" });
    // The opener is a name only: a project has no chat, and none is opened.
    expect(await f.chats.get("project-alpha")).toBeUndefined();
    const second = await openOne(f, "two");
    // Opened at the same time on the injected clock: the server orders them by id.
    expect((await f.api.listTasks()).tasks.map((task) => task.id)).toEqual([opened.id, second].sort());
    expect((await f.api.listTasks({ project: "alpha", state: ["queued"] })).tasks).toEqual([
      expect.objectContaining({ id: second, state: "queued", reason: 'queue "default" is full' }),
    ]);
    // Several states name the tasks in any of them.
    expect((await f.api.listTasks({ state: ["queued", "working"] })).tasks.map((task) => task.id)).toEqual([opened.id, second].sort());
    expect((await f.api.listTasks({ state: ["done", "queued"] })).tasks.map((task) => task.id)).toEqual([second]);
    expect((await f.api.listTasks({ state: ["done", "closed"] })).tasks).toEqual([]);
    const several = await raw(f, "GET", "/v1/tasks?state=working&state=queued", f.token);
    expect(((await several.json()) as { tasks: unknown[] }).tasks).toHaveLength(2);
    expect((await raw(f, "GET", "/v1/tasks?state=working&state=lost", f.token)).status).toBe(400);
    f.alpha.tasks.report(opened.id, "half way");
    expect(await f.api.readTask(opened.id)).toMatchObject({
      id: opened.id,
      after: [],
      checks: ["true"],
      doneBy: "accept",
      openerMayAccept: false,
      instructions: ["do one"],
      brief: BRIEF_WORK_PATH,
      reports: [{ text: "half way", silent: false }],
    });
    expect((await refusedWith(f.api.readTask("nope"))).status).toBe(404);
    const bad = await raw(f, "GET", "/v1/tasks?state=lost", f.token);
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { message: string }).message).toBe("state must be one of queued, working, pending, done, closed");
    const empty = await raw(f, "POST", "/v1/projects/alpha/tasks", f.token, JSON.stringify({ title: "x" }));
    expect(empty.status).toBe(400);
    expect(((await empty.json()) as { message: string }).message).toBe('the body needs "text"');
    await f.stop();
  });

  test("lists a bot's tasks", async () => {
    const f = await httpFixture();
    const task = f.alpha.tasks.open({
      owner: { type: "bot", id: "helper" },
      opener: { type: "chat", id: "bot-helper" },
      message: "read the mail",
      rules: {},
    });
    expect((await f.api.listTasks({ bot: "helper" })).tasks.map((item) => item.id)).toEqual([task.id]);
    expect((await f.api.readTask(task.id)).owner).toEqual({ type: "bot", id: "helper" });
    expect((await f.api.listTasks({ project: "alpha" })).tasks).toEqual([]);
    await f.stop();
  });

  test("Close, Move to front and Run checks again", async () => {
    const f = await httpFixture();
    const first = await openOne(f, "one");
    const second = await openOne(f, "two");
    const third = await openOne(f, "three");
    expect((await f.api.moveTaskToFront(third)).state).toBe("queued");
    expect(await f.api.closeTask(first)).toMatchObject({ id: first, state: "closed" });
    expect(f.alpha.tasks.get(third)?.state).toBe("working");
    expect(f.alpha.tasks.get(second)?.state).toBe("queued");
    for (let round = 0; round < 2; round += 1) {
      f.alpha.tasks.finishWork(third);
      f.alpha.tasks.checkFailed(third, "red");
    }
    expect(f.alpha.tasks.get(third)?.state).toBe("pending");
    expect(await f.api.runChecksAgain(third)).toMatchObject({ state: "working", step: "check" });
    await f.stop();
  });

  test("Done merges a task waiting to be accepted, and asks to confirm past failed checks", async () => {
    const f = await httpFixture();
    const red = await openOne(f, "red");
    for (let round = 0; round < 2; round += 1) {
      f.alpha.tasks.finishWork(red);
      f.alpha.tasks.checkFailed(red, "red");
    }
    expect(f.alpha.tasks.get(red)?.state).toBe("pending");
    const refused = await refusedWith(f.api.doneTask(red));
    expect(refused.status).toBe(409);
    expect(f.alpha.tasks.get(red)?.state).toBe("pending");

    const task = await openOne(f);
    toAcceptance(f, task);
    expect(await f.api.doneTask(task)).toMatchObject({ id: task, state: "working", step: "merge" });
    expect(f.alpha.tasks.get(task)?.acceptedBy).toBe("person");
    expect(await f.api.doneTask(red, { pastFailedChecks: true })).toMatchObject({ id: red, state: "queued" });
    expect(f.alpha.tasks.get(red)?.accepted).toBe(true);
    await f.stop();
  });
});

describe("the agents' settings", () => {
  test("shows each agent's settings and the usage of its subscription", async () => {
    const f = await httpFixture();
    expect(await f.api.readAgentSettings()).toEqual({
      agents: [
        {
          name: "fake",
          sessions: 1,
          wallTimeSecs: 600,
          stallSecs: 60,
          model: "small",
          usage: ["fake"],
          state: "unknown",
          installed: true,
        },
        {
          name: "pi",
          sessions: 1,
          wallTimeSecs: 3600,
          stallSecs: 600,
          usage: ["opencode-go"],
          state: "unknown",
          installed: true,
          loginCommand: "pi auth login opencode-go",
          loginCheck: "pi auth check --provider opencode-go",
          installCommand: "curl -fsSL https://pi.dev/install.sh | sh",
          installUrl: "https://pi.dev/",
        },
      ],
      git: { installed: false },
    });
    expect((await f.api.readAgentUsage()).usage).toEqual(USAGE.map((row) => ({ ...row })));
    await f.stop();
  });

  test("a known usage error carries its code and data beside the English", async () => {
    const message = "claude could not be started: its files could not be downloaded: offline";
    const f = await httpFixture({
      readUsage: () =>
        Promise.resolve([
          { id: "claude", title: "Claude", windows: [], stale: true, error: message },
          { id: "grok", title: "Grok", windows: [], stale: true, error: "grok is not logged in" },
        ]),
    });
    expect((await f.api.readAgentUsage()).usage).toEqual([
      {
        id: "claude",
        title: "Claude",
        windows: [],
        stale: true,
        error: message,
        errorLine: { code: "claude-download-failed", text: message, detail: "offline" },
      },
      { id: "grok", title: "Grok", windows: [], stale: true, error: "grok is not logged in" },
    ]);
    await f.stop();
  });

  test("a project queue's model adds its usage row to the agent's settings row", async () => {
    const f = await httpFixture();
    writeSettings(f.alpha.projectPath, {
      queues: { default: { agents: [{ agent: "pi", models: ["xai/grok-4.6"] }], places: 1 } },
    });
    f.alpha.applySettings(await loadProjectSettings(f.alpha.projectPath));
    expect(
      (await f.api.readAgentSettings()).agents.find((agent) => agent.name === "pi")?.usage,
    ).toEqual(["opencode-go", "grok"]);

    writeSettings(f.alpha.projectPath, {
      queues: { default: { agents: ["fake"], places: 1 } },
    });
    f.alpha.applySettings(await loadProjectSettings(f.alpha.projectPath));
    expect(
      (await f.api.readAgentSettings()).agents.find((agent) => agent.name === "pi")?.usage,
    ).toEqual(["opencode-go"]);
    await f.stop();
  });
});

describe("chats", () => {
  test("the chat a project had is refused on every path, and a stored one stays and breaks nothing", async () => {
    const f = await httpFixture();
    f.chats.open({ id: "project-alpha", agent: "fake", folder: f.alpha.projectPath });
    const round = f.chats.sendMessage("project-alpha", { text: "hello" });
    await f.adapter.session();
    f.adapter.lastSession?.text("hi there");
    f.adapter.lastSession?.end();
    await round;
    f.chats.addServerQuestions({ owns: () => false, answer: () => false, settle: () => undefined });
    await f.chats.ask("project-alpha", { id: "q1", prompt: "go on?", choices: [], multiple: false, freeText: true });
    // No question of it is in the inbox.
    expect((await f.api.readInbox()).items).toEqual([]);
    // The server starts again on the same store: its question is closed, as every open one is.
    const again = openChats({ store: f.store, adapters: [f.adapter] });
    expect((await again.get("project-alpha"))?.pending).toEqual([]);
    expect((await again.get("project-alpha"))?.messages.map((message) => message.text)).toEqual(["hello", "hi there"]);
    expect((await f.api.readInbox()).items).toEqual([]);
    const refusedPaths = [
      () => f.api.readChat("project-alpha"),
      () => f.api.chatEvents("project-alpha"),
      () => f.api.sendMessage("project-alpha", { text: "hello" }),
      () => f.api.stopChat("project-alpha"),
      () => f.api.answerQuestion("project-alpha", "q1", { text: "yes" }),
    ];
    for (const call of refusedPaths) {
      const refused = await refusedWith(call());
      expect([refused.status, refused.message]).toEqual([404, 'there is no chat "project-alpha"']);
    }
    // An older app still reads the project's tasks.
    expect((await f.api.listTasks({ project: "alpha" })).tasks).toEqual([]);
    expect((await f.api.listProjects()).projects[0]?.chat).toBe("project-alpha");
    await f.stop();
  });

  test("an answered question of the server still has its rows, and an agent's has none", async () => {
    const f = await httpFixture();
    f.chats.open({ id: "bot-helper", agent: "fake", folder: f.alpha.projectPath });
    f.chats.addServerQuestions({ owns: () => true, answer: () => false, settle: () => undefined });
    const details = [{ label: "Folder", value: "/work/harbor" }];
    const choices = [{ label: "Add" }, { label: "Don't add" }];
    await f.chats.ask("bot-helper", { id: "s1", prompt: "Add this project?", details, choices, multiple: false, freeText: false });
    await f.chats.ask("bot-helper", { id: "s2", prompt: "Which?", choices, multiple: false, freeText: false });
    await f.api.answerQuestion("bot-helper", "s1", { choice: "Add" });
    await f.api.answerQuestion("bot-helper", "s2", { choice: "Add" });
    expect((await f.api.readChat("bot-helper")).answered.map((one) => [one.id, one.details])).toEqual([
      ["s1", details],
      ["s2", undefined],
    ]);
    await f.stop();
  });

  test("an agent's reply carries how long it took and its tokens, to the chat and to read_task", async () => {
    const f = await httpFixture();
    const task = await openOne(f);
    f.chats.open({ id: task, agent: "fake", folder: f.root });
    f.setChatNow(10_000);
    const round = f.chats.sendMessage(task, { text: "start" });
    await f.adapter.session();
    const session = f.adapter.lastSession;
    if (session === undefined) throw new Error("no session");
    session.text("first ");
    await outputReaches(f, task, "first ");
    f.setChatNow(10_500);
    f.setChatNow(12_250);
    session.text("last");
    await outputReaches(f, task, "first last");
    // Work after the last piece of text is not part of the time.
    f.setChatNow(99_000);
    session.end("done", { usage: { inputTokens: 1_200, outputTokens: 300, cacheReadTokens: 50_000 } });
    await round;
    const chat = await f.api.readChat(task);
    const reply = chat.messages.at(-1);
    expect(reply).toMatchObject({ from: "agent", text: "first last", tookMs: 2_250, tokens: 1_500 });
    expect(chat.messages[0]?.tookMs).toBeUndefined();
    expect(chat.messages[0]?.tokens).toBeUndefined();

    const answer = await post(f.server.url, f.session, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "read_task", arguments: { task } },
    });
    const body = (await answer.json()) as {
      result?: { structuredContent?: { chat?: { text: string; took_ms?: number; tokens?: number }[] } };
    };
    const read = body.result?.structuredContent?.chat?.at(-1);
    expect(read).toMatchObject({ text: "first last", took_ms: 2_250, tokens: 1_500 });
    await f.stop();
  });

  test("a chat and its latest reply carry the context only when both numbers are known", async () => {
    const f = await httpFixture();
    f.chats.open({ id: "bot-helper", agent: "fake", folder: f.alpha.projectPath });
    const first = f.chats.sendMessage("bot-helper", { text: "one" });
    await f.adapter.session();
    const one = f.adapter.lastSession;
    if (one === undefined) throw new Error("no session");
    one.text("a");
    one.end("done", { usage: { contextUsed: 30, contextWindow: 120 } });
    await first;
    const read = await f.api.readChat("bot-helper");
    expect(read.context).toEqual({ used: 30, window: 120 });
    expect(read.messages.at(-1)?.context).toEqual({ used: 30, window: 120 });
    expect(read.messages[0]?.context).toBeUndefined();

    const second = f.chats.sendMessage("bot-helper", { text: "two" });
    await f.adapter.session();
    const two = f.adapter.lastSession;
    if (two === undefined) throw new Error("no session");
    two.text("b");
    two.end("done", { usage: { contextUsed: 30, contextWindow: 0 } });
    await second;
    const after = await f.api.readChat("bot-helper");
    expect(after.context).toBeUndefined();
    expect(after.messages.at(-1)?.context).toBeUndefined();
    await f.stop();
  });

  test("a chat not begun yet names the model it will run: the task's, the bot's", async () => {
    const f = await httpFixture();
    // Nothing is opened yet: the chat has not begun when it is read.
    expect((await f.api.readChat("bot-helper")).model).toBe("small");
    // A queue entry with its own model gets that one.
    writeSettings(f.alpha.projectPath, {
      queues: { default: { agents: [{ agent: "fake", models: ["queue-model"] }], places: 1 } },
    });
    f.alpha.applySettings(await loadProjectSettings(f.alpha.projectPath));
    const task = await openOne(f);
    expect((await f.api.readChat(task)).model).toBe("queue-model");
    await f.stop();
  });

  test("a reply's steps are on the HTTP message, and person messages have none", async () => {
    const f = await httpFixture();
    f.chats.open({ id: "bot-helper", agent: "fake", folder: f.alpha.projectPath });
    const round = f.chats.sendMessage("bot-helper", { text: "hello" });
    await f.adapter.session();
    const session = f.adapter.lastSession;
    if (session === undefined) throw new Error("no session");
    session.text("First");
    session.emit({ type: "thinking", text: "think" });
    session.emit({ type: "tool-start", id: "t1", name: "bash", summary: "ls" });
    session.emit({ type: "tool-end", id: "t1", name: "bash" });
    session.text("Second");
    session.end("done");
    await round;
    const chat = await f.api.readChat("bot-helper");
    expect(chat.messages[0]?.items).toBeUndefined();
    expect(chat.messages.at(-1)?.items).toEqual([
      { kind: "text", text: "First" },
      { kind: "thinking", text: "think" },
      { kind: "tool", name: "bash", summary: "ls", result: "ok" },
      { kind: "text", text: "Second" },
    ]);
    await f.stop();
  });

  test("a reply whose agent reported no tokens has none, and a reply with no text still has a time", async () => {
    const f = await httpFixture();
    f.chats.open({ id: "bot-helper", agent: "fake", folder: f.alpha.projectPath });
    f.setChatNow(5_000);
    const round = f.chats.sendMessage("bot-helper", { text: "hello" });
    await f.adapter.session();
    const session = f.adapter.lastSession;
    if (session === undefined) throw new Error("no session");
    const item = Promise.withResolvers<void>();
    const stopItems = f.chats.watchItems("bot-helper", () => item.resolve());
    session.emit({ type: "thinking", text: "ready" });
    await item.promise;
    stopItems();
    f.setChatNow(5_400);
    session.end("done", { usage: { costMicros: null } });
    await round;
    const reply = (await f.api.readChat("bot-helper")).messages.at(-1);
    expect(reply?.tokens).toBeUndefined();
    expect(reply?.tookMs).toBe(400);
    await f.stop();
  });

  test("a reply in a bot's chat runs the bot's agent and model in its folder", async () => {
    const f = await httpFixture();
    await f.api.sendMessage("bot-helper", { text: "hello" });
    await f.adapter.session();
    expect(f.adapter.lastSession?.request).toMatchObject({ cwd: getBot(f.store, "helper").folder, model: "small" });
    f.adapter.lastSession?.end();
    expect((await refusedWith(f.api.readChat("bot-nope"))).status).toBe(404);
    expect((await refusedWith(f.api.chatEvents("bot-nope"))).status).toBe(404);
    await f.stop();
  });

  test("a message carries the text the server added and its sender when they are stored", async () => {
    const f = await httpFixture();
    f.chats.open({ id: "bot-helper", agent: "fake", folder: f.alpha.projectPath });
    await f.chats.post("bot-helper", { text: "fix it" }, {
      sender: { type: "session", id: "lead" },
      appended: "Work in this folder.",
    });
    await f.chats.post("bot-helper", { text: "and this" });
    const [sent, plain] = (await f.api.readChat("bot-helper")).messages;
    expect(sent).toMatchObject({
      from: "person",
      text: "fix it",
      added: "Work in this folder.",
      sender: { type: "session", id: "lead" },
    });
    expect(plain).toMatchObject({ from: "person", text: "and this", sender: { type: "person" } });
    expect(plain?.added).toBeUndefined();
    await f.stop();
  });

  test("a reply to a working task reaches its running session, and one to a queued task waits", async () => {
    const f = await httpFixture();
    const task = await openOne(f);
    const queued = await openOne(f, "two");
    f.chats.open({ id: task, agent: "fake", folder: f.root });
    const round = f.chats.sendMessage(task, { text: "start" });
    const agent = holdMessages(await f.adapter.session());
    const receipt = await f.api.sendMessage(task, { text: "also this" });
    // Stored and shown at once, beside the chat's own messages until the agent takes it.
    expect(receipt).toMatchObject({ chat: task, delivered: false, task: { id: task, state: "working" } });
    const before = await f.api.readChat(task);
    expect(before.messages.map((message) => message.text)).toEqual(["start"]);
    expect(before.task?.offered).toMatchObject([{ from: "person", text: "also this" }]);
    await agent.offered(1);
    agent.answer(0, true);
    await until(f.store, () => f.alpha.tasks.get(task), (now) => now.messages.at(-1)?.delivered === true);
    const after = await f.api.readChat(task);
    expect(after.messages.map((message) => message.text)).toEqual(["start", "also this"]);
    expect(after.messages.at(-1)?.id).toBe(before.task?.offered?.[0]?.id ?? "none");
    expect(after.task?.offered).toBeUndefined();
    const waiting = await f.api.sendMessage(queued, { text: "change it" });
    expect(waiting).toMatchObject({ chat: queued, delivered: false, task: { state: "queued" } });
    expect((await f.api.readTask(queued)).instructions).toEqual(["do two", "change it"]);
    expect((await f.api.readChat(task)).task?.id).toBe(task);
    f.adapter.lastSession?.end();
    await round;
    await f.stop();
  });
});

describe("the inbox", () => {
  test("a chat a bot has beside its own (a Telegram topic) is read and answered, and its question is in the inbox", async () => {
    const f = await httpFixture();
    const topic = "bot-helper.telegram-555-7";
    f.chats.open({ id: topic, agent: "fake", folder: getBot(f.store, "helper").folder });
    expect((await f.api.readChat(topic)).id).toBe(topic);
    const round = f.chats.sendMessage(topic, { text: "start" });
    await f.adapter.session();
    const session = f.adapter.lastSession;
    if (session === undefined) throw new Error("no session");
    session.ask({ id: "q1", prompt: "May I?", choices: [{ label: "allow" }, { label: "deny" }] });
    await chatEvent(f, topic, "question", 1);
    expect((await f.api.readInbox()).items).toEqual([
      expect.objectContaining({ kind: "question", chat: topic, question: expect.objectContaining({ id: "q1" }) }),
    ]);
    expect(await f.api.answerQuestion(topic, "q1", { allow: true })).toEqual({ chat: topic, question: "q1" });
    expect((await refusedWith(f.api.readChat("bot-nope.telegram-555-7"))).status).toBe(404);
    session.end();
    await round;
    await f.stop();
  });

  test("shows a pending task and a question, and a person's answer reaches the waiting session", async () => {
    const f = await httpFixture();
    const pending = await openOne(f, "one");
    toAcceptance(f, pending);
    const asking = await openOne(f, "two");
    expect(f.alpha.tasks.get(asking)?.state).toBe("working");
    f.chats.open({ id: asking, agent: "fake", folder: f.root });
    const round = f.chats.sendMessage(asking, { text: "start" });
    await f.adapter.session();
    const session = f.adapter.lastSession;
    if (session === undefined) throw new Error("no session");
    session.ask({ id: "q1", prompt: "May I delete it?", choices: [{ label: "allow" }, { label: "deny" }] });
    await chatEvent(f, asking, "question", 1);

    // Both arrived at the same time on the injected clock: the server orders them by task id.
    const inbox = await f.api.readInbox();
    const waits = expect.objectContaining({
      kind: "task",
      task: expect.objectContaining({ id: pending, state: "pending", reason: "waiting for you to accept the task" }),
    });
    const asks = expect.objectContaining({
      kind: "question",
      chat: asking,
      question: expect.objectContaining({ id: "q1", text: "May I delete it?" }),
      task: expect.objectContaining({ id: asking }),
    });
    expect(inbox.items).toEqual(pending < asking ? [waits, asks] : [asks, waits]);

    expect((await refusedWith(f.api.answerQuestion(asking, "q1", { choice: "maybe" }))).status).toBe(400);
    expect(await f.api.answerQuestion(asking, "q1", { allow: true })).toEqual({ chat: asking, question: "q1" });
    expect(session.answers).toEqual([{ questionId: "q1", answer: { choices: ["allow"] } }]);
    const chat = await f.api.readChat(asking);
    expect(chat.answered).toEqual([
      expect.objectContaining({ id: "q1", answer: { choices: ["allow"] } }),
    ]);
    // The person answered: nobody relayed it.
    expect(chat.answered[0]?.relayedBy).toBeUndefined();
    expect((await refusedWith(f.api.answerQuestion(asking, "q1", { allow: true }))).status).toBe(404);
    expect((await f.api.readInbox()).items).toHaveLength(1);
    session.end();
    await round;
    await f.stop();
  });
});

describe("the stream", () => {
  test("delivers a reply's messages, the agent's output and a question in order, then resumes after a reconnect", async () => {
    const f = await httpFixture();
    const stream = await follow(f, "bot-helper");
    await f.api.sendMessage("bot-helper", { text: "hello" });
    const sent = await stream.next();
    expect(sent?.data).toMatchObject({ type: "message", message: { from: "person", text: "hello" } });
    expect(sent?.id).toMatch(/^\d+$/);
    await f.adapter.session();
    const session = f.adapter.lastSession;
    if (session === undefined) throw new Error("no session");
    session.text("Hel");
    expect((await stream.next())?.data).toEqual({ type: "output", from: 0, text: "Hel" });
    session.text("lo");
    const piece = await stream.next();
    expect(piece).toEqual({ data: { type: "output", from: 3, text: "lo" } });
    session.ask({ id: "q1", prompt: "Which one?", freeText: true });
    const asked = await stream.next();
    expect(asked?.data).toMatchObject({ type: "question", question: { id: "q1", text: "Which one?", freeText: true } });
    stream.close();

    // Missed while away: the answer and the reply.
    await f.api.answerQuestion("bot-helper", "q1", { text: "the first" });
    session.end();
    await chatEvent(f, "bot-helper", "message", 2);
    const again = await follow(f, "bot-helper", asked?.id);
    expect((await again.next())?.data).toEqual({ type: "question-end", question: "q1", reason: "answered" });
    expect((await again.next())?.data).toMatchObject({ type: "message", message: { from: "agent", text: "Hello" } });
    again.close();
    await f.stop();
  });

  test("a chat is read whole, or its newest messages and the ones before them", async () => {
    const f = await httpFixture();
    await f.api.sendMessage("bot-helper", { text: "hello" });
    await f.adapter.session();
    f.adapter.lastSession?.text("Hello");
    f.adapter.lastSession?.end();
    await chatEvent(f, "bot-helper", "message", 2);
    const whole = await f.api.readChat("bot-helper");
    expect(whole.earlier).toBeUndefined();
    const newest = await f.api.readChat("bot-helper", { limit: "1" });
    expect(newest.messages.map((message) => message.text)).toEqual(["Hello"]);
    expect(newest.earlier).toBe(true);
    const rest = await f.api.readChat("bot-helper", { limit: "5", before: newest.messages[0]?.id ?? "" });
    expect(rest.messages.map((message) => message.text)).toEqual(["hello"]);
    expect(rest.earlier).toBeUndefined();
    expect((await refusedWith(f.api.readChat("bot-helper", { limit: "0" }))).status).toBe(400);
    expect((await refusedWith(f.api.readChat("bot-helper", { before: "nobody" }))).status).toBe(400);
    await f.stop();
  });

  test("a question says which message it follows, in its event, as open and as answered when the chat is read", async () => {
    const f = await httpFixture();
    const stream = await follow(f, "bot-helper");
    await f.api.sendMessage("bot-helper", { text: "hello" });
    const sent = await stream.next();
    const first = sent?.data.type === "message" ? sent.data.message.id : "";
    expect(first).not.toBe("");
    await f.adapter.session();
    const session = f.adapter.lastSession;
    if (session === undefined) throw new Error("no session");
    session.ask({ id: "q1", prompt: "Which one?", freeText: true });
    const asked = await stream.next();
    expect(asked?.data).toMatchObject({ type: "question", question: { id: "q1", after: first } });
    expect((await f.api.readChat("bot-helper")).questions[0]?.after).toBe(first);
    await f.api.answerQuestion("bot-helper", "q1", { text: "the first" });
    session.end();
    await chatEvent(f, "bot-helper", "message", 2);
    await f.api.sendMessage("bot-helper", { text: "and then" });
    // The answered question follows the person's first message, before the reply and the next message.
    const read = await f.api.readChat("bot-helper");
    expect(read.answered.map((one) => [one.id, one.after])).toEqual([["q1", first]]);
    expect(read.messages[0]?.id).toBe(first);
    expect(read.messages.length).toBeGreaterThanOrEqual(3);
    stream.close();
    await f.stop();
  });

  test("a question that ended without an answer is read again with the message it follows and stays out of the answered ones", async () => {
    const f = await httpFixture();
    const stream = await follow(f, "bot-helper");
    await f.api.sendMessage("bot-helper", { text: "hello" });
    const sent = await stream.next();
    const first = sent?.data.type === "message" ? sent.data.message.id : "";
    await f.adapter.session();
    const session = f.adapter.lastSession;
    if (session === undefined) throw new Error("no session");
    session.ask({ id: "q1", prompt: "Which one?", freeText: true });
    await stream.next();
    session.end();
    await chatEvent(f, "bot-helper", "message", 2);
    await f.api.sendMessage("bot-helper", { text: "and then" });
    const read = await f.api.readChat("bot-helper");
    expect(read.questions).toEqual([]);
    expect(read.answered).toEqual([]);
    expect(read.closed).toEqual([expect.objectContaining({ id: "q1", text: "Which one?", after: first })]);
    stream.close();
    await f.stop();
  });

  test("streams each step of the running reply as an item event", async () => {
    const f = await httpFixture();
    const stream = await follow(f, "bot-helper");
    await f.api.sendMessage("bot-helper", { text: "hello" });
    expect((await stream.next())?.data).toMatchObject({ type: "message" });
    await f.adapter.session();
    const session = f.adapter.lastSession;
    if (session === undefined) throw new Error("no session");
    session.emit({ type: "thinking", text: "weigh it" });
    expect((await stream.next())?.data).toEqual({
      type: "item",
      index: 0,
      at: 0,
      item: { kind: "thinking", text: "weigh it" },
    });
    session.emit({ type: "tool-start", id: "t1", name: "bash", summary: "ls" });
    expect((await stream.next())?.data).toEqual({
      type: "item",
      index: 1,
      at: 0,
      item: { kind: "tool", name: "bash", summary: "ls", result: "running" },
    });
    session.emit({ type: "tool-end", id: "t1", name: "bash" });
    expect((await stream.next())?.data).toEqual({
      type: "item",
      index: 1,
      at: 0,
      item: { kind: "tool", name: "bash", summary: "ls", result: "ok" },
    });
    session.end();
    stream.close();
    await f.stop();
  });

  test("a reconnect during a reply gets the reply so far again", async () => {
    const f = await httpFixture();
    await f.api.sendMessage("bot-helper", { text: "hello" });
    await f.adapter.session();
    f.adapter.lastSession?.text("half");
    await outputReaches(f, "bot-helper", "half");
    const chat = await f.api.readChat("bot-helper");
    const stream = await follow(f, "bot-helper", chat.lastEventId);
    expect((await stream.next())?.data).toEqual({ type: "output", from: 0, text: "half" });
    stream.close();
    f.adapter.lastSession?.end();
    await f.stop();
  });

  test("a reconnect in the middle of a thought gets one item at its index and words position", async () => {
    const f = await httpFixture();
    await f.api.sendMessage("bot-helper", { text: "hello" });
    await f.adapter.session();
    const session = f.adapter.lastSession;
    if (session === undefined) throw new Error("no session");
    const first = await follow(f, "bot-helper");
    expect((await first.next())?.data).toMatchObject({ type: "message" });
    session.text("Hello ");
    expect((await first.next())?.data).toEqual({ type: "output", from: 0, text: "Hello " });
    session.emit({ type: "thinking", text: "weigh " });
    expect((await first.next())?.data).toEqual({
      type: "item",
      index: 0,
      at: 6,
      item: { kind: "thinking", text: "weigh " },
    });
    first.close();

    session.emit({ type: "thinking", text: "it" });
    const chat = await f.api.readChat("bot-helper");
    const again = await follow(f, "bot-helper", chat.lastEventId);
    expect((await again.next())?.data).toEqual({ type: "output", from: 0, text: "Hello " });
    expect((await again.next())?.data).toEqual({
      type: "item",
      index: 0,
      at: 6,
      item: { kind: "thinking", text: "weigh it" },
    });
    const more = again.next();
    session.emit({ type: "thinking", text: " more" });
    expect((await more)?.data).toEqual({
      type: "item",
      index: 0,
      at: 6,
      item: { kind: "thinking", text: "weigh it more" },
    });
    const toolStarted = again.next();
    session.emit({ type: "tool-start", id: "t1", name: "bash", summary: "ls" });
    expect((await toolStarted)?.data).toEqual({
      type: "item",
      index: 1,
      at: 6,
      item: { kind: "tool", name: "bash", summary: "ls", result: "running" },
    });
    const toolEnded = again.next();
    session.emit({ type: "tool-end", id: "t1", name: "bash" });
    expect((await toolEnded)?.data).toEqual({
      type: "item",
      index: 1,
      at: 6,
      item: { kind: "tool", name: "bash", summary: "ls", result: "ok" },
    });
    again.close();
    session.end();
    await f.stop();
  });

  test("a client that joins while a call is open sees it running and its end replaces it", async () => {
    const f = await httpFixture();
    await f.api.sendMessage("bot-helper", { text: "hello" });
    await f.adapter.session();
    const session = f.adapter.lastSession;
    if (session === undefined) throw new Error("no session");
    const running = Promise.withResolvers<void>();
    const stop = f.chats.watchItems("bot-helper", (item) => {
      if (item.item.kind === "tool" && item.item.result === "running") running.resolve();
    });
    session.emit({ type: "tool-start", id: "t1", name: "bash", summary: "ls" });
    await running.promise;
    stop();

    const chat = await f.api.readChat("bot-helper");
    const joined = await follow(f, "bot-helper", chat.lastEventId);
    expect((await joined.next())?.data).toEqual({
      type: "item",
      index: 0,
      at: 0,
      item: { kind: "tool", name: "bash", summary: "ls", result: "running" },
    });
    const ended = joined.next();
    session.emit({ type: "tool-end", id: "t1", name: "bash" });
    expect((await ended)?.data).toEqual({
      type: "item",
      index: 0,
      at: 0,
      item: { kind: "tool", name: "bash", summary: "ls", result: "ok" },
    });
    joined.close();
    session.end();
    await f.stop();
  });

  test("a reconnect during a reply gets the steps sent so far as well", async () => {
    const f = await httpFixture();
    await f.api.sendMessage("bot-helper", { text: "hello" });
    await f.adapter.session();
    const session = f.adapter.lastSession;
    if (session === undefined) throw new Error("no session");
    session.emit({ type: "thinking", text: "weigh it" });
    const toolSeen = Promise.withResolvers<void>();
    const stop = f.chats.watchItems("bot-helper", (item) => {
      if (item.item.kind === "tool" && item.item.result === "ok") toolSeen.resolve();
    });
    session.emit({ type: "tool-start", id: "t1", name: "bash", summary: "ls" });
    session.emit({ type: "tool-end", id: "t1", name: "bash" });
    await toolSeen.promise;
    stop();
    session.text("half");
    await outputReaches(f, "bot-helper", "half");
    const chat = await f.api.readChat("bot-helper");
    const stream = await follow(f, "bot-helper", chat.lastEventId);
    expect((await stream.next())?.data).toEqual({ type: "output", from: 0, text: "half" });
    expect((await stream.next())?.data).toEqual({
      type: "item",
      index: 0,
      at: 0,
      item: { kind: "thinking", text: "weigh it" },
    });
    expect((await stream.next())?.data).toEqual({
      type: "item",
      index: 1,
      at: 0,
      item: { kind: "tool", name: "bash", summary: "ls", result: "ok" },
    });
    stream.close();
    session.end();
    await f.stop();
  });

  test("a late joiner gets missed replies before the running reply's words and steps", async () => {
    const f = await httpFixture();
    const opening = await follow(f, "bot-helper");
    await f.api.sendMessage("bot-helper", { text: "one" });
    const person = await opening.next();
    expect(person?.data).toMatchObject({ type: "message", message: { from: "person", text: "one" } });
    const lastId = person?.id;
    opening.close();
    await f.adapter.session();
    const first = f.adapter.lastSession;
    if (first === undefined) throw new Error("no session");
    first.emit({ type: "thinking", text: "old thought" });
    first.text("first reply");
    first.end();
    await chatEvent(f, "bot-helper", "message", 2);

    await f.api.sendMessage("bot-helper", { text: "two" });
    const second = await f.adapter.session();
    const seen = Promise.withResolvers<void>();
    const stop = f.chats.watchItems("bot-helper", (item) => {
      if (item.item.kind === "thinking" && item.item.text === "new thought") seen.resolve();
    });
    second.emit({ type: "thinking", text: "new thought" });
    await seen.promise;
    stop();

    const late = await follow(f, "bot-helper", lastId);
    expect((await late.next())?.data).toMatchObject({
      type: "message",
      message: { from: "agent", text: "first reply" },
    });
    expect((await late.next())?.data).toMatchObject({
      type: "message",
      message: { from: "person", text: "two" },
    });
    expect((await late.next())?.data).toEqual({
      type: "item",
      index: 0,
      at: 0,
      item: { kind: "thinking", text: "new thought" },
    });
    late.close();
    second.end();
    await f.stop();
  });

  test("a task's chat streams its state and step changes", async () => {
    const f = await httpFixture();
    const task = await openOne(f);
    const chat = await f.api.readChat(task);
    const stream = await follow(f, task, chat.lastEventId);
    f.alpha.tasks.finishWork(task);
    expect((await stream.until((event) => event.type === "task")).data).toMatchObject({
      type: "task",
      task: { id: task, state: "working", step: "check" },
    });
    f.alpha.tasks.checkPassed(task);
    expect((await stream.until((event) => event.type === "task")).data).toMatchObject({
      type: "task",
      task: { id: task, state: "pending", reason: "waiting for you to accept the task" },
    });
    stream.close();
    const bad = await raw(f, "GET", `/v1/chats/${task}/events`, f.token);
    expect(bad.status).toBe(200);
    await bad.body?.cancel();
    await f.stop();
  });
});

describe("the server's version", () => {
  test("is read as the server says it, and is absent when it cannot tell", async () => {
    for (const [version, answer] of [["0.7.2792", { version: "0.7.2792" }], [undefined, {}]] as const) {
      const f = await httpFixture(version === undefined ? {} : { version });
      expect(await f.api.readVersion()).toEqual(answer);
      await f.stop();
    }
  });
});

describe("the routes", () => {
  test("a path the description does not name is not served, and a wrong method is refused", async () => {
    const f = await httpFixture();
    expect((await raw(f, "GET", "/v1/history", f.token)).status).toBe(404);
    const wrong = await raw(f, "DELETE", "/v1/tasks", f.token);
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get("allow")).toBe("GET");
    await f.stop();
  });
});

describe("the order of what came at the same time", () => {
  test("tasks and the inbox are ordered by id when their times are equal", async () => {
    const f = await httpFixture();
    // Gathered project first, then bot; the ids order them the other way.
    const project = f.alpha.openTask({
      id: "zzzzzz-0001",
      owner: { type: "project", id: "alpha" },
      opener: { type: "chat", id: "bot-helper" },
      message: "do it",
      rules: {},
    });
    f.alpha.tasks.startQueued(undefined, { owner: { type: "project", id: "alpha" } });
    const bot = f.alpha.tasks.open({
      id: "000000-0001",
      owner: { type: "bot", id: "helper" },
      opener: { type: "chat", id: "bot-helper" },
      message: "read the mail",
      rules: {},
    });
    expect((await f.api.listTasks()).tasks.map((task) => task.id)).toEqual([bot.id, project.id]);

    toAcceptance(f, project.id);
    await f.api.sendMessage("bot-helper", { text: "hello" });
    await f.adapter.session();
    f.adapter.lastSession?.ask({ id: "q1", prompt: "Which one?", freeText: true });
    await chatEvent(f, "bot-helper", "question", 1);
    // The bot's chat ("bot-helper") comes before the task ("zzzzzz-0001").
    expect(
      (await f.api.readInbox()).items.map((item) =>
        item.kind === "task" ? item.task.id : item.kind === "question" ? item.chat : "login",
      ),
    ).toEqual(["bot-helper", project.id]);
    f.adapter.lastSession?.end();
    await f.stop();
  });
});
