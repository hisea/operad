import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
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
import { NODE_ID, NODE_TYPE, openStore } from "../../src/index.ts";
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

  test("settings failure messages show paths under the home as ~", async () => {
    const home = await baseHome();
    writeFileSync(join(home, "agents.json"), "{");
    writeFileSync(join(home, "projects.json"), "{");
    writeFileSync(join(home, "listen.json"), "[]");
    writeFileSync(join(home, "bots.json"), "[]");
    writeFileSync(join(home, "telegram.json"), "[]");
    writeFileSync(join(home, "tailnet.json"), "[]");
    const checks = await runDoctorChecks(baseOptions(home));
    const byCode = new Map(checks.map((item) => [item.code, item]));
    for (const [code, file] of [
      ["agents-settings", "agents.json"],
      ["projects-settings", "projects.json"],
      ["listen-settings", "listen.json"],
      ["bots-settings", "bots.json"],
      ["telegram", "telegram.json"],
      ["tailnet", "tailnet.json"],
    ] as const) {
      const text = byCode.get(code)?.text ?? "";
      expect(text, code).toContain(`~/${file}`);
      expect(text, code).not.toContain(home);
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
  test("checks that start a program run side by side and time out", async () => {
    const home = await baseHome();
    const clock = manualClock();
    let hostStarted = false;
    let versionStarted = false;
    const host = hostWith({
      run: () => {
        hostStarted = true;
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
    const checks = await pending;
    const service = checks.find((item) => item.code === "service");
    const server = checks.find((item) => item.code === "server");
    expect(service).toMatchObject({ state: "failed", text: "the service could not be checked in time" });
    expect(server).toMatchObject({ state: "failed", text: "the version could not be told in time" });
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
