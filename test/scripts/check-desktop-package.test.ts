import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import {
  ALWAYS_COMMANDS,
  CHECK_ALL_ENV,
  DESKTOP_PACKAGE_COMMAND,
  DESKTOP_PACKAGE_INPUTS,
  DESKTOP_PACKAGE_TEST_FILE,
  LINT_APPS_COMMAND,
  LINT_SERVER_COMMAND,
  REQUIRE_TOOLS_FLAG,
  SERVER_COMMAND,
  classifyChanges,
  decideCheck,
  formatPlan,
  isDesktopPackageInput,
  planForClassification,
  runCheck,
  runTests,
  type DecideOptions,
  type GitRunner,
  type ServerSuiteOutcome,
  type TestStep,
  type TestStepRunner,
} from "../../scripts/check.ts";
import { cleanupTempRoots, tempRoot, tempRootSync } from "../support.ts";

afterAll(cleanupTempRoots);

const ROOT = join(import.meta.dir, "..", "..");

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

function makeRepo(): string {
  const repo = join(tempRootSync(), "repo");
  mkdirSync(join(repo, "src"), { recursive: true });
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.name", "test"]);
  git(repo, ["config", "user.email", "test@example.com"]);
  writeFileSync(join(repo, "src", "base.ts"), "base\n");
  git(repo, ["add", "src/base.ts"]);
  git(repo, ["commit", "-qm", "start"]);
  return repo;
}

function branchWith(repo: string, files: Record<string, string>): void {
  git(repo, ["checkout", "-q", "-b", "work"]);
  for (const [file, text] of Object.entries(files)) {
    const path = join(repo, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    git(repo, ["add", file]);
  }
  git(repo, ["commit", "-qm", "change"]);
}

function gitWithFiles(files: readonly string[]): GitRunner {
  return (_cwd, args) => {
    if (args[0] === "merge-base") return { ok: true, out: "abc123\n", err: "" };
    if (args[0] === "diff") {
      return { ok: true, out: files.map((file) => `${file}\0`).join(""), err: "" };
    }
    if (args[0] === "ls-files") return { ok: true, out: "", err: "" };
    return { ok: true, out: "", err: "" };
  };
}

function planForFiles(
  files: readonly string[],
  options: Pick<DecideOptions, "side" | "env"> = {},
) {
  return decideCheck({
    cwd: tempRootSync(),
    env: {},
    git: gitWithFiles(files),
    phoneNshExists: false,
    ...options,
  });
}

function importClosure(entry: string): string[] {
  const seen = new Set<string>();
  const visit = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = readFileSync(join(ROOT, file), "utf8");
    for (const match of text.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*"(\.{1,2}\/[^"]+)"/g)) {
      const base = join(ROOT, dirname(file), match[1] ?? "");
      for (const ending of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) {
        const found = `${base}${ending}`;
        if (!existsSync(found)) continue;
        visit(relative(ROOT, found).replaceAll("\\", "/"));
        break;
      }
    }
  };
  visit(entry);
  return [...seen].sort();
}

async function treeWithTests(files: readonly string[]): Promise<string> {
  const root = await tempRoot();
  for (const file of files) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
  }
  return root;
}

async function filesOfSteps(
  options: Parameters<typeof runTests>[0],
): Promise<{ readonly steps: readonly TestStep[]; readonly files: readonly string[] }> {
  const steps: TestStep[] = [];
  const runStep: TestStepRunner = async (step) => {
    steps.push(step);
    return { exitCode: 0, output: "" };
  };
  const result = await runTests({
    ...options,
    runStep,
    write: () => undefined,
    writeError: () => undefined,
  });
  expect(result.exitCode).toBe(0);
  return { steps, files: steps.flatMap((step) => [...step.files]) };
}

const TEST_FILES = [
  "test/light/a.test.ts",
  "test/heavy/serve-launchd.test.ts",
  "test/heavy/tailnet-native.test.ts",
  DESKTOP_PACKAGE_TEST_FILE,
];

