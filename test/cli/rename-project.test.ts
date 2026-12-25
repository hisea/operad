import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { main, type CliIo } from "../../src/cli/main.ts";
import { startServe } from "../../src/cli/serve.ts";
import { countKeptTrees } from "../../src/projects/cleanup.ts";
import { readExecRun } from "../../src/projects/exec-record.ts";
import { listFlakyTests, trackFlakyTests } from "../../src/projects/flaky.ts";
import { claimCheckRun, isLatestCheckRun, readCheckRecord, saveCheckRecord } from "../../src/projects/state.ts";
import { createSessionToken, verifySessionToken } from "../../src/connection/tokens.ts";
import { archiveFacts, openStore, type JsonObject, type Store } from "../../src/store/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const NOW = Date.UTC(2026, 11, 21, 9, 30, 0);

interface Home {
  readonly root: string;
  readonly home: string;
  readonly old: string;
  readonly fresh: string;
  readonly other: string;
  readonly tokens: Readonly<Record<string, string>>;
}

function collector(): { readonly io: CliIo; readonly out: string[]; readonly err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { write: (text) => out.push(text), error: (text) => err.push(text) }, out, err };
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function task(owner: string, ownerType: string, openerType: string, opener: string): JsonObject {
  return {
    ownerType, ownerId: owner, openerType, openerId: opener, state: "closed", title: "t",
    after: [], queue: "default", checks: [], doneBy: "accept", openerAuthorised: false,
    head: 0, checked: 0, merged: -1, fails: 0, waived: [], accepted: false, prepareRun: 0,
    createdAt: 1, updatedAt: 1,
  };
}

function message(id: string, sender: JsonObject): JsonObject {
  return { id, role: "person", text: "hello", attachments: [], sender };
}

