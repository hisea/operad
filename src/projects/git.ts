/**
 * The git queries and commands the projects module runs. A git program is
 * found through the platform finder, never the macOS stub without tools, and
 * every query that must print something is asked again when it prints nothing.
 */

import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, resolve, sep } from "node:path";
import {
  findGit,
  GIT_NOT_INSTALLED,
  hiddenWindowOptions,
  realGitFinderHost,
} from "../platform/index.ts";
import { isRecord } from "../platform/support.ts";
import type { ProjectSettings, ResolvedProjectSettings } from "./settings.ts";

export interface GitResult {
  readonly ok: boolean;
  readonly out: string;
  readonly err: string;
}

export interface GitOptions {
  readonly raw?: boolean | undefined;
  readonly input?: string | Uint8Array | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly timeoutMs?: number | undefined;
}

/** How long one git run may take before it is killed. */
export const GIT_TIMEOUT_MS = 20_000;

/** How many times an empty success that must print something is run. */
export const GIT_EMPTY_ATTEMPTS = 5;

/** A git run that did not end within its limit. */
export class GitTimeoutError extends Error {
  constructor(
    readonly cwd: string,
    readonly args: readonly string[],
    readonly ranMs: number,
  ) {
    super(`git ${args.join(" ")} in ${cwd} did not end after ${ranMs} ms and was killed`);
    this.name = "GitTimeoutError";
  }
}

function printsOnSuccess(args: readonly string[]): boolean {
  const [command, sub] = args;
  switch (command) {
    case "rev-parse":
      return true;
    case "symbolic-ref":
      return !args.some((argument) => argument.startsWith("refs/"));
    case "worktree":
      return sub === "list";
    case "merge-base":
      return !args.includes("--is-ancestor");
    case "remote":
      return args[1] === "get-url";
    case "ls-remote":
    case "patch-id":
    case "check-attr":
      return true;
    default:
      return false;
  }
}

function emptyIsSuccess(args: readonly string[]): boolean {
  const [command, sub] = args;
  return command === "ls-remote" || (command === "remote" && sub === "get-url");
}

function plainDiff(args: readonly string[]): readonly string[] {
  const [command, ...rest] = args;
  return command === "diff" || command === "log" || command === "show"
    ? [command, "--no-ext-diff", "--no-textconv", ...rest]
    : args;
}

/** What one git run printed, as bytes. */
interface GitBytes {
  readonly ok: boolean;
  readonly out: Uint8Array;
  readonly err: string;
}

function spawnGit(cwd: string, args: readonly string[], options: GitOptions): GitBytes {
  const started = Date.now();
  const env = options.env ?? { ...process.env };
  const program = findGit({ ...realGitFinderHost(), env });
  if (program === undefined) return { ok: false, out: new Uint8Array(), err: GIT_NOT_INSTALLED };
  const result = Bun.spawnSync({
    cmd: [program, "-C", cwd, "-c", "core.fsmonitor=false", ...plainDiff(args)],
    stdin:
      options.input === undefined
        ? "ignore"
        : typeof options.input === "string"
          ? new TextEncoder().encode(options.input)
          : options.input,
    stdout: "pipe",
    stderr: "pipe",
    env,
    timeout: options.timeoutMs ?? GIT_TIMEOUT_MS,
    killSignal: "SIGKILL",
    ...hiddenWindowOptions(),
  });
  if (result.exitedDueToTimeout === true) {
    throw new GitTimeoutError(cwd, args, Date.now() - started);
  }
  return { ok: result.exitCode === 0, out: result.stdout, err: result.stderr.toString().trim() };
}

function runOnce(cwd: string, args: readonly string[], options: GitOptions): GitResult {
  const { ok, out, err } = spawnGit(cwd, args, options);
  const text = Buffer.from(out).toString();
  return { ok, out: options.raw === true ? text : text.trim(), err };
}

/** The bytes of a blob, or undefined when there is none with that id. */
export function blobBytes(cwd: string, blob: string): Uint8Array | undefined {
  const result = spawnGit(cwd, ["cat-file", "blob", blob], {});
  return result.ok ? result.out : undefined;
}

/** Runs git in `cwd`. Output is trimmed unless `raw` is set. */
export function git(
  cwd: string,
  args: readonly string[],
  rawOrOptions: boolean | GitOptions = false,
): GitResult {
  const options: GitOptions =
    typeof rawOrOptions === "boolean" ? { raw: rawOrOptions } : rawOrOptions;
  let result = runOnce(cwd, args, options);
  if (!printsOnSuccess(args)) return result;
  for (
    let attempt = 1;
    attempt < GIT_EMPTY_ATTEMPTS && result.ok && result.out.trim().length === 0;
    attempt += 1
  ) {
    result = runOnce(cwd, args, options);
  }
  if (result.ok && result.out.trim().length === 0 && !emptyIsSuccess(args)) {
    const note = `git ${args[0] ?? ""} printed nothing (output was empty)`;
    return {
      ok: false,
      out: "",
      err: result.err.length > 0 ? `${result.err}; ${note}` : note,
    };
  }
  return result;
}

