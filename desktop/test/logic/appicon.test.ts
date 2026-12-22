// The choice of the app's icon: what desktop.json holds, its words, and the running app's icon that follows it.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { ALTERNATE_APP_ICONS, alternateIconName, APP_ICON_DEFAULT, APP_ICONS, appIconName, isAppIcon, lookOfAlternateIcon, RunningIcon, SystemIcon, type AppIconLook } from "../../src/logic/appicon";
import { appIconOf, withAppIcon } from "../../src/logic/settings";
import { listedSections } from "../../src/logic/settingspage";
import { WORD_TABLES } from "../../src/logic/words";

const DESKTOP = join(import.meta.dir, "..", "..");

describe("the choice", () => {
  test("there are four looks, and dark is the default", () => {
    expect([...APP_ICONS]).toEqual(["light", "dark", "paper", "paper-dark"]);
    expect(APP_ICON_DEFAULT).toBe("dark");
    expect(APP_ICONS.map(appIconName)).toEqual(["Light", "Dark", "Paper", "Paper dark"]);
    for (const other of ["system", "theme", "", null, undefined, 1]) expect(isAppIcon(other)).toBe(false);
  });

  test("desktop.json holds it: a missing or unknown value is dark, and a change keeps every other key", () => {
    for (const text of [undefined, "{broken", "{}", '{"appIcon":"theme"}', '{"appIcon":1}']) expect(appIconOf(text)).toBe("dark");
    for (const look of APP_ICONS) expect(appIconOf(JSON.stringify({ appIcon: look }))).toBe(look);
    expect(JSON.parse(withAppIcon('{"scale":110,"unknown":[1]}', "paper"))).toEqual({ scale: 110, unknown: [1], appIcon: "paper" });
  });

  test("the schema names the same looks and default, and says what the setting is", () => {
    const schema = JSON.parse(readFileSync(join(DESKTOP, "desktop.schema.json"), "utf8")) as {
      properties: { appIcon: { enum: string[]; default: string; description: string } };
    };
    expect(schema.properties.appIcon.enum).toEqual([...APP_ICONS]);
    expect(schema.properties.appIcon.default).toBe(APP_ICON_DEFAULT);
    expect(schema.properties.appIcon.description).toContain("Dock");
  });

  test("its words are the ADR's", () => {
    expect([WORD_TABLES.en.appIcon, WORD_TABLES["zh-Hans"].appIcon]).toEqual(["App icon", "应用图标"]);
    expect(readFileSync(join(DESKTOP, "..", "docs", "adr", "0002-core-boundary.md"), "utf8")).toContain("| App icon | 应用图标 |");
  });

  test("the settings list has App icon after Theme, only where the app has it", () => {
    expect(listedSections(false, false, true, true)).toEqual(["language", "theme", "appIcon", "fonts", "notifications"]);
    expect(listedSections(true, true, true)).not.toContain("appIcon");
  });
});