/** A home and a store holding one project, `alpha` in `<root>/code/alpha`, beside another, `beta`. */
async function makeHome(): Promise<Home> {
  const root = await tempRoot();
  const home = join(root, "home");
  const old = join(root, "code", "alpha");
  const fresh = join(root, "code", "gamma");
  const other = join(root, "code", "beta");
  mkdirSync(join(home, "logs", "alpha"), { recursive: true });
  mkdirSync(join(home, "logs", "beta"), { recursive: true });
  writeFileSync(join(home, "logs", "alpha", "t1-check.log"), "check\n");
  writeFileSync(join(home, "logs", "beta", "t3-check.log"), "check\n");
  writeJson(join(home, "projects.json"), { projects: { alpha: { path: old }, beta: { path: other } } });
  writeJson(join(home, "desktop-updates.json"), { project: "alpha", sign: "-" });
  writeJson(join(home, "worker-nodes.json"), {
    nodes: {
      mini: {
        address: "100.64.0.2",
        queues: { checks: { project: "alpha", tree: join(old, ".operad-worktrees") }, docs: { project: "beta", tree: join(other, "x") } },
        projects: ["alpha", "beta"],
        note: "alpha",
      },
    },
  });
  mkdirSync(join(home, "attachments", "project-alpha", "m6"), { recursive: true });
  writeFileSync(join(home, "attachments", "project-alpha", "m6", "0-plan.txt"), "plan\n");
  mkdirSync(join(home, "attachments", "project-beta", "m7"), { recursive: true });
  writeFileSync(join(home, "attachments", "project-beta", "m7", "0-plan.txt"), "plan\n");
  writeJson(join(home, "bots.json"), {
    bots: {
      ada: { agent: "claude", folder: join(old, "notes") },
      bo: { agent: "claude", folder: join(other, "notes") },
      cy: { agent: "claude" },
    },
  });

  const store = openStore({ path: join(home, "store.sqlite"), clock: () => 5 });
  const tokens: Record<string, string> = {};
  try {
    store.put("task", "t1", task("alpha", "project", "session", "alpha-lead"), "test");
    store.put("task", "t2", task("alpha", "project", "chat", "project-alpha"), "test");
    store.put("task", "t3", task("beta", "project", "session", "beta-lead"), "test");
    store.put("task", "t4", task("ada", "bot", "session", "bot-ada"), "test");
    store.put("task-message", "t1/00000000", { text: "go", time: 1, sender: { type: "session", id: "alpha-lead" } }, "test");
    store.put("task-message", "t1/00000001", { text: "ok", time: 2, sender: { type: "person" } }, "test");
    store.put("task-message", "t3/00000000", { text: "go", time: 1, sender: { type: "session", id: "beta-lead" } }, "test");

    const access = { level: "edits" };
    store.put("chat", "project-alpha", { agent: "claude", folder: old, access, createdAt: 1, updatedAt: 1 }, "test");
    store.put("chat", "t1", { agent: "claude", folder: join(old, ".operad-worktrees", "t1"), access, createdAt: 1, updatedAt: 1 }, "test");
    store.put("chat", "project-beta", { agent: "claude", folder: other, access, createdAt: 1, updatedAt: 1 }, "test");
    store.put("chat", "bot-ada-1", { agent: "claude", folder: join(old, "notes"), access, createdAt: 1, updatedAt: 1 }, "test");
    store.append([
      { kind: "chat.message", payload: message("m1", { type: "person" }), cause: "test", object: { type: "chat", id: "project-alpha" } },
      { kind: "chat.message", payload: message("m2", { type: "session", id: "project-alpha" }), cause: "test", object: { type: "chat", id: "project-alpha" } },
      { kind: "chat.message", payload: message("m3", { type: "session", id: "alpha-lead" }), cause: "test", object: { type: "chat", id: "t1" } },
      { kind: "chat.waiting", payload: message("m4", { type: "session", id: "alpha-lead" }), cause: "test", object: { type: "chat", id: "t1" } },
      { kind: "chat.message", payload: message("m5", { type: "session", id: "beta-lead" }), cause: "test", object: { type: "chat", id: "project-beta" } },
      {
        kind: "chat.message",
        payload: { ...message("m6", { type: "person" }), attachments: [{ path: join(home, "attachments", "project-alpha", "m6", "0-plan.txt"), name: "plan.txt", type: "text/plain", size: 5 }] },
        cause: "test",
        object: { type: "chat", id: "project-alpha" },
      },
      {
        kind: "chat.message",
        payload: { ...message("m7", { type: "person" }), attachments: [{ path: join(home, "attachments", "project-beta", "m7", "0-plan.txt"), name: "plan.txt", type: "text/plain", size: 5 }] },
        cause: "test",
        object: { type: "chat", id: "project-beta" },
      },
    ]);

    store.put("kept-task-tree", "t1", { project: "alpha", path: join(old, ".operad-worktrees", "t1") }, "test");
    store.put("kept-task-tree", "t3", { project: "beta", path: join(other, ".operad-worktrees", "t3") }, "test");

    tokens["alpha-lead"] = createSessionToken(store, { session: "alpha-lead", projects: ["alpha", "beta"] }, () => 1).token;
    tokens["project-alpha"] = createSessionToken(store, { session: "project-alpha", projects: ["alpha"] }, () => 1).token;
    tokens["beta-lead"] = createSessionToken(store, { session: "beta-lead", projects: ["beta"] }, () => 1).token;
    tokens["other"] = createSessionToken(store, { session: "other", projects: ["alpha"] }, () => 1).token;
    store.put("mcp-told", "alpha-lead/t1", { key: "done||1|1", reports: 1, questions: [] }, "test");
    store.put("mcp-told", "beta-lead/t3", { key: "done||1|1", reports: 1, questions: [] }, "test");

    store.put("settings-change", "q1", { project: "alpha", chat: "project-alpha", state: "pending", beforeHash: "", after: "{}", createdAt: 1 }, "test");
    store.put("settings-change", "q2", { project: "beta", chat: "project-beta", state: "pending", beforeHash: "", after: "{}", createdAt: 1 }, "test");

    for (const [folder, id] of [[old, "t1"], [other, "t3"]] as const) {
      const project = folder === old ? "alpha" : "beta";
      claimCheckRun(store, folder, id, `run-${id}`, 1);
      saveCheckRecord(store, folder, {
        taskId: id,
        repository: folder,
        revision: 1,
        commit: "abc",
        passed: true,
        work: [],
        changedTree: true,
        log: join(home, "logs", project, `${id}-check.log`),
        at: 1,
      });
      store.put("project-exec-run", `${folder}/${id}`, { link: 1, run: `exec-${id}`, running: false, before: [], made: ["out.txt"] }, "test");
      trackFlakyTests({ store, repository: folder, projectPath: folder, taskId: id, names: ["suite > case"], logText: "", now: 1, env: {} });
    }
    store.put("task-expired", "n1", { tasks: [{ id: "t8", logs: "alpha" }, { id: "t9", logs: "beta" }] }, "test");
    store.put("bot", "ada", { name: "ada", agent: "claude", folder: join(old, "notes"), ownFolder: join(old, "notes") }, "test");
    store.put("bot", "bo", { name: "bo", agent: "claude", folder: join(other, "notes"), ownFolder: join(other, "notes") }, "test");
    store.put("trigger-state", "alpha/news", { noted: true }, "test");
    store.put("trigger-consent", "alpha/news", { approved: ["h"], asks: [] }, "test");
    store.put("trigger-seen", "beta/news/aa", { id: "1", at: 1 }, "test");
    store.put("project-request", "r1", { kind: "add", project: "alpha", path: old, state: "applied" }, "test");
  } finally {
    store.close();
  }
  return { root, home, old, fresh, other, tokens };
}

