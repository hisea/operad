import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runDoctor, formatDoctorLine, type DoctorOptions } from "../../src/cli/doctor.ts";
import { readHomeProjects } from "../../src/cli/home-projects.ts";
import { homeOf, portOf, DEFAULT_PORT } from "../../src/cli/home.ts";
import { settingsOf } from "../../src/cli/main.ts";
import type { ServiceHost } from "../../src/cli/service.ts";
import { NODE_ID, NODE_TYPE, openStore } from "../../src/index.ts";
import { makeProject } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const host = (running: boolean, installed = true): ServiceHost => ({
  platform: "linux",
  uid: 1,
  userHome: "/nowhere",
  run: () => Promise.resolve({ code: running ? 0 : 3, out: running ? "active\n" : "inactive\n" }),
  write: () => undefined,
  remove: () => undefined, read: () => undefined, list: () => [],
  exists: () => installed,
});

async function lines(home: string, extra: Partial<DoctorOptions> = {}) {
  const found = await runDoctor({
    home,
    port: 8766,
    service: { platform: "linux", label: "l", program: ["bun", "x"], home, port: 8766, path: "" },
    host: host(false, false),
    path: "",
    portFree: () => Promise.resolve(true),
    ...extra,
  });
  return new Map(found.map((line) => [line.check, line]));
}

describe("home and port", () => {
  test("the home defaults to ~/.operad and OPERAD_HOME overrides it; the port defaults to 8766", () => {
    expect(homeOf({})).toMatch(/\/\.operad$/);
    expect(homeOf({ OPERAD_HOME: "/tmp/h" })).toBe("/tmp/h");
    expect(portOf({})).toBe(DEFAULT_PORT);
    expect(portOf({ OPERAD_PORT: "9000" })).toBe(9000);
    expect(() => portOf({ OPERAD_PORT: "x" })).toThrow("OPERAD_PORT");
    expect(settingsOf(["serve", "--home", "/tmp/a", "--port", "1234"], { OPERAD_HOME: "/tmp/b" })).toEqual({
      home: "/tmp/a",
      port: 1234,
    });
  });

  test("projects.json is validated", async () => {
    const root = await tempRoot();
    expect(await readHomeProjects(root)).toEqual({ ok: true, projects: [] });
    writeFileSync(join(root, "projects.json"), JSON.stringify({ projects: { a: { path: "repo" } } }));
    expect(await readHomeProjects(root)).toEqual({ ok: true, projects: [{ id: "a", path: join(root, "repo") }] });
    for (const bad of [{ projects: { a: {} } }, { projects: { "a b": { path: "x" } } }, { projects: { a: { path: "x", more: 1 } } }, { other: 1 }]) {
      writeFileSync(join(root, "projects.json"), JSON.stringify(bad));
      expect((await readHomeProjects(root)).ok).toBe(false);
    }
  });
});

