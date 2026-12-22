/** An agent on a worker node, through its daemon: a real server child, a real daemon child and a real pi, with a model service of the test's own. */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { nodeTaskKey, nodeTasksKey } from "../../src/projects/node-session.ts";
import { workerNodeDoesNotAnswer } from "../../src/projects/worker-nodes.ts";
import { FAKE_MODEL, piHome, startFakeModel, type FakeModel, type ModelRequest } from "../fixtures/fake-model.ts";
import { holdingScript, joinedFolder, startDaemon, startProxy, startServer, stopNodeWorld, type Daemon, type Served } from "../fixtures/node-world.ts";
import { git, makeProject } from "../fixtures/runner-world.ts";
import { waitLine } from "../fixtures/wait-line.ts";
import { cleanupTempRoots, groupOf, tempRoot, waitForGone, waitForPid, waitUntil } from "../support.ts";

afterAll(cleanupTempRoots);

const SERVER = resolve(import.meta.dir, "../fixtures/node-agent-server.ts");
const models: FakeModel[] = [];

afterEach(async () => {
  await stopNodeWorld();
  for (const model of models.splice(0)) model.stop();
});

interface TaskLine {
  readonly id: string;
  readonly state: string;
  readonly step?: string;
  readonly reason?: string;
  readonly result?: string;
  readonly findings?: readonly { readonly summary: string }[];
  readonly of?: string;
  readonly lastFailure?: string;
}

function taskLine(line: string): TaskLine | undefined {
  const found = /^task (\S+) (\{.*\})$/.exec(line);
  if (found?.[1] === undefined || found[2] === undefined) return undefined;
  return { ...(JSON.parse(found[2]) as Omit<TaskLine, "id">), id: found[1] };
}

/** The first state of a task the server says, from line `from` on, that matches. */
async function reach(served: Served, wanted: (task: TaskLine) => boolean, from = 0): Promise<TaskLine> {
  const line = await served.out.next((one) => {
    const task = taskLine(one);
    return task !== undefined && wanted(task);
  }, from);
  const task = taskLine(line);
  if (task === undefined) throw new Error(`not a task line: ${line}`);
  return task;
}

interface ChatLine {
  readonly role: string;
  readonly text: string;
  readonly sessionId?: string;
  readonly failed?: boolean;
  readonly failureMessage?: string;
}

async function chatOf(served: Served, id: string): Promise<readonly ChatLine[]> {
  const from = served.out.seen.length;
  served.say(`chat ${id}`);
  const line = await served.out.next((one) => one.startsWith(`chat ${id} `), from);
  return JSON.parse(line.slice(`chat ${id} `.length)) as readonly ChatLine[];
}

interface World {
  readonly home: string;
  readonly repo: string;
  readonly model: FakeModel;
  /** The daemon's environment: a home folder of the test's, with no sign-in. */
  readonly env: Readonly<Record<string, string>>;
}

/** A project whose reviews, and whose queue `node`, run on worker node `linux`. */
async function world(settings: Readonly<Record<string, unknown>> = {}): Promise<World> {
  const root = await tempRoot("operad-agents-");
  const repo = join(root, "p1");
  const home = join(root, "operad");
  const onNode = { agents: [{ agent: "pi", models: [FAKE_MODEL] }], places: 5, workerNode: "linux" };
  makeProject(repo, {
    checks: ["true"],
    doneBy: "accept",
    openerMayAccept: true,
    queues: { default: { agents: ["fake"], places: 5 }, node: onNode, review: onNode },
    review: { queue: "review" },
    ...settings,
  });
  writeFileSync(join(root, "keep"), "");
  await Bun.write(join(home, "keep"), "");
  const model = startFakeModel();
  models.push(model);
  return { home, repo, model, env: piHome(root, model) };
}

async function connected(served: Served, from = 0): Promise<void> {
  await served.out.next((line) => line.startsWith("worker node linux: online"), from);
}

