// The simulator's test (`nsh test simulator.test.tsx --target ios`, under the
// simulator lock the scripts use; always with this file's name, or the test would
// write to the Mac's login keychain): pairing writes the token to the real iOS
// keychain, and the app opened again shows the Inbox without pairing. The server
// is the stand-in of ./stand-in.ts, never a real one; the item and the saved
// address are removed at the end, and before, in case an earlier run broke off.
import { expect, open, test, type App } from "nsh/test";
import { makeStandIn, routes, SERVER, task, TOKEN } from "./stand-in";

async function forget(): Promise<void> {
  const check = await open("./sim-check.tsx", { network: {} });
  await check.press("id:forget");
  await check.waitUntil(() => check.texts().includes("keychain:removed") && check.texts().includes("storage:removed"), { timeout: 15000 });
  check.dispose();
}

async function keychainHolds(): Promise<boolean> {
  const check = await open("./sim-check.tsx", { network: {} });
  await check.press("id:look");
  await check.waitUntil(() => check.texts().some((line) => line === "keychain:present" || line === "keychain:absent" || line === "keychain:other" || line === "keychain:error"), { timeout: 15000 });
  const holds = check.texts().includes("keychain:present");
  check.dispose();
  return holds;
}

function openApp(storage?: Record<string, string>): Promise<App> {
  const w = makeStandIn();
  w.inbox = () => ({
    body: { items: [{ kind: "task", task: task("t2", { title: "Desktop on nsh: the native module", reason: "Waiting for acceptance, checks passed", updatedAt: Date.now() }) }] },
  });
  return open("./App.tsx", { network: routes(w), ...(storage === undefined ? {} : { storage }) });
}

test("pairing writes the token to the real keychain, and the app opened again shows the Inbox without pairing", async () => {
  await forget();
  try {
    const first = await openApp();
    await first.waitFor("id:pair", { timeout: 30000 });
    await first.type("id:address", SERVER);
    // The first tap after typing is the button's own: the keyboard does not take it.
    await first.type("id:token", TOKEN);
    await first.press("id:pair-button");
    await first.waitFor("text:Desktop on nsh: the native module", { timeout: 30000 });
    // What the app saved in its storage is what the test hands the next open: a test's app starts with the storage it is given.
    const saved = first.storage();
    expect(JSON.parse(saved["settings"] ?? "{}")).toEqual({ address: SERVER });
    first.dispose();
    expect(await keychainHolds()).toBe(true);

    const again = await openApp(saved);
    await again.waitFor("text:Desktop on nsh: the native module", { timeout: 30000 });
    expect(again.shows("id:pair")).toBe(false);
    again.dispose();
  } finally {
    await forget();
  }
  expect(await keychainHolds()).toBe(false);
}, 240_000);

// On the device the first tap while the keyboard is up only closes it, unless the lists around the control let it through
// (`keyboardShouldPersistTaps="handled"`): the headless runner does not model this, so it is looked at here.
test("with the keyboard up, one press on an option of the question sends the answer", async () => {
  const now = Date.now();
  const w = makeStandIn();
  const asks = task("t1", { title: "Task t1", state: "working", step: "work", model: "anthropic/sonnet", chat: "chat-t1", updatedAt: now - 60_000 });
  const question = { id: "q1", text: "Which one?", askedAt: now - 60_000, freeText: true, choices: [{ label: "First", description: "The first." }, { label: "Second", description: "The second." }] };
  w.inbox = () => ({ body: { items: [{ kind: "question", chat: "chat-t1", question, task: asks }] } });
  w.chats["chat-t1"] = { id: "chat-t1", kind: "task", owner: "t1", agent: "claude", task: asks, messages: [{ id: "m1", from: "person", text: "Do it", attachments: [], time: now - 120_000 }], questions: [question], answered: [], lastEventId: "5" };
  w.details["t1"] = { ...asks, after: [], checks: [], doneBy: "accept", openerMayAccept: false, instructions: [], reports: [] };
  w.answers["/v1/chats/chat-t1/questions/q1/answer"] = () => ({ body: { chat: "chat-t1", question: "q1" } });
  await forget();
  const app = await open("./App.tsx", { network: routes(w) });
  try {
    await app.waitFor("id:pair", { timeout: 30000 });
    await app.type("id:address", SERVER);
    await app.type("id:token", TOKEN);
    await app.press("id:pair-button");
    await app.waitFor("id:row:question:chat-t1:q1", { timeout: 30000 });
    await app.press("id:row:question:chat-t1:q1");
    await app.waitFor("id:answer:q1", { timeout: 20000 });
    await app.press("id:answer:q1");
    await app.wait(1000);
    await app.press("id:choice:q1:1");
    await app.waitUntil(() => w.posts.length === 1, { timeout: 10000 });
    expect(JSON.parse(w.posts[0]?.body ?? "{}")).toEqual({ choice: "Second" });
  } finally {
    app.dispose();
    await forget();
  }
}, 240_000);
