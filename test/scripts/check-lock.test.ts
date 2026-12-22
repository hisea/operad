import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  DESKTOP_COMMAND,
  DESKTOP_PACKAGE_COMMAND,
  HEAVY_LOCK_WAIT_LINE,
  LOCK_WAIT_LINE_MS,
  PACKAGE_TEST_ENV,
  PHONE_COMMAND,
  REQUIRE_TOOLS_FLAG,
  SERVER_COMMAND,
  SHORT_LOCK_WAIT_LINE,
  classifyChanges,
  planForClassification,
  runCheck,
  withHeavyLock,
  withServeLaunchdLock,
} from "../../scripts/check.ts";
import { withLockFile } from "../../src/platform/index.ts";
import {
  checkedPid,
  cleanupTempRoots,
  tempRoot,
  tempRootSync,
  waitForFile,
} from "../support.ts";

afterAll(cleanupTempRoots);

function git(cwd: string, args: readonly string[]): void {
  const result = Bun.spawnSync({
    cmd: ["git", "-C", cwd, ...args],
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  }
}

function makeRepo(files: Record<string, string> = {}): string {
  const repo = join(tempRootSync(), "repo");
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.name", "test"]);
  git(repo, ["config", "user.email", "test@example.com"]);
  writeFileSync(join(repo, "README.md"), "start\n");
  git(repo, ["add", "README.md"]);
  git(repo, ["commit", "-qm", "start"]);
  git(repo, ["checkout", "-q", "-b", "work"]);
  for (const [file, text] of Object.entries(files)) {
    const path = join(repo, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    git(repo, ["add", file]);
  }
  git(repo, ["commit", "-qm", "change"]);
  return repo;
}

const HEAVY_ROWS: {
  readonly name: string;
  readonly files: readonly string[];
  readonly side?: "server" | "apps" | undefined;
  readonly all?: boolean | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly heavy: readonly string[];
}[] = [
  { name: "documents", files: ["docs/a.md"], heavy: [] },
  { name: "server", files: ["src/a.ts"], heavy: [] },
  { name: "server side forced", files: ["src/a.ts"], side: "server", all: true, heavy: [] },
  { name: "server side packaging", files: ["scripts/check.ts"], side: "server", heavy: [] },
  { name: "desktop", files: ["desktop/src/a.ts"], heavy: [DESKTOP_COMMAND] },
  { name: "phone", files: ["ios/app/App.tsx"], heavy: [PHONE_COMMAND] },
  {
    name: "desktop packaging input",
    files: ["desktop/native/README.md"],
    heavy: [DESKTOP_PACKAGE_COMMAND],
  },
  {
    name: "desktop packaging input off",
    files: ["desktop/native/README.md"],
    env: { [PACKAGE_TEST_ENV]: "0" },
    heavy: [],
  },
  {
    name: "packaging script",
    files: ["scripts/check.ts"],
    heavy: [SERVER_COMMAND],
  },
  {
    name: "packaging script off",
    files: ["scripts/check.ts"],
    env: { [PACKAGE_TEST_ENV]: "0" },
    heavy: [],
  },
  { name: "apps server only", files: ["src/a.ts"], side: "apps", heavy: [] },
  {
    name: "apps forced",
    files: ["src/a.ts"],
    side: "apps",
    all: true,
    heavy: [
      SERVER_COMMAND,
      `${DESKTOP_COMMAND} ${REQUIRE_TOOLS_FLAG}`,
      `${PHONE_COMMAND} ${REQUIRE_TOOLS_FLAG}`,
    ],
  },
];

describe("the machine lock of the check", () => {
  test.each(HEAVY_ROWS)(
    "the plan names the heavy commands: $name",
    ({ files, side, all, env, heavy }) => {
      const plan = planForClassification(classifyChanges(files), {
        ...(side === undefined ? {} : { side }),
        ...(all === true ? { all: true, allReason: "forced" } : {}),
        env: env ?? { [PACKAGE_TEST_ENV]: "1" },
      });
      expect(plan.commands.filter((entry) => entry.heavy).map((entry) => entry.command)).toEqual([
        ...heavy,
      ]);
    },
  );

  test("a second check waits and goes on when the first ends", async () => {
    const root = await tempRoot();
    const repo = makeRepo({ "desktop/src/a.ts": "export const a = 1;\n" });
    const lockPath = join(root, "check.lock");
    const started = join(root, "started");
    const release = join(root, "release");
    const firstLog: string[] = [];
    const secondLog: string[] = [];
    const waitLine = Promise.withResolvers<void>();
    const secondHeavy = Promise.withResolvers<void>();
    let secondHeavyRan = false;
    const first = runCheck({
      cwd: repo,
      env: {},
      lockPath,
      log: (line) => firstLog.push(line),
      run: async (command) => {
        if (command === DESKTOP_COMMAND) {
          writeFileSync(started, "started\n");
          await waitForFile(release);
        }
        return 0;
      },
    });
    try {
      await waitForFile(started);
      const second = runCheck({
        cwd: repo,
        env: {},
        lockPath,
        log: (line) => {
          secondLog.push(line);
          if (line === HEAVY_LOCK_WAIT_LINE) waitLine.resolve();
        },
        run: async (command) => {
          if (command === DESKTOP_COMMAND) {
            secondHeavyRan = true;
            secondHeavy.resolve();
          }
          return 0;
        },
      });
      const next = await Promise.race([
        waitLine.promise.then(() => "waiting" as const),
        second.then(() => "finished" as const),
      ]);
      expect(next).toBe("waiting");
      expect(secondHeavyRan).toBe(false);
      writeFileSync(release, "go\n");
      const [firstResult, secondResult] = await Promise.all([first, second]);
      expect(firstResult.exitCode).toBe(0);
      expect(secondResult.exitCode).toBe(0);
      expect(secondLog).toContain(HEAVY_LOCK_WAIT_LINE);
      expect(secondResult.commandsRun).toContain(DESKTOP_COMMAND);
      await secondHeavy.promise;
      expect(secondHeavyRan).toBe(true);
    } finally {
      writeFileSync(release, "go\n");
      await first;
    }
  });

  test("a killed holder leaves the lock free (a real child process)", async () => {
    const root = await tempRoot();
    const repo = makeRepo({ "desktop/src/a.ts": "export const a = 1;\n" });
    const lockPath = join(root, "check.lock");
    const ready = join(root, "ready");
    const lockModule = pathToFileURL(join(import.meta.dir, "..", "..", "src", "platform", "file-lock.ts")).href;
    const holderFile = join(root, "holder.ts");
    writeFileSync(
      holderFile,
      [
        `import { writeFileSync } from "node:fs";`,
        `import { withLockFile } from ${JSON.stringify(lockModule)};`,
        `await withLockFile(${JSON.stringify(lockPath)}, async () => {`,
        `  writeFileSync(${JSON.stringify(ready)}, "ready\\n");`,
        `  await new Promise(() => {});`,
        `}, { timeoutMs: Number.POSITIVE_INFINITY });`,
        "",
      ].join("\n"),
    );
    const child = Bun.spawn([process.execPath, holderFile], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    const pid = checkedPid(child.pid, "the lock holder child");
    try {
      await waitForFile(ready);
      child.kill("SIGKILL");
      await child.exited;
      const log: string[] = [];
      let heavyRan = false;
      const result = await runCheck({
        cwd: repo,
        env: {},
        lockPath,
        lockWait: async () => {
          throw new Error("the dead holder kept the lock");
        },
        log: (line) => log.push(line),
        run: async (command) => {
          if (command === DESKTOP_COMMAND) heavyRan = true;
          return 0;
        },
      });
      expect(result.exitCode).toBe(0);
      expect(heavyRan).toBe(true);
      expect(log).not.toContain(HEAVY_LOCK_WAIT_LINE);
    } finally {
      if (child.exitCode === null) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Already gone.
        }
        await child.exited;
      }
    }
  });

  test("a check without heavy work passes while another holds the lock", async () => {
    const root = await tempRoot();
    const repo = makeRepo({ "docs/a.md": "guide\n" });
    const lockPath = join(root, "check.lock");
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const holder = withLockFile(lockPath, async () => {
      entered.resolve();
      await release.promise;
    }, { timeoutMs: Number.POSITIVE_INFINITY });
    try {
      await entered.promise;
      let touched = false;
      const log: string[] = [];
      const result = await runCheck({
        cwd: repo,
        env: {},
        lockPath,
        lockWait: async () => {
          touched = true;
          throw new Error("the lock was touched");
        },
        log: (line) => log.push(line),
        run: () => 0,
      });
      expect(result.exitCode).toBe(0);
      expect(touched).toBe(false);
      expect(log).not.toContain(HEAVY_LOCK_WAIT_LINE);
    } finally {
      release.resolve();
      await holder;
    }
  });

  test("while it waits it prints one line at once and one a minute", async () => {
    const root = await tempRoot();
    const lockPath = join(root, "check.lock");
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const holder = withLockFile(lockPath, async () => {
      entered.resolve();
      await release.promise;
    }, { timeoutMs: Number.POSITIVE_INFINITY });
    const waits: PromiseWithResolvers<void>[] = [];
    let nextWait = Promise.withResolvers<void>();
    const lines: string[] = [];
    let now = 0;
    let worked = false;
    const waiting = withHeavyLock(async () => {
      worked = true;
    }, {
      lockPath,
      log: (line) => lines.push(line),
      clock: () => now,
      wait: () => {
        const deferred = Promise.withResolvers<void>();
        waits.push(deferred);
        nextWait.resolve();
        nextWait = Promise.withResolvers<void>();
        return deferred.promise;
      },
    });
    const forWait = async (count: number): Promise<void> => {
      while (waits.length < count) await nextWait.promise;
    };
    try {
      await entered.promise;
      await forWait(1);
      expect(lines).toEqual([HEAVY_LOCK_WAIT_LINE]);
      now = LOCK_WAIT_LINE_MS - 1;
      waits[0]?.resolve();
      await forWait(2);
      expect(lines).toEqual([HEAVY_LOCK_WAIT_LINE]);
      now = LOCK_WAIT_LINE_MS;
      waits[1]?.resolve();
      await forWait(3);
      expect(lines).toEqual([HEAVY_LOCK_WAIT_LINE, HEAVY_LOCK_WAIT_LINE]);
      release.resolve();
      await holder;
      waits[2]?.resolve();
      await waiting;
      expect(worked).toBe(true);
    } finally {
      release.resolve();
      for (const wait of waits) wait.resolve();
      await holder.catch(() => undefined);
      await waiting.catch(() => undefined);
    }
  });

  test("two LaunchAgent tests take the short lock by turns, not the heavy one", async () => {
    const root = await tempRoot();
    const lockPath = join(root, "serve-launchd.lock");
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let both = 0;
    let most = 0;
    const first = withServeLaunchdLock(async () => {
      both += 1;
      most = Math.max(most, both);
      entered.resolve();
      await release.promise;
      both -= 1;
    }, { lockPath });
    const waits: PromiseWithResolvers<void>[] = [];
    const waited = Promise.withResolvers<void>();
    const lines: string[] = [];
    const secondEntered = Promise.withResolvers<void>();
    const second = withServeLaunchdLock(async () => {
      both += 1;
      most = Math.max(most, both);
      secondEntered.resolve();
      both -= 1;
    }, {
      lockPath,
      log: (line) => lines.push(line),
      wait: () => {
        const deferred = Promise.withResolvers<void>();
        waits.push(deferred);
        waited.resolve();
        return deferred.promise;
      },
    });
    try {
      await entered.promise;
      const next = await Promise.race([
        waited.promise.then(() => "waiting" as const),
        secondEntered.promise.then(() => "entered" as const),
      ]);
      expect(next).toBe("waiting");
      expect(lines).toEqual([SHORT_LOCK_WAIT_LINE]);
      release.resolve();
      await first;
      waits[0]?.resolve();
      await secondEntered.promise;
      await second;
      expect(lines).toEqual([SHORT_LOCK_WAIT_LINE]);
      expect(most).toBe(1);
    } finally {
      release.resolve();
      for (const wait of waits) wait.resolve();
      await Promise.all([first.catch(() => undefined), second.catch(() => undefined)]);
    }
  });
});
