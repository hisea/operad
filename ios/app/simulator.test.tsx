// The simulator's test (`nsh test simulator.test.tsx --target ios`, under the
// simulator lock the scripts use; always with this file's name, or the test would
// write to the Mac's login keychain): pairing writes the token to the real iOS
// keychain, and the app opened again shows the Inbox without pairing. The server
// is the stand-in of ./stand-in.ts, never a real one; the item and the saved
// address are removed at the end, and before, in case an earlier run broke off.
import { expect, open, test, type App } from "nsh/test";
import { makeStandIn, routes, SERVER, task, TOKEN, type StandIn } from "./stand-in";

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

// What the headless runner does not model, looked at here on the device: the first tap while the keyboard is up only
// closes it unless the lists around the control let it through (`keyboardShouldPersistTaps="handled"`), and a downward
// drag on the chat closes it (`keyboardDismissMode="interactive"`).
async function withPageOpen(w: StandIn, row: string, ready: string, body: (app: App) => Promise<void>): Promise<void> {
  await forget();
  const app = await open("./App.tsx", { network: routes(w) });
  try {
    await app.waitFor("id:pair", { timeout: 30000 });
    await app.type("id:address", SERVER);
    await app.type("id:token", TOKEN);
    await app.press("id:pair-button");
    await app.waitFor(`id:${row}`, { timeout: 30000 });
    await app.press(`id:${row}`);
    await app.waitFor(`id:${ready}`, { timeout: 20000 });
    await body(app);
  } finally {
    app.dispose();
    await forget();
  }
}

function chatOf(now: number, extra: Record<string, unknown>, messages: readonly unknown[], questions: readonly unknown[]): StandIn {
  const w = makeStandIn();
  const summary = task("t1", { title: "Task t1", state: "working", step: "work", model: "anthropic/sonnet", chat: "chat-t1", updatedAt: now - 60_000, ...extra });
  w.chats["chat-t1"] = { id: "chat-t1", kind: "task", owner: "t1", agent: "claude", task: summary, messages, questions, answered: [], lastEventId: "5" };
  w.details["t1"] = { ...summary, after: [], checks: [], doneBy: "accept", openerMayAccept: false, instructions: [], reports: [] };
  w.inbox = () => ({ body: { items: [{ kind: "task", task: summary }] } });
  return w;
}

// The bottom edge of a control of the foot: it is lifted while the keyboard is up.
const bottomOf = (app: App, selector: string): number => {
  const box = app.layout(selector);
  return box === null ? 0 : box.y + box.height;
};

// The two tests below need the simulator's software keyboard. A simulator that has the Mac's keyboard connected
// (Simulator > I/O > Keyboard > Connect Hardware Keyboard) shows none: the control then never lifts, and the app is
// not at fault. This says so, instead of a timeout that looks like one.
async function keyboardComesUp(app: App, selector: string, rest: number): Promise<void> {
  try {
    await app.waitUntil(() => bottomOf(app, selector) < rest, { timeout: 10000 });
  } catch {
    throw new Error("The software keyboard did not come up. The simulator's setting Connect Hardware Keyboard is probably on, or Shift-Command-K was pressed: switch it off (I/O > Keyboard) and run the test again.");
  }
}

test("with the keyboard up, one press on an option of the question sends the answer", async () => {
  const now = Date.now();
  const question = { id: "q1", text: "Which one?", askedAt: now - 60_000, freeText: true, choices: [{ label: "First", description: "The first." }, { label: "Second", description: "The second." }] };
  const w = chatOf(now, {}, [{ id: "m1", from: "person", text: "Do it", attachments: [], time: now - 120_000 }], [question]);
  const summary = task("t1", { title: "Task t1", state: "working", step: "work", chat: "chat-t1", updatedAt: now - 60_000 });
  w.inbox = () => ({ body: { items: [{ kind: "question", chat: "chat-t1", question, task: summary }] } });
  w.answers["/v1/chats/chat-t1/questions/q1/answer"] = () => ({ body: { chat: "chat-t1", question: "q1" } });
  await withPageOpen(w, "row:question:chat-t1:q1", "answer:q1", async (app) => {
    const rest = bottomOf(app, "id:answer:q1");
    await app.press("id:answer:q1");
    await keyboardComesUp(app, "id:answer:q1", rest);
    await app.press("id:choice:q1:1");
    await app.waitUntil(() => w.posts.length === 1, { timeout: 10000 });
    expect(JSON.parse(w.posts[0]?.body ?? "{}")).toEqual({ choice: "Second" });
  });
}, 240_000);

test("a downward drag on a long chat puts the keyboard away: the message field comes down again", async () => {
  const now = Date.now();
  const messages = Array.from({ length: 60 }, (_, i) => ({ id: `m${i}`, from: i % 2 === 0 ? "person" : "agent", text: `Message number ${i}`, attachments: [], time: now - (100 - i) * 60_000 }));
  const w = chatOf(now, {}, messages, []);
  await withPageOpen(w, "row:task:t1", "draft", async (app) => {
    const rest = bottomOf(app, "id:message-field");
    await app.press("id:draft");
    await keyboardComesUp(app, "id:message-field", rest);
    await app.drag("id:messages", { y: 300 });
    await app.waitUntil(() => bottomOf(app, "id:message-field") >= rest, { timeout: 10000 });
  });
}, 240_000);

// The simulator has no camera: the real module says so, the page draws no frame, and typing the address and token pairs.
// Nothing is scanned here (a scan is the owner's, on a real iPhone).
test("the simulator has no camera: the module says unavailable, Pair has no frame, and the typed address and token pair", async () => {
  await forget();
  try {
    const check = await open("./scanner-check.tsx", { network: {} });
    await check.waitFor("text:camera:unavailable", { timeout: 30000 });
    check.dispose();
    const app = await openApp();
    await app.waitFor("id:pair", { timeout: 30000 });
    await app.waitFor("id:address");
    expect(app.shows("id:scanner")).toBe(false);
    expect(app.shows("id:scanner-frame")).toBe(false);
    await app.type("id:address", SERVER);
    await app.type("id:token", TOKEN);
    await app.press("id:pair-button");
    await app.waitFor("text:Desktop on nsh: the native module", { timeout: 30000 });
    app.dispose();
  } finally {
    await forget();
  }
}, 240_000);

// The app's icon against UIKit itself. The development host `nsh test` runs in is not packaged with our alternate
// icons, so the system refuses the name: the choice goes back to the one it holds, the app's own, and the page says so.
// That the packaged app holds the icons is scripts/test/ios-packaged.test.ts.
test("a look the system does not have is refused by UIKit: the choice goes back and the page says so", async () => {
  await forget();
  try {
    const app = await open("./tab-check.tsx", { network: routes(makeStandIn()) });
    await app.waitFor("id:pair", { timeout: 30000 });
    await app.type("id:address", SERVER);
    await app.type("id:token", TOKEN);
    await app.press("id:pair-button");
    await app.waitFor("id:inbox", { timeout: 30000 });
    await app.press("id:go:settings");
    await app.waitFor("id:section:appIcon");
    await app.press("id:app-icon:light");
    await app.waitFor("id:app-icon-refused", { timeout: 15000 });
    expect(app.accessibility("id:app-icon:dark")?.checked).toBe("true");
    expect(app.accessibility("id:app-icon:light")?.checked).toBe("false");
    await app.screenshot(".nsh/out/app-icon-refused.png");
    app.dispose();
  } finally {
    await forget();
  }
}, 240_000);
