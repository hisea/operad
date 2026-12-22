// Headless tests of Settings' App icon (`nsh test appicon.test.tsx`): the four looks, the one the system holds, a
// choice and a refusal. The system is a stand-in for the app's own module.
import { expect, test, type App } from "nsh/test";
import { openPhone } from "./test-app";
import { makeStandIn, SERVER, type StandIn } from "./stand-in";

interface System {
  /** The name of the alternate icon held; null for the app's own. */
  name: string | null;
  refuses: boolean;
  /** Every name the app asked for. */
  readonly asked: (string | null)[];
}

const systemHolding = (name: string | null = null): System => ({ name, refuses: false, asked: [] });

async function openSettings(system: System, options: { readonly w?: StandIn; readonly languages?: string[] } = {}): Promise<App> {
  const app = await openPhone("./tab-check.tsx", options.w ?? makeStandIn(), {
    languages: options.languages,
    modules: {
      "nsh-appicon": {
        "AppIcon.chosen": () => system.name,
        "AppIcon.choose": (name: string | null) => {
          system.asked.push(name);
          if (system.refuses) throw new Error("the system refused the icon");
          system.name = name;
        },
      },
    },
  });
  await app.waitFor("id:inbox");
  await app.press("id:go:settings");
  await app.waitFor("id:section:appIcon");
  return app;
}

const LOOKS = ["light", "dark", "paper", "paper-dark"];
const chosen = (app: App): string[] => LOOKS.filter((look) => app.accessibility(`id:app-icon:${look}`)?.checked === "true");

test("App icon has the four looks with their pictures and names, and Dark is chosen while the system holds no name", async () => {
  const app = await openSettings(systemHolding());
  for (const [look, name] of [["light", "Light"], ["dark", "Dark"], ["paper", "Paper"], ["paper-dark", "Paper dark"]] as const) {
    expect(app.texts().filter((line) => line === name).length).toBeGreaterThan(1);
    expect(app.accessibility(`id:app-icon:${look}`)?.label).toBe(name);
    expect(app.shows(`id:app-icon-picture:${look}`)).toBe(true);
  }
  expect(app.texts()).toContain("App icon");
  expect(chosen(app)).toEqual(["dark"]);
});

test("the chosen look is the one the system holds", async () => {
  const app = await openSettings(systemHolding("paper"));
  await app.waitUntil(() => chosen(app).join() === "paper");
});

test("a choice asks the system for the look by name, keeps nothing on the phone, and the app stays where it was", async () => {
  const w = makeStandIn();
  const system = systemHolding();
  const app = await openSettings(system, { w });
  const stored = app.storage();
  await app.press("id:app-icon:paper-dark");
  await app.waitUntil(() => system.name === "paper-dark");
  expect(chosen(app)).toEqual(["paper-dark"]);
  await app.press("id:app-icon:dark");
  await app.waitUntil(() => system.name === null);
  expect(chosen(app)).toEqual(["dark"]);
  expect(system.asked).toEqual(["paper-dark", null]);
  expect(app.storage()).toEqual(stored);
  expect(app.storage()["settings"]).toBe(JSON.stringify({ address: SERVER }));
  // No chat was made and nothing was sent.
  expect(w.posts).toEqual([]);
  expect(app.shows("id:settings")).toBe(true);
});

test("a choice the system refuses goes back, and the app says so until the next one", async () => {
  const system = systemHolding("light");
  system.refuses = true;
  const app = await openSettings(system);
  await app.waitUntil(() => chosen(app).join() === "light");
  expect(app.shows("id:app-icon-refused")).toBe(false);
  await app.press("id:app-icon:paper");
  await app.waitFor("id:app-icon-refused");
  expect(app.texts()).toContain("App icon, failed");
  expect(chosen(app)).toEqual(["light"]);
  system.refuses = false;
  await app.press("id:app-icon:paper");
  await app.waitUntil(() => system.name === "paper");
  expect(chosen(app)).toEqual(["paper"]);
  expect(app.shows("id:app-icon-refused")).toBe(false);
});

test("App icon and its names are Chinese on a Chinese phone", async () => {
  const app = await openSettings(systemHolding(), { languages: ["zh-CN"] });
  expect(app.texts()).toContain("应用图标");
  expect(LOOKS.map((look) => app.accessibility(`id:app-icon:${look}`)?.label)).toEqual(["浅色", "深色", "纸张", "纸张深色"]);
});