interface Row {
  readonly key: string;
  readonly data: string;
}

function objectRows(home: string): Map<string, string> {
  const database = new Database(join(home, "store.sqlite"), { readonly: true });
  try {
    const rows = database.query<{ type: string; id: string; data: string }, []>("SELECT type, id, data FROM objects").all();
    return new Map(rows.map((row) => [`${row.type} ${row.id}`, row.data]));
  } finally {
    database.close();
  }
}

function factRows(home: string): readonly Row[] {
  const database = new Database(join(home, "store.sqlite"), { readonly: true });
  try {
    return database
      .query<{ seq: number; kind: string; object_type: string | null; object_id: string | null; payload: string }, []>(
        "SELECT seq, kind, object_type, object_id, payload FROM facts ORDER BY seq",
      )
      .all()
      .map((row) => ({ key: `${row.seq} ${row.kind} ${row.object_type ?? ""} ${row.object_id ?? ""}`, data: row.payload }));
  } finally {
    database.close();
  }
}

function filesOf(home: string): Map<string, string> {
  const found = new Map<string, string>();
  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const name = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(path, name);
      else if (!entry.name.startsWith("store.sqlite")) found.set(name, readFileSync(path, "utf8"));
    }
  };
  walk(home, "");
  return found;
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

function data(store: Store, type: string, id: string): JsonObject | undefined {
  return store.get(type, id)?.data;
}

test("serve rename-project moves a store whose old contents are archived, emptied rows and all", async () => {
  const home = await makeHome();
  const path = join(home.home, "store.sqlite");
  const made = openStore({ path, clock: () => 5 });
  for (const [type, id] of [["chat", "project-alpha"], ["task", "t1"]] as const) {
    const object = made.get(type, id);
    if (object !== undefined) made.put(type, id, { ...object.data, updatedAt: 2 }, "test");
  }
  await archiveFacts({ store: made, folder: join(home.home, "archive", "store"), now: () => NOW });
  const emptied = made.readSync({ object: { type: "chat", id: "project-alpha" } }).filter((fact) => fact.payload === null);
  made.close();
  expect(emptied).toHaveLength(1);

  const io = collector();
  const code = await main(["serve", "rename-project", "alpha", "gamma", "--path", home.fresh], {}, { home: home.home, io: io.io, now: () => NOW });
  expect([code, io.err.join("")]).toEqual([0, ""]);
  const store = openStore({ path });
  const moved = store.readSync({ object: { type: "chat", id: "project-gamma" } });
  expect(moved.filter((fact) => fact.payload === null).map((fact) => fact.seq)).toEqual(emptied.map((fact) => fact.seq));
  expect(store.readSync({ object: { type: "chat", id: "project-alpha" } })).toEqual([]);
  expect(store.get("task", "t1")?.data).toMatchObject({ ownerId: "gamma", updatedAt: 2 });
  store.close();
});

