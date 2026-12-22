import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupTempRoots, tempRoot, waitForFile } from "../support.ts";
import { commitFile, git, makeProject, openWorld } from "../fixtures/runner-world.ts";
import { runProjectChecks } from "../../src/projects/projects.ts";
import { saveTask } from "../../src/tasks/persistence.ts";
import { replyToTask } from "../../src/tasks/reply.ts";
import { holdMessages } from "../fixtures/held-session.ts";

afterAll(cleanupTempRoots);

async function setup(two = false) {
  const root = await tempRoot();
  makeProject(join(root, "p"), {
    checks: ["true"], checksQueue: "checks", defaultQueue: "plan",
    queues: { code: { agents: ["fake"], places: 1 }, plan: { agents: ["fake"], places: 1 }, checks: { agents: [], places: 1 }, review: { agents: ["fake"], places: 1 } },
    review: { queue: "review", rounds: 1, acceptWhenClean: true },
    kinds: {
      plan: { queue: "plan", brief: "plan.md", changes: false, then: two ? "design" : "code" },
      ...(two ? { design: { queue: "plan", brief: "plan.md", changes: false, then: "code" } } : {}),
      code: { queue: "code", brief: "code.md", then: "check" },
      check: { run: ["true"], queue: "checks", then: "review" },
      review: { queue: "review", brief: "review.md", reviews: true },
    }, defaultKind: "plan",
  });
  mkdirSync(join(root, "p", ".operad", "brief"), { recursive: true });
  writeFileSync(join(root, "p", ".operad", "brief", "plan.md"), "Plan carefully.");
  writeFileSync(join(root, "p", ".operad", "brief", "work.md"), "Work carefully.");
  writeFileSync(join(root, "p", ".operad", "brief", "code.md"), "Work carefully.");
  writeFileSync(join(root, "p", ".operad", "brief", "review.md"), "Review carefully.");
  const w = openWorld({ root });
  return { ...w, root };
}

test("plan hands its result to work and the chain reaches review", async () => {
  const w = await setup();
  try {
    const task = w.open("one");
    expect(task.rules.queue).toBe("code");
    expect(task.brief).toBe(".operad/brief/code.md");
    const plan = await w.adapter.session();
    expect(plan.request.cwd).toBe(w.project().worktreePath(task.id));
    expect(plan.request.access.readOnly).toBe(true);
    expect(plan.request.prompt).toContain("Plan carefully.");
    const linkTask = w.runner.tasks.list().find((item) => item.treeOf === task.id);
    if (linkTask === undefined) throw new Error("link task missing");
    const running = w.runner.tasks.get(task.id);
    expect(running?.agent).toBeUndefined();
    expect(w.runner.tasks.queuePlacesUsed("plan")).toBe(1);
    expect(w.runner.tasks.queuePlacesUsed("code")).toBe(0);
    plan.text("A clear plan.");
    plan.end("done");
    const work = await w.adapter.session();
    expect(existsSync(w.project().worktreePath(linkTask.id))).toBe(false);
    expect(git(join(w.root, "p"), ["branch", "--list", `work/${linkTask.id}`])).toBe("");
    expect(existsSync(w.project().worktreePath(task.id))).toBe(true);
    const commit = git(work.request.cwd, ["rev-parse", "HEAD"]);
    expect(work.request.prompt).toBe(`do one\n\n---\n\nWork carefully.\n\n---\n\nplan:\nA clear plan.\n\n---\n\nCommit: ${commit}\n\n---\n\nWork in this folder, and commit your changes before you finish.`);
    commitFile(work.request.cwd, "feature.txt");
    work.text("Done.");
    work.end("done");
    const review = await w.adapter.session();
    // A review is told to change nothing; its access does not hold it to that.
    expect(review.request.access.readOnly).toBeUndefined();
    expect(review.request.access.background).toBe(true);
    review.text("```findings\n[]\n```");
    review.end("done");
    const done = await w.reach(task.id, (found) => found.state === "done");
    expect(done.links?.map((link) => [link.number, link.kind])).toEqual([[1, "plan"], [2, "code"], [3, "check"], [4, "review"]]);
  } finally {
    await w.runner.stop();
    w.store.close();
  }
});