function findings(list: readonly unknown[]): string {
  return `Looked at it.\n\n\`\`\`findings\n${JSON.stringify(list)}\n\`\`\``;
}

const MINOR = { severity: "minor", file: "a.txt", line: 1, summary: "say more", fix: "add a line" };

function tasksFolder(dir: string, where: World): string {
  return join(realpathSync(dir), "work", nodeTasksKey(where.repo), "tasks");
}

/** Every process start of the daemon's runs is over: it keeps no run. */
async function noRuns(dir: string): Promise<void> {
  await waitUntil(() => !existsSync(join(dir, "runs")) || readdirSync(join(dir, "runs")).length === 0, 10_000);
}

/** Opens task `a`, whose review starts on the node, and gives the review's first request. */
async function reviewing(where: World, served: Served): Promise<{ readonly review: TaskLine; readonly asked: ModelRequest }> {
  served.say("open a default");
  const review = await reach(served, (task) => task.of === "a" && task.state === "working" && task.step === "work");
  return { review, asked: await where.model.next() };
}

async function dropped(daemon: Daemon, served: Served, drop: () => void): Promise<void> {
  const from = daemon.err.seen.length;
  const offline = served.out.seen.length;
  drop();
  await daemon.err.next((line) => line.endsWith("the connection to the server dropped"), from);
  await served.out.next((line) => line.startsWith("worker node linux: offline"), offline);
}

