// "Allow all in this chat" (ADR 0002 D2): which question offers it, and what choosing it changes. The sessions here
// are the runtime the process adapters share, so a question is made as an agent's call makes it.
import { afterAll, describe, expect, test } from "bun:test";
import type { AgentAdapter, AgentResumeRequest, AgentSession, AgentStartRequest } from "../../src/agents/adapter.ts";
import { SessionRuntime } from "../../src/agents/runtime/session.ts";
import type { CallQuestion } from "../../src/agents/worker/io.ts";
import type { AccessLevel } from "../../src/agents/access/index.ts";
import { offersAllowAll, openBots, type Bot } from "../../src/bots/index.ts";
import { openWorld, makeProject } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { chatEvent, httpFixture, raw, type HttpFixture } from "./http-support.ts";

afterAll(cleanupTempRoots);

const ALL = "Allow all in this chat";
const command = (value: string): CallQuestion => ({ kind: "command", value });

/** An agent whose sessions are the shared runtime, under the fixture's agent name. */
class AskingAdapter implements AgentAdapter {
  readonly name = "fake";
  readonly requests: AgentStartRequest[] = [];
  private readonly unread: SessionRuntime[] = [];
  private readonly waiting: ((runtime: SessionRuntime) => void)[] = [];

  start(request: AgentStartRequest): Promise<AgentSession> {
    this.requests.push(request);
    const runtime = new SessionRuntime();
    const waiter = this.waiting.shift();
    if (waiter === undefined) this.unread.push(runtime);
    else waiter(runtime);
    return Promise.resolve(runtime);
  }

  resume(request: AgentResumeRequest): Promise<AgentSession> {
    return this.start(request);
  }

  session(): Promise<SessionRuntime> {
    const ready = this.unread.shift();
    if (ready !== undefined) return Promise.resolve(ready);
    return new Promise((resolve) => this.waiting.push(resolve));
  }
}

/** The bot's chat with a reply that runs. */
async function replying(): Promise<{ readonly f: HttpFixture; readonly adapter: AskingAdapter; readonly session: SessionRuntime }> {
  // Which chats offer it is the runner's rule, tested below.
  const f = await httpFixture({}, [], undefined, undefined, (chat) => chat === "bot-helper");
  const adapter = new AskingAdapter();
  f.chats.setAdapters([adapter]);
  await f.api.sendMessage("bot-helper", { text: "go" });
  return { f, adapter, session: await adapter.session() };
}

/** The `count`th question of the chat, once it is stored. */
async function asked(f: HttpFixture, count: number) {
  await chatEvent(f, "bot-helper", "question", count);
  const chat = await f.api.readChat("bot-helper");
  const question = chat.questions.at(-1);
  if (question === undefined) throw new Error("no open question");
  return question;
}

const labels = (question: { readonly choices?: readonly { readonly label: string }[] | undefined }): readonly string[] =>
  (question.choices ?? []).map((choice) => choice.label);

