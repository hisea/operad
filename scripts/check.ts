/**
 * scripts/check.ts: the project's check. It finds the files changed against
 * the main branch, sorts them into the parts this repository has, prints what
 * it will run and skip, then runs those checks. Set OPERAD_CHECK_ALL=1 to run
 * everything.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
    `server files changed${sharedNote}`,
    "no server files changed",
  );
  const desktopReason =
    classification.counts.desktop > 0
      ? "desktop files changed"
      : "shared or generated files changed";
  addOrSkip("desktop", DESKTOP_COMMAND, desktopReason, "no desktop files changed");
  const phoneReason =
    classification.counts.phone > 0
      ? "phone files changed"
      : "shared or generated files changed";
  addOrSkip("phone", PHONE_COMMAND, phoneReason, "no phone files changed");
  const nshExists = options.phoneNshExists ?? false;
  if (selected.has("phone") && nshExists) {
    commands.push({
      command: PHONE_NSH_COMMAND,
      reason: "phone files changed and the nsh phone check script is present",
    });
  } else {
    skipped.push({
      command: PHONE_NSH_COMMAND,
      reason: selected.has("phone")
        ? "scripts/verify-ios-nsh.sh is not present"
        : "no phone files changed",
    });
  }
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
    env: stringEnv(env),
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
  });
  return await child.exited;
}

export interface ServerSuiteOutcome {
  readonly exitCode: number;
  readonly tests: readonly TestTime[];
}

/**
 * Runs the server test suite and returns its result and test times. This is
 * the one place where `bun test` is called, so the steps it runs can change
 * here without touching the rest of the check.
 */
export async function runServerSuite(
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<ServerSuiteOutcome> {
  const directory = mkdtempSync(join(tmpdir(), "operad-check-"));
  const report = join(directory, "server-tests.xml");
  try {
    const child = Bun.spawn(
      [
        "bun",
        "test",
        "--timeout",
        "30000",
        "--reporter=junit",
        `--reporter-outfile=${report}`,
      ],
      {
        cwd,
        env: stringEnv(env),
        stdin: "ignore",
        stdout: "inherit",
        stderr: "inherit",
      },
    );
    const exitCode = await child.exited;
    let tests: TestTime[] = [];
    try {
      tests = parseJunit(readFileSync(report, "utf8"));
    } catch {
      // A run stopped before writing its report still reports its result.
    }
    return { exitCode, tests };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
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
  const plan = decideCheck(options);
  const log = options.log ?? ((line: string) => {
    console.log(line);
  });
  for (const line of formatPlan(plan)) log(line);
  const run = options.run;
  const commandsRun: string[] = [];
  let serverTests: readonly TestTime[] | undefined;
  let failedCommand: string | undefined;
  let exitCode = 0;
  for (const planned of plan.commands) {
    log(`check: $ ${planned.command}`);
    commandsRun.push(planned.command);
    let code: number;
    if (planned.command === SERVER_COMMAND && (options.serverSuite !== undefined || run === undefined)) {
      const suite = await (options.serverSuite ?? runServerSuite)(options.cwd, env);
      serverTests = suite.tests;
      code = suite.exitCode;
    } else {
      code = await (run ?? runShell)(planned.command, options.cwd, env);
    }
    if (code !== 0) {
      exitCode = code;
      failedCommand = planned.command;
      log(`check: failed: ${planned.command} (exit ${code})`);
      break;
    }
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
  const result = await runCheck({ cwd: process.cwd(), env: process.env });
  process.exitCode = result.exitCode;
}

if (import.meta.main) await main();
