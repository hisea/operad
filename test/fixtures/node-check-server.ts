/**
 * A server with the worker node endpoint and one project whose checks queue
 * names worker node `linux`, as a child a test can kill. Its home, port,
 * version and project come from the environment; it prints `ready <port>`, a
 * join code when `NODE_JOIN` names a node, and every line it logs.
 *
 * It reads commands on stdin, one per line:
 *
 * - `check <task> <shell line>`: opens a task whose check is the line, commits
 *   a file on its branch and runs its check; prints `checked <task> <json>`
 *   with the task's state and last failure when the check ends.
 * - `close <task>`: closes the task, which stops its check.
 * - `remove <node>`: removes the node, as Remove in the apps does.
 *
 * While a check waits it prints `reason <task> <line>`.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createJoinCode, loadServerKey, removeNodeKey } from "../../src/connection/node-keys.ts";
import { startNodeLink } from "../../src/connection/node-link.ts";
import { systemClock } from "../../src/platform/process-group.ts";
import { openProjects } from "../../src/projects/projects.ts";
import { openStore } from "../../src/store/index.ts";

const home = process.env.NODE_TEST_HOME ?? "";
const repo = process.env.NODE_TEST_REPO ?? "";
const say = (line: string): void => void process.stdout.write(`${line}\n`);
const store = openStore({ path: join(home, "store.sqlite") });
const link = startNodeLink({
  store,
  key: loadServerKey(home),
  version: { commit: process.env.NODE_TEST_COMMIT ?? "", root: process.env.NODE_TEST_SOURCE ?? "" },
  clock: systemClock,
  now: Date.now,
  log: say,
});
const projects = openProjects({
  store,
  projectPath: repo,
  projectId: "p1",
  home,
  nodes: link.host,
  agents: { agents: { fake: { sessions: 20, wallTimeSecs: 6000, stallSecs: 6000 } } },
});
store.watch((fact) => {
  if (fact.cause !== "tasks:waiting" || fact.object === undefined) return;
  const reason = projects.tasks.get(fact.object.id)?.reason;
  if (reason !== undefined) say(`reason ${fact.object.id} ${reason}`);
});

function git(cwd: string, args: readonly string[]): void {
  const done = Bun.spawnSync({ cmd: ["git", "-C", cwd, ...args], stdout: "pipe", stderr: "pipe" });
  if (done.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${done.stderr.toString()}`);
}

function check(id: string, line: string): void {
  projects.openTask({
    id,
    owner: { type: "project", id: "p1" },
    opener: { type: "chat", id: "c" },
    message: `do ${id}`,
    rules: { queue: "default", checks: [line], doneBy: "accept" },
  });
  projects.tasks.start(id);
  const ensured = projects.ensureWorktree(id);
  if (ensured.kind !== "ready") throw new Error(ensured.message);
  writeFileSync(join(ensured.path, `${id}.txt`), `${id}\n`);
  git(ensured.path, ["add", `${id}.txt`]);
  git(ensured.path, ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-qm", id]);
  projects.tasks.finishWork(id);
  void projects.tasks.runChecks(id).then(
    (task) => say(`checked ${id} ${JSON.stringify({ state: task.state, lastFailure: task.lastFailure ?? null })}`),
    (error: unknown) => say(`checked ${id} ${JSON.stringify({ error: String(error) })}`),
  );
}

async function commands(): Promise<void> {
  const decoder = new TextDecoder();
  let held = "";
  for await (const chunk of Bun.stdin.stream()) {
    held += decoder.decode(chunk, { stream: true });
    let end = held.indexOf("\n");
    while (end >= 0) {
      const line = held.slice(0, end);
      held = held.slice(end + 1);
      end = held.indexOf("\n");
      const [verb = "", id = "", ...rest] = line.split(" ");
      if (verb === "check") check(id, rest.join(" "));
      else if (verb === "close") projects.tasks.close(id);
      else if (verb === "remove") removeNodeKey(store, id);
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
void commands();
