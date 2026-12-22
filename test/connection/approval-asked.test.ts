/** What a person link asks approval of, in `read_task` and over HTTP, and who may give it. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beginExecRun, endExecRun, resolveProjectSettings, TASK_OBJECT_TYPE, validateProjectSettings } from "../../src/index.ts";
import { TOOLS } from "../../src/connection/tools.ts";
import { commitFile, git } from "../fixtures/runner-world.ts";
import { cleanupTempRoots } from "../support.ts";
import { httpFixture } from "./http-support.ts";

afterAll(cleanupTempRoots);

/** A served project with the chain image, look, code, approve, and a task at its first link. */
async function chainTask() {
  const f = await httpFixture();
  const path = f.alpha.projectPath;
  git(path, ["init", "-q", "-b", "main"]);
  git(path, ["config", "user.name", "test"]);
  git(path, ["config", "user.email", "test@example.com"]);
  writeFileSync(join(path, ".gitignore"), ".operad/\n.operad-worktrees/\n");
  git(path, ["add", ".gitignore"]);
  git(path, ["commit", "-qm", "start"]);
  const briefs = join(path, ".operad", "brief");
  mkdirSync(briefs, { recursive: true });
  for (const name of ["image", "code"]) writeFileSync(join(briefs, `${name}.md`), "Work.");
  f.alpha.applySettings(
    resolveProjectSettings(
      validateProjectSettings({
        remote: null,
        defaultQueue: "default",
        queues: { default: { agents: ["fake"], places: 1 } },
        checks: [],
        kinds: {
          image: { queue: "default", brief: "image.md", then: "look" },
          look: { person: true, then: "code" },
          code: { queue: "default", brief: "code.md", then: "approve" },
          approve: { person: true },
        },
        defaultKind: "image",
      }),
    ),
  );
  const task = f.alpha.openTask({
    owner: { type: "project", id: "alpha" },
    opener: { type: "session", id: "lead" },
    message: "do it",
    rules: { openerAuthorised: true },
  });
  f.alpha.tasks.start(task.id);
  const tree = f.alpha.ensureWorktree(task.id);
  if (tree.kind !== "ready") throw new Error(tree.message);
  const call = async (name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> =>
    (await TOOLS.find((item) => item.name === name)?.run(args, {
      store: f.store,
      chats: f.chats,
      served: [{ id: "alpha", projects: f.alpha }],
      grant: { session: "lead", projects: ["alpha"], createdAt: 0 },
      log: () => undefined,
    })) as Record<string, unknown>;
  /** The links as `read_task` gives them, which are the ones HTTP gives. */
  const links = async (): Promise<readonly Record<string, unknown>[]> => {
    const read = (await call("read_task", { task: task.id }))["links"] as Record<string, unknown>[];
    const detail = await f.api.readTask(task.id);
    expect(detail.links?.map((link) => link.asks)).toEqual(read.map((link) => link["asks"]) as never);
    return read;
  };
  return { f, path, id: task.id, tree: tree.path, call, links };
}

describe("an open person link", () => {
  test("says the result before it, the commit, and the files changed since main and then since the last approval", async () => {
    const { f, path, id, tree, links } = await chainTask();
    try {
      expect((await links()).every((link) => !("asks" in link))).toBe(true);
      mkdirSync(join(tree, "art"));
      commitFile(tree, "art/héro 1.png", "png");
      commitFile(tree, "notes.txt");
      const drawn = git(tree, ["rev-parse", "HEAD"]);
      f.alpha.tasks.finishWork(id, { result: "Two drafts.", changed: true, commit: drawn });
      expect((await links()).at(-1)).toMatchObject({
        kind: "look",
        state: "open",
        asks: { result: "Two drafts.", commit: drawn, files: ["art/héro 1.png", "notes.txt"] },
      });

      await f.api.doneTask(id);
      // Main went on, and its work came into the branch: that is not what this task changed.
      commitFile(path, "other.txt");
      git(tree, ["merge", "-q", "--no-ff", "--no-edit", "main"]);
      git(tree, ["rm", "-q", "notes.txt"]);
      git(tree, ["commit", "-qm", "no notes"]);
      commitFile(tree, "page.txt");
      const written = git(tree, ["rev-parse", "HEAD"]);
      const code = f.alpha.tasks.get(id)?.links?.at(-1);
      expect(code).toMatchObject({ kind: "code", state: "open" });
      f.alpha.tasks.agentLinkFinished(id, "passed", written, undefined, { result: "The page.", changed: true });
      const read = await links();
      expect(read.at(-1)).toMatchObject({
        kind: "approve",
        asks: { result: "The page.", commit: written, files: ["notes.txt", "page.txt"] },
      });
      expect(read.filter((link) => "asks" in link)).toHaveLength(1);
    } finally {
      await f.stop();
    }
  });

  test("names what is not committed yet too, without what commands made or git ignores", async () => {
    const { f, path, id, tree, links } = await chainTask();
    try {
      commitFile(tree, "a.txt");
      const run = beginExecRun(f.store, path, id, 1, tree);
      writeFileSync(join(tree, "built.txt"), "built");
      endExecRun(f.store, path, id, run, tree);
      f.alpha.tasks.finishWork(id, { result: "A draft.", changed: true, commit: git(tree, ["rev-parse", "HEAD"]) });
      writeFileSync(join(tree, ".gitignore"), ".operad/\n.operad-worktrees/\n*.tmp\n");
      writeFileSync(join(tree, "héro.png"), "png");
      writeFileSync(join(tree, "draft.tmp"), "ignored");
      expect((await links()).at(-1)).toMatchObject({
        kind: "look",
        asks: { commit: git(tree, ["rev-parse", "HEAD"]), files: [".gitignore", "a.txt", "héro.png"] },
      });
    } finally {
      await f.stop();
    }
  });

  test("waits for the person in the inbox, and the opener only relays the decision", async () => {
    const { f, id, tree, call, links } = await chainTask();
    try {
      commitFile(tree, "a.png", "png");
      f.alpha.tasks.finishWork(id, { result: "A draft.", changed: true, commit: git(tree, ["rev-parse", "HEAD"]) });
      const inbox = (await call("list_inbox", {}))["inbox"] as Record<string, unknown>[];
      expect(inbox).toEqual([expect.objectContaining({ waits_for: "person", reason: "waiting for you to approve the look link" })]);
      const refused = call("accept_task", { task: id });
      await expect(refused).rejects.toThrow("or its opener may relay the person's decision with relayed: true");
      expect((await links()).at(-1)).toMatchObject({ kind: "look", state: "open" });
      await call("accept_task", { task: id, relayed: true });
      expect((await links()).slice(1)).toEqual([
        expect.objectContaining({ kind: "look", state: "passed", commit: git(tree, ["rev-parse", "HEAD"]) }),
        expect.objectContaining({ kind: "code", state: "open" }),
      ]);
    } finally {
      await f.stop();
    }
  });
});

describe("a task waiting for acceptance", () => {
  async function waited(chain: boolean) {
    const f = await httpFixture();
    const path = f.alpha.projectPath;
    git(path, ["init", "-q", "-b", "main"]);
    git(path, ["config", "user.name", "test"]);
    git(path, ["config", "user.email", "test@example.com"]);
    writeFileSync(join(path, ".gitignore"), ".operad/\n.operad-worktrees/\n");
    git(path, ["add", ".gitignore"]);
    git(path, ["commit", "-qm", "start"]);
    const briefs = join(path, ".operad", "brief");
    mkdirSync(briefs, { recursive: true });
    writeFileSync(join(briefs, "work.md"), "Work.");
    f.alpha.applySettings(
      resolveProjectSettings(
        validateProjectSettings({
          remote: null,
          defaultQueue: "default",
          queues: { default: { agents: ["fake"], places: 1 } },
          checks: [],
          ...(chain
            ? { kinds: { code: { queue: "default", brief: "work.md" } }, defaultKind: "code" }
            : {}),
        }),
      ),
    );
    const task = chain
      ? f.alpha.openTask({
          owner: { type: "project", id: "alpha" },
          opener: { type: "session", id: "lead" },
          message: "do it",
        })
      : f.alpha.tasks.open({
          owner: { type: "project", id: "alpha" },
          opener: { type: "session", id: "lead" },
          message: "do it",
          rules: { queue: "default", checks: [], doneBy: "accept" },
        });
    if (!chain) {
      const stored = f.store.get(TASK_OBJECT_TYPE, task.id);
      if (stored === undefined) throw new Error("task was not stored");
      const { chain: _chain, links: _links, ...data } = stored.data;
      f.store.put(TASK_OBJECT_TYPE, task.id, data, "test:no-chain");
    }
    f.alpha.tasks.start(task.id);
    const ready = f.alpha.ensureWorktree(task.id);
    if (ready.kind !== "ready") throw new Error(ready.message);
    return { f, id: task.id, tree: ready.path };
  }

  for (const chain of [true, false]) {
    test(chain ? "an ended chain asks approval of its result, commit, files and pictures" : "a task with no chain asks the same and serves its picture", async () => {
      const { f, id, tree } = await waited(chain);
      try {
        expect(await f.api.readTask(id)).not.toHaveProperty("asks");
        mkdirSync(join(tree, "art"));
        commitFile(tree, "art/icon.png", "png bytes");
        commitFile(tree, "notes.txt", "notes");
        const commit = git(tree, ["rev-parse", "HEAD"]);
        f.alpha.tasks.finishWork(id, { result: "The page.", changed: true, commit });
        if (!chain) f.alpha.tasks.checkPassed(id);
        const read = await f.api.readTask(id);
        expect(read).toMatchObject({
          state: "pending",
          reason: "waiting for you to accept the task",
          asks: { result: "The page.", commit, files: ["art/icon.png", "notes.txt"] },
        });
        expect(read.links?.some((link) => link.asks !== undefined) ?? false).toBe(false);
        const picture = await f.api.readTaskFile(id, { commit, path: "art/icon.png" });
        expect(Buffer.from(picture.data, "base64").toString()).toBe("png bytes");
      } finally {
        await f.stop();
      }
    });
  }
});
