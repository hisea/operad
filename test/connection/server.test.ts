import { afterAll, describe, expect, test } from "bun:test";
import {
  TOOLS,
  createSessionToken,
  listSessionTokens,
  markSessionTokenUsed,
  revokeSessionToken,
  verifySessionToken,
} from "../../src/index.ts";
import { cleanupTempRoots } from "../support.ts";
import { call, fixture, listen, ok, open, post, refused, runningChat } from "./support.ts";

afterAll(cleanupTempRoots);

const ping = { jsonrpc: "2.0", id: 1, method: "ping" };

describe("tokens", () => {
  test("a request without a valid token gets 401", async () => {
    const f = await fixture();
    for (const token of [undefined, "operad_wrong"]) {
      expect((await post(f.server.url, token, ping)).status).toBe(401);
      const stream = await fetch(f.server.url, {
        headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
      });
      expect(stream.status).toBe(401);
    }
    expect((await post(f.server.url, f.token, ping)).status).toBe(200);
    revokeSessionToken(f.store, "lead");
    expect((await post(f.server.url, f.token, ping)).status).toBe(401);
    await f.stop();
  });

  test("only a hash is stored, one token per session, and nothing logs it", async () => {
    const f = await fixture();
    const stored = JSON.stringify(f.store.get("mcp-token", "lead"));
    expect(stored).not.toContain(f.token);
    expect(listSessionTokens(f.store).map((grant) => [grant.session, [...grant.projects]])).toEqual([
      ["lead", ["alpha"]],
    ]);
    const { token: newer } = createSessionToken(f.store, { session: "lead", projects: ["beta"] });
    expect(verifySessionToken(f.store, f.token)).toBeUndefined();
    expect(verifySessionToken(f.store, newer)?.projects).toEqual(["beta"]);
    await post(f.server.url, newer, "{not json");
    await post(f.server.url, newer, { jsonrpc: "2.0", id: 2, method: "nothing" });
    expect(f.logged.join("\n")).not.toContain("operad_");
    await f.stop();
  });

  test("a token reaches only its own projects", async () => {
    const f = await fixture();
    const other = createSessionToken(f.store, { session: "other", projects: ["beta"] }).token;
    const theirs = String(
      (await ok(f, "open_task", { project: "beta", title: "b", text: "b" }, other)).task,
    );
    const projects = (await ok(f, "list_projects")).projects as { project: string }[];
    expect(projects.map((item) => item.project)).toEqual(["alpha"]);
    expect((await ok(f, "list_tasks")).tasks).toEqual([]);
    expect(await refused(f, "list_tasks", { project: "beta" })).toBe('there is no project "beta"');
    expect(await refused(f, "open_task", { project: "beta", title: "x", text: "x" })).toBe(
      'there is no project "beta"',
    );
    for (const name of ["read_task", "close_task", "run_checks_again"]) {
      expect(await refused(f, name, { task: theirs })).toBe(`there is no task "${theirs}"`);
    }
    expect(
      await refused(f, "open_task", { project: "alpha", title: "x", text: "x", after: [theirs] }),
    ).toBe(`there is no task "${theirs}"`);
    await f.stop();
  });
});

describe("the protocol", () => {
  test("initialize declares the channel, lists the tools and accepts notifications", async () => {
    const f = await fixture();
    const init = (await (
      await post(f.server.url, f.token, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} })
    ).json()) as { result: { capabilities: Record<string, unknown> } };
    expect(init.result.capabilities).toEqual({
      tools: { listChanged: true },
      experimental: { "claude/channel": {} },
    });
    const listed = (await (
      await post(f.server.url, f.token, { jsonrpc: "2.0", id: 2, method: "tools/list" })
    ).json()) as { result: { tools: { name: string }[] } };
    expect(listed.result.tools.map((tool) => tool.name)).toEqual([
      "list_projects",
      "list_tasks",
      "queue_status",
      "today",
      "doctor",
      "read_task",
      "open_task",
      "open_review",
      "reply_to_task",
      "answer_question",
      "rename_task",
      "report_on_task",
      "accept_task",
      "dismiss_findings",
      "close_task",
      "move_task_to_front",
      "run_checks_again",
      "list_inbox",
      "list_scheduled",
      "pause_scheduled",
      "resume_scheduled",
      "run_scheduled_now",
      "change_schedule",
      "search_manual",
      "read_manual",
    ]);
    const notified = await post(f.server.url, f.token, {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    expect(notified.status).toBe(202);
    await expect(call(f, "open_task", { project: "alpha" })).rejects.toThrow("missing required argument");
    await f.stop();
  });
});

