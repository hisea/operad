import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { main } from "../../src/cli/main.ts";
import {
  DEFAULT_SERVICE_PATH,
  SHELL_PATH_BEGIN,
  SHELL_PATH_END,
  existingServiceFolders,
  loginShellPath,
  loginShellStart,
  servicePath,
  servicePathForInstall,
  usualServiceFolders,
  type ServiceHost,
} from "../../src/cli/service.ts";
import { cleanupTempRoots, manualClock, tempRoot, waitForPid, waitForGone } from "../support.ts";

afterAll(cleanupTempRoots);

async function script(body: string): Promise<{ readonly root: string; readonly path: string }> {
  const root = await tempRoot("operad-shell-");
  const path = join(root, "shell");
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return { root, path };
}

function marks(path: string): string {
  return [
    `printf '%s\\n' '${SHELL_PATH_BEGIN}'`,
    `printf '%s\\n' '${path}'`,
    `printf '%s\\n' '${SHELL_PATH_END}'`,
  ].join("\n");
}

describe("the PATH written into a service", () => {
  test.each([
    [
      "a terminal keeps the caller's PATH first",
      "/opt/homebrew/bin:/usr/bin:./rel::",
      "/usr/bin:/bin:/opt/homebrew/bin",
      ["/home/me/.bun/bin", "/opt/homebrew/bin", "relative/bin"],
      "darwin",
      true,
      "/opt/homebrew/bin:/usr/bin:/bin:/home/me/.bun/bin",
    ],
    [
      "an app puts the login shell's PATH before its short system PATH",
      "/usr/bin:/bin:/usr/sbin:/sbin",
      "/opt/homebrew/bin:/usr/bin:/bin",
      ["/opt/homebrew/bin", "/home/me/.local/bin", "/home/me/.bun/bin"],
      "darwin",
      false,
      "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin:/home/me/.local/bin:/home/me/.bun/bin",
    ],
    [
      "a failed or unknown shell still adds the usual folders",
      "/usr/bin:/bin",
      "",
      ["/opt/homebrew/bin", "/home/me/.local/bin"],
      "darwin",
      false,
      "/opt/homebrew/bin:/home/me/.local/bin:/usr/bin:/bin",
    ],
    [
      "an app whose shell gave nothing puts the usual folders before its short PATH",
      "/usr/bin:/bin:/usr/sbin:/sbin",
      "",
      ["/opt/homebrew/bin", "/home/me/.local/bin"],
      "darwin",
      false,
      "/opt/homebrew/bin:/home/me/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
    ],
    [
      "no absolute caller folder lets the shell's PATH stand first",
      "./bin::.",
      "/opt/homebrew/bin:/usr/bin",
      [],
      "linux",
      true,
      "/opt/homebrew/bin:/usr/bin",
    ],
    [
      "a Windows PATH keeps its separator and absolute folders",
      "C:\\bin;rel;.;C:\\bin",
      "D:\\tools;C:\\bin;E:\\",
      ["C:\\usual"],
      "win32",
      false,
      "D:\\tools;C:\\bin;E:\\;C:\\usual",
    ],
    [
      "with no absolute folder at all the default system PATH stays",
      "./bin::.",
      "",
      ["relative/folder"],
      "linux",
      true,
      DEFAULT_SERVICE_PATH,
    ],
  ] as const)("%s", (_name, callerPath, shellPath, folders, platform, fromTerminal, expected) => {
    expect(servicePath(callerPath, shellPath, [...folders], platform, fromTerminal)).toBe(expected);
  });

  test("the usual folders include the agents' install places and only those that exist are added", () => {
    const home = "/home/me";
    const usual = usualServiceFolders(home, "darwin");
    expect(usual).toContain("/opt/homebrew/bin");
    expect(usual).toContain(join(home, ".local", "bin"));
    expect(usual).toContain(join(home, ".bun", "bin"));
    expect(
      existingServiceFolders(
        home,
        "darwin",
        (folder) => folder === "/opt/homebrew/bin" || folder === join(home, ".bun", "bin"),
      ),
    ).toEqual(["/opt/homebrew/bin", join(home, ".bun", "bin")]);
    expect(usualServiceFolders(home, "win32")).toEqual([]);
  });
});

