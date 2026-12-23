/** An agent on a worker node, through its daemon: a real server child, a real daemon child and a real pi or the scripted claude, with a model service of the test's own. */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { SCRIPTED_CLAUDE_VERSION } from "../fixtures/scripted-claude.ts";
import { CLAUDE_SDK_INTEGRITY, CLAUDE_SDK_PACKAGE, CLAUDE_SDK_REGISTRY, homeClaudeSdkDir } from "../../src/agents/claude/sdk-install.ts";
import { COMMIT_FILE, sourceCommit } from "../../src/connection/node-version.ts";
import { usualServiceFolders } from "../../src/cli/service.ts";
import { nodeTaskKey } from "../../src/projects/node-session.ts";
import { workerNodeDoesNotAnswer } from "../../src/projects/worker-nodes.ts";
import { AGENTS, chatOf, connected, dropped, findings, MINOR, MODELS, noRuns, reach, reviewing, SERVER, stopAgentWorld, tasksFolder, world as worldOf, type World } from "../fixtures/node-agent-world.ts";
import { holdingScript, joinedFolder, startDaemon, startProxy, startServer } from "../fixtures/node-world.ts";
import { integrityOf, packageEntries, tarGz } from "../fixtures/npm-tarball.ts";
import { git } from "../fixtures/runner-world.ts";
import { waitLine } from "../fixtures/wait-line.ts";
import { cleanupTempRoots, groupOf, tempRoot, waitForGone, waitForPid, waitUntil } from "../support.ts";

afterAll(cleanupTempRoots);

afterEach(stopAgentWorld);

/** A claude in a system folder is found by any daemon, whatever its PATH: a test cannot hide it, and must not run it. */
const SYSTEM_CLAUDE = [...usualServiceFolders(homedir(), process.platform), "/usr/bin", "/bin"].some((folder) => !folder.startsWith(homedir()) && existsSync(join(folder, "claude")));

/** What differs between the agents' columns: the sign-in file of the node, and where a session is named. */
const LOGIN = { pi: [".pi", "agent", "auth.json"], claude: [".claude", ".credentials.json"] } as const;

