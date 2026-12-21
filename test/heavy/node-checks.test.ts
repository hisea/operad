import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { makeKeyPair, NODE_PATHS } from "../../src/connection/node-crypto.ts";
import { sourceCommit } from "../../src/connection/node-version.ts";
import { projectLogDirectory } from "../../src/projects/log.ts";
import { homeToken, MARKER_ENV, MARKER_HOME_ENV } from "../../src/platform/step-reap.ts";
import { workerNodeDoesNotAnswer } from "../../src/projects/worker-nodes.ts";
import { Lines } from "../fixtures/lines.ts";
import { cleanupTempRoots, groupOf, tempRoot, waitForGone, waitForPid, waitUntil } from "../support.ts";

afterAll(cleanupTempRoots);

const ROOT = resolve(import.meta.dir, "../..");
const SERVER = join(ROOT, "test/fixtures/node-check-server.ts");
const OPERAD = join(ROOT, "bin/operad.ts");

const children: Bun.Subprocess[] = [];
const proxies: { stop(): void }[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) {
    child.kill("SIGKILL");
    await child.exited;
  }
  for (const proxy of proxies.splice(0)) proxy.stop();
});

function version(): { readonly commit: string; readonly root: string } {
  const commit = sourceCommit(ROOT);
  if (commit === undefined) throw new Error("this checkout has no commit");
  return { commit, root: ROOT };
}

function git(cwd: string, args: readonly string[]): void {
  const done = Bun.spawnSync({ cmd: ["git", "-C", cwd, ...args], stdout: "pipe", stderr: "pipe" });
  if (done.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${done.stderr.toString()}`);
}

/** A project whose checks queue names worker node `linux`. */
async function project(): Promise<{ readonly home: string; readonly repo: string }> {
  const root = await tempRoot("operad-project-");
  const repo = join(root, "project");
  const home = join(root, "home");
  mkdirSync(repo, { recursive: true });
  mkdirSync(home, { recursive: true });
  git(repo, ["init", "-q", "-b", "main"]);
  writeFileSync(join(repo, "README.md"), "# test\n");
  git(repo, ["add", "README.md"]);
  git(repo, ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-qm", "start"]);
  writeFileSync(join(repo, ".git", "info", "exclude"), ".operad/\n.operad-worktrees/\n");
  mkdirSync(join(repo, ".operad"), { recursive: true });
  writeFileSync(
    join(repo, ".operad", "project.json"),
    JSON.stringify({
      remote: null,
      checksQueue: "linux",
      queues: { default: { agents: ["fake"], places: 10 }, linux: { places: 2, workerNode: "linux" } },
    }),
  );
  return { home, repo };
}

interface Served {
  readonly child: Bun.Subprocess<"pipe", "pipe", "inherit">;
  readonly out: Lines;
  readonly port: number;
  readonly code: string | undefined;
  say(line: string): void;
}

async function startServer(where: { readonly home: string; readonly repo: string }, port = 0, join_?: string): Promise<Served> {
  const child = Bun.spawn({
    cmd: [process.execPath, SERVER],
    env: {
      ...process.env,
      NODE_TEST_HOME: where.home,
      NODE_TEST_REPO: where.repo,
      NODE_TEST_COMMIT: version().commit,
      NODE_TEST_SOURCE: version().root,
      NODE_TEST_PORT: String(port),
      ...(join_ === undefined ? {} : { NODE_JOIN: join_ }),
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
  });
  children.push(child);
  const out = new Lines(child.stdout);
  const ready = await out.next((line) => line.startsWith("ready "), 0);
  const code = join_ === undefined ? undefined : (await out.next((line) => line.startsWith("code "), 0)).slice(5);
  return {
    child,
    out,
    port: Number(ready.slice(6)),
    code,
    say: (line) => {
      void child.stdin.write(`${line}\n`);
      void child.stdin.flush();
    },
  };
}

/**
 * Stands between the daemon and the server, as the network does. `drop` cuts
 * every request that is open, the connection's stream included, and refuses
 * new ones until `open`.
 */
interface Proxy {
  readonly url: string;
  /** How many requests it holds unanswered. */
  readonly held: number;
  drop(): void;
  open(): void;
  /** While on, each output send is taken and never answered, as over a link that died without a word. */
  holdOutput(on: boolean): void;
  /** Holds the next output send until `fail` answers it with an error; the connection stays open. */
  failNextOutput(): void;
  /** Answers the held send with an error. */
  fail(): void;
  stop(): void;
}

function startProxy(target: () => number): Proxy {
  const going = new Set<AbortController>();
  let up = true;
  let holding = false;
  let held = 0;
  let failNext = false;
  let failing: ((answer: Response) => void) | undefined;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      if (!up) return new Response("down", { status: 503 });
      const url = new URL(request.url);
      if (failNext && url.pathname === NODE_PATHS.output) {
        failNext = false;
        held += 1;
        return await new Promise<Response>((answer) => {
          failing = answer;
        });
      }
      if (holding && url.pathname === NODE_PATHS.output) {
        held += 1;
        return await new Promise<Response>(() => undefined);
      }
      const cut = new AbortController();
      going.add(cut);
      try {
        const answer = await fetch(`http://127.0.0.1:${target()}${url.pathname}${url.search}`, {
          method: request.method,
          headers: request.headers,
          ...(request.method === "GET" ? {} : { body: await request.arrayBuffer() }),
          signal: cut.signal,
        });
        const reader = answer.body?.getReader();
        // A cut ends the answer where it is, as a closed connection does.
        const body =
          reader === undefined
            ? null
            : new ReadableStream<Uint8Array>({
                async pull(controller) {
                  try {
                    const next = await reader.read();
                    if (next.done) controller.close();
                    else controller.enqueue(next.value);
                  } catch {
                    controller.close();
                  }
                },
                cancel() {
                  cut.abort();
                },
              });
        return new Response(body, { status: answer.status, headers: answer.headers });
      } catch {
        return new Response("cut", { status: 502 });
      }
    },
  });
  const made: Proxy = {
    url: `http://127.0.0.1:${server.port}`,
    get held() {
      return held;
    },
    holdOutput: (on) => {
      holding = on;
    },
    failNextOutput: () => {
      failNext = true;
    },
    fail: () => {
      if (failing === undefined) throw new Error("no output send is held");
      failing(new Response("stumbled", { status: 500 }));
      failing = undefined;
    },
    drop: () => {
      up = false;
      for (const cut of going) cut.abort();
      going.clear();
    },
    open: () => {
      up = true;
    },
    stop: () => void server.stop(true),
  };
  proxies.push(made);
  return made;
}

