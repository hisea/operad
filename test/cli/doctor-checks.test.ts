import { writeBotName, writeLastError } from "../../src/connection/telegram/state.ts";
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, rmSync, statfsSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import {
  createDoctorService,
  formatDoctorLine,
  runDoctor,
  runDoctorChecks,
  type DoctorCheck,
  type DoctorOptions,
  type DoctorState,
} from "../../src/cli/doctor.ts";
import type { ServiceHost, ServiceSpec } from "../../src/cli/service.ts";
import { NODE_ID, NODE_TYPE, openStore, writeTriggerState } from "../../src/index.ts";
import { makeProject } from "../fixtures/runner-world.ts";
import { sayYes, triggerSettings, writeBriefs } from "../fixtures/trigger-world.ts";
import { KEPT_TREE_TYPE } from "../../src/projects/cleanup.ts";
import { cleanupTempRoots, manualClock, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const service: ServiceSpec = { platform: "linux", label: "l", program: ["bun", "x"], home: "/tmp/home", port: 8766, path: "" };

function hostWith(over: Partial<ServiceHost> = {}): ServiceHost {
  return {
    platform: "linux",
    uid: 1,
    userHome: "/nowhere",
    run: () => Promise.resolve({ code: 3, out: "inactive\n" }),
    write: () => undefined,
    read: () => undefined,
    list: () => [],
    remove: () => undefined,
    exists: () => false,
    ...over,
  };
}

async function baseHome(): Promise<string> {
  const root = await tempRoot();
  writeFileSync(join(root, "agents.json"), JSON.stringify({ agents: { pi: {} } }));
  return root;
}

function baseOptions(home: string, extra: Partial<DoctorOptions> = {}): DoctorOptions {
  return {
    home,
    port: 8766,
    service: { ...service, home, port: 8766 },
    host: hostWith(),
    path: "",
    portFree: () => Promise.resolve(true),
    serveAnswers: () => Promise.resolve(false),
    platform: "linux",
    tailnetLibrary: () => "/lib/libtailscale.dylib",
    version: () => Promise.resolve("abcdef1234567890"),
    sizes: { store: () => 100, logs: () => 2000, workTrees: () => 3000, free: () => 4000 },
    now: () => 1_000_000,
    ...extra,
  };
}

describe("the doctor's checks and their states", () => {
  test("a project's trigger has its own line, read from the store with no server", async () => {
    const home = await baseHome();
    const repo = await tempRoot();
    makeProject(repo, triggerSettings({ run: "true" }));
    writeBriefs(repo);
    writeFileSync(join(home, "projects.json"), JSON.stringify({ projects: { p: { path: repo } } }));
    writeFileSync(join(home, "bots.json"), JSON.stringify({ bots: { ada: { agent: "pi" } } }));
    const line = async () => (await runDoctorChecks(baseOptions(home))).find((item) => item.code === "trigger");
    expect(await line()).toMatchObject({ state: "off", check: "project p trigger news", text: "needs your yes: answer in the inbox", project: "p", name: "news" });
    const store = openStore({ path: join(home, "store.sqlite") });
    try {
      sayYes(store, "p", repo, "true");
      writeTriggerState(store, "p", "news", { noted: true, lastRanAt: 1_000_000 - 180_000, opened: 2, openedAt: [], waiting: 3, refusedLines: 0 });
    } finally {
      store.close();
    }
    expect(await line()).toMatchObject({ state: "ok", text: "last ran 3m ago, opened 2 tasks, 3 waiting for the hourly limit" });
  });

  test("the base home has every check with its stable code, state, line and values", async () => {
    const home = await baseHome();
    const checks = await runDoctorChecks(baseOptions(home));
    const byCode = new Map(checks.map((item) => [item.code, item]));
    expect([...byCode.keys()]).toEqual([
      "home",
      "store",
      "tasks",
      "agents-settings",
      "projects-settings",
      "listen-settings",
      "tailnet",
      "bots-settings",
      "telegram",
      "agent",
      "port",
      "service",
      "server",
      "disk",
    ]);
    expect(byCode.get("home")).toMatchObject({ state: "ok", path: "~", text: "~" });
    expect(byCode.get("store")).toMatchObject({ state: "off" });
    expect(byCode.get("tasks")).toMatchObject({ state: "off" });
    expect(byCode.get("agents-settings")).toMatchObject({ state: "ok" });
    expect(byCode.get("projects-settings")).toMatchObject({ state: "ok", name: "0" });
    expect(byCode.get("listen-settings")).toMatchObject({ state: "ok" });
    expect(byCode.get("tailnet")).toMatchObject({ state: "off" });
    expect(byCode.get("bots-settings")).toMatchObject({ state: "ok", name: "0" });
    expect(byCode.get("telegram")).toMatchObject({ state: "off", on: false, connected: false });
    expect(byCode.get("agent")).toMatchObject({ state: "ok", agent: "pi" });
    expect(byCode.get("port")).toMatchObject({ state: "ok", port: 8766 });
    expect(byCode.get("service")).toMatchObject({ state: "off", installed: false, running: false });
    expect(byCode.get("server")).toMatchObject({ state: "off", version: "abcdef1234567890", running: false });
    expect(byCode.get("disk")).toMatchObject({
      state: "ok",
      storeBytes: 100,
      logsBytes: 2000,
      workTreesBytes: 3000,
      usedBytes: 5100,
      freeBytes: 4000,
    });
    for (const item of checks) {
      expect(item.line).toBe(formatDoctorLine({ ok: item.state !== "failed", check: item.check, detail: item.text }));
      expect(item.text).toBe(item.text.trim());
      expect(["ok", "off", "failed"]).toContain(item.state);
    }
  });

  type Row = {
    readonly name: string;
    readonly setup?: (home: string) => void | Promise<void>;
    readonly extra?: Partial<DoctorOptions>;
    readonly code: string;
    readonly check?: string;
    readonly state: DoctorState;
    readonly detail?: string;
    readonly values?: Record<string, unknown>;
    readonly missingHome?: boolean;
  };

  const rows: readonly Row[] = [
    { name: "missing home is off", code: "home", state: "off", missingHome: true },
    {
      name: "an earlier operad home fails",
      code: "home",
      state: "failed",
      setup: (home) => {
        rmSync(join(home, "agents.json"));
        writeFileSync(join(home, "config.json"), "{}");
      },
      detail: "belongs to the earlier operad",
    },
    {
      name: "store at the current schema is ok",
      code: "store",
      state: "ok",
      setup: (home) => {
        openStore({ path: join(home, "store.sqlite") }).close();
      },
      values: { schemaVersion: 5, expectedVersion: 5 },
    },
    {
      name: "store of a newer build fails",
      code: "store",
      state: "failed",
      setup: (home) => {
        const path = join(home, "store.sqlite");
        openStore({ path }).close();
        const database = new Database(path);
        database.run("UPDATE schema_version SET version = 99 WHERE id = 1");
        database.close();
      },
      detail: "newer than this build's",
    },
    {
      name: "port held by another program fails",
      code: "port",
      state: "failed",
      extra: { portFree: () => Promise.resolve(false) },
      detail: "is held by another program",
      values: { port: 8766, running: false },
    },
    {
      name: "port held by this serve is ok",
      code: "port",
      state: "ok",
      setup: (home) =>
        writeFileSync(
          join(home, "serve.json"),
          JSON.stringify({ pid: process.pid, port: 8766, url: "http://127.0.0.1:8766/mcp", startedAt: 1_000, version: "abcdef1234567890" }),
        ),
      extra: { portFree: () => Promise.resolve(false), serveAnswers: () => Promise.resolve(true) },
      detail: `is held by this serve (pid ${process.pid})`,
      values: { port: 8766, pid: process.pid, running: true },
    },
    {
      name: "service installed and running is ok",
      code: "service",
      state: "ok",
      extra: {
        host: hostWith({ exists: () => true, run: () => Promise.resolve({ code: 0, out: "active\n" }) }),
      },
      values: { installed: true, running: true },
    },
    {
      name: "service installed and not running fails",
      code: "service",
      state: "failed",
      extra: { host: hostWith({ exists: () => true }) },
      values: { installed: true, running: false },
    },
    {
      name: "a running server is ok and gives its version and since",
      code: "server",
      state: "ok",
      setup: (home) =>
        writeFileSync(
          join(home, "serve.json"),
          JSON.stringify({ pid: process.pid, port: 8766, url: "http://127.0.0.1:8766/mcp", startedAt: 1_000, version: "abcdef1234567890" }),
        ),
      extra: { serveAnswers: () => Promise.resolve(true) },
      values: { version: "abcdef1234567890", since: 1_000, running: true, pid: process.pid },
    },
    {
      name: "tailnet connected is ok",
      code: "tailnet",
      state: "ok",
      setup: (home) => {
        const store = openStore({ path: join(home, "store.sqlite") });
        try {
          store.put(NODE_TYPE, NODE_ID, { state: "running", enabled: true, selfAddress: "100.64.0.7" }, "test");
        } finally {
          store.close();
        }
      },
      values: { on: true, connected: true, address: "100.64.0.7" },
    },
    {
      name: "a refused Telegram token fails without the token",
      code: "telegram",
      state: "failed",
      setup: (home) => {
        mkdirSync(join(home, "secrets"));
        chmodSync(join(home, "secrets"), 0o700);
        writeFileSync(join(home, "secrets", "telegram.json"), JSON.stringify({ token: "telegram-made-secret" }));
        chmodSync(join(home, "secrets", "telegram.json"), 0o644);
      },
      detail: "0644",
    },
    {
      name: "a refused listen address is named by its place, not repeated",
      code: "listen-settings",
      state: "failed",
      setup: (home) => writeFileSync(join(home, "listen.json"), JSON.stringify({ addresses: ["127.0.0.1", "made-address"] })),
      detail: "cannot listen on addresses[1]: it is not an IP address",
    },
    {
      name: "disk sizes come from the injected reads",
      code: "disk",
      state: "ok",
      extra: { sizes: { store: () => 1, logs: () => 2, workTrees: () => 3, free: () => 4 } },
      values: { storeBytes: 1, logsBytes: 2, workTreesBytes: 3, usedBytes: 6, freeBytes: 4 },
    },
    {
      name: "a disk read that throws fails",
      code: "disk",
      state: "failed",
      extra: { sizes: { store: () => Promise.reject(new Error("no disk")), logs: () => 2, workTrees: () => 3, free: () => 4 } },
      detail: "the disk cannot be read: no disk",
    },
  ];

  for (const row of rows) {
    test(row.name, async () => {
      const home = await baseHome();
      const path = row.missingHome === true ? join(home, "missing") : home;
      if (row.setup !== undefined) await row.setup(path);
      const checks = await runDoctorChecks(baseOptions(path, row.extra));
      const found = checks.find((item) => item.code === row.code && (row.check === undefined || item.check === row.check));
      expect(found, row.name).toBeDefined();
      expect(found?.state, row.name).toBe(row.state);
      if (row.detail !== undefined) expect(found?.text, row.name).toContain(row.detail);
      if (row.values !== undefined) expect(found, row.name).toMatchObject(row.values);
    });
  }

  test("a missing project folder and a refused Telegram token say why, for the apps to word", async () => {
    const home = await baseHome();
    const gone = join(home, "gone");
    writeFileSync(join(home, "projects.json"), JSON.stringify({ projects: { harbor: { path: gone } } }));
    writeFileSync(join(home, "bots.json"), JSON.stringify({ bots: { helper: { name: "Home Helper", folder: home, agent: "pi" } } }));
    writeFileSync(join(home, "telegram.json"), JSON.stringify({ users: [42], bot: "helper" }));
    mkdirSync(join(home, "secrets"), { recursive: true, mode: 0o700 });
    writeFileSync(join(home, "secrets", "telegram.json"), JSON.stringify({ token: "1:made-up" }), { mode: 0o600 });
    // The name is kept from the time the token worked.
    writeBotName(home, "helper_bot");
    writeLastError(home, "getUpdates: Unauthorized");
    const checks = await runDoctorChecks(baseOptions(home));
    expect(checks.find((item) => item.code === "project" && item.project === "harbor")).toMatchObject({ state: "failed", problem: "no-folder", path: "~/gone" });
    expect(checks.find((item) => item.code === "telegram")).toMatchObject({ state: "failed", problem: "token-refused", bot: "Home Helper" });

    writeLastError(home, "getUpdates: timed out");
    const again = await runDoctorChecks(baseOptions(home));
    expect(again.find((item) => item.code === "telegram")?.problem).toBeUndefined();
  });

  test("a table of failing checks holds no path under the user's home", async () => {
    const rows: readonly {
      readonly name: string;
      readonly setup: (home: string, userHome: string) => void;
      readonly code: string;
      readonly detail?: string;
    }[] = [
      {
        name: "earlier home",
        setup: (home) => {
          rmSync(join(home, "agents.json"));
          writeFileSync(join(home, "config.json"), "{}");
        },
        code: "home",
        detail: "belongs to the earlier operad",
      },
      {
        name: "agents settings",
        setup: (home) => writeFileSync(join(home, "agents.json"), "{"),
        code: "agents-settings",
        detail: "~/.operad/agents.json",
      },
      {
        name: "projects settings",
        setup: (home) => writeFileSync(join(home, "projects.json"), "{"),
        code: "projects-settings",
        detail: "~/.operad/projects.json",
      },
      {
        name: "listen settings",
        setup: (home) => writeFileSync(join(home, "listen.json"), "[]"),
        code: "listen-settings",
        detail: "~/.operad/listen.json",
      },
      {
        name: "bots settings",
        setup: (home) => writeFileSync(join(home, "bots.json"), "[]"),
        code: "bots-settings",
        detail: "~/.operad/bots.json",
      },
      {
        name: "telegram settings",
        setup: (home) => writeFileSync(join(home, "telegram.json"), "[]"),
        code: "telegram",
        detail: "~/.operad/telegram.json",
      },
      {
        name: "tailnet settings",
        setup: (home) => writeFileSync(join(home, "tailnet.json"), "[]"),
        code: "tailnet",
        detail: "~/.operad/tailnet.json",
      },
      {
        name: "a brief cannot be read",
        setup: (home, userHome) => {
          const repo = join(userHome, "repo");
          mkdirSync(join(repo, ".operad", "brief", "work.md"), { recursive: true });
          writeFileSync(join(repo, ".operad", "brief", "review.md"), "review\n");
          mkdirSync(join(repo, ".git"));
          writeFileSync(join(home, "projects.json"), JSON.stringify({ projects: { p: { path: "../repo" } } }));
          writeFileSync(join(home, "agents.json"), JSON.stringify({ agents: { pi: {} } }));
        },
        code: "project-brief",
        detail: "cannot be read",
      },
    ];
    for (const row of rows) {
      const userHome = await tempRoot();
      const home = join(userHome, ".operad");
      mkdirSync(home);
      writeFileSync(join(home, "agents.json"), JSON.stringify({ agents: { pi: {} } }));
      row.setup(home, userHome);
      const checks = await runDoctorChecks(
        baseOptions(home, { userHome, host: hostWith({ userHome }) }),
      );
      const serialized = JSON.stringify(checks);
      expect(serialized, row.name).not.toContain(userHome);
      expect(serialized, row.name).toContain("~");
      const found = checks.find((item) => item.code === row.code);
      expect(found?.state, row.name).toBe("failed");
      if (row.detail !== undefined) expect(found?.text, row.name).toContain(row.detail);
    }
  });

  test.each([
    { name: "that holds the home's path", written: (userHome: string) => join(userHome, "vault", "key") },
    { name: "written with ~", written: () => "~/vault/key" },
  ])("a secret $name is masked", async ({ written }) => {
    const userHome = await tempRoot();
    const home = join(userHome, ".operad");
    mkdirSync(home);
    writeFileSync(join(home, "agents.json"), JSON.stringify({ agents: { pi: {} } }));
    // A project at the secret's path, which is no folder, so a check says the path.
    writeFileSync(join(home, "projects.json"), JSON.stringify({ projects: { p: { path: join(userHome, "vault", "key") } } }));
    writeFileSync(join(home, "mcp-secrets.json"), JSON.stringify({ pi: { files: { API_KEY: written(userHome) } } }));
    const checks = await runDoctorChecks(baseOptions(home, { userHome, host: hostWith({ userHome }) }));
    expect(checks.find((item) => item.code === "project")?.text).toBe("*** is not a folder");
  });

  test("the real sizes are the store, the logs, the kept trees and the free space of the home's disk", async () => {
    const home = await baseHome();
    const tree = await tempRoot();
    mkdirSync(join(home, "logs", "alpha"), { recursive: true });
    writeFileSync(join(home, "logs", "serve.log"), "x".repeat(100));
    writeFileSync(join(home, "logs", "alpha", "run.log"), "x".repeat(23));
    mkdirSync(join(tree, "src"));
    writeFileSync(join(tree, "a.txt"), "x".repeat(1_000));
    writeFileSync(join(tree, "src", "b.ts"), "x".repeat(234));
    const path = join(home, "store.sqlite");
    // Held open, so the database's side files stay as they are while the checks read it.
    const store = openStore({ path });
    try {
      store.put(KEPT_TREE_TYPE, "kept", { project: "alpha", path: tree }, "test");
      store.put(KEPT_TREE_TYPE, "gone", { project: "alpha", path: join(tree, "gone") }, "test");
      const checks = await runDoctorChecks(baseOptions(home, { sizes: undefined }));
      const disk = checks.find((item) => item.code === "disk");
      const storeBytes = [path, `${path}-wal`, `${path}-shm`].reduce((sum, file) => sum + statSync(file).size, 0);
      expect(disk).toMatchObject({ state: "ok", storeBytes, logsBytes: 123, workTreesBytes: 1_234, usedBytes: storeBytes + 1_357 });
      // Other programs write to the same disk, so the free space is held to its bounds, not to one number.
      const fs = statfsSync(home);
      expect(disk?.freeBytes).toBeGreaterThan(0);
      expect(disk?.freeBytes).toBeLessThanOrEqual(fs.blocks * fs.bsize);
      expect((disk?.freeBytes ?? 0) % fs.bsize).toBe(0);
    } finally {
      store.close();
    }
  });

  test("a hidden setting's made secret never appears in a check's answer", async () => {
    const home = await baseHome();
    const secret = "made-secret-value-261222-abcdef";
    writeFileSync(join(home, "listen.json"), JSON.stringify({ addresses: [secret] }));
    writeFileSync(join(home, "tailnet.json"), JSON.stringify({ allowUsers: [secret] }));
    writeFileSync(join(home, "telegram.json"), JSON.stringify({ bot: secret }));
    writeFileSync(join(home, "mcp-secrets.json"), JSON.stringify({ pi: { files: { API_KEY: secret } } }));
    const checks = await runDoctorChecks(baseOptions(home));
    expect(JSON.stringify(checks)).not.toContain(secret);
  });
});

describe("the doctor never blocks the server", () => {
  test("checks that start a program run side by side, time out and abort the service command", async () => {
    const home = await baseHome();
    const clock = manualClock();
    let hostStarted = false;
    let versionStarted = false;
    let serviceSignal: AbortSignal | undefined;
    const host = hostWith({
      run: (_command, signal) => {
        hostStarted = true;
        serviceSignal = signal;
        return new Promise(() => undefined);
      },
    });
    const version = () => {
      versionStarted = true;
      return new Promise<string | undefined>(() => undefined);
    };
    const pending = runDoctorChecks(
      baseOptions(home, {
        clock,
        now: () => clock.now(),
        host,
        version,
        checkTimeoutMs: 100,
      }),
    );
    await clock.when(() => clock.pending >= 2);
    expect(hostStarted).toBe(true);
    expect(versionStarted).toBe(true);
    expect(clock.pending).toBe(2);
    clock.fireTimeouts();
    expect(serviceSignal?.aborted).toBe(true);
    const checks = await pending;
    const service = checks.find((item) => item.code === "service");
    const server = checks.find((item) => item.code === "server");
    expect(service).toMatchObject({ state: "failed", text: "the service could not be checked in time" });
    expect(server).toMatchObject({ state: "failed", text: "the version could not be told in time" });
  });

  test("with the server's version known the version reader is not called", async () => {
    const home = await baseHome();
    let called = 0;
    const checks = await runDoctorChecks(
      baseOptions(home, {
        self: { pid: process.pid, port: 8766, startedAt: 1_000, version: "abcdef1234567890" },
        version: async () => {
          called += 1;
          return "other";
        },
      }),
    );
    expect(called).toBe(0);
    expect(checks.find((item) => item.code === "server")).toMatchObject({
      state: "ok",
      version: "abcdef1234567890",
      since: 1_000,
    });
  });

  test("inside the server the service check still asks the service host", async () => {
    const home = await baseHome();
    const self = { pid: process.pid, port: 8766, startedAt: 1_000, version: "abcdef1234567890" };
    const running = await runDoctorChecks(
      baseOptions(home, {
        self,
        host: hostWith({ exists: () => true, run: () => Promise.resolve({ code: 0, out: "active\n" }) }),
      }),
    );
    expect(running.find((item) => item.code === "service")).toMatchObject({
      state: "ok",
      installed: true,
      running: true,
      text: "installed, running",
    });
    const absent = await runDoctorChecks(
      baseOptions(home, {
        self,
        host: hostWith({ exists: () => false, run: () => Promise.resolve({ code: 3, out: "inactive\n" }) }),
      }),
    );
    expect(absent.find((item) => item.code === "service")).toMatchObject({
      state: "off",
      installed: false,
      running: false,
      text: "not installed, not running",
    });
  });

  test("the last answer is kept with its age, two requests share one run, and sizes stay cached", async () => {
    const home = await baseHome();
    const clock = manualClock();
    let versionCalls = 0;
    let resolveVersion: ((value: string | undefined) => void) | undefined;
    let sizeCalls = 0;
    const version = () => {
      versionCalls += 1;
      return new Promise<string | undefined>((resolve) => {
        resolveVersion = resolve;
      });
    };
    const service = createDoctorService(
      baseOptions(home, {
        clock,
        now: () => clock.now(),
        version,
        sizes: {
          store: () => {
            sizeCalls += 1;
            return 10;
          },
          logs: () => 20,
          workTrees: () => 30,
          free: () => 40,
        },
      }),
    );
    const first = service.answer();
    const second = service.answer();
    await clock.when(() => resolveVersion !== undefined);
    expect(versionCalls).toBe(1);
    const answer = resolveVersion;
    if (answer === undefined) throw new Error("version was not asked");
    answer("abcdef1234567890");
    const [a, b] = await Promise.all([first, second]);
    expect(a.checkedAt).toBe(b.checkedAt);
    expect(a.ageMs).toBe(0);
    expect(b.ageMs).toBe(0);
    expect(sizeCalls).toBe(1);

    clock.advance(2_000);
    const cached = await service.answer();
    expect(cached.checkedAt).toBe(a.checkedAt);
    expect(cached.ageMs).toBe(2_000);
    expect(versionCalls).toBe(1);

    clock.advance(4_000);
    const refreshed = service.answer();
    await clock.when(() => versionCalls === 2);
    const answerAgain = resolveVersion;
    if (answerAgain === undefined) throw new Error("version was not asked again");
    answerAgain("abcdef1234567890");
    const next = await refreshed;
    expect(next.checkedAt).toBe(clock.now());
    expect(next.ageMs).toBe(0);
    expect(sizeCalls).toBe(1);
  });

  test("a check result line is its check and detail, and the base checks are stable", async () => {
    const home = await baseHome();
    const checks: readonly DoctorCheck[] = await runDoctorChecks(baseOptions(home));
    const disk = checks.find((item) => item.code === "disk");
    expect(disk?.line).toBe(`ok   disk: ${disk?.text}`);
  });
});

describe("paths and the command's old lines", () => {
  test("a longer name that only begins like the home stays as it is", async () => {
    const parent = await tempRoot();
    const home = join(parent, "home");
    mkdirSync(home);
    writeFileSync(join(home, "agents.json"), JSON.stringify({ agents: { claude: {} } }));
    const bin = join(parent, "home-other", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "claude"), "#!/bin/sh\n", { mode: 0o755 });
    const checks = await runDoctorChecks(baseOptions(home, { path: bin }));
    expect(checks.find((item) => item.code === "agent")?.text).toBe(join(bin, "claude"));
  });

  test("paths under the person's home are shown with ~", async () => {
    const parent = await tempRoot();
    const home = join(parent, ".operad");
    mkdirSync(home);
    writeFileSync(join(home, "agents.json"), JSON.stringify({ agents: { pi: {} } }));
    mkdirSync(join(parent, "repo", ".git"), { recursive: true });
    writeFileSync(join(home, "projects.json"), JSON.stringify({ projects: { p: { path: "../repo" } } }));
    const checks = await runDoctorChecks(baseOptions(home, { userHome: parent }));
    const byCode = new Map(checks.map((item) => [item.code, item]));
    expect(byCode.get("home")).toMatchObject({ path: "~/.operad", text: "~/.operad" });
    expect(byCode.get("store")).toMatchObject({ path: "~/.operad/store.sqlite" });
    expect(byCode.get("project")?.text).toContain("~/repo");
    expect(byCode.get("project-logs")).toMatchObject({ path: "~/.operad/logs/p" });
  });

  test("the command prints its old lines and shapes for the old checks", async () => {
    const home = await baseHome();
    const lines = await runDoctor(baseOptions(home));
    for (const line of lines) expect(Object.keys(line).sort()).toEqual(["check", "detail", "ok"]);
    expect(lines.find((line) => line.check === "agent pi")).toEqual({ ok: true, check: "agent pi", detail: "runs inside the server" });
    expect(lines.find((line) => line.check === "port")).toEqual({ ok: true, check: "port", detail: "8766 is free" });
    expect(lines.map((line) => formatDoctorLine(line))).toEqual(lines.map((line) => (line.ok ? `ok   ${line.check}: ${line.detail}` : `FAIL ${line.check}: ${line.detail}`)));
  });
});
