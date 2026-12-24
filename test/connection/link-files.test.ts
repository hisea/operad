/** The files of a chain's branch over HTTP: the names a link changed, one file at a commit, and what is refused. */

import { TaskIndex } from "../../src/tasks/task-index.ts";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, symlinkSync,truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_TASK_FILE_BYTES, resolveProjectSettings, validateProjectSettings } from "../../src/index.ts";
import { commitFile, git } from "../fixtures/runner-world.ts";
import { cleanupTempRoots } from "../support.ts";
import { endOpenLink } from "../../src/tasks/links.ts";
import { HANDLERS, type HandlerInput } from "../../src/connection/resources.ts";
import { httpFixture, raw } from "./http-support.ts";

afterAll(cleanupTempRoots);

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe]);

/** A served project with the chain image, look, page, build (or without look), and a task that works at its first link. */
async function chainTask(afterImage: "look" | "page" = "look") {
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
  for (const name of ["image", "page"]) writeFileSync(join(briefs, `${name}.md`), "Work.");
  f.alpha.applySettings(
    resolveProjectSettings(
      validateProjectSettings({
        remote: null,
        defaultQueue: "default",
        queues: { default: { agents: ["fake"], places: 1 }, build: { places: 1 } },
        checks: [],
        kinds: {
          image: { queue: "default", brief: "image.md", then: afterImage },
          look: { person: true, then: "page" },
          page: { queue: "default", brief: "page.md", then: "build" },
          build: { queue: "build", run: ["true"] },
        },
        defaultKind: "image",
      }),
    ),
  );
  const open = (): string => {
    const task = f.alpha.openTask({
      owner: { type: "project", id: "alpha" },
      opener: { type: "session", id: "lead" },
      message: "do it",
    });
    return task.id;
  };
  const id = open();
  f.alpha.tasks.start(id);
  const ready = f.alpha.ensureWorktree(id);
  if (ready.kind !== "ready") throw new Error(ready.message);
  const tree = ready.path;
  const head = (): string => git(tree, ["rev-parse", "HEAD"]);
  const refusal = async (task: string, commit: string, file: string) => {
    const query = new URLSearchParams({ commit, path: file });
    const answer = await raw(f, "GET", `/v1/tasks/${task}/file?${query}`, f.token);
    return { status: answer.status, message: ((await answer.json()) as { message?: string }).message };
  };
  return { f, path, id, tree, head, open, refusal };
}