/** Joins node `linux` to the served child and writes the daemon's folder, as `node join` does. */
async function joinedFolder(served: Served, address = `http://127.0.0.1:${served.port}`): Promise<string> {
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
  writeFileSync(join(dir, "node.json"), JSON.stringify({ server: address, node: "linux", serverKey: answer.serverKey }));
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

async function checked(served: Served, id: string): Promise<{ readonly state: string; readonly lastFailure: string | null }> {
  const line = await served.out.next((one) => one.startsWith(`checked ${id} `), 0);
  return JSON.parse(line.slice(`checked ${id} `.length)) as { state: string; lastFailure: string | null };
}

function checkLog(home: string, id: string): string {
  const directory = projectLogDirectory(home, "p1");
  const name = readdirSync(directory).find((one) => one.includes(id) && one.includes("-check") && !one.includes("prepare"));
  return name === undefined ? "" : readFileSync(join(directory, name), "utf8");
}

function count(text: string, part: string): number {
  return text.split(part).length - 1;
}

/** A check script that starts a program in a session of its own, which its process group does not hold, then waits. */
function holdingScript(folder: string): string {
  const script = join(folder, "hold.sh");
  writeFileSync(
    script,
    [
      `perl -e 'use POSIX qw(setsid); setsid(); open(my $f, ">", "${folder}/grandchild.next") or die; print $f $$; close $f; rename("${folder}/grandchild.next", "${folder}/grandchild"); exec "sleep", "1000"' &`,
      `echo $$ > "${folder}/line.next" && mv "${folder}/line.next" "${folder}/line"`,
      "exec sleep 1000",
      "",
    ].join("\n"),
  );
  return script;
}

describe("a check on a worker node, through its daemon, as real processes", () => {
  test("runs in the daemon's folder; the output and the exit come back to the check's log and result", async () => {
    const where = await project();
    const served = await startServer(where, 0, "linux");
    const dir = await joinedFolder(served);
    startDaemon(dir);
    await served.out.next((line) => line.startsWith("worker node linux: online"), 0);

    served.say("check a echo hello-from-node; pwd; exit 3");
    const first = await checked(served, "a");
    expect(first.lastFailure).toContain("exited 3");
    const log = checkLog(where.home, "a");
    expect(log).toContain("hello-from-node");
    expect(log).toContain(join(realpathSync(dir), "work"));

    // A second commit of the same project sends only what the node lacks, into the same bare repository.
    served.say("check b test -f b.txt && test -f README.md && git log --oneline | wc -l");
    const second = await checked(served, "b");
    expect(second.lastFailure).toBeNull();
    expect(checkLog(where.home, "b")).toMatch(/\b2\b/);
  });

  test("a dropped connection is resumed from what the server got, and the command does not run again", async () => {
    const where = await project();
    const served = await startServer(where, 0, "linux");
    const proxy = startProxy(() => served.port);
    const dir = await joinedFolder(served, proxy.url);
    const daemon = startDaemon(dir);
    await served.out.next((line) => line.startsWith("worker node linux: online"), 0);
    const folder = await tempRoot("operad-run-");

    served.say(`check a echo before-the-drop; echo $$ >> '${folder}/ran'; while [ ! -e '${folder}/go' ]; do sleep 0.05; done; echo after-the-drop`);
    await waitForPid(join(folder, "ran"));
    await waitUntil(() => checkLog(where.home, "a").includes("before-the-drop"), 10_000);

    const dropped = daemon.err.seen.length;
    const offline = served.out.seen.length;
    proxy.drop();
    await daemon.err.next((line) => line.endsWith("the connection to the server dropped"), dropped);
    await served.out.next((line) => line.startsWith("worker node linux: offline"), offline);
    // The command ends while the node is away; its output waits in the daemon's file.
    writeFileSync(join(folder, "go"), "");
    await waitUntil(() => existsSync(join(dir, "runs")) && readdirSync(join(dir, "runs")).some((id) => existsSync(join(dir, "runs", id, "exit.json"))), 10_000);
    proxy.open();

    const result = await checked(served, "a");
    expect(result.lastFailure).toBeNull();
    const log = checkLog(where.home, "a");
    expect(count(log, "before-the-drop")).toBe(1);
    expect(count(log, "after-the-drop")).toBe(1);
    expect(readFileSync(join(folder, "ran"), "utf8").trim().split("\n")).toHaveLength(1);
    // Once the server has the end, the daemon keeps nothing of the run.
    await waitUntil(() => readdirSync(join(dir, "runs")).length === 0, 10_000);
  });

  test("an output send cut off by a dropped connection is sent again on the next one, with the exit, once", async () => {
    const where = await project();
    const served = await startServer(where, 0, "linux");
    const proxy = startProxy(() => served.port);
    const dir = await joinedFolder(served, proxy.url);
    const daemon = startDaemon(dir);
    await served.out.next((line) => line.startsWith("worker node linux: online"), 0);
    const folder = await tempRoot("operad-run-");

    // The first output send goes out and is never answered: the link died under it.
    proxy.holdOutput(true);
    served.say(`check a echo before-the-drop; echo $$ >> '${folder}/ran'; while [ ! -e '${folder}/go' ]; do sleep 0.05; done; echo after-the-drop`);
    await waitForPid(join(folder, "ran"));
    await waitUntil(() => proxy.held > 0, 10_000);

    const dropped = daemon.err.seen.length;
    const offline = served.out.seen.length;
    proxy.drop();
    await daemon.err.next((line) => line.endsWith("the connection to the server dropped"), dropped);
    await served.out.next((line) => line.startsWith("worker node linux: offline"), offline);
    // The command ends before the node is back.
    writeFileSync(join(folder, "go"), "");
    await waitUntil(() => existsSync(join(dir, "runs")) && readdirSync(join(dir, "runs")).some((id) => existsSync(join(dir, "runs", id, "exit.json"))), 10_000);
    proxy.holdOutput(false);
    proxy.open();

    const result = await checked(served, "a");
    expect(result.lastFailure).toBeNull();
    const log = checkLog(where.home, "a");
    expect(count(log, "before-the-drop")).toBe(1);
    expect(count(log, "after-the-drop")).toBe(1);
    expect(readFileSync(join(folder, "ran"), "utf8").trim().split("\n")).toHaveLength(1);
    await waitUntil(() => readdirSync(join(dir, "runs")).length === 0, 10_000);
  });

  test("an output send the server fails, while the run ends, is sent again at once on the same connection, with the exit, once", async () => {
    const where = await project();
    const served = await startServer(where, 0, "linux");
    const proxy = startProxy(() => served.port);
    const dir = await joinedFolder(served, proxy.url);
    startDaemon(dir);
    await served.out.next((line) => line.startsWith("worker node linux: online"), 0);
    const folder = await tempRoot("operad-run-");

    proxy.failNextOutput();
    served.say(`check a echo before-the-failure; echo $$ >> '${folder}/ran'; while [ ! -e '${folder}/go' ]; do sleep 0.05; done; echo after-the-failure`);
    await waitForPid(join(folder, "ran"));
    await waitUntil(() => proxy.held > 0, 10_000);
    // While the first send waits, the command writes more and ends: both ask for another send.
    writeFileSync(join(folder, "go"), "");
    await waitUntil(() => existsSync(join(dir, "runs")) && readdirSync(join(dir, "runs")).some((id) => existsSync(join(dir, "runs", id, "exit.json"))), 10_000);
    // The send fails with the connection still open; nothing else happens after it.
    proxy.fail();

    const result = await checked(served, "a");
    expect(result.lastFailure).toBeNull();
    const log = checkLog(where.home, "a");
    expect(count(log, "before-the-failure")).toBe(1);
    expect(count(log, "after-the-failure")).toBe(1);
    expect(readFileSync(join(folder, "ran"), "utf8").trim().split("\n")).toHaveLength(1);
    await waitUntil(() => readdirSync(join(dir, "runs")).length === 0, 10_000);
  });

  test("closing the task ends the run on the node, a program that left its process group included", async () => {
    const where = await project();
    const served = await startServer(where, 0, "linux");
    const dir = await joinedFolder(served);
    startDaemon(dir);
    await served.out.next((line) => line.startsWith("worker node linux: online"), 0);
    const folder = await tempRoot("operad-run-");

    served.say(`check a sh '${holdingScript(folder)}'`);
    const line = await waitForPid(join(folder, "line"));
    const grandchild = await waitForPid(join(folder, "grandchild"));
    // The grandchild is outside the line's group: a stop of the group alone would leave it.
    expect(groupOf(grandchild)).not.toBe(groupOf(line));

    served.say("close a");
    await checked(served, "a");
    await waitForGone(line, 10_000);
    await waitForGone(grandchild, 10_000);
  });

  test("a server that stops and starts again no longer waits for the run, so the node ends it", async () => {
    const where = await project();
    const first = await startServer(where, 0, "linux");
    const dir = await joinedFolder(first);
    const daemon = startDaemon(dir);
    await first.out.next((line) => line.startsWith("worker node linux: online"), 0);
    const folder = await tempRoot("operad-run-");

    first.say(`check a sh '${holdingScript(folder)}'`);
    const line = await waitForPid(join(folder, "line"));
    const grandchild = await waitForPid(join(folder, "grandchild"));

    const mark = daemon.err.seen.length;
    first.child.kill("SIGKILL");
    await first.child.exited;
    await daemon.err.next((one) => one.endsWith("the connection to the server dropped"), mark);
    const second = await startServer(where, first.port);
    await second.out.next((one) => one.startsWith("worker node linux: online"), 0);
    await waitForGone(line, 10_000);
    await waitForGone(grandchild, 10_000);
  });

  test("removing the node while it runs a check ends the run on the node", async () => {
    const where = await project();
    const served = await startServer(where, 0, "linux");
    const dir = await joinedFolder(served);
    const daemon = startDaemon(dir);
    await served.out.next((line) => line.startsWith("worker node linux: online"), 0);
    const folder = await tempRoot("operad-run-");

    served.say(`check a sh '${holdingScript(folder)}'`);
    const line = await waitForPid(join(folder, "line"));
    const grandchild = await waitForPid(join(folder, "grandchild"));
    served.say("remove linux");
    await served.out.next((one) => one === "worker node linux: offline (removed)", 0);
    await waitForGone(line, 10_000);
    await waitForGone(grandchild, 10_000);
    // The stop came on the connection: when the daemon dials again and is refused, it has no run left to stop.
    await daemon.err.next((one) => one.endsWith("the node is not known or its signature does not hold"), 0);
    expect(daemon.err.seen.join("\n")).not.toContain("the server will not take");
  });

  test("a node removed while it was away is refused when it dials again, and ends its runs", async () => {
    const where = await project();
    const served = await startServer(where, 0, "linux");
    const proxy = startProxy(() => served.port);
    const dir = await joinedFolder(served, proxy.url);
    const daemon = startDaemon(dir);
    await served.out.next((line) => line.startsWith("worker node linux: online"), 0);
    const folder = await tempRoot("operad-run-");

    served.say(`check a sh '${holdingScript(folder)}'`);
    const line = await waitForPid(join(folder, "line"));
    const grandchild = await waitForPid(join(folder, "grandchild"));
    const dropped = daemon.err.seen.length;
    proxy.drop();
    await daemon.err.next((one) => one.endsWith("the connection to the server dropped"), dropped);
    served.say("remove linux");
    // The server no longer waits for the run of a node that is gone.
    expect((await checked(served, "a")).lastFailure).toBe(workerNodeDoesNotAnswer("linux"));
    proxy.open();
    await daemon.err.next((one) => one.endsWith("stopping 1 run(s) the server will not take"), dropped);
    await waitForGone(line, 10_000);
    await waitForGone(grandchild, 10_000);
  });

  test("a run whose daemon was killed fails the check once the node connects again, and is not run again", async () => {
    const where = await project();
    const served = await startServer(where, 0, "linux");
    const dir = await joinedFolder(served);
    const first = startDaemon(dir);
    await served.out.next((line) => line.startsWith("worker node linux: online"), 0);
    const folder = await tempRoot("operad-run-");

    served.say(`check a echo $$ >> '${folder}/ran'; exec sleep 1000`);
    const line = await waitForPid(join(folder, "ran"));
    const offline = served.out.seen.length;
    first.child.kill("SIGKILL");
    await first.child.exited;
    await served.out.next((one) => one.startsWith("worker node linux: offline"), offline);
    // The killed daemon's sentinel ends the line's group without it.
    await waitForGone(line, 10_000);

    // While the node is away the check waits for it; a daemon that starts has no such run and says so.
    startDaemon(dir);
    const result = await checked(served, "a");
    expect(result.lastFailure).toBe(workerNodeDoesNotAnswer("linux"));
    expect(readFileSync(join(folder, "ran"), "utf8").trim().split("\n")).toHaveLength(1);
  });

  test("a daemon that starts stops what a run of an earlier daemon in its folder left running", async () => {
    const where = await project();
    const served = await startServer(where, 0, "linux");
    const dir = await joinedFolder(served);
    // What a killed daemon's run left: a program in a session of its own that carries the run's marker.
    const left = Bun.spawn({
      // Bun, not the system's sleep: macOS hides the environment of its own programs.
      cmd: ["perl", "-e", "use POSIX qw(setsid); setsid(); exec $ARGV[0], '-e', 'setInterval(() => {}, 1000)'", process.execPath],
      env: { ...process.env, [MARKER_ENV]: "an-earlier-run:check", [MARKER_HOME_ENV]: homeToken(dir) },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    children.push(left);
    const daemon = startDaemon(dir);
    await daemon.err.next((line) => line.includes("daemon start: stopping 1 process it left running"), 0);
    await daemon.err.next((line) => line.includes("connected to"), 0);
    expect(await left.exited).not.toBe(0);
  });

  test("a check whose node is offline waits, says which node, never runs here, and runs once the node connects", async () => {
    const where = await project();
    const served = await startServer(where, 0, "linux");
    const dir = await joinedFolder(served);
    const folder = await tempRoot("operad-run-");

    served.say(`check a pwd > '${folder}/where'`);
    await served.out.next((line) => line === `reason a ${workerNodeDoesNotAnswer("linux")}`, 0);
    expect(existsSync(join(folder, "where"))).toBe(false);

    startDaemon(dir);
    const result = await checked(served, "a");
    expect(result.lastFailure).toBeNull();
    expect(readFileSync(join(folder, "where"), "utf8").trim().startsWith(join(realpathSync(dir), "work"))).toBe(true);
  });
});