/** Runs git and throws a message with its stderr when it fails. */
export function gitOrThrow(cwd: string, args: readonly string[], options?: GitOptions): string {
  const result = git(cwd, args, options);
  if (!result.ok) {
    throw new Error(`git ${args.join(" ")}: ${result.err || result.out || "git failed"}`);
  }
  return result.out;
}

/** True when the project has no remote configured or origin is absent and not named. */
export function effectiveRemote(
  cwd: string,
  settings: Pick<ResolvedProjectSettings, "remote" | "remoteSet">,
): string | undefined {
  if (settings.remoteSet) return settings.remote;
  const name = settings.remote ?? "origin";
  const found = git(cwd, ["remote", "get-url", name]);
  return found.ok && found.out.length > 0 ? name : undefined;
}

/** The name a task branch starts from and merges into. */
export function baseName(settings: Pick<ResolvedProjectSettings, "remote" | "mainBranch">): string {
  return settings.remote === undefined
    ? settings.mainBranch
    : `${settings.remote}/${settings.mainBranch}`;
}

/** The full ref of the base branch. */
export function baseRef(settings: Pick<ResolvedProjectSettings, "remote" | "mainBranch">): string {
  return settings.remote === undefined
    ? `refs/heads/${settings.mainBranch}`
    : `refs/remotes/${settings.remote}/${settings.mainBranch}`;
}

