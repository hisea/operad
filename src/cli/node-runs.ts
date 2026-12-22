/**
 * The check commands and agents a worker node's daemon runs for the server
 * (ADR 0002 D8; the server's side is `src/connection/node-work.ts`).
 *
 * Its folder holds `work/<project>/repo.git`, a bare repository that keeps
 * what the server sent, and one work tree per place beside it. A task whose
 * agent runs here has `tasks/<task>/` there instead, with its `tree` and its
 * agent's `sessions`, until the server no longer names the task; one whose
 * tree holds work the server did not get stays even then. A run writes
 * its output to `runs/<id>/output` first and its end to `runs/<id>/exit.json`;
 * what is in the file goes to the server from where the server says it got
 * to, so a dropped connection loses nothing and runs nothing twice.
 *
 * Each run starts in a process group of its own, and everything it starts
 * carries the run's marker in its environment (`src/platform/step-reap.ts`).
 * When the run ends or is stopped, its group is stopped and then every
 * process that still carries the marker, wherever it moved: a test that
 * started a program in a session of its own leaves nothing behind. A daemon
 * that died leaves its groups to their sentinels, which end them, and sweeps
 * what still carries one of its markers when it starts again.
 *
 * A task whose agent may write has its tree in the state the server gave
 * (`src/platform/tree-state.ts`), and a `take` gives back the state the agent
 * left it in. The tree keeps work the server did not get: a bring that names
 * the state it gave last changes nothing in it.
 *
 * An agent is claude or pi, run by this copy's own `src/agents/<agent>/child.ts`
 * as on the server's machine. Each signs itself in with the node's own files:
 * nothing here opens or sends a login, and no agent may read one. claude gets
 * no variable that names a provider or an account, and the Claude Agent SDK as
 * the server does, kept in this folder's `plugins`.
 */

import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isNodeAgent, type NodeAgentName } from "../agents/adapter.ts";
import { withoutAccountNames, workerEnvironment } from "../agents/worker/environment.ts";
import { NODE_PATHS, NODE_SESSION_HEADER } from "../connection/node-crypto.ts";
import { BUN_SCRIPT_FLAGS } from "../platform/command-program.ts";
import { runLine } from "../platform/process-group.ts";
import { enterStep, reapStale, reapStep, withStepMarker, type StepMarker } from "../platform/step-reap.ts";
import type { StepLogger } from "../platform/support.ts";
import { askGit, moveTree, readTreeState, runGit, saveTreeState } from "../platform/tree-state.ts";
import { claudePath, findNodeClaude } from "./node-agents.ts";

/** The most output one request carries. */
export const OUTPUT_PART_BYTES = 64 * 1024;

/** The step name a run's marker carries. */
const STEP = "check";

const RUN_ID = /^[A-Za-z0-9_-]{43}$/;
/** The folder name of a project, and of a task in it. */
const PROJECT_KEY = /^[0-9a-f]{16}$/;
const SHA = /^[0-9a-f]{40}$/;

/** The folder of a project's tasks, and in a task's folder its work tree and its agent's sessions. */
const TASKS = "tasks";
const TREE = "tree";
const SESSIONS = "sessions";
/** The empty file beside a task's tree that says the project's prepare commands ran in it. */
const PREPARED = "prepared";
/**
 * The record beside a task's tree of what the server holds of it. Every folder
 * gets one as it is made; one without it says nothing about its tree.
 */
const RECORD = "server.json";

interface TaskRecord {
  /**
   * The state of the tree with nothing of an agent's in it that the server
   * lacks. None in a folder whose tree no bring has finished.
   */
  readonly has?: string | undefined;
  /** The branch of an agent that may write. */
  readonly branch?: string | undefined;
}

function readTaskRecord(folder: string): TaskRecord | undefined {
  try {
    const value = record(JSON.parse(readFileSync(join(folder, RECORD), "utf8")));
    if (value === undefined) return undefined;
    const { has, branch } = value;
    return { ...(typeof has === "string" ? { has } : {}), ...(typeof branch === "string" ? { branch } : {}) };
  } catch {
    return undefined;
  }
}

function writeTaskRecord(folder: string, value: TaskRecord): void {
  const next = join(folder, `${RECORD}.next`);
  writeFileSync(next, JSON.stringify(value));
  renameSync(next, join(folder, RECORD));
}

/**
 * Whether the tree of a task holds work the server did not get: commits or
 * files beyond the state in its record, also in a tree that was only to be
 * read. A tree that cannot be read is taken to hold some.
 */
