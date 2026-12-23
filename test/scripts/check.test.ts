import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  ALWAYS_COMMANDS,
  CHECK_ALL_ENV,
  CHECK_RUN_ENV,
  CHECK_TEST_FILE_ENV,
  LEFTOVER_PROCESS_EXIT,
  RunProcessGuard,
  DESKTOP_COMMAND,
  DESKTOP_LOGIC_DIRECTORY,
  LINT_APPS_COMMAND,
  LINT_SERVER_COMMAND,
  PARTS,
  PHONE_COMMAND,
  SERVER_COMMAND,
  classifyChanges,
  decideCheck,
  envValue,
  formatPlan,
  formatSlowestTests,
  isSharedPath,
  partOfPath,
  parseJunit,
  planForClassification,
  readChangedFiles,
  runCheck,
  runServerSuite,
  runShell,
  slowestTests,
  type CheckSide,
  type GitRunner,
  type Part,
  type ServerSuiteOutcome,
  type TestTime,
} from "../../scripts/check.ts";
import {
  REAL_TEST_COMMAND,
  REAL_TEST_SKIP_REASON,
} from "../../scripts/test-real.ts";
import { alive, checkedPid, cleanupTempRoots, tempRootSync, waitForFile, waitForGone } from "../support.ts";
import { waitLine } from "../fixtures/wait-line.ts";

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