/** Fetches the remote; a project without one has nothing to fetch. */
export function fetchRemote(
  cwd: string,
  settings: Pick<ResolvedProjectSettings, "remote">,
  args: readonly string[] = ["--prune"],
): GitResult {
  if (settings.remote === undefined) return { ok: true, out: "", err: "" };
  return git(cwd, ["fetch", ...args, settings.remote], {
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
}

/** The commit `ref` names, or undefined. */
export function commitOf(cwd: string, ref: string): string | undefined {
  return revisionOf(cwd, `${ref}^{commit}`);
}

/** The tree `ref` names, or undefined. */
export function treeOf(cwd: string, ref: string): string | undefined {
  return revisionOf(cwd, `${ref}^{tree}`);
}

/** What `git rev-parse --verify --quiet` prints, or undefined. */
export function revisionOf(cwd: string, ref: string): string | undefined {
  const result = git(cwd, ["rev-parse", "--verify", "--quiet", ref]);
  return result.ok && result.out.length > 0 ? result.out : undefined;
}

/** The commit checked out in a working tree, or undefined. */
export function headOf(cwd: string): string | undefined {
  return commitOf(cwd, "HEAD");
}

/** The non-merge commits reachable from `to` and not from `from`. */
export function noMergeCommits(
  cwd: string,
  from: string,
  to: string,
): readonly string[] {
  const result = git(cwd, ["rev-list", "--no-merges", `${from}..${to}`]);
  if (!result.ok || result.out.length === 0) return [];
  return result.out
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function differingNames(cwd: string, args: readonly string[]): readonly string[] | undefined {
  const listed = git(cwd, ["diff", "--name-only", "--no-renames", "-z", ...args], true);
  return listed.ok ? listed.out.split("\u0000").filter((name) => name.length > 0) : undefined;
}

/**
 * The files a commit changes against main, sorted. With one merge base this is
 * `main...commit`. With several (the branch merged another branch that main
 * later got too) `main...commit` uses only one of them, so it is the files a
 * merge of the commit would change in main; when that merge conflicts or fails,
 * every file that differs from any merge base. A guard: it must not miss a file
 * the merge would change. Empty when git cannot say.
 */
export function changedAgainstMain(cwd: string, main: string, commit: string): readonly string[] {
  const found = git(cwd, ["merge-base", "--all", main, commit]);
  const bases = found.ok
    ? found.out.split("\n").map((line) => line.trim()).filter((line) => line.length > 0)
    : [];
  if (bases.length < 2) return sortedNames(differingNames(cwd, [`${main}...${commit}`]) ?? []);
  const merged = git(cwd, ["merge-tree", "--write-tree", main, commit]);
  const tree = merged.ok ? merged.out.split("\n", 1)[0]?.trim() : undefined;
  if (tree !== undefined && tree.length > 0) {
    const names = differingNames(cwd, [main, tree]);
    if (names !== undefined) return sortedNames(names);
  }
  const union: string[] = [];
  for (const base of bases) union.push(...(differingNames(cwd, [base, commit]) ?? []));
  return sortedNames(union);
}

function sortedNames(names: readonly string[]): readonly string[] {
  return [...new Set(names)].sort();
}

/** True when `ancestor` is reachable from `descendant`. */
export function isAncestor(cwd: string, ancestor: string, descendant: string): boolean {
  return git(cwd, ["merge-base", "--is-ancestor", ancestor, descendant]).ok;
}

/** True when a local branch exists, or the named remote's branch when one is given. */
export function branchExists(cwd: string, branch: string, remote?: string): boolean {
  const ref = remote === undefined ? `refs/heads/${branch}` : `refs/remotes/${remote}/${branch}`;
  return git(cwd, ["show-ref", "--verify", "--quiet", ref]).ok;
}

/** The branch a working tree is on, or undefined when detached. */
export function currentBranch(cwd: string): string | undefined {
  const result = git(cwd, ["symbolic-ref", "--short", "-q", "HEAD"]);
  return result.ok && result.out.length > 0 ? result.out : undefined;
}

/** True when `path` is a registered worktree of the repository at `repo`. */
export function isRegistered(repo: string, path: string): boolean {
  const listed = git(repo, ["worktree", "list", "--porcelain"]);
  if (!listed.ok) return false;
  const wanted = canonicalPath(path);
  for (const line of listed.out.split("\n")) {
    if (!line.startsWith("worktree ")) continue;
    if (canonicalPath(line.slice("worktree ".length).trim()) === wanted) return true;
  }
  return false;
}

/** True when `path` is itself a git work tree root. */
export function isWorktreePath(path: string): boolean {
  const top = git(path, ["rev-parse", "--show-toplevel"]);
  if (!top.ok || top.out.length === 0) return false;
  return canonicalPath(top.out) === canonicalPath(path);
}

/** True when a merge is in progress in a working tree. */
export function mergeInProgress(cwd: string): boolean {
  const result = git(cwd, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]);
  return result.ok && result.out.length > 0;
}

/** The files git reports as unmerged in a working tree. */
export function conflictedFiles(cwd: string): readonly string[] {
  // NUL ends each name: otherwise git quotes one that is not ASCII, and trimming loses a space at an end.
  const result = git(cwd, ["diff", "--name-only", "--diff-filter=U", "-z"], true);
  if (!result.ok) return [];
  return [...new Set(result.out.split("\u0000").filter((name) => name !== ""))].sort();
}

export function canonicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** The real path of `path`, resolving symlinks in every part that exists. */
function realPathOf(path: string): string {
  const target = resolve(path);
  let current = target;
  const missing: string[] = [];
  for (;;) {
    try {
      return join(realpathSync(current), ...missing.reverse());
    } catch {
      const parent = dirname(current);
      if (parent === current) return target;
      missing.push(current.slice(parent.length).replace(/^[/\\]/, ""));
      current = parent;
    }
  }
}

/** Refuses a path outside the project, following symlinks in every part that exists. */
export function assertInsideProject(projectPath: string, path: string, field: string): void {
  const root = realPathOf(projectPath);
  const target = realPathOf(path);
  if (target !== root && !target.startsWith(`${root}${sep}`)) {
    throw new Error(`${field}: must stay inside the project`);
  }
}

function identityArgs(cwd: string): readonly string[] {
  const name = git(cwd, ["config", "--get", "user.name"]);
  const email = git(cwd, ["config", "--get", "user.email"]);
  const args: string[] = [];
  if (!name.ok || name.out.length === 0) args.push("-c", "user.name=operad");
  if (!email.ok || email.out.length === 0) args.push("-c", "user.email=operad@example.invalid");
  return args;
}

/** Commits changes in `cwd` with a fallback identity only when none is configured. */
export function commitWithMessage(cwd: string, message: string, allowEmpty = false): GitResult {
  const args = [
    ...identityArgs(cwd),
    "commit",
    "-m",
    message,
    ...(allowEmpty ? ["--allow-empty"] : []),
  ];
  return git(cwd, args);
}

/** Merges `ref` into `cwd`'s current branch, with a merge commit. */
export function mergeCommit(cwd: string, ref: string, message: string): GitResult {
  return git(cwd, [
    ...identityArgs(cwd),
    "merge",
    "--no-ff",
    "-m",
    message,
    ref,
  ]);
}

/** The project root of a folder, used when the caller passes a clone without `.git`. */
export function ensureDirectory(path: string): void {
  mkdirSync(path, { recursive: true });
}

export function pathInside(projectPath: string, ...parts: readonly string[]): string {
  const path = resolve(projectPath, ...parts);
  assertInsideProject(projectPath, path, "path");
  return path;
}

export function exists(path: string): boolean {
  return existsSync(path);
}

export function isFile(path: string): boolean {
  const info = statSync(path, { throwIfNoEntry: false });
  return info?.isFile() === true;
}

export function isDirectory(path: string): boolean {
  const info = statSync(path, { throwIfNoEntry: false });
  return info?.isDirectory() === true;
}

export function normalizeRelative(value: string): string {
  return normalize(value).split(sep).join("/");
}

export function isAbsolutePath(value: string): boolean {
  return isAbsolute(value);
}

export function recordValue(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}
