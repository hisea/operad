/** Which folders a worker node keeps: a real server child, a real daemon child and a real pi or the scripted claude, with a model service of the test's own. */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { nodeTaskKey } from "../../src/projects/node-session.ts";
import { WAITING_FOR_ACCEPTANCE } from "../../src/tasks/waiting.ts";
import type { ModelRequest } from "../fixtures/fake-model.ts";
import { AGENTS, connected, findings, MINOR, reach, reviewing, SERVER, stopAgentWorld, tasksFolder, world as worldOf, type World } from "../fixtures/node-agent-world.ts";
import { joinedFolder, startDaemon, startServer, type Daemon, type Served } from "../fixtures/node-world.ts";
import { git } from "../fixtures/runner-world.ts";
import { waitLine } from "../fixtures/wait-line.ts";
import { cleanupTempRoots, tempRoot, waitForGone, waitForPid, waitUntil } from "../support.ts";

afterAll(cleanupTempRoots);
afterEach(stopAgentWorld);

const NO_REVIEW = { review: undefined };

/** The folders of tasks the node has, by name. */
function folders(dir: string, where: World): readonly string[] {
  return readdirSync(tasksFolder(dir, where)).sort();
}

interface Running {
  readonly served: Served;
  readonly dir: string;
  readonly daemon: Daemon;
}

async function running(where: World): Promise<Running> {
  const served = await startServer(SERVER, where, 0, "linux");
  const dir = await joinedFolder(served);
  const daemon = startDaemon(dir, where.env);
  await connected(served);
  return { served, dir, daemon };
}

async function offline({ served, daemon }: Running): Promise<void> {
  const from = served.out.seen.length;
  daemon.child.kill("SIGKILL");
  await daemon.child.exited;
  await served.out.next((line) => line.startsWith("worker node linux: offline"), from);
}

/** A commit the agent makes of a new file. */
function commits(file: string): { readonly command: string } {
  return { command: `echo '${file}' > '${file}' && git add '${file}' && git commit -qm 'add ${file}' && echo committed-${file}` };
}

/** Opens task `a` on the node, has its agent commit, and leaves it waiting to be accepted with its work here. */
async function written(where: World, served: Served): Promise<void> {
  served.say("open a node");
  (await where.model.next()).call("bash", commits("made.txt"));
  (await where.model.next()).say("made it");
  await reach(served, (task) => task.id === "a" && task.state === "pending" && task.reason === WAITING_FOR_ACCEPTANCE);
}

/** Has another task's agent reach the node: what the server told it to keep before is done by then. */
async function another(where: World, served: Served): Promise<ModelRequest> {
  served.say("open b node");
  return await where.model.next();
}

/** Whether the server holds that the node has the folder named for this task. */
async function made(served: Served, task: string): Promise<boolean> {
  const from = served.out.seen.length;
  served.say(`made ${task}`);
  return (await served.out.next((line) => line.startsWith(`made ${task} `), from)).endsWith(" true");
}

/** Waits until the server says it was told of a folder the node kept. */
async function saidKept(served: Served, from: number): Promise<string> {
  return await served.out.next((line) => line.startsWith("worker node linux: kept "), from);
}

