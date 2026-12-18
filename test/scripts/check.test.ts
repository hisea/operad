import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  ALWAYS_COMMANDS,
  CHECK_ALL_ENV,
  DESKTOP_COMMAND,
  PARTS,
  PHONE_COMMAND,
  PHONE_NSH_COMMAND,
  SERVER_COMMAND,
  classifyChanges,
  decideCheck,
  formatSlowestTests,
  isSharedPath,
  partOfPath,
  parseJunit,
  readChangedFiles,
  runCheck,
  slowestTests,
  type Part,
  type ServerSuiteOutcome,
  type TestTime,
} from "../../scripts/check.ts";
import { cleanupTempRoots, tempRootSync } from "../support.ts";

afterAll(cleanupTempRoots);

function git(cwd: string, args: readonly string[]): string {
  const result = Bun.spawnSync({
    cmd: ["git", "-C", cwd, ...args],
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  }
  return result.stdout.toString().trim();
}

function makeRepo(initialFiles: Record<string, string> = { "src/base.ts": "base\n" }): string {
  const repo = join(tempRootSync(), "repo");
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.name", "test"]);
  git(repo, ["config", "user.email", "test@example.com"]);
  for (const [file, text] of Object.entries(initialFiles)) {
    const path = join(repo, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    git(repo, ["add", file]);
  }
  git(repo, ["commit", "-qm", "start"]);
  return repo;
}

function commitFile(repo: string, file: string, text: string, message = "change"): void {
  const path = join(repo, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  git(repo, ["add", file]);
  git(repo, ["commit", "-qm", message]);
}

function branchWith(repo: string, files: Record<string, string>): void {
  git(repo, ["checkout", "-q", "-b", "work"]);
  for (const [file, text] of Object.entries(files)) {
    commitFile(repo, file, text);
  }
}

function recorder(): {
  readonly commands: string[];
  readonly run: (command: string) => number;
} {
  const commands: string[] = [];
  return {
    commands,
    run: (command: string) => {
      commands.push(command);
      return 0;
    },
  };
}

function commandsOf(repo: string, env: Record<string, string> = {}, phoneNshExists = false): string[] {
  const plan = decideCheck({ cwd: repo, env, phoneNshExists });
  return plan.commands.map((entry) => entry.command);
}

describe("scripts/check.ts path table", () => {
  test("sorts paths into parts, with unknown paths as server", () => {
    const cases: readonly (readonly [string, Part])[] = [
      ["docs/guide.md", "documents"],
      ["docs/guide.txt", "documents"],
      ["docs/sub/notes.rst", "documents"],
      ["README.md", "documents"],
      ["MUTATIONS.md", "documents"],
      ["a/b/c.md", "documents"],
      ["desktop/design/tokens.json", "documents"],
      ["desktop/design/sub/board.html", "documents"],
      ["desktop/app/notes.md", "documents"],
      ["ios/design/boards/Main.html", "documents"],
      ["ios/README.md", "documents"],
      ["LICENSE", "documents"],
      ["LICENSE-MIT", "documents"],
      ["desktop/LICENSE", "documents"],
      ["desktop/src/logic/session.ts", "desktop"],
      ["desktop/app/App.tsx", "desktop"],
      ["ios/Operad/App.swift", "phone"],
      ["ios/project.yml", "phone"],
      ["src/connection/http.ts", "server"],
      ["package.json", "server"],
      ["bun.lock", "server"],
      ["tsconfig.json", "server"],
      ["tsconfig.base.json", "server"],
      [".oxlintrc.json", "server"],
      ["bunfig.toml", "server"],
      ["scripts/verify.sh", "server"],
      [".operad/project.json", "server"],
      ["test/scripts/check.test.ts", "server"],
      ["bin/operad.ts", "server"],
      ["unknown/path.bin", "server"],
    ];
    for (const [path, part] of cases) {
      expect({ path, part: partOfPath(path) }).toEqual({ path, part });
    }
  });

  test("names the shared and generated files", () => {
    expect(isSharedPath("src/connection/api.json")).toBe(true);
    expect(isSharedPath("desktop/src/api/operad-api.ts")).toBe(true);
    expect(isSharedPath("desktop/src/api/other.ts")).toBe(true);
    expect(isSharedPath("ios/Operad/API/OperadAPI.swift")).toBe(true);
    expect(isSharedPath("desktop/src/logic/session.ts")).toBe(false);
    expect(isSharedPath("src/connection/http.ts")).toBe(false);
  });
});

describe("scripts/check.ts changed files", () => {
  test("a rename across parts counts both the old and the new path", () => {
    const repo = makeRepo({ "docs/guide.txt": "guide\n" });
    git(repo, ["checkout", "-q", "-b", "work"]);
    mkdirSync(join(repo, "desktop"), { recursive: true });
    git(repo, ["mv", "docs/guide.txt", "desktop/guide.txt"]);
    git(repo, ["commit", "-qm", "move the guide"]);
    const changed = readChangedFiles(repo);
    expect(changed.kind).toBe("changed");
    if (changed.kind !== "changed") return;
    expect(changed.files).toContain("docs/guide.txt");
    expect(changed.files).toContain("desktop/guide.txt");
    const classification = classifyChanges(changed.files);
    expect(classification.counts.documents).toBe(1);
    expect(classification.counts.desktop).toBe(1);
    expect(commandsOf(repo)).toContain(DESKTOP_COMMAND);
    expect(commandsOf(repo)).not.toContain(SERVER_COMMAND);
  });

  test("untracked and uncommitted files count", () => {
    const repo = makeRepo();
    git(repo, ["checkout", "-q", "-b", "work"]);
    writeFileSync(join(repo, "src/base.ts"), "uncommitted server change\n");
    const untracked = join(repo, "desktop", "new.ts");
    mkdirSync(dirname(untracked), { recursive: true });
    writeFileSync(untracked, "untracked desktop file\n");
    const changed = readChangedFiles(repo);
    expect(changed.kind).toBe("changed");
    if (changed.kind !== "changed") return;
    expect(changed.files).toContain("src/base.ts");
    expect(changed.files).toContain("desktop/new.ts");
    const classification = classifyChanges(changed.files);
    expect(classification.parts).toEqual(["desktop", "server"]);
    expect(commandsOf(repo)).toContain(SERVER_COMMAND);
    expect(commandsOf(repo)).toContain(DESKTOP_COMMAND);
  });

  test("a docs-only change runs no suite", async () => {
    const repo = makeRepo();
    branchWith(repo, { "docs/guide.md": "guide\n" });
    const seen = recorder();
    const log: string[] = [];
    const result = await runCheck({
      cwd: repo,
      env: {},
      phoneNshExists: false,
      run: seen.run,
      log: (line) => log.push(line),
    });
    expect(result.exitCode).toBe(0);
    expect(seen.commands).toEqual([...ALWAYS_COMMANDS]);
    expect(seen.commands).not.toContain(SERVER_COMMAND);
    expect(seen.commands).not.toContain(DESKTOP_COMMAND);
    expect(seen.commands).not.toContain(PHONE_COMMAND);
    expect(result.plan.parts).toEqual(["documents"]);
    expect(result.plan.counts.documents).toBe(1);
    expect(log.join("\n")).toContain("check: skip: bun test --timeout 30000");
  });

  test("a desktop-only change runs the desktop check and not the server suite", () => {
    const repo = makeRepo();
    branchWith(repo, { "desktop/src/logic/session.ts": "export const ok = true;\n" });
    const commands = commandsOf(repo);
    expect(commands).toEqual([...ALWAYS_COMMANDS, DESKTOP_COMMAND]);
    expect(commands).not.toContain(SERVER_COMMAND);
    expect(commands).not.toContain(PHONE_COMMAND);
  });

  test("every run installs, type-checks and lints", () => {
    const repo = makeRepo();
    branchWith(repo, { "docs/guide.md": "guide\n" });
    expect(commandsOf(repo)).toEqual([
      "bun install --frozen-lockfile",
      "bunx tsc -b",
      "bun run lint",
    ]);
  });

  test("a phone-only change runs the phone check", () => {
    const repo = makeRepo();
    branchWith(repo, { "ios/Operad/App.swift": "// app\n" });
    expect(commandsOf(repo, {}, false)).toEqual([...ALWAYS_COMMANDS, PHONE_COMMAND]);
  });

  test("the nsh phone check script runs when present", () => {
    const repo = makeRepo();
    branchWith(repo, { "ios/Operad/App.swift": "// app\n" });
    expect(commandsOf(repo, {}, true)).toEqual([
      ...ALWAYS_COMMANDS,
      PHONE_COMMAND,
      PHONE_NSH_COMMAND,
    ]);
  });

  test("a change under src runs the whole server check", () => {
    const repo = makeRepo();
    branchWith(repo, { "src/connection/http.ts": "export const ok = true;\n" });
    const commands = commandsOf(repo);
    expect(commands).toEqual([...ALWAYS_COMMANDS, SERVER_COMMAND]);
  });

  test("a change to the HTTP description runs server, desktop and phone", () => {
    const repo = makeRepo();
    branchWith(repo, { "src/connection/api.json": "{}\n" });
    const commands = commandsOf(repo);
    expect(commands).toEqual([
      ...ALWAYS_COMMANDS,
      SERVER_COMMAND,
      DESKTOP_COMMAND,
      PHONE_COMMAND,
    ]);
    expect(PARTS).toEqual(["documents", "desktop", "phone", "server"]);
  });

  test("a shared desktop client change runs desktop and phone, not the server suite", () => {
    const repo = makeRepo();
    branchWith(repo, { "desktop/src/api/operad-api.ts": "// generated\n" });
    const commands = commandsOf(repo);
    expect(commands).toEqual([...ALWAYS_COMMANDS, DESKTOP_COMMAND, PHONE_COMMAND]);
  });

  test("no merge base, an empty difference and a git failure run everything", () => {
    const noBase = makeRepo();
    git(noBase, ["checkout", "-q", "--orphan", "orphan"]);
    git(noBase, ["rm", "-rf", "-q", "--ignore-unmatch", "."]);
    commitFile(noBase, "docs/new.md", "new\n");
    const noBasePlan = decideCheck({ cwd: noBase, env: {}, phoneNshExists: false });
    expect(noBasePlan.all).toBe(true);
    expect(noBasePlan.allReason).toContain("no merge base");
    expect(noBasePlan.commands.map((entry) => entry.command)).toEqual([
      ...ALWAYS_COMMANDS,
      SERVER_COMMAND,
      DESKTOP_COMMAND,
      PHONE_COMMAND,
    ]);

    const clean = makeRepo();
    const cleanPlan = decideCheck({ cwd: clean, env: {}, phoneNshExists: false });
    expect(cleanPlan.all).toBe(true);
    expect(cleanPlan.allReason).toContain("no changed files");

    const notGit = join(tempRootSync(), "not-git");
    mkdirSync(notGit, { recursive: true });
    const failedPlan = decideCheck({ cwd: notGit, env: {}, phoneNshExists: false });
    expect(failedPlan.all).toBe(true);
    expect(failedPlan.commands.map((entry) => entry.command)).toEqual([
      ...ALWAYS_COMMANDS,
      SERVER_COMMAND,
      DESKTOP_COMMAND,
      PHONE_COMMAND,
    ]);
  });

  test("the override variable runs everything", async () => {
    const repo = makeRepo();
    branchWith(repo, { "docs/guide.md": "guide\n" });
    const plan = decideCheck({
      cwd: repo,
      env: { [CHECK_ALL_ENV]: "1" },
      phoneNshExists: false,
    });
    expect(plan.all).toBe(true);
    expect(plan.allReason).toContain(CHECK_ALL_ENV);
    const seen = recorder();
    const result = await runCheck({
      cwd: repo,
      env: { [CHECK_ALL_ENV]: "1" },
      phoneNshExists: false,
      run: seen.run,
      log: () => undefined,
    });
    expect(result.commandsRun).toEqual([
      ...ALWAYS_COMMANDS,
      SERVER_COMMAND,
      DESKTOP_COMMAND,
      PHONE_COMMAND,
    ]);
    expect(seen.commands).toEqual([...result.commandsRun]);
  });

  test("prints the parts, counts and what it will run and skip before running", async () => {
    const repo = makeRepo();
    branchWith(repo, { "docs/guide.md": "guide\n", "desktop/app/App.tsx": "// app\n" });
    const log: string[] = [];
    const events: string[] = [];
    await runCheck({
      cwd: repo,
      env: {},
      phoneNshExists: false,
      log: (line) => log.push(line),
      run: (command) => {
        events.push(command);
        return 0;
      },
    });
    const firstCommand = log.findIndex((line) => line.startsWith("check: $ "));
    expect(firstCommand).toBeGreaterThan(0);
    const header = log.slice(0, firstCommand).join("\n");
    expect(header).toContain("documents 1");
    expect(header).toContain("desktop 1");
    expect(header).toContain("phone 0");
    expect(header).toContain("server 0");
    expect(header).toContain("parts found: documents, desktop");
    expect(header).toContain(`check: run: ${ALWAYS_COMMANDS[0]}`);
    expect(header).toContain(`check: skip: ${SERVER_COMMAND}`);
    expect(events).toEqual([...ALWAYS_COMMANDS, DESKTOP_COMMAND]);
  });

  test("stops at the first failed command and does not report a pass", async () => {
    const repo = makeRepo();
    branchWith(repo, { "src/connection/http.ts": "export const ok = true;\n" });
    const ran: string[] = [];
    const log: string[] = [];
    const failed = ALWAYS_COMMANDS[1] ?? "";
    const result = await runCheck({
      cwd: repo,
      env: {},
      phoneNshExists: false,
      log: (line) => log.push(line),
      run: (command) => {
        ran.push(command);
        return command === failed ? 7 : 0;
      },
    });
    expect(result.exitCode).toBe(7);
    expect(result.failedCommand).toBe(failed);
    expect(ran).toEqual(ALWAYS_COMMANDS.slice(0, 2));
    expect(result.commandsRun).toEqual(ran);
    expect(log).toContain(`check: failed: ${failed} (exit 7)`);
    expect(log).not.toContain("check: passed");
  });

  test("prints the ten slowest server tests and the total time at the end", async () => {
    const repo = makeRepo();
    branchWith(repo, { "src/connection/http.ts": "export const ok = true;\n" });
    const tests: TestTime[] = Array.from({ length: 12 }, (_, index) => ({
      file: `test/${index}.test.ts`,
      name: `test ${index}`,
      seconds: index + 0.5,
    }));
    const log: string[] = [];
    const serverSuite = async (): Promise<ServerSuiteOutcome> => ({
      exitCode: 0,
      tests,
    });
    const result = await runCheck({
      cwd: repo,
      env: {},
      phoneNshExists: false,
      run: () => 0,
      serverSuite,
      log: (line) => log.push(line),
    });
    expect(result.exitCode).toBe(0);
    expect(result.serverTests).toEqual(tests);
    const slowest = log.filter((line) => line.startsWith("check: slowest test: "));
    expect(slowest).toHaveLength(10);
    expect(slowest[0]).toContain("11.50s");
    expect(slowest[0]).toContain("test/11.test.ts");
    expect(slowest[9]).toContain("2.50s");
    expect(log.some((line) => line.startsWith("check: total time: "))).toBe(true);
    expect(log.at(-1)).toBe("check: passed");
  });

  test("parses junit reports and picks the slowest", () => {
    const xml = [
      '<testsuites name="bun test" tests="2">',
      '  <testsuite name="a.test.ts" file="a.test.ts">',
      '    <testcase name="fast" classname="group" time="0.01" file="a.test.ts" />',
      '    <testcase name="slow &amp; longer" classname="" time="2.5" file="a.test.ts" />',
      "  </testsuite>",
      "</testsuites>",
    ].join("\n");
    const parsed = parseJunit(xml);
    expect(parsed).toEqual([
      { file: "a.test.ts", name: "group > fast", seconds: 0.01 },
      { file: "a.test.ts", name: "slow & longer", seconds: 2.5 },
    ]);
    expect(slowestTests(parsed, 1)).toEqual([
      { file: "a.test.ts", name: "slow & longer", seconds: 2.5 },
    ]);
    expect(formatSlowestTests(parsed)).toEqual([
      "check: slowest test: 2.50s a.test.ts slow & longer",
      "check: slowest test: 0.01s a.test.ts group > fast",
    ]);
  });
});