describe("serve rename-project moves a project's id and folder in the home", () => {
  let home: Home;
  let before: Map<string, string>;
  let factsBefore: readonly Row[];
  let filesBefore: Map<string, string>;
  let out: string;
  let code: number;
  let store: Store;

  beforeAll(async () => {
    home = await makeHome();
    before = objectRows(home.home);
    factsBefore = factRows(home.home);
    filesBefore = filesOf(home.home);
    const io = collector();
    code = await main(["serve", "rename-project", "alpha", "gamma", "--path", home.fresh], {}, { home: home.home, io: io.io, now: () => NOW });
    out = io.out.join("");
    expect(io.err.join("")).toBe("");
    store = openStore({ path: join(home.home, "store.sqlite") });
  });

  afterAll(() => {
    store.close();
  });

  test("it copies the store first and prints the copy, the counts and the steps left", () => {
    expect(code).toBe(0);
    const backup = join(home.home, "store.sqlite.before-rename-20261221T093000Z");
    expect(out).toContain(`copied the store to ${backup}`);
    const copy = new Database(backup, { readonly: true });
    try {
      const row = copy.query<{ data: string }, []>("SELECT data FROM objects WHERE type = 'task' AND id = 't1'").get();
      expect(JSON.parse(row?.data ?? "{}")).toMatchObject({ ownerId: "alpha", openerId: "alpha-lead" });
    } finally {
      copy.close();
    }
    expect(out).toContain("  task owners: 2\n");
    expect(out).toContain("  task openers: 2\n");
    expect(out).toContain("  chat message senders: 3\n");
    expect(out).toContain(`mv ${home.old} ${home.fresh}`);
    expect(out).toContain(`git worktree repair ${join(home.fresh, ".operad-worktrees")}/*`);
    expect(out).toContain(`ln -sfn ${join(home.fresh, "skills", "lead")} ~/.claude/skills/lead`);
    expect(out).toContain("claude mcp remove alpha, then claude mcp add gamma");
  });

  test("tasks: owner and opener ids", () => {
    expect(data(store, "task", "t1")).toMatchObject({ ownerId: "gamma", openerId: "gamma-lead" });
    expect(data(store, "task", "t2")).toMatchObject({ ownerId: "gamma", openerType: "chat", openerId: "project-gamma" });
    expect(data(store, "task", "t3")).toMatchObject({ ownerId: "beta", openerId: "beta-lead" });
    expect(data(store, "task", "t4")).toMatchObject({ ownerId: "ada", openerId: "bot-ada" });
  });

  test("task messages: the session senders", () => {
    expect(data(store, "task-message", "t1/00000000")?.["sender"]).toEqual({ type: "session", id: "gamma-lead" });
    expect(data(store, "task-message", "t3/00000000")?.["sender"]).toEqual({ type: "session", id: "beta-lead" });
  });

  test("chat messages: the session senders, in every chat", () => {
    const senders = store
      .readSync({ kinds: ["chat.message", "chat.waiting"] })
      .map((fact) => [(fact.payload as JsonObject)["id"], (fact.payload as JsonObject)["sender"]]);
    expect(senders).toEqual([
      ["m1", { type: "person" }],
      ["m2", { type: "session", id: "project-gamma" }],
      ["m3", { type: "session", id: "gamma-lead" }],
      ["m4", { type: "session", id: "gamma-lead" }],
      ["m5", { type: "session", id: "beta-lead" }],
      ["m6", { type: "person" }],
      ["m7", { type: "person" }],
    ]);
  });

  test("the project chat's attached files: their folder and the paths in its messages", () => {
    const paths = store
      .readSync({ kinds: ["chat.message"] })
      .flatMap((fact) => ((fact.payload as JsonObject)["attachments"] as JsonObject[]).map((item) => item["path"]));
    const moved = join(home.home, "attachments", "project-gamma", "m6", "0-plan.txt");
    expect(paths).toEqual([moved, join(home.home, "attachments", "project-beta", "m7", "0-plan.txt")]);
    // The server reads a chat's file back only from under that chat's own folder.
    expect(moved.startsWith(`${join(home.home, "attachments", "project-gamma")}/`)).toBe(true);
    expect(readFileSync(moved, "utf8")).toBe("plan\n");
    expect(existsSync(join(home.home, "attachments", "project-alpha"))).toBe(false);
    expect(readFileSync(join(home.home, "attachments", "project-beta", "m7", "0-plan.txt"), "utf8")).toBe("plan\n");
  });

  test("worker-nodes.json: what names the project or its folder", () => {
    expect(readJson(join(home.home, "worker-nodes.json"))).toEqual({
      nodes: {
        mini: {
          address: "100.64.0.2",
          queues: { checks: { project: "gamma", tree: join(home.fresh, ".operad-worktrees") }, docs: { project: "beta", tree: join(home.other, "x") } },
          projects: ["gamma", "beta"],
          note: "alpha",
        },
      },
    });
  });

  test("the project chat and its history move to the new id", () => {
    expect(store.get("chat", "project-alpha")).toBeUndefined();
    expect(data(store, "chat", "project-gamma")?.["folder"]).toBe(home.fresh);
    expect(store.readSync({ object: { type: "chat", id: "project-gamma" }, kinds: ["chat.message"] }).length).toBe(3);
    expect(store.readSync({ object: { type: "chat", id: "project-alpha" } }).length).toBe(0);
  });

  test("chat folders under the old folder move; others stay", () => {
    expect(data(store, "chat", "t1")?.["folder"]).toBe(join(home.fresh, ".operad-worktrees", "t1"));
    expect(data(store, "chat", "bot-ada-1")?.["folder"]).toBe(join(home.fresh, "notes"));
    expect(data(store, "chat", "project-beta")?.["folder"]).toBe(home.other);
  });

  test("kept work trees: project and path", () => {
    expect(data(store, "kept-task-tree", "t1")).toEqual({ project: "gamma", path: join(home.fresh, ".operad-worktrees", "t1") });
    expect(data(store, "kept-task-tree", "t3")).toEqual({ project: "beta", path: join(home.other, ".operad-worktrees", "t3") });
    expect(countKeptTrees(join(home.home, "store.sqlite"), "alpha")).toBe(0);
  });

  test("tokens: their sessions and project lists, and they still work", () => {
    expect(verifySessionToken(store, home.tokens["alpha-lead"] ?? "")).toMatchObject({ session: "gamma-lead", projects: ["gamma", "beta"] });
    expect(verifySessionToken(store, home.tokens["project-alpha"] ?? "")).toMatchObject({ session: "project-gamma", projects: ["gamma"] });
    expect(verifySessionToken(store, home.tokens["beta-lead"] ?? "")).toMatchObject({ session: "beta-lead", projects: ["beta"] });
    expect(verifySessionToken(store, home.tokens["other"] ?? "")).toMatchObject({ session: "other", projects: ["gamma"] });
    expect(store.get("mcp-token", "alpha-lead")).toBeUndefined();
  });

  test("what the server noted for the sessions", () => {
    expect([...store.versions("mcp-told").keys()].sort()).toEqual(["beta-lead/t3", "gamma-lead/t1"]);
    expect(data(store, "mcp-told", "gamma-lead/t1")).toEqual({ key: "done||1|1", reports: 1, questions: [] });
  });

  test("settings changes waiting for an answer", () => {
    expect(data(store, "settings-change", "q1")).toMatchObject({ project: "gamma", chat: "project-gamma" });
    expect(data(store, "settings-change", "q2")).toMatchObject({ project: "beta", chat: "project-beta" });
  });

  test("check records and check runs filed by the folder", () => {
    expect(readCheckRecord(store, home.fresh, "t1")).toMatchObject({ repository: home.fresh, passed: true });
    expect(readCheckRecord(store, home.old, "t1")).toBeUndefined();
    expect(isLatestCheckRun(store, home.fresh, "t1", "run-t1")).toBe(true);
    expect(readCheckRecord(store, home.other, "t3")).toMatchObject({ repository: home.other });
  });

  test("command runs filed by the folder", () => {
    expect(readExecRun(store, home.fresh, "t1")).toMatchObject({ run: "exec-t1", made: ["out.txt"] });
    expect(readExecRun(store, home.old, "t1")).toBeUndefined();
    expect(readExecRun(store, home.other, "t3")).toMatchObject({ run: "exec-t3" });
  });

  test("flaky test history filed by the folder", () => {
    expect(listFlakyTests(store, home.fresh).map((record) => record.name)).toEqual(["suite > case"]);
    expect(listFlakyTests(store, home.old)).toEqual([]);
    expect(listFlakyTests(store, home.other).length).toBe(1);
  });

  test("the log folder, the paths into it and the notes of expired tasks' logs", () => {
    expect(existsSync(join(home.home, "logs", "alpha"))).toBe(false);
    expect(readFileSync(join(home.home, "logs", "gamma", "t1-check.log"), "utf8")).toBe("check\n");
    expect(readCheckRecord(store, home.fresh, "t1")?.log).toBe(join(home.home, "logs", "gamma", "t1-check.log"));
    expect(readCheckRecord(store, home.other, "t3")?.log).toBe(join(home.home, "logs", "beta", "t3-check.log"));
    expect(data(store, "task-expired", "n1")).toEqual({ tasks: [{ id: "t8", logs: "gamma" }, { id: "t9", logs: "beta" }] });
  });

  test("bots under the old folder: in the store and in bots.json", () => {
    expect(data(store, "bot", "ada")).toMatchObject({ folder: join(home.fresh, "notes"), ownFolder: join(home.fresh, "notes") });
    expect(data(store, "bot", "bo")).toMatchObject({ folder: join(home.other, "notes") });
    expect(readJson(join(home.home, "bots.json"))).toEqual({
      bots: {
        ada: { agent: "claude", folder: join(home.fresh, "notes") },
        bo: { agent: "claude", folder: join(home.other, "notes") },
        cy: { agent: "claude" },
      },
    });
  });

  test("projects.json: the key and the path, in place", () => {
    const text = readFileSync(join(home.home, "projects.json"), "utf8");
    expect(JSON.parse(text)).toEqual({ projects: { gamma: { path: home.fresh }, beta: { path: home.other } } });
    expect(Object.keys((JSON.parse(text) as { projects: object }).projects)).toEqual(["gamma", "beta"]);
  });

  test("desktop-updates.json names the new id", () => {
    expect(readJson(join(home.home, "desktop-updates.json"))).toEqual({ project: "gamma", sign: "-" });
  });

  test("nothing else changed", () => {
    const after = objectRows(home.home);
    const moved = new Map<string, string>([
      ["chat project-alpha", "chat project-gamma"],
      ["mcp-token alpha-lead", "mcp-token gamma-lead"],
      ["mcp-token project-alpha", "mcp-token project-gamma"],
      ["mcp-told alpha-lead/t1", "mcp-told gamma-lead/t1"],
      ["trigger-consent alpha/news", "trigger-consent gamma/news"],
      ["trigger-state alpha/news", "trigger-state gamma/news"],
      [`project-check ${home.old}/t1`, `project-check ${home.fresh}/t1`],
      [`project-check-run ${home.old}/t1`, `project-check-run ${home.fresh}/t1`],
      [`project-exec-run ${home.old}/t1`, `project-exec-run ${home.fresh}/t1`],
    ]);
    for (const [key, value] of before) {
      if (key.includes(home.old) && key.startsWith("flaky-test ")) moved.set(key, key.replace(home.old, home.fresh));
      void value;
    }
    const changed = new Set([
      "task t1", "task t2", "task-message t1/00000000", "chat t1", "chat bot-ada-1", "kept-task-tree t1",
      "mcp-token other", "settings-change q1", "task-expired n1", "bot ada",
    ]);
    expect([...after.keys()].sort()).toEqual([...before.keys()].map((key) => moved.get(key) ?? key).sort());
    for (const [key, value] of before) {
      if (moved.has(key) || changed.has(key)) continue;
      expect([key, after.get(key)]).toEqual([key, value]);
    }
    // Each changed object has one new put; the other facts are as they were but for the moved chat and senders.
    const facts = factRows(home.home);
    expect(facts.length).toBe(factsBefore.length + moved.size + changed.size);
    const senders = new Set(["m2", "m3", "m4", "m6"]);
    for (const [index, fact] of factsBefore.entries()) {
      const now = facts[index];
      const id = (JSON.parse(fact.data) as JsonObject)["id"];
      if (typeof id === "string" && senders.has(id)) continue;
      if (fact.key.endsWith(" chat project-alpha")) {
        expect(now?.key).toBe(fact.key.replace("project-alpha", "project-gamma"));
        continue;
      }
      if (fact.key.includes(" mcp-token ") || fact.key.includes(" mcp-told ") || fact.key.includes(" trigger-") || fact.key.includes(home.old)) continue;
      expect(now).toEqual(fact);
    }
    // Files: only the four the command names.
    const files = filesOf(home.home);
    for (const [name, text] of filesBefore) {
      if (["projects.json", "desktop-updates.json", "bots.json", "logs/alpha/t1-check.log", "serve.lock", "worker-nodes.json", "attachments/project-alpha/m6/0-plan.txt"].includes(name)) continue;
      expect([name, files.get(name)]).toEqual([name, text]);
    }
    expect(data(store, "project-request", "r1")).toMatchObject({ project: "alpha", path: home.old });
  });

  test("a second run changes nothing and makes no copy", async () => {
    const objects = objectRows(home.home);
    const facts = factRows(home.home);
    const files = filesOf(home.home);
    const copies = readdirSync(home.home).filter((name) => name.includes("before-rename")).length;
    const io = collector();
    expect(await main(["serve", "rename-project", "alpha", "gamma", "--path", home.fresh], {}, { home: home.home, io: io.io, now: () => NOW + 1000 })).toBe(0);
    expect(io.out.join("")).toContain("nothing to move");
    expect(objectRows(home.home)).toEqual(objects);
    expect(factRows(home.home)).toEqual(facts);
    expect(filesOf(home.home)).toEqual(files);
    expect(readdirSync(home.home).filter((name) => name.includes("before-rename")).length).toBe(copies);
  });
});

