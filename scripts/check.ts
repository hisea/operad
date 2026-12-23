/**
 * scripts/check.ts: the project's check. It finds the files changed against
 * the main branch, sorts them into the parts this repository has, prints what
 * it will run and skip, then runs those checks. Set OPERAD_CHECK_ALL=1 to run
 * everything.
 *
 * A server check runs the server suite as two steps started together: the
 * light tests (`test/` without `test/heavy/`) in OPERAD_TEST_PARALLEL worker
 * processes (default 2), and `test/heavy/` in OPERAD_TEST_HEAVY_PARALLEL
 * worker processes (default 8). Tests that cannot run beside another run one
 * after another in a serial `--parallel=1` step after them: the LaunchAgent
 * test installs and unloads a real service. Real-agent tests
 * (`test/agents/<agent>/real-*.test.ts`)
 * drive the machine's real agent programs and their providers' network; the
 * check never runs them, including with OPERAD_CHECK_ALL=1. Run them by hand
 * with `bun run test:real`. A change under `src/agents/<agent>/` should be
 * followed by `bun run test:real` by the person or the lead, by hand. Each
 * test file gets its own TMPDIR through the preload; a leftover fails with
 * status 70, and so does a test LaunchAgent still loaded after the serial step.
 * A process the run left alive, found by its token or by a command that names
 * the run's test folder, fails with its own status.
 * The heavy steps (the desktop and phone checks and the packaging test) take
 * one file lock for all checkouts and worktrees of this user on this machine,
 * say while they wait, and keep it until the last heavy step ends.
 * Each step's whole output is written in one piece and any failed
 * step fails the check.
 *
 * Measured on this 10-core Mac, with load average printed by uptime:
 * - before (serial `bun test --timeout 30000` on main): 1307 s, load 5.10
 *   rising to 17.26 while other task checks ran.
 * - after (whole check, light 2 beside heavy 8): 339 s at load 5.76 to 4.14,
 *   and 349 s at load 6.40 to 5.40. A heavy-4 pilot took 548 s at load 5.13.
 * - after with two checks at once: 431 s wall at load 7.28 to 5.57; two tests
 *   timed out while other task checks also ran.
 */

import { randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { listEnvCarriers, readProcessTable, waitForChange, withLockFile } from "../src/platform/index.ts";
import { messageOf, definedEnv, CHECK_MACHINE_WAIT_PREFIX } from "../src/platform/support.ts";
import { CHECK_RUN_ENV, CHECK_TEST_FILE_ENV, LEFTOVER_PROCESS_EXIT } from "./check-env.ts";
import { agentsLeftBy, loadedTestAgents, runLaunchctl, type TestAgent } from "./launch-agents.ts";
import {
  REAL_TEST_COMMAND,
  REAL_TEST_SKIP_REASON,
  isRealAgentTestFile,
} from "./test-real.ts";

export { CHECK_RUN_ENV, CHECK_TEST_FILE_ENV, LEFTOVER_PROCESS_EXIT } from "./check-env.ts";

export type Part = "documents" | "desktop" | "phone" | "server";

export const PARTS: readonly Part[] = ["documents", "desktop", "phone", "server"];

export interface PathRule {
  readonly part: Part;
  readonly pattern: string;
}

export interface CheckTable {
  readonly paths: readonly PathRule[];
  readonly shared: readonly string[];
}

/** The packaging test that needs a Mac and is run only when packaging inputs change. */
export const DESKTOP_PACKAGE_TEST_FILE = "test/heavy/desktop-package.test.ts";

/**
 * The one table for sorting changed files and for the shared or generated
 * files that also need both client checks. A path is sorted by its first
 * matching row; a path no row names is server, so an unknown path fails safe.
 */
export const CHECK_TABLE: CheckTable = {
  paths: [
    // The user manual ships with the server, and the server's tests hold it to the schemas and the apps.
    { part: "server", pattern: "docs/user/**" },
    { part: "documents", pattern: "docs/**" },
    // The app's theme and icon tests read desktop/design/system/, so changes
    // there run the desktop check; the boards and the design README stay documents.
    { part: "desktop", pattern: "desktop/design/system/**" },
    { part: "documents", pattern: "**/*.md" },
    { part: "documents", pattern: "desktop/design/**" },
    { part: "documents", pattern: "ios/design/**" },
    { part: "documents", pattern: "**/LICENSE*" },
    { part: "desktop", pattern: "desktop/**" },
    { part: "phone", pattern: "ios/**" },
  ],
  shared: [
    "src/connection/api.json",
    "desktop/src/api/**",
    // The view tests of both apps import it.
    "desktop/test/fixtures.ts",
  ],
};

/**
 * The files the desktop packaging depends on: the packaging and publishing
 * scripts, the test and what they import from the repository, the app's
 * native part and packaging inputs, and this check itself. The packaging test
 * runs only when a changed file matches one of these paths or patterns.
 */
export const DESKTOP_PACKAGE_INPUTS: readonly string[] = [
  "scripts/check.ts",
  "scripts/desktop-package.ts",
  "scripts/desktop-publish.ts",
  "scripts/desktop-release.ts",
  "scripts/notices/**",
  "src/platform/packaged.ts",
  "test/heavy/desktop-package.test.ts",
  "desktop/scripts/macos-icon.ts",
  "desktop/native/**",
  "desktop/assets/**",
  "desktop/themes/**",
  "desktop/app/nsh.json",
  "desktop/app/nsh.lock",
];

export const ALWAYS_COMMANDS: readonly string[] = [
  "bun install --frozen-lockfile",
  "bunx tsc -b",
  "bun run lint",
];

/** The lint of the server part (what needs no nsh) and of the apps part (the nsh folders). */
export const LINT_COMMAND = ALWAYS_COMMANDS[2] ?? "bun run lint";
export const LINT_SERVER_COMMAND = "bun scripts/lint.ts server";
export const LINT_APPS_COMMAND = "bun scripts/lint.ts apps";

export const SERVER_COMMAND = "bun test --timeout 30000";
/** Runs only the desktop packaging test, when a desktop-only packaging input changed. */
export const DESKTOP_PACKAGE_COMMAND = `${SERVER_COMMAND} ${DESKTOP_PACKAGE_TEST_FILE}`;
/** The environment variables that set the light and heavy worker counts. */
export const LIGHT_PARALLEL_ENV = "OPERAD_TEST_PARALLEL";
export const HEAVY_PARALLEL_ENV = "OPERAD_TEST_HEAVY_PARALLEL";
/** The defaults measured on a 10-core machine (see the header of this file). */
export const LIGHT_PARALLEL_DEFAULT = 2;
export const HEAVY_PARALLEL_DEFAULT = 8;
/** The per-test timeout; a test timeout is never raised to hide a slow wait. */
export const TEST_TIMEOUT_MS = 30000;
/**
 * Tests that must run one at a time, after the light and heavy steps: the
 * LaunchAgent test installs and unloads a real service through launchd.
 * Real-agent tests are not in this list; `bun run test:real` runs them.
 */
export const SERIAL_TEST_FILES: readonly string[] = [
  "test/heavy/serve-launchd.test.ts",
  // Packages a real app: minutes of compiling nsh's release runner, which slows every test beside it.
  DESKTOP_PACKAGE_TEST_FILE,
];

/** The environment variable that lets the packaging test run before a release. */
export const PACKAGE_TEST_ENV = "OPERAD_PACKAGE_TEST";
/** Whether the packaging test's cases are on (off unless OPERAD_PACKAGE_TEST=1). */
export function packageTestEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return env[PACKAGE_TEST_ENV] === "1";
}

