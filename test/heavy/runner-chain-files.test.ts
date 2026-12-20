/** The files of a chain's links after its merge, with real git. */

import { afterAll, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { linkFiles, taskFile, type Task, type TaskLink } from "../../src/index.ts";
import { chainWorld, commits, makeChainProject, openChainWorld, says } from "../fixtures/chain-world.ts";
import { commitFile, git } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot, waitUntil } from "../support.ts";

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
    // Stored before links kept where they began, it lists the same.
    const stored = done.links?.map(({ startCommit: _startCommit, ...link }): TaskLink => link);
    expect(files({ ...done, links: stored })).toEqual(own);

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

/** The names each link of a task lists. */
const listed = (w: ReturnType<typeof openChainWorld>, id: string) =>
  w.task(id).links?.map((link) => linkFiles(w.path, w.project().settings(), w.task(id), link).files);

/** Merges main into a work tree; a file both sides changed is left as main has it. */
const takeMain = (tree: string): void => {
  git(tree, ["merge", "-q", "--no-ff", "--no-edit", "-X", "theirs", "main"]);
};

test("an image of an earlier link that main changed too is not the later link's, which merged main", async () => {
  const root = await tempRoot();
  makeChainProject(root, { chain: ["image", "code"] });
  for (const name of ["shared.png", "both.png"]) commitFile(join(root, "p"), name, "first");
  const w = openChainWorld(root);
  try {
    const { id } = w.open("one");
    const image = await w.adapter.session();
    commitFile(image.request.cwd, "both.png", "of the link");
    commits(image, "shared.png", "Drawn.", "of the link");
    const code = await w.adapter.session();
    for (const name of ["shared.png", "both.png", "main.png"]) commitFile(w.path, name, "of main");
    // It takes main's content of one image, and draws the other anew in the merge itself.
    takeMain(code.request.cwd);
    writeFileSync(join(code.request.cwd, "both.png"), "of both");
    git(code.request.cwd, ["commit", "-qa", "--amend", "--no-edit"]);
    commits(code, "page.png", "Written.");
    await w.reach(id, (task) => task.state === "pending");
    expect(listed(w, id)).toEqual([["both.png", "shared.png"], ["both.png", "page.png"]]);
  } finally {
    await w.close();
  }
});

test("an image a merge of main gives back its first content is still the link's, and one made and taken away is not", async () => {
  const root = await tempRoot();
  makeChainProject(root, { chain: ["image", "code"] });
  for (const name of ["kept.png", "gone.png"]) commitFile(join(root, "p"), name, "first");
  const w = openChainWorld(root);
  try {
    const { id } = w.open("one");
    commits(await w.adapter.session(), "image.png", "Drawn.");
    const code = await w.adapter.session();
    const tree = code.request.cwd;
    for (const name of ["kept.png", "passing.png"]) commitFile(tree, name, "of the link");
    for (const name of ["kept.png", "main.png"]) commitFile(w.path, name, "of main");
    // The merge settles on neither side's content of the image, but on what the link began with.
    takeMain(tree);
    writeFileSync(join(tree, "kept.png"), "first");
    git(tree, ["commit", "-qa", "--amend", "--no-edit"]);
    git(tree, ["rm", "-q", "gone.png", "passing.png"]);
    git(tree, ["commit", "-qm", "remove two"]);
    commits(code, "page.png", "Written.");
    await w.reach(id, (task) => task.state === "pending");
    expect(listed(w, id)).toEqual([["image.png"], ["gone.png", "kept.png", "page.png"]]);
  } finally {
    await w.close();
  }
});

