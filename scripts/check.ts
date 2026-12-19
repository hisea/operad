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
 * status 70. Each step's whole output is written in one piece and any failed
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
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseStart, readProcessTable, type ProcessRow } from "../src/platform/index.ts";
import {
  createProcessWatch,
  type ProcessWatch,
} from "../src/platform/process-watch.ts";
import {
  CHECK_RUN_ENV,
  CHECK_TEST_FILE_ENV,
  LEFTOVER_PROCESS_EXIT,
} from "./check-env.ts";
import {
  REAL_TEST_COMMAND,
  REAL_TEST_SKIP_REASON,
  isRealAgentTestFile,
} from "./test-real.ts";

export {
  CHECK_RUN_ENV,
  CHECK_TEST_FILE_ENV,
  LEFTOVER_PROCESS_EXIT,
} from "./check-env.ts";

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

/**
 * The one table for sorting changed files and for the shared or generated
 * files that also need both client checks. A path is sorted by its first
 * matching row; a path no row names is server, so an unknown path fails safe.
 */
export const CHECK_TABLE: CheckTable = {
  paths: [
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
    "ios/Operad/API/OperadAPI.swift",
  ],
};

export const ALWAYS_COMMANDS: readonly string[] = [
  "bun install --frozen-lockfile",
  "bunx tsc -b",
  "bun run lint",
];

export const SERVER_COMMAND = "bun test --timeout 30000";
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
];
export const DESKTOP_COMMAND = "bash scripts/verify-desktop.sh";
export const PHONE_COMMAND = "bash scripts/verify-ios.sh";
export const PHONE_NSH_COMMAND = "bash scripts/verify-ios-nsh.sh";
export const PHONE_NSH_SCRIPT = join("scripts", "verify-ios-nsh.sh");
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
}

export interface SkippedCommand {
  readonly command: string;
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
}

export interface PlanOptions {
  readonly all?: boolean | undefined;
  readonly allReason?: string | undefined;
  readonly base?: string | undefined;
  readonly phoneNshExists?: boolean | undefined;
}

export function planForClassification(
  classification: ChangeClassification,
  options: PlanOptions = {},
): CheckPlan {
  const all = options.all === true;
  const forcedReason = options.allReason ?? "forced";
  const selected = new Set<Part>(classification.parts);
  if (classification.shared) {
    selected.add("desktop");
    selected.add("phone");
  }
  if (all) {
    for (const part of PARTS) selected.add(part);
  }
  const commands: PlannedCommand[] = ALWAYS_COMMANDS.map((command) => ({
    command,
    reason: "always",
  }));
  const skipped: SkippedCommand[] = [];
  const addOrSkip = (
    part: Part,
    command: string,
    reason: string,
    skipReason: string,
  ): void => {
    if (selected.has(part)) commands.push({ command, reason });
    else skipped.push({ command, reason: skipReason });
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
  );
  const desktopReason = all
    ? forcedReason
    : classification.counts.desktop > 0
      ? "desktop files changed"
      : "shared or generated files changed";
  addOrSkip("desktop", DESKTOP_COMMAND, desktopReason, "no desktop files changed");
  const phoneReason = all
    ? forcedReason
    : classification.counts.phone > 0
      ? "phone files changed"
      : "shared or generated files changed";
  addOrSkip("phone", PHONE_COMMAND, phoneReason, "no phone files changed");
  const nshExists = options.phoneNshExists ?? false;
  if (selected.has("phone") && nshExists) {
    commands.push({
      command: PHONE_NSH_COMMAND,
      reason: all
        ? `${forcedReason}; the nsh phone check script is present`
        : "phone files changed and the nsh phone check script is present",
    });
  } else {
    skipped.push({
      command: PHONE_NSH_COMMAND,
      reason: selected.has("phone")
        ? "scripts/verify-ios-nsh.sh is not present"
        : "no phone files changed",
    });
  }
  skipped.push({
    command: REAL_TEST_COMMAND,
    reason: REAL_TEST_SKIP_REASON,
  });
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
  };
}