test("two read-only links pass their results in order", async () => {
  const w = await setup(true);
  try {
    const task = w.open("two");
    const first = await w.adapter.session();
    first.text("First result."); first.end("done");
    const second = await w.adapter.session();
    expect(second.request.prompt).toContain("First result.");
    second.text("Second result."); second.end("done");
    const work = await w.adapter.session();
    expect(work.request.prompt).toContain("design:\nSecond result.");
    expect(w.runner.tasks.get(task.id)?.links?.map((link) => link.kind)).toEqual(["plan", "design", "code"]);
  } finally { await w.runner.stop(); w.store.close(); }
});

test("failure waits for a reply and starts a newly numbered link", async () => {
  const w = await setup();
  try {
    const task = w.open("failure");
    const first = await w.adapter.session();
    first.end("failed", { message: "broken" });
    const waiting = await w.reach(task.id, (item) => item.state === "pending" || item.state === "queued");
    expect(waiting.reason).toContain("plan failed:");
    expect(waiting.links?.[0]?.state).toBe("failed");
    await w.runner.reply(task.id, "try again");
    const second = await w.adapter.session();
    expect(w.runner.tasks.get(task.id)?.links?.map((link) => link.number)).toEqual([1, 2]);
    second.text("Plan."); second.end("done");
    await w.adapter.session();
  } finally { await w.runner.stop(); w.store.close(); }
});

test("retry closes the failed link and the merged task's tree is removed", async () => {
  const w = await setup();
  try {
    const task = w.open("retry cleanup");
    const first = await w.adapter.session();
    first.end("failed", { message: "broken" });
    const waiting = await w.reach(task.id, (item) => item.state === "pending");
    const firstId = waiting.links?.[0]?.taskId;
    if (firstId === undefined) throw new Error("first link task missing");
    w.runner.tasks.reply(task.id, "try again");
    expect(w.runner.tasks.get(firstId)?.state).toBe("closed");
    const second = await w.adapter.session();
    second.text("A plan."); second.end("done");
    const work = await w.adapter.session();
    commitFile(work.request.cwd, "retry.txt");
    work.end("done");
    const review = await w.adapter.session();
    const cleaned = new Promise<void>((resolve) => {
      const stop = w.store.watch((fact) => {
        if (fact.object?.type === "task-tree-cleanup" && fact.object.id === task.id) {
          stop(); resolve();
        }
      });
    });
    review.text("```findings\n[]\n```"); review.end("done");
    await w.reach(task.id, (item) => item.state === "done");
    await cleaned;
    expect(existsSync(w.project().worktreePath(task.id))).toBe(false);
    expect(w.runner.tasks.get(firstId)?.state).toBe("closed");
  } finally { await w.runner.stop(); w.store.close(); }
});

test("starting another link closes an earlier unfinished link task", async () => {
  const w = await setup();
  try {
    const task = w.open("retry old task");
    const first = await w.adapter.session();
    first.end("failed", { message: "broken" });
    const waiting = await w.reach(task.id, (item) => item.state === "pending");
    const firstId = waiting.links?.[0]?.taskId;
    if (firstId === undefined) throw new Error("first link task missing");
    w.runner.tasks.reply(task.id, "try again");
    const closed = w.runner.tasks.get(firstId);
    if (closed === undefined) throw new Error("first link task missing");
    saveTask(w.store, { ...closed, state: "pending", reason: "the agent stopped" }, "test:old-link-pending");
    await w.adapter.session();
    expect(w.runner.tasks.get(firstId)?.state).toBe("closed");
  } finally { await w.runner.stop(); w.store.close(); }
});