describe("tools", () => {
  test("list_tasks' description names the waiting reason on a working task", () => {
    const list = TOOLS.find((tool) => tool.name === "list_tasks");
    expect(list?.description).toContain(
      "reason a queued or pending task waits, or why a working task waits",
    );
  });

  test("opening says what happened: working, or queued with why", async () => {
    const f = await fixture();
    const first = await ok(f, "open_task", { project: "alpha", title: "one", text: "do one" });
    expect(first).toEqual({ task: expect.any(String), state: "working", step: "work" });
    const second = await ok(f, "open_task", { project: "alpha", title: "two", text: "do two" });
    expect(second).toEqual({
      task: expect.any(String),
      state: "queued",
      reason: 'queue "default" is full',
    });
    expect(f.alpha.tasks.get(String(first.task))?.opener).toEqual({ type: "session", id: "lead" });
    expect((await ok(f, "list_tasks", { state: "queued" })).tasks).toEqual([
      { task: second.task, project: "alpha", title: "two", queue: "default", state: "queued", reason: 'queue "default" is full' },
    ]);
    await f.stop();
  });

  test("a session cannot make its own task done by itself or accept it unasked", async () => {
    const f = await fixture();
    expect(
      await refused(f, "open_task", { project: "alpha", title: "x", text: "x", done: "checks" }),
    ).toContain("wait to be accepted");
    const task = await open(f, "one");
    f.alpha.tasks.finishWork(task);
    f.alpha.tasks.checkPassed(task);
    expect(await refused(f, "accept_task", { task })).toContain("not authorised");
    expect((await ok(f, "list_inbox")).inbox).toEqual([
      {
        task,
        project: "alpha",
        title: "one",
        queue: "default",
        state: "pending",
        reason: "waiting for you to accept the task",
        waits_for: "person",
      },
    ]);
    await f.stop();
  });

  test("an authorised opener accepts its own task, and nobody else's session does", async () => {
    const f = await fixture({ alpha: { openerMayAccept: true } });
    const task = await open(f, "one");
    f.alpha.tasks.finishWork(task);
    f.alpha.tasks.checkPassed(task);
    expect(((await ok(f, "list_inbox")).inbox as { waits_for: string }[])[0]?.waits_for).toBe("you");
    const other = createSessionToken(f.store, { session: "other", projects: ["alpha"] }).token;
    expect(await refused(f, "accept_task", { task }, other)).toContain("only the opener");
    expect(await refused(f, "move_task_to_front", { task }, other)).toContain("only the opener");
    expect(await ok(f, "accept_task", { task })).toEqual({ task, state: "working", step: "merge" });
    await f.stop();
  });

  test("closing starts what was waiting, and moving to the front reorders the queue", async () => {
    const f = await fixture();
    const first = await open(f, "one");
    const second = await open(f, "two");
    const third = await open(f, "three");
    await ok(f, "move_task_to_front", { task: third });
    expect(await ok(f, "close_task", { task: first })).toEqual({ task: first, state: "closed" });
    expect(f.alpha.tasks.get(third)?.state).toBe("working");
    expect(f.alpha.tasks.get(second)?.state).toBe("queued");
    await f.stop();
  });

  test("checks are run again for a task that failed them", async () => {
    const f = await fixture();
    const task = await open(f, "one");
    for (let round = 0; round < 2; round += 1) {
      f.alpha.tasks.finishWork(task);
      f.alpha.tasks.checkFailed(task, "red");
    }
    expect(f.alpha.tasks.get(task)?.state).toBe("pending");
    expect(await ok(f, "run_checks_again", { task })).toEqual({ task, state: "working", step: "check" });
    expect(f.alpha.tasks.get(task)?.fails).toBe(0);
    await f.stop();
  });

  test("a task reads back its rules, instructions, reports and result", async () => {
    const f = await fixture();
    const task = await open(f, "one");
    await ok(f, "report_on_task", { task, text: "half way" });
    const read = await ok(f, "read_task", { task });
    expect(read).toMatchObject({
      task,
      title: "one",
      state: "working",
      step: "work",
      opened_by_you: true,
      rules: { after: [], queue: "default", checks: ["true"], done: "accept", opener_may_accept: false },
      instructions: [{ text: "do one" }],
      reports: [{ text: "half way", silent: false }],
    });
    await f.stop();
  });

  test("the inbox lists a pending task and an open question, and list_pending is gone", async () => {
    const f = await fixture();
    const waiting = await open(f, "waiting");
    f.alpha.tasks.finishWork(waiting);
    f.alpha.tasks.checkPassed(waiting);
    const asking = await open(f, "asking");
    const { session, round } = await runningChat(f, asking);
    const stream = f.chats.stream(asking);
    session.ask({ id: "q1", prompt: "Which branch?", freeText: true });
    for await (const event of stream) {
      if (event.type === "question") break;
    }
    const inbox = await ok(f, "list_inbox");
    const items = inbox.inbox as Record<string, unknown>[];
    expect(items).toHaveLength(2);
    expect(items).toEqual(
      expect.arrayContaining([
        {
          task: asking,
          project: "alpha",
          title: "asking",
          queue: "default",
          state: "working",
          step: "work",
          question: "Which branch?",
          question_id: "q1",
          waits_for: "person",
        },
        {
          task: waiting,
          project: "alpha",
          title: "waiting",
          queue: "default",
          state: "pending",
          reason: "waiting for you to accept the task",
          waits_for: "person",
        },
      ]),
    );
    const listed = (await (
      await post(f.server.url, f.token, { jsonrpc: "2.0", id: 1, method: "tools/list" })
    ).json()) as { result: { tools: { name: string }[] } };
    expect(listed.result.tools.map((tool) => tool.name)).not.toContain("list_pending");
    stream.close();
    session.end("done");
    await round;
    await f.stop();
  });
});