export function overrideEnabled(env: Readonly<Record<string, string | undefined>>): boolean {
  const value = env[CHECK_ALL_ENV];
  return value !== undefined && value !== "" && value !== "0" && value !== "false";
}

export interface DecideOptions {
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly git?: GitRunner | undefined;
  readonly phoneNshExists?: boolean | undefined;
}

export function decideCheck(options: DecideOptions): CheckPlan {
  const env = options.env ?? process.env;
  const override = overrideEnabled(env);
  const phoneNshExists =
    options.phoneNshExists ?? existsSync(join(options.cwd, PHONE_NSH_SCRIPT));
  const changed = readChangedFiles(options.cwd, options.git ?? realGit);
  if (changed.kind === "fallback") {
    return planForClassification(classifyChanges([]), {
      all: true,
      allReason: override ? `${CHECK_ALL_ENV} is set` : changed.reason,
      phoneNshExists,
    });
  }
  const classification = classifyChanges(changed.files);
  if (override) {
    return planForClassification(classification, {
      base: changed.base,
      all: true,
      allReason: `${CHECK_ALL_ENV} is set`,
      phoneNshExists,
    });
  }
  return planForClassification(classification, {
    base: changed.base,
    phoneNshExists,
  });
}

export function formatPlan(plan: CheckPlan): string[] {
  const lines: string[] = [];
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
    lines.push(`check: run: ${entry.command} (${entry.reason})`);
  }
  for (const entry of plan.skipped) {
    lines.push(`check: skip: ${entry.command} (${entry.reason})`);
  }
  return lines;
}

export type CommandRunner = (
  command: string,
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
) => number | Promise<number>;

function stringEnv(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined) out[name] = value;
  }
  return out;
}

/** Why `cwd` cannot run a check, or undefined while it is a folder. */
export function workingFolderProblem(cwd: string): string | undefined {
  if (cwd.length === 0) return "the working folder cannot be read";
  try {
    return statSync(cwd).isDirectory()
      ? undefined
      : `the working folder is not a folder: ${cwd}`;
  } catch {
    return `the working folder does not exist: ${cwd}`;
  }
}

interface EnvCarry {
  readonly testFile: string | undefined;
}

function parseEnvEntry(environ: string, name: string): string | undefined {
  for (const entry of environ.split("\0")) {
    if (entry.startsWith(`${name}=`)) return entry.slice(name.length + 1);
  }
  return undefined;
}

function lastEnvValue(text: string, name: string): string | undefined {
  let found: string | undefined;
  const pattern = new RegExp(`(?:^|\\s)${name}=(\\S+)`, "g");
  for (const match of text.matchAll(pattern)) found = match[1];
  return found;
}

async function envCarriers(runId: string): Promise<Map<number, EnvCarry>> {
  const found = new Map<number, EnvCarry>();
  if (existsSync("/proc/self/environ")) {
    let names: string[];
    try {
      names = readdirSync("/proc");
    } catch {
      return found;
    }
    for (const name of names) {
      if (!/^\d+$/.test(name)) continue;
      const pid = Number(name);
      if (pid === process.pid) continue;
      let environ: string;
      try {
        environ = await Bun.file(`/proc/${name}/environ`).text();
      } catch {
        continue;
      }
      if (parseEnvEntry(environ, CHECK_RUN_ENV) !== runId) continue;
      found.set(pid, { testFile: parseEnvEntry(environ, CHECK_TEST_FILE_ENV) });
    }
    return found;
  }
  const uid = String(process.getuid?.() ?? "");
  const who = uid === "" ? ["-x"] : ["-U", uid];
  const listing = Bun.spawnSync(["ps", ...who, "-ww", "-E", "-o", "pid=,command="], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    env: { ...process.env, TZ: "UTC", LC_ALL: "C" },
  });
  const helperPid = listing.pid;
  for (const line of listing.stdout.toString().split("\n")) {
    const match = /^\s*(\d+)\s(.*)$/.exec(line);
    if (match === null || match[1] === undefined || match[2] === undefined) continue;
    const pid = Number(match[1]);
    if (pid === process.pid || pid === helperPid) continue;
    const command = match[2];
    if (lastEnvValue(command, CHECK_RUN_ENV) !== runId) continue;
    found.set(pid, { testFile: lastEnvValue(command, CHECK_TEST_FILE_ENV) });
  }
  return found;
}