describe("the desktop packaging test table and its triggers", () => {
  test("lists every repository file the packaging scripts and test import", () => {
    const files = [
      ...importClosure("scripts/desktop-package.ts"),
      ...importClosure("scripts/desktop-publish.ts"),
      ...importClosure(DESKTOP_PACKAGE_TEST_FILE),
    ];
    expect(files).toContain("scripts/desktop-package.ts");
    expect(files).toContain("scripts/desktop-publish.ts");
    expect(files).toContain(DESKTOP_PACKAGE_TEST_FILE);
    expect(files).toContain("desktop/scripts/macos-icon.ts");
    for (const file of files) {
      expect({ file, listed: isDesktopPackageInput(file) }).toEqual({ file, listed: true });
    }
    for (const required of [
      "desktop/native/**",
      "desktop/assets/**",
      "desktop/themes/**",
      "desktop/app/nsh.json",
      "desktop/app/nsh.lock",
      "scripts/check.ts",
    ]) {
      expect(DESKTOP_PACKAGE_INPUTS).toContain(required);
    }
  });

  test("a server-only change leaves the packaging test out and the other Mac tests still run", async () => {
    const repo = makeRepo();
    branchWith(repo, { "src/connection/http.ts": "export const ok = true;\n" });
    const plan = decideCheck({ cwd: repo, env: {}, phoneNshExists: false });
    expect(plan.desktopPackageTest.runs).toBe(false);
    const lines = formatPlan(plan);
    expect(lines.some((line) => line.startsWith(`check: skip: ${DESKTOP_PACKAGE_TEST_FILE} (`))).toBe(true);
    expect(lines.some((line) => line.startsWith(`check: run: ${DESKTOP_PACKAGE_TEST_FILE} (`))).toBe(false);
    expect(plan.commands.map((entry) => entry.command)).toEqual([...ALWAYS_COMMANDS, SERVER_COMMAND]);

    const root = await treeWithTests(TEST_FILES);
    for (const side of [undefined, "apps"] as const) {
      const ran = await filesOfSteps({
        cwd: root,
        env: {},
        side,
        desktopPackageTest: plan.desktopPackageTest.runs,
      });
      expect(ran.files).toContain("test/heavy/serve-launchd.test.ts");
      expect(ran.files).toContain("test/heavy/tailnet-native.test.ts");
      expect(ran.files).not.toContain(DESKTOP_PACKAGE_TEST_FILE);
    }

    let suiteOptions: Record<string, unknown> | undefined;
    const result = await runCheck({
      cwd: repo,
      env: {},
      phoneNshExists: false,
      log: () => undefined,
      run: () => 0,
      serverSuite: async (_cwd, _env, output): Promise<ServerSuiteOutcome> => {
        suiteOptions = { ...output };
        return { exitCode: 0, tests: [], testsOnly: true };
      },
    });
    expect(result.exitCode).toBe(0);
    expect(suiteOptions?.desktopPackageTest).toBe(false);
  });

  test("each kind of listed path brings the packaging test in", () => {
    const samples: readonly string[] = [
      "scripts/check.ts",
      "scripts/desktop-package.ts",
      "scripts/desktop-publish.ts",
      DESKTOP_PACKAGE_TEST_FILE,
      "desktop/scripts/macos-icon.ts",
      "desktop/native/nsh-keychain/src/lib.rs",
      "desktop/assets/icon/AppIcon-1024.png",
      "desktop/themes/dark.tokens.json",
      "desktop/app/nsh.json",
      "desktop/app/nsh.lock",
    ];
    for (const file of samples) {
      const plan = planForFiles([file]);
      expect({ file, runs: plan.desktopPackageTest.runs }).toEqual({ file, runs: true });
      expect(formatPlan(plan).some((line) => line.startsWith(`check: run: ${DESKTOP_PACKAGE_TEST_FILE} (`))).toBe(true);
    }
  });

  test("an ordinary desktop view change does not bring it in", () => {
    for (const file of ["desktop/app/App.tsx", "desktop/src/logic/session.ts"]) {
      const plan = planForFiles([file]);
      expect({ file, runs: plan.desktopPackageTest.runs }).toEqual({ file, runs: false });
      const lines = formatPlan(plan);
      expect(lines.some((line) => line.startsWith(`check: skip: ${DESKTOP_PACKAGE_TEST_FILE} (`))).toBe(true);
      expect(lines.some((line) => line.startsWith(`check: run: ${DESKTOP_PACKAGE_TEST_FILE} (`))).toBe(false);
      expect(plan.commands.map((entry) => entry.command)).not.toContain(DESKTOP_PACKAGE_COMMAND);
      expect(plan.commands.map((entry) => entry.command)).not.toContain(SERVER_COMMAND);
    }
  });

  test("a listed desktop-only change runs just that test file, not the server suite", async () => {
    const plan = planForFiles(["desktop/native/README.md"]);
    expect(plan.desktopPackageTest.runs).toBe(true);
    expect(plan.commands.map((entry) => entry.command)).toContain(DESKTOP_PACKAGE_COMMAND);
    expect(plan.commands.map((entry) => entry.command)).not.toContain(SERVER_COMMAND);
    expect(formatPlan(plan).some((line) => line.startsWith(`check: run: ${DESKTOP_PACKAGE_TEST_FILE} (`))).toBe(true);

    const apps = planForFiles(["desktop/native/README.md"], { side: "apps" });
    expect(apps.commands.map((entry) => entry.command)).toContain(DESKTOP_PACKAGE_COMMAND);
    expect(apps.commands.map((entry) => entry.command)).not.toContain(SERVER_COMMAND);

    const repo = makeRepo();
    for (const file of TEST_FILES) {
      const path = join(repo, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, "");
      git(repo, ["add", file]);
    }
    git(repo, ["commit", "-qm", "tests"]);
    branchWith(repo, { "desktop/native/README.md": "native\n" });
    const steps: TestStep[] = [];
    const runStep: TestStepRunner = async (step) => {
      steps.push(step);
      return { exitCode: 0, output: "", junitXml: "" };
    };
    const result = await runCheck({
      cwd: repo,
      env: {},
      phoneNshExists: false,
      log: () => undefined,
      run: () => 0,
      serverSuite: async (cwd, env, output): Promise<ServerSuiteOutcome> => {
        const outcome = await runTests({
          cwd,
          env,
          runStep,
          ...output,
          write: () => undefined,
          writeError: () => undefined,
        });
        return { exitCode: outcome.exitCode, tests: outcome.tests, testsOnly: outcome.testsOnly };
      },
    });
    expect(result.exitCode).toBe(0);
    expect(steps.map((step) => step.name)).toEqual(["serial"]);
    expect(steps.flatMap((step) => [...step.files])).toEqual([DESKTOP_PACKAGE_TEST_FILE]);
  });

  test("forced and fallback checks run the packaging test", async () => {
    const forced = planForFiles(["src/connection/http.ts"], { env: { [CHECK_ALL_ENV]: "1" } });
    expect(forced.desktopPackageTest.runs).toBe(true);
    expect(
      formatPlan(forced).some(
        (line) =>
          line.startsWith(`check: run: ${DESKTOP_PACKAGE_TEST_FILE} (`) &&
          line.includes(CHECK_ALL_ENV),
      ),
    ).toBe(true);

    const brokenGit: GitRunner = (_cwd, args) => {
      if (args[0] === "merge-base") return { ok: false, out: "", err: "no base\n" };
      return { ok: true, out: "", err: "" };
    };
    const fallback = decideCheck({
      cwd: tempRootSync(),
      env: {},
      git: brokenGit,
      phoneNshExists: false,
    });
    expect(fallback.all).toBe(true);
    expect(fallback.desktopPackageTest.runs).toBe(true);
    expect(
      formatPlan(fallback).some(
        (line) =>
          line.startsWith(`check: run: ${DESKTOP_PACKAGE_TEST_FILE} (`) &&
          line.includes("no merge base"),
      ),
    ).toBe(true);

    const root = await treeWithTests(TEST_FILES);
    for (const plan of [forced, fallback]) {
      const ran = await filesOfSteps({
        cwd: root,
        env: {},
        desktopPackageTest: plan.desktopPackageTest.runs,
      });
      expect(ran.files).toContain(DESKTOP_PACKAGE_TEST_FILE);
    }
  });

  test("the two parts plan what the whole check plans, and the server part leaves the test only when it runs", () => {
    const changes: readonly (readonly [string, readonly string[]])[] = [
      ["server", ["src/a.ts"]],
      ["desktop view", ["desktop/app/App.tsx"]],
      ["desktop packaging", ["desktop/native/README.md"]],
      ["packaging script", ["scripts/desktop-package.ts"]],
      ["documents", ["docs/a.md"]],
    ];
    const plain = (command: string): string =>
      (command === LINT_SERVER_COMMAND || command === LINT_APPS_COMMAND
        ? ALWAYS_COMMANDS[2] ?? ""
        : command
      ).replace(` ${REQUIRE_TOOLS_FLAG}`, "");
    for (const [name, files] of changes) {
      const classification = classifyChanges(files);
      const planned = (side: "server" | "apps" | undefined): string[] =>
        planForClassification(classification, { side, phoneNshExists: true }).commands.map(
          (entry) => entry.command,
        );
      const whole = new Set(planned(undefined));
      const together = new Set([...planned("server"), ...planned("apps")].map(plain));
      expect([name, [...together].sort()]).toEqual([name, [...whole].sort()]);
    }

    const runnable = planForClassification(classifyChanges(["desktop/native/README.md"]), {
      side: "server",
    });
    expect(
      runnable.left.some(
        (entry) =>
          entry.command === DESKTOP_PACKAGE_TEST_FILE &&
          entry.reason.includes("left to the apps part"),
      ),
    ).toBe(true);
    expect(
      formatPlan(runnable).some((line) =>
        line.startsWith(`check: skip: ${DESKTOP_PACKAGE_TEST_FILE} (`),
      ),
    ).toBe(false);

    const leftOut = planForClassification(classifyChanges(["src/a.ts"]), { side: "server" });
    expect(leftOut.left.some((entry) => entry.command === DESKTOP_PACKAGE_TEST_FILE)).toBe(false);
    expect(
      formatPlan(leftOut).some((line) =>
        line.startsWith(`check: skip: ${DESKTOP_PACKAGE_TEST_FILE} (`),
      ),
    ).toBe(true);

    const forced = planForClassification(classifyChanges([]), {
      side: "server",
      all: true,
      allReason: "forced",
    });
    expect(forced.left.some((entry) => entry.command === DESKTOP_PACKAGE_TEST_FILE)).toBe(true);

    const wholePackaging = planForClassification(
      classifyChanges(["desktop/native/README.md"]),
      {},
    );
    expect(
      formatPlan(wholePackaging).some((line) =>
        line.startsWith(`check: run: ${DESKTOP_PACKAGE_TEST_FILE} (`),
      ),
    ).toBe(true);
    expect(
      formatPlan(wholePackaging).some((line) =>
        line.startsWith(`check: skip: ${DESKTOP_PACKAGE_TEST_FILE} (`),
      ),
    ).toBe(false);
  });

  test("the other Mac tests run as they do now for a server-only change", async () => {
    const root = await treeWithTests(TEST_FILES);
    const whole = await filesOfSteps({ cwd: root, env: {}, desktopPackageTest: false });
    expect(whole.files).toEqual([
      "test/light/a.test.ts",
      "test/heavy/tailnet-native.test.ts",
      "test/heavy/serve-launchd.test.ts",
    ]);
    const apps = await filesOfSteps({
      cwd: root,
      env: {},
      side: "apps",
      desktopPackageTest: false,
    });
    expect(apps.files.slice().sort()).toEqual([
      "test/heavy/serve-launchd.test.ts",
      "test/heavy/tailnet-native.test.ts",
    ]);
  });

  test("rerun-test still finds a failed packaging test by name", async () => {
    const root = await tempRoot();
    const file = join(root, DESKTOP_PACKAGE_TEST_FILE);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      [
        'import { expect, test } from "bun:test";',
        'test("packages the real desktop app", () => { expect(1).toBe(1); });',
        "",
      ].join("\n"),
    );
    const script = join(ROOT, "scripts", "rerun-test.ts");
    const child = Bun.spawn([process.execPath, script, "^packages the real desktop app$"], {
      cwd: root,
      env: { ...process.env },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect({ code, out: `${out}${err}` }).toMatchObject({ code: 0 });
  });

  test("desktop-only listed changes are not ordinary desktop view changes", () => {
    expect(isDesktopPackageInput("desktop/app/App.tsx")).toBe(false);
    expect(isDesktopPackageInput("desktop/app/nsh.json")).toBe(true);
    expect(isDesktopPackageInput("desktop/themes/light.tokens.json")).toBe(true);
    expect(isDesktopPackageInput("desktop/native/nsh-mermaid/src/lib.rs")).toBe(true);
    expect(isDesktopPackageInput("desktop/assets/icon/AppIcon-1024.png")).toBe(true);
  });
});
