/** The files of a chain's links after its merge, with real git. */

import { afterAll, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { linkFiles, taskFile, type Task } from "../../src/index.ts";
import { chainWorld, commits, says } from "../fixtures/chain-world.ts";
import { commitFile, git } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, waitUntil } from "../support.ts";

afterAll(cleanupTempRoots);

test("a finished chain's links list their own images and serve them, after the merge and with the branch deleted", async () => {
  const w = await chainWorld({ chain: ["image", "code"] });
  try {
    const { id } = w.open("one");
    commits(await w.adapter.session(), "first.png", "Drawn.", "first");
    const code = await w.adapter.session();
    const tree = code.request.cwd;
    // Main goes on and is merged in the middle of the second link, with a conflict in an image of both.
    commitFile(w.path, "main.png");
    commitFile(w.path, "page.png", "of main");
    commitFile(tree, "page.png", "of the link");
    git(tree, ["merge", "-q", "--no-ff", "--no-commit", "-X", "ours", "main"]);
    writeFileSync(join(tree, "page.png"), "of both");
    git(tree, ["commit", "-qam", "merge main"]);
    commits(code, "second.png", "Written.", "second");
    const ended = await w.reach(id, (task) => task.state === "pending");

    const settings = w.project().settings();
    const files = (task: Task) =>
      (task.links ?? []).map((link) => linkFiles(w.path, settings, task, link).files);
    const own = [["first.png"], ["page.png", "second.png"]];
    expect(files(ended)).toEqual(own);

    commitFile(w.path, "later.png");
    w.accept(id);
    const done = await w.done(id);
    await waitUntil(() => git(w.path, ["branch", "--list", `work/${id}`]) === "");
    commitFile(w.path, "after.png");
    git(w.path, ["merge-base", "--is-ancestor", done.links?.[1]?.commit ?? "", "main"]);
    expect(files(done)).toEqual(own);

    const served = (number: number, path: string): string | undefined => {
      const file = taskFile(w.path, done, done.links?.[number - 1]?.commit ?? "", path);
      return file.kind === "file" ? Buffer.from(file.data).toString() : undefined;
    };
    expect(served(1, "first.png")).toBe("first");
    expect(served(2, "page.png")).toBe("of both");
    expect(served(2, "second.png")).toBe("second");
  } finally {
    await w.close();
  }
});

test("a finished chain whose last link changed nothing lists nothing for it", async () => {
  const w = await chainWorld({ chain: ["image", "code"] });
  try {
    const { id } = w.open("one");
    commits(await w.adapter.session(), "first.png", "Drawn.");
    says(await w.adapter.session(), "Nothing to add.");
    await w.reach(id, (task) => task.state === "pending");
    w.accept(id);
    const done = await w.done(id);
    const settings = w.project().settings();
    expect(done.links?.map((link) => linkFiles(w.path, settings, done, link).files)).toEqual([["first.png"], []]);
  } finally {
    await w.close();
  }
});
