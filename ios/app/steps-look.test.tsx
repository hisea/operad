// The look of the steps of a task on the simulator (`nsh test steps-look.test.tsx --target ios`, under the simulator lock,
// with the file's own name so the keychain item is the one this test removes): the pages are drawn by the real renderer
// and a picture of each is written to the folder `OPERAD_LOOK_DIR` names (default /tmp/operad-steps-look). Nothing is
// asserted about a picture; it is looked at. The server is the stand-in, never a real one.
import { open, test, type App } from "nsh/test";
import { makeStandIn, routes, SERVER, TOKEN, type StandIn } from "./stand-in";
import { chained, failedCheck, FOUND, withFindings } from "./steps-fixture";

const DIR = "/tmp/operad-steps-look";

async function forget(): Promise<void> {
  const check = await open("./sim-check.tsx", { network: {} });
  await check.press("id:forget");
  await check.waitUntil(() => check.texts().includes("keychain:removed") && check.texts().includes("storage:removed"), { timeout: 15000 });
  check.dispose();
}

/** Eight steps, one with a long name that is cut, the long one running. */
function many(w: StandIn): void {
  const names = ["code", "check", "Screenshots in four themes", "review", "look", "docs", "merge", "close"];
  const exec = (kind: string): boolean => kind === "check" || kind === "Screenshots in four themes";
  const chain = names.map((kind) => ({ kind, doer: exec(kind) ? "exec" : "agent", ...(exec(kind) ? { commands: ["bun scripts/shots.ts --themes all"] } : {}), changes: kind === "code", reviews: kind === "review" }));
  const progress = names.map((kind, index) => ({ kind, doer: exec(kind) ? "exec" : "agent", state: index < 2 ? "passed" : index === 2 ? "running" : "later", runs: index < 2 ? 2 : index === 2 ? 1 : 0, failures: 0, sentBack: 0, ...(index < 3 ? { startedAt: 1_000 } : {}) }));
  const links = [
    { number: 1, kind: "code", state: "passed", startedAt: 1_000, endedAt: 2_000, commit: "c1" },
    { number: 2, kind: "check", state: "passed", startedAt: 2_100, endedAt: 3_000 },
    { number: 3, kind: "Screenshots in four themes", state: "open", startedAt: Date.now() - 112_000 },
  ];
  chained(w, "first", { chain, progress, links });
  w.details["t1/links/3/output"] = { number: 3, kind: "Screenshots in four themes", state: "open", output: "$ bun scripts/shots.ts --themes all\nlight: 14 pages\ndark: 14 pages\npaper: 9 of 14 pages, the tenth is the page of Settings with the long caption …" };
}

function failed(w: StandIn): void {
  failedCheck(w);
  const long = Array.from({ length: 30 }, (_, index) => `test/tasks/runner-${index}.test.ts: ${index} pass, the whole line is long enough to run past the right edge of the box`).join("\n");
  w.details["t1/links/3/output"] = { number: 3, kind: "check", state: "failed", output: long };
}

const SCENES: readonly (readonly [name: string, set: (w: StandIn) => void, ready: string, tab?: string])[] = [
  ["code", (w) => chained(w, "goneBack"), "id:message:m2"],
  ["check", failed, "id:link-log"],
  ["review", (w) => chained(w, "done", { links: withFindings(FOUND) }), "id:findings-list", "review"],
  ["many", many, "id:link-log"],
];

async function picture(app: App, path: string): Promise<boolean> {
  try {
    await app.screenshot(path);
    return true;
  } catch (error) {
    if (String(error).includes("needs a real platform")) return false;
    throw error;
  }
}

async function pair(app: App): Promise<void> {
  await app.waitFor("id:pair", { timeout: 30000 });
  await app.type("id:address", SERVER);
  await app.type("id:token", TOKEN);
  await app.press("id:pair-button");
}

for (const [theme, scale] of [["light", "100"], ["light", "125"], ["dark", "100"], ["dark", "125"]] as const) {
  test(`the steps on the simulator: ${theme}, ${scale} percent`, async () => {
    await forget();
    const w = makeStandIn();
    const app = await open("./App.tsx", { network: routes(w), storage: { theme, scale } });
    try {
      // The task is in the Inbox from the start; each scene changes what the page reads when it opens.
      SCENES[0]?.[1](w);
      await pair(app);
      for (const [name, set, ready, tab] of SCENES) {
        set(w);
        await app.waitFor("id:row:task:t1", { timeout: 30000 });
        await app.press("id:row:task:t1");
        await app.waitFor("id:step-tabs", { timeout: 20000 });
        if (tab !== undefined) await app.press(`id:step:${tab}`);
        await app.waitFor(ready, { timeout: 20000 });
        // Headless (a bare `nsh test`) draws nothing to take a picture of: the test is for `--target ios`.
        if (!(await picture(app, `${DIR}/${name}-${theme}-${scale}.png`))) break;
        await app.press("id:back");
      }
    } finally {
      app.dispose();
      await forget();
    }
  }, 300_000);
}
