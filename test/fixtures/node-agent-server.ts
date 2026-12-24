/**
 * A server with the worker node endpoint and a runner over one project, as a
 * child a test can kill. Agent `fake` works here: it commits `<title>.txt` and
 * is done. Agents `pi` and `claude` are the real adapters. It prints `ready <port>`, a join
 * code when `NODE_JOIN` names a node, every line it logs, and on each change
 * of a task `task <id> <json>`.
 *
 * It reads commands on stdin, one per line:
 *
 * - `open <task> [<queue> [<model>]]`: opens a task, in that queue, for that model.
 * - `reply <task> <text>`, `close <task>`, `accept <task>`: the person's.
 * - `remove <node>`: removes the node, as Remove in the apps does.
 * - `answer <task> <choice>`: answers the task's open question; `asks <task>` is
 *   said when one is put to the person.
 * - `chat <task>`: prints `chat <task> <json>` with the task's messages.
 * - `made <folder>`: prints `made <folder> <true|false>`, whether the server holds that a node has that folder.
 * - `fire <ms>`: ends the waits of that length, which no real time ends.
 * - `stop`: stops the runner as the server does, then ends.
 */

import { join } from "node:path";
import { AwaitedAdapter, commitFile } from "./runner-world.ts";
import { ClaudeAdapter, PiAdapter, openRunner, openStore, type AgentsSettings, type Clock, type Task } from "../../src/index.ts";
import { createJoinCode, loadServerKey, removeNodeKey } from "../../src/connection/node-keys.ts";
import { startNodeLink } from "../../src/connection/node-link.ts";
import { systemClock } from "../../src/platform/process-group.ts";
import { nodeFolderMade } from "../../src/tasks/node-folders.ts";

const home = process.env.NODE_TEST_HOME ?? "";
const repo = process.env.NODE_TEST_REPO ?? "";
const say = (line: string): void => void process.stdout.write(`${line}\n`);

/** The runner's timers wait for `fire`: the time after a dropped run is the test's to end. */
const waits = new Map<number, { readonly handler: () => void; readonly ms: number }>();
let made = 0;
// It stands still until `fire` moves it, so a wait has the length the runner gave it.
let time = Date.now();
const clock: Clock & { now(): number } = {
  now: () => time,
  setTimeout: (handler, ms) => {
    made += 1;
    waits.set(made, { handler, ms });
    say(`waits ${ms}`);
    return made;
  },
  clearTimeout: (handle) => void waits.delete(Number(handle)),
  sleep: (ms) => new Promise((resolve) => void clock.setTimeout(resolve, ms)),
};
function fire(ms: number): void {
  time += ms;
  for (const [id, wait] of [...waits]) {
    if (wait.ms > ms) continue;
    waits.delete(id);
    wait.handler();
  }
}

const store = openStore({ path: join(home, "store.sqlite") });
const link = startNodeLink({
  store,
  key: loadServerKey(home),
  version: { commit: process.env.NODE_TEST_COMMIT ?? "", root: process.env.NODE_TEST_SOURCE ?? "" },
  clock: systemClock,
  now: Date.now,
  log: say,
});
const limits = { wallTimeSecs: 6000, stallSecs: 6000 };
const agents: AgentsSettings = { agents: { fake: limits, pi: limits, claude: limits } };
const fake = new AwaitedAdapter("fake");
const runner = openRunner({
  store,
  adapters: [fake, new PiAdapter({ home }), new ClaudeAdapter({})],
  agents,
  projects: [{ id: "p1", path: repo }],
  home,
  clock,
  watchOptions: { clock: systemClock },
  nodes: link.host,
  log: say,
});

function shown(task: Task): string {
  const { id, state, step, reason, result, findings, review, title, head, lastFailure } = task;
  return `task ${id} ${JSON.stringify({ state, step, reason, result, findings, of: review?.of, title, head, lastFailure })}`;
}
store.watch((fact) => {
  if (fact.kind === "chat.question" && fact.object !== undefined) say(`asks ${fact.object.id}`);
  if (fact.object?.type !== "task") return;
  const task = runner.tasks.get(fact.object.id);
  if (task !== undefined) say(shown(task));
});

async function work(): Promise<void> {
  for (;;) {
    const session = await fake.session();
    const title = /make-file (\S+)/.exec(session.request.prompt)?.[1] ?? "work";
    commitFile(session.request.cwd, `${title}.txt`);
    session.end("done");
  }
}

async function command(line: string): Promise<void> {
  const [verb = "", id = "", ...rest] = line.split(" ");
  const text = rest.join(" ");
  const [queue, model] = rest;
  const projects = runner.served[0]?.projects;
  if (projects === undefined) throw new Error("there is no project");
  if (verb === "open") {
    projects.openTask({
      id,
      owner: { type: "project", id: "p1" },
      opener: { type: "chat", id: "c" },
      title: id,
      message: `make-file ${id}`,
      ...(model === undefined ? {} : { model }),
      rules: queue === undefined ? {} : { queue },
    });
    runner.tick();
  } else if (verb === "reply") await runner.reply(id, text);
  else if (verb === "close") runner.tasks.close(id);
  else if (verb === "accept") runner.done(id, { by: "person" });
  else if (verb === "remove") removeNodeKey(store, id);
  else if (verb === "fire") fire(Number(id));
  else if (verb === "answer") {
    const [question] = await runner.chats.pending(id);
    if (question === undefined) throw new Error("no question is open");
    await runner.chats.answerQuestion(id, question.id, { choices: [text] });
  }
  else if (verb === "made") say(`made ${id} ${nodeFolderMade(store, id)}`);
  else if (verb === "chat") say(`chat ${id} ${JSON.stringify(await runner.chats.messages(id))}`);
  else if (verb === "stop") {
    await runner.stop();
    link.stop();
    await server.stop();
    process.exit(0);
  }
}

async function commands(): Promise<void> {
  const decoder = new TextDecoder();
  let held = "";
  for await (const part of Bun.stdin.stream()) {
    held += decoder.decode(part, { stream: true });
    let end = held.indexOf("\n");
    while (end >= 0) {
      const line = held.slice(0, end);
      held = held.slice(end + 1);
      end = held.indexOf("\n");
      await command(line).catch((error: unknown) => say(`failed ${line}: ${String(error)}`));
    }
  }
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: Number(process.env.NODE_TEST_PORT ?? "0"),
  idleTimeout: 0,
  fetch: (request) => link.answer(request, () => server.timeout(request, 0)),
});
const node = process.env.NODE_JOIN;
if (node !== undefined) say(`code ${createJoinCode(store, node, Date.now()).code}`);
say(`ready ${server.port}`);
void work();
void commands();
