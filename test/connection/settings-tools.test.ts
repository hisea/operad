/** The two settings tools: who is offered them, what they refuse, and that only the person's answer writes. */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  APPLY_CHOICE,
  createSessionToken,
  DECLINE_CHOICE,
  getSettingsChange,
  issueBotTools,
  openSettingsQuestions,
  saveBot,
  type Chats,
} from "../../src/index.ts";
import { messageJson } from "../../src/connection/shapes.ts";
import { BotSessions } from "../../src/tasks/bot-sessions.ts";
import { cleanupTempRoots } from "../support.ts";
import { call, chatTexts, fixture, ok, post, refused, type Fixture } from "./support.ts";

const ALPHA = {
  defaultQueue: "pi",
  defaultKind: "code",
  queues: { pi: { agents: ["fake"], places: 1 }, checks: { places: 1 } },
  kinds: {
    code: { queue: "pi", brief: "work.md", then: "check" },
    check: { run: ["true"], queue: "checks" },
  },
};

afterAll(cleanupTempRoots);

let open: Fixture | undefined;

afterEach(async () => {
  await open?.stop();
  open = undefined;
});

async function world(
  clock?: () => number,
): Promise<Fixture & { file: string; text: () => string; chat: string; token: string }> {
  const f = await fixture({
    ...(clock === undefined ? {} : { clock }),
    alpha: ALPHA,
    prepareFolder: (folder) => {
      mkdirSync(join(folder, ".operad", "brief"), { recursive: true });
      writeFileSync(join(folder, ".operad", "brief", "work.md"), "work\n");
      writeFileSync(join(folder, ".operad", "brief", "plan.md"), "plan\n");
    },
  });
  open = f;
  openSettingsQuestions({ store: f.store, chats: f.chats, served: () => f.served, log: (line) => f.logged.push(line) });
  const chat = "bot-helper";
  f.chats.open({ id: chat, agent: "fake", folder: f.alpha.projectPath });
  const file = join(f.alpha.projectPath, ".operad", "project.json");
  const { token } = createSessionToken(f.store, { session: chat, projects: ["alpha"] });
  return Object.assign(f, { file, text: () => readFileSync(file, "utf8"), chat, token });
}

async function toolNames(f: Fixture, token: string): Promise<string[]> {
  const response = await post(f.server.url, token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  const body = (await response.json()) as { result: { tools: { name: string }[] } };
  return body.result.tools.map((tool) => tool.name);
}

/**
 * What the server gives a scheduled run of the bot "helper": the run is opened by its schedule, and its session asks
 * `BotSessions.toolsFor` with the run's task id. Undefined when it gets no tools; else the token it got.
 */
async function scheduledRun(f: Fixture, now: { value: number }): Promise<() => string | undefined> {
  const home = join(f.root, "home");
  saveBot({ store: f.store, home }, { name: "helper", agent: "fake" });
  const own = createSessionToken(f.store, { session: "bot:helper", projects: [], bot: "helper" }).token;
  const daily = { days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], time: "09:00", zone: "UTC" };
  await ok(f, "open_task", { title: "Morning", text: "look", start: daily }, own);
  f.home.setProjectSettings("bot:helper", { defaultQueue: "default", queues: { default: { agents: ["fake"], places: 1 } } } as never);
  now.value += 2 * 86_400_000;
  const run = f.home.tick().opened[0];
  if (run === undefined) throw new Error("no run");
  const botTools = (bot: string, chat?: string) =>
    issueBotTools({ store: f.store, url: () => f.server.url, directory: join(f.root, "credentials") }, bot, chat);
  const sessions = new BotSessions(
    { store: f.store, home, adapters: [], projects: [], botTools },
    f.store,
    f.home,
    undefined,
    (line) => f.logged.push(line),
  );
  // The same source does give the bot's own chat the tools.
  const chat = sessions.toolsFor("bot-helper", "claude");
  expect(chat?.operad.tools).toContain("propose_settings_change");
  chat?.end();
  return () => {
    const args = sessions.toolsFor(run.id, "claude")?.operad.args;
    return args === undefined ? undefined : readFileSync(args[args.indexOf("--token-file") + 1] ?? "", "utf8");
  };
}

async function pendingIn(chats: Chats, chat: string) {
  return (await chats.get(chat))?.pending ?? [];
}

