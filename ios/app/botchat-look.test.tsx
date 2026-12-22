// The look of a bot's chat on the simulator (`nsh test botchat-look.test.tsx --target ios`, under the simulator lock,
// with the file's own name so the keychain item is the one this test removes): a task's chip, the ring, the "/" list,
// the model sheet and its lists, drawn by the real renderer; a picture of each is written to /tmp/operad-botchat-look
// (the folder must exist). Nothing is asserted about a picture; it is looked at. The server is the stand-in.
import { open, test, type App } from "nsh/test";
import { makeStandIn, routes, SERVER, task, TOKEN, type StandIn } from "./stand-in";
import { pairByHand } from "./steps-fixture";

const DIR = "/tmp/operad-botchat-look";
const ID = "261220-3zrd";
const NOW = Date.now();

async function forget(): Promise<void> {
  const check = await open("./sim-check.tsx", { network: {} });
  await check.press("id:forget");
  await check.waitUntil(() => check.texts().includes("keychain:removed") && check.texts().includes("storage:removed"), { timeout: 15000 });
  check.dispose();
}

const own = { isDefault: true };

function world(): StandIn {
  const w = makeStandIn();
  const named = task(ID, { state: "done", title: "Fix the pairing", chat: "chat-named" });
  w.tasks = [named];
  // Pairing by hand waits for this row.
  w.inbox = () => ({ body: { items: [{ kind: "task", time: NOW, task: task("t1", { title: "A pending task" }) }] } });
  w.chats["chat-b1"] = {
    id: "chat-b1",
    kind: "bot",
    owner: "b1",
    agent: "claude",
    model: "anthropic/claude-opus-5",
    context: { used: 76_000, window: 200_000 },
    settings: { model: own, effort: own, access: own, options: { models: ["anthropic/claude-opus-5", "anthropic/claude-sonnet-5", "openai/gpt-6"], efforts: ["low", "high"], access: ["full"] } },
    messages: [
      { id: "m1", from: "person", text: "Where is the pairing fix?", attachments: [], time: NOW - 600_000 },
      { id: "m2", from: "agent", text: `It is task ${ID}, merged this morning. The chip opens it.`, attachments: [], time: NOW - 300_000, newSession: true },
    ],
    questions: [],
    answered: [],
    lastEventId: "5",
  };
  return w;
}

async function picture(app: App, name: string): Promise<boolean> {
  try {
    await app.screenshot(`${DIR}/${name}.png`);
    return true;
  } catch (error) {
    if (String(error).includes("needs a real platform")) return false;
    throw error;
  }
}

for (const theme of ["light", "paper-dark"] as const) {
  test(`a bot's chat on the simulator: ${theme}`, async () => {
    await forget();
    const w = world();
    const app = await open("./tab-check.tsx", { network: routes(w), storage: { theme } });
    try {
      if (!(await pairByHand(app, SERVER, TOKEN))) return;
      // The harness has a button for each tab: a test cannot press the system's tab bar.
      await app.press("id:go:bots");
      await app.press("id:owner:bot:b1");
      await app.press("id:topic-row:main");
      await app.waitFor(`id:chip:${ID}`, { timeout: 20000 });
      if (!(await picture(app, `chat-${theme}`))) return;
      await app.longPress(`id:chip:${ID}`);
      await app.waitFor(`id:chip-copied:${ID}`);
      await picture(app, `copied-${theme}`);
      await app.type("id:draft", "/");
      await app.waitFor("id:commands");
      await picture(app, `commands-${theme}`);
      await app.clear("id:draft");
      await app.press("id:chat-menu");
      await app.waitFor("id:chat-sheet");
      await picture(app, `sheet-${theme}`);
      await app.press("id:menu:model");
      await app.waitFor("id:model-search");
      await picture(app, `models-${theme}`);
      await app.press("id:list-back");
      await app.press("id:menu:access");
      await app.waitFor("id:list:access");
      await picture(app, `access-${theme}`);
    } finally {
      app.dispose();
      await forget();
    }
  }, 300_000);
}
