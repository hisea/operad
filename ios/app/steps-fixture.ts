// What the tests of the steps put in the stand-in: the server's own chains (`server-chains.json`, a copy of the output of
// `chainProgress`, `taskChainView` and `taskLinksView`, kept equal to them by test/tasks/desktop-chain-fixture.test.ts)
// as a task t1 with its chat, its detail and its row in the Inbox.
import chains from "../../desktop/test/logic/server-chains.json";
import type { App } from "nsh/test";
import { task, type StandIn } from "./stand-in";

export const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
export const MINUTE = 60_000;

export const person = (id: string, text: string) => ({ id, from: "person", text, attachments: [], time: NOW - 10 * MINUTE });
export const agent = (id: string, text: string) => ({ id, from: "agent", text, attachments: [], time: NOW - 5 * MINUTE });

export interface Sent {
  readonly state: string;
  readonly step?: string;
  readonly progress: readonly Record<string, unknown>[];
  readonly chain: readonly Record<string, unknown>[];
  readonly links: readonly Record<string, unknown>[];
}
export const sentOf = (name: string): Sent => (chains as unknown as Record<string, Sent>)[name] as Sent;


/** A task t1 with the server's chain `name`: its chat, its detail with chain and links, and its row in the Inbox. */
export function chained(w: StandIn, name: string, more: { readonly links?: readonly Record<string, unknown>[]; readonly detail?: Record<string, unknown>; readonly chain?: readonly Record<string, unknown>[]; readonly progress?: readonly Record<string, unknown>[]; readonly state?: string } = {}): Sent {
  const sent = sentOf(name);
  const progress = more.progress ?? sent.progress;
  const state = more.state ?? sent.state;
  const summary = task("t1", { title: "Task t1", state, step: sent.step, model: "anthropic/sonnet", updatedAt: NOW - MINUTE, progress });
  w.chats["chat-t1"] = { id: "chat-t1", kind: "task", owner: "t1", agent: "claude", task: summary, messages: [person("m1", "Do the work"), agent("m2", "Built it.")], questions: [], answered: [], lastEventId: "5" };
  w.details["t1"] = {
    ...summary,
    after: [],
    checks: [],
    doneBy: "accept",
    openerMayAccept: false,
    instructions: [],
    reports: [],
    chain: more.chain ?? sent.chain,
    links: more.links ?? sent.links,
    ...more.detail,
  };
  w.inbox = () => ({ body: { items: [{ kind: "task", task: summary }] } });
  // The review task of the chain, as a chat of its own.
  w.chats["t-r1"] = { id: "t-r1", kind: "task", owner: "t-r1", agent: "claude", task: task("t-r1", { title: "Review", state: "done", chat: "t-r1" }), messages: [agent("r1", "Two things to fix.")], questions: [], answered: [], lastEventId: "1" };
  w.details["t-r1"] = { ...task("t-r1", { title: "Review", state: "done", model: "deepseek/deepseek-v4.1-flash", chat: "t-r1" }), after: [], checks: [], doneBy: "accept", openerMayAccept: false, instructions: [], reports: [] };
  return sent;
}

/** A check whose log is long, and that ran again: the failed run of the server's `failedTwice`. */
export function failedCheck(w: StandIn): void {
  chained(w, "failedTwice");
  const log = Array.from({ length: 30 }, (_, index) => `log line ${index}`).join("\n");
  w.details["t1/links/3/output"] = { number: 3, kind: "check", state: "failed", output: log };
  w.details["t1/links/2/output"] = { number: 2, kind: "check", state: "returned", output: "earlier log" };
}

export const FOUND = [
  { severity: "minor", file: "desktop/app/pages.tsx", line: 341, summary: "The model name is cut in the table", fix: "Show the part after the last slash." },
  { severity: "major", file: "desktop/app/pages.tsx", line: 212, summary: "Long lists are cut off", fix: "Put the list in a view that scrolls." },
];

export function withFindings(findings: readonly Record<string, unknown>[] | undefined): readonly Record<string, unknown>[] {
  return sentOf("done").links.map((link) => (link["kind"] === "review" ? { ...link, ...(findings === undefined ? {} : { findings }) } : link));
}


// A chain task whose chat is long: sixty messages.
export function longChat(w: StandIn): void {
  chained(w, "goneBack");
  const chat = w.chats["chat-t1"] as { messages: unknown[] };
  chat.messages = Array.from({ length: 60 }, (_, i) => ({ id: `m${i}`, from: i % 2 === 0 ? "person" : "agent", text: `Message number ${i}`, attachments: [], time: NOW - (100 - i) * MINUTE }));
  w.details["t1/links/2/output"] = { number: 2, kind: "check", state: "passed", output: "all passed" };
}

// The last message row whose box is inside the list's, and where it stands.
export function visibleRow(app: App): { readonly id: string; readonly y: number } | undefined {
  const box = app.layout("id:messages");
  if (box === null) return undefined;
  for (let i = 59; i >= 0; i -= 1) {
    const at = app.layout(`id:message:m${i}`);
    if (at !== null && at.y >= box.y && at.y + at.height <= box.y + box.height) return { id: `m${i}`, y: Math.round(at.y) };
  }
  return undefined;
}

// Pairs by hand, as simulator.test.tsx does. False when the keychain cannot be written: the headless runner has no module for it,
// and a test for the simulator has nothing to look at there.
export async function pairByHand(app: App, address: string, token: string): Promise<boolean> {
  await app.waitFor("id:pair", { timeout: 30000 });
  await app.type("id:address", address);
  await app.type("id:token", token);
  await app.press("id:pair-button");
  await app.waitUntil(() => app.shows("id:row:task:t1") || app.texts().includes("the keychain could not be written"), { timeout: 30000 });
  return app.shows("id:row:task:t1");
}