describe("who is offered the tools", () => {
  test("a session named after a bot's chat and a bot's own session are; a lead outside, one named after a project, a task's work agent, a bot's task session, its scheduled run, its review and its Dreaming are not", async () => {
    const now = { value: Date.parse("2026-03-02T12:00:00Z") };
    const f = await world(() => now.value);
    const run = await scheduledRun(f, now);
    const lead = (session: string) => () => createSessionToken(f.store, { session, projects: ["alpha"] }).token;
    const bot = (session: string, task = false) => () =>
      createSessionToken(f.store, { session, projects: [], bot: "helper", task }).token;
    const both = ["read_project_settings", "propose_settings_change"];
    // Each token is made right before it is used: a session has one, and a bot's chat and task session share the id.
    const table = [
      { token: () => f.token, offered: both },
      { token: bot("bot:helper"), offered: both },
      { token: bot("bot:helper.side"), offered: both },
      { token: lead("261219-abcd"), offered: [] },
      { token: lead("261219-abcd-2"), offered: [] },
      { token: lead("project-alpha"), offered: [] },
      { token: lead("lead"), offered: [] },
      { token: bot("bot:helper", true), offered: [] },
      // No tools at all, so no token to list any with.
      { token: run, offered: undefined },
      { token: bot("review:helper"), offered: [] },
      { token: bot("dreaming:helper"), offered: [] },
    ];
    for (const { token, offered } of table) {
      const given = token();
      const listed = given === undefined ? undefined : (await toolNames(f, given)).filter((name) => both.includes(name));
      expect(listed).toEqual(offered);
    }
  });

  test("a session that is not offered them cannot call them either", async () => {
    const f = await world();
    for (const input of [
      { session: "261219-abcd", projects: ["alpha"] },
      { session: "bot:helper", projects: [], bot: "helper", task: true },
    ]) {
      const { token } = createSessionToken(f.store, input);
      for (const name of ["read_project_settings", "propose_settings_change"]) {
        const response = await post(f.server.url, token, {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: { changes: ['/defaultQueue = "pi"'] } },
        });
        const body = (await response.json()) as { error?: { message: string } };
        expect(body.error?.message).toBe(`unknown tool "${name}"`);
      }
    }
    expect((await pendingIn(f.chats, "bot-helper")).length).toBe(0);
  });
});

describe("reading", () => {
  test("it reads the only project's settings and chains without naming it", async () => {
    const f = await world();
    const settings = await ok(f, "read_project_settings", {}, f.token);
    expect(settings.project).toBe("alpha");
    expect(settings.default_kind).toBe("code");
    const kinds = settings.kinds as { kind: string; chain: { kind: string; doer: string }[] }[];
    expect(kinds.map((kind) => kind.kind)).toEqual(["code", "check"]);
    expect(kinds[0]?.chain.map((link) => `${link.kind}:${link.doer}`)).toEqual(["code:agent", "check:exec"]);
    expect(settings.queues).toEqual([
      { queue: "pi", agents: [{ agent: "fake" }], places: 1 },
      { queue: "checks", agents: [], places: 1 },
    ]);
  });

  test("a bot's chat names the project, and one it has no token for does not exist", async () => {
    const f = await world();
    const bot = createSessionToken(f.store, { session: "bot-helper", projects: ["alpha"] }).token;
    expect((await ok(f, "read_project_settings", { project: "alpha" }, bot)).project).toBe("alpha");
    expect(await refused(f, "read_project_settings", { project: "beta" }, bot)).toBe('there is no project "beta"');
  });

  test("a file the reader refuses is said, and the settings in force are still shown", async () => {
    const f = await world();
    writeFileSync(f.file, f.text().replace('"then":"check"', '"then":"nowhere"'));
    const settings = await ok(f, "read_project_settings", {}, f.token);
    expect(String(settings.file_refused)).toContain("not a kind");
    expect(String(settings.file_refused)).not.toContain(f.alpha.projectPath);
    expect(settings.default_kind).toBe("code");
  });
});

