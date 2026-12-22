// What of a task's branch a review's answer still stands for, and which files
// the branch changed. Git alone: no runner and no store.

import { afterAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { filesOnlyPersonAccepts, sameTaskChange, taskChangedFiles, taskCommit } from "../../src/projects/review.ts";
import type { ProjectSettings } from "../../src/tasks/project-settings.ts";
import { commitFile, git, makeProject } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const SETTINGS: ProjectSettings = { mainBranch: "main", defaultQueue: "default", queues: {} };

// A project on main with `files`, and the task branch `work/t` checked out.
async function repo(files: Readonly<Record<string, string>> = {}): Promise<string> {
  const folder = join(await tempRoot(), "p");
  makeProject(folder, {});
  for (const [name, text] of Object.entries(files)) commitFile(folder, name, text);
  git(folder, ["checkout", "-qb", "work/t"]);
  return folder;
}

function onMain(folder: string, file: string, text: string): void {
  git(folder, ["checkout", "-q", "main"]);
  commitFile(folder, file, text);
  git(folder, ["checkout", "-q", "work/t"]);
}

const mergeMain = (folder: string): string => git(folder, ["merge", "--no-ff", "main", "-m", "merge main"]);

function resolve(folder: string, text: string): void {
  expect(() => mergeMain(folder)).toThrow();
  writeFileSync(join(folder, "conflict.txt"), text);
  git(folder, ["add", "conflict.txt"]);
  git(folder, ["commit", "-qm", "resolve"]);
}

function tip(folder: string): string {
  const commit = taskCommit(folder, "t");
  if (commit === undefined) throw new Error("the task branch has no commit");
  return commit;
}

const LINES = (fourth: string): string => `line1\nline2\nline3\n${fourth}\nline5\nline6\nline7\nline8\nline9\n`;

// The branch's work, then what happens to it after the review read it.
const CASES: readonly {
  readonly name: string;
  readonly files?: Readonly<Record<string, string>>;
  readonly work: readonly [file: string, text: string];
  readonly then: (folder: string) => void;
  readonly same: boolean;
}[] = [
  {
    name: "main is merged into the branch, the same file changed on both",
    files: { "feature.txt": LINES("old") },
    work: ["feature.txt", LINES("new")],
    then: (folder) => {
      onMain(folder, "feature.txt", "top1\ntop2\nline1\nline2\nline3\nold\nline5\nline6\nline7 changed\nline8\nline9\n");
      mergeMain(folder);
    },
    same: true,
  },
  {
    name: "the branch is rebased onto main",
    work: ["one.txt", "one\n"],
    then: (folder) => {
      onMain(folder, "main.txt", "main\n");
      git(folder, ["rebase", "-q", "main"]);
    },
    same: true,
  },
  {
    name: "a conflict resolved keeping the task's own lines",
    files: { "conflict.txt": "one\ntwo\nthree\n" },
    work: ["conflict.txt", "one\ntwo\ntask1\ntask2\nthree\n"],
    then: (folder) => {
      onMain(folder, "conflict.txt", "one\ntwo\nmain1\nmain2\nthree\n");
      resolve(folder, "one\ntwo\nmain1\nmain2\ntask1\ntask2\nthree\n");
    },
    same: true,
  },
  {
    name: "a conflict resolved by changing the task's own lines",
    files: { "conflict.txt": "one\ntwo\nthree\n" },
    work: ["conflict.txt", "one\ntwo\ntask1\ntask2\nthree\n"],
    then: (folder) => {
      onMain(folder, "conflict.txt", "one\ntwo\nmain1\nmain2\nthree\n");
      resolve(folder, "one\ntwo\nmain1\nmain2\ntask1 changed\ntask2\nthree\n");
    },
    same: false,
  },
  {
    name: "a later commit adds a file",
    work: ["one.txt", "one\n"],
    then: (folder) => commitFile(folder, "agent.txt", "agent\n"),
    same: false,
  },
  {
    name: "a later commit adds a file that sorts after the reviewed ones",
    work: ["one.txt", "one\n"],
    then: (folder) => commitFile(folder, "two.txt", "two\n"),
    same: false,
  },
];

describe("whether a task's branch still makes the change a review read", () => {
  for (const { name, files, work, then, same } of CASES) test(`${name}: ${same}`, async () => {
    const folder = await repo(files);
    commitFile(folder, ...work);
    const reviewed = tip(folder);
    then(folder);
    const present = tip(folder);
    expect(present).not.toBe(reviewed);
    expect(sameTaskChange(folder, SETTINGS, reviewed, present)).toBe(same);
  });

  test("a comparison that cannot be made is not the same change", async () => {
    const folder = await repo();
    commitFile(folder, "one.txt", "one\n");
    expect(sameTaskChange(folder, SETTINGS, "0000000000000000000000000000000000000000", tip(folder))).toBe(false);
  });
});

const CHANGED: readonly {
  readonly name: string;
  readonly files?: Readonly<Record<string, string>>;
  readonly work: (folder: string) => void;
  readonly changed: readonly string[];
  readonly listed: readonly string[];
  readonly person: readonly string[];
}[] = [
  {
    name: "a renamed file counts by both its old and new paths",
    files: { "old.txt": "old\n" },
    work: (folder) => {
      git(folder, ["mv", "old.txt", "new.txt"]);
      git(folder, ["commit", "-qm", "rename"]);
    },
    changed: ["new.txt", "old.txt"],
    listed: ["old.txt", "new.txt"],
    person: ["new.txt", "old.txt"],
  },
  {
    name: "a deleted file counts",
    files: { "gone.txt": "gone\n" },
    work: (folder) => {
      git(folder, ["rm", "-q", "gone.txt"]);
      git(folder, ["commit", "-qm", "delete"]);
    },
    changed: ["gone.txt"],
    listed: ["gone.txt"],
    person: ["gone.txt"],
  },
  {
    name: "a file changed only on main and merged in does not count",
    work: (folder) => {
      commitFile(folder, "feature.txt", "feature\n");
      onMain(folder, "secret.txt", "main\n");
      mergeMain(folder);
    },
    changed: ["feature.txt"],
    listed: ["secret.txt"],
    person: [],
  },
];

describe("the files a task changed, and those only the person accepts", () => {
  for (const { name, files, work, changed, listed, person } of CHANGED) test(name, async () => {
    const folder = await repo(files);
    work(folder);
    const found = taskChangedFiles(folder, SETTINGS, "t");
    expect(found).toEqual([...changed]);
    expect(filesOnlyPersonAccepts({ acceptByPerson: listed }, found)).toEqual([...person]);
  });
});
