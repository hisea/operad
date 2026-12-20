// A review task says which task it reviews in the HTTP task summary, both when
// the server opens it and through `open_review`.
import { afterAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../fixtures/runner-world.ts";
import { cleanupTempRoots } from "../support.ts";
import { httpFixture } from "./http-support.ts";

afterAll(cleanupTempRoots);

async function openReviewTool(origin: string, session: string, task: string): Promise<string> {
  const response = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${session}`, "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "open_review", arguments: { task, text: "look" } },
    }),
  });
  const body = (await response.json()) as {
    result?: { isError?: boolean; content?: { text?: string }[]; structuredContent?: { task?: string } };
  };
  expect(body.result?.isError, body.result?.content?.[0]?.text).toBeUndefined();
  return String(body.result?.structuredContent?.task);
}

describe("a review task's task summary", () => {
  test("says the task it reviews over HTTP for a server-opened review and one opened with open_review, and the list keeps both", async () => {
    const f = await httpFixture();
    try {
      const path = f.alpha.projectPath;
      git(path, ["init", "-q", "-b", "main"]);
      git(path, ["config", "user.name", "test"]);
      git(path, ["config", "user.email", "test@example.com"]);
      writeFileSync(join(path, ".gitignore"), ".operad/\n.operad-worktrees/\n");
      git(path, ["add", ".gitignore"]);
      git(path, ["commit", "-qm", "start"]);

      const parent = f.alpha.tasks.open({
        id: "t1",
        owner: { type: "project", id: "alpha" },
        opener: { type: "session", id: "lead" },
        message: "do one",
        rules: { queue: "default", checks: ["true"], doneBy: "accept" },
      });
      f.alpha.tasks.start(parent.id);
      const tree = f.alpha.ensureWorktree(parent.id);
      if (tree.kind !== "ready") throw new Error(tree.message);
      writeFileSync(join(tree.path, "feature.txt"), "work\n");
      git(tree.path, ["add", "feature.txt"]);
      git(tree.path, ["commit", "-qm", "feature"]);
      const commit = git(tree.path, ["rev-parse", "HEAD"]);

      const manualId = await openReviewTool(f.server.origin, f.session, parent.id);
      const automatic = f.alpha.openTask({
        id: "r-auto",
        owner: { type: "project", id: "alpha" },
        opener: { type: "chat", id: "project-alpha" },
        title: `Review of ${parent.title ?? parent.id}`,
        message: "review it",
        review: { of: parent.id, commit },
        reviewAutomatic: true,
        rules: { queue: "default" },
      });

      const list = await f.api.listTasks();
      expect(list.tasks.map((task) => task.id)).toEqual(expect.arrayContaining([parent.id, manualId, automatic.id]));
      expect(list.tasks.find((task) => task.id === parent.id)?.reviewOf).toBeUndefined();
      expect(list.tasks.find((task) => task.id === manualId)?.reviewOf).toBe(parent.id);
      expect(list.tasks.find((task) => task.id === automatic.id)?.reviewOf).toBe(parent.id);
      expect((await f.api.readTask(manualId)).reviewOf).toBe(parent.id);
      expect((await f.api.readTask(automatic.id)).reviewOf).toBe(parent.id);
    } finally {
      await f.stop();
    }
  });
});