describe("proposing", () => {
  test("it asks the person with the changed lines and writes nothing", async () => {
    const f = await world();
    const before = f.text();
    const receipt = await ok(
      f,
      "propose_settings_change",
      { changes: ["/queues/pi/places = 2"], reason: "two at once" },
      f.token,
    );
    expect(receipt.asked).toBe(true);
    expect(receipt.waits_for).toBe("person");
    expect(f.text()).toBe(before);
    const [question] = await pendingIn(f.chats, f.chat);
    expect(question?.id).toBe(receipt.question as string);
    expect(question?.choices?.map((choice) => choice.label)).toEqual([APPLY_CHOICE, DECLINE_CHOICE]);
    expect(question?.prompt).toContain("Change .operad/project.json of alpha?");
    expect(question?.prompt).toContain("two at once");
    expect(question?.prompt).toContain('+ {"remote":null');
    expect(question?.prompt).toContain('"places":2');
    expect(getSettingsChange(f.store, receipt.question as string)?.state).toBe("pending");
  });

  test("a chain change shows the chain before and after in the question", async () => {
    const f = await world();
    await ok(
      f,
      "propose_settings_change",
      {
        changes: [
          '/kinds/approve = {"person": true, "then": "code"}',
          '/kinds/plan = {"queue": "pi", "brief": "plan.md", "changes": false, "then": "approve"}',
          '/defaultKind = "plan"',
        ],
      },
      f.token,
    );
    const [question] = await pendingIn(f.chats, f.chat);
    expect(question?.prompt).toContain("Chain of a task that names no kind, before: code -> check (checks)");
    expect(question?.prompt).toContain(
      "Chain of a task that names no kind, after: plan -> approve (person) -> code -> check (checks)",
    );
  });

  test("an invalid change is refused with the reader's message and asks nothing", async () => {
    const f = await world();
    const message = await refused(f, "propose_settings_change", { changes: ['/kinds/code/then = "nowhere"'] }, f.token);
    expect(message).toBe('the project settings file ".operad/project.json" kinds.code.then: "nowhere" is not a kind');
    expect(await pendingIn(f.chats, f.chat)).toEqual([]);
    expect(await refused(f, "propose_settings_change", { changes: ["not a change"] }, f.token)).toContain(
      "is not a change",
    );
  });

  test("a loosening is refused with one line and asks nothing", async () => {
    const f = await world();
    for (const [change, setting] of [
      ["/openerMayAccept = true", "openerMayAccept"],
      ["/checks = remove", "checks"],
      ["/doneBy = \"checks\"", "doneBy"],
    ] as const) {
      const message = await refused(f, "propose_settings_change", { changes: [change] }, f.token);
      expect(message).toBe(`${setting}: only the person changes that, by editing .operad/project.json`);
    }
    expect(await pendingIn(f.chats, f.chat)).toEqual([]);
  });

  test("a chat that does not exist cannot be asked in", async () => {
    const f = await world();
    const stray = createSessionToken(f.store, { session: "bot-nobody", projects: ["alpha"] }).token;
    expect(await refused(f, "propose_settings_change", { changes: ["/queues/pi/places = 2"] }, stray)).toBe(
      'there is no chat "bot-nobody" to ask the person in',
    );
  });
});