describe("which question offers it", () => {
  const rows: { readonly title: string; readonly call: CallQuestion; readonly offered: readonly string[] }[] = [
    { title: "a command", call: command("pwd"), offered: ["allow_once", ALL, "reject_once"] },
    { title: "a path", call: { kind: "path", value: "/elsewhere/a", tool: "write" }, offered: ["allow_once", "reject_once"] },
    { title: "a send outward", call: { kind: "command", value: "curl x", outward: { kind: "command", target: "x" } }, offered: ["send_once", "reject_once"] },
  ];

  for (const { title, call, offered } of rows) test(`in a bot's chat, ${title}`, async () => {
    const { f, session } = await replying();
    void session.askCall(call);
    expect(labels(await asked(f, 1))).toEqual([...offered]);
    session.end("done");
    await f.stop();
  });

  test("in a bot's chat, a form offers its own choices", async () => {
    const { f, session } = await replying();
    void session.askForm({ questions: [{ id: "a", text: "Which?", choices: [{ label: "one" }, { label: "two" }] }], session: "s" });
    expect(labels(await asked(f, 1))).toEqual(["one", "two"]);
    session.end("done");
    await f.stop();
  });

  const bot: Bot = { id: "helper", name: "helper", agent: "fake", folder: "/work", ownFolder: "/work", skillPaths: [], createdAt: 0, updatedAt: 0 };
  const rule: { readonly title: string; readonly bot: Bot | undefined; readonly task: boolean; readonly carried: readonly AccessLevel[]; readonly offered: boolean }[] = [
    { title: "a chat of a bot, an agent that carries full access", bot, task: false, carried: ["edits", "full"], offered: true },
    { title: "a chat of a bot, an agent that cannot carry full access", bot, task: false, carried: ["plan", "edits"], offered: false },
    { title: "a chat of no bot", bot: undefined, task: false, carried: ["full"], offered: false },
    { title: "the chat of a task or a review", bot, task: true, carried: ["full"], offered: false },
  ];

  for (const row of rule) {
    test(row.title, () => {
      expect(offersAllowAll({ bot: row.bot, task: row.task }, row.carried)).toBe(row.offered);
    });
  }

  test("the server's own runner offers it in the chats of a bot that exists, never in a task's or a review's, whatever the id", async () => {
    const root = await tempRoot();
    makeProject(`${root}/p`, {});
    const world = openWorld({ root, follow: false });
    openBots({ store: world.store, home: `${root}/home` }).apply({ name: "helper", agent: "fake" });
    // Ids that look like a bot's chat: a generated id never does, and access must not rest on that.
    const task = { owner: { type: "project", id: "p" }, opener: { type: "session", id: "lead" }, message: "do it" } as const;
    world.project().openTask({ ...task, id: "bot-helper.task", title: "a task" });
    world.project().openTask({ ...task, id: "bot-helper.review", title: "a review", review: { of: "bot-helper.task", commit: "abc" } });
    // Closed, so the runner starts no session of its own for them; they stay stored tasks.
    world.runner.tasks.close("bot-helper.task");
    world.runner.tasks.close("bot-helper.review");
    const adapter = new AskingAdapter();
    world.runner.chats.setAdapters([adapter]);
    const rows = [
      { chat: "bot-helper", offered: true },
      { chat: "bot-helper.topic", offered: true },
      { chat: "bot-helper.task", offered: false },
      { chat: "bot-helper.review", offered: false },
      { chat: "bot-nobody", offered: false },
      { chat: "task-1", offered: false },
    ];
    for (const { chat, offered } of rows) {
      world.runner.chats.open({ id: chat, agent: "fake", folder: root });
      const stream = world.runner.chats.stream(chat);
      const round = world.runner.chats.sendMessage(chat, { text: "go" });
      const session = await adapter.session();
      const answered = session.askCall(command("pwd"));
      for await (const event of stream) {
        if (event.type !== "question") continue;
        expect({ chat, choices: labels(event.question) }).toEqual({ chat, choices: offered ? ["allow_once", ALL, "reject_once"] : ["allow_once", "reject_once"] });
        if (!offered) {
          // Named all the same, it allows nothing and raises nothing.
          await world.runner.chats.answerQuestion(chat, event.question.id, { choices: [ALL] });
          expect((await answered).decision).toBe("deny");
          expect(await world.runner.chats.chosen(chat)).toEqual({});
        }
        break;
      }
      stream.close();
      session.end("done");
      await round;
    }
    await world.runner.stop();
    world.store.close();
  });
});

