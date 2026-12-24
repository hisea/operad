// "Allow all in this chat" (ADR 0002 D2): which question offers it, and what choosing it changes. The sessions here
// are the runtime the process adapters share, so a question is made as an agent's call makes it.
import { afterAll, describe, expect, test } from "bun:test";
import type { AgentAdapter, AgentResumeRequest, AgentSession, AgentStartRequest } from "../../src/agents/adapter.ts";
import { SessionRuntime } from "../../src/agents/runtime/session.ts";
import type { CallQuestion } from "../../src/agents/worker/io.ts";
import { offersAllowAll } from "../../src/bots/index.ts";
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
  const f = await httpFixture({}, [], undefined, undefined, offersAllowAll);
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

  test("a bot's chats only, and only for an agent that can carry full access", () => {
    expect(["bot-ada", "bot-ada.topic", "261223-bcbe", "project-alpha"].map((chat) => offersAllowAll(chat, "claude"))).toEqual([true, true, false, false]);
  });

  test("the server's own runner offers it in a bot's chat and not in a task's", async () => {
    const root = await tempRoot();
    makeProject(`${root}/p`, {});
    const world = openWorld({ root, follow: false });
    const adapter = new AskingAdapter();
    world.runner.chats.setAdapters([adapter]);
    const offered: (readonly string[])[] = [];
    for (const id of ["bot-helper", "task-1"]) {
      world.runner.chats.open({ id, agent: "fake", folder: root });
      const stream = world.runner.chats.stream(id);
      const round = world.runner.chats.sendMessage(id, { text: "go" });
      const session = await adapter.session();
      void session.askCall(command("pwd"));
      for await (const event of stream) {
        if (event.type !== "question") continue;
        offered.push(labels(event.question));
        break;
      }
      stream.close();
      session.end("done");
      await round;
    }
    expect(offered).toEqual([["allow_once", ALL, "reject_once"], ["allow_once", "reject_once"]]);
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