/** The environment variable that names the heavy check lock, for a test or a child run. */
export const CHECK_LOCK_ENV = "OPERAD_CHECK_LOCK";
/** How often a check waiting for a machine lock says again that it waits. */
export const LOCK_WAIT_LINE_MS = 60_000;
/** The line a check prints while it waits for the machine lock of the heavy steps. */
export const HEAVY_LOCK_WAIT_LINE = `${CHECK_MACHINE_WAIT_PREFIX} held by another check`;
/** The line a check prints while it waits for the LaunchAgent test of another check. */
export const SHORT_LOCK_WAIT_LINE = "check: waiting for the LaunchAgent test of another check";
/** The tests whose run loads the Mac enough to need the one machine lock. */
export const HEAVY_TEST_FILES: readonly string[] = [DESKTOP_PACKAGE_TEST_FILE];

export interface MachineLockOptions {
  readonly lockPath?: string | undefined;
  readonly log?: ((line: string) => void) | undefined;
  readonly clock?: (() => number) | undefined;
  readonly wait?: ((ms: number) => Promise<void>) | undefined;
}

/** One lock path for every checkout and worktree of this user on this machine. */
export function machineLockPath(
  name: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  if (name === "check-heavy") {
    const given = env[CHECK_LOCK_ENV];
    if (given !== undefined && given !== "") return given;
  }
  const home = homedir();
  const cache = process.platform === "darwin"
    ? join(home, "Library", "Caches", "operad")
    : join(home, ".cache", "operad");
  return join(cache, "locks", `${name}.lock`);
}

export function heavyCheckLockPath(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  return machineLockPath("check-heavy", env);
}

export function serveLaunchdTestLockPath(): string {
  return machineLockPath("serve-launchd-test");
}

async function withMachineLock<T>(
  lockPath: string,
  waitLine: string,
  work: () => Promise<T> | T,
  options: MachineLockOptions,
): Promise<T> {
  const log = options.log ?? ((line: string) => console.log(line));
  const clock = options.clock ?? (() => Date.now());
  const wait = options.wait ?? ((ms: number) =>
    waitForChange(dirname(lockPath), basename(lockPath), ms));
  let told = false;
  let lastLineAt = 0;
  return await withLockFile(lockPath, work, {
    timeoutMs: Number.POSITIVE_INFINITY,
    clock,
    label: "check",
    onLog: (message) => log(message),
    wait: async (ms) => {
      const now = clock();
      if (!told || now - lastLineAt >= LOCK_WAIT_LINE_MS) {
        told = true;
        lastLineAt = now;
        log(waitLine);
      }
      await wait(ms);
    },
  });
}

/** Runs `work` under the one machine lock of the heavy steps, saying when it waits. */
export async function withHeavyLock<T>(
  work: () => Promise<T> | T,
  options: MachineLockOptions = {},
): Promise<T> {
  return await withMachineLock(
    options.lockPath ?? heavyCheckLockPath(),
    HEAVY_LOCK_WAIT_LINE,
    work,
    options,
  );
}

/** Runs `work` under the short lock of the LaunchAgent test, saying when it waits. */
export async function withServeLaunchdLock<T>(
  work: () => Promise<T> | T,
  options: MachineLockOptions = {},
): Promise<T> {
  return await withMachineLock(
    options.lockPath ?? serveLaunchdTestLockPath(),
    SHORT_LOCK_WAIT_LINE,
    work,
    options,
  );
}

