import { afterAll, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:net";
import { isAlive } from "../../src/platform/file-lock.ts";
import { runDoctor } from "../../src/cli/doctor.ts";
import { countKeptTrees } from "../../src/projects/cleanup.ts";
import { commits, makeChainProject, openChainWorld } from "../fixtures/chain-world.ts";
import { commitFile, git, makeProject, openWorld } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import type { Store } from "../../src/store/types.ts";

afterAll(cleanupTempRoots);

function cleaned(store: Store, id: string): Promise<string> {
  return new Promise((resolve) => {
    let stop = (): void => undefined;
    const read = (): void => {
      const result = store.get("task-tree-cleanup", id)?.data["result"];
      if (typeof result !== "string") return;
      stop();
      resolve(result);
    };
    stop = store.watch(() => queueMicrotask(read));
    read();
  });
}

async function world(settings: Record<string, unknown>) {
  const root = await tempRoot();
  const folder = join(root, "p");
  makeProject(folder, settings);
  return { root, folder, ...openWorld({ root }) };
}

test("a merged task removes its tree and branch after its merged check", async () => {
  const w = await world({ checks: ["test -f feature"], doneBy: "checks" });
  const task = w.open("merge");
  const session = await w.adapter.session();
  const tree = session.request.cwd;
  const result = cleaned(w.store, task.id);
  commitFile(tree, "feature");
  session.end("done");
  expect(await result).toBe("removed");
  expect(w.runner.tasks.get(task.id)?.state).toBe("done");
  expect(existsSync(tree)).toBe(false);
  expect(git(w.folder, ["branch", "--list", `work/${task.id}`])).toBe("");
  await w.runner.stop();
  w.store.close();
});

test("closing a task waits for its session and keeps the branch", async () => {
  const w = await world({});
  const task = w.open("close");
  const session = await w.adapter.session();
  const tree = session.request.cwd;
  const result = cleaned(w.store, task.id);
  w.runner.tasks.close(task.id);
  expect(await result).toBe("removed");
  expect(existsSync(tree)).toBe(false);
  expect(git(w.folder, ["branch", "--list", `work/${task.id}`])).toContain(`work/${task.id}`);
  await w.runner.stop();
  w.store.close();
});

test("what only an exec link made goes with the tree, and anything else keeps it", async () => {
  const root = await tempRoot();
  makeChainProject(root, {
    chain: ["code", "package", "review"],
    exec: { package: ["mkdir -p out && echo built > out/built.txt"] },
  });
  const w = openChainWorld(root);
  for (const forgotten of [false, true]) {
    const task = w.open(forgotten ? "keeps" : "goes");
    const code = await w.adapter.session();
    const tree = code.request.cwd;
    commits(code, forgotten ? "b.txt" : "a.txt", "Written.");
    await w.adapter.session();
    expect(existsSync(join(tree, "out", "built.txt"))).toBe(true);
    if (forgotten) writeFileSync(join(tree, "out", "mine.txt"), "keep\n");
    const result = cleaned(w.store, task.id);
    w.runner.tasks.close(task.id);
    expect(await result).toBe(forgotten ? "changes" : "removed");
    expect(existsSync(join(tree, "out", "built.txt"))).toBe(forgotten);
    expect(existsSync(join(tree, "out", "mine.txt"))).toBe(forgotten);
  }
  expect(countKeptTrees(join(root, "store.sqlite"), "p")).toBe(1);
  await w.close();
});

test("a closed task keeps and records uncommitted changes", async () => {
  const w = await world({});
  const task = w.open("dirty");
  const session = await w.adapter.session();
  const tree = session.request.cwd;
  writeFileSync(join(tree, "new"), "keep\n");
  const result = cleaned(w.store, task.id);
  w.runner.tasks.close(task.id);
  expect(await result).toBe("changes");
  expect(existsSync(join(tree, "new"))).toBe(true);
  expect(countKeptTrees(join(w.root, "store.sqlite"), "p")).toBe(1);
  writeFileSync(join(w.root, "projects.json"), JSON.stringify({ projects: { p: { path: w.folder } } }));
  const doctor = await runDoctor({
    home: w.root, port: 8766,
    service: { platform: "linux", label: "test", program: ["bun"], home: w.root, port: 8766, path: "" },
    host: { platform: "linux", uid: 1, userHome: w.root, run: async () => ({ code: 3, out: "" }),
      write: () => undefined, remove: () => undefined, read: () => undefined, list: () => [], exists: () => false },
    portFree: async () => true,
  });
  expect(doctor.find((line) => line.check === "project p")?.detail).toContain("1 work tree kept with changes");
  expect((await w.runner.chats.get(task.id))?.messages.some((message) => message.text.includes("uncommitted changes"))).toBe(true);
  await w.runner.stop();
  w.store.close();
});

test("a task that changed nothing removes its tree without merging", async () => {
  const w = await world({ checks: ["true"], doneBy: "checks" });
  const task = w.open("nothing");
  const session = await w.adapter.session();
  const tree = session.request.cwd;
  const result = cleaned(w.store, task.id);
  session.end("done");
  expect(await result).toBe("removed");
  expect(w.runner.tasks.get(task.id)?.merged).toBe(-1);
  expect(existsSync(tree)).toBe(false);
  await w.runner.stop();
  w.store.close();
});

test("a review keeps the reviewed tree until the review ends", async () => {
  const w = await world({ checks: ["true"] });
  const task = w.open("work");
  const session = await w.adapter.session();
  const tree = session.request.cwd;
  commitFile(tree, "feature");
  session.end("done");
  await w.reach(task.id, (current) => current.state === "pending");
  const review = w.project().openTask({
    owner: { type: "project", id: "p" }, opener: { type: "session", id: "lead" },
    message: "review", review: { of: task.id, commit: git(tree, ["rev-parse", "HEAD"]) }, rules: {},
  });
  const reader = await w.adapter.session();
  expect(reader.request.cwd).toBe(tree);
  const result = cleaned(w.store, task.id);
  w.runner.tasks.close(task.id);
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  expect(existsSync(tree)).toBe(true);
  reader.text("No findings.");
  reader.end("done");
  expect(await result).toBe("removed");
  expect(existsSync(tree)).toBe(false);
  expect(existsSync(w.project().worktreePath(review.id))).toBe(false);
  await w.runner.stop();
  w.store.close();
});

test("a failed merged check leaves the task tree for rework", async () => {
  const w = await world({ checks: ["true"], mergedCheck: { commands: ["false"], batch: 1 } });
  const task = w.open("fail");
  const session = await w.adapter.session();
  const tree = session.request.cwd;
  commitFile(tree, "feature");
  session.end("done");
  await w.reach(task.id, (current) => current.state === "pending");
  w.runner.done(task.id, { by: "person" });
  await w.reach(task.id, (current) => current.messages.some((message) => message.text.includes("check of the merged branch failed")));
  expect(existsSync(tree)).toBe(true);
  expect(w.store.get("task-tree-cleanup", task.id)).toBeUndefined();
  await w.runner.stop();
  w.store.close();
});

test("a restart sweeps ended tasks and keeps dirty trees", async () => {
  const w = await world({});
  await w.runner.stop();
  const tasks = [w.open("one"), w.open("two"), w.open("dirty")];
  for (const task of tasks) {
    const made = w.project().ensureWorktree(task.id, { fetch: false });
    expect(made.kind).toBe("ready");
    w.runner.tasks.close(task.id);
  }
  const dirty = tasks[2];
  if (dirty === undefined) throw new Error("missing task");
  writeFileSync(join(w.project().worktreePath(dirty.id), "new"), "keep\n");
  w.store.close();
  const restarted = openWorld({ root: w.root });
  await restarted.runner.sweepEnded();
  expect(restarted.logged).toContain("removed 2, kept with changes 1");
  expect(existsSync(restarted.project().worktreePath(dirty.id))).toBe(true);
  expect(countKeptTrees(join(w.root, "store.sqlite"), "p")).toBe(1);
  await restarted.runner.stop();
  restarted.store.close();
});

test("a start that finds an ended task as the last one left it stores nothing again", async () => {
  const w = await world({});
  const task = w.open("closed");
  await w.adapter.session();
  const result = cleaned(w.store, task.id);
  w.runner.tasks.close(task.id);
  expect(await result).toBe("removed");
  await w.runner.stop();
  w.store.close();
  // The next start finds the tree gone, which is a new result; the one after finds the same.
  const versions: (number | undefined)[] = [];
  for (let start = 0; start < 2; start += 1) {
    const restarted = openWorld({ root: w.root });
    await restarted.runner.sweepEnded();
    const stored = restarted.store.get("task-tree-cleanup", task.id);
    expect(stored?.data["result"]).toBe("absent");
    versions.push(stored?.version);
    await restarted.runner.stop();
    restarted.store.close();
  }
  expect(versions).toEqual([2, 2]);
});

test("a failed removal is attempted once and retried at the next start", async () => {
  const w = await world({});
  const task = w.open("locked");
  const session = await w.adapter.session();
  const tree = session.request.cwd;
  git(w.folder, ["worktree", "lock", tree]);
  const result = cleaned(w.store, task.id);
  w.runner.tasks.close(task.id);
  expect(await result).toBe("failed");
  expect(existsSync(tree)).toBe(true);
  git(w.folder, ["worktree", "unlock", tree]);
  const version = w.store.get("task-tree-cleanup", task.id)?.version;
  await w.runner.sweepEnded();
  expect(existsSync(tree)).toBe(true);
  expect(w.store.get("task-tree-cleanup", task.id)?.version).toBe(version);
  await w.runner.stop();
  w.store.close();
  const restarted = openWorld({ root: w.root });
  await restarted.runner.sweepEnded();
  expect(existsSync(tree)).toBe(false);
  expect(restarted.logged).toContain("removed 1, kept with changes 0");
  await restarted.runner.stop();
  restarted.store.close();
});

test("a finished review does not remove the still-open task's tree", async () => {
  const w = await world({ checks: ["true"] });
  const task = w.open("work");
  const worker = await w.adapter.session();
  const tree = worker.request.cwd;
  commitFile(tree, "feature");
  worker.end("done");
  await w.reach(task.id, (current) => current.state === "pending");
  const review = w.project().openTask({
    owner: { type: "project", id: "p" }, opener: { type: "session", id: "lead" },
    message: "review", review: { of: task.id, commit: git(tree, ["rev-parse", "HEAD"]) }, rules: {},
  });
  const reader = await w.adapter.session();
  reader.text("No findings.");
  reader.end("done");
  await w.reach(review.id, (current) => current.state === "done");
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(w.runner.tasks.get(task.id)?.state).toBe("pending");
  expect(existsSync(tree)).toBe(true);
  await w.runner.stop();
  w.store.close();
});


test("closing a task stops its running prepare command, then removes its tree", async () => {
  const root = await tempRoot();
  const folder = join(root, "p");
  const fifo = join(root, "hold");
  const made = Bun.spawnSync({ cmd: ["mkfifo", fifo], stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  if (made.exitCode !== 0) throw new Error(made.stderr.toString());
  const ready = Promise.withResolvers<number>();
  const server = createServer((socket) => {
    socket.once("data", (data) => { ready.resolve(Number(data.toString())); socket.end(); });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no listener");
  const command = `printf '%s' $$ | nc 127.0.0.1 ${address.port}; exec cat '${fifo}'`;
  makeProject(folder, { prepare: [command] });
  const w = openWorld({ root });
  try {
    const task = w.open("prepare");
    const pid = await ready.promise;
    expect(isAlive(pid)).toBe(true);
    const tree = w.project().worktreePath(task.id);
    const result = cleaned(w.store, task.id);
    w.runner.tasks.close(task.id);
    // Nothing releases the command: only the close can end it.
    expect(await result).toBe("removed");
    expect(isAlive(pid)).toBe(false);
    expect(existsSync(tree)).toBe(false);
  } finally {
    await w.runner.stop();
    w.store.close();
    await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)));
  }
});

test("a closed review does not remove a working task's tree", async () => {
  const w = await world({ checks: ["true"], defaultQueue: "default", queues: { default: { agents: ["fake"], places: 2 } } });
  const task = w.open("work");
  const worker = await w.adapter.session();
  const tree = worker.request.cwd;
  commitFile(tree, "feature");
  const review = w.project().openTask({
    owner: { type: "project", id: "p" }, opener: { type: "session", id: "lead" },
    message: "review", review: { of: task.id, commit: git(tree, ["rev-parse", "HEAD"]) }, rules: {},
  });
  const reader = await w.adapter.session();
  expect(reader.request.cwd).toBe(tree);
  w.runner.tasks.close(review.id);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(w.runner.tasks.get(task.id)?.state).toBe("working");
  expect(existsSync(tree)).toBe(true);
  await w.runner.stop();
  w.store.close();
});