test("closing a chain closes every failed link task", async () => {
  const w = await setup();
  try {
    const task = w.open("two failures");
    const first = await w.adapter.session();
    first.end("failed", { message: "first failure" });
    const waiting = await w.reach(task.id, (item) => item.state === "pending");
    const firstId = waiting.links?.[0]?.taskId;
    if (firstId === undefined) throw new Error("first link task missing");
    w.runner.tasks.reply(task.id, "try again");
    const second = await w.adapter.session();
    const old = w.runner.tasks.get(firstId);
    if (old === undefined) throw new Error("first link task missing");
    saveTask(w.store, { ...old, state: "pending", reason: "the agent stopped" }, "test:old-link-pending");
    second.end("failed", { message: "second failure" });
    const failed = await w.reach(task.id, (item) => item.state === "pending");
    const secondId = failed.links?.[1]?.taskId;
    if (secondId === undefined) throw new Error("second link task missing");
    w.runner.tasks.close(task.id);
    expect(w.runner.tasks.get(firstId)?.state).toBe("closed");
    expect(w.runner.tasks.get(secondId)?.state).toBe("closed");
  } finally { await w.runner.stop(); w.store.close(); }
});

test("closing a link waits for a reply and closing its parent closes the link", async () => {
  const w = await setup();
  try {
    const task = w.open("close");
    await w.adapter.session();
    const child = w.runner.tasks.list().find((item) => item.treeOf === task.id);
    if (child === undefined) throw new Error("link task missing");
    w.runner.tasks.close(child.id);
    const waiting = await w.reach(task.id, (item) => item.state === "pending" || item.state === "queued");
    expect(waiting.reason).toBe("the plan was closed");
    await w.runner.reply(task.id, "try again");
    await w.adapter.session();
    const next = w.runner.tasks.list().find((item) => item.treeOf === task.id && item.id !== child.id);
    if (next === undefined) throw new Error("new link task missing");
    w.runner.tasks.close(task.id);
    await Promise.resolve();
    expect(w.runner.tasks.get(next.id)?.state).toBe("closed");
  } finally { await w.runner.stop(); w.store.close(); }
});

test("a missing brief leaves the chain waiting", async () => {
  const w = await setup();
  try {
    unlinkSync(join(w.root, "p", ".operad", "brief", "plan.md"));
    const task = w.open("missing");
    const waiting = await w.reach(task.id, (item) => item.state === "pending");
    expect(waiting.reason).toBe("plan could not be opened");
    expect(waiting.links?.[0]?.state).toBe("failed");
  } finally { await w.runner.stop(); w.store.close(); }
});

test("a reply while planning reaches that agent", async () => {
  const w = await setup();
  try {
    const task = w.open("reply");
    const plan = await w.adapter.session();
    const agent = holdMessages(plan);
    // The agent of the link's own task is offered it, so the next round is not said to get it.
    expect((await replyToTask(w.runner.tasks, w.runner.chats, task.id, "also consider tests")).offered).toBe(true);
    await agent.offered(1);
    expect(agent.texts).toEqual(["also consider tests"]);
    expect(plan.stopCalls).toBe(0);
  } finally { await w.runner.stop(); w.store.close(); }
});

test("a task-service reply is forwarded to the running link", async () => {
  const w = await setup();
  try {
    const task = w.open("service reply");
    const plan = await w.adapter.session();
    const delivered = new Promise<void>((resolve) => {
      const stop = w.store.watch((fact) => {
        if (fact.cause === "chats:deliver") { stop(); resolve(); }
      });
    });
    w.runner.tasks.reply(task.id, "include constraints");
    await delivered;
    expect(plan.messages).toEqual(["include constraints"]);
    expect(plan.stopCalls).toBe(0);
  } finally { await w.runner.stop(); w.store.close(); }
});

