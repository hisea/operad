// The desktop app's updates on the server (src/connection/desktop-updates.ts):
// the feed folder served without a token, the settings that turn publishing
// on, and the publisher that runs the publish script after merges.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  DESKTOP_UPDATES_SETTINGS,
  desktopFeedFolder,
  openDesktopPublisher,
  readDesktopUpdatesSettings,
  type PublishRun,
} from "../../src/connection/desktop-updates.ts";
import type { Fact } from "../../src/store/index.ts";
import { cleanupTempRoots } from "../support.ts";
import { httpFixture, raw } from "./http-support.ts";

const roots: string[] = [];
afterAll(cleanupTempRoots);
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function home(): string {
  const root = mkdtempSync(join(tmpdir(), "desktop-updates-"));
  roots.push(root);
  return root;
}

test("serves the feed's files without a token, and nothing outside the feed", async () => {
  const f = await httpFixture();
  try {
    const feed = desktopFeedFolder(f.root);
    mkdirSync(feed, { recursive: true });
    writeFileSync(join(feed, "latest.json"), '{"version":"0.7.12"}');
    writeFileSync(join(feed, "operad-12.nshpkg"), "package");
    writeFileSync(join(f.root, "updates", "desktop", "state.json"), "outside the feed");

    const manifest = await raw(f, "GET", "/updates/desktop/latest.json");
    expect(manifest.status).toBe(200);
    expect(await manifest.json()).toEqual({ version: "0.7.12" });
    expect(manifest.headers.get("cache-control")).toBe("no-store");
    const pkg = await raw(f, "GET", "/updates/desktop/operad-12.nshpkg");
    expect(await pkg.text()).toBe("package");
    expect(pkg.headers.get("cache-control")).toContain("immutable");
    const head = await raw(f, "HEAD", "/updates/desktop/latest.json");
    expect(head.status).toBe(200);

    for (const path of ["/updates/desktop/missing.json", "/updates/desktop/..%2Fstate.json", "/updates/desktop/.hidden", "/updates/desktop/", "/updates/desktop/%"]) {
      expect((await raw(f, "GET", path)).status).toBe(404);
    }
    expect((await raw(f, "POST", "/updates/desktop/latest.json")).status).toBe(405);
    // Every other address still needs a token.
    expect((await raw(f, "GET", "/v1/inbox")).status).toBe(401);
  } finally {
    await f.stop();
  }
});

test("the shipped schema of desktop-updates.json is the one the server reads with", () => {
  const shipped = JSON.parse(readFileSync(resolve(import.meta.dir, "../../src/connection/desktop-updates.schema.json"), "utf8")) as Record<string, unknown>;
  expect({ type: shipped["type"], properties: shipped["properties"], required: shipped["required"], additionalProperties: shipped["additionalProperties"] }).toEqual(DESKTOP_UPDATES_SETTINGS);
});

test("reads desktop-updates.json: missing is off, and a wrong field is refused", async () => {
  const root = home();
  expect(await readDesktopUpdatesSettings(root)).toEqual({ ok: true, settings: undefined });
  writeFileSync(join(root, "desktop-updates.json"), JSON.stringify({ project: "operad", sign: "Developer ID Application: A (T)" }));
  expect(await readDesktopUpdatesSettings(root)).toEqual({ ok: true, settings: { project: "operad", sign: "Developer ID Application: A (T)" } });
  writeFileSync(join(root, "desktop-updates.json"), JSON.stringify({ project: "operad" }));
  const noSign = await readDesktopUpdatesSettings(root);
  expect(noSign.ok ? "" : noSign.message).toContain("needs sign");
  writeFileSync(join(root, "desktop-updates.json"), JSON.stringify({ project: "operad", sign: "-", extra: 1 }));
  const extra = await readDesktopUpdatesSettings(root);
  expect(extra.ok ? "" : extra.message).toContain('unknown field "extra"');
});

/** A store that only lets the test write a fact. */
function factStore(): { watch: (listener: (fact: Fact) => void) => () => void; merged: () => void; listeners: number } {
  const listeners = new Set<(fact: Fact) => void>();
  return {
    watch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    merged: () => {
      for (const listener of listeners) listener({ seq: 1, time: 1, kind: "task", payload: null, cause: "tasks:merged", object: { type: "task", id: "t1" } });
    },
    get listeners() {
      return listeners.size;
    },
  };
}

function settled(root: string, project = "operad"): void {
  writeFileSync(join(root, "desktop-updates.json"), JSON.stringify({ project, sign: "Developer ID Application: Some One (TEAM)" }));
  mkdirSync(join(root, "secrets"), { recursive: true });
  writeFileSync(join(root, "secrets", "desktop-updater.secret"), "not a real key");
}

