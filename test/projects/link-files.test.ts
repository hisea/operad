/** The files of a chain's links, from the history of its branch: real git, no runner. */

import { afterAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { linkFiles, taskFile } from "../../src/projects/link-files.ts";
import { loadProjectSettingsSync, resolveProjectSettings } from "../../src/index.ts";
import type { ChainLink } from "../../src/tasks/chain.ts";
import type { TaskLink } from "../../src/tasks/links.ts";
import type { Task } from "../../src/tasks/types.ts";
import { commitFile, git, makeProject } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { taskRecord } from "../tasks/task-record-fixture.ts";

afterAll(cleanupTempRoots);

const agent = (kind: string): ChainLink => ({ kind, doer: "agent", changes: true, reviews: false, queue: "q", brief: `${kind}.md` });

interface Branch {
  readonly main: string;
  /** The work tree of the chain's branch. */
  readonly tree: string;
  head(): string;
}

/** Runs each link's history on the chain's branch and records where it began and ended. */
async function chain(
  links: readonly ((branch: Branch) => void)[],
  before: (main: string) => void = () => undefined,
) {
  const root = await tempRoot();
  const main = join(root, "p");
  makeProject(main, {});
  before(main);
  const tree = join(root, "tree");
  git(main, ["worktree", "add", "-q", "-b", "work/t", tree]);
  const branch: Branch = { main, tree, head: () => git(tree, ["rev-parse", "HEAD"]) };
  const records: TaskLink[] = links.map((work, index) => {
    const startCommit = branch.head();
    work(branch);
    return {
      id: `t-${index + 1}`, number: index + 1, kind: index === 0 ? "image" : "code",
      state: "passed", startedAt: 1, endedAt: 2, startCommit, commit: branch.head(),
    };
  });
  const task = taskRecord({ chain: [agent("image"), agent("code")], links: records });
  const settings = resolveProjectSettings(loadProjectSettingsSync(main));
  const listed = (of: Task = task) => (of.links ?? []).map((link) => linkFiles(main, settings, of, link).files);
  /** The task is merged into main, its branch removed, and main goes on. */
  const merge = (): void => {
    git(main, ["merge", "-q", "--no-ff", "--no-edit", "work/t"]);
    git(main, ["worktree", "remove", "--force", tree]);
    git(main, ["branch", "-qD", "work/t"]);
    commitFile(main, "after.png");
  };
  return { main, task, listed, merge };
}

const commit = (files: readonly string[]) => (branch: Branch): void => {
  for (const file of files) commitFile(branch.tree, file);
};

/** Merges main into the branch; a file both sides changed is left as main has it. */
const takeMain = (tree: string): void => {
  git(tree, ["merge", "-q", "--no-ff", "--no-edit", "-X", "theirs", "main"]);
};

/** Main goes on by two commits, the second a merge with a side branch. */
const advance = (main: string): void => {
  commitFile(main, "main.png");
  git(main, ["checkout", "-q", "-b", "side"]);
  commitFile(main, "side.png");
  git(main, ["checkout", "-q", "main"]);
  git(main, ["merge", "-q", "--no-ff", "--no-edit", "side"]);
};

const withImages = (names: readonly string[]) => (main: string): void => {
  for (const name of names) commitFile(main, name, "first");
};

const HISTORIES: readonly {
  readonly name: string;
  readonly before?: (main: string) => void;
  readonly links: readonly ((branch: Branch) => void)[];
  readonly files: readonly (readonly string[])[];
}[] = [
  {
    name: "a link that changed nothing has none",
    links: [commit(["first.png"]), () => undefined],
    files: [["first.png"], []],
  },
  {
    name: "an image of an earlier link that main changed too is not the later link's, which merged main",
    before: withImages(["shared.png", "both.png"]),
    links: [
      ({ tree }) => {
        commitFile(tree, "both.png", "of the link");
        commitFile(tree, "shared.png", "of the link");
      },
      ({ main, tree }) => {
        for (const name of ["shared.png", "both.png", "main.png"]) commitFile(main, name, "of main");
        // It takes main's content of one image, and draws the other anew in the merge itself.
        takeMain(tree);
        writeFileSync(join(tree, "both.png"), "of both");
        git(tree, ["commit", "-qa", "--amend", "--no-edit"]);
        commitFile(tree, "page.png");
      },
    ],
    files: [["both.png", "shared.png"], ["both.png", "page.png"]],
  },
  {
    name: "an image a merge of main gives back its first content is the link's, and one made and taken away is not",
    before: withImages(["kept.png", "gone.png"]),
    links: [
      commit(["image.png"]),
      ({ main, tree }) => {
        for (const name of ["kept.png", "passing.png"]) commitFile(tree, name, "of the link");
        for (const name of ["kept.png", "main.png"]) commitFile(main, name, "of main");
        // The merge settles on neither side's content of the image, but on what the link began with.
        takeMain(tree);
        writeFileSync(join(tree, "kept.png"), "first");
        git(tree, ["commit", "-qa", "--amend", "--no-edit"]);
        git(tree, ["rm", "-q", "gone.png", "passing.png"]);
        git(tree, ["commit", "-qm", "remove two"]);
        commitFile(tree, "page.png");
      },
    ],
    files: [["image.png"], ["gone.png", "kept.png", "page.png"]],
  },
  {
    name: "a link entered again after a merge of main lists all it made and none of main's",
    links: [
      ({ main, tree }) => {
        commitFile(tree, "first.png");
        commitFile(tree, "bad.txt");
        commitFile(main, "main.png");
        takeMain(tree);
        git(tree, ["rm", "-q", "bad.txt"]);
        git(tree, ["commit", "-qm", "remove bad.txt"]);
        commitFile(tree, "second.png");
      },
    ],
    files: [["first.png", "second.png"]],
  },
  {
    name: "a fresh branch that takes main in by a fast-forward lists its own commit only",
    links: [
      ({ main, tree }) => {
        advance(main);
        git(tree, ["merge", "-q", "--ff", "main"]);
        commitFile(tree, "first.png");
      },
      () => undefined,
    ],
    files: [["first.png"], []],
  },
  {
    // The second link begins on a commit its branch no longer has, and holds the first one's commits written anew.
    name: "a branch rebased onto main during a link lists the link's commits and none of main's",
    links: [
      ({ main, tree }) => {
        commitFile(tree, "first.png");
        advance(main);
        git(tree, ["rebase", "-q", "main"]);
        commitFile(tree, "second.png");
      },
      ({ main, tree }) => {
        commitFile(main, "later.png");
        git(tree, ["rebase", "-q", "main"]);
        commitFile(tree, "page.png");
      },
    ],
    files: [["first.png", "second.png"], ["first.png", "page.png", "second.png"]],
  },
];

describe("the files each link of a chain lists", () => {
  test.each([...HISTORIES])("$name", async ({ before, links, files }) => {
    const w = await chain(links, before);
    expect(w.listed()).toEqual([...files] as string[][]);
  });

  test("are listed and served the same once the chain is merged and its branch is gone", async () => {
    const w = await chain([
      ({ tree }) => commitFile(tree, "first.png", "first"),
      ({ main, tree }) => {
        // Main goes on and is merged in the middle of the link, with a conflict in an image of both.
        commitFile(main, "main.png");
        commitFile(main, "page.png", "of main");
        commitFile(tree, "page.png", "of the link");
        git(tree, ["merge", "-q", "--no-ff", "--no-commit", "-X", "ours", "main"]);
        writeFileSync(join(tree, "page.png"), "of both");
        git(tree, ["commit", "-qam", "merge main"]);
        commitFile(tree, "second.png", "second");
      },
    ]);
    const own = [["first.png"], ["page.png", "second.png"]];
    expect(w.listed()).toEqual(own);
    w.merge();
    expect(w.listed()).toEqual(own);
    // Stored before links kept where they began, it lists the same.
    const old = w.task.links?.map(({ startCommit: _startCommit, ...link }): TaskLink => link);
    expect(w.listed({ ...w.task, links: old })).toEqual(own);

    const served = (number: number, path: string): string | undefined => {
      const file = taskFile(w.main, w.task, w.task.links?.[number - 1]?.commit ?? "", path);
      return file.kind === "file" ? Buffer.from(file.data).toString() : undefined;
    };
    expect(served(1, "first.png")).toBe("first");
    expect(served(2, "page.png")).toBe("of both");
    expect(served(2, "second.png")).toBe("second");
  });
});