describe("serve rename-project refuses", () => {
  test("while a server runs on the home, and changes nothing", async () => {
    const home = await makeHome();
    const objects = objectRows(home.home);
    const projects = readFileSync(join(home.home, "projects.json"), "utf8");
    const running = await startServe({ home: home.home, port: 0, log: () => undefined });
    try {
      const io = collector();
      const code = await main(["serve", "rename-project", "alpha", "gamma"], {}, { home: home.home, io: io.io });
      expect(code).toBe(1);
      expect(io.err.join("")).toContain(`a server runs on ${home.home}`);
      expect(io.out.join("")).toBe("");
    } finally {
      await running.stop();
    }
    const after = objectRows(home.home);
    for (const [key, value] of objects) {
      if (key.startsWith("task ") || key.startsWith("chat ") || key.startsWith("mcp-token ")) expect([key, after.get(key)]).toEqual([key, value]);
    }
    expect(readFileSync(join(home.home, "projects.json"), "utf8")).toBe(projects);
    expect(existsSync(join(home.home, "logs", "alpha"))).toBe(true);
    expect(readdirSync(home.home).some((name) => name.includes("before-rename"))).toBe(false);
  });

  test("when the new id is taken in the store, before any change", async () => {
    const home = await makeHome();
    const store = openStore({ path: join(home.home, "store.sqlite") });
    try {
      store.put("chat", "project-gamma", { agent: "claude", folder: home.old, access: { level: "edits" }, createdAt: 1, updatedAt: 1 }, "test");
    } finally {
      store.close();
    }
    const objects = objectRows(home.home);
    const io = collector();
    expect(await main(["serve", "rename-project", "alpha", "gamma"], {}, { home: home.home, io: io.io })).toBe(1);
    expect(io.err.join("")).toContain('the store already has chat "project-gamma"');
    expect(objectRows(home.home)).toEqual(objects);
    expect(readdirSync(home.home).some((name) => name.includes("before-rename"))).toBe(false);
  });

  test("an unknown project and a wrong call", async () => {
    const home = await makeHome();
    const io = collector();
    expect(await main(["serve", "rename-project", "delta", "gamma"], {}, { home: home.home, io: io.io })).toBe(1);
    expect(io.err.join("")).toContain('no project "delta"');
    expect(await main(["serve", "rename-project", "alpha"], {}, { home: home.home, io: io.io })).toBe(2);
  });
});