describe("the question to the login shell", () => {
  test("a good shell answers with its PATH, asked as a login and interactive shell", async () => {
    const argsFile = join(await tempRoot("operad-args-"), "args");
    const shell = await script(
      `printf '%s\\n' "$1" > '${argsFile}'\n${marks("/opt/homebrew/bin:/usr/bin")}`,
    );
    const found = await loginShellPath(
      { SHELL: shell.path, PATH: "/usr/bin", HOME: shell.root },
      { cwd: shell.root },
    );
    expect(found).toBe("/opt/homebrew/bin:/usr/bin");
    expect(readFileSync(argsFile, "utf8").trim()).toBe("-ilc");
  });

  test.each(["zsh", "bash", "fish", "csh", "tcsh"])("a %s shell is started in a way it accepts", async (name) => {
    const root = await tempRoot(`operad-shell-${name}-`);
    const argsFile = join(root, "args");
    const shellPath = join(root, name);
    const rejectsLoginOption = name === "csh" || name === "tcsh" ? `case "$1" in *l*) exit 1;; esac\n` : "";
    writeFileSync(
      shellPath,
      `#!/bin/sh\n${rejectsLoginOption}printf '%s\\n' "$1" > '${argsFile}'\n${marks(`/from/${name}/bin`)}\n`,
    );
    chmodSync(shellPath, 0o755);
    const start = loginShellStart(shellPath);
    if (name === "csh" || name === "tcsh") {
      expect([start.argv0, start.args[0]]).toEqual([`-${name}`, "-ic"]);
    } else {
      expect(start.args[0]).toBe("-ilc");
    }
    const found = await loginShellPath(
      { SHELL: shellPath, PATH: "/usr/bin", HOME: root },
      { cwd: root },
    );
    expect(found).toBe(`/from/${name}/bin`);
    expect(readFileSync(argsFile, "utf8").trim()).toBe(name === "csh" || name === "tcsh" ? "-ic" : "-ilc");
  });

  test("a greeting or another variable printed at the start does no harm", async () => {
    const shell = await script(`printf '%s\\n' 'welcome to your shell'
printf '%s\\n' 'SECRET=not-kept'
printf '%s\\n' 'also ignored' >&2
${marks("/opt/homebrew/bin:/usr/bin")}
printf '%s\\n' 'after the marks'`);
    const found = await loginShellPath(
      {
        SHELL: shell.path,
        PATH: "/usr/bin",
        HOME: shell.root,
        SHELL_SECRET: "not-kept",
      },
      { cwd: shell.root },
    );
    expect(found).toBe("/opt/homebrew/bin:/usr/bin");
    expect(found).not.toContain("welcome");
    expect(found).not.toContain("not-kept");
  });

  test("a shell that asks something exits at once because stdin is closed", async () => {
    const shell = await script(`if read -r answer; then
  printf 'answer=%s\\n' "$answer"
  exit 3
fi
${marks("/from/asking-shell/bin")}`);
    const found = await loginShellPath(
      { SHELL: shell.path, PATH: "/usr/bin", HOME: shell.root },
      { cwd: shell.root },
    );
    expect(found).toBe("/from/asking-shell/bin");
  });

  test("a hanging shell and its child are ended at the injected limit, with no wait", async () => {
    const root = await tempRoot("operad-hang-");
    const shellPidFile = join(root, "shell.pid");
    const childPidFile = join(root, "child.pid");
    const shell = await script(`echo $$ > '${shellPidFile}'
/bin/sh -c 'while :; do :; done' operad-hang-marker &
echo $! > '${childPidFile}'
wait`);
    const clock = manualClock();
    const pending = loginShellPath(
      { SHELL: shell.path, PATH: "/usr/bin", HOME: shell.root },
      { cwd: shell.root, clock },
    );
    const shellPid = await waitForPid(shellPidFile);
    const childPid = await waitForPid(childPidFile);
    expect(clock.pending).toBeGreaterThan(0);
    expect(clock.fireTimeouts()).toBeGreaterThan(0);
    expect(await pending).toBeUndefined();
    await waitForGone(shellPid);
    await waitForGone(childPid);
  });

  test("a shell that fails, prints no marks, is unknown or is unset gives no PATH", async () => {
    const failing = await script(`${marks("/should/not/be/used")}\nexit 1`);
    const silent = await script(`printf '%s\\n' 'no marks here'`);
    const root = await tempRoot("operad-shell-unknown-");
    expect(
      await loginShellPath(
        { SHELL: failing.path, PATH: "/usr/bin", HOME: failing.root },
        { cwd: failing.root },
      ),
    ).toBeUndefined();
    expect(
      await loginShellPath(
        { SHELL: silent.path, PATH: "/usr/bin", HOME: silent.root },
        { cwd: silent.root },
      ),
    ).toBeUndefined();
    expect(
      await loginShellPath(
        { SHELL: join(root, "missing-shell"), PATH: "/usr/bin", HOME: root },
        { cwd: root },
      ),
    ).toBeUndefined();
    expect(await loginShellPath({}, { cwd: root })).toBeUndefined();
    expect(
      await loginShellPath(
        { SHELL: failing.path, PATH: "/usr/bin", HOME: root },
        { cwd: root, platform: "win32" },
      ),
    ).toBeUndefined();
  });

  test("a failing shell leaves the usual folders for install", async () => {
    const root = await tempRoot("operad-install-path-");
    const home = join(root, "user");
    const bun = join(home, ".bun", "bin");
    const exists = (folder: string): boolean =>
      folder === "/opt/homebrew/bin" || folder === bun;
    const found = await servicePathForInstall(
      { SHELL: join(root, "missing-shell"), PATH: "/usr/bin:/usr/bin", HOME: home },
      { platform: "darwin", home, exists, fromTerminal: false },
    );
    expect(found).toBe(`/opt/homebrew/bin:${bun}:/usr/bin`);
  });

  test("serve install writes the shell PATH for an app and keeps a terminal's caller PATH first", async () => {
    const root = await tempRoot("operad-service-install-");
    const userHome = join(root, "user");
    const countFile = join(root, "count");
    const shell = await script(`printf 'x\\n' >> '${countFile}'
${marks("/opt/homebrew/bin:/usr/bin")}`);
    const bun = join(userHome, ".bun", "bin");
    const folderExists = (folder: string): boolean =>
      folder === "/opt/homebrew/bin" || folder === bun;
    const files = new Map<string, string>();
    const host: ServiceHost = {
      platform: "darwin",
      uid: 501,
      userHome,
      run: () => Promise.resolve({ code: 0, out: "" }),
      write: (path, text) => {
        files.set(path, text);
      },
      remove: (path) => {
        files.delete(path);
      },
      read: (path) => files.get(path),
      list: () => [],
      exists: (path) => files.has(path) || folderExists(path),
    };
    const agents = join(root, "agents");
    const home = join(root, "operad-home");
    const env = {
      PATH: "/usr/bin:/bin",
      HOME: userHome,
      SHELL: shell.path,
      OPERAD_HOME: home,
      OPERAD_PORT: "8766",
      OPERAD_SERVICE_LABEL: "io.operad.test",
      OPERAD_SERVICE_DIR: agents,
    };
    const plist = join(agents, "io.operad.test.plist");
    expect(await main(["serve", "install"], env, { host, platform: "darwin", isTTY: false })).toBe(0);
    expect(files.get(plist)).toContain(`<string>/opt/homebrew/bin:/usr/bin:/bin:${bun}</string>`);
    expect(readFileSync(countFile, "utf8").trim().split("\n")).toHaveLength(1);

    expect(
      await main(
        ["serve", "install"],
        { ...env, PATH: "/custom/bin:/usr/bin:/bin" },
        { host, platform: "darwin", isTTY: true },
      ),
    ).toBe(0);
    expect(files.get(plist)).toContain(
      `<string>/custom/bin:/usr/bin:/bin:/opt/homebrew/bin:${bun}</string>`,
    );
    expect(readFileSync(countFile, "utf8").trim().split("\n")).toHaveLength(2);
  });
});