/** One live process a run started that is still alive. */
export interface LeftoverProcess {
  readonly pid: number;
  readonly startSec: number;
  readonly command: string;
  readonly testFile?: string | undefined;
}

function protectedPids(rows: readonly ProcessRow[]): Set<number> {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const kept = new Set<number>([process.pid, process.ppid]);
  let at = byPid.get(process.pid)?.ppid;
  while (at !== undefined && at > 1 && !kept.has(at)) {
    kept.add(at);
    at = byPid.get(at)?.ppid;
  }
  return kept;
}

/** A root's full identity: its pid and the second it started. */
interface RootRecord {
  readonly startSec: number;
  goneSec: number | undefined;
}

interface LeaderRecord {
  readonly startSec: number;
  goneSec: number | undefined;
}

const TRACK_MS = 200;
const WATCH_MS = 2;

function unrefTimer(timer: unknown): void {
  if (typeof timer === "object" && timer !== null && "unref" in timer) {
    (timer as { unref(): void }).unref();
  }
}

function processStartSec(pid: number): number | undefined {
  try {
    const result = Bun.spawnSync(["ps", "-ww", "-o", "lstart=", "-p", String(pid)], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      env: { ...process.env, TZ: "UTC", LC_ALL: "C" },
    });
    if (result.exitCode !== 0) return undefined;
    const text = result.stdout.toString().trim();
    if (text.length === 0) return undefined;
    const value = parseStart(text);
    return Number.isFinite(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Follows the descendants of roots this run started. A root is kept by its
 * full identity (pid and start time), never by a bare pid: a row with the same
 * pid but another start time is someone else after a pid reuse, and is ignored.
 */
class IdentityTracker {
  private readonly roots = new Map<number, RootRecord>();
  private readonly seen = new Map<string, ProcessRow>();
  private readonly leaders = new Map<number, LeaderRecord>();
  private readonly watcher: ProcessWatch | undefined;
  private readonly now = (): number => Math.floor(Date.now() / 1000);
  private readonly uid: number | undefined = process.getuid?.();
  private timer: unknown;
  private quick: unknown;
  private stopped = false;
  private polling: Promise<void> = Promise.resolve();

  constructor() {
    this.watcher = createProcessWatch();
  }

  addRoot(pid: number): void {
    const info = this.watcher?.info(pid);
    const startSec =
      info !== undefined && info.uid === this.uid ? info.startSec : processStartSec(pid);
    if (startSec === undefined) {
      // The child was gone before its identity could be read: never accept a
      // later process that gets its pid.
      this.roots.set(pid, { startSec: Number.NaN, goneSec: this.now() });
      return;
    }
    this.roots.set(pid, { startSec, goneSec: undefined });
    if (info !== undefined) this.remember(info);
    this.follow(pid);
  }

  has(row: ProcessRow): boolean {
    if (this.seen.has(identityOf(row))) return true;
    const leader = this.leaders.get(row.pgid);
    if (leader === undefined || row.pgid <= 1) return false;
    return (
      row.startSec >= leader.startSec &&
      (leader.goneSec === undefined || row.startSec <= leader.goneSec)
    );
  }

  private rootMatches(row: ProcessRow): boolean {
    const root = this.roots.get(row.pid);
    if (root === undefined || !Number.isFinite(root.startSec)) return false;
    if (root.goneSec !== undefined) return false;
    return row.startSec === root.startSec;
  }

  private remember(row: {
    readonly pid: number;
    readonly ppid: number;
    readonly pgid: number;
    readonly startSec: number;
    readonly command?: string | undefined;
  }): boolean {
    const id = identityOf(row);
    if (this.seen.has(id)) return false;
    this.seen.set(id, {
      pid: row.pid,
      ppid: row.ppid,
      pgid: row.pgid,
      startSec: row.startSec,
      command: row.command ?? "",
    });
    if (row.pid === row.pgid && !this.leaders.has(row.pgid)) {
      this.leaders.set(row.pgid, { startSec: row.startSec, goneSec: undefined });
    }
    return true;
  }

  private follow(pid: number): void {
    const watcher = this.watcher;
    if (watcher === undefined) return;
    if (!watcher.watch(pid)) return;
    const own = watcher.info(pid);
    if (own !== undefined && own.uid === this.uid) this.remember(own);
    for (const kid of watcher.children(pid)) {
      const info = watcher.info(kid);
      if (info === undefined || info.uid !== this.uid) continue;
      if (this.remember(info)) this.follow(kid);
    }
  }

  tick(): void {
    const watcher = this.watcher;
    if (watcher === undefined) return;
    const { forked, exited } = watcher.drain();
    for (const pid of forked) this.follow(pid);
    for (const pid of exited) {
      const leader = this.leaders.get(pid);
      if (leader !== undefined && leader.goneSec === undefined) leader.goneSec = this.now();
      const root = this.roots.get(pid);
      if (root !== undefined && root.goneSec === undefined) root.goneSec = this.now();
    }
  }

  observe(rows: readonly ProcessRow[]): void {
    const present = new Set(rows.map(identityOf));
    for (const [pgid, leader] of this.leaders) {
      const alive = present.has(`${pgid}@${leader.startSec}`);
      if (!alive && leader.goneSec === undefined) leader.goneSec = this.now();
    }
    for (const [pid, root] of this.roots) {
      if (!Number.isFinite(root.startSec)) continue;
      const alive = present.has(`${pid}@${root.startSec}`);
      if (!alive && root.goneSec === undefined) root.goneSec = this.now();
    }
    const byPid = new Map(rows.map((row) => [row.pid, row]));
    let grew = true;
    while (grew) {
      grew = false;
      for (const row of rows) {
        if (this.seen.has(identityOf(row)) || row.pid === process.pid) continue;
        const parent = byPid.get(row.ppid);
        const below =
          this.rootMatches(row) ||
          (parent !== undefined && this.seen.has(identityOf(parent)));
        if (below && this.remember(row)) grew = true;
      }
    }
  }

  poll(table: () => Promise<readonly ProcessRow[]>): Promise<void> {
    this.polling = this.polling.then(async () => {
      this.observe(await table());
    });
    return this.polling;
  }

  start(table: () => Promise<readonly ProcessRow[]>): void {
    const again = (): void => {
      if (this.stopped) return;
      this.timer = globalThis.setTimeout(() => {
        void this.poll(table).then(again, again);
      }, TRACK_MS);
      unrefTimer(this.timer);
    };
    if (this.watcher !== undefined) {
      const quick = (): void => {
        if (this.stopped) return;
        this.tick();
        this.quick = globalThis.setTimeout(quick, WATCH_MS);
        unrefTimer(this.quick);
      };
      quick();
    }
    void this.poll(table);
    again();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== undefined) globalThis.clearTimeout(this.timer as ReturnType<typeof setTimeout>);
    if (this.quick !== undefined) globalThis.clearTimeout(this.quick as ReturnType<typeof setTimeout>);
  }

  finish(): void {
    this.tick();
    this.watcher?.close();
  }
}

function identityOf(row: { readonly pid: number; readonly startSec: number }): string {
  return `${row.pid}@${row.startSec}`;
}

/**
 * Follows the processes one run of the check started and proves which are its
 * own: its unique environment token, and the process trees and groups of the
 * children it started, which also covers Apple shells whose environment macOS
 * withholds. It never matches a process by name.
 */
export interface RunProcessGuardOptions {
  /** Replaces the process table, for a test. */
  readonly table?: (() => Promise<readonly ProcessRow[]>) | undefined;
}

export class RunProcessGuard {
  readonly runId: string;
  private readonly tracker: IdentityTracker;
  private readonly table: () => Promise<readonly ProcessRow[]>;
  private finished = false;

  constructor(runId: string = randomUUID(), options: RunProcessGuardOptions = {}) {
    this.runId = runId;
    this.table = options.table ?? readProcessTable;
    this.tracker = new IdentityTracker();
    this.tracker.start(this.table);
  }

  /** Follows one child this run started, by its pid and start time. */
  track(pid: number | undefined): void {
    if (pid === undefined || !Number.isInteger(pid) || pid <= 1) return;
    this.tracker.addRoot(pid);
    void this.tracker.poll(this.table);
  }

  /** The live processes this run can prove it started. */
  async findLeftovers(): Promise<readonly LeftoverProcess[]> {
    this.tracker.tick();
    await this.tracker.poll(this.table);
    const rows = await this.table();
    const carriers = await envCarriers(this.runId);
    const protectedSet = protectedPids(rows);
    const byPid = new Map(rows.map((row) => [row.pid, row]));
    const testFileOf = (pid: number): string | undefined => {
      let at = byPid.get(pid);
      const seen = new Set<number>();
      while (at !== undefined && at.pid > 1 && !seen.has(at.pid)) {
        seen.add(at.pid);
        const carried = carriers.get(at.pid)?.testFile;
        if (carried !== undefined) return carried;
        at = byPid.get(at.ppid);
      }
      return carriers.get(pid)?.testFile;
    };
    const found: LeftoverProcess[] = [];
    for (const row of rows) {
      if (row.pid <= 1 || protectedSet.has(row.pid)) continue;
      const carried = carriers.has(row.pid);
      const tracked = this.tracker.has(row);
      if (!carried && !tracked) continue;
      const testFile = testFileOf(row.pid);
      found.push({
        pid: row.pid,
        startSec: row.startSec,
        command: row.command,
        ...(testFile === undefined ? {} : { testFile }),
      });
    }
    return found.sort((left, right) => left.pid - right.pid);
  }

  /** Ends every process this run can prove it started, and returns them. */
  async reapLeftovers(): Promise<readonly LeftoverProcess[]> {
    const all = new Map<string, LeftoverProcess>();
    for (let round = 0; round < 3; round += 1) {
      const found = await this.findLeftovers();
      if (found.length === 0) break;
      for (const one of found) all.set(`${one.pid}@${one.startSec}`, one);
      for (const one of found) {
        try {
          process.kill(one.pid, "SIGKILL");
        } catch {
          // It ended after the listing.
        }
      }
      const deadline = performance.now() + 2000;
      for (;;) {
        const left = await this.findLeftovers();
        if (left.length === 0) break;
        if (performance.now() >= deadline) break;
        await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 10));
      }
    }
    return [...all.values()].sort((left, right) => left.pid - right.pid);
  }

  finish(): void {
    if (this.finished) return;
    this.finished = true;
    this.tracker.stop();
    this.tracker.finish();
  }
}

