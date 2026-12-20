import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createSessionToken,
  defaultBrief,
  reviewInstructionsText,
  startMcpServer,
} from "../../src/index.ts";
import { commitFile, git, makeProject, openWorld } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { fixture, ok, refused, type Fixture } from "./support.ts";

afterAll(cleanupTempRoots);

function unrelatedTaskBranch(folder: string, taskId: string): void {
  const tree = git(folder, ["rev-parse", "main^{tree}"]);
  const commit = git(folder, ["commit-tree", tree, "-m", "unrelated"]);
  git(folder, ["update-ref", `refs/heads/work/${taskId}`, commit]);
}

describe("the brief in a task's first message", () => {
  test("open_task adds the project's work brief after the opener's text; read_task names it", async () => {
    const f = await fixture({
      prepareFolder: (folder) => {
        mkdirSync(join(folder, ".operad", "brief"), { recursive: true });
        writeFileSync(join(folder, ".operad", "brief", "work.md"), "WORK RULES\n");
      },
    });
    const opened = await ok(f, "open_task", { project: "alpha", title: "one", text: "do one" });
    const task = String(opened.task);
    expect(f.alpha.tasks.get(task)?.messages[0]?.text).toBe("do one\n\n---\n\nWORK RULES\n");
    const read = await ok(f, "read_task", { task });
    expect(read.instructions).toEqual([{ text: "do one" }]);
    expect(read.brief).toBe(".operad/brief/work.md");
    expect((read.instructions as { text: string }[]).map((item) => item.text).join("\n")).not.toContain("WORK RULES");
    await f.stop();
  });

  test("editing the brief after a task opened leaves that task's first message unchanged", async () => {
    const f = await fixture({
      prepareFolder: (folder) => {
        mkdirSync(join(folder, ".operad", "brief"), { recursive: true });
        writeFileSync(join(folder, ".operad", "brief", "work.md"), "WORK RULES\n");
      },
    });
    const opened = await ok(f, "open_task", { project: "alpha", title: "one", text: "do one" });
    const task = String(opened.task);
    writeFileSync(join(f.alpha.projectPath, ".operad", "brief", "work.md"), "CHANGED RULES\n");
    expect(f.alpha.tasks.get(task)?.messages[0]?.text).toBe("do one\n\n---\n\nWORK RULES\n");
    const read = await ok(f, "read_task", { task });
    expect(read.instructions).toEqual([{ text: "do one" }]);
    expect(read.brief).toBe(".operad/brief/work.md");
    expect((read.instructions as { text: string }[]).map((item) => item.text).join("\n")).not.toContain("CHANGED RULES");
    await f.stop();
  });

  test("a missing brief file still opens the task with the default", async () => {
    const f = await fixture();
    const opened = await ok(f, "open_task", { project: "alpha", title: "one", text: "do one" });
    const task = String(opened.task);
    expect(f.alpha.tasks.get(task)?.messages[0]?.text).toBe(
      `do one\n\n---\n\n${defaultBrief("work")}`,
    );
    const read = await ok(f, "read_task", { task });
    expect(read.instructions).toEqual([{ text: "do one" }]);
    expect(read.brief).toBe(".operad/brief/work.md");
    await f.stop();
  });

  test("open_review adds the project's review brief after the opener's text; read_task names it", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    makeProject(folder, { checks: ["true"], openerMayAccept: true });
    mkdirSync(join(folder, ".operad", "brief"), { recursive: true });
    writeFileSync(join(folder, ".operad", "brief", "review.md"), "REVIEW RULES\n");
    const w = openWorld({ root });
    const server = startMcpServer({
      store: w.store,
      chats: w.runner.chats,
      projects: w.runner.served,
    });
    const { token } = createSessionToken(w.store, { session: "lead", projects: ["p"] });
    const client = { server, token } as unknown as Fixture;
    try {
      const task = String(
        (await ok(client, "open_task", { project: "p", title: "one", text: "do one" })).task,
      );
      const session = await w.adapter.session();
      commitFile(session.request.cwd, "feature.txt");
      session.end("done");
      await w.reach(task, (found) => found.state === "pending");

      const review = await ok(client, "open_review", { task, text: "look" });
      const reviewTask = String(review.task);
      const commit = String(review.commit);
      const base = git(folder, ["merge-base", "main", commit]);
      const range = [
        `The whole change to review is from the merge base ${base} with the main branch to commit ${commit}.`,
        `Read it with \`git diff ${base}...${commit}\` and \`git log ${base}..${commit}\`.`,
        "A later commit that only adds tests or mutation rows does not stand for the work before it.",
      ].join("\n");
      const reviewed = w.project().tasks.get(task);
      if (reviewed === undefined) throw new Error("no reviewed task");
      const opener = `Review task ${task} at commit ${commit}. Do not change any file.\n\n${range}\n\n${reviewInstructionsText(reviewed)}\n\nlook`;
      expect(w.project().tasks.get(reviewTask)?.messages[0]?.text).toBe(
        `${opener}\n\n---\n\nREVIEW RULES\n`,
      );
      const read = await ok(client, "read_task", { task: reviewTask });
      expect(read.instructions).toEqual([
        {
          text: opener,
          added: `Read only: change no file. The commit to review is ${commit}.`,
        },
      ]);
      expect(read.brief).toBe(".operad/brief/review.md");
      expect((read.instructions as { text: string }[]).map((item) => item.text).join("\n")).not.toContain("REVIEW RULES");

      const reader = await w.adapter.session();
      // A review is told to change nothing; its access does not hold it to that.
      expect(reader.request.access.readOnly).toBeUndefined();
      reader.end("done");
      await w.reach(reviewTask, (found) => found.state === "done");
    } finally {
      await server.stop();
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a second open_review names the previous commit and the whole range", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    makeProject(folder, { checks: ["true"], openerMayAccept: true });
    const w = openWorld({ root });
    const server = startMcpServer({
      store: w.store,
      chats: w.runner.chats,
      projects: w.runner.served,
    });
    const { token } = createSessionToken(w.store, { session: "lead", projects: ["p"] });
    const client = { server, token } as unknown as Fixture;
    try {
      const task = String(
        (await ok(client, "open_task", { project: "p", title: "one", text: "do one" })).task,
      );
      const session = await w.adapter.session();
      commitFile(session.request.cwd, "feature.txt");
      session.end("done");
      await w.reach(task, (found) => found.state === "pending");

      const first = await ok(client, "open_review", { task, text: "first look" });
      const firstTask = String(first.task);
      const firstCommit = String(first.commit);
      const firstReader = await w.adapter.session();
      firstReader.end("done");
      await w.reach(firstTask, (found) => found.state === "done");

      commitFile(w.project().worktreePath(task), "second.txt");
      const second = await ok(client, "open_review", { task, text: "second look" });
      const secondTask = String(second.task);
      const secondCommit = String(second.commit);
      expect(secondCommit).not.toBe(firstCommit);
      const base = git(folder, ["merge-base", "main", secondCommit]);
      const message = w.project().tasks.get(secondTask)?.messages[0]?.text ?? "";
      expect(message).toContain(`merge base ${base}`);
      expect(message).toContain(`to commit ${secondCommit}`);
      expect(message).toContain(`git diff ${base}...${secondCommit}`);
      expect(message).toContain(`git log ${base}..${secondCommit}`);
      expect(message).toContain(`previous review read commit ${firstCommit}`);
      expect(message).toContain("second look");

      const secondReader = await w.adapter.session();
      secondReader.end("done");
      await w.reach(secondTask, (found) => found.state === "done");
    } finally {
      await server.stop();
      await w.runner.stop();
      w.store.close();
    }
  });

  test("open_review refuses with its own reason when the task has no merge base with main", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    makeProject(folder, { checks: ["true"], openerMayAccept: true });
    const w = openWorld({ root });
    const server = startMcpServer({
      store: w.store,
      chats: w.runner.chats,
      projects: w.runner.served,
    });
    const { token } = createSessionToken(w.store, { session: "lead", projects: ["p"] });
    const client = { server, token } as unknown as Fixture;
    try {
      const task = String(
        (await ok(client, "open_task", { project: "p", title: "one", text: "do one" })).task,
      );
      const session = await w.adapter.session();
      commitFile(session.request.cwd, "feature.txt");
      session.end("done");
      await w.reach(task, (found) => found.state === "pending");

      unrelatedTaskBranch(folder, task);
      const reason = await refused(client, "open_review", { task, text: "look" });
      expect(reason).toContain("has no merge base with main");
      expect(reason).not.toContain("no commit to review yet");
    } finally {
      await server.stop();
      await w.runner.stop();
      w.store.close();
    }
  });
});