for (const taken of [true, false]) {
  test(`a task-service reply is stored on the link before its agent answers, and ${taken ? "is taken once" : "goes to the next round when not taken"}`, async () => {
    const w = await setup();
    try {
      const task = w.open("service reply");
      const plan = await w.adapter.session();
      const asked = Promise.withResolvers<(value: boolean) => void>();
      plan.sendMessage = () =>
        new Promise<boolean>((resolve) => {
          asked.resolve(resolve);
        });
      const link = () => w.runner.tasks.list().find((item) => item.treeOf === task.id);
      w.runner.tasks.reply(task.id, "include constraints");
      const answer = await asked.promise;
      // The first message of a link is its brief.
      expect(link()?.messages.slice(1).map((message) => [message.text, message.offered])).toEqual([["include constraints", true]]);
      expect(plan.stopCalls).toBe(0);
      const settled = new Promise<void>((resolve) => {
        const stop = w.store.watch((fact) => {
          if (fact.cause === "tasks:offer") { stop(); resolve(); }
        });
      });
      answer(taken);
      await settled;
      expect(link()?.messages.slice(1).map((message) => [message.delivered, message.offered])).toEqual([
        [taken ? true : undefined, undefined],
      ]);
      if (!taken) {
        const next = await w.adapter.session();
        expect(next.request.prompt).toContain("include constraints");
      } else {
        expect(plan.stopCalls).toBe(0);
      }
    } finally { await w.runner.stop(); w.store.close(); }
  });
}

test("a forwarded reply with space around it, once taken, is not given again", async () => {
  const w = await setup();
  try {
    const task = w.open("padded reply");
    const plan = await w.adapter.session();
    const settled = new Promise<void>((resolve) => {
      const stop = w.store.watch((fact) => {
        if (fact.cause === "tasks:offer") { stop(); resolve(); }
      });
    });
    w.runner.tasks.reply(task.id, "  include constraints\n");
    await settled;
    const link = w.runner.tasks.list().find((item) => item.treeOf === task.id);
    expect(link?.messages.slice(1).map((message) => [message.delivered, message.offered])).toEqual([[true, undefined]]);
    expect(plan.messages).toEqual(["  include constraints\n"]);
    expect(plan.stopCalls).toBe(0);
  } finally { await w.runner.stop(); w.store.close(); }
});

test("of two forwarded replies with the same text, the one the agent took is the one marked", async () => {
  const w = await setup();
  const asked: ((taken: boolean) => void)[] = [];
  try {
    const task = w.open("same reply");
    const plan = await w.adapter.session();
    const both = Promise.withResolvers<void>();
    plan.sendMessage = () =>
      new Promise<boolean>((resolve) => {
        asked.push(resolve);
        if (asked.length === 2) both.resolve();
      });
    w.runner.tasks.reply(task.id, "again");
    w.runner.tasks.reply(task.id, "again");
    await both.promise;
    const settle = async (at: number, taken: boolean): Promise<void> => {
      const settled = new Promise<void>((resolve) => {
        const stop = w.store.watch((fact) => {
          if (fact.cause === "tasks:offer") { stop(); resolve(); }
        });
      });
      asked[at]?.(taken);
      await settled;
    };
    const marks = () =>
      w.runner.tasks.list().find((item) => item.treeOf === task.id)?.messages.slice(1).map((message) => [message.delivered, message.offered]);
    // The second is answered first, so the answers come in another order than the offers were made.
    await settle(1, true);
    expect(marks()).toEqual([[undefined, true], [true, undefined]]);
    await settle(0, false);
    expect(marks()).toEqual([[undefined, undefined], [true, undefined]]);
  } finally {
    // An assertion that failed leaves an offer open, and a stop would wait for it.
    for (const answer of asked) answer(false);
    await w.runner.stop();
    w.store.close();
  }
});

