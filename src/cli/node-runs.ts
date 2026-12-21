/**
 * The check commands a worker node's daemon runs for the server (ADR 0002
 * D8; the server's side is `src/connection/node-work.ts`).
 *
 * Its folder holds `work/<project>/repo.git`, a bare repository that keeps
 * what the server sent, and one work tree per place beside it. A run writes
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
 */

import { closeSync, existsSync, mkdirSync, openSync, readSync, renameSync, rmSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { NODE_PATHS, NODE_SESSION_HEADER } from "../connection/node-crypto.ts";
import { runLine } from "../platform/process-group.ts";
import { enterStep, reapStale, reapStep, withStepMarker, type StepMarker } from "../platform/step-reap.ts";
import type { StepLogger } from "../platform/support.ts";

/** The most output one request carries. */
export const OUTPUT_PART_BYTES = 64 * 1024;

/** The step name a run's marker carries. */
const STEP = "check";

const RUN_ID = /^[A-Za-z0-9_-]{43}$/;
const PROJECT_KEY = /^[0-9a-f]{16}$/;
const SHA = /^[0-9a-f]{40}$/;

/** A run the server waits for, with how much of its output it got. */
export interface WaitedRun {
  readonly id: string;
  readonly from: number;
}

interface RunEnd {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly spawnError?: string | undefined;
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

/** The work the daemon does for the server, across its connections. */
export class NodeRuns {
  private session: string | undefined;
  /** Aborted when the connection ends, so no request outlives it. */
  private connection: AbortController | undefined;
  private readonly runs = new Map<string, LocalRun>();
  private readonly work: string;
  private readonly runsDir: string;

  constructor(private readonly options: NodeRunsOptions) {
    this.work = join(options.dir, "work");
    this.runsDir = join(options.dir, "runs");
  }

  /**
   * At start: stops what runs of an earlier daemon in this folder left
   * running and forgets them. The server is told they are lost when it names
   * them.
   */
  async sweep(): Promise<void> {
    await reapStale({ home: this.options.dir, activeRunIds: [], log: this.options.log, what: "daemon start" });
    rmSync(this.runsDir, { recursive: true, force: true });
  }

  /** A connection began: the server named the runs it waits for. */
  attach(session: string, waited: readonly WaitedRun[]): void {
    this.connection?.abort();
    this.connection = new AbortController();
    this.session = session;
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
    else if (message.type === "stop" && typeof message.id === "string") {
      const run = this.runs.get(message.id);
      if (run !== undefined) this.forget(run);
    }
  }

  /** How many runs the daemon holds that nothing has asked to stop yet. */
  running(): number {
    return [...this.runs.values()].filter((run) => !run.unwanted).length;
  }

  /** Stops every run and waits until each has ended: the daemon ends, or the server refused it. */
  async stopAll(): Promise<void> {
    const all = [...this.runs.values()];
    for (const run of all) this.forget(run);
    await Promise.all(all.map((run) => run.ended));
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

  private async bring(message: Record<string, unknown>): Promise<void> {
    const { id, project, place, commit } = message;
    if (typeof id !== "string") return;
    const answer = async (body: Record<string, unknown>): Promise<void> => {
      try {
        await this.post(NODE_PATHS.brought, { id, ...body });
      } catch {
        // The connection went: the server counts the bring as failed.
      }
    };
    if (typeof project !== "string" || !PROJECT_KEY.test(project) || typeof place !== "number" || !Number.isSafeInteger(place) || place < 0 || typeof commit !== "string" || !SHA.test(commit)) {
      await answer({ ok: false, detail: "the bring names no project, place or commit this node reads" });
      return;
    }
    const base = join(this.work, project);
    const bare = join(base, "repo.git");
    const tree = join(base, `place-${place}`);
    try {
      // A run still going in this tree ends first, as a place is given to one run at a time.
      await this.stopTree(tree);
      mkdirSync(base, { recursive: true });
      if (!existsSync(bare)) {
        const made = await git(["init", "-q", "--bare", bare]);
        if (!made.ok) throw new Error(made.out);
      }
      const has = await git(["-C", bare, "cat-file", "-e", `${commit}^{commit}`]);
      if (!has.ok) {
        const refs = await git(["-C", bare, "for-each-ref", "--format=%(objectname)", "refs/operad/"]);
        const haves = refs.ok ? refs.out.split("\n").filter((one) => SHA.test(one)) : [];
        const response = await this.post(NODE_PATHS.pack, { id, haves });
        if (!response.ok || response.body === null) throw new Error(`the server gave no content (${response.status})`);
        const indexed = await git(["-C", bare, "index-pack", "--stdin"], response.body);
        if (!indexed.ok) throw new Error(indexed.out);
      }
      const pinned = await git(["-C", bare, "update-ref", `refs/operad/place-${place}`, commit]);
      if (!pinned.ok) throw new Error(pinned.out);
      if (!existsSync(join(tree, ".git"))) {
        rmSync(tree, { recursive: true, force: true });
        await git(["-C", bare, "worktree", "prune"]);
        const added = await git(["-C", bare, "worktree", "add", "-q", "--detach", tree, commit]);
        if (!added.ok) throw new Error(added.out);
      } else {
        const checked = await git(["-C", tree, "checkout", "-q", "--detach", "--force", commit]);
        if (!checked.ok) throw new Error(checked.out);
      }
      await git(["-C", tree, "clean", "-q", "-ffdx"]);
      await answer({ ok: true, tree });
    } catch (error) {
      await answer({ ok: false, detail: error instanceof Error ? error.message : String(error) });
    }
  }

  private start(message: Record<string, unknown>): void {
    const { id, line } = message;
    if (typeof id !== "string" || !RUN_ID.test(id) || this.runs.has(id) || typeof line !== "string") return;
    const tree = this.treeOf(message.tree);
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(record(message.env) ?? {})) {
      if (typeof value === "string") env[name] = value;
    }
    // The node's own bun runs what the check runs with bun.
    env.PATH = [dirname(process.execPath), env.PATH ?? process.env.PATH ?? ""].filter((part) => part.length > 0).join(":");
    const folder = join(this.runsDir, id);
    mkdirSync(folder, { recursive: true });
    const outputPath = join(folder, "output");
    writeFileSync(outputPath, "");
    const run: LocalRun = {
      id,
      tree: tree ?? "",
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
    const logger: StepLogger = {
      path: outputPath,
      write: (text) => {
        appendFileSync(outputPath, text);
        void this.pump(run);
        return Promise.resolve(text);
      },
    };
    run.ended = (async () => {
      let end: RunEnd;
      if (tree === undefined) {
        end = { exitCode: null, signal: null, spawnError: "the place's tree is not on this node" };
      } else {
        const marker: StepMarker = { runId: id, step: STEP, home: this.options.dir };
        const leave = enterStep(marker);
        try {
          const outcome = await withStepMarker(marker, () =>
            runLine({ line, cwd: tree, env, signal: run.controller.signal, logger }),
          );
          end = { exitCode: outcome.exitCode, signal: outcome.signal, ...(outcome.spawnError === undefined ? {} : { spawnError: outcome.spawnError }) };
        } catch (error) {
          end = { exitCode: null, signal: null, spawnError: error instanceof Error ? error.message : String(error) };
        } finally {
          // What left the group, or the session, carries the marker: it ends here too.
          if (leave()) await reapStep(marker, logger);
        }
      }
      const written = join(folder, "exit.json.next");
      writeFileSync(written, JSON.stringify(end));
      renameSync(written, join(folder, "exit.json"));
      run.end = end;
      if (run.unwanted) this.remove(run);
      else void this.pump(run);
    })();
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
