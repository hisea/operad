import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ALWAYS_COMMANDS,
  CHECK_SIDES,
  DESKTOP_COMMAND,
  LINT_APPS_COMMAND,
  LINT_SERVER_COMMAND,
  MAC_TEST_FILES,
  PHONE_COMMAND,
  REQUIRE_TOOLS_FLAG,
  SERVER_COMMAND,
  checkedTestFiles,
  classifyChanges,
  formatPlan,
  planForClassification,
  testFilesOfSide,
} from "../../scripts/check.ts";
import { NSH_FOLDERS, lintPathsOf } from "../../scripts/lint-paths.ts";
import { cleanupTempRoots, tempRootSync } from "../support.ts";

afterAll(cleanupTempRoots);

const ROOT = join(import.meta.dir, "..", "..");
const EVERYTHING = classifyChanges(["src/a.ts", "desktop/src/a.ts", "ios/app/a.tsx"]);

function commandsOf(side: "server" | "apps" | undefined): string[] {
  return planForClassification(EVERYTHING, { side }).commands.map(
    (entry) => entry.command,
  );
}

describe("the parts of a check", () => {
  test("no part plans all of it, with nothing left to another part", () => {
    const plan = planForClassification(EVERYTHING);
    expect(plan.left).toEqual([]);
    expect(plan.commands.map((entry) => entry.command)).toEqual([
      ...ALWAYS_COMMANDS,
      SERVER_COMMAND,
      DESKTOP_COMMAND,
      PHONE_COMMAND,
    ]);
  });

  test("the server part runs install, type check, lint and the suite, and leaves the apps to the other part", () => {
    expect(commandsOf("server")).toEqual([
      ALWAYS_COMMANDS[0] ?? "",
      ALWAYS_COMMANDS[1] ?? "",
      LINT_SERVER_COMMAND,
      SERVER_COMMAND,
    ]);
    const plan = planForClassification(EVERYTHING, { side: "server" });
    const left = plan.left.map((entry) => entry.command);
    expect(left).toContain(DESKTOP_COMMAND);
    expect(left).toContain(PHONE_COMMAND);
    // The Native Shell folders are never skipped silently: the server part names them as left.
    expect(left).toContain(LINT_APPS_COMMAND);
    expect(left.some((line) => line.includes("serve-launchd"))).toBe(true);
    expect(formatPlan(plan).some((line) => line.startsWith("check: left: "))).toBe(true);
  });

  test("the apps part installs and runs the desktop and phone checks, and fails on a missing nsh or cargo", () => {
    expect(commandsOf("apps")).toEqual([
      ALWAYS_COMMANDS[0] ?? "",
      LINT_APPS_COMMAND,
      SERVER_COMMAND,
      `${DESKTOP_COMMAND} ${REQUIRE_TOOLS_FLAG}`,
      `${PHONE_COMMAND} ${REQUIRE_TOOLS_FLAG}`,
    ]);
    const plan = planForClassification(EVERYTHING, { side: "apps" });
    const left = plan.left.map((entry) => entry.command);
    expect(left).toContain(ALWAYS_COMMANDS[1] ?? "");
    expect(left).toContain(LINT_SERVER_COMMAND);
  });

  test("the two parts plan what the whole check plans, for a server, a documents and a desktop change", () => {
    const changes = {
      server: ["src/a.ts"],
      documents: ["docs/a.md"],
      desktop: ["desktop/src/a.ts"],
    };
    // The lint of the two parts is the whole lint; the apps part's commands carry the flag.
    const plain = (command: string): string =>
      (command === LINT_SERVER_COMMAND || command === LINT_APPS_COMMAND
        ? ALWAYS_COMMANDS[2] ?? ""
        : command
      ).replace(` ${REQUIRE_TOOLS_FLAG}`, "");
    for (const [name, files] of Object.entries(changes)) {
      const classification = classifyChanges(files);
      const planned = (side: "server" | "apps" | undefined): string[] =>
        planForClassification(classification, { side }).commands.map(
          (entry) => entry.command,
        );
      const whole = new Set(planned(undefined));
      const together = new Set([...planned("server"), ...planned("apps")].map(plain));
      expect([name, [...together].sort()]).toEqual([name, [...whole].sort()]);
      // The Native Shell lint is in the apps part whatever changed.
      expect([name, planned("apps").includes(LINT_APPS_COMMAND)]).toEqual([name, true]);
    }
  });

  test("the tests of the two parts are the whole suite, and none belongs to both", () => {
    const whole = checkedTestFiles(ROOT);
    const server = testFilesOfSide(whole, "server");
    const apps = testFilesOfSide(whole, "apps");
    expect([...server, ...apps].sort()).toEqual([...whole].sort());
    expect(server.filter((file) => apps.includes(file))).toEqual([]);
    expect(apps).toEqual([...MAC_TEST_FILES].sort());
    expect(testFilesOfSide(whole, undefined)).toEqual(whole);
    expect(CHECK_SIDES).toEqual(["server", "apps"]);
  });

  test("a test file new to the suite lands in a part, and every name in the Mac list is a file", () => {
    const whole = [...checkedTestFiles(ROOT), "test/new-and-lost.test.ts"];
    const either = [...testFilesOfSide(whole, "server"), ...testFilesOfSide(whole, "apps")];
    expect(either).toContain("test/new-and-lost.test.ts");
    for (const file of MAC_TEST_FILES) expect(checkedTestFiles(ROOT)).toContain(file);
  });

  test("the phone check is the nsh script, which is in the repository", () => {
    expect(PHONE_COMMAND).toBe("bash scripts/verify-ios-nsh.sh");
    expect(existsSync(join(ROOT, "scripts", "verify-ios-nsh.sh"))).toBe(true);
  });

  test("the nsh phone check runs the nsh-tailnet package's own example", () => {
    const script = readFileSync(join(ROOT, "scripts", "verify-ios-nsh.sh"), "utf8");
    expect(script).toContain(
      "(cd ios/native/nsh-tailnet/check && nsh check && nsh test App.test.tsx)",
    );
  });

  // The script runs in a copy of the folders it enters, with stand-ins for the tools: nsh writes down what it is
  // asked in the phone app's folder, and xcrun finds no simulator SDK, so the script ends after the headless tests.
  function phoneCheck(files: Readonly<Record<string, string>>, failing = ""): { exitCode: number; tests: string[] } {
    const root = tempRootSync();
    const bin = join(root, "bin");
    const log = join(root, "nsh.log");
    const folders = ["bin", "scripts", "desktop/native/nsh-appicon", "ios/app", "ios/tailnet-probe", "ios/native/nsh-tailnet/check", "ios/native/nsh-qr"];
    for (const folder of folders) mkdirSync(join(root, folder), { recursive: true });
    copyFileSync(join(ROOT, "scripts", "verify-ios-nsh.sh"), join(root, "scripts", "verify-ios-nsh.sh"));
    const tools = {
      bun: "exit 0",
      cargo: "exit 0",
      rustup: "exit 0",
      xcrun: "exit 1",
      nsh: `if [ "$(basename "$PWD")" = app ]; then echo "$*" >>'${log}'; fi\n[ "$*" != 'test ${failing}' ]`,
    };
    for (const [name, body] of Object.entries(tools)) {
      writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(bin, name), 0o755);
    }
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, "ios", "app", name), text);
    const run = Bun.spawnSync({
      cmd: [Bun.which("bash") ?? "/bin/bash", join(root, "scripts", "verify-ios-nsh.sh")],
      env: { PATH: `${bin}:/usr/bin:/bin` },
      stdout: "pipe",
      stderr: "pipe",
    });
    const asked = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
    return { exitCode: run.exitCode, tests: asked.filter((line) => line.startsWith("test ")) };
  }

  test("the phone check runs every test file of ios/app, a new one too, and starts none of the simulator's headless", () => {
    const run = phoneCheck({
      "headless.test.tsx": "// Headless (`nsh test headless.test.tsx`).\n",
      "brand-new.test.tsx": "// A file no line of the script names; it speaks of `nsh test look.test.tsx --target ios`.\n",
      "look.test.tsx": "// On the simulator (`nsh test look.test.tsx --target ios`, under the lock).\n",
      "helper.tsx": "",
    });
    expect(run).toEqual({ exitCode: 0, tests: ["test brand-new.test.tsx", "test headless.test.tsx"] });
  });

  test("a phone test file that fails ends the check there", () => {
    const run = phoneCheck({ "a.test.tsx": "", "b.test.tsx": "", "c.test.tsx": "" }, "b.test.tsx");
    expect(run).toEqual({ exitCode: 1, tests: ["test a.test.tsx", "test b.test.tsx"] });
  });

  // The harness that reads and removes the real keychain's item is for the simulator only.
  test("every phone test that opens the simulator's harness says it is for the simulator", () => {
    const app = join(ROOT, "ios", "app");
    const read = (file: string): string => readFileSync(join(app, file), "utf8");
    const real = readdirSync(app).filter((file) => file.endsWith(".test.tsx") && read(file).includes("./sim-check.tsx"));
    expect(real).toContain("simulator.test.tsx");
    for (const file of real) expect(read(file)).toContain(`nsh test ${file} --target ios`);
  });

  test("the desktop check with the flag fails when nsh or cargo is missing", () => {
    const bin = join(tempRootSync(), "bin");
    mkdirSync(bin, { recursive: true });
    const bash = Bun.which("bash") ?? "/bin/bash";
    const found = Bun.which("dirname");
    if (found !== null) symlinkSync(found, join(bin, "dirname"));
    const script = join(ROOT, "scripts", "verify-desktop.sh");
    const run = Bun.spawnSync({
      cmd: [bash, script, REQUIRE_TOOLS_FLAG],
      env: { PATH: bin },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(run.exitCode).toBe(1);
    expect(run.stderr.toString()).toContain("nsh is not installed");
  });

  test("the lint of the two parts covers every path of the whole lint, and none twice", () => {
    const server = lintPathsOf("server");
    const apps = lintPathsOf("apps");
    // The whole lint, written out: a path dropped from both parts is caught here.
    const whole = [
      "src",
      "test",
      "scripts",
      "bin",
      "desktop/src",
      "desktop/test",
      "desktop/app",
      "desktop/chat-check",
      "desktop/operad-path-check",
      "ios/tailnet-probe",
      "ios/app",
    ];
    expect([...server, ...apps].sort()).toEqual([...whole].sort());
    expect([...lintPathsOf(undefined)].sort()).toEqual([...whole].sort());
    expect(server.filter((path) => apps.includes(path))).toEqual([]);
    // What the server part lints needs no nsh.
    expect(server.some((path) => NSH_FOLDERS.includes(path))).toBe(false);
    for (const path of lintPathsOf(undefined)) expect(existsSync(join(ROOT, path))).toBe(true);
    const run = Bun.spawnSync({
      cmd: [process.execPath, join(ROOT, "scripts", "lint.ts"), "both"],
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(run.exitCode).toBe(2);
  });

  test("an unknown part is refused", () => {
    const run = Bun.spawnSync({
      cmd: [process.execPath, join(ROOT, "scripts", "check.ts"), "both"],
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(run.exitCode).toBe(2);
    expect(run.stderr.toString()).toContain('unknown part "both"');
  });
});