describe("doctor", () => {
  test("an empty home: every check passes and the service is not installed", async () => {
    const root = await tempRoot();
    const home = join(root, "none");
    mkdirSync(join(root, "other"));
    writeFileSync(join(root, "other", "agents.json"), JSON.stringify({ agents: { fake: {} } }));
    const found = await lines(home);
    // No agent is named, so one that is not installed is told of and does not fail.
    expect([...found.values()].filter((line) => !line.ok)).toEqual([]);
    for (const agent of ["claude", "codex", "grok", "agy"]) expect(found.get(`agent ${agent}`)).toMatchObject({ ok: true, detail: "not installed" });
    expect(found.get("agent pi")?.detail).toBe("runs inside the server");
    expect([...(await lines(join(root, "other"))).values()].every((line) => line.ok)).toBe(true);
    expect(found.get("home")?.detail).toContain("does not exist yet");
    expect(found.get("store")?.detail).toContain("none yet");
    expect(found.get("service")?.detail).toBe("not installed, not running");
  });

  test("an agent whose program is not on the path fails; pi runs inside the server", async () => {
    const root = await tempRoot();
    writeFileSync(join(root, "agents.json"), JSON.stringify({ agents: { claude: {}, pi: {}, fake: {} } }));
    const found = await lines(root);
    expect(found.get("agent claude")).toMatchObject({ ok: false, detail: "claude is not on the PATH" });
    expect(found.get("agent pi")?.ok).toBe(true);
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "claude"), "#!/bin/sh\n", { mode: 0o755 });
    expect((await lines(root, { path: bin })).get("agent claude")?.detail).toBe("~/bin/claude");
  });

  test("doctor shows the one line of a failed claude download", async () => {
    const root = await tempRoot();
    writeFileSync(join(root, "agents.json"), JSON.stringify({ agents: { claude: {} } }));
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "claude"), "#!/bin/sh\n", { mode: 0o755 });
    const message = "claude could not be started: its files could not be downloaded: offline";
    mkdirSync(join(root, "plugins"), { recursive: true });
    writeFileSync(join(root, "plugins", "claude-sdk-error.json"), JSON.stringify({ message }));
    expect((await lines(root, { path: bin })).get("agent claude")).toEqual({
      ok: false,
      check: "agent claude",
      detail: message,
    });
  });

  test("an agents file that still has sessions is valid, is told of in one line, and is not rewritten", async () => {
    const root = await tempRoot();
    const text = JSON.stringify({ agents: { claude: { sessions: 2 }, pi: {}, fake: { sessions: 1 } } });
    writeFileSync(join(root, "agents.json"), text);
    expect((await lines(root)).get("agents settings")).toEqual({
      ok: true,
      check: "agents settings",
      detail: 'valid; "sessions" has no effect, so it can be removed (claude, fake)',
    });
    expect(readFileSync(join(root, "agents.json"), "utf8")).toBe(text);
  });

  test("a broken agents file and an unknown agent name are reported", async () => {
    const root = await tempRoot();
    writeFileSync(join(root, "agents.json"), "{");
    expect((await lines(root)).get("agents settings")?.ok).toBe(false);
    writeFileSync(join(root, "agents.json"), JSON.stringify({ agents: { nobody: {} } }));
    expect((await lines(root)).get("agent nobody")?.ok).toBe(false);
  });

  test("the brief line reports readable files, or a missing or unreadable one", async () => {
    const root = await tempRoot();
    const repo = join(root, "repo");
    makeProject(repo, {});
    writeFileSync(join(root, "projects.json"), JSON.stringify({ projects: { p: { path: "repo" } } }));
    expect((await lines(root)).get("project p brief")).toMatchObject({
      ok: false,
      detail: expect.stringContaining(".operad/brief/work.md is missing"),
    });
    mkdirSync(join(repo, ".operad", "brief"), { recursive: true });
    writeFileSync(join(repo, ".operad", "brief", "work.md"), "work\n");
    writeFileSync(join(repo, ".operad", "brief", "review.md"), "review\n");
    expect((await lines(root)).get("project p brief")).toMatchObject({
      ok: true,
      detail: ".operad/brief/work.md and .operad/brief/review.md are readable",
    });
    rmSync(join(repo, ".operad", "brief", "review.md"), { recursive: true });
    mkdirSync(join(repo, ".operad", "brief", "review.md"));
    expect((await lines(root)).get("project p brief")).toMatchObject({
      ok: false,
      detail: expect.stringContaining(".operad/brief/review.md cannot be read"),
    });
    rmSync(join(repo, ".operad", "brief", "review.md"), { recursive: true });
    writeFileSync(join(repo, ".operad", "brief", "review.md"), "review\n");
    rmSync(join(repo, ".operad", "brief", "work.md"));
    mkdirSync(join(repo, ".operad", "brief", "work.md"));
    expect((await lines(root)).get("project p brief")).toMatchObject({
      ok: false,
      detail: expect.stringContaining(".operad/brief/work.md cannot be read"),
    });
  });

  test("the logs line names the home folder and old logs that can be removed by hand", async () => {
    const root = await tempRoot();
    const repo = join(root, "repo");
    makeProject(repo, {});
    writeFileSync(join(root, "projects.json"), JSON.stringify({ projects: { p: { path: "repo" } } }));
    expect((await lines(root)).get("project p logs")).toMatchObject({
      ok: true,
      detail: "~/logs/p",
    });
    mkdirSync(join(repo, ".operad", "logs"), { recursive: true });
    const found = (await lines(root)).get("project p logs");
    expect(found?.detail).toContain("~/logs/p");
    expect(found?.detail).toContain("can be removed by hand");
  });

  test("projects: a missing folder, a folder with no repository, a bad settings file, a good one", async () => {
    const root = await tempRoot();
    mkdirSync(join(root, "plain"));
    makeProject(join(root, "bad"), {});
    writeFileSync(join(root, "bad", ".operad", "project.json"), "{ nope");
    makeProject(join(root, "good"), {});
    writeFileSync(
      join(root, "projects.json"),
      JSON.stringify({
        projects: { gone: { path: "gone" }, plain: { path: "plain" }, bad: { path: "bad" }, good: { path: "good" } },
      }),
    );
    const found = await lines(root);
    expect(found.get("project gone")).toMatchObject({ ok: false, detail: expect.stringContaining("is not a folder") });
    expect(found.get("project plain")).toMatchObject({ ok: false, detail: expect.stringContaining("not a git repository") });
    expect(found.get("project bad")?.ok).toBe(false);
    expect(found.get("project good")).toMatchObject({ ok: true });
  });

  test("tailnet reports off, waiting for login, connected with the address, and Windows has none", async () => {
    const root = await tempRoot();
    const missing = (await lines(root, { tailnetLibrary: () => undefined })).get("tailnet");
    expect(missing).toMatchObject({ ok: true });
    expect(missing?.detail).toContain("off");
    expect(missing?.detail).toContain("not built");
    expect(missing?.detail).toContain("bash scripts/build-libtailscale.sh");
    const present = { tailnetLibrary: () => "/lib/libtailscale.dylib" };
    expect((await lines(root, present)).get("tailnet")).toMatchObject({ ok: true, detail: "off" });
    const store = openStore({ path: join(root, "store.sqlite") });
    try {
      store.put(
        NODE_TYPE,
        NODE_ID,
        { state: "needs login", enabled: true, authUrl: "https://login.example.test/a" },
        "test",
      );
      expect((await lines(root, present)).get("tailnet")).toMatchObject({ ok: true, detail: "waiting for login" });
      store.put(
        NODE_TYPE,
        NODE_ID,
        { state: "running", enabled: true, selfAddress: "100.64.0.7" },
        "test",
      );
      expect((await lines(root, present)).get("tailnet")).toMatchObject({
        ok: true,
        detail: "connected, 100.64.0.7",
      });
      store.put(NODE_TYPE, NODE_ID, { state: "stopped", enabled: false }, "test");
      expect((await lines(root, present)).get("tailnet")).toMatchObject({ ok: true, detail: "off" });
    } finally {
      store.close();
    }
    const windows = await lines(root, { platform: "win32" });
    expect(windows.get("tailnet")?.detail).toContain("not available on Windows yet");
    writeFileSync(join(root, "tailnet.json"), JSON.stringify({ enabled: "yes" }));
    expect((await lines(root, present)).get("tailnet")).toMatchObject({
      ok: false,
      detail: expect.stringContaining("tailnet.json"),
    });
  });

  test("a stored stopped node with a start failure note fails and names the note", async () => {
    const root = await tempRoot();
    const store = openStore({ path: join(root, "store.sqlite") });
    try {
      store.put(
        NODE_TYPE,
        NODE_ID,
        {
          state: "stopped",
          enabled: true,
          hostname: "operad-test",
          note: "the node did not start: the node is not ready",
        },
        "test",
      );
    } finally {
      store.close();
    }
    expect(
      (await lines(root, { tailnetLibrary: () => "/lib/libtailscale.dylib" })).get("tailnet"),
    ).toMatchObject({ ok: false, detail: "the node did not start: the node is not ready" });
  });

  test("listen settings: valid, a bad file and a refused address fail", async () => {
    const root = await tempRoot();
    const interfaces = { en0: [{ address: "192.168.1.20" }] };
    expect((await lines(root, { interfaces })).get("listen settings")).toMatchObject({ ok: true, detail: "valid" });
    writeFileSync(join(root, "listen.json"), JSON.stringify({ addresses: ["192.168.1.20"] }));
    expect((await lines(root, { interfaces })).get("listen settings")).toMatchObject({ ok: true, detail: "valid" });
    writeFileSync(join(root, "listen.json"), JSON.stringify({ addresses: ["8.8.8.8"] }));
    expect((await lines(root, { interfaces })).get("listen settings")).toMatchObject({
      ok: false,
      detail: "cannot listen on addresses[0]: it is not a private address",
    });
    writeFileSync(join(root, "listen.json"), "{");
    expect((await lines(root)).get("listen settings")).toMatchObject({
      ok: false,
      detail: expect.stringContaining("listen.json"),
    });
  });

  test("doctor names a bot with a missing folder", async () => {
    const root = await tempRoot();
    const missing = join(root, "gone");
    writeFileSync(
      join(root, "bots.json"),
      JSON.stringify({ bots: { helper: { folder: missing, agent: "fake" } } }),
    );
    const found = await lines(root);
    expect(found.get("bot helper")).toMatchObject({
      ok: false,
      detail: "~/gone is not a folder",
    });
  });

  test("the store schema: a new store passes, a newer one fails", async () => {
    const root = await tempRoot();
    openStore({ path: join(root, "store.sqlite") }).close();
    expect((await lines(root)).get("store")).toMatchObject({ ok: true, detail: expect.stringContaining("schema") });
    const { Database } = await import("bun:sqlite");
    const database = new Database(join(root, "store.sqlite"));
    database.run("UPDATE schema_version SET version = 99 WHERE id = 1");
    database.close();
    expect((await lines(root)).get("store")?.ok).toBe(false);
  });

  test("the port is free, held by this serve, or held by another program", async () => {
    const root = await tempRoot();
    expect((await lines(root)).get("port")?.detail).toBe("8766 is free");
    expect((await lines(root, { portFree: () => Promise.resolve(false) })).get("port")).toMatchObject({
      ok: false,
      detail: "8766 is held by another program",
    });
    writeFileSync(
      join(root, "serve.json"),
      JSON.stringify({ pid: process.pid, port: 8766, url: "http://127.0.0.1:8766/mcp" }),
    );
    const mine = await lines(root, { portFree: () => Promise.resolve(false), serveAnswers: () => Promise.resolve(true) });
    expect(mine.get("port")).toMatchObject({ ok: true, detail: `8766 is held by this serve (pid ${process.pid})` });
    const silent = await lines(root, { portFree: () => Promise.resolve(false), serveAnswers: () => Promise.resolve(false) });
    expect(silent.get("port")?.ok).toBe(false);
  });

  test("the service is installed and running, or installed and not", async () => {
    const root = await tempRoot();
    expect((await lines(root, { host: host(true) })).get("service")).toMatchObject({ ok: true, detail: "installed, running" });
    expect((await lines(root, { host: host(false) })).get("service")).toMatchObject({ ok: false, detail: "installed, not running" });
  });

  test("a line reads ok or FAIL, the check and the detail", () => {
    expect(formatDoctorLine({ ok: false, check: "port", detail: "taken" })).toBe("FAIL port: taken");
    expect(formatDoctorLine({ ok: true, check: "port", detail: "free" })).toBe("ok   port: free");
  });
});

