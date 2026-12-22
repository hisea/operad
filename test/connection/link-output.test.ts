/** The output of a link's commands, read by the link's number while they run and after they ended. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LOG_TAIL_READ_BYTES, resolveProjectSettings, validateProjectSettings } from "../../src/index.ts";
import { TOOLS } from "../../src/connection/tools.ts";
import { commitFile, git } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, waitForFile } from "../support.ts";
import { httpFixture, raw } from "./http-support.ts";
import { waitLine } from "../fixtures/wait-line.ts";

afterAll(cleanupTempRoots);

/** A task of a served project whose work is finished, at its first exec link. */
async function atExecLink(run: (root: string) => readonly string[]) {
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
        queues: { default: { agents: ["fake"], places: 1 }, build: { places: 1 } },
        checks: ["echo the check ran"],
        checksQueue: "build",
        kinds: {
          code: { queue: "default", brief: "work.md", then: "package" },
          package: { queue: "build", run: [...run(f.root)], then: "check" },
          check: { queue: "build", run: ["echo the check ran"] },
        },
        defaultKind: "code",
      }),
    ),
  );
  const task = f.alpha.openTask({
    owner: { type: "project", id: "alpha" },
    opener: { type: "session", id: "lead" },
    message: "do it",
  });
  f.alpha.tasks.start(task.id);
  const tree = f.alpha.ensureWorktree(task.id);
  if (tree.kind !== "ready") throw new Error(tree.message);
  commitFile(tree.path, "a.txt");
  f.alpha.tasks.finishWork(task.id);
  const readTask = async (): Promise<readonly Record<string, unknown>[]> => {
    const answer = await TOOLS.find((item) => item.name === "read_task")?.run(
      { task: task.id },
      {
        store: f.store,
        chats: f.chats,
        served: [{ id: "alpha", projects: f.alpha }],
        grant: { session: "lead", projects: ["alpha"], createdAt: 0 },
        log: () => undefined,
      },
    );
    return (answer as { links: Record<string, unknown>[] }).links;
  };
  return { f, id: task.id, readTask };
}

describe("the output of a link", () => {
  test("is read while its commands run and after they ended", async () => {
    const { f, id, readTask } = await atExecLink((root) => [
      "echo first command",
      `touch '${join(root, "started")}'; ${waitLine(join(root, "release"))}; echo second command`,
    ]);
    try {
      const running = f.alpha.tasks.runChecks(id);
      await waitForFile(join(f.root, "started"));
      expect(await f.api.readLinkOutput(id, "2")).toEqual({
        number: 2, kind: "package", state: "open", output: "first command\n",
      });
      expect((await readTask())[1]).toMatchObject({ kind: "package", log_tail: "first command\n" });
      writeFileSync(join(f.root, "release"), "");
      await running;
      const ended = { number: 2, kind: "package", state: "passed", output: "first command\nsecond command\n" };
      expect(await f.api.readLinkOutput(id, "2")).toEqual(ended);
      // The check has begun but not run: it has written nothing yet.
      expect(await f.api.readLinkOutput(id, "3")).toMatchObject({ state: "open", output: "" });
      await f.alpha.tasks.runChecks(id);
      expect(await f.api.readLinkOutput(id, "3")).toMatchObject({ state: "passed", output: "the check ran\n" });
      expect(await f.api.readLinkOutput(id, "2")).toEqual(ended);
      // The ended check is the task's check result; read_task does not say it twice.
      expect((await readTask()).every((link) => !("log_tail" in link))).toBe(true);
    } finally {
      writeFileSync(join(f.root, "release"), "");
      await f.stop();
    }
  });

  test("has the limit of a check log, and only a link of commands has one", async () => {
    const { f, id } = await atExecLink(() => ["head -c 20000 /dev/zero | tr '\\0' x; echo; echo the end"]);
    try {
      await f.alpha.tasks.runChecks(id);
      const { output } = await f.api.readLinkOutput(id, "2");
      expect(output).toHaveLength(LOG_TAIL_READ_BYTES);
      // A log written in steps leaves out the newline each step ends at, and where that is depends on the pipe.
      expect(output).toMatch(/x\n?the end\n?$/);
      expect(await f.api.readLinkOutput(id, "1")).toEqual({ number: 1, kind: "code", state: "passed" });
      const refused = await raw(f, "GET", `/v1/tasks/${id}/links/9/output`, f.token);
      expect(refused.status).toBe(404);
      expect(((await refused.json()) as { message: string }).message).toBe(`there is no link "9" in task "${id}"`);
    } finally {
      await f.stop();
    }
  });
});