describe("a review on a worker node", () => {
  test("runs there with pi on the task's commit, and its findings come back; its folder goes when the task ends", async () => {
    const where = await world();
    const served = await startServer(SERVER, where, 0, "linux");
    const dir = await joinedFolder(served);
    startDaemon(dir, where.env);
    await connected(served);

    const { review, asked } = await reviewing(where, served);
    expect(asked.text).toContain("review this task's whole change");
    const commit = git(where.repo, ["rev-parse", "work/a"]);
    asked.call("bash", { command: "pwd; cat a.txt; git rev-parse HEAD; git log --oneline | wc -l" });
    const after = await where.model.next();
    const tree = join(tasksFolder(dir, where), nodeTaskKey(review.id), "tree");
    expect(after.text).toContain(tree);
    expect(after.text).toContain(commit);
    // Nothing of the server's machine is named to the agent.
    expect(after.text).not.toContain(where.repo);
    after.say(findings([MINOR]));

    const done = await reach(served, (task) => task.id === review.id && task.findings !== undefined);
    expect(done.findings).toEqual([MINOR]);
    await reach(served, (task) => task.id === "a" && task.state === "done");
    const chat = await chatOf(served, review.id);
    expect(chat.at(-1)?.sessionId).toStartWith(`worker-node:linux:${join(tasksFolder(dir, where), nodeTaskKey(review.id), "sessions")}`);
    await noRuns(dir);
    await waitUntil(() => readdirSync(tasksFolder(dir, where)).length === 0, 10_000);
  });

  test("a dropped connection is resumed: the agent works on, nothing runs twice, and a message sent meanwhile reaches it", async () => {
    const where = await world();
    const served = await startServer(SERVER, where, 0, "linux");
    const proxy = startProxy(() => served.port);
    const dir = await joinedFolder(served, proxy.url);
    const daemon = startDaemon(dir, where.env);
    await connected(served);
    const folder = await tempRoot("operad-run-");

    const { review, asked } = await reviewing(where, served);
    served.say(`reply ${review.id} said-before-the-drop`);
    let told = asked;
    // The node has this message before the drop: the agent was given it.
    while (!told.text.includes("said-before-the-drop")) {
      told.call("bash", { command: "echo a-turn" });
      told = await where.model.next();
    }
    told.call("bash", { command: `echo $$ >> '${folder}/ran'; ${waitLine(`${folder}/go`)}; echo finished` });
    await waitForPid(join(folder, "ran"));
    await dropped(daemon, served, () => proxy.drop());
    served.say(`reply ${review.id} look-at-names-too`);
    writeFileSync(join(folder, "go"), "");
    const second = await where.model.next();
    expect(second.text).toContain("finished");
    const online = served.out.seen.length;
    proxy.open();
    await connected(served, online);
    second.call("bash", { command: "echo once-more" });
    let third = await where.model.next();
    // pi gives the agent one waiting message a turn.
    while (!third.text.includes("look-at-names-too")) {
      third.call("bash", { command: "echo once-more" });
      third = await where.model.next();
    }
    // Every message once, the one the node had already included: the server sends all again when it is back.
    expect(third.text.split("look-at-names-too")).toHaveLength(2);
    expect(third.text.split("said-before-the-drop")).toHaveLength(2);
    third.say(findings([MINOR]));

    const done = await reach(served, (task) => task.id === review.id && task.findings !== undefined);
    expect(done.findings).toEqual([MINOR]);
    expect(readFileSync(join(folder, "ran"), "utf8").trim().split("\n")).toHaveLength(1);
    const agents = (await chatOf(served, review.id)).filter((message) => message.role === "agent");
    expect(agents).toHaveLength(1);
    await noRuns(dir);
  });

  test("a daemon that was killed loses the run; the same session goes on once the node is back", async () => {
    const where = await world();
    const served = await startServer(SERVER, where, 0, "linux");
    const dir = await joinedFolder(served);
    const first = startDaemon(dir, where.env);
    await connected(served);
    const folder = await tempRoot("operad-run-");

    const { review, asked } = await reviewing(where, served);
    asked.call("bash", { command: "echo remembered-by-the-session" });
    const second = await where.model.next();
    // Bun, not the system's sleep: macOS hides the environment of its own programs, and the sweep reads it.
    second.call("bash", { command: `echo $$ > '${folder}/held'; exec '${process.execPath}' -e 'setInterval(() => undefined, 1000)'` });
    const held = await waitForPid(join(folder, "held"));
    const offline = served.out.seen.length;
    first.child.kill("SIGKILL");
    await first.child.exited;
    await served.out.next((one) => one.startsWith("worker node linux: offline"), offline);

    startDaemon(dir, where.env);
    await waitForGone(held, 10_000);
    // The round failed in passing: the server tries again after a wait, which the test ends.
    await served.out.next((one) => one === "waits 10000", offline);
    served.say("fire 10000");
    const again = await where.model.next();
    expect(again.text).toContain("remembered-by-the-session");
    again.say(findings([MINOR]));
    const done = await reach(served, (task) => task.id === review.id && task.findings !== undefined);
    expect(done.findings).toEqual([MINOR]);
    const agents = (await chatOf(served, review.id)).filter((message) => message.role === "agent");
    expect(agents.map((message) => message.failureMessage)).toEqual([workerNodeDoesNotAnswer("linux"), undefined]);
  });

  test("a server that was killed starts the review again on the node, and what ran for it before is ended there", async () => {
    const where = await world();
    const served = await startServer(SERVER, where, 0, "linux");
    const dir = await joinedFolder(served);
    startDaemon(dir, where.env);
    await connected(served);
    const folder = await tempRoot("operad-run-");

    const { review, asked } = await reviewing(where, served);
    asked.call("bash", { command: `sh '${holdingScript(folder)}'` });
    const line = await waitForPid(join(folder, "line"));
    const grandchild = await waitForPid(join(folder, "grandchild"));
    expect(groupOf(grandchild)).not.toBe(groupOf(line));
    served.child.kill("SIGKILL");
    await served.child.exited;

    const next = await startServer(SERVER, where, served.port);
    await connected(next);
    const again = await where.model.next();
    await waitForGone(line, 10_000);
    await waitForGone(grandchild, 10_000);
    expect(again.text).toContain("review this task's whole change");
    again.say(findings([MINOR]));
    const done = await reach(next, (task) => task.id === review.id && task.findings !== undefined);
    expect(done.findings).toEqual([MINOR]);
  });

  test("a server that stops and starts again goes on in the same session", async () => {
    const where = await world();
    const served = await startServer(SERVER, where, 0, "linux");
    const dir = await joinedFolder(served);
    startDaemon(dir, where.env);
    await connected(served);
    const folder = await tempRoot("operad-run-");

    const { review, asked } = await reviewing(where, served);
    asked.call("bash", { command: "echo remembered-by-the-session" });
    const second = await where.model.next();
    second.call("bash", { command: `echo $$ > '${folder}/held'; exec sleep 1000` });
    const held = await waitForPid(join(folder, "held"));
    served.say("stop");
    await served.child.exited;
    await waitForGone(held, 10_000);

    const next = await startServer(SERVER, where, served.port);
    const again = await where.model.next();
    expect(again.text).toContain("remembered-by-the-session");
    again.say(findings([MINOR]));
    const done = await reach(next, (task) => task.id === review.id && task.findings !== undefined);
    expect(done.findings).toEqual([MINOR]);
  });

  test("a node that is away holds the review, which says so and never runs here; it runs once the node connects", async () => {
    const where = await world();
    const served = await startServer(SERVER, where, 0, "linux");
    const dir = await joinedFolder(served);
    served.say("open a default");
    const waiting = await reach(served, (task) => task.of === "a" && task.reason === workerNodeDoesNotAnswer("linux"));
    expect(waiting.state).toBe("working");
    const waits = served.out.seen.length;

    startDaemon(dir, where.env);
    const asked = await where.model.next();
    const started = await reach(served, (task) => task.id === waiting.id && task.reason === undefined, waits);
    expect(started.step).toBe("work");
    asked.call("bash", { command: "pwd" });
    const after = await where.model.next();
    expect(after.text).toContain(realpathSync(dir));
    after.say(findings([]));
    await reach(served, (task) => task.id === "a" && task.state === "done");
  });

  test("a review closed while it waits for the node is not brought there; the next one is", async () => {
    const where = await world();
    const served = await startServer(SERVER, where, 0, "linux");
    const dir = await joinedFolder(served);
    served.say("open a default");
    const waiting = await reach(served, (task) => task.of === "a" && task.reason === workerNodeDoesNotAnswer("linux"));
    served.say(`close ${waiting.id}`);
    await reach(served, (task) => task.of === "a" && task.state === "closed");

    startDaemon(dir, where.env);
    await connected(served);
    served.say("open b default");
    const review = await reach(served, (task) => task.of === "b" && task.state === "working");
    const asked = await where.model.next();
    expect(asked.text).toContain("(task b)");
    expect(readdirSync(tasksFolder(dir, where))).toEqual([nodeTaskKey(review.id)]);
    asked.say(findings([]));
    await reach(served, (task) => task.id === "b" && task.state === "done");
  });

  test("several reviews go to the node at once, each in a folder of its own", async () => {
    const where = await world();
    const served = await startServer(SERVER, where, 0, "linux");
    const dir = await joinedFolder(served);
    const names = ["a", "b", "c", "d"];
    for (const name of names) served.say(`open ${name} default`);
    // All wait, so all are brought as the node connects.
    for (const name of names) await reach(served, (task) => task.of === name && task.reason === workerNodeDoesNotAnswer("linux"));
    startDaemon(dir, where.env);
    const asked = await Promise.all(names.map(() => where.model.next()));
    expect(asked.map((one) => /\(task (\w)\)/.exec(one.text)?.[1]).sort()).toEqual(names);
    expect(readdirSync(tasksFolder(dir, where))).toHaveLength(names.length);
    for (const one of asked) one.say(findings([]));
    for (const name of names) await reach(served, (task) => task.id === name && task.findings === undefined && task.step !== "review" && (task.state === "done" || task.step === "merge"));
  });

  test("a node that lost the task's folder gets the work again and the agent starts from the whole brief", async () => {
    const where = await world();
    const served = await startServer(SERVER, where, 0, "linux");
    const dir = await joinedFolder(served);
    const first = startDaemon(dir, where.env);
    await connected(served);
    const { review, asked } = await reviewing(where, served);
    asked.call("bash", { command: "echo remembered-by-the-session" });
    await where.model.next();
    const from = served.out.seen.length;
    first.child.kill("SIGKILL");
    await first.child.exited;
    await served.out.next((one) => one.startsWith("worker node linux: offline"), from);
    rmSync(join(dir, "work"), { recursive: true });

    startDaemon(dir, where.env);
    await served.out.next((one) => one === "waits 10000", from);
    served.say("fire 10000");
    const again = await where.model.next();
    expect(again.text).toContain("review this task's whole change");
    expect(again.text).not.toContain("remembered-by-the-session");
    again.say(findings([MINOR]));
    const done = await reach(served, (task) => task.id === review.id && task.findings !== undefined);
    expect(done.findings).toEqual([MINOR]);
  });

  test("closing the review ends every process of it on the node, one that left its group included, and drops its folder", async () => {
    const where = await world();
    const served = await startServer(SERVER, where, 0, "linux");
    const dir = await joinedFolder(served);
    startDaemon(dir, where.env);
    await connected(served);
    const folder = await tempRoot("operad-run-");

    const { review, asked } = await reviewing(where, served);
    asked.call("bash", { command: `sh '${holdingScript(folder)}'` });
    const line = await waitForPid(join(folder, "line"));
    const grandchild = await waitForPid(join(folder, "grandchild"));
    expect(groupOf(grandchild)).not.toBe(groupOf(line));
    served.say(`close ${review.id}`);
    await waitForGone(line, 10_000);
    await waitForGone(grandchild, 10_000);
    await noRuns(dir);
    served.say("close a");
    await waitUntil(() => readdirSync(tasksFolder(dir, where)).length === 0, 10_000);
  });

  test("a queue that names no model has pi use one it is signed in for, without operad looking in its sign-in file", async () => {
    const where = await world({
      queues: { default: { agents: ["fake"], places: 5 }, review: { agents: ["pi"], places: 5, workerNode: "linux" } },
    });
    const served = await startServer(SERVER, where, 0, "linux");
    const dir = await joinedFolder(served);
    startDaemon(dir, where.env);
    await connected(served);
    const { review, asked } = await reviewing(where, served);
    asked.say(findings([]));
    await reach(served, (task) => task.id === review.id && task.findings !== undefined);
  });

  test("a queue of a worker node with another agent than pi stops the review and says why", async () => {
    const where = await world({
      queues: { default: { agents: ["fake"], places: 5 }, review: { agents: ["fake"], places: 5, workerNode: "linux" } },
    });
    const served = await startServer(SERVER, where, 0, "linux");
    served.say("open a default");
    const review = await reach(served, (task) => task.of === "a" && task.state === "pending");
    expect(review.reason).toBe('queue "review" names worker node "linux", which runs only the agent pi');
  });

  test("the agent may not read pi's sign-in file nor the daemon's key, and operad opens the sign-in file nowhere", async () => {
    const where = await world();
    const served = await startServer(SERVER, where, 0, "linux");
    const dir = await joinedFolder(served);
    const daemon = startDaemon(dir, where.env);
    await connected(served);
    const auth = join(where.env.HOME ?? "", ".pi", "agent", "auth.json");
    writeFileSync(auth, "{}");

    const { review, asked } = await reviewing(where, served);
    asked.call("read", { path: auth });
    const second = await where.model.next();
    expect(second.text).toContain("denyPaths");
    second.call("bash", { command: `cat '${join(realpathSync(dir), "node-key.pem")}'` });
    const third = await where.model.next();
    expect(third.text).not.toContain("PRIVATE KEY");
    third.say(findings([]));
    await reach(served, (task) => task.id === review.id && task.findings !== undefined);
    expect(daemon.err.seen.join("\n")).not.toContain("auth.json");
  });
});
