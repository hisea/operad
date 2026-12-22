/**
 * The whole state of a git work tree as one commit, so it can go to another
 * machine and back (ADR 0002 D8): the server's machine and a worker node use
 * the same code.
 *
 * The commit's first parent is the tree's HEAD; a second one is the commit a
 * merge in progress brings in. Its tree holds `files`, everything git does not
 * ignore as it is on disk; `staged`, the index; and, when a merge left some,
 * `conflicts` with the index's stages under `1/`, `2/` and `3/`. Nothing in it
 * tells when or where it was made, so two work trees in the same state have the
 * same commit, and whether one changed is a comparison of two ids.
 */

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findGit } from "./git-program.ts";

const NO_OBJECT = "0".repeat(40);

/** The same words on every machine and at every time, so the same state is the same commit. */
const AUTHOR = {
  GIT_AUTHOR_NAME: "operad",
  GIT_AUTHOR_EMAIL: "operad@localhost",
  GIT_AUTHOR_DATE: "@1 +0000",
  GIT_COMMITTER_NAME: "operad",
  GIT_COMMITTER_EMAIL: "operad@localhost",
  GIT_COMMITTER_DATE: "@1 +0000",
};

export interface GitRun {
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly input?: string | Blob | undefined;
}

/** Runs git without holding the process up; what it printed, or an error with its own words. */
export async function runGit(cwd: string, args: readonly string[], options: GitRun = {}): Promise<string> {
  const child = Bun.spawn({
    cmd: [findGit() ?? "git", "-C", cwd, "-c", "core.fsmonitor=false", ...args],
    stdin: options.input === undefined ? "ignore" : typeof options.input === "string" ? Buffer.from(options.input) : options.input,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...options.env },
  });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`git ${args[0] ?? ""}: ${(err || out).trim() || `it exited ${code}`}`);
  return out;
}

/** What git printed, or undefined when it failed. */
export async function askGit(cwd: string, args: readonly string[]): Promise<string | undefined> {
  try {
    return (await runGit(cwd, args)).trim();
  } catch {
    return undefined;
  }
}

interface SavedState {
  readonly state: string;
  readonly head: string;
}

export interface TreeStateParts {
  readonly head: string;
  readonly merge: string | undefined;
}

/** The commit a saved state stands on, and the one its merge brings in. */
export async function readTreeState(repository: string, state: string): Promise<TreeStateParts> {
  const [, head, merge] = (await runGit(repository, ["rev-list", "--parents", "-n", "1", state])).trim().split(" ");
  if (head === undefined) throw new Error("the commit is no saved work tree");
  return { head, merge };
}

/** Copies the tree's index, whose file times spare git from reading every file again. */
async function copyIndex(tree: string, to: string): Promise<void> {
  const path = (await runGit(tree, ["rev-parse", "--path-format=absolute", "--git-path", "index"])).replace(/\n$/, "");
  if (!existsSync(path)) return;
  copyFileSync(path, to);
  // Git reads a file again when it is as new as the index, so the copy must not look newer.
  const at = Math.floor(statSync(path).mtimeMs - 1) / 1000;
  utimesSync(to, at, at);
}

/** Saves the state, and leaves `index` holding every file of the tree that git does not ignore. */
async function saveInto(tree: string, folder: string, index: string): Promise<SavedState> {
  const head = (await runGit(tree, ["rev-parse", "HEAD"])).trim();
  const merge = await askGit(tree, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]);
  await copyIndex(tree, index);
  const staged = join(folder, "staged");
  if (existsSync(index)) await copyIndex(tree, staged);

  const parts: string[] = [];
  const unmerged = (await runGit(tree, ["ls-files", "-u", "-z"])).split("\0").filter((line) => line.length > 0);
  if (unmerged.length > 0) {
    const entries = unmerged.flatMap((line) => {
      const found = /^(\d+) ([0-9a-f]+) ([123])\t([\s\S]+)$/.exec(line);
      return found === null ? [] : [{ mode: found[1], object: found[2], stage: found[3], path: found[4] }];
    });
    const conflicts = { GIT_INDEX_FILE: join(folder, "conflicts") };
    await runGit(tree, ["update-index", "-z", "--index-info"], {
      env: conflicts,
      input: entries.map((one) => `${one.mode} ${one.object} 0\t${one.stage}/${one.path}\0`).join(""),
    });
    parts.push(`040000 tree ${(await runGit(tree, ["write-tree"], { env: conflicts })).trim()}\tconflicts`);
    // An index with conflicts is no tree: the rest of it is.
    await runGit(tree, ["update-index", "-z", "--index-info"], {
      env: { GIT_INDEX_FILE: staged },
      input: [...new Set(entries.map((one) => one.path))].map((path) => `0 ${NO_OBJECT}\t${path}\0`).join(""),
    });
  }

  const env = { GIT_INDEX_FILE: index };
  await runGit(tree, ["add", "--update"], { env });
  // A name ending in a slash is a repository of its own, which is not this tree's work.
  const untracked = (await runGit(tree, ["ls-files", "-z", "--others", "--exclude-standard"], { env }))
    .split("\0")
    .filter((file) => file.length > 0 && !file.endsWith("/"));
  if (untracked.length > 0) {
    await runGit(tree, ["update-index", "-z", "--add", "--stdin"], { env, input: untracked.map((file) => `${file}\0`).join("") });
  }
  parts.push(`040000 tree ${(await runGit(tree, ["write-tree"], { env })).trim()}\tfiles`);
  parts.push(`040000 tree ${(await runGit(tree, ["write-tree"], { env: { GIT_INDEX_FILE: staged } })).trim()}\tstaged`);

  const whole = (await runGit(tree, ["mktree"], { input: `${parts.join("\n")}\n` })).trim();
  const parents = merge === undefined ? ["-p", head] : ["-p", head, "-p", merge];
  const state = await runGit(tree, ["commit-tree", whole, ...parents, "-m", "work tree"], { env: AUTHOR });
  return { state: state.trim(), head };
}