function testTitlesIn(source: string): string[] {
  const titles: string[] = [];
  const call = /\btest(?:\.[A-Za-z0-9_]+(?:\([^)]*\))?)?\s*\(\s*(["'`])((?:\\.|(?!\1)[\s\S])*?)\1/g;
  for (const found of source.matchAll(call)) {
    const raw = found[2] ?? "";
    titles.push(raw.replace(/\\(["'`\\])/g, "$1"));
  }
  return titles;
}

/** Whether `pattern` names a test in a heavy Mac test file. */
export function patternMatchesHeavyTest(
  cwd: string,
  pattern: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  if (!packageTestEnabled(env)) return false;
  let wanted: RegExp;
  try {
    wanted = new RegExp(pattern);
  } catch {
    return false;
  }
  for (const file of HEAVY_TEST_FILES) {
    let source: string;
    try {
      source = readFileSync(join(cwd, file), "utf8");
    } catch {
      continue;
    }
    if (testTitlesIn(source).some((title) => wanted.test(title))) return true;
  }
  return false;
}
/**
 * The two parts of one check (ADR 0002 D8): `server` is install, type check,
 * lint and the server suite and may run on a worker node; `apps` is install,
 * the desktop and phone checks and the tests that need a Mac, and runs on the
 * Mac. With no part the check does all of them.
 */
export type CheckSide = "server" | "apps";
export const CHECK_SIDES: readonly CheckSide[] = ["server", "apps"];

/**
 * The server tests that need a Mac: one drives a real LaunchAgent through
 * launchd, one loads the native tailnet library built for the Mac, one
 * packages the desktop app with nsh and codesign. They run
 * in the `apps` part and never in the `server` part; the whole check runs
 * them with the rest.
 */
export const MAC_TEST_FILES: readonly string[] = [
  "test/heavy/serve-launchd.test.ts",
  "test/heavy/tailnet-native.test.ts",
  DESKTOP_PACKAGE_TEST_FILE,
];

/** The flag that makes a missing nsh or cargo a failure instead of a skip. */
export const REQUIRE_TOOLS_FLAG = "--require-tools";

export const DESKTOP_COMMAND = "bash scripts/verify-desktop.sh";
export const PHONE_COMMAND = "bash scripts/verify-ios-nsh.sh";
/** The desktop's logic tests, run by `bun test test/logic` in `desktop/`. */
export const DESKTOP_LOGIC_DIRECTORY = "desktop/test/logic";
export const CHECK_ALL_ENV = "OPERAD_CHECK_ALL";

const globCache = new Map<string, RegExp>();

function globRegExp(pattern: string): RegExp {
  const cached = globCache.get(pattern);
  if (cached !== undefined) return cached;
  let source = "^";
  let index = 0;
  while (index < pattern.length) {
    if (pattern.startsWith("**/", index)) {
      source += "(?:.*/)?";
      index += 3;
    } else if (pattern.startsWith("**", index)) {
      source += ".*";
      index += 2;
    } else {
      const char = pattern.charAt(index);
      if (char === "*") source += "[^/]*";
      else if (char === "?") source += "[^/]";
      else source += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      index += 1;
    }
  }
  source += "$";
  const regex = new RegExp(source);
  globCache.set(pattern, regex);
  return regex;
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "");
}

export function partOfPath(path: string): Part {
  const normalized = normalizePath(path);
  for (const rule of CHECK_TABLE.paths) {
    if (globRegExp(rule.pattern).test(normalized)) return rule.part;
  }
  // Every path the table does not name is server.
  return "server";
}

export function isSharedPath(path: string): boolean {
  const normalized = normalizePath(path);
  return CHECK_TABLE.shared.some((pattern) => globRegExp(pattern).test(normalized));
}

export function isDesktopPackageInput(path: string): boolean {
  const normalized = normalizePath(path);
  return DESKTOP_PACKAGE_INPUTS.some((pattern) => globRegExp(pattern).test(normalized));
}

export type PartCounts = Record<Part, number>;

export interface ChangeClassification {
  readonly files: readonly string[];
  readonly counts: PartCounts;
  readonly parts: readonly Part[];
  readonly shared: boolean;
  readonly sharedFiles: readonly string[];
}

function emptyCounts(): PartCounts {
  return { documents: 0, desktop: 0, phone: 0, server: 0 };
}

export function classifyChanges(files: readonly string[]): ChangeClassification {
  const counts = emptyCounts();
  const sharedFiles: string[] = [];
  for (const file of files) {
    const part = partOfPath(file);
    counts[part] += 1;
    if (isSharedPath(file)) sharedFiles.push(file);
  }
  const parts = PARTS.filter((part) => counts[part] > 0);
  return {
    files,
    counts,
    parts,
    shared: sharedFiles.length > 0,
    sharedFiles,
  };
}

export interface GitResult {
  readonly ok: boolean;
  readonly out: string;
  readonly err: string;
}

export type GitRunner = (cwd: string, args: readonly string[]) => GitResult;

function realGit(cwd: string, args: readonly string[]): GitResult {
  const result = Bun.spawnSync({
    cmd: ["git", "-C", cwd, "-c", "core.fsmonitor=false", ...args],
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    ok: result.exitCode === 0,
    out: result.stdout.toString(),
    err: result.stderr.toString(),
  };
}

function mainBranchOf(cwd: string): string {
  try {
    const text = readFileSync(join(cwd, ".operad", "project.json"), "utf8");
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      const value = (parsed as Record<string, unknown>)["mainBranch"];
      if (typeof value === "string" && value.length > 0) return value;
    }
  } catch {
    // A project with no settings file uses the main branch.
  }
  return "main";
}

function nulList(out: string): string[] {
  return out.split("\0").filter((item) => item.length > 0);
}

export type ChangedResult =
  | {
      readonly kind: "changed";
      readonly base: string;
      readonly files: readonly string[];
    }
  | { readonly kind: "fallback"; readonly reason: string };

/**
 * The changed files are everything that differs between the work tree
 * (committed, uncommitted and untracked) and the merge base with the main
 * branch. A task check runs in the task's worktree and a merge check in the
 * gate worktree, so both see the change against main rather than HEAD.
 */
export function readChangedFiles(cwd: string, gitRunner: GitRunner = realGit): ChangedResult {
  const mainBranch = mainBranchOf(cwd);
  const merged = gitRunner(cwd, ["merge-base", "HEAD", mainBranch]);
  const base = merged.out.trim().split("\n")[0] ?? "";
  if (!merged.ok || base.length === 0) {
    const detail = merged.err.trim();
    return {
      kind: "fallback",
      reason: `no merge base with ${mainBranch}${detail.length === 0 ? "" : `: ${detail}`}`,
    };
  }
  const diff = gitRunner(cwd, ["diff", "--name-only", "--no-renames", "-z", base]);
  if (!diff.ok) {
    const detail = diff.err.trim();
    return {
      kind: "fallback",
      reason: `git diff failed${detail.length === 0 ? "" : `: ${detail}`}`,
    };
  }
  const untracked = gitRunner(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]);
  if (!untracked.ok) {
    const detail = untracked.err.trim();
    return {
      kind: "fallback",
      reason: `git ls-files failed${detail.length === 0 ? "" : `: ${detail}`}`,
    };
  }
  const files = [...new Set([...nulList(diff.out), ...nulList(untracked.out)])].sort();
  if (files.length === 0) {
    return { kind: "fallback", reason: "no changed files against main" };
  }
  return { kind: "changed", base, files };
}

export interface PlannedCommand {
  readonly command: string;
  readonly reason: string;
  /** True when running this command loads the machine enough to need the one machine lock. */
  readonly heavy: boolean;
}

export interface SkippedCommand {
  readonly command: string;
  readonly reason: string;
}

export interface DesktopPackageTestPlan {
  readonly file: string;
  readonly runs: boolean;
  readonly reason: string;
}

/** Whether the server suite runs the desktop's logic tests as one more step. */
export interface DesktopLogicPlan {
  readonly directory: string;
  readonly runs: boolean;
  readonly reason: string;
}

export interface CheckPlan {
  readonly counts: PartCounts;
  readonly parts: readonly Part[];
  readonly shared: boolean;
  readonly sharedFiles: readonly string[];
  readonly changedFiles: readonly string[];
  readonly base?: string | undefined;
  readonly all: boolean;
  readonly allReason?: string | undefined;
  readonly commands: readonly PlannedCommand[];
  readonly skipped: readonly SkippedCommand[];
  /** The part this plan is for; absent when the plan is of the whole check. */
  readonly side?: CheckSide | undefined;
  /** What the other part runs, so nothing is lost between the two. */
  readonly left: readonly SkippedCommand[];
  /** Whether the desktop packaging test runs, and why. */
  readonly desktopPackageTest: DesktopPackageTestPlan;
  /** Whether the server suite also runs the desktop's logic tests, and why. */
  readonly desktopLogic: DesktopLogicPlan;
}

export interface PlanOptions {
  readonly side?: CheckSide | undefined;
  readonly all?: boolean | undefined;
  readonly allReason?: string | undefined;
  readonly base?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}

export function planForClassification(
  classification: ChangeClassification,
  options: PlanOptions = {},
): CheckPlan {
  const all = options.all === true;
  const side = options.side;
  const apps = side === "apps";
  const server = side === "server";
  const forcedReason = options.allReason ?? "forced";
  const selected = new Set<Part>(classification.parts);
  if (classification.shared) {
    selected.add("desktop");
    selected.add("phone");
  }
  if (all) {
    for (const part of PARTS) selected.add(part);
  }
  const packagingChanged = classification.files.filter(isDesktopPackageInput);
  const packagingTestRuns = all || packagingChanged.length > 0;
  const packageTest = packageTestEnabled(options.env);
  const packagingTestReason = all
    ? forcedReason
    : `packaging inputs changed: ${packagingChanged.join(", ")}`;
  const packagingTestSkipReason = "no packaging inputs changed";
  const commands: PlannedCommand[] = [];
  const skipped: SkippedCommand[] = [];
  const left: SkippedCommand[] = [];
  for (const command of ALWAYS_COMMANDS) {
    if (command === LINT_COMMAND && server) {
      // The server part lints what needs no nsh, and says what it leaves.
      commands.push({ command: LINT_SERVER_COMMAND, reason: "always", heavy: false });
      left.push({
        command: LINT_APPS_COMMAND,
        reason: "left to the apps part: the Native Shell folders need nsh",
      });
    } else if (command === LINT_COMMAND && apps) {
      // The whole check always lints, so the apps part always lints the Native Shell
      // folders: with the server part's lint, every path of the whole lint is covered.
      commands.push({ command: LINT_APPS_COMMAND, reason: "always", heavy: false });
      left.push({ command: LINT_SERVER_COMMAND, reason: "left to the server part" });
    } else if (apps && command !== ALWAYS_COMMANDS[0]) {
      left.push({ command, reason: "left to the server part" });
    } else commands.push({ command, reason: "always", heavy: false });
  }
  const addOrSkip = (
    part: Part,
    command: string,
    reason: string,
    skipReason: string,
    heavy: boolean,
  ): void => {
    const toApps = part === "desktop" || part === "phone";
    if (server && toApps) {
      left.push({ command, reason: "left to the apps part" });
    } else if (selected.has(part)) {
      commands.push({
        command: apps && toApps ? `${command} ${REQUIRE_TOOLS_FLAG}` : command,
        reason,
        heavy,
      });
    } else skipped.push({ command, reason: skipReason });
  };
  const sharedNote =
    classification.sharedFiles.length === 0
      ? ""
      : `; shared or generated files: ${classification.sharedFiles.join(", ")}`;
  addOrSkip(
    "server",
    SERVER_COMMAND,
    all ? forcedReason : `server files changed${sharedNote}`,
    "no server files changed",
    side !== "server" && packagingTestRuns && packageTest,
  );
  if (apps && selected.has("server")) {
    left.push({
      command: `${SERVER_COMMAND} (the tests that need no Mac)`,
      reason: "left to the server part",
    });
  }
  if (server && selected.has("server")) {
    const otherMac = MAC_TEST_FILES.filter((file) => file !== DESKTOP_PACKAGE_TEST_FILE);
    left.push({
      command: `${SERVER_COMMAND} (${otherMac.join(", ")})`,
      reason: "left to the apps part: these need a Mac",
    });
  }
  if (server && packagingTestRuns) {
    left.push({
      command: DESKTOP_PACKAGE_TEST_FILE,
      reason: "left to the apps part: it needs a Mac",
    });
  }
  if (side !== "server" && packagingTestRuns && !selected.has("server")) {
    commands.push({ command: DESKTOP_PACKAGE_COMMAND, reason: packagingTestReason, heavy: packageTest });
  }
  if (!packagingTestRuns) {
    skipped.push({ command: DESKTOP_PACKAGE_TEST_FILE, reason: packagingTestSkipReason });
  }
  const desktopReason = all
    ? forcedReason
    : classification.counts.desktop > 0
      ? "desktop files changed"
      : "shared or generated files changed";
  addOrSkip("desktop", DESKTOP_COMMAND, desktopReason, "no desktop files changed", true);
  const phoneReason = all
    ? forcedReason
    : classification.counts.phone > 0
      ? "phone files changed"
      : "shared or generated files changed";
  addOrSkip("phone", PHONE_COMMAND, phoneReason, "no phone files changed", true);
  skipped.push({
    command: REAL_TEST_COMMAND,
    reason: REAL_TEST_SKIP_REASON,
  });
  // The desktop check runs the whole desktop test folder, so a plan that runs
  // it needs no separate desktop logic step. The apps part leaves the server
  // suite's light tests to the server part.
  const desktopVerifyRuns = selected.has("desktop") && side !== "server";
  const desktopLogicRuns =
    side !== "apps" && selected.has("server") && !desktopVerifyRuns;
  const desktopLogicReason = desktopLogicRuns
    ? all
      ? forcedReason
      : `server files changed${sharedNote}`
    : !selected.has("server")
      ? "no server files changed"
      : side === "apps"
        ? "left to the server part"
        : "scripts/verify-desktop.sh runs the desktop's bun test";
  return {
    counts: classification.counts,
    parts: classification.parts,
    shared: classification.shared,
    sharedFiles: classification.sharedFiles,
    changedFiles: classification.files,
    base: options.base,
    all,
    allReason: options.allReason,
    commands,
    skipped,
    left,
    desktopPackageTest: {
      file: DESKTOP_PACKAGE_TEST_FILE,
      runs: packagingTestRuns,
      reason: packagingTestRuns ? packagingTestReason : packagingTestSkipReason,
    },
    desktopLogic: {
      directory: DESKTOP_LOGIC_DIRECTORY,
      runs: desktopLogicRuns,
      reason: desktopLogicReason,
    },
    ...(side === undefined ? {} : { side }),
  };
}

export function overrideEnabled(env: Readonly<Record<string, string | undefined>>): boolean {
  const value = env[CHECK_ALL_ENV];
  return value !== undefined && value !== "" && value !== "0" && value !== "false";
}

export interface DecideOptions {
  readonly cwd: string;
  readonly side?: CheckSide | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly git?: GitRunner | undefined;
}

export function decideCheck(options: DecideOptions): CheckPlan {
  const env = options.env ?? process.env;
  const override = overrideEnabled(env);
  const changed = readChangedFiles(options.cwd, options.git ?? realGit);
  if (changed.kind === "fallback") {
    return planForClassification(classifyChanges([]), {
      all: true,
      allReason: override ? `${CHECK_ALL_ENV} is set` : changed.reason,
      side: options.side,
      env,
    });
  }
  const classification = classifyChanges(changed.files);
  if (override) {
    return planForClassification(classification, {
      base: changed.base,
      all: true,
      allReason: `${CHECK_ALL_ENV} is set`,
      side: options.side,
      env,
    });
  }
  return planForClassification(classification, {
    base: changed.base,
    side: options.side,
    env,
  });
}

export function formatPlan(plan: CheckPlan): string[] {
  const lines: string[] = [];
  if (plan.side !== undefined) lines.push(`check: part: ${plan.side}`);
  if (plan.all) {
    lines.push(`check: running all checks: ${plan.allReason ?? "forced"}`);
  } else {
    lines.push(
      `check: changed files against ${plan.base ?? "main"}: ${plan.changedFiles.length}`,
    );
  }
  lines.push(
    `check: changed files per part: ${PARTS.map((part) => `${part} ${plan.counts[part]}`).join(", ")}`,
  );
  lines.push(
    `check: parts found: ${plan.parts.length === 0 ? "none" : plan.parts.join(", ")}`,
  );
  if (plan.shared) {
    lines.push(`check: shared or generated files changed: ${plan.sharedFiles.join(", ")}`);
  }
  for (const entry of plan.commands) {
    if (entry.command === DESKTOP_PACKAGE_COMMAND) continue;
    lines.push(`check: run: ${entry.command} (${entry.reason})`);
  }
  if (plan.desktopPackageTest.runs && plan.side !== "server") {
    lines.push(
      `check: run: ${plan.desktopPackageTest.file} (${plan.desktopPackageTest.reason})`,
    );
  }
  for (const entry of plan.skipped) {
    lines.push(`check: skip: ${entry.command} (${entry.reason})`);
  }
  for (const entry of plan.left) {
    lines.push(`check: left: ${entry.command} (${entry.reason})`);
  }
  return lines;
}

export type CommandRunner = (
  command: string,
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
) => number | Promise<number>;

/** Why `cwd` cannot run a check, or undefined while it is a folder. */
export function workingFolderProblem(cwd: string): string | undefined {
  if (cwd.length === 0) return "the working folder cannot be read";
  try {
    return statSync(cwd).isDirectory() ? undefined : `the working folder is not a folder: ${cwd}`;
  } catch {
    return `the working folder does not exist: ${cwd}`;
  }
}

export function envValue(text: string, name: string): string | undefined {
  let found: string | undefined;
  for (const match of text.matchAll(new RegExp(`(?:^|[\\0\\s])${name}=([^\\0\\s]+)`, "g"))) found = match[1];
  return found;
}

async function envOfPid(pid: number): Promise<string | undefined> {
  if (existsSync("/proc/self/environ")) {
    return Bun.file(`/proc/${pid}/environ`).text().catch(() => undefined);
  }
  const listing = Bun.spawnSync(["ps", "-p", String(pid), "-ww", "-E", "-o", "command="], {
    stdin: "ignore", stdout: "pipe", stderr: "ignore",
  });
  return listing.exitCode === 0 ? listing.stdout.toString() : undefined;
}

/** One live process a run started that still carries its token. */
export interface LeftoverProcess {
  readonly pid: number; readonly command: string; readonly testFile?: string | undefined;
}

/**
 * Reports the live processes that still carry this run's environment token, or
 * whose command names the run's test folder. The second is what finds Apple's
 * own binaries (`sh`, `sleep`): macOS withholds their environment. A process
 * that clears its environment and names no test folder is not found.
 * It only reports, never signals: each candidate's token is read first and its
 * start time after it, so a pid reused between those reads is dropped. The
 * guard only reports, so a remaining window of that size is accepted.
 */
export class RunProcessGuard {
  readonly runId: string;
  /** The folder's own name, which is random: it is the same under /var and /private/var. */
  private readonly folder: string | undefined;

  constructor(runId: string = randomUUID(), testFolder?: string) {
    this.runId = runId;
    this.folder = testFolder === undefined ? undefined : basename(testFolder);
  }

  async findLeftovers(): Promise<readonly LeftoverProcess[]> {
    const carriers = new Set(await listEnvCarriers(CHECK_RUN_ENV, this.runId));
    const rows = await readProcessTable();
    const found: LeftoverProcess[] = [];
    for (const row of rows) {
      const named = this.folder !== undefined && row.pid !== process.pid && row.command.includes(this.folder);
      if (!named && !carriers.has(row.pid)) continue;
      const env = await envOfPid(row.pid);
      const carried = env !== undefined && envValue(env, CHECK_RUN_ENV) === this.runId;
      if (!named && !carried) continue;
      const fresh = (await readProcessTable()).find((one) => one.pid === row.pid);
      if (fresh === undefined || fresh.startSec !== row.startSec) continue;
      const testFile = (carried ? envValue(env, CHECK_TEST_FILE_ENV) : undefined) ?? testFileNamed(fresh.command, this.folder);
      found.push({ pid: fresh.pid, command: fresh.command, ...(testFile === undefined ? {} : { testFile }) });
    }
    return found.sort((left, right) => left.pid - right.pid);
  }
}

// The test file whose temporary folder a command names under the run's own folder,
// as `per-file-tmpdir.ts` names it. A run inside a run names the outer folders first.
function testFileNamed(command: string, folder: string | undefined): string | undefined {
  const under = folder === undefined ? undefined : command.split(`${folder}/files/`)[1];
  return under === undefined ? undefined : /^([^/'" ]+\.test\.ts)\//.exec(under)?.[1]?.replaceAll("__", "/");
}

export function reportLeftovers(found: readonly LeftoverProcess[], write: (line: string) => void): boolean {
  if (found.length === 0) return false;
  for (const one of found) {
    const where = one.testFile === undefined ? "" : ` in ${one.testFile}`;
    write(`check: process still running after the run: ${one.pid} ${one.command}${where}`);
  }
  write(`check: this run left ${found.length} ${found.length === 1 ? "process" : "processes"} alive`);
  return true;
}

function folderGone(cwd: string, report: (problem: string) => void): boolean {
  const problem = workingFolderProblem(cwd);
  if (problem !== undefined) report(problem);
  return problem !== undefined;
}

export interface TestTime {
  readonly file: string;
  readonly name: string;
  readonly seconds: number;
}

function unescapeXml(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** Every test case of a junit report, with its groups joined into its name. */
export function parseJunit(xml: string): TestTime[] {
  const found: TestTime[] = [];
  for (const tag of xml.matchAll(/<testcase\s([^>]*?)\/?>/g)) {
    const attributes = new Map<string, string>();
    for (const attribute of (tag[1] ?? "").matchAll(/([\w:-]+)="([^"]*)"/g)) {
      attributes.set(attribute[1] ?? "", unescapeXml(attribute[2] ?? ""));
    }
    const seconds = Number(attributes.get("time"));
    if (!Number.isFinite(seconds)) continue;
    const group = unescapeXml(attributes.get("classname") ?? "");
    const name = attributes.get("name") ?? "";
    found.push({
      file: attributes.get("file") ?? "",
      name: group === "" ? name : `${group} > ${name}`,
      seconds,
    });
  }
  return found;
}

/** The `count` slowest tests, slowest first. */
export function slowestTests(tests: readonly TestTime[], count = 10): TestTime[] {
  return [...tests].sort((a, b) => b.seconds - a.seconds).slice(0, count);
}

export function formatSlowestTests(tests: readonly TestTime[]): string[] {
  return slowestTests(tests).map(
    (test) =>
      `check: slowest test: ${test.seconds.toFixed(2)}s ${test.file} ${test.name}`,
  );
}

export async function runShell(
  command: string,
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<number> {
  const child = Bun.spawn(["bash", "-c", command], {
    cwd,
    env: definedEnv(env),
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
  });
  return await child.exited;
}

export interface ServerSuiteOutcome {
  readonly exitCode: number;
  readonly tests: readonly TestTime[];
  readonly folderGone?: boolean | undefined;
  /**
   * True when the suite failed only by tests it names: every failed step
   * printed a `(fail) ...` line, and nothing was left behind. Anything else
   * (a step that died, leftover files or processes) is not a failed test.
   */
  readonly testsOnly?: boolean | undefined;
}

/**
 * The line `bun test` prints for a failed test. It is the form the server's
 * `checks[].failed.match` in `.operad/project.json` finds, so it is the form
 * this script prints for a failure that is not a test (see `failureMarker`).
 */
export const FAILED_TEST_LINE = /^\(fail\) (.+?) \[[0-9.]+m?s\]$/m;

/**
 * The line this script prints when something other than a test failed: a
 * command, files or processes left behind, or a step that died without naming
 * a test. It has the form of a failed test line, with the command as its name,
 * so the server finds it, runs `rerun-test.ts` for that name, and the rerun
 * finds no test of that name and fails. Without it a failure that names no
 * test would leave the server nothing to rerun, or nothing but unsteady tests
 * to rerun, and the check could pass over the real failure.
 */
export function failureMarker(name: string): string {
  return `(fail) ${name.replace(/\s+/g, " ")} [0.00ms]`;
}

/**
 * Prints the marker on a line of its own. A command inherits this process's
 * output and may end without a newline, and the server's pattern only finds a
 * line that starts with `(fail)`, so an empty line first ends any open one.
 */
export function logMarker(log: (line: string) => void, name: string): void {
  log("");
  log(failureMarker(name));
}

export type TestStepName = "light" | "heavy" | "serial" | "desktopLogic";

/** One `bun test` step: the files it runs, its worker count and its report. */
export interface TestStep {
  readonly name: TestStepName;
  readonly files: readonly string[];
  readonly parallel: number;
  readonly args: readonly string[];
  readonly reportPath: string;
  /** The folder the step runs in; the check's working folder when absent. */
  readonly cwd?: string | undefined;
}

export interface TestStepContext {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Takes the step's output as it comes; a step that runs alone is given it. */
  readonly onOutput?: ((text: string) => void) | undefined;
}

export interface TestStepOutcome {
  /** The output already went to `onOutput`, so it is not written again. */
  readonly passedOn?: boolean | undefined;
  readonly exitCode: number;
  readonly output: string;
  readonly junitXml?: string | undefined;
}

export type TestStepRunner = (
  step: TestStep,
  context: TestStepContext,
) => Promise<TestStepOutcome>;

function testFilesIn(cwd: string, directory: string): string[] {
  const found: string[] = [];
  const visit = (relative: string): void => {
    const full = join(cwd, relative);
    let entries;
    try {
      entries = readdirSync(full, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const path = `${relative}/${entry.name}`;
      if (entry.isDirectory()) visit(path);
      else if (entry.name.endsWith(".test.ts")) found.push(path);
    }
  };
  visit(directory);
  return found;
}

/**
 * The test files one part runs. The server part runs every file but the ones
 * that need a Mac, the apps part runs those, and no part runs all.
 */
export function testFilesOfSide(files: readonly string[], side: CheckSide | undefined): string[] {
  const mac = new Set(MAC_TEST_FILES);
  if (side === undefined) return [...files];
  return files.filter((file) => mac.has(file) === (side === "apps"));
}

/** Every server test file the check runs: the real-agent files are left to `bun run test:real`. */
export function checkedTestFiles(cwd: string): string[] {
  return testFilesIn(cwd, "test").filter((file) => !isRealAgentTestFile(file));
}

function parsePositiveCount(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
  fallback: number,
  writeError: (text: string) => void,
): number | undefined {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  if (!/^[1-9][0-9]*$/.test(raw)) {
    writeError(`run-tests: ${name} must be a whole number of 1 or more, not '${raw}'\n`);
    return undefined;
  }
  return Number(raw);
}

function buildTestStep(
  name: TestStepName,
  files: readonly string[],
  parallel: number,
  reportPath: string,
  preload: string,
): TestStep {
  return {
    name,
    files,
    parallel,
    reportPath,
    args: [
      "test",
      "--timeout",
      String(TEST_TIMEOUT_MS),
      "--preload",
      preload,
      `--parallel=${parallel}`,
      "--reporter=junit",
      `--reporter-outfile=${reportPath}`,
      ...files,
    ],
  };
}

function buildDesktopLogicStep(
  cwd: string,
  reportPath: string,
  preload: string,
): TestStep {
  return {
    name: "desktopLogic",
    files: ["test/logic"],
    parallel: 1,
    reportPath,
    cwd,
    args: [
      "test",
      "--timeout",
      String(TEST_TIMEOUT_MS),
      "--preload",
      preload,
      "--reporter=junit",
      `--reporter-outfile=${reportPath}`,
      "test/logic",
    ],
  };
}

async function spawnTestStep(
  step: TestStep,
  context: TestStepContext,
): Promise<TestStepOutcome> {
  const outputPath = step.reportPath.replace(/\.xml$/, ".out");
  const fd = openSync(outputPath, "w");
  let exitCode = 1;
  const follow = context.onOutput === undefined ? undefined : followFile(outputPath, context.onOutput);
  try {
    const child = Bun.spawn(["bun", ...step.args], {
      cwd: step.cwd ?? context.cwd,
      env: definedEnv(context.env),
      stdin: "ignore",
      stdout: fd,
      stderr: fd,
    });
    exitCode = await child.exited;
  } finally {
    closeSync(fd);
    follow?.end();
  }
  let output = "";
  try {
    output = readFileSync(outputPath, "utf8");
  } catch {
    // A step killed before it wrote anything still reports its exit code.
  }
  let junitXml: string | undefined;
  try {
    junitXml = readFileSync(step.reportPath, "utf8");
  } catch {
    // A run stopped before writing its report still reports its result.
  }
  return {
    exitCode,
    output,
    passedOn: follow !== undefined,
    ...(junitXml === undefined ? {} : { junitXml }),
  };
}

/** How often the output of a step that runs alone is looked at. */
const FOLLOW_MS = 500;

/**
 * Passes on what is added to `path` while a step writes it. The step keeps a
 * file and not a pipe, so a process it leaves behind cannot hold the run open.
 */
function followFile(path: string, onOutput: (text: string) => void): { end(): void } {
  const fd = openSync(path, "r");
  const decoder = new TextDecoder();
  const buffer = Buffer.alloc(64 * 1024);
  let at = 0;
  const pass = (): void => {
    for (let read = readSync(fd, buffer, 0, buffer.length, at); read > 0; read = readSync(fd, buffer, 0, buffer.length, at)) {
      at += read;
      onOutput(decoder.decode(buffer.subarray(0, read), { stream: true }));
    }
  };
  const timer = setInterval(pass, FOLLOW_MS);
  return {
    end() {
      clearInterval(timer);
      pass();
      closeSync(fd);
    },
  };
}

export function removeScratch(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    try {
      chmodSync(path, 0o700);
    } catch {
      // The path may already be gone.
    }
    rmSync(path, { recursive: true, force: true });
  }
}

export function leftoverEntries(
  scratch: string,
  testsRoot: string,
): {
  readonly total: number;
  readonly lines: readonly string[];
} {
  const lines: string[] = [];
  let total = 0;
  let directories: string[] = [];
  try {
    directories = readdirSync(testsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.endsWith(".test.ts"))
      .map((entry) => entry.name)
      .sort();
  } catch {
    directories = [];
  }
  for (const directory of directories) {
    let entries: string[] = [];
    try {
      entries = readdirSync(join(testsRoot, directory)).sort();
    } catch {
      entries = [];
    }
    if (entries.length === 0) continue;
    total += entries.length;
    const file = directory.replaceAll("__", "/");
    lines.push(
      `run-tests: ${file} left ${entries.length} entries in its temporary directory; a test removes what it makes. By name, without the random end:`,
    );
    const counts = new Map<string, number>();
    for (const entry of entries) {
      const normalized = entry.replace(/[-.][A-Za-z0-9]{6}$/, "").replace(/-[0-9]+$/, "");
      counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
    }
    const ordered = [...counts.entries()].sort(
      (left, right) => right[1] - left[1] || left[0].localeCompare(right[0]),
    );
    for (const [entry, count] of ordered) {
      lines.push(`${String(count).padStart(7)} ${entry}`);
    }
  }
  let others: string[] = [];
  try {
    others = readdirSync(scratch).filter((name) => name !== "files").sort();
  } catch {
    others = [];
  }
  if (others.length > 0) {
    total += others.length;
    lines.push(
      "run-tests: entries outside a test file's temporary directory; a test removes what it makes:",
    );
    const counts = new Map<string, number>();
    for (const entry of others) {
      const normalized = entry.replace(/[-.][A-Za-z0-9]{6}$/, "").replace(/-[0-9]+$/, "");
      counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
    }
    for (const [entry, count] of [...counts.entries()].sort()) {
      lines.push(`${String(count).padStart(7)} ${entry}`);
    }
  }
  if (total > 0) {
    lines.push(
      `run-tests: the tests left ${total} entries in the temporary directory; a test removes what it makes.`,
    );
  }
  return { total, lines };
}

export interface RunTestsOptions {
  readonly cwd: string;
  readonly side?: CheckSide | undefined;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The exact test files to run, instead of every file of the side. */
  readonly files?: readonly string[] | undefined;
  /** False leaves the desktop packaging test out; true keeps it. */
  readonly desktopPackageTest?: boolean | undefined;
  /** True adds the desktop's logic tests as one more step, in `desktop/`. */
  readonly desktopLogic?: boolean | undefined;
  readonly runStep?: TestStepRunner | undefined;
  readonly write?: ((text: string) => void) | undefined;
  readonly writeError?: ((text: string) => void) | undefined;
  /**
   * The loaded test LaunchAgents, asked after the serial step. By default
   * launchd is asked on a Mac when the steps are real ones.
   */
  readonly findAgents?: (() => readonly TestAgent[]) | undefined;
}

export interface RunTestsOutcome {
  readonly exitCode: number;
  readonly tests: readonly TestTime[];
  readonly folderGone?: boolean | undefined;
  /** See `ServerSuiteOutcome.testsOnly`. */
  readonly testsOnly?: boolean | undefined;
}

/**
 * Runs the light tests and the heavy tests beside each other in worker
 * processes, then any serial tests alone. The whole output of the light and of
 * the heavy step is written in one piece so the two never interleave line by
 * line; a serial step runs alone, and its output is written as it comes, so
 * the check's watch for silence sees a long one at work. Any failed step
 * fails the run; leftover temporary entries use the old leftover status.
 */
export async function runTests(options: RunTestsOptions): Promise<RunTestsOutcome> {
  const env = options.env;
  const write = options.write ?? ((text: string) => void process.stdout.write(text));
  const writeError =
    options.writeError ?? ((text: string) => void process.stderr.write(text));
  const reportFolder = (problem: string): void => writeError(`check: ${problem}\n`);
  if (folderGone(options.cwd, reportFolder)) return { exitCode: 2, tests: [], folderGone: true };
  const lightParallel = parsePositiveCount(
    env,
    LIGHT_PARALLEL_ENV,
    LIGHT_PARALLEL_DEFAULT,
    writeError,
  );
  if (lightParallel === undefined) return { exitCode: 2, tests: [] };
  const heavyParallel = parsePositiveCount(
    env,
    HEAVY_PARALLEL_ENV,
    HEAVY_PARALLEL_DEFAULT,
    writeError,
  );
  if (heavyParallel === undefined) return { exitCode: 2, tests: [] };
  const reports = mkdtempSync(join(tmpdir(), "operad-check-"));
  const scratch = mkdtempSync(join(tmpdir(), "operad-test-run-"));
  const testsRoot = join(scratch, "files");
  mkdirSync(testsRoot, { recursive: true });
  const runId = randomUUID();
  const guard = new RunProcessGuard(runId, scratch);
  try {
    const serial = new Set(SERIAL_TEST_FILES);
    const light: string[] = [];
    const heavy: string[] = [];
    const alone: string[] = [];
    const candidates =
      options.files !== undefined
        ? [...options.files]
        : testFilesOfSide(checkedTestFiles(options.cwd), options.side);
    for (const file of candidates) {
      if (options.desktopPackageTest === false && file === DESKTOP_PACKAGE_TEST_FILE) continue;
      if (serial.has(file)) alone.push(file);
      else if (file.startsWith("test/heavy/")) heavy.push(file);
      else light.push(file);
    }
    const preload = join(import.meta.dir, "test", "per-file-tmpdir.ts");
    const desktopCwd = join(options.cwd, "desktop");
    const desktopLogicStep =
      options.desktopLogic === true && existsSync(join(desktopCwd, "test", "logic"))
        ? buildDesktopLogicStep(
            desktopCwd,
            join(reports, "desktop-logic.xml"),
            preload,
          )
        : undefined;
    const childEnv: Readonly<Record<string, string | undefined>> = {
      ...env,
      TMPDIR: scratch,
      RUN_TESTS_TMPDIR_ROOT: testsRoot,
      [CHECK_RUN_ENV]: runId,
    };
    const context: TestStepContext = { cwd: options.cwd, env: childEnv };
    const run = options.runStep ?? spawnTestStep;
    const lightStep =
      light.length === 0
        ? undefined
        : buildTestStep("light", light, lightParallel, join(reports, "light.xml"), preload);
    const heavyStep =
      heavy.length === 0
        ? undefined
        : buildTestStep("heavy", heavy, heavyParallel, join(reports, "heavy.xml"), preload);
    const [lightOutcome, heavyOutcome, desktopLogicOutcome] = await Promise.all([
      lightStep === undefined ? Promise.resolve(undefined) : run(lightStep, context),
      heavyStep === undefined ? Promise.resolve(undefined) : run(heavyStep, context),
      desktopLogicStep === undefined
        ? Promise.resolve(undefined)
        : run(desktopLogicStep, { ...context, cwd: desktopCwd }),
    ]);
    const tests: TestTime[] = [];
    let exitCode = 0;
    let everyFailureNamed = true;
    const show = (outcome: TestStepOutcome | undefined): void => {
      if (outcome === undefined) return;
      if (outcome.exitCode !== 0 && exitCode === 0) exitCode = outcome.exitCode;
      if (outcome.exitCode !== 0 && !FAILED_TEST_LINE.test(outcome.output)) {
        everyFailureNamed = false;
      }
      if (outcome.junitXml !== undefined) tests.push(...parseJunit(outcome.junitXml));
      if (outcome.output.length > 0) {
        if (outcome.passedOn !== true) write(outcome.output);
        if (!outcome.output.endsWith("\n")) write("\n");
      }
    };
    show(lightOutcome);
    show(heavyOutcome);
    show(desktopLogicOutcome);
    if (folderGone(options.cwd, reportFolder)) return { exitCode: 2, tests, folderGone: true };
    if (alone.length > 0) {
      const serialStep = buildTestStep(
        "serial",
        alone.sort(),
        1,
        join(reports, "serial.xml"),
        preload,
      );
      const serialOutcome = await run(serialStep, { ...context, onOutput: write });
      show(serialOutcome);
    }
    const findAgents =
      options.findAgents ??
      (options.runStep === undefined && process.platform === "darwin"
        ? () => loadedTestAgents(runLaunchctl, process.getuid?.() ?? 0)
        : undefined);
    // Asked before the scratch folder goes, while this run's agents can be told apart.
    const agents =
      alone.length === 0 || findAgents === undefined ? [] : agentsLeftBy(findAgents(), realpathSync(scratch));
    if (folderGone(options.cwd, reportFolder)) return { exitCode: 2, tests, folderGone: true };
    const leftovers = leftoverEntries(scratch, testsRoot);
    if (leftovers.total > 0) {
      for (const line of leftovers.lines) writeError(`${line}\n`);
      exitCode = 70;
    }
    for (const agent of agents) {
      writeError(`run-tests: LaunchAgent still loaded after the tests: ${agent.label}; a test unloads what it loads.\n`);
      exitCode = 70;
    }
    let clean = leftovers.total === 0 && agents.length === 0;
    if (reportLeftovers(await guard.findLeftovers(), (line) => writeError(`${line}\n`))) {
      exitCode = LEFTOVER_PROCESS_EXIT;
      clean = false;
    }
    return { exitCode, tests, testsOnly: everyFailureNamed && clean };
  } finally {
    removeScratch(reports);
    removeScratch(scratch);
  }
}

/**
 * Runs the server test suite and returns its result and test times. This is
 * the one place where the test steps are started, so the schedule can change
 * here without touching the rest of the check.
 */
export async function runServerSuite(
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
  output: Pick<
    RunTestsOptions,
    "write" | "writeError" | "side" | "files" | "desktopPackageTest" | "desktopLogic"
  > = {},
): Promise<ServerSuiteOutcome> {
  const outcome = await runTests({ cwd, env, ...output });
  return {
    exitCode: outcome.exitCode,
    tests: outcome.tests,
    testsOnly: outcome.testsOnly === true,
    ...(outcome.folderGone === true ? { folderGone: true } : {}),
  };
}

export type ServerSuiteRunner = (
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
  output?: Pick<
    RunTestsOptions,
    "write" | "writeError" | "side" | "files" | "desktopPackageTest" | "desktopLogic"
  >,
) => Promise<ServerSuiteOutcome>;

export interface RunOptions {
  readonly cwd: string;
  /** The part to run; absent runs all of them. */
  readonly side?: CheckSide | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly git?: GitRunner | undefined;
  readonly run?: CommandRunner | undefined;
  readonly serverSuite?: ServerSuiteRunner | undefined;
  /** Replaces the search for processes this run left alive. */
  readonly findLeftovers?: (() => Promise<readonly LeftoverProcess[]>) | undefined;
  readonly log?: ((line: string) => void) | undefined;
  /** The machine lock path, for a test; defaults to the one lock of this user. */
  readonly lockPath?: string | undefined;
  /** Injects the clock and wait of the machine lock, for a test. */
  readonly lockClock?: (() => number) | undefined;
  readonly lockWait?: ((ms: number) => Promise<void>) | undefined;
}

export interface RunResult {
  readonly plan: CheckPlan;
  readonly commandsRun: readonly string[];
  readonly exitCode: number;
  readonly failedCommand?: string | undefined;
  readonly serverTests?: readonly TestTime[] | undefined;
  readonly totalMs?: number | undefined;
}

export async function runCheck(options: RunOptions): Promise<RunResult> {
  const started = performance.now();
  const env = options.env ?? process.env;
  const log = options.log ?? ((line: string) => {
    console.log(line);
  });
  if (folderGone(options.cwd, (problem) => log(`check: ${problem}`))) {
    const plan: CheckPlan = {
      counts: emptyCounts(),
      parts: [],
      shared: false,
      sharedFiles: [],
      changedFiles: [],
      all: false,
      commands: [],
      skipped: [],
      left: [],
      desktopPackageTest: {
        file: DESKTOP_PACKAGE_TEST_FILE,
        runs: false,
        reason: "the working folder is missing",
      },
      desktopLogic: {
        directory: DESKTOP_LOGIC_DIRECTORY,
        runs: false,
        reason: "the working folder is missing",
      },
    };
    return { plan, commandsRun: [], exitCode: 2, totalMs: performance.now() - started };
  }
  const runId = randomUUID();
  // IBToolNeverDeque: Xcode compiles an asset catalog in its own process, not in
  // an `ibtoold` daemon that would outlive the run and count as left behind.
  const runEnv: Readonly<Record<string, string | undefined>> = { ...env, [CHECK_RUN_ENV]: runId, IBToolNeverDeque: "1" };
  const plan = decideCheck(options);
  for (const line of formatPlan(plan)) log(line);
  const run = options.run;
  const guard = new RunProcessGuard(runId);
  const commandsRun: string[] = [];
  let serverTests: readonly TestTime[] | undefined;
  let failedCommand: string | undefined;
  // The first thing that failed and is not a failed test of the server suite.
  // The one marker at the end names it (see `failureMarker`).
  let otherFailure: string | undefined;
  let folderLost = false;
  let exitCode = 0;
  let folderReported = false;
  const reportFolder = (problem: string): void => { if (!folderReported) log(`check: ${problem}`); };
  const executeCommand = async (planned: PlannedCommand): Promise<boolean> => {
    const stop = (): void => {
      if (exitCode === 0) exitCode = 2;
      failedCommand = failedCommand ?? planned.command;
      folderLost = true;
    };
    if (workingFolderProblem(options.cwd) !== undefined) { stop(); return false; }
    log(`check: $ ${planned.command}`);
    commandsRun.push(planned.command);
    let code: number;
    let testsOnly = false;
    try {
      const suiteCommand =
        planned.command === SERVER_COMMAND || planned.command === DESKTOP_PACKAGE_COMMAND;
      if (suiteCommand && (options.serverSuite !== undefined || run === undefined)) {
        const suiteOutput =
          planned.command === DESKTOP_PACKAGE_COMMAND
            ? { side: options.side, files: [DESKTOP_PACKAGE_TEST_FILE], desktopPackageTest: true }
            : {
                side: options.side,
                desktopPackageTest: plan.desktopPackageTest.runs,
                desktopLogic: plan.desktopLogic.runs,
              };
        const suite = await (options.serverSuite ?? runServerSuite)(options.cwd, runEnv, suiteOutput);
        serverTests = suite.tests;
        code = suite.exitCode;
        testsOnly = suite.testsOnly === true && suite.folderGone !== true;
        if (suite.folderGone === true) folderReported = true;
      } else {
        code = await (run ?? runShell)(planned.command, options.cwd, runEnv);
      }
    } catch (error) {
      if (workingFolderProblem(options.cwd) !== undefined) { stop(); return false; }
      // A command that throws is a failure that names no test; its text stays in the log.
      log(`check: ${planned.command} threw: ${messageOf(error)}`);
      if (exitCode === 0) exitCode = 1;
      failedCommand = failedCommand ?? planned.command;
      otherFailure = otherFailure ?? planned.command;
      return false;
    }
    if (workingFolderProblem(options.cwd) !== undefined) { stop(); return false; }
    if (code !== 0) {
      if (exitCode === 0) exitCode = code;
      failedCommand = failedCommand ?? planned.command;
      log(`check: failed: ${planned.command} (exit ${code})`);
      // A suite that failed by named tests does not stop the check: the
      // desktop and phone checks still run, and the server reruns each test.
      if ((planned.command === SERVER_COMMAND || planned.command === DESKTOP_PACKAGE_COMMAND) && testsOnly) return true;
      otherFailure = otherFailure ?? planned.command;
      return false;
    }
    return true;
  };
  const lastHeavy = plan.commands.reduce(
    (last, entry, index) => (entry.heavy ? index : last),
    -1,
  );
  let position = 0;
  while (position < plan.commands.length) {
    const planned = plan.commands[position];
    if (planned === undefined) break;
    if (!planned.heavy || lastHeavy < position) {
      if (!(await executeCommand(planned))) break;
      position += 1;
      continue;
    }
    let stoppedInLock = false;
    try {
      await withHeavyLock(async () => {
        while (position <= lastHeavy) {
          const current = plan.commands[position];
          if (current === undefined) break;
          const goOn = await executeCommand(current);
          position += 1;
          if (!goOn) {
            stoppedInLock = true;
            break;
          }
        }
      }, {
        lockPath: options.lockPath ?? heavyCheckLockPath(env),
        ...(options.lockClock === undefined ? {} : { clock: options.lockClock }),
        ...(options.lockWait === undefined ? {} : { wait: options.lockWait }),
        log,
      });
    } catch (error) {
      log(`check: the machine lock threw: ${messageOf(error)}`);
      if (exitCode === 0) exitCode = 1;
      failedCommand = failedCommand ?? "the machine lock";
      otherFailure = otherFailure ?? "the machine lock";
      break;
    }
    if (stoppedInLock) break;
  }
  // A folder that is gone prints no marker: its one line stays the last, and
  // the server's rerun runs in that folder too, so it cannot pass.
  if (folderGone(options.cwd, reportFolder)) {
    exitCode = 2;
    folderLost = true;
  } else {
    try {
      if (reportLeftovers(await (options.findLeftovers ?? (() => guard.findLeftovers()))(), log)) {
        exitCode = LEFTOVER_PROCESS_EXIT;
        failedCommand = failedCommand ?? "processes started by this run";
        otherFailure = otherFailure ?? "processes started by this run";
      }
    } catch (error) {
      log(`check: the search for processes left by this run threw: ${messageOf(error)}`);
      if (exitCode === 0) exitCode = 1;
      failedCommand = failedCommand ?? "processes started by this run";
      otherFailure = otherFailure ?? "processes started by this run";
    }
  }
  // The one place a failure that is not a test leaves its marker: every end of
  // this function that is not a pass and not a lost folder comes through here.
  if (otherFailure !== undefined && !folderLost) logMarker(log, otherFailure);
  const totalMs = performance.now() - started;
  if (serverTests !== undefined) {
    for (const line of formatSlowestTests(serverTests)) log(line);
    log(`check: total time: ${(totalMs / 1000).toFixed(2)}s`);
  }
  if (exitCode === 0) log("check: passed");
  return {
    plan,
    commandsRun,
    exitCode,
    ...(failedCommand === undefined ? {} : { failedCommand }),
    ...(serverTests === undefined ? {} : { serverTests }),
    totalMs,
  };
}

async function main(): Promise<void> {
  let cwd = "";
  try {
    cwd = process.cwd();
  } catch {
    cwd = "";
  }
  const given = process.argv[2];
  if (given !== undefined && !(CHECK_SIDES as readonly string[]).includes(given)) {
    console.error(`check: unknown part "${given}"; the parts are ${CHECK_SIDES.join(" and ")}`);
    process.exitCode = 2;
    return;
  }
  const side = CHECK_SIDES.find((part) => part === given);
  const result = await runCheck({ cwd, env: process.env, side });
  process.exitCode = result.exitCode;
}

if (import.meta.main) await main();
