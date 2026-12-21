import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { makeKeyPair, NODE_PATHS } from "../../src/connection/node-crypto.ts";
import { sourceCommit } from "../../src/connection/node-version.ts";
import { RESTART_EXIT_CODE } from "../../src/cli/node-daemon.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const ROOT = resolve(import.meta.dir, "../..");
const SERVER = join(ROOT, "test/fixtures/node-daemon-server.ts");
const OPERAD = join(ROOT, "bin/operad.ts");

/** A child whose output lines a test waits on, one line at a time. */
class Lines {
  readonly seen: string[] = [];
  private waiters: { readonly match: (line: string) => boolean; readonly resolve: (line: string) => void }[] = [];

  constructor(stream: ReadableStream<Uint8Array>) {
    void this.read(stream);
  }

  private async read(stream: ReadableStream<Uint8Array>): Promise<void> {
    const decoder = new TextDecoder();
    let held = "";
    for await (const chunk of stream) {
      held += decoder.decode(chunk, { stream: true });
      let end = held.indexOf("\n");
      while (end >= 0) {
        const line = held.slice(0, end);
        held = held.slice(end + 1);
        end = held.indexOf("\n");
        this.seen.push(line);
        for (const waiter of [...this.waiters]) {
          if (!waiter.match(line)) continue;
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          waiter.resolve(line);
        }
      }
    }
  }

  /** The first line from `from` on that matches. */
  next(match: (line: string) => boolean, from = this.seen.length): Promise<string> {
    const found = this.seen.slice(from).find(match);
    if (found !== undefined) return Promise.resolve(found);
    return new Promise((resolve) => this.waiters.push({ match, resolve }));
  }
}

const children: Bun.Subprocess[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) {
    child.kill("SIGKILL");
    await child.exited;
  }
});

interface Served {
  readonly child: Bun.Subprocess<"ignore", "pipe", "inherit">;
  readonly out: Lines;
  readonly port: number;
  readonly code?: string | undefined;
}

async function startServer(home: string, version: { readonly commit: string; readonly root: string }, port = 0, join_?: string): Promise<Served> {
  const child = Bun.spawn({
    cmd: [process.execPath, SERVER],
    env: {
      ...process.env,
      NODE_TEST_HOME: home,
      NODE_TEST_COMMIT: version.commit,
      NODE_TEST_SOURCE: version.root,
      NODE_TEST_PORT: String(port),
      ...(join_ === undefined ? {} : { NODE_JOIN: join_ }),
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
  });
  children.push(child);
  const out = new Lines(child.stdout);
  const ready = await out.next((line) => line.startsWith("ready "), 0);
  const code = join_ === undefined ? undefined : (await out.next((line) => line.startsWith("code "), 0)).slice(5);
  return { child, out, port: Number(ready.slice(6)), code };
}

/** Joins a node to the served child and writes the daemon's folder, as `node join` does. */
async function joinedFolder(served: Served): Promise<string> {
  const keys = makeKeyPair();
  const response = await fetch(`http://127.0.0.1:${served.port}${NODE_PATHS.join}`, {
    method: "POST",
    body: JSON.stringify({ code: served.code, publicKey: keys.publicKey }),
  });
  expect(response.status).toBe(200);
  const answer = (await response.json()) as { serverKey: string };
  const dir = join(await tempRoot("operad-node-"), "node");
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(join(dir, "node-key.pem"), keys.privatePem, { mode: 0o600 });
  writeFileSync(join(dir, "node.json"), JSON.stringify({ server: `http://127.0.0.1:${served.port}`, node: "linux", serverKey: answer.serverKey }));
  return dir;
}

function startDaemon(dir: string): { readonly child: Bun.Subprocess<"ignore", "ignore", "pipe">; readonly err: Lines } {
  const child = Bun.spawn({
    cmd: [process.execPath, OPERAD, "node", "run", "--dir", dir],
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
  });
  children.push(child);
  return { child, err: new Lines(child.stderr) };
}

const ownVersion = (): { readonly commit: string; readonly root: string } => {
  const commit = sourceCommit(ROOT);
  if (commit === undefined) throw new Error("this checkout has no commit");
  return { commit, root: ROOT };
};

describe("the worker node daemon, as real processes", () => {
  test("connects, dials again after the server is killed and started again, and is offline once it is killed", async () => {
    const home = await tempRoot("operad-home-");
    const first = await startServer(home, ownVersion(), 0, "linux");
    const dir = await joinedFolder(first);
    const daemon = startDaemon(dir);
    await first.out.next((line) => line === `worker node linux: online, version ${ownVersion().commit.slice(0, 12)}`, 0);
    await daemon.err.next((line) => line.endsWith(`connected to http://127.0.0.1:${first.port} as linux, version ${ownVersion().commit.slice(0, 12)}`), 0);

    // Taken before the kill: the daemon sees the drop at once, and may print
    // it before `exited` resolves here, so a mark taken after could pass it.
    const mark = daemon.err.seen.length;
    first.child.kill("SIGKILL");
    await first.child.exited;
    await daemon.err.next((line) => line.endsWith("the connection to the server dropped"), mark);

    // The same home, so the same store and server key; the same port.
    const second = await startServer(home, ownVersion(), first.port);
    await second.out.next((line) => line.startsWith("worker node linux: online"), 0);
    await daemon.err.next((line) => line.includes("connected to"), mark);

    // Taken before the kill, as the drop's mark is: the server may log the offline line first.
    const offlineMark = second.out.seen.length;
    daemon.child.kill("SIGKILL");
    await daemon.child.exited;
    const offline = await second.out.next((line) => line.startsWith("worker node linux: offline"), offlineMark);
    expect(["worker node linux: offline (disconnected)", "worker node linux: offline (no heartbeat)"]).toContain(offline);
    // The daemon never printed its key.
    const pem = readFileSync(join(dir, "node-key.pem"), "utf8");
    for (const line of pem.split("\n").filter((part) => part.length > 20)) {
      expect(daemon.err.seen.join("\n")).not.toContain(line);
    }
  });

  test("takes the server's version over the connection and ends for its service to start it on it", async () => {
    const home = await tempRoot("operad-home-");
    const source = await tempRoot("operad-source-");
    const git = (...args: string[]): string => {
      const done = Bun.spawnSync({ cmd: ["git", "-C", source, ...args], stdout: "pipe", stderr: "pipe" });
      if (done.exitCode !== 0) throw new Error(done.stderr.toString());
      return done.stdout.toString().trim();
    };
    git("init", "-q");
    mkdirSync(join(source, "bin"));
    writeFileSync(join(source, "bin", "operad.ts"), "// the server's version\n");
    git("add", ".");
    git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "one");
    const commit = git("rev-parse", "HEAD");
    const served = await startServer(home, { commit, root: source }, 0, "linux");
    const dir = await joinedFolder(served);
    const daemon = startDaemon(dir);
    expect(await daemon.child.exited).toBe(RESTART_EXIT_CODE);
    expect(readFileSync(join(dir, "current", "OPERAD_COMMIT"), "utf8").trim()).toBe(commit);
    expect(readFileSync(join(dir, "current", "bin", "operad.ts"), "utf8")).toBe("// the server's version\n");
    expect(daemon.err.seen.join("\n")).toContain(`took version ${commit.slice(0, 12)}; starting again on it`);
    // It never stayed connected on the other version.
    expect(daemon.err.seen.join("\n")).not.toContain("connected to");
  });
});