describe("doctor reads the task links without changing the store", () => {
  test("a store at the previous schema stays byte-identical and keeps its version", async () => {
    const root = await tempRoot();
    const path = join(root, "store.sqlite");
    openStore({ path }).close();
    const { Database } = await import("bun:sqlite");
    const database = new Database(path);
    database.run("UPDATE schema_version SET version = 2 WHERE id = 1");
    database.close();
    const before = readFileSync(path);
    const names = readdirSync(root).sort();
    const found = await lines(root);
    expect(found.get("tasks")).toMatchObject({ ok: true, detail: expect.stringContaining("the next serve moves it") });
    expect(readFileSync(path).equals(before)).toBe(true);
    // A read-only connection to a store in WAL mode may leave its two side files
    // (Linux does and cannot remove them): nothing else appears, and a -wal is empty.
    const after = readdirSync(root).sort();
    expect(after.filter((name) => names.includes(name))).toEqual(names);
    const extra = after.filter((name) => !names.includes(name));
    expect(extra.filter((name) => !["store.sqlite-shm", "store.sqlite-wal"].includes(name))).toEqual([]);
    if (extra.includes("store.sqlite-wal")) expect(statSync(join(root, "store.sqlite-wal")).size).toBe(0);
    const again = new Database(path, { readonly: true });
    expect(again.query<{ version: number }, []>("SELECT version FROM schema_version").get()?.version).toBe(2);
    again.close();
  });

  test("a missing store creates nothing", async () => {
    const root = await tempRoot();
    const found = await lines(root);
    expect(found.get("tasks")).toMatchObject({ ok: true, detail: expect.stringContaining("none yet") });
    expect(readdirSync(root)).not.toContain("store.sqlite");
  });

  test("a store locked by a running server is reported in one line and does not fail", async () => {
    const root = await tempRoot();
    const path = join(root, "store.sqlite");
    openStore({ path }).close();
    const { Database } = await import("bun:sqlite");
    const holder = new Database(path);
    holder.run("PRAGMA journal_mode = DELETE");
    holder.run("BEGIN EXCLUSIVE");
    try {
      const found = await lines(root);
      expect(found.get("tasks")).toMatchObject({ ok: true, detail: expect.stringContaining("task links cannot be read") });
    } finally {
      holder.run("ROLLBACK");
      holder.close();
    }
  });

  test("a server holding the store with a write open still reports", async () => {
    const root = await tempRoot();
    const path = join(root, "store.sqlite");
    const held = openStore({ path });
    const { Database } = await import("bun:sqlite");
    const writer = new Database(path);
    writer.run("BEGIN IMMEDIATE");
    try {
      const found = await lines(root);
      expect(found.get("tasks")).toMatchObject({ ok: true, detail: "no open tasks" });
    } finally {
      writer.run("ROLLBACK");
      writer.close();
      held.close();
    }
  });
});