/**
 * Runs `work` in a temporary folder of its own, made in `parent` when one is
 * given: a process that is killed leaves it, so one that must clean up names a
 * folder it empties itself.
 */
async function withFolder<T>(parent: string | undefined, work: (folder: string) => Promise<T>): Promise<T> {
  if (parent !== undefined) mkdirSync(parent, { recursive: true });
  const folder = mkdtempSync(join(parent ?? tmpdir(), "operad-tree-"));
  try {
    return await work(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Saves the state of a work tree as a commit of its repository and gives its id. The tree stays as it is. */
export async function saveTreeState(tree: string, scratch?: string): Promise<string> {
  return await withFolder(scratch, async (folder) => (await saveInto(tree, folder, join(folder, "index"))).state);
}

export interface MoveTreeOptions {
  /** The state the tree must be in; with another the tree stays as it is. */
  readonly from?: string | undefined;
  /** Puts the tree on this branch. */
  readonly branch?: string | undefined;
  /** The folder to make the temporary folder in, in place of the system's. */
  readonly scratch?: string | undefined;
}

/**
 * Brings a work tree to a saved state its repository holds, writing only the
 * files that differ. Files git ignores stay. "other" when the tree was not in
 * the state `from` names.
 */
export async function moveTree(tree: string, to: string, options: MoveTreeOptions = {}): Promise<"moved" | "same" | "other"> {
  return await withFolder(options.scratch, async (folder) => {
    const index = join(folder, "index");
    const now = await saveInto(tree, folder, index);
    if (now.state === to) return "same";
    if (options.from !== undefined && now.state !== options.from) return "other";
    const { head, merge } = await readTreeState(tree, to);

    // The files first: a stop in between leaves the work on disk, on the old commit.
    await runGit(tree, ["read-tree", "--reset", "-u", `${to}:files`], { env: { GIT_INDEX_FILE: index } });
    for (const going of ["merge", "rebase", "cherry-pick"]) await askGit(tree, [going, "--quit"]);
    if (options.branch !== undefined) await runGit(tree, ["symbolic-ref", "HEAD", `refs/heads/${options.branch}`]);
    await runGit(tree, ["update-ref", "-m", "from another machine", "HEAD", head, ...(options.from === undefined ? [] : [now.head])]);
    await runGit(tree, ["read-tree", "--reset", head]);
    // This strategy touches no file: it only has git note the merge that is in progress.
    if (merge !== undefined) await runGit(tree, ["merge", "-q", "--no-ff", "--no-commit", "-s", "ours", merge]);
    await runGit(tree, ["read-tree", "--reset", `${to}:staged`]);
    const conflicts = await askGit(tree, ["rev-parse", "-q", "--verify", `${to}:conflicts`]);
    if (conflicts !== undefined) {
      const listed = (await runGit(tree, ["ls-tree", "-r", "-z", conflicts])).split("\0");
      const input = listed.flatMap((line) => {
        const found = /^(\d+) \w+ ([0-9a-f]+)\t([123])\/([\s\S]+)$/.exec(line);
        return found === null ? [] : [`${found[1]} ${found[2]} ${found[3]}\t${found[4]}\0`];
      });
      await runGit(tree, ["update-index", "-z", "--index-info"], { input: input.join("") });
    }
    // Only so that git need not read every file at its next question.
    await askGit(tree, ["update-index", "-q", "--refresh"]);
    return "moved";
  });
}