async function holdsWork(bare: string, tree: string, { has, branch }: TaskRecord, scratch: string): Promise<boolean> {
  if (has === undefined || !existsSync(join(tree, ".git"))) return false;
  try {
    await unlock(tree);
    if ((await saveTreeState(tree, scratch)) !== has) return true;
    if (branch === undefined) return false;
    // The branch goes with the folder, also when the tree has left it.
    const tip = await askGit(bare, ["rev-parse", "-q", "--verify", `refs/heads/${branch}`]);
    return tip !== undefined && (await askGit(bare, ["merge-base", "--is-ancestor", tip, has])) === undefined;
  } catch {
    return true;
  }
}

/** How much of what an agent's program wrote to stderr goes to the server when it ends. */
const STDERR_TAIL = 4096;

/** The program that runs one session of each agent, in this same copy of operad. */
const AGENT_CHILD: Readonly<Record<NodeAgentName, string>> = {
  claude: fileURLToPath(new URL("../agents/claude/child.ts", import.meta.url)),
  pi: fileURLToPath(new URL("../agents/pi/child.ts", import.meta.url)),
};

/** The files of the daemon's own folder an agent has no business with. */
const DAEMON_FILES = ["node-key.pem", "node.json", "current", "previous", "next", "plugins", "runs", "tmp", "daemon.lock", "daemon.log"] as const;

/** Where the agents keep their logins on this machine; no agent may read either's. */
function loginFiles(home: string): readonly string[] {
  return [
    join(home, ".pi", "agent", "auth.json"),
    join(home, ".claude", ".credentials.json"),
    // Holds the account, and the key of a sign-in that made one.
    join(home, ".claude.json"),
  ];
}

/**
 * The profile with `closed` denied and nothing that lifts that: a `readPaths`
 * or `writePaths` entry that is one of them, or holds one, is left out.
 */
function closedAccess(access: Readonly<Record<string, unknown>>, closed: readonly string[], cwd: string, home: string): Record<string, unknown> {
  const full = (path: string): string => resolve(cwd, path === "~" || path.startsWith("~/") ? `${home}${path.slice(1)}` : path).toLowerCase();
  const holds = (entry: unknown): boolean =>
    typeof entry === "string" && closed.some((file) => `${file.toLowerCase()}/`.startsWith(`${full(entry).replace(/\/$/, "")}/`));
  const lifting = Object.fromEntries(
    (["readPaths", "writePaths"] as const).flatMap((name) => {
      const list: unknown = access[name];
      return Array.isArray(list) ? [[name, (list as readonly unknown[]).filter((entry) => !holds(entry))]] : [];
    }),
  );
  const denied: unknown = access.denyPaths;
  return { ...access, ...lifting, denyPaths: [...(Array.isArray(denied) ? (denied as readonly unknown[]) : []), ...closed] };
}

/** A session of claude is a file of the node's own claude, named by the session's id. */
function hasClaudeSession(id: string, home: string): boolean {
  if (!/^[A-Za-z0-9_-]+$/.test(id)) return false;
  const projects = join(home, ".claude", "projects");
  try {
    return readdirSync(projects).some((project) => existsSync(join(projects, project, `${id}.jsonl`)));
  } catch {
    return false;
  }
}

/** A run the server waits for, with how much of its output it got. */
export interface WaitedRun {
  readonly id: string;
  readonly from: number;
}

interface RunEnd {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly spawnError?: string | undefined;
  /** The state of the tree, for a take. */
  readonly state?: string | undefined;
}

interface LocalRun {
  readonly id: string;
  readonly tree: string;
  readonly folder: string;
  readonly controller: AbortController;
  ended: Promise<void>;
  /** How much of the output the server has. */
  sent: number;
  end: RunEnd | undefined;
  /** The server no longer waits for it: it is stopped and forgotten. */
  unwanted: boolean;
  pumping: boolean;
  again: boolean;
  /** An agent's stdin; undefined for a command, which has none. */
  readonly input: AgentInput | undefined;
}

/** The lines the server sends a running agent. They are numbered, so one that comes again after a drop is left out. */
interface AgentInput {
  taken: number;
  /** Set once the program started; lines wait in `early` until then. */
  write: ((text: string) => void) | undefined;
  readonly early: string[];
}

/** What a run starts, besides its shell line. */
interface Launch {
  readonly line: string;
  readonly cwd: string | undefined;
  /** Why it cannot start. */
  readonly refusal?: string | undefined;
  readonly env: Readonly<Record<string, string>>;
  readonly agent?: { readonly input: AgentInput; readonly stderr: string } | undefined;
}