describe("choosing it", () => {
  test("lets the command run and sets the chat's access, not the bot's or another chat's", async () => {
    const { f, adapter, session } = await replying();
    const bot = await f.api.readBot("helper");
    f.chats.open({ id: "bot-helper.other", agent: "fake", folder: f.root });
    const answered = session.askCall(command("pwd"));
    const question = await asked(f, 1);
    await f.api.answerQuestion("bot-helper", question.id, { choice: ALL });
    expect(await answered).toEqual({ decision: "allow" });
    const chat = await f.api.readChat("bot-helper");
    expect(chat.settings?.access).toEqual({ value: "full", isDefault: false });
    // The person's answer is kept as they gave it.
    expect(chat.answered.map((item) => item.answer.choices)).toEqual([[ALL]]);
    expect(await f.api.readBot("helper")).toEqual(bot);
    expect(await f.chats.chosen("bot-helper.other")).toEqual({});
    session.end("done", { sessionId: "s-1" });
    await chatEvent(f, "bot-helper", "message", 2);
    // The next reply starts at full; put back where the access is chosen, it asks and offers again.
    await f.api.sendMessage("bot-helper", { text: "on" });
    const second = await adapter.session();
    expect(adapter.requests.at(-1)?.access).toMatchObject({ level: "full" });
    second.end("done", { sessionId: "s-1" });
    await chatEvent(f, "bot-helper", "message", 4);
    await f.api.changeChatSettings("bot-helper", { access: null });
    await f.api.sendMessage("bot-helper", { text: "again" });
    const third = await adapter.session();
    void third.askCall(command("pwd"));
    expect(labels(await asked(f, 2))).toContain(ALL);
    third.end("done");
    await f.stop();
  });

  test("covers the reply that runs: its other command questions are not asked, what full access asks still is", async () => {
    const { f, session } = await replying();
    const first = session.askCall(command("pwd"));
    const question = await asked(f, 1);
    // Open beside the first, as two calls at once are.
    const beside = session.askCall(command("env"));
    await asked(f, 2);
    await f.api.answerQuestion("bot-helper", question.id, { choice: ALL });
    expect(await first).toEqual({ decision: "allow" });
    expect(await beside).toEqual({ decision: "allow" });
    expect(await session.askCall(command("ls"))).toEqual({ decision: "allow" });
    const chat = await f.api.readChat("bot-helper");
    expect(chat.questions).toEqual([]);
    // The later one was never a question of the chat.
    expect(chat.answered).toHaveLength(2);

    void session.askCall({ kind: "command", value: "git push", outward: { kind: "repository", target: "origin/main" } });
    const send = await asked(f, 3);
    expect(labels(send)).toEqual(["send_once", "reject_once"]);
    void session.askCall({ kind: "path", value: "/elsewhere/a", tool: "write" });
    expect(labels(await asked(f, 4))).toEqual(["allow_once", "reject_once"]);
    // The server answers only what full access would let run: this is asked about, whoever asked it.
    void session.askCall(command("sudo ls"));
    await asked(f, 5);
    session.end("done");
    await f.stop();
  });

  test("access put back while the reply runs counts for that reply; a change of the model alone does not", async () => {
    const { f, session } = await replying();
    let count = 0;
    for (const back of ["edits", null] as const) {
      const first = session.askCall(command("pwd"));
      await f.api.answerQuestion("bot-helper", (await asked(f, ++count)).id, { choice: ALL });
      expect(await first).toEqual({ decision: "allow" });
      await f.api.changeChatSettings("bot-helper", { model: "small" });
      expect(await session.askCall(command("ls"))).toEqual({ decision: "allow" });
      await f.api.changeChatSettings("bot-helper", { access: back });
      void session.askCall(command("env"));
      const again = await asked(f, ++count);
      expect(labels(again)).toContain(ALL);
      await f.api.answerQuestion("bot-helper", again.id, { allow: false });
    }
    session.end("done");
    await f.stop();
  });

  test("an app that does not know it allows once or refuses, and the access stays", async () => {
    const { f, session } = await replying();
    const once = session.askCall(command("pwd"));
    await f.api.answerQuestion("bot-helper", (await asked(f, 1)).id, { allow: true });
    expect(await once).toEqual({ decision: "allow" });
    const refused = session.askCall(command("env"));
    await f.api.answerQuestion("bot-helper", (await asked(f, 2)).id, { allow: false });
    expect((await refused).decision).toBe("deny");
    expect((await f.api.readChat("bot-helper")).settings?.access).toEqual({ value: "edits", isDefault: true });
    session.end("done");
    await f.stop();
  });

  test("no session can choose it", async () => {
    const { f, session } = await replying();
    void session.askCall(command("pwd"));
    const { id } = await asked(f, 1);
    await expect(f.chats.answerQuestion("bot-helper", id, { choices: [ALL] }, { relayedBy: "lead" })).rejects.toThrow(
      'only a person can choose "Allow all in this chat"',
    );
    const path = `/v1/chats/bot-helper/questions/${id}/answer`;
    expect((await raw(f, "POST", path, f.session, JSON.stringify({ choice: ALL }))).status).toBe(401);
    const chat = await f.api.readChat("bot-helper");
    expect(chat.settings?.access).toEqual({ value: "edits", isDefault: true });
    expect(chat.questions.map((question) => question.id)).toEqual([id]);
    session.end("done");
    await f.stop();
  });
});