test("a read-only task that commits fails its link", async () => {
  const w = await setup();
  try {
    const task = w.open("changes");
    const plan = await w.adapter.session();
    commitFile(plan.request.cwd, "forbidden.txt");
    plan.text("Changed."); plan.end("done");
    const waiting = await w.reach(task.id, (item) => item.state === "pending" || item.state === "queued");
    expect(waiting.reason).toBe("plan changed files");
    expect(waiting.links?.[0]?.state).toBe("failed");
  } finally { await w.runner.stop(); w.store.close(); }
});

test("a read-only link with its own changed branch cannot pass checks", async () => {
  const w = await setup();
  try {
    const task = w.open("stray branch");
    await w.adapter.session();
    const linkTask = w.runner.tasks.list().find((item) => item.treeOf === task.id);
    if (linkTask === undefined) throw new Error("link task missing");
    const tree = w.project().ensureWorktree(linkTask.id);
    if (tree.kind !== "ready") throw new Error(tree.message);
    commitFile(tree.path, "stray.txt");
    const outcome = await runProjectChecks({
      projectPath: join(w.root, "p"), home: join(w.root, "home"), store: w.store,
      task: linkTask,
    });
    expect(outcome.passed).toBe(false);
    expect(outcome.reason).toBe("a review changed files; it may only read");
  } finally { await w.runner.stop(); w.store.close(); }
});

test("a full plan queue holds the link task, not the chain task", async () => {
  const w = await setup();
  try {
    const first = w.open("first");
    const plan = await w.adapter.session();
    const second = w.open("second");
    const waiting = await w.reach(second.id, (item) => item.links?.[0]?.taskId !== undefined);
    const childId = waiting.links?.[0]?.taskId;
    if (childId === undefined) throw new Error("link task missing");
    const child = await w.reach(childId, (item) => item.state === "queued" && item.reason !== undefined);
    expect(child.reason).toContain('queue "plan"');
    expect(waiting.state).toBe("working");
    expect(waiting.agent).toBeUndefined();
    expect(w.runner.tasks.queuePlacesUsed("code")).toBe(0);
    expect(w.runner.tasks.queuePlacesUsed("plan")).toBe(1);
    plan.text("Plan."); plan.end("done");
    // The first link's task gives its place up at its check, so this one may start before that check ends.
    await w.reach(childId, (item) => item.state === "working");
    await w.reach(first.id, (item) => item.links?.[0]?.state === "passed");
  } finally { await w.runner.stop(); w.store.close(); }
});

test("a killed server resumes the same open read-only link", async () => {
  const initial = await setup();
  await initial.runner.stop();
  initial.store.close();
  const marker = join(initial.root, "plan-started");
  const child = Bun.spawn({ cmd: [process.execPath, join(import.meta.dir, "../fixtures/read-only-link-child.ts"), initial.root], stdin: "pipe", stdout: "inherit", stderr: "inherit" });
  try {
    await waitForFile(marker);
    const id = readFileSync(marker, "utf8");
    child.kill("SIGKILL");
    await child.exited;
    const w = openWorld({ root: initial.root });
    try {
      const plan = await w.adapter.session();
      const parent = w.runner.tasks.get(id);
      expect(parent?.links?.filter((link) => link.state === "open")).toHaveLength(1);
      expect(parent?.links?.[0]).toMatchObject({ number: 1, kind: "plan", state: "open", taskId: `${id}-1` });
      plan.text("After restart."); plan.end("done");
      const work = await w.adapter.session();
      expect(work.request.prompt).toContain("plan:\nAfter restart.");
      commitFile(work.request.cwd, "restart.txt");
      work.end("done");
      const review = await w.adapter.session();
      review.text("```findings\n[]\n```"); review.end("done");
      await w.reach(id, (task) => task.state === "done");
    } finally { await w.runner.stop(); w.store.close(); }
  } finally {
    if (child.exitCode === null) { child.kill("SIGKILL"); await child.exited; }
  }
});