describe("a bot's own session", () => {
  const own = (f: Fixture, session = "bot:helper") =>
    createSessionToken(f.store, { session, projects: [], bot: "helper" }).token;

  test("proposes a change, the person answers in the bot's chat and the file is written", async () => {
    const f = await world();
    const before = f.text();
    const token = own(f);
    const { question } = await ok(f, "propose_settings_change", { project: "alpha", changes: ["/queues/pi/places = 2"] }, token);
    expect(f.text()).toBe(before);
    expect((await pendingIn(f.chats, f.chat)).map((item) => item.id)).toEqual([question as string]);
    expect(await f.chats.answerQuestion(f.chat, question as string, { choices: [APPLY_CHOICE] })).toBe(true);
    expect(f.text()).toBe(
      before.replace('"pi":{"agents":["fake"],"places":1}', '"pi":{"agents":["fake"],"places":2}'),
    );
  });

  test.each([
    { name: "applied", choice: APPLY_CHOICE, edited: false, told: "Changed .operad/project.json.", added: undefined },
    { name: "not applied by the person", choice: DECLINE_CHOICE, edited: false, told: "Did not change .operad/project.json.", added: undefined },
    {
      name: "not written because the file changed",
      choice: APPLY_CHOICE,
      edited: true,
      told: "Did not change .operad/project.json: the file changed after the proposal.",
      added: "Ask again if the person still wants it.",
    },
  ])("the bot is told and goes on when the change is $name", async ({ choice, edited, told, added }) => {
    const f = await world();
    const { question } = await ok(f, "propose_settings_change", { project: "alpha", changes: ["/queues/pi/places = 2"] }, own(f));
    if (edited) writeFileSync(f.file, f.text().replace('"remote":null', '"remote":null,"name":"edited"'));
    const woken = Promise.withResolvers<string>();
    const start = f.adapter.start.bind(f.adapter);
    f.adapter.start = (request) => {
      woken.resolve(request.prompt);
      return start(request);
    };
    expect(await f.chats.answerQuestion(f.chat, question as string, { choices: [choice] })).toBe(true);
    const prompt = await woken.promise;
    expect(prompt).toContain(told);
    if (added !== undefined) expect(prompt).toContain(added);
    const messages = (await f.chats.get(f.chat))?.messages ?? [];
    expect(messages.map((message) => [message.sender?.type, message.role === "note", message.text, message.appended])).toEqual([
      ["server", false, told, added],
    ]);
    // The line is for the bot alone: no app is given it.
    expect(messages.map((message) => JSON.stringify(messageJson(message)).includes("Ask again"))).toEqual([false]);
  });

  test("asks in the chat beside its own where it was asked", async () => {
    const f = await world();
    f.chats.open({ id: "bot-helper.side", agent: "fake", folder: f.alpha.projectPath });
    const token = own(f, "bot:helper.side");
    const { question } = await ok(f, "propose_settings_change", { project: "alpha", changes: ["/queues/pi/places = 2"] }, token);
    expect((await pendingIn(f.chats, "bot-helper.side")).length).toBe(1);
    expect(await pendingIn(f.chats, f.chat)).toEqual([]);
    await f.chats.answerQuestion("bot-helper.side", question as string, { choices: [APPLY_CHOICE] });
    expect((await chatTexts(f, "bot-helper.side", 1))[0]).toBe("Changed .operad/project.json.");
    expect((await f.chats.get(f.chat))?.messages).toEqual([]);
  });

  test("sees every project, so it must name one, and one that is not there is said", async () => {
    const f = await world();
    const token = own(f);
    expect(await refused(f, "propose_settings_change", { changes: ["/queues/pi/places = 2"] }, token)).toBe("name the project");
    expect(await refused(f, "read_project_settings", { project: "gamma" }, token)).toBe('there is no project "gamma"');
    expect(await pendingIn(f.chats, f.chat)).toEqual([]);
  });

  test("cannot answer the question it asked", async () => {
    const f = await world();
    const before = f.text();
    const token = own(f);
    const { question } = await ok(f, "propose_settings_change", { project: "alpha", changes: ["/queues/pi/places = 2"] }, token);
    expect(
      await f.chats.answerQuestion(f.chat, question as string, { choices: [APPLY_CHOICE] }, { relayedBy: token }),
    ).toBe(false);
    const response = await post(f.server.url, token, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "answer_question", arguments: { task: f.chat, question: question as string, choice: APPLY_CHOICE } },
    });
    const body = (await response.json()) as { error?: { message: string } };
    expect(body.error?.message).toBe('unknown tool "answer_question"');
    expect(f.text()).toBe(before);
    expect((await pendingIn(f.chats, f.chat)).length).toBe(1);
  });
});

