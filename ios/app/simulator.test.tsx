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
