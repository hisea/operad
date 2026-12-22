/** A temporary git project and a runner over it, for the runner's tests and their child process. */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  FakeAdapter,
  openRunner,
  openStore,
  type AgentResumeRequest,
  type AgentSession,
  type AgentStartRequest,
  type AgentsSettings,
  type Clock,
  type FakeSession,
  linkProblem,
  type FactCause,
  type Store,
  type Task,
} from "../../src/index.ts";
import { readTask } from "../../src/tasks/persistence.ts";

let checkedTaskWrites = 0;

/** How many task writes this process checked through `hookTaskSaves`. */
export function checkedTaskWritesCount(): number {
  return checkedTaskWrites;
}

/** Checks every task a test stores against its state and step. */
export function hookTaskSaves(store: Store): void {
  const check = (id: string, cause: FactCause): void => {
    const task = readTask(store, id);
    if (task === undefined) return;
    checkedTaskWrites += 1;
    const problem = linkProblem(task);
    if (problem !== undefined) {
      throw new Error(`task link check after ${String(cause)}: ${problem}`);
    }
  };
  const put = store.put.bind(store);
  store.put = (type, id, data, cause) => {
    const result = put(type, id, data, cause);
    if (type === "task") check(id, cause);
    return result;
  };
  const putMany = store.putMany.bind(store);
  store.putMany = (writes, cause) => {
    const result = putMany(writes, cause);
    for (const write of writes) if (write.type === "task") check(write.id, cause);
    return result;
  };
}

export function git(cwd: string, args: readonly string[]): string {
  const result = Bun.spawnSync({
    cmd: ["git", "-C", cwd, ...args],
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env },
  });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
}

export function commitFile(folder: string, file: string, text = "work\n"): void {
  writeFileSync(join(folder, file), text);
  git(folder, ["add", file]);
  git(folder, ["commit", "-qm", file]);
}

export function makeProject(folder: string, settings: Record<string, unknown>): void {
  mkdirSync(join(folder, ".operad"), { recursive: true });
  git(folder, ["init", "-q", "-b", "main"]);
  git(folder, ["config", "user.name", "test"]);
  git(folder, ["config", "user.email", "test@example.com"]);
  writeFileSync(join(folder, ".gitignore"), ".operad/\n.operad-worktrees/\n");
  writeFileSync(
    join(folder, ".operad", "project.json"),
    JSON.stringify({ remote: null, ...settings }),
  );
  git(folder, ["add", ".gitignore"]);
  git(folder, ["commit", "-qm", "start"]);
}

/** The fake adapter, whose sessions a test can wait for. */
export class AwaitedAdapter extends FakeAdapter {
  private readonly unread: FakeSession[] = [];
  private readonly waiting: ((session: FakeSession) => void)[] = [];

  private offer(session: AgentSession): AgentSession {
    const made = this.lastSession;
    if (made !== undefined) {
      const waiter = this.waiting.shift();
      if (waiter === undefined) this.unread.push(made);
      else waiter(made);
    }
    return session;
  }

  override async start(request: AgentStartRequest): Promise<AgentSession> {
    return this.offer(await super.start(request));
  }

  override async resume(request: AgentResumeRequest): Promise<AgentSession> {
    return this.offer(await super.resume(request));
  }

  /** The next session not given out yet. */
  session(): Promise<FakeSession> {
    const ready = this.unread.shift();
    if (ready !== undefined) return Promise.resolve(ready);
    return new Promise((resolve) => this.waiting.push(resolve));
  }
}

/** Resolves with the task once it satisfies the test, on the store's facts. */
export function until(
  store: Store,
  get: () => Task | undefined,
  wanted: (task: Task) => boolean,
  signal?: AbortSignal,
): Promise<Task> {
  return new Promise((resolve) => {
    let stop: (() => void) | undefined;
    let done = false;
    const finish = (): void => {
      done = true;
      stop?.();
      signal?.removeEventListener("abort", finish);
    };
    const look = (): void => {
      const task = get();
      if (done || task === undefined || !wanted(task)) return;
      finish();
      resolve(task);
    };
    stop = store.watch(() => queueMicrotask(look));
    // An aborted wait never resolves: it only lets go of its store listener.
    if (signal?.aborted === true) finish();
    else signal?.addEventListener("abort", finish, { once: true });
    look();
    if (done) stop();
  });
}

export interface WorldOptions {
  readonly root: string;
  readonly projects?: readonly string[] | undefined;
  readonly agents?: AgentsSettings | undefined;
  readonly clock?: (() => number) | Clock | undefined;
  readonly onLog?: ((line: string) => void) | undefined;
  /** False turns off the file watches of the store and the runner. */
  readonly follow?: boolean | undefined;
  // Listed before the fake one, for a test that tells the two apart.
  readonly firstAdapters?: readonly FakeAdapter[] | undefined;
}

export function openWorld(options: WorldOptions) {
  const store = openStore({
    path: join(options.root, "store.sqlite"),
    ...(options.follow === false ? { follow: false } : {}),
  });
  hookTaskSaves(store);
  const adapter = new AwaitedAdapter("fake");
  const names = options.projects ?? ["p"];
  const agents = options.agents ?? { agents: { fake: { sessions: 2, wallTimeSecs: 600, stallSecs: 600 } } };
  const projects = names.map((id) => ({ id, path: join(options.root, id) }));
  const home = join(options.root, "home");
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, "projects.json"),
    JSON.stringify({
      projects: Object.fromEntries(projects.map((project) => [project.id, { path: project.path }])),
    }),
  );
  writeFileSync(join(home, "agents.json"), JSON.stringify(agents));
  const logged: string[] = [];
  const runner = openRunner({
    store,
    adapters: [...(options.firstAdapters ?? []), adapter],
    agents,
    projects,
    home,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.follow === false ? { watchOptions: { follow: false } } : {}),
    log: (line) => {
      logged.push(line);
      options.onLog?.(line);
    },
  });
  const project = (id = names[0] ?? "p") => {
    const found = runner.served.find((item) => item.id === id);
    if (found === undefined) throw new Error(`no project ${id}`);
    return found.projects;
  };
  const open = (title: string, rules: Record<string, unknown> = {}, id = names[0] ?? "p") =>
    project(id).openTask({
      owner: { type: "project", id },
      opener: { type: "session", id: "lead" },
      title,
      message: `do ${title}`,
      rules,
    });
  const reach = (id: string, wanted: (task: Task) => boolean) =>
    until(store, () => runner.tasks.get(id), wanted);
  return { store, adapter, runner, logged, project, open, reach };
}