describe("the files of a chain", () => {
  test("are named for the link that changed them, and the list says how the chain stands", async () => {
    const { f, path, id, tree, head } = await chainTask();
    try {
      const states = async () => {
        const summary = (await f.api.listTasks({ project: "alpha" })).tasks.find((task) => task.id === id);
        return summary?.progress?.map((link) => link.state);
      };
      expect(await states()).toEqual(["running", "later", "later", "later"]);
      expect(await f.api.readLinkFiles(id, "1")).toEqual({ files: [] });
      mkdirSync(join(tree, "art"));
      writeFileSync(join(tree, "art/héro 1.png"), PNG);
      git(tree, ["add", "-A"]);
      git(tree, ["commit", "-qm", "draft"]);
      const drawn = head();
      f.alpha.tasks.finishWork(id, { result: "A draft.", changed: true, commit: drawn });
      expect(await states()).toEqual(["passed", "waiting", "later", "later"]);

      await f.api.doneTask(id);
      expect(await states()).toEqual(["passed", "passed", "running", "later"]);
      // Main went on and came into the branch: that is not what the link changed.
      commitFile(path, "other.txt");
      git(tree, ["merge", "-q", "--no-ff", "--no-edit", "main"]);
      commitFile(tree, "page.txt");
      const written = head();
      f.alpha.tasks.agentLinkFinished(id, "passed", written, undefined, { result: "The page.", changed: true });

      expect(await f.api.readLinkFiles(id, "1")).toEqual({ commit: drawn, files: ["art/héro 1.png"] });
      expect(await f.api.readLinkFiles(id, "2")).toEqual({ files: [] });
      expect(await f.api.readLinkFiles(id, "3")).toEqual({ commit: written, files: ["page.txt"] });
      // At a link of commands the person may end the chain.
      expect(await f.api.readTask(id)).toMatchObject({ state: "working", step: "check", mayAccept: true });
      const none = await raw(f, "GET", `/v1/tasks/${id}/links/9/files`, f.token);
      expect(none.status).toBe(404);
    } finally {
      await f.stop();
    }
  });

  test("are still the link's own when the chain went back to an earlier link, which committed again", async () => {
    const { f, id, tree, head } = await chainTask("page");
    try {
      const { tasks } = f.alpha;
      const image = (name: string): string => {
        commitFile(tree, name);
        return head();
      };
      const drawn = image("first.png");
      tasks.finishWork(id, { result: "Drawn.", changed: true, commit: drawn });
      tasks.agentLinkStarted(id, `${id}-2`, drawn);
      const paged = image("page.png");
      tasks.agentLinkFinished(id, "passed", paged, undefined, { result: "The page.", changed: true });
      const own = { commit: paged, files: ["page.png"] };
      expect(await f.api.readLinkFiles(id, "2")).toEqual(own);

      tasks.moveChain(id, "test:return", (task, now) => ({
        ...endOpenLink(task, now, "returned", { returnedTo: 1, returnedBy: "failure" }),
        state: "queued",
        step: undefined,
        chainRun: { position: 0, rounds: 1, news: 1 },
      }));
      tasks.start(id);
      const again = image("second.png");
      tasks.finishWork(id, { result: "Drawn again.", changed: true, commit: again });
      expect(tasks.get(id)?.links?.slice(0, 2).map((link) => link.commit)).toEqual([again, paged]);
      expect(await f.api.readLinkFiles(id, "2")).toEqual(own);
    } finally {
      await f.stop();
    }
  });

  test("are served as they are, at a commit a link recorded and at the branch's present one", async () => {
    const { f, id, tree, head } = await chainTask();
    try {
      writeFileSync(join(tree, "héro 1.png"), PNG);
      git(tree, ["add", "-A"]);
      git(tree, ["commit", "-qm", "draft"]);
      const first = head();
      const read = async (commit: string) => (await f.api.readTaskFile(id, { commit, path: "héro 1.png" })).data;
      expect(await read(first)).toBe(PNG.toString("base64"));
      f.alpha.tasks.finishWork(id, { result: "A draft.", changed: true, commit: first });
      commitFile(tree, "héro 1.png", "again");
      expect(await read(head())).toBe(Buffer.from("again").toString("base64"));
      expect(await read(first)).toBe(PNG.toString("base64"));
    } finally {
      await f.stop();
    }
  });

  test("are refused at a commit the chain does not have, and without a token", async () => {
    const { f, path, id, tree, head, open, refusal } = await chainTask();
    try {
      const other = open();
      const ready = f.alpha.ensureWorktree(other);
      if (ready.kind !== "ready") throw new Error(ready.message);
      commitFile(ready.path, "secret.txt", "of the other task");
      const otherCommit = git(ready.path, ["rev-parse", "HEAD"]);
      commitFile(tree, "a.txt");
      commitFile(path, "later.txt");
      const main = git(path, ["rev-parse", "HEAD"]);
      for (const [commit, file] of [
        [otherCommit, "secret.txt"],
        [main, "later.txt"],
        ["main", "later.txt"],
        ["HEAD", "a.txt"],
        [head().slice(0, 12), "a.txt"],
        [`${head()}^{tree}`, "a.txt"],
        [git(tree, ["rev-parse", "HEAD:a.txt"]), "a.txt"],
      ] as const) {
        expect(await refusal(id, commit, file)).toEqual({ status: 404, message: `task "${id}" has no commit "${commit}"` });
      }
      const anyone = await raw(f, "GET", `/v1/tasks/${id}/file?commit=${head()}&path=a.txt`);
      expect(anyone.status).toBe(401);
      expect((await refusal("nothing", head(), "a.txt")).status).toBe(404);
      expect((await raw(f, "GET", `/v1/tasks/${id}/file?commit=${head()}`, f.token)).status).toBe(400);
    } finally {
      await f.stop();
    }
  });

  test("are refused outside the work tree, and when they are no file of the commit", async () => {
    const { f, id, tree, head, refusal } = await chainTask();
    try {
      const outside = join(f.root, "outside.txt");
      writeFileSync(outside, "not yours");
      mkdirSync(join(tree, "art"));
      writeFileSync(join(tree, "art/a.txt"), "a");
      symlinkSync(outside, join(tree, "link.txt"));
      symlinkSync(f.root, join(tree, "folder"));
      git(tree, ["add", "-A"]);
      git(tree, ["commit", "-qm", "links"]);
      const commit = head();
      for (const file of ["../outside.txt", "art/../../outside.txt", outside, "./art/a.txt", "art//a.txt", "art/", "..\\outside.txt", "", "a\u0000b"]) {
        expect([file, await refusal(id, commit, file)]).toEqual([
          file,
          { status: 400, message: "the path must name a file inside the project" },
        ]);
      }
      writeFileSync(join(tree, "new.txt"), "not committed");
      for (const file of ["link.txt", "folder/outside.txt", "art", "new.txt", ".git/config", "*.txt", ":(top)art/a.txt", ".operad/settings.json"]) {
        expect([file, (await refusal(id, commit, file)).status]).toEqual([file, 404]);
      }
    } finally {
      await f.stop();
    }
  });

  test("are refused above the largest size, and for a task with no chain", async () => {
    const { f, id, tree, head, refusal } = await chainTask();
    try {
      writeFileSync(join(tree, "big.bin"), "");
      truncateSync(join(tree, "big.bin"), MAX_TASK_FILE_BYTES + 1);
      git(tree, ["add", "-A"]);
      git(tree, ["commit", "-qm", "big"]);
      expect(await refusal(id, head(), "big.bin")).toEqual({
        status: 413,
        message: 'the file "big.bin" is larger than 10 MiB',
      });
      const bot = f.bots.list()[0];
      if (bot === undefined) throw new Error("no bot");
      const own = f.alpha.tasks.open({
        owner: { type: "bot", id: bot.id },
        opener: { type: "session", id: "lead" },
        message: "hello",
        rules: { queue: "default" },
      });
      expect(await refusal(own.id, head(), "big.bin")).toEqual({ status: 404, message: `task "${own.id}" has no chain` });
      expect((await f.api.listTasks({ bot: bot.id })).tasks[0]?.progress).toBeUndefined();
    } finally {
      await f.stop();
    }
  });

  test("a link's record says which task ran it, why it returned, and what its review found", async () => {
    const { f, id } = await chainTask();
    try {
      const tasks = f.alpha.tasks;
      const real = tasks.get(id);
      if (real === undefined) throw new Error("no task");
      const ended = { startedAt: 1, endedAt: 2, commit: "c1" };
      const finding = { severity: "major", file: "a.ts", line: 1, summary: "It fails.", fix: "Fix it." } as const;
      const chain = {
        ...real,
        links: [
          { id: `${id}-1`, number: 1, kind: "page", state: "passed", taskId: `${id}-1`, ...ended },
          { id: `${id}-2`, number: 2, kind: "build", state: "returned", returnedTo: 1, returnedBy: "failure", ...ended },
          { id: `${id}-3`, number: 3, kind: "review", state: "passed", reviewTaskId: `${id}-3`, ...ended },
        ],
      } as const;
      const review = { ...real, id: `${id}-3`, findings: [finding] };
      const get = (task: string) => (task === id ? chain : task === review.id ? review : undefined);
      const projects = [{ id: "alpha", projects: { ...f.alpha, tasks: { ...tasks, get, list: () => [], view: () => new TaskIndex(), modelOf: () => undefined, agentOf: () => undefined } } }];
      const input: HandlerInput = {
        params: { task: id },
        query: new URLSearchParams(),
        body: undefined,
        request: new Request("http://localhost/"),
        local: true,
        viaTailnet: false,
        starter: { client: "desktop", authorised: () => true },
      };
      const read = (await HANDLERS["readTask"]?.(input, { ...f.resources, projects })) as { links: unknown };
      expect(read.links).toEqual([
        { number: 1, kind: "page", state: "passed", taskId: `${id}-1`, ...ended },
        { number: 2, kind: "build", state: "returned", returnedBy: "failure", ...ended },
        { number: 3, kind: "review", state: "passed", reviewTaskId: `${id}-3`, findings: [finding], ...ended },
      ]);
    } finally {
      await f.stop();
    }
  });
});

