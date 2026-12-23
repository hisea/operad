// The look of the wiki on the simulator (`nsh test wiki-look.test.tsx --target ios`, under the simulator lock, with the
// file's own name so the keychain item is the one this test removes): the Bots page's button, the first page, a folder,
// a note and its end, searching, the missing and empty pages, drawn by the real renderer; a picture of each is written
// to /tmp/operad-wiki-look (the folder must exist). Nothing is asserted about a picture; it is looked at. The server is
// the stand-in.
import { open, test, type App } from "nsh/test";
import { makeStandIn, routes, SERVER, TOKEN, type StandIn } from "./stand-in";
import { pairByHand } from "./steps-fixture";
import { MEMORY, withWiki } from "./wiki-fixture";
import { task } from "../../desktop/test/fixtures";

const DIR = "/tmp/operad-wiki-look";

async function forget(): Promise<void> {
  const check = await open("./sim-check.tsx", { network: {} });
  await check.press("id:forget");
  await check.waitUntil(() => check.texts().includes("keychain:removed") && check.texts().includes("storage:removed"), { timeout: 15000 });
  check.dispose();
}

function world(empty: boolean): StandIn {
  const w = makeStandIn();
  if (!empty) withWiki(w);
  // Pairing by hand waits for this row.
  w.inbox = () => ({ body: { items: [{ kind: "task", time: Date.now(), task: task("t1", { title: "A pending task" }) }] } });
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

async function onBots(w: StandIn, theme: string): Promise<App | undefined> {
  await forget();
  const app = await open("./tab-check.tsx", { network: routes(w), storage: { theme } });
  if (!(await pairByHand(app, SERVER, TOKEN))) {
    app.dispose();
    return undefined;
  }
  // The harness has a button for each tab: a test cannot press the system's tab bar.
  await app.press("id:go:bots");
  await app.waitFor("id:open-wiki");
  return app;
}

for (const theme of ["light", "dark", "paper"] as const) {
  test(`the wiki on the simulator: ${theme}`, async () => {
    const app = await onBots(world(false), theme);
    if (app === undefined) return;
    try {
      if (!(await picture(app, `bots-${theme}`))) return;
      await app.press("id:open-wiki");
      await app.waitFor("id:folder:学习", { timeout: 20000 });
      await picture(app, `wiki-${theme}`);
      await app.press("id:folder:学习");
      await app.waitFor(`id:note:${MEMORY}`);
      await picture(app, `folder-${theme}`);
      await app.press(`id:note:${MEMORY}`);
      await app.waitFor("id:note-text", { timeout: 20000 });
      await picture(app, `note-${theme}`);
      await app.scroll("id:wiki-scroll", 600);
      await picture(app, `links-${theme}`);
      await app.scroll("id:wiki-scroll", -600);
      await app.press("text:记忆评测");
      await app.waitFor("id:missing");
      await picture(app, `missing-${theme}`);
      await app.press("id:back");
      await app.press("id:wiki-note-search");
      await app.waitFor("id:wiki-search");
      await app.type("id:wiki-search", "top-5");
      await app.waitFor("id:found-text:学习/claude-code.md", { timeout: 20000 });
      await picture(app, `search-${theme}`);
    } finally {
      await forget();
    }
  });
}

test("an empty wiki on the simulator", async () => {
  const app = await onBots(world(true), "light");
  if (app === undefined) return;
  try {
    await app.press("id:open-wiki");
    await app.waitFor("id:wiki-empty", { timeout: 20000 });
    await picture(app, "empty-light");
  } finally {
    await forget();
  }
});