describe("the running app's icon", () => {
  /** Pictures that are read when the test says so; each look's picture is its place in the list. */
  function setUp(refuse = false) {
    const reads: { look: AppIconLook; done: () => void; fail: () => void }[] = [];
    const set: AppIconLook[] = [];
    const icon = new RunningIcon({
      read: (look) =>
        new Promise((resolve, reject) => {
          reads.push({ look, done: () => resolve(Uint8Array.of(APP_ICONS.indexOf(look))), fail: () => reject(new Error("no picture")) });
        }),
      set: (picture) => {
        const look = APP_ICONS[picture[0] ?? -1];
        if (refuse || look === undefined) return Promise.reject(new Error("the icon is not an image"));
        set.push(look);
        return Promise.resolve();
      },
    });
    return { icon, reads, set };
  }

  test("shows the picture of the look asked for", async () => {
    const { icon, reads, set } = setUp();
    const shown = icon.show("paper");
    expect(reads.map((read) => read.look)).toEqual(["paper"]);
    reads[0]?.done();
    await shown;
    expect(set).toEqual(["paper"]);
  });

  test("the last look asked for wins, also when its picture is read first", async () => {
    const { icon, reads, set } = setUp();
    const first = icon.show("light");
    const second = icon.show("paper-dark");
    reads[1]?.done();
    await second;
    reads[0]?.done();
    await first;
    expect(set).toEqual(["paper-dark"]);
  });

  test("a picture that cannot be read or set leaves the icon as it is, and the next one is shown", async () => {
    const unread = setUp();
    const failed = unread.icon.show("light");
    unread.reads[0]?.fail();
    await failed;
    expect(unread.set).toEqual([]);
    const next = unread.icon.show("dark");
    unread.reads[1]?.done();
    await next;
    expect(unread.set).toEqual(["dark"]);

    const refused = setUp(true);
    const shown = refused.icon.show("light");
    refused.reads[0]?.done();
    await shown;
    expect(refused.set).toEqual([]);
  });
});

describe("a phone's icon", () => {
  /** A system that holds a name, refuses when told to, and takes a change when the test says so. */
  function setUp(options: { held?: string | null; refuses?: boolean; silent?: boolean } = {}) {
    const system = { held: options.held ?? null, refuses: options.refuses === true };
    const asked: (string | null)[] = [];
    const shown: AppIconLook[] = [];
    const refusals: boolean[] = [];
    const icon = new SystemIcon({
      chosen: () => (options.silent === true ? Promise.reject(new Error("no answer")) : Promise.resolve(system.held)),
      choose: (name) => {
        asked.push(name);
        if (system.refuses) return Promise.reject(new Error("the system refused the icon"));
        system.held = name;
        return Promise.resolve();
      },
      show: (look) => shown.push(look),
      refused: (refused) => refusals.push(refused),
    });
    return { icon, system, asked, shown, refusals };
  }

  test("dark is the app's own icon and has no name; the other looks are alternate icons under their ids", () => {
    expect([...ALTERNATE_APP_ICONS]).toEqual(["light", "paper", "paper-dark"]);
    expect(APP_ICONS.map(alternateIconName)).toEqual(["light", null, "paper", "paper-dark"]);
    for (const look of APP_ICONS) expect(lookOfAlternateIcon(alternateIconName(look))).toBe(look);
    expect(lookOfAlternateIcon("from-an-older-version")).toBe("dark");
  });

  test("shows the look of the name the system holds", async () => {
    const { icon, shown } = setUp({ held: "paper" });
    await icon.read();
    expect(shown).toEqual(["paper"]);
  });

  test("a choice asks the system by name, null for dark, and the chosen one is not asked for again", async () => {
    const { icon, asked, shown, refusals } = setUp();
    await icon.choose("dark");
    expect(asked).toEqual([]);
    await icon.choose("paper-dark");
    await icon.choose("paper-dark");
    await icon.choose("dark");
    expect(asked).toEqual(["paper-dark", null]);
    expect(shown.at(-1)).toBe("dark");
    expect(refusals).toEqual([false, false]);
  });

  test("a refusal puts the choice back and is told, and the next choice takes the telling away", async () => {
    const { icon, system, shown, refusals } = setUp({ held: "light", refuses: true });
    await icon.read();
    await icon.choose("paper");
    expect(shown).toEqual(["light", "paper", "light", "light"]);
    expect(refusals).toEqual([false, true]);
    system.refuses = false;
    await icon.choose("paper");
    expect(shown.at(-1)).toBe("paper");
    expect(refusals).toEqual([false, true, false]);
  });

  test("a refusal puts the choice back also when the system does not say which it holds", async () => {
    const { icon, shown, refusals } = setUp({ refuses: true, silent: true });
    await icon.choose("light");
    expect(shown).toEqual(["light", "dark"]);
    expect(refusals).toEqual([false, true]);
  });
});
