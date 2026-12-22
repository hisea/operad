/** A project whose kinds form the chain a test names, and short steps for its fake agents. */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isWaitingReason, type FakeSession, type Task } from "../../src/index.ts";
import { tempRoot } from "../support.ts";
import { commitFile, makeProject, openWorld } from "./runner-world.ts";

/** The check every chain here uses: it fails while the work has `bad.txt`. */
export const CHECK = "test ! -f bad.txt";

const KINDS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  plan: { queue: "plan", brief: "plan.md", changes: false },
  image: { queue: "image", brief: "image.md" },
  code: { queue: "code", brief: "code.md" },
  polish: { queue: "image", brief: "polish.md" },
  read: { queue: "plan", brief: "read.md", changes: false },
  check: { queue: "checks" },
  review: { queue: "review", brief: "review.md", reviews: true },
};

export interface ChainProjectOptions {
  /** The chain of the default kind, in order. */
  readonly chain: readonly string[];
  /** The check in place of `CHECK`. */
  readonly check?: string | Readonly<Record<string, unknown>> | undefined;
  readonly rounds?: number | undefined;
  /** The commands of the exec kinds a test adds; they take the one place of the queue `build`. */
  readonly exec?: Readonly<Record<string, readonly string[]>> | undefined;
  /** The person kinds a test adds. */
  readonly person?: readonly string[] | undefined;
  /** The agent kinds whose work the server commits. */
  readonly server?: readonly string[] | undefined;
  readonly settings?: Readonly<Record<string, unknown>> | undefined;
}

/** Writes the project `p` under `root`; every kind is named, and `chain` says what follows what. */
export function makeChainProject(root: string, options: ChainProjectOptions): void {
  const check = options.check ?? CHECK;
  const kinds: Record<string, unknown> = {};
  const execs = Object.entries(options.exec ?? {}).map(([name, run]) => [name, { queue: "build", run }] as const);
  const persons = (options.person ?? []).map((name) => [name, { person: true }] as const);
  for (const [name, kind] of [...Object.entries(KINDS), ...execs, ...persons]) {
    const at = options.chain.indexOf(name);
    const then = at < 0 ? undefined : options.chain[at + 1];
    kinds[name] = {
      ...kind,
      ...(name === "check" ? { run: [check] } : {}),
      ...(options.server?.includes(name) === true ? { commit: "server" } : {}),
      ...(then === undefined ? {} : { then }),
    };
  }
  const queue = { agents: ["fake"], places: 1 };
  makeProject(join(root, "p"), {
    checks: [check],
    checksQueue: "checks",
    defaultQueue: "code",
    queues: {
      code: queue, plan: queue, image: queue, review: queue,
      checks: { agents: [], places: 1 },
      build: { agents: [], places: 1 },
    },
    review: { queue: "review", rounds: options.rounds ?? 3 },
    kinds,
    defaultKind: options.chain[0],
    ...options.settings,
  });
  const briefs = join(root, "p", ".operad", "brief");
  mkdirSync(briefs, { recursive: true });
  for (const name of ["work", "plan", "image", "code", "polish", "read", "review"]) {
    writeFileSync(join(briefs, `${name}.md`), `Brief of ${name}.`);
  }
}

/** Opens the server over a chain project; file watches are off, as no test here edits settings. */
export function openChainWorld(root: string, clock?: () => number) {
  const world = openWorld({ root, follow: false, ...(clock === undefined ? {} : { clock }) });
  const path = join(root, "p");
  const task = (id: string): Task => {
    const found = world.runner.tasks.get(id);
    if (found === undefined) throw new Error(`no task ${id}`);
    return found;
  };
  return {
    ...world,
    root,
    path,
    task,
    /** Each link's number, kind and state, in order. */
    links: (id: string) =>
      (task(id).links ?? []).map((link) => `${link.number} ${link.kind} ${link.state}`),
    /** The task waiting for the person, with no link running. */
    waiting: (id: string) => world.reach(id, (item) => item.state === "pending" && !isWaitingReason(item.reason)),
    /** The task waiting for the person at a person link. */
    asked: (id: string) =>
      world.reach(id, (item) => item.state === "pending" && item.links?.at(-1)?.state === "open"),
    done: (id: string) => world.reach(id, (item) => item.state === "done"),
    /** The person accepts the task where it stands. */
    accept: (id: string): void => {
      world.runner.done(id, { by: "person" });
    },
    close: async (): Promise<void> => {
      await world.runner.stop();
      world.store.close();
    },
  };
}

export async function chainWorld(options: ChainProjectOptions) {
  const root = await tempRoot();
  makeChainProject(root, options);
  return openChainWorld(root);
}

/** An agent that commits one file and ends with a message. */
export function commits(session: FakeSession, file: string, message: string, text?: string): void {
  commitFile(session.request.cwd, file, text);
  says(session, message);
}

/** An agent that ends with a message and changes nothing. */
export function says(session: FakeSession, message: string): void {
  session.text(message);
  session.end("done");
}

/** A reviewer that finds nothing. */
export function findsNothing(session: FakeSession): void {
  says(session, "```findings\n[]\n```");
}

/** A reviewer with one finding a chain must return for. */
export function findsMajor(session: FakeSession, summary = "It loses data."): void {
  const finding = { severity: "major", file: "a.txt", line: 1, summary, fix: "Keep the data." };
  says(session, `\`\`\`findings\n${JSON.stringify([finding])}\n\`\`\``);
}