function leftoverLine(one: LeftoverProcess): string {
  const where = one.testFile === undefined ? "" : ` in ${one.testFile}`;
  return `check: process still running after the run: ${one.pid} ${one.command}${where}`;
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
  guard?: RunProcessGuard | undefined,
): Promise<number> {
  const child = Bun.spawn(["bash", "-c", command], {
    cwd,
    env: stringEnv(env),
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
  });
  guard?.track(child.pid);
  return await child.exited;
}

export interface ServerSuiteOutcome {
  readonly exitCode: number;
  readonly tests: readonly TestTime[];
}

export type TestStepName = "light" | "heavy" | "serial";

/** One `bun test` step: the files it runs, its worker count and its report. */
export interface TestStep {
  readonly name: TestStepName;
  readonly files: readonly string[];
  readonly parallel: number;
  readonly args: readonly string[];
  readonly reportPath: string;
}

export interface TestStepContext {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Follows the worker process this step starts, so the run's guard owns it. */
  readonly guard?: RunProcessGuard | undefined;
}

export interface TestStepOutcome {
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

async function spawnTestStep(
  step: TestStep,
  context: TestStepContext,
): Promise<TestStepOutcome> {
  const outputPath = step.reportPath.replace(/\.xml$/, ".out");
  const fd = openSync(outputPath, "w");
  let exitCode = 1;
  try {
    const child = Bun.spawn(["bun", ...step.args], {
      cwd: context.cwd,
      env: stringEnv(context.env),
      stdin: "ignore",
      stdout: fd,
      stderr: fd,
    });
    context.guard?.track(child.pid);
    exitCode = await child.exited;
  } finally {
    closeSync(fd);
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
    ...(junitXml === undefined ? {} : { junitXml }),
  };
}

function removeScratch(path: string): void {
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

function leftoverEntries(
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
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly runStep?: TestStepRunner | undefined;
  readonly write?: ((text: string) => void) | undefined;
  readonly writeError?: ((text: string) => void) | undefined;
}

export interface RunTestsOutcome {
  readonly exitCode: number;
  readonly tests: readonly TestTime[];
}

/**
 * Runs the light tests and the heavy tests beside each other in worker
 * processes, then any serial tests alone. Each step's whole output is written
 * in one piece so two steps never interleave line by line. Any failed step
 * fails the run; leftover temporary entries use the old leftover status.
 */
export async function runTests(options: RunTestsOptions): Promise<RunTestsOutcome> {
  const env = options.env;
  const write = options.write ?? ((text: string) => void process.stdout.write(text));
  const writeError =
    options.writeError ?? ((text: string) => void process.stderr.write(text));
  const folderProblem = workingFolderProblem(options.cwd);
  if (folderProblem !== undefined) {
    writeError(`check: ${folderProblem}\n`);
    return { exitCode: 2, tests: [] };
  }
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
  const guard = new RunProcessGuard(runId);
  try {
    const serial = new Set(SERIAL_TEST_FILES);
    const light: string[] = [];
    const heavy: string[] = [];
    const alone: string[] = [];
    for (const file of testFilesIn(options.cwd, "test")) {
      if (isRealAgentTestFile(file)) continue;
      if (serial.has(file)) alone.push(file);
      else if (file.startsWith("test/heavy/")) heavy.push(file);
      else light.push(file);
    }
    const preload = join(import.meta.dir, "test", "per-file-tmpdir.ts");
    const childEnv: Readonly<Record<string, string | undefined>> = {
      ...env,
      TMPDIR: scratch,
      RUN_TESTS_TMPDIR_ROOT: testsRoot,
      [CHECK_RUN_ENV]: runId,
    };
    const context: TestStepContext = { cwd: options.cwd, env: childEnv, guard };
    const run = options.runStep ?? spawnTestStep;
    const lightStep =
      light.length === 0
        ? undefined
        : buildTestStep("light", light, lightParallel, join(reports, "light.xml"), preload);
    const heavyStep =
      heavy.length === 0
        ? undefined
        : buildTestStep("heavy", heavy, heavyParallel, join(reports, "heavy.xml"), preload);
    const [lightOutcome, heavyOutcome] = await Promise.all([
      lightStep === undefined ? Promise.resolve(undefined) : run(lightStep, context),
      heavyStep === undefined ? Promise.resolve(undefined) : run(heavyStep, context),
    ]);
    const tests: TestTime[] = [];
    let exitCode = 0;
    const show = (outcome: TestStepOutcome | undefined): void => {
      if (outcome === undefined) return;
      if (outcome.exitCode !== 0 && exitCode === 0) exitCode = outcome.exitCode;
      if (outcome.junitXml !== undefined) tests.push(...parseJunit(outcome.junitXml));
      if (outcome.output.length > 0) {
        write(outcome.output);
        if (!outcome.output.endsWith("\n")) write("\n");
      }
    };
    show(lightOutcome);
    show(heavyOutcome);
    if (alone.length > 0) {
      const serialStep = buildTestStep(
        "serial",
        alone.sort(),
        1,
        join(reports, "serial.xml"),
        preload,
      );
      const serialOutcome = await run(serialStep, context);
      show(serialOutcome);
    }
    const leftovers = leftoverEntries(scratch, testsRoot);
    if (leftovers.total > 0) {
      for (const line of leftovers.lines) writeError(`${line}\n`);
      exitCode = 70;
    }
    const stillRunning = await guard.reapLeftovers();
    if (stillRunning.length > 0) {
      for (const one of stillRunning) writeError(`${leftoverLine(one)}\n`);
      writeError(
        `check: this run left ${stillRunning.length} ${stillRunning.length === 1 ? "process" : "processes"} alive; stopped them\n`,
      );
      exitCode = LEFTOVER_PROCESS_EXIT;
    }
    return { exitCode, tests };
  } finally {
    await guard.reapLeftovers();
    guard.finish();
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
): Promise<ServerSuiteOutcome> {
  const outcome = await runTests({ cwd, env });
  return { exitCode: outcome.exitCode, tests: outcome.tests };
}

export type ServerSuiteRunner = (
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
) => Promise<ServerSuiteOutcome>;

export interface RunOptions {
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly git?: GitRunner | undefined;
  readonly run?: CommandRunner | undefined;
  readonly serverSuite?: ServerSuiteRunner | undefined;
  readonly phoneNshExists?: boolean | undefined;
  readonly log?: ((line: string) => void) | undefined;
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
  const folderProblem = workingFolderProblem(options.cwd);
  if (folderProblem !== undefined) {
    log(`check: ${folderProblem}`);
    return {
      plan: {
        counts: emptyCounts(),
        parts: [],
        shared: false,
        sharedFiles: [],
        changedFiles: [],
        all: false,
        commands: [],
        skipped: [],
      },
      commandsRun: [],
      exitCode: 2,
      totalMs: performance.now() - started,
    };
  }
  const runId = randomUUID();
  const runEnv: Readonly<Record<string, string | undefined>> = {
    ...env,
    [CHECK_RUN_ENV]: runId,
  };
  const plan = decideCheck(options);
  for (const line of formatPlan(plan)) log(line);
  const run = options.run;
  const guard = new RunProcessGuard(runId);
  const commandsRun: string[] = [];
  let serverTests: readonly TestTime[] | undefined;
  let failedCommand: string | undefined;
  let exitCode = 0;
  try {
    for (const planned of plan.commands) {
      const missing = workingFolderProblem(options.cwd);
      if (missing !== undefined) {
        log(`check: ${missing}`);
        exitCode = 2;
        failedCommand = planned.command;
        break;
      }
      log(`check: $ ${planned.command}`);
      commandsRun.push(planned.command);
      let code: number;
      try {
        if (planned.command === SERVER_COMMAND && (options.serverSuite !== undefined || run === undefined)) {
          const suite = await (options.serverSuite ?? runServerSuite)(options.cwd, runEnv);
          serverTests = suite.tests;
          code = suite.exitCode;
        } else {
          code = await (run ?? runShell)(planned.command, options.cwd, runEnv, guard);
        }
      } catch (error) {
        const after = workingFolderProblem(options.cwd);
        if (after === undefined) throw error;
        log(`check: ${after}`);
        exitCode = 2;
        failedCommand = planned.command;
        break;
      }
      if (code !== 0) {
        exitCode = code;
        failedCommand = planned.command;
        log(`check: failed: ${planned.command} (exit ${code})`);
        break;
      }
    }
    const stillRunning = await guard.reapLeftovers();
    if (stillRunning.length > 0) {
      for (const one of stillRunning) log(leftoverLine(one));
      log(
        `check: this run left ${stillRunning.length} ${stillRunning.length === 1 ? "process" : "processes"} alive; stopped them`,
      );
      exitCode = LEFTOVER_PROCESS_EXIT;
      failedCommand = failedCommand ?? "processes started by this run";
    }
  } finally {
    await guard.reapLeftovers();
    guard.finish();
  }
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
  const result = await runCheck({ cwd, env: process.env });
  process.exitCode = result.exitCode;
}

if (import.meta.main) await main();
