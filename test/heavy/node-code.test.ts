/** A task whose agent writes code on a worker node, through its daemon: its commits and files come back to the task's work tree here. */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { nodeTaskKey } from "../../src/projects/node-session.ts";
import { workerNodeDoesNotAnswer } from "../../src/projects/worker-nodes.ts";
import { WAITING_FOR_ACCEPTANCE } from "../../src/tasks/waiting.ts";
import type { ModelRequest } from "../fixtures/fake-model.ts";
import { AGENTS, chatOf, connected, dropped, noRuns, reach, SERVER, stopAgentWorld, tasksFolder, world as worldOf, type World } from "../fixtures/node-agent-world.ts";
import { holdingScript, joinedFolder, startDaemon, startProxy, startServer, type Served } from "../fixtures/node-world.ts";
import { commitFile, git } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, groupOf, tempRoot, waitForGone, waitForPid, waitUntil } from "../support.ts";

afterAll(cleanupTempRoots);
afterEach(stopAgentWorld);

/** Reviews are the other file's: no task of these tests has one. */
const NO_REVIEW = { review: undefined };

const accepting = (task: { readonly id: string; readonly state: string; readonly reason?: string }): boolean =>
  task.id === "a" && task.state === "pending" && task.reason === WAITING_FOR_ACCEPTANCE;

/** Opens task `a` in the queue of the node and gives its agent's first request. */
async function coding(where: World, served: Served): Promise<ModelRequest> {
  served.say("open a node");
  return await where.model.next();
}

/** The task's work tree on the server's machine. */
function treeHere(where: World): string {
  return join(where.repo, ".operad-worktrees", "a");
}

/** A commit the agent makes of a new file. */
function commits(file: string, text = file): { readonly command: string } {
  return { command: `echo '${text}' > '${file}' && git add '${file}' && git commit -qm 'add ${file}' && echo committed-${file}` };
}

