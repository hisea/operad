import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openStore } from "../../src/index.ts";
import { homePaths } from "../../src/platform/home-paths.ts";
import { countKeptTrees } from "../../src/projects/cleanup.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

describe("paths under the home", () => {
  test("are stored relative to it and resolved against the current one", () => {
    const old = homePaths("/one/.operad");
    const now = homePaths("/two/.operad");
    expect(old.stored("/one/.operad/logs/a.log")).toBe("$OPERAD_HOME/logs/a.log");
    expect(old.stored("/one/.operad")).toBe("$OPERAD_HOME");
    expect(old.stored("/one/.operad-other/a")).toBe("/one/.operad-other/a");
    expect(old.stored("a-session-id")).toBe("a-session-id");
    expect(now.read("$OPERAD_HOME/logs/a.log")).toBe("/two/.operad/logs/a.log");
    expect(now.read("$OPERAD_HOME")).toBe("/two/.operad");
  });

  test("an old absolute path is read by what follows the folder named like the home", () => {
    const now = homePaths("/two/.operad");
    expect(now.read("/one/.operad/bots/ada")).toBe("/two/.operad/bots/ada");
    expect(now.read("/two/.operad-next/harness/pi/sessions/s.jsonl")).toBe("/two/.operad/harness/pi/sessions/s.jsonl");
    expect(now.read("/one/.operad-next")).toBe("/two/.operad");
    expect(now.read("/code/repo/.operad-worktrees/t1")).toBe("/code/repo/.operad-worktrees/t1");
    // A project's own `.operad` is not a home.
    expect(now.read("/code/repo/.operad/project.json")).toBe("/code/repo/.operad/project.json");
    expect(now.read("/code/repo/.operad/brief/code.md")).toBe("/code/repo/.operad/brief/code.md");
  });

  test("stored JSON is read with its paths, whether they are relative, under an old home or under this one's own name", () => {
    const now = homePaths("/two/.operad");
    expect(now.parse('{"log":"$OPERAD_HOME/a.log","text":"$OPERAD_HOME"}')).toEqual({ log: "/two/.operad/a.log", text: "$OPERAD_HOME" });
    expect(now.parse('{"log":"/one/.operad/a.log"}')).toEqual({ log: "/two/.operad/a.log" });
    expect(now.parse('{"log":"/one/.operad-next/a.log"}')).toEqual({ log: "/two/.operad/a.log" });
    // A dot in a home's name is that character alone.
    expect(homePaths("/two/a+b.c").parse('{"log":"$OPERAD_HOME/a.log"}')).toEqual({ log: "/two/a+b.c/a.log" });
  });

  test("an old path under a project's own .operad stays, its logs too", async () => {
    const root = await tempRoot();
    const own = join(root, "repo", ".operad");
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, "project.json"), "{}");
    const now = homePaths("/two/.operad");
    expect(now.read(join(own, "logs", "a.log"))).toBe(join(own, "logs", "a.log"));
    expect(now.read(join(root, "gone", ".operad", "logs", "a.log"))).toBe("/two/.operad/logs/a.log");
  });

  test("a project's own .operad is known by dev.json alone, its logs too", async () => {
    const root = await tempRoot();
    const own = join(root, "repo", ".operad");
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, "dev.json"), "{}");
    const now = homePaths("/two/.operad");
    expect(now.read(join(own, "logs", "a.log"))).toBe(join(own, "logs", "a.log"));
  });

  test("a home with a name of its own takes an old path only when it is gone and the new one is there", async () => {
    const root = await tempRoot();
    const home = join(root, "new", "data");
    mkdirSync(join(home, "bots"), { recursive: true });
    mkdirSync(join(root, "kept", "data", "bots"), { recursive: true });
    const paths = homePaths(home);
    expect(paths.read(join(root, "old", "data", "bots"))).toBe(join(home, "bots"));
    expect(paths.read(join(root, "old", "data", "nothing"))).toBe(join(root, "old", "data", "nothing"));
    expect(paths.read(join(root, "kept", "data", "bots"))).toBe(join(root, "kept", "data", "bots"));
  });

  test("the home's real path counts as the home", async () => {
    const root = await tempRoot();
    mkdirSync(join(root, "real", "logs"), { recursive: true });
    symlinkSync(join(root, "real"), join(root, "link"));
    expect(homePaths(join(root, "link")).stored(join(root, "real", "logs"))).toBe("$OPERAD_HOME/logs");
  });

  test("the store keeps path fields relative in rows and facts, and leaves text alone", async () => {
    const root = await tempRoot();
    const home = join(root, ".operad");
    const moved = join(root, "moved", ".operad");
    const data = {
      folder: join(home, "bots"),
      text: join(home, "bots"),
      access: { denyPaths: [join(home, "bots.json"), "**/.env"], writePaths: [join(home, "wiki", "a")], grants: [{ kind: "path", value: join(home, "wiki") }] },
      session: { skills: [join(home, "bots", "ada", "skills")] },
    };
    const store = openStore({ path: join(home, "store.sqlite") });
    const seen: unknown[] = [];
    const unwatch = store.watch((fact) => void seen.push(fact.payload));
    store.put("chat", "c1", data, "test");
    store.append([{ kind: "chat.message", payload: { sessionId: join(home, "s.jsonl") }, cause: "test" }]);
    store.put("kept-task-tree", "t1", { project: "p", path: join(home, "trees", "t1") }, "test");
    expect(seen[0]).toEqual({ data });
    expect(store.get("chat", "c1")?.data).toEqual(data);
    expect(store.list("chat").objects[0]?.data).toEqual(data);
    unwatch();
    store.close();

    const database = new Database(join(home, "store.sqlite"), { readonly: true });
    const row = database.query<{ data: string }, []>("SELECT data FROM objects WHERE type = 'chat'").get();
    const facts = database.query<{ payload: string }, []>("SELECT payload FROM facts ORDER BY seq").all();
    database.close();
    expect(JSON.parse(row?.data ?? "")).toEqual({
      folder: "$OPERAD_HOME/bots",
      text: join(home, "bots"),
      access: { denyPaths: ["$OPERAD_HOME/bots.json", "**/.env"], writePaths: ["$OPERAD_HOME/wiki/a"], grants: [{ kind: "path", value: "$OPERAD_HOME/wiki" }] },
      session: { skills: ["$OPERAD_HOME/bots/ada/skills"] },
    });
    expect(facts[1]?.payload).toBe('{"sessionId":"$OPERAD_HOME/s.jsonl"}');

    mkdirSync(join(home, "trees", "t1"), { recursive: true });
    mkdirSync(join(root, "moved"));
    renameSync(home, moved);
    const reopened = openStore({ path: join(moved, "store.sqlite") });
    expect(reopened.get("chat", "c1")?.data["folder"]).toBe(join(moved, "bots"));
    expect(reopened.readSync({ kinds: ["chat.message"] })[0]?.payload).toEqual({ sessionId: join(moved, "s.jsonl") });
    expect(countKeptTrees(join(moved, "store.sqlite"), "p")).toBe(1);
    reopened.close();
  });

  test("a batch write stores path fields relative, and a filter on one takes the path as it is used", async () => {
    const root = await tempRoot();
    const home = join(root, ".operad");
    const folder = join(home, "bots");
    const store = openStore({ path: join(home, "store.sqlite") });
    store.putMany([{ type: "chat", id: "c1", data: { folder } }], "test");
    expect(store.list("chat", { where: { folder } }).objects.map((object) => object.id)).toEqual(["c1"]);
    store.close();

    const database = new Database(join(home, "store.sqlite"), { readonly: true });
    const row = database.query<{ data: string }, []>("SELECT data FROM objects WHERE type = 'chat'").get();
    database.close();
    expect(row?.data).toBe('{"folder":"$OPERAD_HOME/bots"}');
  });
});
