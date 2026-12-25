/** A settings change with the real settings watcher, and a server killed between the answer and the write. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  APPLY_CHOICE,
  DECLINE_CHOICE,
  answerSettingsChangeWith,
  FakeAdapter,
  getSettingsChange,
  listSettingsChanges,
  openChats,
  openProjects,
  openRunner,
  openSettingsQuestions,
  openStore,
  projectSettingsPath,
  recordSettingsChange,
  recoverSettingsChanges,
  SETTINGS_TOOLS,
  textHash,
  type AgentsSettings,
  type Fact,
  type Store,
} from "../../src/index.ts";
import type { ToolContext } from "../../src/connection/tools.ts";
import { hookTaskSaves, makeProject } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const CHILD = join(import.meta.dir, "..", "fixtures", "settings-kill-child.ts");
const RECORD_CHILD = join(import.meta.dir, "..", "fixtures", "settings-record-kill-child.ts");

const FAKE_AGENTS: AgentsSettings = {
  agents: { fake: { wallTimeSecs: 600, stallSecs: 600 } },
};

const SETTINGS = {
  defaultQueue: "pi",
  defaultKind: "code",
  queues: { pi: { agents: ["fake"], places: 1 }, checks: { places: 1 } },
  kinds: {
    code: { queue: "pi", brief: "work.md", then: "check" },
    check: { run: ["true"], queue: "checks" },
  },
};

function collector() {
  const lines: string[] = [];
  const waiters: { predicate: (line: string) => boolean; resolve: (line: string) => void }[] = [];
  const log = (line: string): void => {
    lines.push(line);
    for (let index = waiters.length - 1; index >= 0; index -= 1) {
      const waiter = waiters[index];
      if (waiter === undefined || !waiter.predicate(line)) continue;
      waiters.splice(index, 1);
      waiter.resolve(line);
    }
  };
  const next = (predicate: (line: string) => boolean): Promise<string> => {
    const found = lines.find(predicate);
    if (found !== undefined) return Promise.resolve(found);
    return new Promise((resolve) => {
      waiters.push({ predicate, resolve });
    });
  };
  return { lines, log, next };
}

function projectWithBriefs(root: string): string {
  const folder = join(root, "p");
  makeProject(folder, SETTINGS);
  mkdirSync(join(folder, ".operad", "brief"), { recursive: true });
  writeFileSync(join(folder, ".operad", "brief", "work.md"), "work\n");
  return folder;
}

describe("a change the person applies", () => {
  test("the real settings watcher takes it into force without a restart", async () => {
    const root = await tempRoot();
    const folder = projectWithBriefs(root);
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    const path = projectSettingsPath(folder);
    const directory = join(folder, ".operad");
    const fires = new Map<string, (filename: string | null) => void>();
    const collected = collector();
    const store = openStore({ path: join(root, "store.sqlite") });
    hookTaskSaves(store);
    const runner = openRunner({
      store,
      adapters: [new FakeAdapter("fake")],
      agents: FAKE_AGENTS,
      projects: [{ id: "p", path: folder }],
      home,
      watchOptions: {
        watch: (watched, onChange) => {
          fires.set(watched, onChange);
          return () => fires.delete(watched);
        },
        pollMs: 25,
      },
      log: collected.log,
    });
    try {
      const project = runner.served.find((item) => item.id === "p")?.projects;
      if (project === undefined) throw new Error("project p was not served");
      expect(project.settings().queues["pi"]?.places).toBe(1);
      expect(project.settings().kinds?.["approve"]).toBeUndefined();
      const chat = "project-p";
      runner.chats.open({ id: chat, agent: "fake", folder });
      openSettingsQuestions({ store, chats: runner.chats, served: () => runner.served, log: collected.log });
      const context: ToolContext = {
        store,
        chats: runner.chats,
        served: runner.served,
        grant: { session: chat, projects: ["p"], createdAt: 0 },
        log: collected.log,
      };
      const propose = SETTINGS_TOOLS.find((tool) => tool.name === "propose_settings_change");
      if (propose === undefined) throw new Error("no propose tool");
      const before = readFileSync(path, "utf8");
      const receipt = (await propose.run(
        {
          changes: [
            "/queues/pi/places = 2",
            '/kinds/approve = {"person": true}',
            '/kinds/check/then = "approve"',
          ],
        },
        context,
      )) as { question: string };
      expect(readFileSync(path, "utf8")).toBe(before);
      expect(project.settings().queues["pi"]?.places).toBe(1);

      expect(await runner.chats.answerQuestion(chat, receipt.question, { choices: [APPLY_CHOICE] })).toBe(true);
      expect(JSON.parse(readFileSync(path, "utf8")).queues.pi.places).toBe(2);
      fires.get(directory)?.("project.json");
      await collected.next((line) => line.includes(path) && line.includes("settings changed"));
      expect(project.settings().queues["pi"]?.places).toBe(2);
      expect(project.settings().kinds?.["approve"]?.doer).toBe("person");
      expect(project.settings().kinds?.["check"]?.then).toBe("approve");
    } finally {
      await runner.stop();
      store.close();
    }
  });
});

describe("a server killed between the answer and the write", () => {
  test("starting again finishes the change the person approved, once", async () => {
    const root = await tempRoot();
    const folder = projectWithBriefs(root);
    const file = projectSettingsPath(folder);
    const storePath = join(root, "store.sqlite");
    const before = readFileSync(file, "utf8");
    const after = before.replace('"places":1}', '"places":2}');
    expect(after).not.toBe(before);
    const first = openStore({ path: storePath });
    openChats({ store: first, adapters: [new FakeAdapter("fake")] }).open({ id: "project-p", agent: "fake", folder });
    first.close();
    const afterFile = join(root, "after.json");
    writeFileSync(afterFile, after);

    const child = Bun.spawn({
      cmd: ["bun", CHILD, storePath, folder, "project-p", "change-1", join(root, "home"), afterFile],
      stdout: "pipe",
      stderr: "pipe",
    });
    await child.exited;
    expect(child.signalCode, await new Response(child.stderr).text()).toBe("SIGKILL");
    expect(readFileSync(file, "utf8")).toBe(before);

    const store = openStore({ path: storePath });
    try {
      expect(getSettingsChange(store, "change-1")?.state).toBe("approved");
      const chats = openChats({ store, adapters: [new FakeAdapter("fake")] });
      // The answer was recorded before the kill, with nothing written.
      const asked = await chats.get("project-p");
      expect(asked?.pending).toEqual([]);
      expect(asked?.answered.map((item) => [item.id, item.answer.choices])).toEqual([["change-1", [APPLY_CHOICE]]]);
      const lines: string[] = [];
      const projects = openProjects({ store, projectPath: folder, projectId: "p", home: join(root, "home") });
      await openSettingsQuestions({
        store,
        chats,
        served: () => [{ id: "p", projects }],
        log: (line) => lines.push(line),
      }).recover();
      expect(readFileSync(file, "utf8")).toBe(after);
      expect(getSettingsChange(store, "change-1")?.state).toBe("applied");
      const messages = (await chats.get("project-p"))?.messages.map((message) => message.text) ?? [];
      expect(messages).toEqual(["Changed .operad/project.json. The server had started again."]);

      const again = recoverSettingsChanges({ store, file: () => file });
      expect(again).toEqual([]);
      expect(readFileSync(file, "utf8")).toBe(after);
      expect(lines).toEqual([]);
    } finally {
      store.close();
    }
  });

  const CHANGED = "Changed .operad/project.json.";
  const DECLINED = "Did not change .operad/project.json.";
  const OUT_OF_DATE = "Did not change .operad/project.json: the file changed after the proposal.";
  const RESTARTED = " The server had started again.";

  test.each([
    { name: "before the write", killAt: "before-write", choice: APPLY_CHOICE, edited: false, told: `${CHANGED}${RESTARTED}` },
    { name: "before the write, the file edited since", killAt: "before-write", choice: APPLY_CHOICE, edited: true, told: `${OUT_OF_DATE}${RESTARTED}` },
    { name: "after the change was marked written", killAt: "ended", choice: APPLY_CHOICE, edited: false, told: `${CHANGED}${RESTARTED}` },
    { name: "as a refusal was stored", killAt: "answer-end", choice: DECLINE_CHOICE, edited: false, told: `${DECLINED}${RESTARTED}` },
    { name: "as the message to the bot was stored", killAt: "told", choice: APPLY_CHOICE, edited: false, told: CHANGED },
  ])("a bot's own change is told once, with the server killed $name", async ({ killAt, choice, edited, told }) => {
    const root = await tempRoot();
    const folder = projectWithBriefs(root);
    const file = projectSettingsPath(folder);
    const storePath = join(root, "store.sqlite");
    const before = readFileSync(file, "utf8");
    const after = before.replace('"places":1}', '"places":2}');
    const first = openStore({ path: storePath });
    openChats({ store: first, adapters: [new FakeAdapter("fake")] }).open({ id: "bot-ada", agent: "fake", folder });
    first.close();
    const afterFile = join(root, "after.json");
    writeFileSync(afterFile, after);
    const child = Bun.spawn({
      cmd: ["bun", CHILD, storePath, folder, "bot-ada", "change-1", join(root, "home"), afterFile, killAt, "ada", choice],
      stdout: "pipe",
      stderr: "pipe",
    });
    await child.exited;
    expect(child.signalCode, await new Response(child.stderr).text()).toBe("SIGKILL");
    if (edited) writeFileSync(file, before.replace('"remote":null', '"remote":null,"name":"edited"'));

    // Two starts: what the first told is not told again by the second.
    for (const start of [1, 2]) {
      const store = openStore({ path: storePath });
      try {
        const chats = openChats({ store, adapters: [new FakeAdapter("fake")] });
        const projects = openProjects({ store, projectPath: folder, projectId: "p", home: join(root, "home") });
        await openSettingsQuestions({ store, chats, served: () => [{ id: "p", projects }], log: () => {} }).recover();
        const messages = (await chats.get("bot-ada"))?.messages ?? [];
        const said = messages.filter((message) => message.sender?.type === "server");
        expect(said.map((message) => message.text), `start ${start}`).toEqual([told]);
        expect(messages.filter((message) => message.role === "note")).toEqual([]);
        await chats.stop("bot-ada");
      } finally {
        store.close();
      }
    }
  });

  test("killed as the answer's end is stored, the answer and its end are both there", async () => {
    const root = await tempRoot();
    const folder = projectWithBriefs(root);
    const file = projectSettingsPath(folder);
    const storePath = join(root, "store.sqlite");
    const before = readFileSync(file, "utf8");
    const after = before.replace('"places":1}', '"places":2}');
    const first = openStore({ path: storePath });
    openChats({ store: first, adapters: [new FakeAdapter("fake")] }).open({ id: "project-p", agent: "fake", folder });
    first.close();
    const afterFile = join(root, "after.json");
    writeFileSync(afterFile, after);

    const child = Bun.spawn({
      cmd: ["bun", CHILD, storePath, folder, "project-p", "change-1", join(root, "home"), afterFile, "answer-end"],
      stdout: "pipe",
      stderr: "pipe",
    });
    await child.exited;
    expect(child.signalCode, await new Response(child.stderr).text()).toBe("SIGKILL");

    const store = openStore({ path: storePath });
    try {
      // The kill came right after the answer's write, with nothing else run.
      expect(getSettingsChange(store, "change-1")?.state).toBe("approved");
      const chats = openChats({ store, adapters: [new FakeAdapter("fake")] });
      const asked = await chats.get("project-p");
      expect(asked?.pending).toEqual([]);
      expect(asked?.answered.map((item) => [item.id, item.answer.choices])).toEqual([["change-1", [APPLY_CHOICE]]]);
    } finally {
      store.close();
    }
  });

  test("a file edited in the meantime is not overwritten, and a question nobody answered is dropped", async () => {
    const root = await tempRoot();
    const folder = projectWithBriefs(root);
    const file = projectSettingsPath(folder);
    const store = openStore({ path: join(root, "store.sqlite") });
    try {
      const before = readFileSync(file, "utf8");
      const record = (id: string) =>
        recordSettingsChange(store, {
          id,
          project: "p",
          chat: "project-p",
          beforeHash: textHash(before),
          after: before.replace('"places":1}', '"places":2}'),
        });
      record("answered");
      record("asked");
      store.update("settings-change", "answered", (data) => ({ ...data, state: "approved" }), "test:approved");
      const edited = before.replace('"remote":null', '"remote":null,"name":"edited"');
      writeFileSync(file, edited);
      const recovered = recoverSettingsChanges({ store, file: () => file });
      expect(recovered.map((item) => item.outcome)).toEqual(["out-of-date"]);
      expect(readFileSync(file, "utf8")).toBe(edited);
      expect(getSettingsChange(store, "answered")?.state).toBe("out-of-date");
      expect(getSettingsChange(store, "asked")?.state).toBe("expired");
    } finally {
      store.close();
    }
  });

  test("killed after the write but before it was marked, the file is not written twice", async () => {
    const root = await tempRoot();
    const folder = projectWithBriefs(root);
    const file = projectSettingsPath(folder);
    const store = openStore({ path: join(root, "store.sqlite") });
    try {
      const before = readFileSync(file, "utf8");
      const after = before.replace('"places":1}', '"places":2}');
      recordSettingsChange(store, { id: "c", project: "p", chat: "project-p", beforeHash: textHash(before), after });
      store.update("settings-change", "c", (data) => ({ ...data, state: "approved" }), "test:approved");
      writeFileSync(file, after);
      const recovered = recoverSettingsChanges({ store, file: () => file });
      expect(recovered.map((item) => item.outcome)).toEqual(["applied"]);
      expect(readFileSync(file, "utf8")).toBe(after);
      expect(getSettingsChange(store, "c")?.state).toBe("applied");
    } finally {
      store.close();
    }
  });
});

describe("a server killed as a change is stored", () => {
  test("the change is listed, and recovered, with its index", async () => {
    const root = await tempRoot();
    const storePath = join(root, "store.sqlite");
    const child = Bun.spawn({ cmd: ["bun", RECORD_CHILD, storePath, "change-1"], stdout: "pipe", stderr: "pipe" });
    await child.exited;
    expect(child.signalCode, await new Response(child.stderr).text()).toBe("SIGKILL");
    const store = openStore({ path: storePath });
    try {
      expect(getSettingsChange(store, "change-1")?.state).toBe("pending");
      expect(listSettingsChanges(store, "pending").map((record) => record.id)).toEqual(["change-1"]);
      recoverSettingsChanges({ store, file: () => join(root, "none") });
      expect(getSettingsChange(store, "change-1")?.state).toBe("expired");
    } finally {
      store.close();
    }
  });
});

describe("what starting reads", () => {
  test("no settings change reads none of the chats, tasks or their facts", async () => {
    const root = await tempRoot();
    const store = openStore({ path: join(root, "store.sqlite") });
    try {
      for (let index = 0; index < 300; index += 1) {
        store.put(
          "chat",
          `chat-${index}`,
          { agent: "fake", folder: "/work", access: {}, createdAt: 1, updatedAt: 1 },
          "seed",
        );
        store.put("task", `task-${index}`, { state: "done" }, "seed");
        store.append([
          {
            kind: "chat.message",
            payload: { id: `m-${index}`, role: "person", text: "done", attachments: [] },
            cause: "seed",
            object: { type: "chat", id: `chat-${index}` },
          },
          {
            kind: "task.finished",
            payload: { state: "done" },
            cause: "seed",
            object: { type: "task", id: `task-${index}` },
          },
        ]);
      }

      let factsRead = 0;
      let objectsRead = 0;
      let listed = 0;
      const counted: Store = {
        append: (facts, options) => store.append(facts, options),
        read: (options) => {
          const inner = store.read(options);
          return (async function* (): AsyncGenerator<Fact> {
            for await (const fact of inner) {
              factsRead += 1;
              yield fact;
            }
          })();
        },
        readSync: (options) => {
          const facts = store.readSync(options);
          factsRead += facts.length;
          return facts;
        },
        watch: (listener, options) => store.watch(listener, options),
        lastSeq: () => store.lastSeq(),
        put: (type, id, data, cause) => {
          objectsRead += 1;
          return store.put(type, id, data, cause);
        },
        insert: (type, id, data, cause, also) => {
          objectsRead += 1;
          return store.insert(type, id, data, cause, also);
        },
        update: (type, id, change, cause, also) => {
          objectsRead += 1;
          return store.update(type, id, change, cause, also);
        },
        get: (type, id) => {
          objectsRead += 1;
          return store.get(type, id);
        },
        list: (type, options) => {
          const page = store.list(type, options);
          listed += page.objects.length;
          return page;
        },
        purge: (objects, cause) => store.purge(objects, cause),
        archivable: (options) => store.archivable(options),
        emptyFacts: (seqs, beforeCommit) => store.emptyFacts(seqs, beforeCommit),
        remove: (type, id, cause) => {
          objectsRead += 1;
          store.remove(type, id, cause);
        },
        putMany: (writes, cause) => {
          objectsRead += 1;
          return store.putMany(writes, cause);
        },
        versions: (type) => store.versions(type),
        changedIds: (type, after) => store.changedIds(type, after),
        latestSeqs: (type, after) => store.latestSeqs(type, after),
        changeStamp: (type) => store.changeStamp(type),
        snapshot: (work) => store.snapshot(work),
        close: () => store.close(),
      };

      const recovered = recoverSettingsChanges({
        store: counted,
        file: () => {
          throw new Error("no file should be read when there is no settings change");
        },
      });
      expect(recovered).toEqual([]);
      expect(factsRead).toBe(0);
      expect(objectsRead).toBe(0);
      expect(listed).toBe(0);
    } finally {
      store.close();
    }
  });

  test("a finished settings change is not read from its stored record", async () => {
    const root = await tempRoot();
    const store = openStore({ path: join(root, "store.sqlite") });
    try {
      const after = "x".repeat(10_000);
      for (let index = 0; index < 100; index += 1) {
        const id = `finished-${index}`;
        const record = recordSettingsChange(store, {
          id,
          project: "p",
          chat: "project-p",
          beforeHash: textHash("before"),
          after,
        });
        answerSettingsChangeWith({ store, file: () => join(root, "none") }, record, false, []);
      }

      let objectsRead = 0;
      const counted: Store = {
        append: (facts, options) => store.append(facts, options),
        read: (options) => store.read(options),
        readSync: (options) => store.readSync(options),
        watch: (listener, options) => store.watch(listener, options),
        lastSeq: () => store.lastSeq(),
        put: (type, id, data, cause) => store.put(type, id, data, cause),
        insert: (type, id, data, cause, also) => store.insert(type, id, data, cause, also),
        update: (type, id, change, cause, also) => store.update(type, id, change, cause, also),
        get: (type, id) => {
          objectsRead += 1;
          return store.get(type, id);
        },
        list: (type, options) => {
          const page = store.list(type, options);
          objectsRead += page.objects.length;
          return page;
        },
        purge: (objects, cause) => store.purge(objects, cause),
        archivable: (options) => store.archivable(options),
        emptyFacts: (seqs, beforeCommit) => store.emptyFacts(seqs, beforeCommit),
        remove: (type, id, cause) => store.remove(type, id, cause),
        putMany: (writes, cause) => store.putMany(writes, cause),
        versions: (type) => store.versions(type),
        changedIds: (type, after) => store.changedIds(type, after),
        latestSeqs: (type, after) => store.latestSeqs(type, after),
        changeStamp: (type) => store.changeStamp(type),
        snapshot: (work) => store.snapshot(work),
        close: () => store.close(),
      };
      const recovered = recoverSettingsChanges({
        store: counted,
        file: () => {
          throw new Error("no file should be read for a finished settings change");
        },
      });
      expect(recovered).toEqual([]);
      expect(objectsRead).toBe(0);
    } finally {
      store.close();
    }
  });

  test("a settings change recorded before the index facts existed is listed and recovered", async () => {
    const root = await tempRoot();
    const store = openStore({ path: join(root, "store.sqlite") });
    try {
      const before = "before";
      const after = "after";
      const file = join(root, "project.json");
      writeFileSync(file, after);
      store.insert(
        "settings-change",
        "legacy-asked",
        {
          project: "p",
          chat: "project-p",
          state: "pending",
          beforeHash: textHash(before),
          after,
          createdAt: 1,
        },
        "projects:settings-change-proposed",
      );
      store.insert(
        "settings-change",
        "legacy-approved",
        {
          project: "p",
          chat: "project-p",
          state: "approved",
          beforeHash: textHash(before),
          after,
          createdAt: 2,
        },
        "projects:settings-change-proposed",
      );

      expect(listSettingsChanges(store, "pending").map((record) => record.id)).toEqual(["legacy-asked"]);
      const recovered = recoverSettingsChanges({ store, file: () => file });
      expect(recovered.map((item) => [item.record.id, item.outcome])).toEqual([["legacy-approved", "applied"]]);
      expect(getSettingsChange(store, "legacy-asked")?.state).toBe("expired");
      expect(getSettingsChange(store, "legacy-approved")?.state).toBe("applied");
    } finally {
      store.close();
    }
  });
});