test("the chain's own link lists all it made after a return and a merge of main, and none of main's", async () => {
  const w = await chainWorld({ chain: ["image", "check"] });
  try {
    const { id } = w.open("one");
    const first = await w.adapter.session();
    const start = git(first.request.cwd, ["rev-parse", "HEAD"]);
    commitFile(first.request.cwd, "first.png");
    commits(first, "bad.txt", "Drawn.");
    const again = await w.adapter.session();
    expect(w.links(id)).toEqual(["1 image open", "2 check returned"]);
    commitFile(w.path, "main.png");
    takeMain(again.request.cwd);
    git(again.request.cwd, ["rm", "-q", "bad.txt"]);
    git(again.request.cwd, ["commit", "-qm", "remove bad.txt"]);
    commits(again, "second.png", "Drawn again.");
    await w.reach(id, (task) => task.state === "pending");
    expect(w.task(id).links?.[0]?.startCommit).toBe(start);
    expect(listed(w, id)?.[0]).toEqual(["first.png", "second.png"]);
  } finally {
    await w.close();
  }
});

/** Main goes on by two commits, the second a merge with a side branch. */
const advance = (path: string): void => {
  commitFile(path, "main.png");
  git(path, ["checkout", "-q", "-b", "side"]);
  commitFile(path, "side.png");
  git(path, ["checkout", "-q", "main"]);
  git(path, ["merge", "-q", "--no-ff", "--no-edit", "side"]);
};

test("a fresh branch that takes main in by a fast-forward lists its own commit only, also once the chain is merged", async () => {
  const w = await chainWorld({ chain: ["image", "code"] });
  try {
    const { id } = w.open("one");
    const image = await w.adapter.session();
    advance(w.path);
    git(image.request.cwd, ["merge", "-q", "--ff", "main"]);
    expect(git(image.request.cwd, ["rev-parse", "HEAD"])).toBe(git(w.path, ["rev-parse", "main"]));
    commits(image, "first.png", "Drawn.");
    says(await w.adapter.session(), "Nothing to add.");
    await w.reach(id, (task) => task.state === "pending");
    expect(listed(w, id)).toEqual([["first.png"], []]);
    w.accept(id);
    await w.done(id);
    commitFile(w.path, "after.png");
    expect(listed(w, id)).toEqual([["first.png"], []]);
  } finally {
    await w.close();
  }
});

test("a branch rebased onto main during a link lists the link's commits and none of main's", async () => {
  const w = await chainWorld({ chain: ["image", "code"] });
  try {
    const { id } = w.open("one");
    const image = await w.adapter.session();
    const tree = image.request.cwd;
    commitFile(tree, "first.png");
    advance(w.path);
    git(tree, ["rebase", "-q", "main"]);
    commits(image, "second.png", "Drawn.");
    const code = await w.adapter.session();
    const start = git(tree, ["rev-parse", "HEAD"]);
    commitFile(w.path, "later.png");
    git(code.request.cwd, ["rebase", "-q", "main"]);
    commits(code, "page.png", "Written.");
    await w.reach(id, (task) => task.state === "pending");
    // The second link begins on a commit its branch no longer has, and holds the first one's commits written anew.
    expect(w.task(id).links?.[1]?.startCommit).toBe(start);
    expect(listed(w, id)).toEqual([["first.png", "second.png"], ["first.png", "page.png", "second.png"]]);
  } finally {
    await w.close();
  }
});

test("a link that committed nothing before main moved on begins where its branch is when it is entered again", async () => {
  const w = await chainWorld({ chain: ["image", "code"], settings: { prepare: ["true"] } });
  try {
    const { id } = w.open("one");
    (await w.adapter.session()).end("failed", { message: "broken" });
    await w.reach(id, (task) => task.state === "pending");
    // Its branch has no commits, so the prepare step moves it on to main.
    commitFile(w.path, "main.png");
    await w.runner.reply(id, "Go on.");
    commits(await w.adapter.session(), "first.png", "Drawn.");
    await w.reach(id, (task) => task.links?.[0]?.state === "passed");
    expect(listed(w, id)?.[0]).toEqual(["first.png"]);
  } finally {
    await w.close();
  }
});
