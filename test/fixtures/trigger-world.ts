/** A project whose trigger lists a file of events, for the trigger tests and their killed child. */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { commandHash, recordAnswer, recordAsk, triggerId, type Store } from "../../src/index.ts";

export const KINDS = {
  triage: { queue: "main", brief: "triage.md", changes: false, then: "look" },
  look: { person: true, then: "code" },
  code: { queue: "main", brief: "code.md" },
} as const;

export function triggerSettings(trigger: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return {
    remote: null,
    checks: ["true"],
    defaultQueue: "main",
    defaultKind: "code",
    queues: { main: { agents: ["fake"], places: 4 } },
    kinds: KINDS,
    triggers: { news: { kind: "triage", ...trigger } },
    ...extra,
  };
}

export function writeBriefs(folder: string): void {
  mkdirSync(join(folder, ".operad", "brief"), { recursive: true });
  for (const name of ["triage.md", "code.md"]) writeFileSync(join(folder, ".operad", "brief", name), `${name}\n`);
}

/** The command that lists `<root>/events` and notes in `<root>/runs` that it ran. */
export function listing(root: string): string {
  return `echo run >> '${join(root, "runs")}'; cat '${join(root, "events")}'`;
}

export function setEvents(root: string, ids: readonly (string | number)[]): void {
  writeFileSync(join(root, "events"), ids.map((id) => `${JSON.stringify({ id, title: `event ${id}` })}\n`).join(""));
}

export function runsOf(root: string): number {
  try {
    return readFileSync(join(root, "runs"), "utf8").split("\n").length - 1;
  } catch {
    return 0;
  }
}

/** The person's yes to a command, as the answer to the server's question stores it. */
export function sayYes(store: Store, project: string, path: string, run: string, trigger = "news"): void {
  const id = triggerId(project, trigger);
  const question = `q-${commandHash(path, run).slice(0, 8)}`;
  recordAsk(store, id, { question, chat: "bot-ada", hash: commandHash(path, run) });
  recordAnswer(store, id, question, true, { kind: "test.answered", payload: {}, cause: "test" });
}