describe.each(AGENTS)("code on a worker node, with %s", (agent) => {
  const world = (settings: Readonly<Record<string, unknown>> = {}): Promise<World> => worldOf(settings, agent);

  test("its commits land on the task's branch here and the files it left in the task's tree; checks and merge stay here", async () => {
    const where = await world(NO_REVIEW);
    const served = await startServer(SERVER, where, 0, "linux");
    const dir = await joinedFolder(served);
    startDaemon(dir, where.env);
    await connected(served);

    const asked = await coding(where, served);
    expect(asked.text).toContain("commit your changes before you finish");
    asked.call("bash", { command: "pwd; git branch --show-current; echo main is $(git rev-parse main)" });
    const second = await where.model.next();
    expect(second.text).toContain(join(tasksFolder(dir, where), nodeTaskKey("a"), "tree"));
    expect(second.text).toContain("work/a");
    expect(second.text).toContain(`main is ${git(where.repo, ["rev-parse", "main"])}`);
    // Nothing of the server's machine is named to the agent.
    expect(second.text).not.toContain(where.repo);
    second.call("bash", commits("made.txt"));
    const third = await where.model.next();
    expect(third.text).toContain("committed-made.txt");
    third.call("bash", { command: "echo changed >> .gitignore; echo left > left.txt; echo built > .operad-built" });
    (await where.model.next()).say("made it");

    const done = await reach(served, (task) => task.id === "a" && task.step === "check");
    expect(done.state).toBe("working");
    const tree = treeHere(where);
    expect(git(tree, ["log", "-1", "--format=%s by %an <%ae>", "work/a"])).toBe("add made.txt by test <test@example.com>");
    expect(readFileSync(join(tree, "made.txt"), "utf8")).toBe("made.txt\n");
    expect(readFileSync(join(tree, "left.txt"), "utf8")).toBe("left\n");
    expect(git(tree, ["status", "--porcelain"])).toBe(" M .gitignore\n?? .operad-built\n?? left.txt".trim());
    // The tree on the node goes once the task ended.
    git(tree, ["checkout", "-q", ".gitignore"]);
    git(tree, ["clean", "-qf"]);
    await reach(served, (task) => task.id === "a" && task.state === "pending");
    served.say("accept a");
    await reach(served, (task) => task.id === "a" && task.state === "done");
    expect(git(where.repo, ["ls-tree", "--name-only", "main"])).toContain("made.txt");
    await noRuns(dir);
    await waitUntil(() => readdirSync(tasksFolder(dir, where)).length === 0, 10_000);
  });

  test("a next round goes on in the node's tree with what changed here meanwhile, and prepares the tree only when it is new or changed", async () => {
    const notes = await tempRoot("operad-prepare-");
    const where = await world({ ...NO_REVIEW, prepare: [`pwd >> '${notes}/ran'`] });
    const served = await startServer(SERVER, where, 0, "linux");
    const dir = await joinedFolder(served);
    startDaemon(dir, where.env);
    await connected(served);
    const there = join(tasksFolder(dir, where), nodeTaskKey("a"), "tree");
    const prepared = (): number => readFileSync(join(notes, "ran"), "utf8").split("\n").filter((line) => line === there).length;

    const asked = await coding(where, served);
    expect(prepared()).toBe(1);
    asked.call("bash", commits("one.txt"));
    (await where.model.next()).say("one");
    await reach(served, accepting);

    let from = served.out.seen.length;
    served.say("reply a go-on");
    const second = await where.model.next();
    expect(second.text).toContain("committed-one.txt");
    expect(second.text).toContain("go-on");
    expect(prepared()).toBe(1);
    second.call("bash", commits("two.txt"));
    (await where.model.next()).say("two");
    await reach(served, accepting, from);
    expect(git(where.repo, ["log", "--format=%s", "main..work/a"]).split("\n")).toEqual(["add two.txt", "add one.txt"]);

    commitFile(treeHere(where), "from-here.txt", "here\n");
    from = served.out.seen.length;
    served.say("reply a and-again");
    const third = await where.model.next();
    expect(prepared()).toBe(2);
    third.call("bash", { command: "cat from-here.txt; git log --format=%s -1" });
    const fourth = await where.model.next();
    expect(fourth.text).toContain("here\\nfrom-here.txt");
    fourth.say("three");
    await reach(served, accepting, from);
    expect(git(where.repo, ["log", "--format=%s", "-1", "work/a"])).toBe("from-here.txt");
  });

  test("prepare commands that fail on the node stop the task, which says so", async () => {
    const where = await world({ ...NO_REVIEW, prepare: ["case \"$PWD\" in */.operad-worktrees/*) true;; *) exit 3;; esac"] });
    const served = await startServer(SERVER, where, 0, "linux");
    startDaemon(await joinedFolder(served), where.env);
    await connected(served);
    served.say("open a node");
    const stopped = await reach(served, (task) => task.id === "a" && task.state === "pending");
    expect(stopped.reason).toBe("step failed: prepare failed: the command exited 3");
  });

  test("a connection that drops while the work comes back goes on where it was, and nothing is lost", async () => {
    const where = await world(NO_REVIEW);
    const served = await startServer(SERVER, where, 0, "linux");
    const proxy = startProxy(() => served.port);
    const dir = await joinedFolder(served, proxy.url);
    const daemon = startDaemon(dir, where.env);
    await connected(served);

    const asked = await coding(where, served);
    // More than one part of output, which no compression makes small.
    asked.call("bash", { command: "head -c 400000 /dev/urandom > big && git add big && git commit -qm big && git hash-object big" });
    const second = await where.model.next();
    const [object] = /[0-9a-f]{40}/.exec(second.text.slice(second.text.lastIndexOf('"role":"tool"'))) ?? [];
    if (object === undefined) throw new Error("the agent made no file");
    proxy.holdOutputAfterExit();
    second.say("big it is");
    await waitUntil(() => proxy.held === 1, 10_000);
    expect(existsSync(join(treeHere(where), "big"))).toBe(false);
    await dropped(daemon, served, () => proxy.drop());
    proxy.holdOutput(false);
    proxy.open();
    await reach(served, accepting);
    expect(git(where.repo, ["rev-parse", "work/a:big"])).toBe(object);
    expect((await chatOf(served, "a")).filter((message) => message.role === "agent")).toHaveLength(1);
    await noRuns(dir);
  });

  test("a daemon that was killed keeps the work in its tree; the same session goes on from it", async () => {
    const where = await world(NO_REVIEW);
    const served = await startServer(SERVER, where, 0, "linux");
    const dir = await joinedFolder(served);
    const first = startDaemon(dir, where.env);
    await connected(served);
    const asked = await coding(where, served);
    asked.call("bash", { command: commits("before.txt").command + "; echo half > half.txt" });
    await where.model.next();
    const from = served.out.seen.length;
    first.child.kill("SIGKILL");
    await first.child.exited;
    await served.out.next((one) => one.startsWith("worker node linux: offline"), from);
    // What a git command that was killed at its work leaves.
    const there = join(tasksFolder(dir, where), nodeTaskKey("a"), "tree");
    writeFileSync(git(there, ["rev-parse", "--path-format=absolute", "--git-path", "index.lock"]), "");
    startDaemon(dir, where.env);
    await served.out.next((one) => one === "waits 10000", from);
    served.say("fire 10000");
    const again = await where.model.next();
    expect(again.text).toContain("committed-before.txt");
    again.call("bash", { command: "cat half.txt; git add half.txt && rm -f half.txt && git reset -q && git log -1 --format=%s" });
    const last = await where.model.next();
    expect(last.text).toContain("half\\nadd before.txt");
    last.say("done");
    await reach(served, accepting);
    expect(git(where.repo, ["log", "--format=%s", "main..work/a"])).toBe("add before.txt");
    const failed = (await chatOf(served, "a")).filter((message) => message.failed === true);
    expect(failed.map((message) => message.failureMessage)).toEqual([workerNodeDoesNotAnswer("linux")]);
  });

  test("a daemon killed after the agent's result came and before its end did still gives the work back", async () => {
    const where = await world(NO_REVIEW);
    const served = await startServer(SERVER, where, 0, "linux");
    const proxy = startProxy(() => served.port);
    const dir = await joinedFolder(served, proxy.url);
    const first = startDaemon(dir, where.env);
    await connected(served);
    const asked = await coding(where, served);
    asked.call("bash", commits("made.txt"));
    const last = await where.model.next();
    proxy.holdExit(true);
    last.say("made it");
    // The node sends the end only once the server has all output, the result included.
    await waitUntil(() => proxy.held === 1, 10_000);
    const from = served.out.seen.length;
    first.child.kill("SIGKILL");
    await first.child.exited;
    await served.out.next((one) => one.startsWith("worker node linux: offline"), from);
    proxy.holdExit(false);
    startDaemon(dir, where.env);
    await reach(served, accepting);
    expect(git(where.repo, ["log", "--format=%s", "main..work/a"])).toBe("add made.txt");
    expect((await chatOf(served, "a")).filter((message) => message.role === "agent")).toHaveLength(1);
  });

  test("a server that was killed starts the agent again on the node, where the work it did before still is", async () => {
    const where = await world(NO_REVIEW);
    const served = await startServer(SERVER, where, 0, "linux");
    const dir = await joinedFolder(served);
    startDaemon(dir, where.env);
    await connected(served);
    const asked = await coding(where, served);
    asked.call("bash", commits("before.txt"));
    await where.model.next();
    served.child.kill("SIGKILL");
    await served.child.exited;

    const next = await startServer(SERVER, where, served.port);
    const again = await where.model.next();
    again.call("bash", { command: "git log -1 --format=%s" });
    const last = await where.model.next();
    expect(last.text).toContain("add before.txt");
    last.say("done");
    await reach(next, accepting);
    expect(git(where.repo, ["log", "--format=%s", "main..work/a"])).toBe("add before.txt");
  });

  test("a message to the task reaches it while it works, and a question of its own is answered as one of a task here", async () => {
    const where = await world(NO_REVIEW);
    const served = await startServer(SERVER, where, 0, "linux");
    startDaemon(await joinedFolder(served), where.env);
    await connected(served);
    const asked = await coding(where, served);
    asked.call("operad_ask", { questions: [{ text: "Which one?" }] });
    let next = await where.model.next();
    // No task's agent asks a person, on whatever machine it runs.
    expect(next.text).toContain("a task does not ask a person; continue without an answer");
    served.say("reply a a-word-meanwhile");
    while (!next.text.includes("a-word-meanwhile")) {
      next.call("bash", { command: "echo a-turn" });
      next = await where.model.next();
    }
    next.call("bash", commits("told.txt"));
    (await where.model.next()).say("done");
    await reach(served, accepting);
    expect(git(where.repo, ["log", "--format=%s", "main..work/a"])).toBe("add told.txt");
    // The message went to the running agent: there was no second round.
    expect((await chatOf(served, "a")).filter((message) => message.role === "agent")).toHaveLength(1);
  });

  test("closing the task ends every process of it on the node, brings back what it did and drops its folder", async () => {
    const where = await world(NO_REVIEW);
    const served = await startServer(SERVER, where, 0, "linux");
    const dir = await joinedFolder(served);
    startDaemon(dir, where.env);
    await connected(served);
    const folder = await tempRoot("operad-run-");
    const asked = await coding(where, served);
    asked.call("bash", commits("kept.txt"));
    (await where.model.next()).call("bash", { command: `sh '${holdingScript(folder)}'` });
    const line = await waitForPid(join(folder, "line"));
    const grandchild = await waitForPid(join(folder, "grandchild"));
    expect(groupOf(grandchild)).not.toBe(groupOf(line));
    served.say("close a");
    await waitForGone(line, 10_000);
    await waitForGone(grandchild, 10_000);
    await noRuns(dir);
    await waitUntil(() => readdirSync(tasksFolder(dir, where)).length === 0, 10_000);
    // As with an agent here, the branch of a closed task keeps its commits.
    expect(git(where.repo, ["log", "--format=%s", "main..work/a"])).toBe("add kept.txt");
  });

  test("a stop does not wait for a node that goes away while the work comes back", async () => {
    const where = await world(NO_REVIEW);
    const served = await startServer(SERVER, where, 0, "linux");
    const proxy = startProxy(() => served.port);
    const daemon = startDaemon(await joinedFolder(served, proxy.url), where.env);
    await connected(served);
    const asked = await coding(where, served);
    asked.call("bash", commits("kept.txt"));
    await where.model.next();
    proxy.holdOutput(true);
    served.say("close a");
    await waitUntil(() => proxy.held > 0, 10_000);
    await dropped(daemon, served, () => proxy.drop());
    // The server stops only once every session has ended.
    served.say("stop");
    expect(await served.child.exited).toBe(0);
  });

  test("a tree that changed here while the agent worked is not touched; the node's work is kept and the task says where", async () => {
    const where = await world(NO_REVIEW);
    const served = await startServer(SERVER, where, 0, "linux");
    startDaemon(await joinedFolder(served), where.env);
    await connected(served);
    const asked = await coding(where, served);
    asked.call("bash", commits("there.txt"));
    const second = await where.model.next();
    commitFile(treeHere(where), "here.txt");
    second.say("done");
    const stopped = await reach(served, (task) => task.id === "a" && task.state === "pending");
    expect(stopped.reason).toContain("the task's files changed on the server's machine while the agent worked on worker node \"linux\"");
    expect(stopped.reason).toContain("refs/operad/worker-node/a");
    expect(git(where.repo, ["log", "--format=%s", "main..work/a"])).toBe("here.txt");
    expect(git(where.repo, ["log", "-1", "--format=%s", "refs/operad/worker-node/a^1"])).toBe("add there.txt");
  });

  test("an agent that leaves its work on another branch stops the task, as one here does", async () => {
    const where = await world(NO_REVIEW);
    const served = await startServer(SERVER, where, 0, "linux");
    startDaemon(await joinedFolder(served), where.env);
    await connected(served);
    const asked = await coding(where, served);
    asked.call("bash", { command: "git checkout -qb mine" });
    (await where.model.next()).say("done");
    const stopped = await reach(served, (task) => task.id === "a" && task.state === "pending");
    expect(stopped.reason).toContain('the agent left its work on "mine", not "work/a"');
  });

  test("a link that may change no file leaves the task's tree as it was, and the links after it that write share the task's own", async () => {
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
    const served = await startServer(SERVER, where, 0, "linux");
    const dir = await joinedFolder(served);
    startDaemon(dir, where.env);
    await connected(served);
    served.say("open a");
    const plan = await where.model.next();
    expect(plan.text).toContain("change no file");
    plan.call("bash", { command: "echo stray > stray.txt; pwd" });
    const planned = await where.model.next();
    expect(planned.text).not.toContain(join(nodeTaskKey("a"), "tree"));
    planned.say("the plan is simple");

    const code = await where.model.next();
    expect(code.text).toContain("the plan is simple");
    code.call("bash", { command: `${commits("made.txt").command}; pwd` });
    const coded = await where.model.next();
    expect(coded.text).toContain(join(nodeTaskKey("a"), "tree"));
    coded.say("made");

    const polish = await where.model.next();
    polish.call("bash", { command: `ls; ${commits("polished.txt").command}; pwd` });
    const polished = await where.model.next();
    expect(polished.text).toContain("made.txt");
    expect(polished.text).toContain(join(nodeTaskKey("a"), "tree"));
    polished.say("shiny");
    await reach(served, accepting);
    expect(git(where.repo, ["log", "--format=%s", "main..work/a"]).split("\n")).toEqual(["add polished.txt", "add made.txt"]);
    expect(existsSync(join(treeHere(where), "stray.txt"))).toBe(false);
  });
});