function shellWord(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

export interface NodeRunsOptions {
  /** The daemon's folder. */
  readonly dir: string;
  /** The server's address, without a trailing slash. */
  readonly server: string;
  readonly log: (line: string) => void;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** Runs git and says whether it passed, with what it wrote. */
async function git(args: readonly string[], stdin?: ReadableStream<Uint8Array>): Promise<{ readonly ok: boolean; readonly out: string }> {
  const child = Bun.spawn({
    cmd: ["git", ...args],
    stdin: stdin ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { ok: code === 0, out: code === 0 ? out : `${out}${err}`.trim() };
}

/** Removes a lock a git command of a killed run left in this tree; nothing runs there now. */
async function unlock(tree: string): Promise<void> {
  const lock = await askGit(tree, ["rev-parse", "--path-format=absolute", "--git-path", "index.lock"]);
  if (lock !== undefined) rmSync(lock, { force: true });
}

/** The work the daemon does for the server, across its connections. */
export class NodeRuns {
  private session: string | undefined;
  /** Aborted when the connection ends, so no request outlives it. */
  private connection: AbortController | undefined;
  private readonly runs = new Map<string, LocalRun>();
  /** The last work on each project's tasks. */
  private readonly turns = new Map<string, Promise<void>>();
  /** The kept folders this connection's server was told of. */
  private readonly toldHeld = new Set<string>();
  /** For a tree that is only read, the noting of what it holds before its agent starts. */
  private readonly noting = new Map<string, Promise<void>>();
  private readonly work: string;
  private readonly runsDir: string;
  /** The daemon's temporary files: emptied at its start, so one that was killed leaves none for ever. */
  private readonly scratch: string;

  constructor(private readonly options: NodeRunsOptions) {
    this.work = join(options.dir, "work");
    this.runsDir = join(options.dir, "runs");
    this.scratch = join(options.dir, "tmp");
  }

  /**
   * At start: stops what runs of an earlier daemon in this folder left
   * running, forgets them and empties its temporary folder. The server is told
   * they are lost when it names them.
   */
  async sweep(): Promise<void> {
    await reapStale({ home: this.options.dir, activeRunIds: [], log: this.options.log, what: "daemon start" });
    rmSync(this.runsDir, { recursive: true, force: true });
    rmSync(this.scratch, { recursive: true, force: true });
  }

  /** A connection began: the server named the runs it waits for. */
  attach(session: string, waited: readonly WaitedRun[]): void {
    this.connection?.abort();
    this.connection = new AbortController();
    this.session = session;
    this.toldHeld.clear();
    const wanted = new Map(waited.map((one) => [one.id, one.from]));
    for (const run of [...this.runs.values()]) {
      if (!wanted.has(run.id)) this.forget(run);
    }
    for (const [id, from] of wanted) {
      const run = this.runs.get(id);
      if (run === undefined) {
        void this.post(NODE_PATHS.exit, { id, lost: true }).catch(() => undefined);
        continue;
      }
      run.sent = from;
      void this.pump(run);
    }
  }

  /** The connection ended: output waits in the files for the next one. */
  detach(): void {
    this.session = undefined;
    this.connection?.abort();
    this.connection = undefined;
  }

  /** One line of work from the server. */
  handle(message: Record<string, unknown>): void {
    if (message.type === "bring") void this.bring(message);
    else if (message.type === "run") this.start(message);
    else if (message.type === "agent") this.startAgent(message);
    else if (message.type === "input") this.input(message);
    else if (message.type === "take") this.take(message);
    else if (message.type === "prepared") this.prepared(message);
    else if (message.type === "taken") void this.taken(message);
    else if (message.type === "keep") void this.keep(message);
    else if (message.type === "stop" && typeof message.id === "string") {
      const run = this.runs.get(message.id);
      if (run !== undefined) this.forget(run);
    }
  }

  /** How many runs the daemon holds that nothing has asked to stop yet. */
  running(): number {
    return [...this.runs.values()].filter((run) => !run.unwanted).length;
  }

  /**
   * Stops every run and waits until each has ended, and with them the work on
   * folders that goes on: the daemon ends, or the server refused it.
   */
  async stopAll(): Promise<void> {
    const all = [...this.runs.values()];
    for (const run of all) this.forget(run);
    await Promise.all(all.map((run) => run.ended));
    await Promise.allSettled([...this.turns.values()]);
  }

  private async post(path: string, body: Record<string, unknown>): Promise<Response> {
    const session = this.session;
    const connection = this.connection;
    if (session === undefined || connection === undefined) throw new Error("not connected");
    return await fetch(`${this.options.server}${path}`, {
      method: "POST",
      signal: connection.signal,
      headers: { "content-type": "application/json", [NODE_SESSION_HEADER]: session },
      body: JSON.stringify(body),
    });
  }

  /** The place's tree when it is one of this folder's, else undefined. */
  private treeOf(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const tree = resolve(value);
    return tree.startsWith(`${this.work}${sep}`) && existsSync(tree) ? tree : undefined;
  }

  private async stopTree(tree: string): Promise<void> {
    const going = [...this.runs.values()].filter((run) => run.tree === tree);
    for (const run of going) this.forget(run);
    await Promise.all(going.map((run) => run.ended));
  }

  /** Work on a project's tasks one at a time: they share its repository, and git's own locks do not wait. */
  private inTurn(base: string, work: () => Promise<void>): Promise<void> {
    const next = (this.turns.get(base) ?? Promise.resolve()).then(work, work);
    this.turns.set(base, next);
    return next;
  }

  /** Removes the folders of the project's tasks the server does not name: those tasks ended. */
  private async keep(message: Record<string, unknown>): Promise<void> {
    const { project, tasks } = message;
    if (typeof project !== "string" || !PROJECT_KEY.test(project) || !Array.isArray(tasks)) return;
    const base = join(this.work, project);
    const kept = new Set<unknown>(tasks);
    await this.inTurn(base, async () => {
      const folder = join(base, TASKS);
      if (!existsSync(folder)) return;
      const ended = readdirSync(folder).filter((task) => PROJECT_KEY.test(task) && !kept.has(task));
      for (const task of ended) {
        const tree = join(folder, task, TREE);
        await this.stopTree(tree);
        const known = readTaskRecord(join(folder, task));
        // Without a record its work may exist nowhere else: a person may remove it.
        if (known === undefined) {
          await this.sayHeld(join(folder, task), { unrecorded: true });
          continue;
        }
        if (await holdsWork(join(base, "repo.git"), tree, known, this.scratch)) {
          await this.sayHeld(join(folder, task), { branch: known.branch });
          continue;
        }
        const branch = existsSync(tree) ? await askGit(tree, ["symbolic-ref", "-q", "HEAD"]) : undefined;
        rmSync(join(folder, task), { recursive: true, force: true });
        for (const ref of [`refs/operad/task-${task}`, `refs/operad/task-${task}-now`, ...(branch === undefined ? [] : [branch])]) {
          await git(["-C", join(base, "repo.git"), "update-ref", "-d", ref]);
        }
      }
      if (ended.length > 0) await git(["-C", join(base, "repo.git"), "worktree", "prune"]);
    }).catch((error: unknown) => {
      this.options.log(`could not remove the folders of ended tasks: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  private async sayHeld(folder: string, why: { readonly unrecorded?: true; readonly branch?: string | undefined }): Promise<void> {
    if (this.toldHeld.has(folder)) return;
    this.options.log(`kept ${folder}: ${why.unrecorded === true ? "there is no record of what the server holds of it" : "it holds work the server did not get"}`);
    try {
      if ((await this.post(NODE_PATHS.held, { folder, ...why })).ok) this.toldHeld.add(folder);
    } catch {
      // The connection went: the next keep says it again.
    }
  }

  /** The server holds the state a take gave. */
  private async taken(message: Record<string, unknown>): Promise<void> {
    const { state } = message;
    const tree = this.treeOf(message.tree);
    if (tree === undefined || typeof state !== "string" || !SHA.test(state)) return;
    const folder = dirname(tree);
    // The tree is `work/<project>/tasks/<task>/tree`; its turn is the project's, so a later keep sees this.
    await this.inTurn(dirname(dirname(folder)), async () => {
      const branch = readTaskRecord(folder)?.branch;
      if (branch !== undefined) writeTaskRecord(folder, { branch, has: state });
    }).catch((error: unknown) => {
      this.options.log(`could not note what the server holds: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  private async bring(message: Record<string, unknown>): Promise<void> {
    const { project, task } = message;
    if (typeof project === "string" && PROJECT_KEY.test(project) && task !== undefined) {
      await this.inTurn(join(this.work, project), () => this.bringNow(message));
    } else {
      await this.bringNow(message);
    }
  }

  private async bringNow(message: Record<string, unknown>): Promise<void> {
    const { id, project, place, task, commit, branch } = message;
    const refs = Object.entries(record(message.refs) ?? {}).flatMap(([ref, sha]) => (typeof sha === "string" && SHA.test(sha) ? [{ ref, sha }] : []));
    if (typeof id !== "string") return;
    const answer = async (body: Record<string, unknown>): Promise<void> => {
      try {
        await this.post(NODE_PATHS.brought, { id, ...body });
      } catch {
        // The connection went: the server counts the bring as failed.
      }
    };
    const spot =
      typeof task === "string" && PROJECT_KEY.test(task)
        ? { ref: `task-${task}`, tree: join(TASKS, task, TREE) }
        : typeof place === "number" && Number.isSafeInteger(place) && place >= 0
          ? { ref: `place-${place}`, tree: `place-${place}` }
          : undefined;
    if (typeof project !== "string" || !PROJECT_KEY.test(project) || spot === undefined || typeof commit !== "string" || !SHA.test(commit)) {
      await answer({ ok: false, detail: "the bring names no project, place or commit this node reads" });
      return;
    }
    const base = join(this.work, project);
    const bare = join(base, "repo.git");
    const tree = join(base, spot.tree);
    try {
      // A run still going in this tree ends first, as a place is given to one run at a time.
      await this.stopTree(tree);
      // A new folder holds nothing yet. One that is there without a record stays so until a bring succeeds.
      const isNewFolder = typeof task === "string" && !existsSync(dirname(tree));
      // pi names a session by its file, claude by an id; either is lost with the task's folder.
      const sessionLost =
        typeof message.session === "string" &&
        (isAbsolute(message.session) ? !existsSync(message.session) : isNewFolder || !hasClaudeSession(message.session, homedir()));
      mkdirSync(dirname(tree), { recursive: true });
      if (isNewFolder) writeTaskRecord(dirname(tree), {});
      if (!existsSync(bare)) {
        const made = await git(["init", "-q", "--bare", bare]);
        if (!made.ok) throw new Error(made.out);
      }
      const wanted = [commit, ...refs.map((one) => one.sha)];
      const has = await Promise.all(wanted.map((one) => git(["-C", bare, "cat-file", "-e", `${one}^{commit}`])));
      if (has.some((one) => !one.ok)) {
        const known = await git(["-C", bare, "for-each-ref", "--format=%(objectname)", "refs/operad/"]);
        const haves = known.ok ? known.out.split("\n").filter((one) => SHA.test(one)) : [];
        const response = await this.post(NODE_PATHS.pack, { id, haves });
        if (!response.ok || response.body === null) throw new Error(`the server gave no content (${response.status})`);
        const indexed = await git(["-C", bare, "index-pack", "--stdin"], response.body);
        if (!indexed.ok) throw new Error(indexed.out);
      }
      const given = await askGit(bare, ["rev-parse", "-q", "--verify", `refs/operad/${spot.ref}`]);
      const pinned = await git(["-C", bare, "update-ref", `refs/operad/${spot.ref}`, commit]);
      if (!pinned.ok) throw new Error(pinned.out);
      const isTask = typeof task === "string";
      if (isTask) {
        for (const one of refs) await runGit(bare, ["update-ref", one.ref, one.sha]);
        const author = record(message.author);
        for (const name of ["name", "email"]) {
          const value = author?.[name];
          if (typeof value === "string") await runGit(bare, ["config", `user.${name}`, value]);
        }
      }
      const marker = join(dirname(tree), PREPARED);
      const isNew = !existsSync(join(tree, ".git"));
      if (typeof branch === "string") {
        const changed = await this.bringState({ bare, tree, isNew, state: commit, given, branch });
        if (changed) rmSync(marker, { force: true });
        if (isTask) writeTaskRecord(dirname(tree), { branch, has: commit });
        await answer({ ok: true, tree, sessionLost, unprepared: !existsSync(marker) });
        return;
      }
      if (isTask && (isNew || given !== commit)) rmSync(marker, { force: true });
      if (isNew) {
        rmSync(tree, { recursive: true, force: true });
        await git(["-C", bare, "worktree", "prune"]);
        const added = await git(["-C", bare, "worktree", "add", "-q", "--detach", tree, commit]);
        if (!added.ok) throw new Error(added.out);
      } else {
        const checked = await git(["-C", tree, "checkout", "-q", "--detach", "--force", commit]);
        if (!checked.ok) throw new Error(checked.out);
      }
      // What git ignores in a task's tree is what its prepare commands made.
      await git(["-C", tree, "clean", "-q", isTask ? "-ffd" : "-ffdx"]);
      if (isTask) writeTaskRecord(dirname(tree), { has: await saveTreeState(tree, this.scratch) });
      await answer({ ok: true, tree, sessionLost, ...(isTask ? { unprepared: !existsSync(marker) } : {}) });
    } catch (error) {
      await answer({ ok: false, detail: error instanceof Error ? error.message : String(error) });
    }
  }

  /**
   * Puts a task's tree in the state the server gave, on its branch, and says
   * whether that changed it. A server that gives the same state again did not
   * get what the agent did since: the tree keeps it.
   */
  private async bringState(to: {
    readonly bare: string;
    readonly tree: string;
    readonly isNew: boolean;
    readonly state: string;
    readonly given: string | undefined;
    readonly branch: string;
  }): Promise<boolean> {
    const { bare, tree, state, branch } = to;
    if (to.isNew) {
      rmSync(tree, { recursive: true, force: true });
      await runGit(bare, ["worktree", "prune"]);
      const { head } = await readTreeState(bare, state);
      await runGit(bare, ["worktree", "add", "-q", "--detach", "--no-checkout", tree, head]);
    } else {
      await unlock(tree);
      if (to.given === state) return false;
    }
    return (await moveTree(tree, state, { branch, scratch: this.scratch })) !== "same";
  }

  /** The project's prepare commands ran in a task's tree: they need not again while it stays. */
  private prepared(message: Record<string, unknown>): void {
    const tree = this.treeOf(message.tree);
    if (tree === undefined) return;
    const folder = dirname(tree);
    writeFileSync(join(folder, PREPARED), "");
    // In a tree that is only read, what those commands made is no agent's work.
    const noted = this.inTurn(dirname(dirname(folder)), async () => {
      const known = readTaskRecord(folder);
      if (known !== undefined && known.branch === undefined) writeTaskRecord(folder, { has: await saveTreeState(tree, this.scratch) });
    }).catch((error: unknown) => {
      this.options.log(`could not note what the prepare commands made: ${error instanceof Error ? error.message : String(error)}`);
    });
    this.noting.set(tree, noted);
  }

  /** Gives the state of a task's tree, once nothing runs in it: the objects the server lacks as the output, the state with the end. */
  private take(message: Record<string, unknown>): void {
    const { id, project, branch, given } = message;
    if (typeof id !== "string" || !RUN_ID.test(id) || this.runs.has(id)) return;
    if (typeof project !== "string" || !PROJECT_KEY.test(project) || typeof branch !== "string" || typeof given !== "string" || !SHA.test(given)) return;
    const tree = this.treeOf(message.tree);
    const base = join(this.work, project);
    this.hold(id, "", undefined, async (_run, output) => {
      let end: RunEnd = { exitCode: null, signal: null, spawnError: "the task's tree is not on this node" };
      if (tree === undefined) return end;
      await this.inTurn(base, async () => {
        await this.stopTree(tree);
        await unlock(tree);
        const on = await askGit(tree, ["symbolic-ref", "-q", "HEAD"]);
        if (on !== `refs/heads/${branch}`) {
          end = { exitCode: null, signal: null, spawnError: `the agent left its work on ${on === undefined ? "no branch" : `"${on.replace("refs/heads/", "")}"`}, not "${branch}"` };
          return;
        }
        const state = await saveTreeState(tree, this.scratch);
        if (state !== given) {
          const child = Bun.spawn({
            cmd: ["git", "-C", tree, "pack-objects", "--revs", "--stdout", "-q"],
            stdin: Buffer.from(`${state}\n^${given}\n`),
            stdout: Bun.file(output),
            stderr: "pipe",
          });
          const [err, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
          if (code !== 0) throw new Error(err.trim());
        }
        // Kept for the next bring, which then sends only what is new.
        await runGit(tree, ["update-ref", `refs/operad/task-${basename(dirname(tree))}-now`, state]);
        end = { exitCode: 0, signal: null, state };
      });
      return end;
    });
  }

  private start(message: Record<string, unknown>): void {
    const { id, line } = message;
    if (typeof id !== "string" || !RUN_ID.test(id) || this.runs.has(id) || typeof line !== "string") return;
    const tree = this.treeOf(message.tree);
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(record(message.env) ?? {})) {
      if (typeof value === "string") env[name] = value;
    }
    env.PATH = this.pathWith(env.PATH);
    this.launch(id, tree ?? "", undefined, () => ({
      line,
      cwd: tree,
      ...(tree === undefined ? { refusal: "the place's tree is not on this node" } : {}),
      env,
    }));
  }

  /** The node's own bun runs what a check or an agent runs with bun. */
  private pathWith(path: string | undefined): string {
    return [dirname(process.execPath), path ?? process.env.PATH ?? ""].filter((part) => part.length > 0).join(":");
  }

  /** A line for a running agent's stdin. */
  private input(message: Record<string, unknown>): void {
    const { id, at, line } = message;
    if (typeof id !== "string" || typeof at !== "number" || typeof line !== "string") return;
    const input = this.runs.get(id)?.input;
    // Lines come in order; one the agent has already comes again after a drop.
    if (input === undefined || at !== input.taken) return;
    input.taken += 1;
    if (input.write === undefined) input.early.push(`${line}\n`);
    else input.write(`${line}\n`);
  }

  /** Starts an agent in a task's tree, with the node's own sign-in and, for pi, its models and session folder. */
  private startAgent(message: Record<string, unknown>): void {
    const { id, resume, agent } = message;
    const given = record(message.input);
    if (typeof id !== "string" || !RUN_ID.test(id) || this.runs.has(id) || given === undefined || !isNodeAgent(agent)) return;
    const tree = this.treeOf(message.tree);
    const task = tree === undefined ? "" : dirname(tree);
    const closed = [...loginFiles(homedir()), ...DAEMON_FILES.map((name) => join(this.options.dir, name))];
    const input: Record<string, unknown> = {
      ...given,
      cwd: tree,
      ...(agent === "pi" ? this.piInput(task) : this.claudeInput()),
      ...(typeof resume === "string" ? { resumeSession: resume } : {}),
      access: closedAccess(record(given.access) ?? {}, closed, tree ?? this.options.dir, homedir()),
    };
    this.launch(id, tree ?? "", { taken: 0, write: undefined, early: [`${JSON.stringify(input)}\n`] }, (folder, stdin) => {
      const stderr = join(folder, "stderr");
      const env = this.agentEnvironment(agent, input);
      // The node holds no packages, and Bun would otherwise fetch the newest of
      // one it lacks by itself: claude's SDK is fetched pinned and checked.
      const words = [process.execPath, ...BUN_SCRIPT_FLAGS, "--no-install", AGENT_CHILD[agent], tree ?? ""];
      return {
        line: `exec ${words.map(shellWord).join(" ")} 2>>${shellWord(stderr)}`,
        cwd: folder,
        ...(tree === undefined ? { refusal: "the task's tree is not on this node" } : {}),
        env,
        ...(stdin === undefined ? {} : { agent: { input: stdin, stderr } }),
      };
    });
  }

  /** What pi reads of this machine. */
  private piInput(task: string): Record<string, unknown> {
    const pi = join(homedir(), ".pi", "agent");
    return {
      // The path goes to pi, which signs itself in; operad opens the file nowhere on a node.
      authPath: join(pi, "auth.json"),
      authFileClosed: true,
      modelsPath: join(pi, "models.json"),
      agentDir: join(task, "agent"),
      sessionDir: join(task, SESSIONS),
      piHome: this.options.dir,
    };
  }

  /** This machine's claude, when it has one, and where the SDK is kept. */
  private claudeInput(): Record<string, unknown> {
    const command = findNodeClaude(claudePath(process.env.PATH ?? ""));
    return { home: this.options.dir, ...(command === undefined ? {} : { command }) };
  }

  private agentEnvironment(agent: NodeAgentName, input: Readonly<Record<string, unknown>>): Record<string, string> {
    const given = workerEnvironment(undefined, input);
    if (agent === "pi") return { ...given, PATH: this.pathWith(given.PATH) };
    return { ...withoutAccountNames(given), PATH: this.pathWith(claudePath(given.PATH ?? "")) };
  }

  /** Keeps what a piece of work gives and its end in a folder, until the server has both. */
  private hold(id: string, tree: string, input: AgentInput | undefined, work: (run: LocalRun, output: string) => Promise<RunEnd>): void {
    const folder = join(this.runsDir, id);
    mkdirSync(folder, { recursive: true });
    const output = join(folder, "output");
    writeFileSync(output, "");
    const run: LocalRun = {
      id,
      tree,
      input,
      folder,
      controller: new AbortController(),
      ended: Promise.resolve(),
      sent: 0,
      end: undefined,
      unwanted: false,
      pumping: false,
      again: false,
    };
    this.runs.set(id, run);
    run.ended = (async () => {
      const end = await work(run, output).catch(
        (error: unknown): RunEnd => ({ exitCode: null, signal: null, spawnError: error instanceof Error ? error.message : String(error) }),
      );
      const written = join(folder, "exit.json.next");
      writeFileSync(written, JSON.stringify(end));
      renameSync(written, join(folder, "exit.json"));
      run.end = end;
      if (run.unwanted) this.remove(run);
      else void this.pump(run);
    })();
  }

  /** Starts a line in a process group of its own. */
  private launch(id: string, tree: string, input: AgentInput | undefined, make: (folder: string, input: AgentInput | undefined) => Launch): void {
    this.hold(id, tree, input, async (run, outputPath) => {
      // Nothing may change the tree before it is noted.
      await this.noting.get(tree);
      const what = make(run.folder, input);
      const { cwd, agent } = what;
      const logger: StepLogger = {
        path: outputPath,
        write: (text) => {
          appendFileSync(outputPath, text);
          void this.pump(run);
          return Promise.resolve(text);
        },
      };
      let end: RunEnd;
      if (cwd === undefined || what.refusal !== undefined) {
        end = { exitCode: null, signal: null, spawnError: what.refusal ?? "it has no folder to run in" };
      } else {
        const marker: StepMarker = { runId: id, step: STEP, home: this.options.dir };
        const leave = enterStep(marker);
        try {
          const outcome = await withStepMarker(marker, () =>
            runLine({
              line: what.line,
              cwd,
              env: what.env,
              signal: run.controller.signal,
              logger,
              ...(agent === undefined
                ? {}
                : {
                    ownEnv: true,
                    live: true,
                    stdin: (write: (text: string) => void): void => {
                      agent.input.write = write;
                      for (const text of agent.input.early.splice(0)) write(text);
                    },
                  }),
            }),
          );
          const said = outcome.spawnError ?? (agent === undefined || !existsSync(agent.stderr) ? "" : readFileSync(agent.stderr, "utf8").trim().slice(-STDERR_TAIL));
          end = { exitCode: outcome.exitCode, signal: outcome.signal, ...(said.length === 0 ? {} : { spawnError: said }) };
        } catch (error) {
          end = { exitCode: null, signal: null, spawnError: error instanceof Error ? error.message : String(error) };
        } finally {
          // What left the group, or the session, carries the marker: it ends here too.
          if (leave()) await reapStep(marker, logger);
        }
      }
      return end;
    });
  }

  /** Stops a run the server no longer waits for; its folder goes once it ended. */
  private forget(run: LocalRun): void {
    run.unwanted = true;
    run.controller.abort();
    if (run.end !== undefined) this.remove(run);
  }

  private remove(run: LocalRun): void {
    if (this.runs.get(run.id) === run) this.runs.delete(run.id);
    rmSync(run.folder, { recursive: true, force: true });
  }

  private part(run: LocalRun): { readonly size: number; readonly data: Buffer } {
    const path = join(run.folder, "output");
    const size = statSync(path).size;
    const length = Math.max(0, Math.min(size - run.sent, OUTPUT_PART_BYTES));
    const data = Buffer.alloc(length);
    if (length > 0) {
      const fd = openSync(path, "r");
      try {
        readSync(fd, data, 0, length, run.sent);
      } finally {
        closeSync(fd);
      }
    }
    return { size, data };
  }

  /** Sends what the server does not have yet, then the end once all output is there. */
  private async pump(run: LocalRun): Promise<void> {
    if (run.pumping) {
      run.again = true;
      return;
    }
    run.pumping = true;
    try {
      do {
        run.again = false;
        if (run.unwanted || this.session === undefined || !existsSync(run.folder)) return;
        for (;;) {
          const { size, data } = this.part(run);
          if (data.length === 0 || size <= run.sent) break;
          const response = await this.post(NODE_PATHS.output, { id: run.id, from: run.sent, data: data.toString("base64") });
          if (response.status === 410) {
            this.forget(run);
            return;
          }
          if (!response.ok) throw new Error(`the server answered ${response.status}`);
          const got = record(await response.json())?.received;
          if (typeof got !== "number") throw new Error("the server did not say how much it got");
          run.sent = got;
        }
        if (run.end !== undefined) {
          const response = await this.post(NODE_PATHS.exit, { id: run.id, size: run.sent, ...run.end });
          if (response.status === 409) {
            const got = record(await response.json())?.received;
            if (typeof got === "number") run.sent = got;
            run.again = true;
            continue;
          }
          if (response.ok || response.status === 410) {
            this.remove(run);
            return;
          }
          throw new Error(`the server answered ${response.status}`);
        }
      } while (run.again);
    } catch {
      // The connection went, or the server stumbled: the next try, or the
      // next connection, starts from how much the server got.
    } finally {
      run.pumping = false;
      // Something asked for another send while this one was going: send
      // again on whatever connection there is now. Without one, the next
      // connection's welcome sends.
      if (run.again && this.session !== undefined) void this.pump(run);
    }
  }
}