describe("the folder of a task", () => {
  test("is its worktree, for an app on this machine, while the folder is there", async () => {
    const { f, id, tree, open } = await chainTask();
    try {
      // Through a proxy, so from another machine.
      const away = async (task: string): Promise<object> => {
        const answer = await fetch(`${f.server.origin}/v1/tasks/${task}`, {
          headers: { authorization: `Bearer ${f.token}`, "x-forwarded-for": "100.64.0.2" },
        });
        expect(answer.status).toBe(200);
        return (await answer.json()) as object;
      };
      const local = await f.api.readTask(id);
      expect(local.folder).toBe(tree);
      expect(local.folderElsewhere).toBeUndefined();
      const there = await away(id);
      expect(there).toMatchObject({ folderElsewhere: true });
      expect(Object.keys(there)).not.toContain("folder");
      expect(JSON.stringify(there)).not.toContain(tree);
      // No worktree was made for a task that has not started.
      const fresh = open();
      for (const read of [await f.api.readTask(fresh), await away(fresh)]) {
        expect(Object.keys(read)).not.toContain("folder");
        expect(Object.keys(read)).not.toContain("folderElsewhere");
      }
      rmSync(tree, { recursive: true, force: true });
      for (const read of [await f.api.readTask(id), await away(id)]) {
        expect(Object.keys(read)).not.toContain("folder");
        expect(Object.keys(read)).not.toContain("folderElsewhere");
      }
    } finally {
      await f.stop();
    }
  });

  test("is the tree a task reads; work on a worker node is elsewhere once the node has the folder", async () => {
    const { f, id, tree } = await chainTask();
    try {
      const tasks = f.alpha.tasks;
      const real = tasks.get(id);
      if (real === undefined) throw new Error("no task");
      const reading = { ...real, id: `${id}-r`, treeOf: id };
      const reviewing = { ...real, id: `${id}-v`, review: { of: id, commit: "c1" } };
      const onNode = { ...real, id: `${id}-n`, treeOf: id, rules: { ...real.rules, queue: "away" } };
      const known = [real, reading, reviewing, onNode];
      const get = (task: string) => known.find((one) => one.id === task);
      const settings = () => {
        const now = f.alpha.settings();
        return { ...now, queues: { ...now.queues, away: { agents: [], places: 1, workerNode: "linux" } } };
      };
      const served = { ...f.alpha, settings, tasks: { ...tasks, get, list: () => [], view: () => new TaskIndex(), modelOf: () => undefined, agentOf: () => undefined, barSteps: () => [] } };
      const folderOf = async (task: string): Promise<object> => {
        const input: HandlerInput = {
          params: { task },
          query: new URLSearchParams(),
          body: undefined,
          request: new Request("http://localhost/"),
          local: true,
          viaTailnet: false,
          starter: { client: "desktop", authorised: () => true },
        };
        const read = await HANDLERS["readTask"]?.(input, { ...f.resources, projects: [{ id: "alpha", projects: served }] });
        const { folder, folderElsewhere } = read as { folder?: unknown; folderElsewhere?: unknown };
        return { ...(folder === undefined ? {} : { folder }), ...(folderElsewhere === undefined ? {} : { folderElsewhere }) };
      };
      expect(await folderOf(reading.id)).toEqual({ folder: tree });
      expect(await folderOf(reviewing.id)).toEqual({ folder: tree });
      // The server has the tree, but the agent's node has made no folder yet.
      expect(await folderOf(onNode.id)).toEqual({});
      // Its own folder there, as a link that only reads has, or the chain's, as a link that writes has.
      for (const made of [onNode.id, id]) {
        f.resources.store.put("worker-node-folder", made, { project: "alpha", path: "/alpha" }, "test");
        expect(await folderOf(onNode.id)).toEqual({ folderElsewhere: true });
        f.resources.store.remove("worker-node-folder", made, "test");
      }
    } finally {
      await f.stop();
    }
  });
});
