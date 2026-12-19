/** Settings files are watched and their valid changes apply without a server restart. */

import { afterAll, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  agentsSettingsPath,
  botsSettingsPath,
  defaultBrief,
  homeProjectsPath,
  openFileWatchCount,
  openRunner,
  openStore,
  projectSettingsPath,
  readAgentsSettings,
  type AgentAdapter,
  type AgentResumeRequest,
  type AgentSession,
  type AgentStartRequest,
  type AgentsSettings,
  type RunnerOptions,
} from "../../src/index.ts";
import { runDoctor } from "../../src/cli/doctor.ts";
import type { ServiceHost } from "../../src/cli/service.ts";
import { AwaitedAdapter, commitFile, git, hookTaskSaves, makeProject, until } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, manualClock, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

interface LogWaiter {
  readonly predicate: (line: string) => boolean;
  readonly resolve: (line: string) => void;
}

function logCollector(): {
  readonly lines: string[];
  readonly log: (line: string) => void;
  readonly next: (predicate: (line: string) => boolean) => Promise<string>;
} {
  const lines: string[] = [];
  const waiters: LogWaiter[] = [];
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

const fakeAgents = (sessions = 10): AgentsSettings => ({
  agents: { fake: { sessions, wallTimeSecs: 600, stallSecs: 600 } },
});

function writeProjectSettings(
  folder: string,
  value: Record<string, unknown>,
): void {
  writeFileSync(
    join(folder, ".operad", "project.json"),
    JSON.stringify({ remote: null, ...value }),
  );
}

function injectedWatch() {
  const fires = new Map<string, ((filename: string | null) => void)[]>();
  return {
    watchOptions: {
      watch: (watched: string, onChange: (filename: string | null) => void) => {
        const list = fires.get(watched) ?? [];
        list.push(onChange);
        fires.set(watched, list);
        return () => {
          const index = list.indexOf(onChange);
          if (index >= 0) list.splice(index, 1);
        };
      },
      repeat: () => () => undefined,
    },
    fire: (path: string): void => {
      for (const onChange of [...(fires.get(dirname(path)) ?? [])]) {
        onChange(basename(path));
      }
    },
  };
}

function openSettingsWorld(options: {
  readonly root: string;
  readonly home?: string | undefined;
  readonly projects?: readonly string[] | undefined;
  readonly agents?: AgentsSettings | undefined;
  readonly adapters?: readonly AgentAdapter[] | undefined;
  readonly adaptersFor?: RunnerOptions["adaptersFor"];
  readonly clock?: RunnerOptions["clock"];
  readonly watchOptions?: RunnerOptions["watchOptions"];
}) {
  const store = openStore({ path: join(options.root, "store.sqlite") });
  hookTaskSaves(store);
  const given = options.adapters?.[0];
  const adapter = given instanceof AwaitedAdapter ? given : new AwaitedAdapter("fake");
  const adapters = options.adapters ?? [adapter];
  const collector = logCollector();
  const names = options.projects ?? ["p"];
  const home = options.home ?? join(options.root, "home");
  mkdirSync(home, { recursive: true });
  const runner = openRunner({
    store,
    adapters,
    ...(options.adaptersFor === undefined ? {} : { adaptersFor: options.adaptersFor }),
    agents: options.agents ?? fakeAgents(),
    projects: names.map((id) => ({ id, path: join(options.root, id) })),
    home,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.watchOptions === undefined ? {} : { watchOptions: options.watchOptions }),
    log: collector.log,
  });
  const project = (id = names[0] ?? "p") => {
    const found = runner.served.find((item) => item.id === id);
    if (found === undefined) throw new Error(`no project ${id}`);
    return found.projects;
  };
  const open = (title: string, rules: Record<string, unknown> = {}, id = names[0] ?? "p") =>
    project(id).openTask({
      id: title,
      owner: { type: "project", id },
      opener: { type: "session", id: "lead" },
      title,
      message: `do ${title}`,
      rules,
    });
  return {
    store,
    adapter,
    runner,
    logged: collector.lines,
    nextLog: collector.next,
    project,
    open,
  };
}