describe("events", () => {
  test("pending, done and closed reach the opener with the task's last message", async () => {
    const f = await fixture();
    const stream = await listen(f);
    const task = await open(f, "one");
    const { session, round } = await runningChat(f, task);
    session.text("I changed the parser.");
    session.end("done");
    await round;
    f.alpha.tasks.finishWork(task);
    f.alpha.tasks.checkPassed(task);
    expect(await stream.next()).toEqual({
      content: `${task} "one" is pending: waiting for you to accept the task\n\nI changed the parser.`,
      meta: { id: task, project: "alpha", state: "pending", reason: "waiting" },
    });
    f.alpha.tasks.accept(task, "person");
    f.alpha.tasks.completeMerge(task);
    expect((await stream.next())?.meta).toEqual({ id: task, project: "alpha", state: "done", reason: "ended" });
    const second = await open(f, "two");
    f.alpha.tasks.close(second);
    expect((await stream.next())?.meta).toEqual({
      id: second,
      project: "alpha",
      state: "closed",
      reason: "ended",
    });
    stream.close();
    await f.stop();
  });

  test("a silent report notifies nobody and stays in the task; another report does", async () => {
    const f = await fixture();
    const stream = await listen(f);
    const task = await open(f, "one");
    expect(await ok(f, "report_on_task", { task, text: "routine", silent: true })).toEqual({
      task,
      state: "working",
      step: "work",
      recorded: true,
      silent: true,
    });
    await ok(f, "report_on_task", { task, text: "found a bug" });
    expect((await stream.next())?.content).toBe(`${task} "one" reports:\n\nfound a bug`);
    expect(f.alpha.tasks.get(task)?.reports?.map((report) => report.text)).toEqual(["routine", "found a bug"]);
    stream.close();
    await f.stop();
  });

  test("what happened while away is told once on connect, to the opener only", async () => {
    const f = await fixture();
    const other = createSessionToken(f.store, { session: "other", projects: ["alpha"] }).token;
    const task = await open(f, "one");
    f.alpha.tasks.close(task);
    const first = await listen(f);
    expect((await first.next())?.meta.id).toBe(task);
    first.close();

    const again = await listen(f);
    const theirs = await listen(f, other);
    const second = await open(f, "two");
    f.alpha.tasks.close(second);
    // The next message is the new one: the old one was not sent again.
    expect((await again.next())?.meta.id).toBe(second);
    const own = await open(f, "three", other);
    f.alpha.tasks.close(own);
    expect((await theirs.next())?.meta.id).toBe(own);
    again.close();
    theirs.close();
    await f.stop();
  });

  test("a connect reads what the session was told once, however many tasks it opened, and again after a write", async () => {
    const f = await fixture();
    const first = await listen(f);
    for (const title of ["one", "two", "three", "four", "five"]) {
      const task = await open(f, title);
      f.alpha.tasks.close(task);
      expect((await first.next())?.meta.id).toBe(task);
    }
    first.close();
    const reads = { told: 0, tokens: 0 };
    const get = f.store.get.bind(f.store);
    const list = f.store.list.bind(f.store);
    f.store.get = (type, id) => {
      if (type === "mcp-told") reads.told += 1;
      return get(type, id);
    };
    f.store.list = (type, options) => {
      if (type === "mcp-told") reads.told += 1;
      if (type === "mcp-token") reads.tokens += 1;
      return list(type, options);
    };
    const again = await listen(f);
    // The feed goes in order: when it tells of a new task, it has looked at the five.
    const last = await open(f, "six");
    f.alpha.tasks.close(last);
    expect((await again.next())?.meta.id).toBe(last);
    expect(reads.told).toBe(1);
    // The check of the stream's request, one of the stream, and one of the call that opened the task.
    expect(reads.tokens).toBeLessThanOrEqual(4);
    // What another writer took out is seen: the task is told as if new.
    f.store.remove("mcp-told", `lead/${last}`, "test");
    f.alpha.tasks.rename(last, "seven");
    expect((await again.next())?.content).toStartWith(`${last} "seven" is closed`);
    // After a write only the row of the task that changed is read: one for each of the two changes since.
    expect(reads.told).toBeLessThanOrEqual(3);
    again.close();
    await f.stop();
  });

  test("what a session was told is stored when it is told something, not when a task opens or starts", async () => {
    const f = await fixture();
    const stream = await listen(f);
    const quiet = await open(f, "quiet");
    const task = await open(f, "one");
    f.alpha.tasks.close(task);
    expect((await stream.next())?.meta.id).toBe(task);
    // The feed goes in order: the other task was looked at first.
    expect([...f.store.versions("mcp-told")]).toEqual([[`lead/${task}`, 1]]);
    f.alpha.tasks.close(quiet);
    expect((await stream.next())?.meta.id).toBe(quiet);
    // Told of another task: the first one's row is not written again.
    expect(new Map(f.store.versions("mcp-told"))).toEqual(new Map([[`lead/${task}`, 1], [`lead/${quiet}`, 1]]));
    stream.close();
    await f.stop();
  });

  test("a task that leaves pending and comes back is told again", async () => {
    const f = await fixture();
    const stream = await listen(f);
    const task = await open(f, "one");
    f.alpha.tasks.finishWork(task);
    f.alpha.tasks.checkPassed(task);
    expect((await stream.next())?.meta.state).toBe("pending");
    await ok(f, "reply_to_task", { task, text: "change it" });
    f.alpha.tasks.finishWork(task);
    f.alpha.tasks.checkPassed(task);
    expect((await stream.next())?.meta.state).toBe("pending");
    stream.close();
    await f.stop();
  });

  test("revoking the token ends its stream before anything more is sent", async () => {
    const f = await fixture();
    const stream = await listen(f);
    const task = await open(f, "one");
    revokeSessionToken(f.store, "lead");
    f.alpha.tasks.close(task);
    expect(await stream.next()).toBeUndefined();
    await f.stop();
  });

  test("a session last-use fact leaves its open stream open", async () => {
    const f = await fixture();
    const stream = await listen(f);
    markSessionTokenUsed(f.store, "lead", () => Number.MAX_SAFE_INTEGER);
    const task = await open(f, "one");
    f.alpha.tasks.close(task);
    expect((await stream.next())?.meta.id).toBe(task);
    stream.close();
    await f.stop();
  });

  test("a project's checks queue is listed like any other queue", async () => {
    const f = await fixture({
      alpha: {
        checksQueue: "checks",
        queues: {
          default: { agents: ["fake"], places: 1 },
          checks: { places: 1 },
        },
      },
    });
    try {
      const projects = (await ok(f, "list_projects")).projects as {
        project: string;
        queues: string[];
      }[];
      expect(projects.find((item) => item.project === "alpha")?.queues).toContain(
        "checks",
      );
    } finally {
      await f.stop();
    }
  });
});
