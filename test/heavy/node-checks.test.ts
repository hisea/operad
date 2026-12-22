import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { projectLogDirectory } from "../../src/projects/log.ts";
import { homeToken, MARKER_ENV, MARKER_HOME_ENV } from "../../src/platform/step-reap.ts";
import { workerNodeDoesNotAnswer } from "../../src/projects/worker-nodes.ts";
import { endAfterTest, holdingScript, joinedFolder, startDaemon, startProxy, startServer, stopNodeWorld, type Served } from "../fixtures/node-world.ts";
import { cleanupTempRoots, groupOf, tempRoot, waitForGone, waitForPid, waitUntil } from "../support.ts";
import { waitLine } from "../fixtures/wait-line.ts";

afterAll(cleanupTempRoots);
afterEach(stopNodeWorld);

const ROOT = resolve(import.meta.dir, "../..");
const SERVER = join(ROOT, "test/fixtures/node-check-server.ts");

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

describe("a check on a worker node, through its daemon, as real processes", () => {
  test("runs in the daemon's folder; the output and the exit come back to the check's log and result", async () => {
    const where = await project();
    const served = await startServer(SERVER, where, 0, "linux");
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
    const served = await startServer(SERVER, where, 0, "linux");
    const proxy = startProxy(() => served.port);
    const dir = await joinedFolder(served, proxy.url);
    const daemon = startDaemon(dir);
    await served.out.next((line) => line.startsWith("worker node linux: online"), 0);
    const folder = await tempRoot("operad-run-");

    served.say(`check a echo before-the-drop; echo $$ >> '${folder}/ran'; ${waitLine(`${folder}/go`)}; echo after-the-drop`);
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
    const served = await startServer(SERVER, where, 0, "linux");
    const proxy = startProxy(() => served.port);
    const dir = await joinedFolder(served, proxy.url);
    const daemon = startDaemon(dir);
    await served.out.next((line) => line.startsWith("worker node linux: online"), 0);
    const folder = await tempRoot("operad-run-");

    // The first output send goes out and is never answered: the link died under it.
    proxy.holdOutput(true);
    served.say(`check a echo before-the-drop; echo $$ >> '${folder}/ran'; ${waitLine(`${folder}/go`)}; echo after-the-drop`);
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
    const served = await startServer(SERVER, where, 0, "linux");
    const proxy = startProxy(() => served.port);
    const dir = await joinedFolder(served, proxy.url);
    startDaemon(dir);
    await served.out.next((line) => line.startsWith("worker node linux: online"), 0);
    const folder = await tempRoot("operad-run-");

    proxy.failNextOutput();
    served.say(`check a echo before-the-failure; echo $$ >> '${folder}/ran'; ${waitLine(`${folder}/go`)}; echo after-the-failure`);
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
    const served = await startServer(SERVER, where, 0, "linux");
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
    const first = await startServer(SERVER, where, 0, "linux");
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
    const second = await startServer(SERVER, where, first.port);
    await second.out.next((one) => one.startsWith("worker node linux: online"), 0);
    await waitForGone(line, 10_000);
    await waitForGone(grandchild, 10_000);
  });

  test("removing the node while it runs a check ends the run on the node", async () => {
    const where = await project();
    const served = await startServer(SERVER, where, 0, "linux");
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
    const served = await startServer(SERVER, where, 0, "linux");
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
    const served = await startServer(SERVER, where, 0, "linux");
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
    const served = await startServer(SERVER, where, 0, "linux");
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
    endAfterTest(left);
    const daemon = startDaemon(dir);
    await daemon.err.next((line) => line.includes("daemon start: stopping 1 process it left running"), 0);
    await daemon.err.next((line) => line.includes("connected to"), 0);
    expect(await left.exited).not.toBe(0);
  });

  test("a check whose node is offline waits, says which node, never runs here, and runs once the node connects", async () => {
    const where = await project();
    const served = await startServer(SERVER, where, 0, "linux");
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