class ModelAdapter extends AwaitedAdapter {
  private model: string | undefined;
  readonly models: (string | undefined)[] = [];

  constructor(model: string | undefined) {
    super("fake");
    this.model = model;
  }

  setModel(model: string | undefined): void {
    this.model = model;
  }

  override async start(request: AgentStartRequest): Promise<AgentSession> {
    this.models.push(this.model);
    return super.start(request);
  }

  override async resume(request: AgentResumeRequest): Promise<AgentSession> {
    this.models.push(this.model);
    return super.resume(request);
  }
}

describe("live settings changes", () => {
  test("raising a queue's places lets a queued task start without a restart", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    makeProject(folder, {
      checks: ["true"],
      doneBy: "accept",
      queues: { default: { agents: ["fake"], places: 1 } },
    });
    const watch = injectedWatch();
    const w = openSettingsWorld({ root, home, watchOptions: watch.watchOptions });
    try {
      const one = w.open("a");
      const two = w.open("b");
      await w.adapter.session();
      expect(w.runner.tasks.get(one.id)?.state).toBe("working");
      expect(w.runner.tasks.get(two.id)?.state).toBe("queued");

      writeProjectSettings(folder, {
        checks: ["true"],
        doneBy: "accept",
        queues: { default: { agents: ["fake"], places: 2 } },
      });
      const path = projectSettingsPath(folder);
      watch.fire(path);
      const line = await w.nextLog((item) => item.includes(path));
      expect(line).toContain(path);

      await w.adapter.session();
      expect(w.runner.tasks.get(two.id)?.state).toBe("working");
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("lowering a queue's places stops no running task", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    makeProject(folder, {
      checks: ["true"],
      doneBy: "accept",
      queues: { default: { agents: ["fake"], places: 2 } },
    });
    const watch = injectedWatch();
    const w = openSettingsWorld({ root, home, watchOptions: watch.watchOptions });
    try {
      w.open("a");
      w.open("b");
      w.open("c");
      const first = await w.adapter.session();
      const second = await w.adapter.session();
      expect(w.runner.tasks.get("a")?.state).toBe("working");
      expect(w.runner.tasks.get("b")?.state).toBe("working");
      expect(w.runner.tasks.get("c")?.state).toBe("queued");

      writeProjectSettings(folder, {
        checks: ["true"],
        doneBy: "accept",
        queues: { default: { agents: ["fake"], places: 1 } },
      });
      watch.fire(projectSettingsPath(folder));
      await w.nextLog((item) => item.includes(projectSettingsPath(folder)));

      expect(w.project().settings().queues["default"]?.places).toBe(1);
      expect(w.runner.tasks.get("a")?.state).toBe("working");
      expect(w.runner.tasks.get("b")?.state).toBe("working");
      expect(w.runner.tasks.get("c")?.state).toBe("queued");
      expect(first.stopCalls).toBe(0);
      expect(second.stopCalls).toBe(0);
      expect(w.adapter.sessions).toHaveLength(2);
      w.runner.tasks.close("b");
      expect(w.runner.tasks.canStart("c")).toEqual({
        ok: false,
        reason: 'queue "default" is full',
        blockedBy: "queue",
      });
      expect(w.runner.tasks.get("a")?.state).toBe("working");
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a changed model is used by the next session started", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    makeProject(folder, {
      checks: ["true"],
      doneBy: "accept",
      queues: { default: { agents: ["fake"], places: 2 } },
    });
    const agentsPath = agentsSettingsPath(home);
    const agents = (model: string): Record<string, unknown> => ({
      agents: {
        fake: { sessions: 2, wallTimeSecs: 600, stallSecs: 600, model },
      },
    });
    writeFileSync(agentsPath, JSON.stringify(agents("first")));
    const read = await readAgentsSettings(home);
    if (!read.ok) throw new Error(read.message);
    const adapter = new ModelAdapter("first");
    const watch = injectedWatch();
    const w = openSettingsWorld({
      root,
      home,
      agents: read.settings,
      adapters: [adapter],
      watchOptions: watch.watchOptions,
    });
    try {
      w.open("a");
      const first = await w.adapter.session();
      expect(adapter.models[0]).toBe("first");

      writeFileSync(agentsPath, JSON.stringify(agents("second")));
      watch.fire(agentsPath);
      const line = await w.nextLog((item) => item.includes(agentsPath));
      expect(line).toContain(agentsPath);

      w.open("b");
      await w.adapter.session();
      expect(adapter.models).toEqual(["first", "second"]);
      expect(first.stopCalls).toBe(0);
      expect(w.runner.tasks.get("a")?.state).toBe("working");
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("an invalid file keeps the old settings and doctor names it", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    makeProject(folder, {
      checks: ["true"],
      doneBy: "accept",
      defaultQueue: "review",
      queues: { review: { agents: ["fake"], places: 2 } },
    });
    writeFileSync(
      homeProjectsPath(home),
      JSON.stringify({ projects: { p: { path: folder } } }),
    );
    const watch = injectedWatch();
    const w = openSettingsWorld({ root, home, watchOptions: watch.watchOptions });
    try {
      w.open("a", { queue: "review" });
      w.open("b", { queue: "review" });
      w.open("c", { queue: "review" });
      await w.adapter.session();
      await w.adapter.session();
      expect(w.runner.tasks.get("c")?.state).toBe("queued");

      writeFileSync(projectSettingsPath(folder), "{ nope");
      const path = projectSettingsPath(folder);
      watch.fire(path);
      const line = await w.nextLog((item) => item.includes(path));
      expect(line).toContain(path);
      expect(line).toContain("not valid JSON");

      expect(w.project().settings().queues["review"]?.places).toBe(2);
      expect(w.runner.tasks.get("a")?.state).toBe("working");
      expect(w.runner.tasks.get("b")?.state).toBe("working");
      expect(w.runner.tasks.get("c")?.state).toBe("queued");

      const host: ServiceHost = {
        platform: "linux",
        uid: 1,
        userHome: "/nowhere",
        run: () => Promise.resolve({ code: 3, out: "inactive\n" }),
        write: () => undefined,
        remove: () => undefined,
        exists: () => false,
      };
      const lines = await runDoctor({
        home,
        port: 8766,
        service: {
          platform: "linux",
          label: "l",
          program: ["bun", "x"],
          home,
          port: 8766,
          path: "",
        },
        host,
        path: "",
        portFree: () => Promise.resolve(true),
      });
      const projectLine = lines.find((item) => item.check === "project p");
      expect(projectLine?.ok).toBe(false);
      expect(projectLine?.detail).toContain(path);
      expect(projectLine?.detail).toContain("not valid JSON");
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a new project in projects.json can take a task", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    for (const id of ["p", "q"]) {
      makeProject(join(root, id), {
        checks: ["true"],
        doneBy: "accept",
        queues: { default: { agents: ["fake"], places: 1 } },
      });
    }
    const projectsPath = homeProjectsPath(home);
    writeFileSync(
      projectsPath,
      JSON.stringify({ projects: { p: { path: join(root, "p") } } }),
    );
    const watch = injectedWatch();
    const w = openSettingsWorld({ root, home, watchOptions: watch.watchOptions });
    try {
      writeFileSync(
        projectsPath,
        JSON.stringify({
          projects: {
            p: { path: join(root, "p") },
            q: { path: join(root, "q") },
          },
        }),
      );
      watch.fire(projectsPath);
      const line = await w.nextLog((item) => item.includes(projectsPath));
      expect(line).toContain(projectsPath);
      expect(w.runner.served.map((item) => item.id)).toContain("q");

      const added = w.open("b", {}, "q");
      await w.adapter.session();
      expect(w.runner.tasks.get(added.id)?.state).toBe("working");
      expect(w.runner.tasks.get(added.id)?.owner).toEqual({ type: "project", id: "q" });

      writeFileSync(
        projectsPath,
        JSON.stringify({ projects: { q: { path: join(root, "q") } } }),
      );
      watch.fire(projectsPath);
      await w.nextLog(
        (item) => item.includes(projectsPath) && w.runner.served.every((served) => served.id !== "p"),
      );
      expect(w.runner.served.map((item) => item.id)).toEqual(["q"]);
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a removed project takes no new task and its working task is not killed", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    makeProject(folder, {
      checks: ["true"],
      doneBy: "checks",
      queues: { default: { agents: ["fake"], places: 1 } },
    });
    const projectsPath = homeProjectsPath(home);
    writeFileSync(
      projectsPath,
      JSON.stringify({ projects: { p: { path: folder } } }),
    );
    const watch = injectedWatch();
    const w = openSettingsWorld({ root, home, watchOptions: watch.watchOptions });
    try {
      const removed = w.project();
      const running = w.open("a");
      const queued = w.open("b");
      const session = await w.adapter.session();
      expect(w.runner.tasks.get(running.id)?.state).toBe("working");
      expect(w.runner.tasks.get(queued.id)?.state).toBe("queued");
      const beforeRemoval = openFileWatchCount();

      writeFileSync(projectsPath, JSON.stringify({ projects: {} }));
      watch.fire(projectsPath);
      await w.nextLog(
        (item) => item.includes(projectsPath) && w.runner.served.length === 0,
      );
      expect(w.runner.served).toEqual([]);
      expect(openFileWatchCount()).toBe(beforeRemoval - 1);
      expect(w.runner.tasks.get(running.id)?.state).toBe("working");
      expect(session.stopCalls).toBe(0);
      expect(w.runner.tasks.get(queued.id)).toMatchObject({
        state: "queued",
        reason: 'project "p" is not served',
      });

      const added = removed.openTask({
        id: "c",
        owner: { type: "project", id: "p" },
        opener: { type: "session", id: "lead" },
        title: "c",
        message: "do c",
        rules: {},
      });
      expect(added).toMatchObject({
        state: "queued",
        reason: 'project "p" is not served',
      });
      expect(() => removed.tasks.start("c")).toThrow('project "p" is not served');
      w.runner.tick();
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      expect(w.runner.tasks.get("c")?.state).toBe("queued");
      expect(w.adapter.sessions).toHaveLength(1);

      commitFile(session.request.cwd, "done.txt");
      session.end("done");
      const ended = await until(
        w.store,
        () => w.runner.tasks.get(running.id),
        (task) => task.state === "done",
      );
      expect(ended.state).toBe("done");
      expect(git(folder, ["show", "main:done.txt"])).toBe("work");
      expect(w.runner.tasks.get(queued.id)?.state).toBe("queued");
      expect(w.runner.tasks.get("c")?.state).toBe("queued");
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("watches stop when the server stops", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    makeProject(folder, {
      checks: ["true"],
      doneBy: "accept",
      queues: { default: { agents: ["fake"], places: 1 } },
    });
    const before = openFileWatchCount();
    const w = openSettingsWorld({ root, home });
    try {
      expect(openFileWatchCount()).toBe(before + 4);
      await w.runner.stop();
      expect(openFileWatchCount()).toBe(before);
      const lines = w.logged.length;
      writeFileSync(homeProjectsPath(home), JSON.stringify({ projects: {} }));
      writeFileSync(agentsSettingsPath(home), "{ nope");
      writeFileSync(
        projectSettingsPath(folder),
        JSON.stringify({ remote: null, queues: { default: { agents: ["fake"], places: 2 } } }),
      );
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      expect(w.logged.length).toBe(lines);
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a file replaced by write-and-rename still applies", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    makeProject(folder, {
      checks: ["true"],
      doneBy: "accept",
      queues: { default: { agents: ["fake"], places: 1 } },
    });
    const directory = join(folder, ".operad");
    const fires = new Map<string, (filename: string | null) => void>();
    const w = openSettingsWorld({
      root,
      home,
      watchOptions: {
        watch: (watched, onChange) => {
          fires.set(watched, onChange);
          return () => fires.delete(watched);
        },
        repeat: () => () => undefined,
      },
    });
    try {
      w.open("a");
      w.open("b");
      await w.adapter.session();
      expect(w.runner.tasks.get("b")?.state).toBe("queued");
      const path = projectSettingsPath(folder);
      const replacement = join(directory, "project.json.next");
      writeFileSync(
        replacement,
        JSON.stringify({
          remote: null,
          checks: ["true"],
          doneBy: "accept",
          queues: { default: { agents: ["fake"], places: 2 } },
        }),
      );
      renameSync(replacement, path);
      fires.get(directory)?.("project.json");
      await w.nextLog((item) => item.includes(path));
      await w.adapter.session();
      expect(w.runner.tasks.get("b")?.state).toBe("working");
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a half-written file is invalid for that read and the final write applies", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    makeProject(folder, {
      checks: ["true"],
      doneBy: "accept",
      queues: { default: { agents: ["fake"], places: 1 } },
    });
    const watch = injectedWatch();
    const w = openSettingsWorld({ root, home, watchOptions: watch.watchOptions });
    try {
      w.open("a");
      w.open("b");
      await w.adapter.session();
      const path = projectSettingsPath(folder);
      writeFileSync(path, '{"remote":null,"queues":{');
      watch.fire(path);
      const invalid = await w.nextLog(
        (item) => item.includes(path) && item.includes("not valid JSON"),
      );
      expect(invalid).toContain(path);
      expect(w.project().settings().queues["default"]?.places).toBe(1);
      expect(w.runner.tasks.get("b")?.state).toBe("queued");

      writeProjectSettings(folder, {
        checks: ["true"],
        doneBy: "accept",
        queues: { default: { agents: ["fake"], places: 2 } },
      });
      watch.fire(path);
      await w.nextLog(
        (item) =>
          item.includes(path) &&
          w.project().settings().queues["default"]?.places === 2,
      );
      expect(w.project().settings().queues["default"]?.places).toBe(2);
      await w.adapter.session();
      expect(w.runner.tasks.get("b")?.state).toBe("working");
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("two quick changes end with the last applied", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    makeProject(folder, {
      checks: ["true"],
      doneBy: "accept",
      queues: { default: { agents: ["fake"], places: 1 } },
    });
    const watch = injectedWatch();
    const w = openSettingsWorld({ root, home, watchOptions: watch.watchOptions });
    try {
      w.open("a");
      w.open("b");
      w.open("c");
      await w.adapter.session();
      const path = projectSettingsPath(folder);
      writeProjectSettings(folder, {
        checks: ["true"],
        doneBy: "accept",
        queues: { default: { agents: ["fake"], places: 2 } },
      });
      writeProjectSettings(folder, {
        checks: ["true"],
        doneBy: "accept",
        queues: { default: { agents: ["fake"], places: 3 } },
      });
      watch.fire(path);
      watch.fire(path);
      await w.nextLog(
        (item) =>
          item.includes(path) &&
          w.project().settings().queues["default"]?.places === 3,
      );
      expect(w.project().settings().queues["default"]?.places).toBe(3);
      await w.adapter.session();
      await w.adapter.session();
      expect(w.runner.tasks.get("b")?.state).toBe("working");
      expect(w.runner.tasks.get("c")?.state).toBe("working");
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("projects.json re-reads on the injected clock when no directory event arrives", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    for (const id of ["p", "q"]) {
      makeProject(join(root, id), {
        checks: ["true"],
        doneBy: "accept",
        queues: { default: { agents: ["fake"], places: 1 } },
      });
    }
    const projectsPath = homeProjectsPath(home);
    writeFileSync(
      projectsPath,
      JSON.stringify({ projects: { p: { path: join(root, "p") } } }),
    );
    const clock = manualClock();
    const w = openSettingsWorld({
      root,
      home,
      clock,
      watchOptions: { watch: () => () => undefined, pollMs: 60_000 },
    });
    try {
      writeFileSync(
        projectsPath,
        JSON.stringify({
          projects: {
            p: { path: join(root, "p") },
            q: { path: join(root, "q") },
          },
        }),
      );
      expect(w.runner.served.map((item) => item.id)).toEqual(["p"]);
      clock.advance(60_000);
      await w.nextLog(
        (item) =>
          item.includes(projectsPath) &&
          w.runner.served.some((served) => served.id === "q"),
      );
      expect(w.runner.served.map((item) => item.id)).toEqual(["p", "q"]);
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a project added while the server runs gets the default briefs without overwriting its own", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    for (const id of ["p", "q", "r"]) {
      makeProject(join(root, id), {
        checks: ["true"],
        doneBy: "accept",
        queues: { default: { agents: ["fake"], places: 1 } },
      });
    }
    const custom = join(root, "r", ".operad", "brief", "work.md");
    mkdirSync(join(root, "r", ".operad", "brief"), { recursive: true });
    writeFileSync(custom, "my work brief\n");
    const projectsPath = homeProjectsPath(home);
    writeFileSync(
      projectsPath,
      JSON.stringify({ projects: { p: { path: join(root, "p") } } }),
    );
    const watch = injectedWatch();
    const w = openSettingsWorld({ root, home, watchOptions: watch.watchOptions });
    try {
      writeFileSync(
        projectsPath,
        JSON.stringify({
          projects: {
            p: { path: join(root, "p") },
            q: { path: join(root, "q") },
            r: { path: join(root, "r") },
          },
        }),
      );
      watch.fire(projectsPath);
      await w.nextLog(
        (item) => item.includes(projectsPath) && w.runner.served.length === 3,
      );
      expect(readFileSync(join(root, "q", ".operad", "brief", "work.md"), "utf8")).toBe(
        defaultBrief("work"),
      );
      expect(readFileSync(join(root, "q", ".operad", "brief", "review.md"), "utf8")).toBe(
        defaultBrief("review"),
      );
      expect(readFileSync(custom, "utf8")).toBe("my work brief\n");
      expect(readFileSync(join(root, "r", ".operad", "brief", "review.md"), "utf8")).toBe(
        defaultBrief("review"),
      );
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a good read after a failed read logs once, and an ordinary good read does not", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    makeProject(folder, {
      checks: ["true"],
      doneBy: "accept",
      queues: { default: { agents: ["fake"], places: 1 } },
    });
    const path = projectSettingsPath(folder);
    const directory = join(folder, ".operad");
    const clock = manualClock();
    const fires = new Map<string, (filename: string | null) => void>();
    const w = openSettingsWorld({
      root,
      home,
      clock,
      watchOptions: {
        watch: (watched, onChange) => {
          fires.set(watched, onChange);
          return () => fires.delete(watched);
        },
        pollMs: 25,
      },
    });
    const valid = (places: number): string =>
      JSON.stringify({
        remote: null,
        checks: ["true"],
        doneBy: "accept",
        queues: { default: { agents: ["fake"], places } },
      });
    const places = (): number | undefined =>
      w.project().settings().queues["default"]?.places;
    try {
      writeFileSync(path, valid(2));
      fires.get(directory)?.("project.json");
      await w.nextLog((line) => line.includes(path) && line.includes("settings changed"));
      expect(places()).toBe(2);
      expect(w.logged.some((line) => line.includes("read again"))).toBe(false);

      writeFileSync(path, valid(2).slice(0, -1));
      fires.get(directory)?.("project.json");
      await w.nextLog((line) => line.includes(path) && line.includes("not valid JSON"));
      expect(places()).toBe(2);
      w.logged.splice(0);

      appendFileSync(path, "}");
      clock.advance(25);
      const appendLine = await w.nextLog(
        (line) => line.includes(path) && line.includes("read again"),
      );
      expect(appendLine).toContain(path);
      expect(places()).toBe(2);
      expect(w.logged.filter((line) => line.includes("read again"))).toHaveLength(1);
      expect(w.logged.filter((line) => line.includes("settings changed"))).toHaveLength(0);
      w.logged.splice(0);

      writeFileSync(path, valid(3).slice(0, -1));
      fires.get(directory)?.("project.json");
      await w.nextLog((line) => line.includes(path) && line.includes("not valid JSON"));
      expect(places()).toBe(2);
      w.logged.splice(0);

      const replacement = join(directory, "project.json.next");
      writeFileSync(replacement, valid(3));
      renameSync(replacement, path);
      fires.get(directory)?.("project.json");
      await w.nextLog((line) => line.includes(path) && line.includes("settings changed"));
      expect(places()).toBe(3);
      expect(w.logged.filter((line) => line.includes("read again"))).toHaveLength(1);
      clock.advance(25);
      expect(w.logged.filter((line) => line.includes("read again"))).toHaveLength(1);
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("agents, bots and the projects list re-read and log once after a failed read", async () => {
    const cases = [
      {
        name: "agents",
        file: "agents.json",
        path: (home: string) => agentsSettingsPath(home),
        valid: JSON.stringify(fakeAgents()),
      },
      {
        name: "bots",
        file: "bots.json",
        path: (home: string) => botsSettingsPath(home),
        valid: JSON.stringify({ bots: {} }),
      },
      {
        name: "projects",
        file: "projects.json",
        path: (home: string) => homeProjectsPath(home),
        valid: "",
      },
    ];
    for (const item of cases) {
      const root = await tempRoot();
      const folder = join(root, "p");
      const home = join(root, "home");
      mkdirSync(home, { recursive: true });
      makeProject(folder, {
        checks: ["true"],
        doneBy: "accept",
        queues: { default: { agents: ["fake"], places: 1 } },
      });
      const path = item.path(home);
      const valid =
        item.name === "projects"
          ? JSON.stringify({ projects: { p: { path: folder } } })
          : item.valid;
      const clock = manualClock();
      const w = openSettingsWorld({
        root,
        home,
        clock,
        watchOptions: { watch: () => () => undefined, pollMs: 25 },
      });
      try {
        writeFileSync(path, "{");
        clock.advance(25);
        await w.nextLog((line) => line.includes(path) && line.includes("not valid JSON"));
        w.logged.splice(0);

        writeFileSync(path, valid);
        clock.advance(25);
        const line = await w.nextLog(
          (entry) => entry.includes(path) && entry.includes("read again"),
        );
        expect(line, item.name).toContain(path);
        expect(
          w.logged.filter((entry) => entry.includes("read again")),
          item.name,
        ).toHaveLength(1);
        expect(w.logged.filter((entry) => entry.includes("settings changed")), item.name).toEqual(
          [],
        );
      } finally {
        await w.runner.stop();
        w.store.close();
      }
    }
  });

  test("raising an agent's session count lets a waiting task start", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    makeProject(folder, {
      checks: ["true"],
      doneBy: "accept",
      queues: { default: { agents: ["fake"], places: 2 } },
    });
    const agentsPath = agentsSettingsPath(home);
    const agentFile = (sessions: number): Record<string, unknown> => ({
      agents: { fake: { sessions, wallTimeSecs: 600, stallSecs: 600 } },
    });
    writeFileSync(agentsPath, JSON.stringify(agentFile(1)));
    const read = await readAgentsSettings(home);
    if (!read.ok) throw new Error(read.message);
    const watch = injectedWatch();
    const w = openSettingsWorld({
      root,
      home,
      agents: read.settings,
      watchOptions: watch.watchOptions,
    });
    try {
      w.open("a");
      w.open("b");
      await w.adapter.session();
      expect(w.runner.tasks.get("b")?.state).toBe("queued");

      writeFileSync(agentsPath, JSON.stringify(agentFile(2)));
      watch.fire(agentsPath);
      await w.nextLog((item) => item.includes(agentsPath));
      await w.adapter.session();
      expect(w.runner.tasks.get("b")?.state).toBe("working");
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });
});