function makeRepo(
  initialFiles: Record<string, string> = { "src/base.ts": "base\n" },
  branch = "main",
): string {
  const repo = join(tempRootSync(), "repo");
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-q", "-b", branch]);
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

function testLockPath(): string {
  return join(tempRootSync(), "check.lock");
}

function commandsOf(repo: string, env: Record<string, string> = {}): string[] {
  const plan = decideCheck({ cwd: repo, env });
  return plan.commands.map((entry) => entry.command);
}

describe("scripts/check.ts path table", () => {
  test("sorts paths into parts, with unknown paths as server", () => {
    const cases: readonly (readonly [string, Part])[] = [
      ["docs/guide.md", "documents"],
      ["docs/user/index.md", "server"],
      ["docs/guide.txt", "documents"],
      ["docs/sub/notes.rst", "documents"],
      ["README.md", "documents"],
      ["MUTATIONS.md", "documents"],
      ["a/b/c.md", "documents"],
      ["desktop/design/tokens.json", "documents"],
      ["desktop/design/sub/board.html", "documents"],
      ["desktop/design/boards/Main.html", "documents"],
      ["desktop/design/README.md", "documents"],
      ["desktop/design/system/tokens.json", "desktop"],
      ["desktop/design/system/assets/icons/x.svg", "desktop"],
      ["desktop/design/system/README.md", "desktop"],
      ["desktop/app/notes.md", "documents"],
      ["ios/design/boards/Main.html", "documents"],
      ["ios/README.md", "documents"],
      ["LICENSE", "documents"],
      ["LICENSE-MIT", "documents"],
      ["desktop/LICENSE", "documents"],
      ["desktop/src/logic/session.ts", "desktop"],
      ["desktop/app/App.tsx", "desktop"],
      ["ios/app/App.tsx", "phone"],
      ["ios/native/nsh-qr/Cargo.toml", "phone"],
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

  test("a design system change runs the desktop check, while boards and the README stay documents", () => {
    const system = makeRepo();
    branchWith(system, { "desktop/design/system/tokens.json": "{}\n" });
    expect(commandsOf(system)).toEqual([...ALWAYS_COMMANDS, DESKTOP_COMMAND]);
    const board = makeRepo();
    branchWith(board, { "desktop/design/boards/Main.html": "<!doctype html>\n" });
    expect(commandsOf(board)).toEqual([...ALWAYS_COMMANDS]);
  });

  test("names the shared and generated files", () => {
    expect(isSharedPath("src/connection/api.json")).toBe(true);
    expect(isSharedPath("desktop/src/api/operad-api.ts")).toBe(true);
    expect(isSharedPath("desktop/src/api/other.ts")).toBe(true);
    expect(isSharedPath("desktop/test/fixtures.ts")).toBe(true);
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

  test("uses the project's mainBranch setting", () => {
    const repo = makeRepo(
      {
        "src/base.ts": "base\n",
        ".operad/project.json": `${JSON.stringify({ mainBranch: "trunk" })}\n`,
      },
      "trunk",
    );
    branchWith(repo, { "docs/guide.md": "guide\n" });
    const changed = readChangedFiles(repo);
    expect(changed.kind).toBe("changed");
    if (changed.kind !== "changed") return;
    const trunk = git(repo, ["rev-parse", "trunk"]);
    expect(changed.base).toBe(trunk);
    expect(changed.files).toEqual(["docs/guide.md"]);
    const plan = decideCheck({ cwd: repo, env: {} });
    expect(plan.all).toBe(false);
    expect(plan.base).toBe(trunk);
    expect(plan.changedFiles).toEqual(["docs/guide.md"]);
    expect(plan.parts).toEqual(["documents"]);
    expect(plan.commands.map((entry) => entry.command)).toEqual([...ALWAYS_COMMANDS]);
    expect(formatPlan(plan)[0]).toBe(`check: changed files against ${trunk}: 1`);
  });

  test("a failed git diff or git ls-files runs everything with its reason", () => {
    const cwd = tempRootSync();
    const cases: readonly {
      readonly fail: string;
      readonly error: string;
      readonly reason: string;
    }[] = [
      {
        fail: "diff",
        error: "diff failed on purpose",
        reason: "git diff failed: diff failed on purpose",
      },
      {
        fail: "ls-files",
        error: "ls-files failed on purpose",
        reason: "git ls-files failed: ls-files failed on purpose",
      },
    ];
    for (const entry of cases) {
      const gitRunner: GitRunner = (_givenCwd, args) => {
        if (args[0] === "merge-base") return { ok: true, out: "abc123\n", err: "" };
        if (args[0] === entry.fail) {
          return { ok: false, out: "", err: `${entry.error}\n` };
        }
        return { ok: true, out: "", err: "" };
      };
      const plan = decideCheck({ cwd, env: {}, git: gitRunner });
      expect(plan.all).toBe(true);
      expect(plan.allReason).toBe(entry.reason);
      expect(plan.commands.map((item) => item.command)).toEqual([
        ...ALWAYS_COMMANDS,
        SERVER_COMMAND,
        DESKTOP_COMMAND,
        PHONE_COMMAND,
      ]);
    }
  });

  test("the printed plan says why every part command runs when everything is forced", () => {
    const repo = makeRepo();
    branchWith(repo, { "docs/guide.md": "guide\n" });
    const noBase = makeRepo();
    git(noBase, ["checkout", "-q", "--orphan", "orphan"]);
    git(noBase, ["rm", "-rf", "-q", "--ignore-unmatch", "."]);
    commitFile(noBase, "docs/new.md", "new\n");
    const clean = makeRepo();
    const failedGit: GitRunner = (_cwd, args) => {
      if (args[0] === "merge-base") return { ok: true, out: "abc123\n", err: "" };
      if (args[0] === "diff") return { ok: false, out: "", err: "diff broke\n" };
      return { ok: true, out: "", err: "" };
    };
    const cases = [
      {
        plan: decideCheck({
          cwd: repo,
          env: { [CHECK_ALL_ENV]: "1" },
        }),
        reason: `${CHECK_ALL_ENV} is set`,
      },
      {
        plan: decideCheck({ cwd: noBase, env: {} }),
        reason: "no merge base with main",
      },
      {
        plan: decideCheck({ cwd: clean, env: {} }),
        reason: "no changed files against main",
      },
      {
        plan: decideCheck({
          cwd: repo,
          env: {},
          git: failedGit,
        }),
        reason: "git diff failed: diff broke",
      },
    ];
    for (const entry of cases) {
      const plan = entry.plan;
      expect(plan.all).toBe(true);
      const allReason = plan.allReason ?? "";
      expect(allReason).toContain(entry.reason);
      const lines = formatPlan(plan);
      const text = lines.join("\n");
      expect(text).toContain(`check: running all checks: ${allReason}`);
      expect(text).not.toContain("server files changed");
      expect(text).not.toContain("desktop files changed");
      expect(text).not.toContain("phone files changed");
      for (const command of [
        SERVER_COMMAND,
        DESKTOP_COMMAND,
        PHONE_COMMAND,
      ]) {
        const line = lines.find((item) => item.startsWith(`check: run: ${command} (`));
        if (line === undefined) throw new Error(`no run line for ${command}`);
        expect(line).toContain(allReason);
      }
    }
  });

  test("the real shell runner forwards a failed command's exit code and the run stops there", async () => {
    const cwd = tempRootSync();
    expect(await runShell("exit 7", cwd, { PATH: process.env.PATH ?? "" })).toBe(7);
    const repo = makeRepo();
    branchWith(repo, { "docs/guide.md": "guide\n" });
    const bin = join(tempRootSync(), "bin");
    mkdirSync(bin, { recursive: true });
    const fakeBun = join(bin, "bun");
    writeFileSync(fakeBun, "#!/bin/sh\nexit 7\n");
    chmodSync(fakeBun, 0o755);
    const log: string[] = [];
    const result = await runCheck({
      cwd: repo,
      env: { PATH: `${bin}:${process.env.PATH ?? ""}` },
      log: (line) => log.push(line),
    });
    const firstCommand = ALWAYS_COMMANDS[0] ?? "";
    expect(result.exitCode).toBe(7);
    expect(result.failedCommand).toBe(firstCommand);
    expect(result.commandsRun).toEqual([firstCommand]);
    expect(log).toContain(`check: failed: ${firstCommand} (exit 7)`);
    expect(log).not.toContain("check: passed");
  });

  test("the real server-suite runner prints its slowest test and removes its temporary report", async () => {
    const repo = makeRepo();
    branchWith(repo, {
      "src/connection/http.ts": "export const ok = true;\n",
      "test/tiny.test.ts": [
        'import { expect, test } from "bun:test";',
        'test("tiny case", () => {',
        "  expect(1).toBe(1);",
        "});",
        "",
      ].join("\n"),
    });
    const watched = tempRootSync();
    const previousTmpdir = process.env.TMPDIR;
    process.env.TMPDIR = watched;
    try {
      const log: string[] = [];
      const result = await runCheck({
        cwd: repo,
        env: { PATH: process.env.PATH ?? "" },
        run: () => 0,
        serverSuite: runServerSuite,
        log: (line) => log.push(line),
      });
      expect(result.exitCode).toBe(0);
      expect(result.serverTests?.map((entry) => entry.name)).toEqual(["tiny case"]);
      const slowest = log.filter((line) => line.startsWith("check: slowest test: "));
      expect(slowest).toHaveLength(1);
      const slowestLine = slowest[0] ?? "";
      expect(slowestLine).toContain("test/tiny.test.ts");
      expect(slowestLine).toContain("tiny case");
      expect(log.some((line) => line.startsWith("check: total time: "))).toBe(true);
      expect(log.at(-1)).toBe("check: passed");
      expect(readdirSync(watched)).toEqual([]);
    } finally {
      if (previousTmpdir === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previousTmpdir;
    }
  });

  test("the real server-suite runner carries a failed light or heavy step's exit code", async () => {
    for (const failing of ["light", "heavy"] as const) {
      const repo = tempRootSync();
      const writeCase = (file: string, name: string, passes: boolean): void => {
        const path = join(repo, file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(
          path,
          [
            'import { expect, test } from "bun:test";',
            `test(${JSON.stringify(name)}, () => {`,
            `  expect(${passes ? "1" : "2"}).toBe(1);`,
            "});",
            "",
          ].join("\n"),
        );
      };
      writeCase("test/light.test.ts", "light case", failing !== "light");
      writeCase("test/heavy/heavy.test.ts", "heavy case", failing !== "heavy");
      // The fixture's own `(fail) ...` line stays in this test: printed into the
      // real suite's output, the server would take it for a failed test.
      const printed: string[] = [];
      const outcome = await runServerSuite(
        repo,
        { PATH: process.env.PATH ?? "" },
        { write: (text) => void printed.push(text), writeError: () => undefined },
      );
      expect(printed.join("")).toContain(`(fail) ${failing} case`);
      expect(outcome.testsOnly).toBe(true);
      expect(outcome.exitCode).toBe(1);
      expect(outcome.tests.map((entry) => entry.name).sort()).toEqual([
        "heavy case",
        "light case",
      ]);
    }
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
    branchWith(repo, { "ios/app/App.tsx": "// app\n" });
    expect(commandsOf(repo)).toEqual([...ALWAYS_COMMANDS, PHONE_COMMAND]);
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
    const noBasePlan = decideCheck({ cwd: noBase, env: {} });
    expect(noBasePlan.all).toBe(true);
    expect(noBasePlan.allReason).toContain("no merge base");
    expect(noBasePlan.commands.map((entry) => entry.command)).toEqual([
      ...ALWAYS_COMMANDS,
      SERVER_COMMAND,
      DESKTOP_COMMAND,
      PHONE_COMMAND,
    ]);

    const clean = makeRepo();
    const cleanPlan = decideCheck({ cwd: clean, env: {} });
    expect(cleanPlan.all).toBe(true);
    expect(cleanPlan.allReason).toContain("no changed files");

    const notGit = join(tempRootSync(), "not-git");
    mkdirSync(notGit, { recursive: true });
    const failedPlan = decideCheck({ cwd: notGit, env: {} });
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
    });
    expect(plan.all).toBe(true);
    expect(plan.allReason).toContain(CHECK_ALL_ENV);
    const seen = recorder();
    const result = await runCheck({
      cwd: repo,
      env: { [CHECK_ALL_ENV]: "1" },
      run: seen.run,
      lockPath: testLockPath(),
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
      lockPath: testLockPath(),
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

  test("tells Xcode's asset compiler to leave no daemon behind, in every command", async () => {
    const repo = makeRepo();
    branchWith(repo, { "ios/app/nsh.json": "{}\n" });
    const seen: (string | undefined)[] = [];
    await runCheck({
      cwd: repo,
      env: {},
      lockPath: testLockPath(),
      log: () => {},
      run: (_command, _cwd, env) => {
        seen.push(env["IBToolNeverDeque"]);
        return 0;
      },
    });
    expect(seen.length).toBeGreaterThan(ALWAYS_COMMANDS.length);
    expect(seen).toEqual(seen.map(() => "1"));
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

  test("the printed plan leaves real agent tests out and names bun run test:real", () => {
    const repo = makeRepo();
    branchWith(repo, { "src/connection/http.ts": "export const ok = true;\n" });
    const skipLine = `check: skip: ${REAL_TEST_COMMAND} (${REAL_TEST_SKIP_REASON})`;
    const server = decideCheck({ cwd: repo, env: {} });
    expect(server.commands.map((entry) => entry.command)).toEqual([
      ...ALWAYS_COMMANDS,
      SERVER_COMMAND,
    ]);
    expect(server.commands.map((entry) => entry.command)).not.toContain(REAL_TEST_COMMAND);
    expect(formatPlan(server)).toContain(skipLine);
    const forced = decideCheck({
      cwd: repo,
      env: { [CHECK_ALL_ENV]: "1" },
    });
    expect(forced.all).toBe(true);
    expect(forced.commands.map((entry) => entry.command)).not.toContain(REAL_TEST_COMMAND);
    expect(formatPlan(forced)).toContain(skipLine);
  });
});

describe("the desktop logic step in the plan", () => {
  const rows: readonly {
    readonly name: string;
    readonly files: readonly string[];
    readonly side?: CheckSide | undefined;
    readonly commands: readonly string[];
    readonly runs: boolean;
  }[] = [
    {
      name: "server only",
      files: ["src/connection/http.ts"],
      commands: [...ALWAYS_COMMANDS, SERVER_COMMAND],
      runs: true,
    },
    {
      name: "server part",
      files: ["src/connection/http.ts"],
      side: "server",
      commands: [
        ...ALWAYS_COMMANDS.slice(0, 2),
        LINT_SERVER_COMMAND,
        SERVER_COMMAND,
      ],
      runs: true,
    },
    {
      name: "apps part",
      files: ["src/connection/http.ts"],
      side: "apps",
      commands: [
        ...ALWAYS_COMMANDS.slice(0, 1),
        LINT_APPS_COMMAND,
        SERVER_COMMAND,
      ],
      runs: false,
    },
    {
      name: "desktop change",
      files: ["desktop/app/App.tsx"],
      commands: [...ALWAYS_COMMANDS, DESKTOP_COMMAND],
      runs: false,
    },
    {
      name: "shared file",
      files: ["src/connection/api.json"],
      commands: [
        ...ALWAYS_COMMANDS,
        SERVER_COMMAND,
        DESKTOP_COMMAND,
        PHONE_COMMAND,
      ],
      runs: false,
    },
    {
      name: "documents only",
      files: ["docs/guide.md"],
      commands: [...ALWAYS_COMMANDS],
      runs: false,
    },
  ];
  for (const row of rows) {
    test(row.name, () => {
      const plan = planForClassification(classifyChanges(row.files), {
        ...(row.side === undefined ? {} : { side: row.side }),
      });
      expect(plan.desktopLogic.directory).toBe(DESKTOP_LOGIC_DIRECTORY);
      expect(plan.desktopLogic.runs).toBe(row.runs);
      expect(plan.commands.map((entry) => entry.command)).toEqual([...row.commands]);
    });
  }

  test("the server suite is told to run it only when verify-desktop does not cover it", async () => {
    for (const row of [
      { files: { "src/connection/http.ts": "export const ok = true;\n" }, runs: true },
      { files: { "src/connection/api.json": "{}\n" }, runs: false },
    ]) {
      const repo = makeRepo();
      branchWith(repo, row.files);
      let told: boolean | undefined;
      const result = await runCheck({
        cwd: repo,
        env: {},
        lockPath: testLockPath(),
        log: () => undefined,
        run: () => 0,
        serverSuite: async (_cwd, _env, output): Promise<ServerSuiteOutcome> => {
          told = output?.desktopLogic;
          return { exitCode: 0, tests: [], testsOnly: true };
        },
      });
      expect(result.exitCode).toBe(0);
      expect(told).toBe(row.runs);
    }
  });
});

describe("scripts/check.ts working folder", () => {
  test("a missing working folder ends with one line and runs nothing", async () => {
    const missing = join(tempRootSync(), "missing");
    const ran: string[] = [];
    const log: string[] = [];
    const result = await runCheck({
      cwd: missing,
      env: {},
      run: (command) => {
        ran.push(command);
        return 0;
      },
      log: (line) => log.push(line),
    });
    expect(result.exitCode).toBe(2);
    expect(ran).toEqual([]);
    expect(log).toEqual([`check: the working folder does not exist: ${missing}`]);
  });

  test("a real check started in a folder deleted before main runs ends with one line and exit 2", async () => {
    const scratch = tempRootSync();
    const cwd = join(scratch, "cwd");
    mkdirSync(cwd, { recursive: true });
    const started = join(scratch, "started");
    const release = join(scratch, "release");
    const preload = join(scratch, "preload.ts");
    writeFileSync(
      preload,
      [
        'import { existsSync, writeFileSync } from "node:fs";',
        `import { waitingEnded } from ${JSON.stringify(join(import.meta.dir, "..", "fixtures", "waiting.ts"))};`,
        `import { waitForChange } from ${JSON.stringify(join(import.meta.dir, "..", "..", "src", "platform", "index.ts"))};`,
        `writeFileSync(${JSON.stringify(started)}, "ready\\n");`,
        `while (!existsSync(${JSON.stringify(release)})) {`,
        `  if (waitingEnded(${JSON.stringify(release)})) process.exit(0);`,
        `  await waitForChange(${JSON.stringify(scratch)}, "release", 100);`,
        "}",
        "",
      ].join("\n"),
    );
    const script = join(import.meta.dir, "..", "..", "scripts", "check.ts");
    const child = Bun.spawn([process.execPath, "--preload", preload, script], {
      cwd,
      env: { ...process.env },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const pid = checkedPid(child.pid, "the check child pid");
    try {
      await waitForFile(started);
      rmSync(cwd, { recursive: true, force: true });
      writeFileSync(release, "go\n");
      const [out, err, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      const lines = `${out}${err}`
        .split("\n")
        .map((line) => line.trimEnd())
        .filter((line) => line.length > 0);
      expect(code).toBe(2);
      expect(lines).toHaveLength(1);
      expect(lines.filter((line) => line.startsWith("check: the working folder "))).toHaveLength(1);
      expect(lines[0]).toStartWith("check: the working folder ");
      await waitForGone(pid);
    } finally {
      if (child.exitCode === null) {
        child.kill("SIGKILL");
        await child.exited;
      }
    }
  });

  test("a real check whose folder is deleted during the last command ends with one line and exit 2", async () => {
    const repo = makeRepo();
    branchWith(repo, { "docs/guide.md": "guide\n" });
    const scratch = tempRootSync();
    const bin = join(scratch, "bin");
    mkdirSync(bin, { recursive: true });
    const started = join(scratch, "started");
    const release = join(scratch, "release");
    writeFileSync(join(bin, "bunx"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, "bunx"), 0o755);
    writeFileSync(
      join(bin, "bun"),
      [
        "#!/bin/sh",
        'if [ "$1" = "run" ] && [ "$2" = "lint" ]; then',
        `  printf started > '${started}'`,
        `  ${waitLine(release)}`,
        "  exit 7",
        "fi",
        "exit 0",
        "",
      ].join("\n"),
    );
    chmodSync(join(bin, "bun"), 0o755);
    const script = join(import.meta.dir, "..", "..", "scripts", "check.ts");
    const child = Bun.spawn([process.execPath, script], {
      cwd: repo,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const pid = checkedPid(child.pid, "the check child pid");
    try {
      await waitForFile(started);
      rmSync(repo, { recursive: true, force: true });
      writeFileSync(release, "go\n");
      const [out, err, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      const lines = `${out}${err}`
        .split("\n")
        .map((line) => line.trimEnd())
        .filter((line) => line.length > 0);
      expect(code).toBe(2);
      expect(lines.filter((line) => line.startsWith("check: the working folder "))).toHaveLength(1);
      expect(lines.at(-1)).toBe(`check: the working folder does not exist: ${repo}`);
      expect(lines.join("\n")).not.toContain("check: failed: bun run lint (exit 7)");
      expect(lines.join("\n")).not.toContain("ENOENT");
      expect(lines.join("\n")).not.toContain("    at ");
      await waitForGone(pid);
    } finally {
      if (child.exitCode === null) {
        child.kill("SIGKILL");
        await child.exited;
      }
    }
  });
});

  test("a real check whose folder is deleted during the server suite ends with one line and exit 2", async () => {
    const repo = makeRepo();
    branchWith(repo, {
      "src/connection/http.ts": "export const ok = true;\n",
      "test/tiny.test.ts": "",
    });
    const scratch = tempRootSync();
    const bin = join(scratch, "bin");
    mkdirSync(bin, { recursive: true });
    const started = join(scratch, "started");
    const release = join(scratch, "release");
    writeFileSync(join(bin, "bunx"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, "bunx"), 0o755);
    writeFileSync(
      join(bin, "bun"),
      [
        "#!/bin/sh",
        'if [ "$1" = "test" ]; then',
        `  printf started > '${started}'`,
        `  ${waitLine(release)}`,
        "  exit 0",
        "fi",
        "exit 0",
        "",
      ].join("\n"),
    );
    chmodSync(join(bin, "bun"), 0o755);
    const script = join(import.meta.dir, "..", "..", "scripts", "check.ts");
    const child = Bun.spawn([process.execPath, script], {
      cwd: repo,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const pid = checkedPid(child.pid, "the check child pid");
    try {
      await waitForFile(started);
      rmSync(repo, { recursive: true, force: true });
      writeFileSync(release, "go\n");
      const [out, err, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      const lines = `${out}${err}`
        .split("\n")
        .map((line) => line.trimEnd())
        .filter((line) => line.length > 0);
      expect(code).toBe(2);
      expect(lines.filter((line) => line.startsWith("check: the working folder "))).toHaveLength(1);
      expect(lines.at(-1)).toBe(`check: the working folder does not exist: ${repo}`);
      await waitForGone(pid);
    } finally {
      if (child.exitCode === null) {
        child.kill("SIGKILL");
        await child.exited;
      }
    }
  });

describe("the run's leftover processes", () => {
  function waiter(marker: string, env: Record<string, string>): ReturnType<typeof Bun.spawn> {
    return Bun.spawn(
      [
        process.execPath,
        "-e",
        `require("node:fs").writeFileSync(${JSON.stringify(marker)}, String(process.pid)); setInterval(() => undefined, 1000);`,
      ],
      {
        env: { ...process.env, ...env },
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      },
    );
  }

  test("reports only processes that carry this run's token and leaves them alive", async () => {
    const root = tempRootSync();
    const guard = new RunProcessGuard();
    const ownMarker = join(root, "own");
    const otherMarker = join(root, "other");
    const plainMarker = join(root, "plain");
    const own = waiter(ownMarker, {
      [CHECK_RUN_ENV]: guard.runId,
      [CHECK_TEST_FILE_ENV]: "test/scripts/check.test.ts",
    });
    const other = waiter(otherMarker, { [CHECK_RUN_ENV]: "another-run" });
    const plain = waiter(plainMarker, {});
    const ownPid = checkedPid(own.pid, "the own child pid");
    const otherPid = checkedPid(other.pid, "the other run child pid");
    const plainPid = checkedPid(plain.pid, "the plain child pid");
    try {
      await Promise.all([
        waitForFile(ownMarker),
        waitForFile(otherMarker),
        waitForFile(plainMarker),
      ]);
      const found = await guard.findLeftovers();
      expect(found.map((one) => one.pid)).toEqual([ownPid]);
      expect(found[0]?.command).toContain("setInterval");
      expect(found[0]?.testFile).toBe("test/scripts/check.test.ts");
      expect(alive(ownPid)).toBe(true);
      expect(alive(otherPid)).toBe(true);
      expect(alive(plainPid)).toBe(true);
    } finally {
      for (const child of [own, other, plain]) {
        if (child.exitCode === null) {
          child.kill("SIGKILL");
          await child.exited;
        }
      }
    }
  });

  test("reads a NUL-separated environment and finds a real token-carrying child", async () => {
    const root = tempRootSync();
    const guard = new RunProcessGuard();
    const marker = join(root, "child");
    const child = waiter(marker, {
      [CHECK_RUN_ENV]: guard.runId,
      [CHECK_TEST_FILE_ENV]: "test/scripts/check.test.ts",
      AFTER_TOKEN: "after",
    });
    const pid = checkedPid(child.pid, "the child pid");
    try {
      const environ = [
        "OTHER=1",
        `${CHECK_RUN_ENV}=${guard.runId}`,
        `${CHECK_TEST_FILE_ENV}=test/scripts/check.test.ts`,
        "AFTER_TOKEN=after",
      ].join("\0");
      expect(envValue(environ, CHECK_RUN_ENV)).toBe(guard.runId);
      expect(envValue(environ, CHECK_TEST_FILE_ENV)).toBe("test/scripts/check.test.ts");
      await waitForFile(marker);
      const found = await guard.findLeftovers();
      expect(found.map((one) => one.pid)).toContain(pid);
      expect(found.find((one) => one.pid === pid)?.testFile).toBe("test/scripts/check.test.ts");
    } finally {
      if (child.exitCode === null) {
        child.kill("SIGKILL");
        await child.exited;
      }
    }
  });

  test("runCheck reports and fails on a leftover process from its command", async () => {
    const repo = makeRepo();
    branchWith(repo, { "docs/guide.md": "guide\n" });
    const root = tempRootSync();
    const marker = join(root, "child");
    const log: string[] = [];
    let child: ReturnType<typeof Bun.spawn> | undefined;
    let childPid: number | undefined;
    try {
      const result = await runCheck({
        cwd: repo,
        env: { [CHECK_TEST_FILE_ENV]: "test/scripts/check.test.ts" },
        log: (line) => log.push(line),
        run: async (command, _cwd, env) => {
          if (command === ALWAYS_COMMANDS[0] && child === undefined) {
            child = waiter(marker, {
              ...env,
              ...(env[CHECK_RUN_ENV] === undefined ? {} : { [CHECK_RUN_ENV]: env[CHECK_RUN_ENV] }),
              [CHECK_TEST_FILE_ENV]: "test/scripts/check.test.ts",
            });
            childPid = checkedPid(child.pid, "the leftover child pid");
            await waitForFile(marker);
          }
          return 0;
        },
      });
      expect(result.exitCode).toBe(LEFTOVER_PROCESS_EXIT);
      const text = log.join("\n");
      expect(text).toContain(`check: process still running after the run: ${childPid} `);
      expect(text).toContain("setInterval");
      expect(text).toContain("test/scripts/check.test.ts");
      expect(text).toContain("check: this run left 1 process alive");
      expect(childPid !== undefined && alive(childPid)).toBe(true);
    } finally {
      if (child !== undefined && child.exitCode === null) {
        child.kill("SIGKILL");
        await child.exited;
      }
    }
  });
});