describe("serve rename-project without --path", () => {
  test("moves the id and leaves what is filed by the folder", async () => {
    const home = await makeHome();
    const io = collector();
    expect(await main(["serve", "rename-project", "alpha", "gamma"], {}, { home: home.home, io: io.io, now: () => NOW })).toBe(0);
    const store = openStore({ path: join(home.home, "store.sqlite") });
    try {
      expect(data(store, "task", "t1")).toMatchObject({ ownerId: "gamma", openerId: "gamma-lead" });
      expect(data(store, "chat", "project-gamma")?.["folder"]).toBe(home.old);
      expect(readCheckRecord(store, home.old, "t1")?.log).toBe(join(home.home, "logs", "gamma", "t1-check.log"));
      expect(data(store, "kept-task-tree", "t1")).toEqual({ project: "gamma", path: join(home.old, ".operad-worktrees", "t1") });
    } finally {
      store.close();
    }
    expect(readJson(join(home.home, "projects.json"))).toEqual({ projects: { gamma: { path: home.old }, beta: { path: home.other } } });
    expect(io.out.join("")).not.toContain("mv ");
  });
});

describe("serve rename-project with the same id and --path", () => {
  test("moves only what is filed by the folder", async () => {
    const home = await makeHome();
    const io = collector();
    expect(await main(["serve", "rename-project", "alpha", "alpha", "--path", home.fresh], {}, { home: home.home, io: io.io, now: () => NOW })).toBe(0);
    const store = openStore({ path: join(home.home, "store.sqlite") });
    try {
      expect(data(store, "task", "t1")).toMatchObject({ ownerId: "alpha", openerId: "alpha-lead" });
      expect(data(store, "chat", "project-alpha")?.["folder"]).toBe(home.fresh);
      expect(readCheckRecord(store, home.fresh, "t1")?.log).toBe(join(home.home, "logs", "alpha", "t1-check.log"));
      expect(data(store, "kept-task-tree", "t1")).toEqual({ project: "alpha", path: join(home.fresh, ".operad-worktrees", "t1") });
    } finally {
      store.close();
    }
    expect(readJson(join(home.home, "projects.json"))).toEqual({ projects: { alpha: { path: home.fresh }, beta: { path: home.other } } });
    expect(readJson(join(home.home, "desktop-updates.json"))).toEqual({ project: "alpha", sign: "-" });
    expect(io.out.join("")).toContain(`moved ${home.old} to ${home.fresh}:`);
    expect(await main(["serve", "rename-project", "alpha", "alpha"], {}, { home: home.home, io: io.io })).toBe(1);
  });
});