describe.each(AGENTS)("a review on a worker node, with %s", (agent) => {
  const world = (settings: Readonly<Record<string, unknown>> = {}): Promise<World> => worldOf(settings, agent);

  test(`runs there with ${agent} on the task's commit, and its findings come back; its folder goes when the task ends`, async () => {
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
    // What it used comes back with the reply.
    expect(chat.at(-1)?.tokens).toBeGreaterThan(0);
    // pi names a session by its file in the task's folder, claude by an id.
    const sessions = `worker-node:linux:${join(tasksFolder(dir, where), nodeTaskKey(review.id), "sessions")}`;
    expect(chat.at(-1)?.sessionId).toMatch(agent === "pi" ? new RegExp(`^${sessions}`) : /^worker-node:linux:[0-9a-f-]{36}$/);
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

  test("the project's prepare commands run in the review's tree before its agent starts", async () => {
    const notes = await tempRoot("operad-prepare-");
    const where = await world({ prepare: [`pwd >> '${notes}/ran'`] });
    const served = await startServer(SERVER, where, 0, "linux");
    const dir = await joinedFolder(served);
    startDaemon(dir, where.env);
    await connected(served);
    const { review, asked } = await reviewing(where, served);
    const tree = join(tasksFolder(dir, where), nodeTaskKey(review.id), "tree");
    expect(readFileSync(join(notes, "ran"), "utf8").split("\n").filter((line) => line === tree)).toHaveLength(1);
    asked.say(findings([]));
    await reach(served, (task) => task.id === review.id && task.findings !== undefined);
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

  test("a queue that names no model has the agent use one of its own, without operad looking in its sign-in file", async () => {
    const where = await world({
      queues: { default: { agents: ["fake"], places: 5 }, review: { agents: [agent], places: 5, workerNode: "linux" } },
    });
    const served = await startServer(SERVER, where, 0, "linux");
    const dir = await joinedFolder(served);
    startDaemon(dir, where.env);
    await connected(served);
    const { review, asked } = await reviewing(where, served);
    asked.say(findings([]));
    await reach(served, (task) => task.id === review.id && task.findings !== undefined);
  });

  test("the agent may read neither sign-in file nor the daemon's key, whatever the project's read list says", async () => {
    const where = await world({ access: { readPaths: ["~/.claude", "~/.pi"] } });
    const served = await startServer(SERVER, where, 0, "linux");
    const dir = await joinedFolder(served);
    const daemon = startDaemon(dir, where.env);
    await connected(served);
    const auth = join(where.env.HOME ?? "", ...LOGIN[agent]);
    writeFileSync(auth, '{"token":"kept-secret"}');
    const other = join(where.env.HOME ?? "", ...LOGIN[agent === "pi" ? "claude" : "pi"]);
    writeFileSync(other, '{"token":"kept-secret"}');

    // What the daemon fetched for claude is its own too.
    mkdirSync(join(dir, "plugins"), { recursive: true });
    const fetched = join(realpathSync(dir), "plugins", "fetched");
    writeFileSync(fetched, "kept-secret");

    const { review, asked } = await reviewing(where, served);
    let next = asked;
    for (const path of [auth, other, fetched]) {
      next.call("read", { path });
      next = await where.model.next();
      expect(next.text.slice(next.text.lastIndexOf('"role":"tool"'))).toContain("denyPaths");
    }
    next.call("bash", { command: `cat '${join(realpathSync(dir), "node-key.pem")}'` });
    next = await where.model.next();
    expect(next.text).not.toContain("PRIVATE KEY");
    expect(next.text).not.toContain("kept-secret");
    next.say(findings([]));
    await reach(served, (task) => task.id === review.id && task.findings !== undefined);
    expect(daemon.err.seen.join("\n")).not.toContain(LOGIN[agent].at(-1) ?? "");
  });

  test("a denied path under the server's home folder is denied under the node's", async () => {
    const where = await world({ access: { denyPaths: [join(homedir(), "private")] } });
    const served = await startServer(SERVER, where, 0, "linux");
    startDaemon(await joinedFolder(served), where.env);
    await connected(served);
    const secret = join(where.env.HOME ?? "", "private");
    writeFileSync(secret, "not-for-the-agent");

    const { review, asked } = await reviewing(where, served);
    asked.call("read", { path: secret });
    const second = await where.model.next();
    expect(second.text).toContain("denyPaths");
    expect(second.text).not.toContain("not-for-the-agent");
    second.say(findings([]));
    await reach(served, (task) => task.id === review.id && task.findings !== undefined);
  });
});

describe("what only one of the node's agents has", () => {
  test("a queue of a worker node with another agent than claude or pi stops the review and says why", async () => {
    const where = await worldOf({
      queues: { default: { agents: ["fake"], places: 5 }, review: { agents: ["fake"], places: 5, workerNode: "linux" } },
    });
    const served = await startServer(SERVER, where, 0, "linux");
    served.say("open a default");
    const review = await reach(served, (task) => task.of === "a" && task.state === "pending");
    expect(review.reason).toBe('step failed: queue "review" names worker node "linux", which runs only the agents claude and pi');
  });

  test("the server's log says which agents the node has, with their versions", async () => {
    const where = await worldOf();
    const served = await startServer(SERVER, where, 0, "linux");
    startDaemon(await joinedFolder(served), where.env);
    const online = await served.out.next((line) => line.startsWith("worker node linux: online"), 0);
    expect(online).toMatch(new RegExp(`, with claude ${SCRIPTED_CLAUDE_VERSION.replaceAll(".", "\\.")} and pi \\d+\\.\\d+\\.\\d+$`));
  });

  test("claude gets no API key and no account variable of the daemon's environment", async () => {
    const where = await worldOf({}, "claude");
    const served = await startServer(SERVER, where, 0, "linux");
    startDaemon(await joinedFolder(served), {
      ...where.env,
      ANTHROPIC_API_KEY: "from-the-daemon",
      CLAUDE_CODE_OAUTH_TOKEN: "from-the-daemon",
      CLAUDE_CONFIG_DIR: "/from-the-daemon",
    });
    await connected(served);

    const { review, asked } = await reviewing(where, served);
    asked.call("bash", { command: "env; echo env-end" });
    const second = await where.model.next();
    expect(second.text).toContain("env-end");
    expect(second.text).not.toContain("from-the-daemon");
    second.say(findings([]));
    await reach(served, (task) => task.id === review.id && task.findings !== undefined);
  });

  test("a claude that is not signed in says what to run, and on which node", async () => {
    const where = await worldOf({}, "claude");
    rmSync(join(where.env.HOME ?? "", ".claude", ".credentials.json"));
    const served = await startServer(SERVER, where, 0, "linux");
    startDaemon(await joinedFolder(served), where.env);
    await connected(served);
    served.say("open a default");
    const review = await reach(served, (task) => task.of === "a" && task.state === "pending");
    expect(review.reason).toContain('(on worker node "linux", run: claude auth login)');
  });

  test("a command the project asks about is put to the person, and runs as they answer", async () => {
    const where = await worldOf({ access: { askCommands: ["touch"] } }, "claude");
    // claude reports the mode in which a task's asks wait for the person.
    writeFileSync(join(where.env.HOME ?? "", ".claude", "permission-mode"), "default");
    const served = await startServer(SERVER, where, 0, "linux");
    startDaemon(await joinedFolder(served), where.env);
    await connected(served);
    const folder = await tempRoot("operad-run-");

    const { review, asked } = await reviewing(where, served);
    let from = served.out.seen.length;
    asked.call("bash", { command: `touch '${folder}/yes' && echo touched` });
    await served.out.next((line) => line === `asks ${review.id}`, from);
    expect(existsSync(join(folder, "yes"))).toBe(false);
    served.say(`answer ${review.id} allow_once`);
    const second = await where.model.next();
    expect(existsSync(join(folder, "yes"))).toBe(true);

    from = served.out.seen.length;
    second.call("bash", { command: `touch '${folder}/no'` });
    await served.out.next((line) => line === `asks ${review.id}`, from);
    served.say(`answer ${review.id} deny`);
    const third = await where.model.next();
    expect(existsSync(join(folder, "no"))).toBe(false);
    third.say(findings([]));
    await reach(served, (task) => task.id === review.id && task.findings !== undefined);
  });

  test.each([
    { agent: "pi" as const, said: "no pi command was found" },
    { agent: "claude" as const, said: "no `claude` command was found" },
  ].filter((row) => row.agent !== "claude" || !SYSTEM_CLAUDE))("a task of $agent on a node that lacks it stops and says so", async ({ agent, said }) => {
    const where = await worldOf({}, agent);
    const served = await startServer(SERVER, where, 0, "linux");
    // The node has the other agent only: nothing of this machine's PATH is on the daemon's.
    const bin = join(where.env.HOME ?? "", "..", "bin");
    rmSync(join(bin, agent));
    startDaemon(await joinedFolder(served), { ...where.env, PATH: `${bin}:/usr/bin:/bin` });
    await connected(served);
    served.say("open a default");
    const review = await reach(served, (task) => task.of === "a" && task.state === "pending");
    expect(review.reason).toContain(said);
  });

  test("one queue that names claude and pi gives each its task, with the model meant for it", async () => {
    const claudes = "claude-second";
    const both = { agents: [{ agent: "claude", models: [MODELS.claude, claudes] }, { agent: "pi", models: [MODELS.pi] }], places: 5, workerNode: "linux" };
    const where = await worldOf({ queues: { default: { agents: ["fake"], places: 5 }, node: both } , review: undefined });
    const served = await startServer(SERVER, where, 0, "linux");
    startDaemon(await joinedFolder(served), where.env);
    await connected(served);

    served.say(`open one node ${claudes}`);
    const first = await where.model.next();
    served.say(`open two node ${MODELS.pi}`);
    const second = await where.model.next();
    // claude sends the model's name as given; pi drops the provider it chose the service by.
    expect(first.text).toContain("make-file one");
    expect(first.text).toContain(`"model":"${claudes}"`);
    expect(second.text).toContain("make-file two");
    expect(second.text).toContain(`"model":"${MODELS.pi.split("/")[1]}"`);
    first.say("done");
    second.say("done");
    await reach(served, (task) => task.id === "one" && task.state === "done");
    await reach(served, (task) => task.id === "two" && task.state === "done");
  });
});

describe("claude on a node, whose code has no packages", () => {
  test("fetches its SDK into the node's own folder the first time, and works with it", async () => {
    const root = resolve(import.meta.dir, "../..");
    // The server's code as a node holds it: no node_modules, so the SDK does not resolve from it.
    const code = await tempRoot("operad-code-");
    for (const name of ["bin", "src", "package.json"]) cpSync(join(root, name), join(code, name), { recursive: true });
    writeFileSync(join(code, COMMIT_FILE), `${sourceCommit(root) ?? ""}\n`);
    // What is fetched hands on this checkout's SDK.
    const archive = tarGz(packageEntries(`export * from ${JSON.stringify(Bun.resolveSync(CLAUDE_SDK_PACKAGE, root))};\n`));
    let fetched = 0;
    const registry = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        fetched += 1;
        return new Response(archive);
      },
    });
    // The child takes no setting for the registry, so the copy names the stand-in itself.
    const install = join(code, "src/agents/claude/sdk-install.ts");
    const source = readFileSync(install, "utf8");
    expect(source).toContain(`"${CLAUDE_SDK_REGISTRY}"`);
    writeFileSync(install, source.replace(`"${CLAUDE_SDK_REGISTRY}"`, `"${registry.url.origin}"`).replace(CLAUDE_SDK_INTEGRITY, integrityOf(archive)));
    try {
      const where = await worldOf({}, "claude");
      const served = await startServer(SERVER, where, 0, "linux");
      const dir = await joinedFolder(served);
      startDaemon(dir, where.env, join(code, "bin", "operad.ts"));
      await connected(served);

      served.say("open a default");
      const asked = await Promise.race([
        where.model.next(),
        reach(served, (task) => task.of === "a" && task.state === "pending").then((task) => Promise.reject(new Error(task.reason))),
      ]);
      expect(fetched).toBe(1);
      expect(existsSync(join(homeClaudeSdkDir(dir), "index.js"))).toBe(true);
      asked.say(findings([]));
      await reach(served, (task) => task.of === "a" && task.findings !== undefined);
    } finally {
      await registry.stop(true);
    }
  });
});
