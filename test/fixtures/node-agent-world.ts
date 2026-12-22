/** A project whose agents run on worker node `linux`, and what a test reads of its server and daemon. */

import { existsSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { nodeTasksKey } from "../../src/projects/node-session.ts";
import { tempRoot, waitUntil } from "../support.ts";
import { agentHome, FAKE_MODEL, startFakeModel, type FakeModel, type ModelRequest } from "./fake-model.ts";
import { stopNodeWorld, type Daemon, type Served } from "./node-world.ts";
import { makeProject } from "./runner-world.ts";

export const SERVER = resolve(import.meta.dir, "node-agent-server.ts");

/** The agents a node runs, each a column of the tables, with the model a queue names for it. */
export type Agent = "pi" | "claude";
export const AGENTS: Agent[] = ["pi", "claude"];
export const MODELS: Readonly<Record<Agent, string>> = { pi: FAKE_MODEL, claude: "claude-scripted" };
const models: FakeModel[] = [];

/** Ends the children and the model services of a test; call it after each. */
export async function stopAgentWorld(): Promise<void> {
  await stopNodeWorld();
  for (const model of models.splice(0)) model.stop();
}

export interface TaskLine {
  readonly id: string;
  readonly state: string;
  readonly step?: string;
  readonly reason?: string;
  readonly result?: string;
  readonly findings?: readonly { readonly summary: string }[];
  readonly of?: string;
  readonly lastFailure?: string;
}

export function taskLine(line: string): TaskLine | undefined {
  const found = /^task (\S+) (\{.*\})$/.exec(line);
  if (found?.[1] === undefined || found[2] === undefined) return undefined;
  return { ...(JSON.parse(found[2]) as Omit<TaskLine, "id">), id: found[1] };
}

/** The first state of a task the server says, from line `from` on, that matches. */
export async function reach(served: Served, wanted: (task: TaskLine) => boolean, from = 0): Promise<TaskLine> {
  const line = await served.out.next((one) => {
    const task = taskLine(one);
    return task !== undefined && wanted(task);
  }, from);
  const task = taskLine(line);
  if (task === undefined) throw new Error(`not a task line: ${line}`);
  return task;
}

export interface ChatLine {
  readonly role: string;
  readonly text: string;
  readonly sessionId?: string;
  readonly usage?: { readonly input?: number; readonly output?: number };
  readonly failed?: boolean;
  readonly failureMessage?: string;
}

export async function chatOf(served: Served, id: string): Promise<readonly ChatLine[]> {
  const from = served.out.seen.length;
  served.say(`chat ${id}`);
  const line = await served.out.next((one) => one.startsWith(`chat ${id} `), from);
  return JSON.parse(line.slice(`chat ${id} `.length)) as readonly ChatLine[];
}

export interface World {
  readonly home: string;
  readonly repo: string;
  readonly model: FakeModel;
  /** The daemon's environment: a home folder of the test's, with no sign-in. */
  readonly env: Readonly<Record<string, string>>;
}

/** A project whose reviews, and whose queue `node`, run on worker node `linux`. */
export async function world(settings: Readonly<Record<string, unknown>> = {}, agent: Agent = "pi"): Promise<World> {
  const root = await tempRoot("operad-agents-");
  const repo = join(root, "p1");
  const home = join(root, "operad");
  const onNode = { agents: [{ agent, models: [MODELS[agent]] }], places: 5, workerNode: "linux" };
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
  return { home, repo, model, env: agentHome(root, model) };
}

export async function connected(served: Served, from = 0): Promise<void> {
  await served.out.next((line) => line.startsWith("worker node linux: online"), from);
}

export function findings(list: readonly unknown[]): string {
  return `Looked at it.\n\n\`\`\`findings\n${JSON.stringify(list)}\n\`\`\``;
}

export const MINOR = { severity: "minor", file: "a.txt", line: 1, summary: "say more", fix: "add a line" };

export function tasksFolder(dir: string, where: World): string {
  return join(realpathSync(dir), "work", nodeTasksKey(where.repo), "tasks");
}

/** Every process start of the daemon's runs is over: it keeps no run. */
export async function noRuns(dir: string): Promise<void> {
  await waitUntil(() => !existsSync(join(dir, "runs")) || readdirSync(join(dir, "runs")).length === 0, 10_000);
}

/** Opens task `a`, whose review starts on the node, and gives the review's first request. */
export async function reviewing(where: World, served: Served): Promise<{ readonly review: TaskLine; readonly asked: ModelRequest }> {
  served.say("open a default");
  const review = await reach(served, (task) => task.of === "a" && task.state === "working" && task.step === "work");
  return { review, asked: await where.model.next() };
}

export async function dropped(daemon: Daemon, served: Served, drop: () => void): Promise<void> {
  const from = daemon.err.seen.length;
  const offline = served.out.seen.length;
  drop();
  await daemon.err.next((line) => line.endsWith("the connection to the server dropped"), from);
  await served.out.next((line) => line.startsWith("worker node linux: offline"), offline);
}
