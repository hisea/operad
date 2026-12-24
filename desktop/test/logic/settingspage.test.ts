import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { builtInThemes } from "../../src/logic/builtin-themes";
import { withThemeChoice } from "../../src/logic/settings";
import { listedSections, notUsedLine, sectionPresence, swatchesOf, type Section, type SectionPresence, type ServerSections } from "../../src/logic/settingspage";
import { loadThemes, themeChoiceOf } from "../../src/logic/theme";

describe("withThemeChoice", () => {
  test("sets one appearance, keeps the other one and every other key", () => {
    const before = JSON.stringify({ askedService: true, extra: [1], theme: { light: "paper", dark: "dark", more: "x" } });
    const after = withThemeChoice(before, "dark", "nord");
    expect(JSON.parse(after)).toEqual({ askedService: true, extra: [1], theme: { light: "paper", dark: "nord", more: "x" } });
    expect(themeChoiceOf(after)).toEqual({ light: "paper", dark: "nord" });
  });

  test("starts from nothing, from broken text and from a theme that is not an object", () => {
    expect(JSON.parse(withThemeChoice(undefined, "light", "paper"))).toEqual({ theme: { light: "paper" } });
    expect(JSON.parse(withThemeChoice("{broken", "light", "paper"))).toEqual({ theme: { light: "paper" } });
    expect(JSON.parse(withThemeChoice('{"theme":"x","a":1}', "dark", "nord"))).toEqual({ a: 1, theme: { dark: "nord" } });
  });
});

describe("swatchesOf", () => {
  test("one swatch per theme in order, each in its own theme's colours", () => {
    const set = loadThemes(
      builtInThemes(),
      new Map([["dawn.tokens", JSON.stringify({ $extensions: { "io.operad.desktop": { extends: "light" } }, color: { sheet: { $value: "#FFFDF8" } } })]]),
    );
    const swatches = swatchesOf(set.themes);
    expect(swatches.map((swatch) => swatch.id)).toEqual(["light", "dark", "paper", "paper-dark", "dawn"]);
    expect(swatches.map((swatch) => swatch.name)).toEqual(["Light", "Dark", "Paper", "Paper dark", "dawn"]);
    expect(swatches[0]?.sheet).toBe("#f9f9fbff");
    expect(swatches[4]?.sheet).toBe("#fffdf8ff");
    expect(swatches[1]?.sheet).not.toBe(swatches[0]?.sheet);
  });
});

describe("notUsedLine", () => {
  test("drops the file name and keeps the reason", () => {
    expect(notUsedLine("dim.tokens: weak on ground is 2.10:1, below 4.5:1")).toBe("Not used: weak on ground is 2.10:1, below 4.5:1");
    expect(notUsedLine("x.tokens: there is no such theme")).toBe("Not used: there is no such theme");
  });
});

describe("the swatches against the boards", () => {
  // The Settings board draws one swatch for each built-in theme: its sheet, its ink bar and its accent bar.
  const board = readFileSync(join(import.meta.dir, "..", "..", "design", "boards", "Settings.dc.html"), "utf8");
  const drawn = [...board.matchAll(/<span style="width:100%;height:52px;border-radius:8px;background:(#[0-9A-Fa-f]{6});[^>]*><span style="[^"]*background:(#[0-9A-Fa-f]{6})"><\/span><span style="[^"]*background:(#[0-9A-Fa-f]{6})"><\/span><\/span>([^<]*)</g)].map((match) => ({
    sheet: `${(match[1] ?? "").toLowerCase()}ff`,
    ink: `${(match[2] ?? "").toLowerCase()}ff`,
    accent: `${(match[3] ?? "").toLowerCase()}ff`,
    name: match[4] ?? "",
  }));

  test("each of the four built-in swatches has the board's sheet, ink and accent (the theme's step colour)", () => {
    const swatches = swatchesOf(loadThemes(builtInThemes(), new Map()).themes);
    expect(swatches.map((swatch) => swatch.name)).toEqual(["Light", "Dark", "Paper", "Paper dark"]);
    for (const swatch of swatches) {
      const same = drawn.find((item) => item.name === swatch.name);
      expect(same, swatch.name).toBeDefined();
      expect([swatch.sheet, swatch.ink, swatch.step], swatch.name).toEqual([same?.sheet ?? "", same?.ink ?? "", same?.accent ?? ""]);
    }
  });
});

test("Editor is listed last, and only where a folder can be opened (a Mac)", () => {
  expect(listedSections(true, true, true, true, true, true).at(-1)).toBe("editor");
  expect(listedSections(true, true, true, true, true)).not.toContain("editor");
});

test("whether a section is there, for a link and for the page: there, absent, or not known until the server answers", () => {
  const mac = { notifications: true, appIcon: true, editor: true };
  const other = { notifications: false, appIcon: false, editor: false };
  const untold: ServerSections = { tailnet: undefined, agents: undefined, nodes: undefined };
  const has: ServerSections = { tailnet: true, agents: true, nodes: true };
  const not: ServerSections = { tailnet: false, agents: false, nodes: false };
  const rows: readonly (readonly [Section, ServerSections, typeof mac, SectionPresence])[] = [
    ["agents", untold, mac, "unknown"],
    ["agents", has, mac, "there"],
    ["agents", not, mac, "absent"],
    ["tailnet", untold, mac, "unknown"],
    ["tailnet", has, mac, "there"],
    ["tailnet", not, mac, "absent"],
    ["nodes", untold, mac, "unknown"],
    ["nodes", has, mac, "there"],
    ["nodes", not, mac, "absent"],
    // One section's answer says nothing of another's.
    ["agents", { ...untold, tailnet: false }, mac, "unknown"],
    // What the app knows itself is never unknown.
    ["theme", untold, other, "there"],
    ["editor", untold, mac, "there"],
    ["editor", has, other, "absent"],
    ["appIcon", untold, other, "absent"],
    ["notifications", untold, other, "absent"],
  ];
  for (const [section, server, app, presence] of rows) expect([section, server, sectionPresence(section, server, app)]).toEqual([section, server, presence]);
});