describe("the person's answer", () => {
  test("applying writes the change in place, keeps the other bytes and is recorded in the chat", async () => {
    const f = await world();
    const before = f.text();
    const { question } = await ok(f, "propose_settings_change", { changes: ["/queues/pi/places = 2"] }, f.token);
    expect(await f.chats.answerQuestion(f.chat, question as string, { choices: [APPLY_CHOICE] })).toBe(true);
    expect(f.text()).toBe(
      before.replace('"pi":{"agents":["fake"],"places":1}', '"pi":{"agents":["fake"],"places":2}'),
    );
    expect(getSettingsChange(f.store, question as string)?.state).toBe("applied");
    const chat = await f.chats.get(f.chat);
    expect(chat?.pending).toEqual([]);
    expect(chat?.answered.find((item) => item.id === question)?.answer.choices).toEqual([APPLY_CHOICE]);
    // An operator's session named after the chat: a note, and no message that would start a reply.
    expect(chat?.messages.map((message) => [message.role, message.text])).toEqual([["note", "Changed .operad/project.json."]]);
    expect(f.alpha.settings().queues["pi"]?.places).toBe(1);
  });

  test("not applying writes nothing and says so", async () => {
    const f = await world();
    const before = f.text();
    const { question } = await ok(f, "propose_settings_change", { changes: ["/queues/pi/places = 2"] }, f.token);
    expect(await f.chats.answerQuestion(f.chat, question as string, { choices: [DECLINE_CHOICE] })).toBe(true);
    expect(f.text()).toBe(before);
    expect(getSettingsChange(f.store, question as string)?.state).toBe("declined");
    const chat = await f.chats.get(f.chat);
    expect(chat?.messages.some((message) => message.text === "Did not change .operad/project.json.")).toBe(true);
  });

  test("a skipped question and a text answer do not apply", async () => {
    const f = await world();
    const before = f.text();
    const first = await ok(f, "propose_settings_change", { changes: ["/queues/pi/places = 2"] }, f.token);
    expect(await f.chats.answerQuestion(f.chat, first.question as string, { skipped: true })).toBe(true);
    const second = await ok(f, "propose_settings_change", { changes: ["/queues/pi/places = 3"] }, f.token);
    expect(await f.chats.answerQuestion(f.chat, second.question as string, { text: "yes" })).toBe(true);
    expect(f.text()).toBe(before);
  });

  test("a file edited after the proposal is not overwritten: the proposal is out of date", async () => {
    const f = await world();
    const { question } = await ok(f, "propose_settings_change", { changes: ["/queues/pi/places = 2"] }, f.token);
    const edited = f.text().replace('"remote":null', '"remote":null,"name":"edited"');
    writeFileSync(f.file, edited);
    expect(await f.chats.answerQuestion(f.chat, question as string, { choices: [APPLY_CHOICE] })).toBe(true);
    expect(f.text()).toBe(edited);
    expect(getSettingsChange(f.store, question as string)?.state).toBe("out-of-date");
    const chat = await f.chats.get(f.chat);
    expect(
      chat?.messages.some(
        (message) =>
          message.text === "Did not change .operad/project.json: the file changed after the proposal.",
      ),
    ).toBe(true);
  });

  test("of two proposals on one file, the second is out of date once the first is applied", async () => {
    const f = await world();
    const first = await ok(f, "propose_settings_change", { changes: ["/queues/pi/places = 2"] }, f.token);
    const second = await ok(f, "propose_settings_change", { changes: ["/queues/checks/places = 4"] }, f.token);
    await f.chats.answerQuestion(f.chat, first.question as string, { choices: [APPLY_CHOICE] });
    const afterFirst = f.text();
    await f.chats.answerQuestion(f.chat, second.question as string, { choices: [APPLY_CHOICE] });
    expect(f.text()).toBe(afterFirst);
    expect(getSettingsChange(f.store, second.question as string)?.state).toBe("out-of-date");
  });

  test("a question is answered once", async () => {
    const f = await world();
    const { question } = await ok(f, "propose_settings_change", { changes: ["/queues/pi/places = 2"] }, f.token);
    expect(await f.chats.answerQuestion(f.chat, question as string, { choices: [APPLY_CHOICE] })).toBe(true);
    expect(await f.chats.answerQuestion(f.chat, question as string, { choices: [APPLY_CHOICE] })).toBe(false);
  });

  test("a session cannot answer it: not by relaying and not with answer_question", async () => {
    const f = await world();
    const before = f.text();
    const { question } = await ok(f, "propose_settings_change", { changes: ["/queues/pi/places = 2"] }, f.token);
    expect(
      await f.chats.answerQuestion(f.chat, question as string, { choices: [APPLY_CHOICE] }, { relayedBy: f.token }),
    ).toBe(false);
    const answer = await call(f, "answer_question", { task: f.chat, question: question as string, choice: APPLY_CHOICE });
    expect(answer.isError).toBe(true);
    expect(f.text()).toBe(before);
    expect((await pendingIn(f.chats, f.chat)).length).toBe(1);
  });
});