describe.each(AGENTS)("the folders of a worker node, with %s", (agent) => {
  const world = (settings: Readonly<Record<string, unknown>> = {}): Promise<World> => worldOf(settings, agent);

  test("a review's folder goes once the review is done, while the task it reviewed is still open", async () => {
    const go = join(await tempRoot("operad-run-"), "go");
    // What the prepare commands make on the node is no work of the review's.
    const where = await world({ mergedCheck: [waitLine(go)], prepare: ['case "$PWD" in */tasks/*) echo built > built.txt;; esac'] });
    const { served, dir } = await running(where);
    const { review, asked } = await reviewing(where, served);
    expect(folders(dir, where)).toEqual([nodeTaskKey(review.id)]);
    asked.say(findings([MINOR]));
    await reach(served, (task) => task.id === "a" && task.step === "merge");
    await waitUntil(() => folders(dir, where).length === 0, 10_000);
    writeFileSync(go, "");
    await reach(served, (task) => task.id === "a" && task.state === "done");
  });

  test("a review's folder stays when its agent left commits or files there, and the log says so", async () => {
    const where = await world();
    const { served, dir } = await running(where);
    const { review, asked } = await reviewing(where, served);
    asked.call("bash", { command: `${commits("mine.txt").command}; echo left > left.txt` });
    const from = served.out.seen.length;
    (await where.model.next()).say(findings([MINOR]));
    const said = await saidKept(served, from);
    expect(said).toContain("only to be read");
    expect(said).toContain(nodeTaskKey(review.id));
    const tree = join(tasksFolder(dir, where), nodeTaskKey(review.id), "tree");
    expect(readFileSync(join(tree, "left.txt"), "utf8")).toBe("left\n");
    expect(git(tree, ["log", "-1", "--format=%s"])).toBe("add mine.txt");
    await reach(served, (task) => task.id === "a" && task.state === "done");
  });

  test("a review that goes on in a tree already prepared still keeps what its agent leaves there", async () => {
    const where = await world();
    const { served, dir } = await running(where);
    const { asked } = await reviewing(where, served);
    asked.call("bash", { command: "echo a-turn" });
    await where.model.next();
    served.say("stop");
    await served.child.exited;

    const next = await startServer(SERVER, where, served.port);
    const again = await where.model.next();
    again.call("bash", { command: "echo left > left.txt" });
    const from = next.out.seen.length;
    (await where.model.next()).say(findings([MINOR]));
    expect(await saidKept(next, from)).toContain("only to be read");
    await reach(next, (task) => task.id === "a" && task.state === "done");
  });

  test("a link that only reads loses its folder once it is done; the chain's own folder stays for the links that write", async () => {
    const where = await world({
      ...NO_REVIEW,
      kinds: {
        plan: { queue: "node", brief: "plan.md", changes: false, then: "code" },
        code: { queue: "node", brief: "work.md", then: "polish" },
        polish: { queue: "node", brief: "work.md", changes: true },
      },
      defaultKind: "plan",
    });
    mkdirSync(join(where.repo, ".operad", "brief"), { recursive: true });
    for (const name of ["plan", "work"]) writeFileSync(join(where.repo, ".operad", "brief", `${name}.md`), `the ${name} brief\n`);
    const { served, dir } = await running(where);
    served.say("open a");
    const plan = await where.model.next();
    expect(folders(dir, where)).toHaveLength(1);
    expect(folders(dir, where)).not.toContain(nodeTaskKey("a"));
    plan.say("the plan is simple");

    const code = await where.model.next();
    await waitUntil(() => folders(dir, where).join() === nodeTaskKey("a"), 10_000);
    // Git ignores it, so only the folder itself can hand it to the next link.
    code.call("bash", { command: `mkdir -p .operad && echo from-the-code-link > .operad/built && ${commits("made.txt").command}` });
    (await where.model.next()).say("made");

    const polish = await where.model.next();
    expect(folders(dir, where)).toEqual([nodeTaskKey("a")]);
    polish.call("bash", { command: "cat .operad/built" });
    const polished = await where.model.next();
    expect(polished.text.slice(polished.text.lastIndexOf('"role":"tool"'))).toContain("from-the-code-link");
    polished.say("shiny");
    await reach(served, (task) => task.id === "a" && task.state === "pending");
  });

  test("a task that ended while the node was away is cleaned when the node connects", async () => {
    const where = await world(NO_REVIEW);
    const node = await running(where);
    const { served, dir } = node;
    await written(where, served);
    expect(await made(served, "a")).toBe(true);
    await offline(node);
    served.say("accept a");
    await reach(served, (task) => task.id === "a" && task.state === "done");
    expect(folders(dir, where)).toEqual([nodeTaskKey("a")]);
    // The node is told to drop it when it connects: as far as the server knows, it is gone.
    expect(await made(served, "a")).toBe(false);

    startDaemon(dir, where.env);
    await waitUntil(() => folders(dir, where).length === 0, 10_000);
  });

  test("the same after a server restart, also when no queue of the project names the node any more", async () => {
    const where = await world(NO_REVIEW);
    const node = await running(where);
    const { served, dir } = node;
    await written(where, served);
    await offline(node);
    served.say("accept a");
    await reach(served, (task) => task.id === "a" && task.state === "done");
    served.say("stop");
    await served.child.exited;
    const file = join(where.repo, ".operad", "project.json");
    const settings = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify({ ...settings, queues: { default: { agents: ["fake"], places: 5 } } }));

    await startServer(SERVER, where, served.port);
    expect(folders(dir, where)).toEqual([nodeTaskKey("a")]);
    startDaemon(dir, where.env);
    await waitUntil(() => folders(dir, where).length === 0, 10_000);
  });

  test("a folder with no record of what the server holds, as an older daemon left it, stays and the log says so", async () => {
    const where = await world(NO_REVIEW);
    const node = await running(where);
    const { served, dir } = node;
    await written(where, served);
    await offline(node);
    rmSync(join(tasksFolder(dir, where), nodeTaskKey("a"), "server.json"));
    served.say("accept a");
    await reach(served, (task) => task.id === "a" && task.state === "done");

    const from = served.out.seen.length;
    startDaemon(dir, where.env);
    const said = await saidKept(served, from);
    expect(said).toContain(nodeTaskKey("a"));
    expect(said).toContain("no record");
    expect(folders(dir, where)).toEqual([nodeTaskKey("a")]);
  });

  test("a daemon killed while it saves a tree's state leaves nothing in the system's temporary folder, and its next start empties its own", async () => {
    const where = await world(NO_REVIEW);
    const system = await tempRoot("operad-system-");
    const notes = await tempRoot("operad-run-");
    const served = await startServer(SERVER, where, 0, "linux");
    const dir = await joinedFolder(served);
    const first = startDaemon(dir, { ...where.env, TMPDIR: system });
    await connected(served);
    served.say("open a node");
    // Git runs this filter as the daemon saves what the agent left, and waits in it.
    const filter = join(notes, "filter.sh");
    writeFileSync(filter, `echo $PPID > '${notes}/git'\necho $$ > '${notes}/filter'\n${waitLine(`${notes}/go`)}\ncat\n`);
    (await where.model.next()).call("bash", {
      command: `echo held > held.txt && echo 'held.txt filter=hold' > .gitattributes && git config filter.hold.clean "sh '${filter}'"`,
    });
    (await where.model.next()).say("done");
    const holding = await waitForPid(join(notes, "filter"));
    const adding = await waitForPid(join(notes, "git"));
    const from = served.out.seen.length;
    first.child.kill("SIGKILL");
    await first.child.exited;
    await served.out.next((line) => line.startsWith("worker node linux: offline"), from);
    const saved = (folder: string): readonly string[] => readdirSync(folder).filter((name) => name.startsWith("operad-tree-"));
    expect(saved(system)).toEqual([]);
    expect(saved(join(dir, "tmp"))).toHaveLength(1);

    // The git command of the killed daemon ends first: nothing of it may write later.
    writeFileSync(join(notes, "go"), "");
    await waitForGone(holding, 10_000);
    await waitForGone(adding, 10_000);
    startDaemon(dir, { ...where.env, TMPDIR: system });
    // The round ends as one whose node lost it: the test ends with nothing being brought back.
    await served.out.next((line) => line === "waits 10000", from);
    expect(existsSync(join(dir, "tmp"))).toBe(false);
  });

  test("a second daemon from the same folder is refused", async () => {
    const where = await world(NO_REVIEW);
    const { dir } = await running(where);
    const second = startDaemon(dir, where.env);
    await second.err.next((line) => line.includes(`a daemon already runs from ${dir}`), 0);
    expect(await second.child.exited).not.toBe(0);
  });

  test("a folder with work the server did not get stays, and the server's log says so", async () => {
    const where = await world(NO_REVIEW);
    const node = await running(where);
    const { served, dir } = node;
    served.say("open a node");
    (await where.model.next()).call("bash", { command: `${commits("made.txt").command}; echo left > left.txt` });
    await where.model.next();
    await offline(node);
    served.say("close a");
    await reach(served, (task) => task.id === "a" && task.state === "closed");

    const from = served.out.seen.length;
    startDaemon(dir, where.env);
    const said = await saidKept(served, from);
    expect(said).toContain('branch "work/a"');
    expect(said).toContain(nodeTaskKey("a"));
    const tree = join(tasksFolder(dir, where), nodeTaskKey("a"), "tree");
    expect(readFileSync(join(tree, "left.txt"), "utf8")).toBe("left\n");
    expect(git(tree, ["log", "-1", "--format=%s", "work/a"])).toBe("add made.txt");
  });

  test("a folder whose branch has commits the tree left stays", async () => {
    const where = await world(NO_REVIEW);
    const { served, dir } = await running(where);
    served.say("open a node");
    (await where.model.next()).call("bash", { command: `${commits("made.txt").command} && git checkout -q --detach HEAD~1` });
    (await where.model.next()).say("done");
    await reach(served, (task) => task.id === "a" && task.state === "pending");
    const from = served.out.seen.length;
    served.say("close a");
    await saidKept(served, from);
    const tree = join(tasksFolder(dir, where), nodeTaskKey("a"), "tree");
    expect(git(tree, ["log", "-1", "--format=%s", "work/a"])).toBe("add made.txt");
  });

  test("a folder whose work is kept under a git ref on the server's machine stays until the ref is gone", async () => {
    const where = await world(NO_REVIEW);
    const { served, dir } = await running(where);
    served.say("open a node");
    (await where.model.next()).call("bash", commits("there.txt"));
    const second = await where.model.next();
    git(join(where.repo, ".operad-worktrees", "a"), ["commit", "-q", "--allow-empty", "-m", "here"]);
    second.say("done");
    await reach(served, (task) => task.id === "a" && task.state === "pending");
    const from = served.out.seen.length;
    served.say("close a");
    await served.out.next((line) => line.startsWith("task a: its folder on a worker node stays, as refs/operad/worker-node/a "), from);
    const other = await another(where, served);
    expect(existsSync(join(tasksFolder(dir, where), nodeTaskKey("a"), "tree", "there.txt"))).toBe(true);

    git(where.repo, ["update-ref", "-d", "refs/operad/worker-node/a"]);
    other.say("nothing to do");
    // The round ends once its work is back on the server's machine: only then may the test end.
    await reach(served, (task) => task.id === "b" && task.state === "done", from);
    await waitUntil(() => !folders(dir, where).includes(nodeTaskKey("a")), 10_000);
  });
});