const PROJECT = { id: "operad", projectPath: "/repo", mainBranch: "main" };

test("publishes nothing without the settings or the key, and says once what is missing", async () => {
  const root = home();
  const store = factStore();
  const runs: string[] = [];
  const logged: string[] = [];
  const run: PublishRun = async (line) => {
    runs.push(line);
    return { exitCode: 0 };
  };
  const publisher = openDesktopPublisher({ home: root, store, projects: () => [PROJECT], log: (line) => logged.push(line), run });
  store.merged();
  await publisher.idle();
  expect(runs).toEqual([]);
  expect(logged).toEqual([]);
  writeFileSync(join(root, "desktop-updates.json"), JSON.stringify({ project: "operad", sign: "-" }));
  store.merged();
  await publisher.idle();
  store.merged();
  await publisher.idle();
  expect(runs).toEqual([]);
  expect(logged).toEqual([`desktop updates: there is no updater key at ${join(root, "secrets", "desktop-updater.secret")}`]);
  publisher.close();
  expect(store.listeners).toBe(0);
});

test("a merge during a run publishes once more after it, and the publish script runs with the project's main branch", async () => {
  const root = home();
  settled(root);
  const store = factStore();
  const runs: string[] = [];
  let finish: () => void = () => undefined;
  let started: () => void = () => undefined;
  let going = 0;
  let mostAtOnce = 0;
  const nextStart = (): Promise<void> => new Promise<void>((done) => (started = done));
  const run: PublishRun = async (line) => {
    runs.push(line);
    going += 1;
    mostAtOnce = Math.max(mostAtOnce, going);
    const ended = new Promise<void>((done) => (finish = done));
    started();
    await ended;
    going -= 1;
    return { exitCode: 0 };
  };
  const publisher = openDesktopPublisher({ home: root, store, projects: () => [PROJECT], log: () => undefined, run, script: "/server/scripts/desktop-publish.ts" });
  let starting = nextStart();
  store.merged();
  await starting;
  expect(runs).toHaveLength(1);
  // Two merges while it runs make one more run, not two.
  store.merged();
  store.merged();
  expect(runs).toHaveLength(1);
  starting = nextStart();
  finish();
  await starting;
  expect(runs).toHaveLength(2);
  finish();
  await publisher.idle();
  expect(runs).toHaveLength(2);
  expect(mostAtOnce).toBe(1);
  const line = runs[0] ?? "";
  expect(line).toContain("'/server/scripts/desktop-publish.ts' '--repo' '/repo' '--commit' 'main'");
  expect(line).toContain(`'--feed' '${join(root, "updates", "desktop", "feed")}'`);
  expect(line).toContain("'--sign' 'Developer ID Application: Some One (TEAM)'");
  publisher.close();
});

test("runs the script in a process of its own, its output in the project's log, and stops it on close", async () => {
  const root = home();
  settled(root);
  const script = join(root, "publish.ts");
  writeFileSync(script, 'console.log("args", JSON.stringify(process.argv.slice(2)));\n');
  const store = factStore();
  const logged: string[] = [];
  const publisher = openDesktopPublisher({ home: root, store, projects: () => [{ ...PROJECT, projectPath: root }], log: (line) => logged.push(line), script });
  publisher.request();
  await publisher.idle();
  const log = readFileSync(join(root, "logs", "operad", "desktop-updates.log"), "utf8");
  expect(log).toContain('"--sign","Developer ID Application: Some One (TEAM)"');
  expect(logged).toEqual([]);

  writeFileSync(script, "process.exit(3);\n");
  publisher.request();
  await publisher.idle();
  expect(logged.join("\n")).toContain("publishing failed (exit 3)");
  publisher.close();
  publisher.request();
  await publisher.idle();
  expect(logged).toHaveLength(1);
});

test("a server the desktop app carries publishes nothing and says so once", async () => {
  const root = home();
  const server = join(root, "server");
  mkdirSync(server);
  writeFileSync(join(server, "server.json"), JSON.stringify({ version: "1.0.0" }));
  writeFileSync(join(root, "desktop-updates.json"), JSON.stringify({ project: "operad", sign: "-" }));
  const lines: string[] = [];
  const ran: string[] = [];
  const publisher = openDesktopPublisher({
    home: root,
    root: server,
    store: { watch: () => () => {} },
    projects: () => [{ id: "operad", projectPath: root, mainBranch: "main" }],
    log: (line) => lines.push(line),
    run: (line) => (ran.push(line), Promise.resolve({ exitCode: 0 })),
  });
  publisher.request();
  await publisher.idle();
  publisher.request();
  await publisher.idle();
  publisher.close();
  expect(ran).toEqual([]);
  expect(lines).toEqual(["desktop updates: this server came with the desktop app and publishes no updates of it"]);
});
