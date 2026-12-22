import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { builtInThemes } from "../../src/logic/builtin-themes";
import {
  BUILT_IN_IDS,
  COLOR_PATTERN,
  COLOR_TOKENS,
  CONTRAST_PAIRS,
  GROUPS,
  SHADOW_PATTERN,
  TERMINAL_ANSI,
  contrastRatio,
  hexOf,
  loadThemes,
  nshTokens,
  pairRatio,
  parseColor,
  parseThemeFile,
  terminalPalette,
  themeChoiceOf,
  themeFor,
  type Group,
  type ThemeSet,
} from "../../src/logic/theme";

const DESKTOP = join(import.meta.dir, "..", "..");
const read = (path: string): unknown => JSON.parse(readFileSync(join(DESKTOP, path), "utf8"));
const builtIns = builtInThemes();
const only = (files: Record<string, string>) => loadThemes(builtIns, new Map(Object.entries(files)));
const file = (body: Record<string, unknown>): string => JSON.stringify(body);

interface DesignTokens {
  readonly color: { readonly tokens: readonly { readonly name: string; readonly value: Record<string, string>; readonly usage: string }[] };
  readonly shadow: { readonly tokens: readonly { readonly name: string; readonly value: Record<string, string>; readonly usage: string }[] };
  readonly radius: { readonly tokens: readonly { readonly name: string; readonly value: string; readonly usage: string }[] };
  readonly type: { readonly groups: readonly { readonly styles: readonly { readonly name: string; readonly fontSize: string; readonly usage: string }[] }[] };
}

describe("built-in themes", () => {
  test("hold the design system's colors and usages, in the DTCG format", () => {
    const design = read("design/system/tokens.json") as DesignTokens;
    expect(design.color.tokens.map((token) => token.name)).toEqual([...COLOR_TOKENS]);
    for (const id of BUILT_IN_IDS) {
      const theme = read(`themes/${id}.tokens.json`) as { color: Record<string, { $value: string; $description: string }> };
      for (const token of design.color.tokens) {
        const designed = token.value[id] ?? "";
        const ours = theme.color[token.name];
        expect(ours?.$description).toBe(token.usage);
        if (designed.startsWith("{")) expect(ours?.$value).toBe(`{color.${designed.slice(1)}`);
        else if (designed.startsWith("rgba")) {
          const [r, g, b, a] = (designed.match(/[\d.]+/g) ?? []).map(Number);
          expect(hexOf(ours?.$value ?? "")).toBe(hexOf(`#${[r, g, b, Math.round((a ?? 0) * 255)].map((n) => (n ?? 0).toString(16).padStart(2, "0")).join("")}`));
        } else expect(ours?.$value).toBe(designed);
      }
    }
  });

  test("load, and every contrast pair passes in all four", () => {
    const set = only({});
    expect(set.refused).toEqual([]);
    expect([...set.themes.keys()]).toEqual([...BUILT_IN_IDS]);
    for (const theme of set.themes.values()) {
      for (const pair of CONTRAST_PAIRS) {
        const ratio = pairRatio(theme, pair);
        if (ratio < pair.min) throw new Error(`${theme.id}: ${pair.text} on ${pair.on} is ${ratio.toFixed(2)}, below ${pair.min}`);
      }
    }
  });

  test("paper themes set titles, questions and chat text in Newsreader one size larger, and Chinese falls back to the system font in every theme", () => {
    const { themes } = only({});
    const paper = themes.get("paper");
    const light = themes.get("light");
    expect(paper?.font.read).toBe("Newsreader, 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', sans-serif");
    expect(paper?.size["reading-line"]).toBe(28);
    expect(light?.font.read.startsWith("Geist")).toBe(true);
    expect([paper?.size.title, paper?.size.question, paper?.size.reading]).toEqual([27, 18, 17]);
    expect([light?.size.title, light?.size.question, light?.size.reading]).toEqual([26, 16, 15]);
    expect(themes.get("paper-dark")?.name).toBe("Paper dark");
    for (const id of BUILT_IN_IDS) {
      const theme = themes.get(id);
      expect(theme?.font.read).toContain("'PingFang SC'");
      expect(theme?.font.read).toContain("'Microsoft YaHei'");
      expect(theme?.font.read).not.toContain("Songti");
      expect(theme?.font.sans).toContain("'Microsoft YaHei'");
      expect(theme?.font.mono).toContain("'Microsoft YaHei'");
    }
  });
});

describe("the raised look's tokens", () => {
  // The values the owner chose on 2026-12-20 ("a border, almost no shadow", the fourth way of the board DarkShadows).
  const BOARD = {
    light: {
      lift: "#FFFFFF", menu: "#FFFFFF", well: "#EFEFF3", prish: "inset 0 1px 0 rgba(255,255,255,.16),0 1px 2px rgba(0,0,0,.22)",
      liftsh: "0 0 0 1px rgba(20,20,30,.13),0 1px 2px rgba(20,20,30,.04)",
      card: "0 0 0 1px rgba(20,20,30,.10),0 1px 2px rgba(20,20,30,.05)",
      soft: "0 0 0 1px rgba(20,20,30,.10),0 1px 3px rgba(20,20,30,.05)",
      pop: "0 0 0 1px rgba(20,20,30,.08),0 8px 24px rgba(20,20,30,.10)",
    },
    dark: {
      lift: "#212126", menu: "#27272D", well: "#111114", prish: "inset 0 1px 0 rgba(255,255,255,.5),0 1px 2px rgba(0,0,0,.4)",
      liftsh: "0 0 0 1px rgba(255,255,255,.14)",
      card: "0 0 0 1px rgba(255,255,255,.07),0 1px 3px rgba(0,0,0,.25)",
      soft: "0 0 0 1px rgba(255,255,255,.10),0 1px 3px rgba(0,0,0,.25)",
      pop: "0 0 0 1px rgba(255,255,255,.12),0 8px 24px rgba(0,0,0,.30)",
    },
    paper: {
      lift: "#FFFDF9", menu: "#FFFDF9", well: "#F3ECE0", prish: "inset 0 1px 0 rgba(255,255,255,.18),0 1px 2px rgba(60,30,10,.25)",
      liftsh: "0 0 0 1px rgba(60,40,20,.13),0 1px 2px rgba(60,40,20,.04)",
      card: "0 0 0 1px rgba(60,40,20,.10),0 1px 2px rgba(60,40,20,.05)",
      soft: "0 0 0 1px rgba(60,40,20,.10),0 1px 3px rgba(60,40,20,.05)",
      pop: "0 0 0 1px rgba(60,40,20,.08),0 8px 24px rgba(60,40,20,.10)",
    },
    "paper-dark": {
      lift: "#28231D", menu: "#2F2922", well: "#15110E", prish: "inset 0 1px 0 rgba(255,255,255,.22),0 1px 2px rgba(0,0,0,.4)",
      liftsh: "0 0 0 1px rgba(255,240,220,.14)",
      card: "0 0 0 1px rgba(255,240,220,.07),0 1px 3px rgba(0,0,0,.25)",
      soft: "0 0 0 1px rgba(255,240,220,.10),0 1px 3px rgba(0,0,0,.25)",
      pop: "0 0 0 1px rgba(255,240,220,.12),0 8px 24px rgba(0,0,0,.30)",
    },
  } as const;

  test("every theme has lift, menu, well, all shadows and the 20 radius, with the owner's values", () => {
    const { themes } = only({});
    for (const id of BUILT_IN_IDS) {
      const theme = themes.get(id);
      expect(theme?.surface).toEqual({ lift: BOARD[id].lift, well: BOARD[id].well, menu: BOARD[id].menu });
      expect([theme?.color.lift, theme?.color.menu, theme?.color.well]).toEqual([BOARD[id].lift, BOARD[id].menu, BOARD[id].well]);
      expect(theme?.shadow).toEqual({ lift: BOARD[id].liftsh, pri: BOARD[id].prish, soft: BOARD[id].soft, pop: BOARD[id].pop, card: BOARD[id].card });
      expect(theme?.radius["20"]).toBe(20);
      expect([theme?.radius["12"], theme?.radius["16"]]).toEqual([12, 16]);
    }
  });

  test("a theme file that has no menu or card token takes the lift surface and the lift shadow for them", () => {
    const lacking = (extra: Record<string, unknown>): ThemeSet => {
      const base = JSON.parse(readFileSync(join(DESKTOP, "themes", "dark.tokens.json"), "utf8")) as Record<string, Record<string, unknown>>;
      delete base.color?.menu;
      delete base.surface?.menu;
      delete base.shadow?.card;
      return only({ "plain.tokens": JSON.stringify({ ...base, ...extra }) });
    };
    const plain = lacking({}).themes.get("plain");
    expect(plain?.color.menu).toBe("#212126");
    expect(plain?.surface.menu).toBe("#212126");
    expect(plain?.shadow.card).toBe(BOARD.dark.liftsh);
    // A file that gives its own lift and no menu has the menu follow it.
    const { menu: _menu, ...colors } = (JSON.parse(readFileSync(join(DESKTOP, "themes", "dark.tokens.json"), "utf8")) as { color: Record<string, unknown> }).color;
    const own = lacking({ color: { ...colors, lift: { $value: "#303036" } } });
    expect([own.themes.get("plain")?.color.menu, own.themes.get("plain")?.surface.menu]).toEqual(["#303036", "#303036"]);
    // A built-in theme the file extends gives the menu and card it has.
    const extended = only({ "ext.tokens": file({ $extensions: { "io.operad.desktop": { extends: "dark" } } }) }).themes.get("ext");
    expect([extended?.surface.menu, extended?.shadow.card]).toEqual([BOARD.dark.menu, BOARD.dark.card]);
  });

  test("the shadows, radii and titles equal the design system's", () => {
    const design = read("design/system/tokens.json") as DesignTokens;
    const shadows = new Map(design.shadow.tokens.map((token) => [token.name, token]));
    const radii = new Map(design.radius.tokens.map((token) => [token.name, token]));
    const styles = new Map(design.type.groups.flatMap((group) => group.styles).map((style) => [style.name, style]));
    for (const id of BUILT_IN_IDS) {
      const theme = only({}).themes.get(id);
      const raw = read(`themes/${id}.tokens.json`) as {
        shadow: Record<string, { $value: string; $description: string }>;
        radius: Record<string, { $value: { value: number; unit: string }; $description: string }>;
        size: Record<string, { $value: { value: number; unit: string }; $description: string }>;
      };
      for (const [app, designed] of [["lift", "lift-shadow"], ["pri", "pri-shadow"], ["soft", "soft-shadow"], ["pop", "pop"], ["card", "card-shadow"]] as const) {
        const token = shadows.get(designed);
        if (token === undefined) throw new Error(`no ${designed}`);
        const value = token.value[id];
        if (value === undefined) throw new Error(`no ${designed} value in ${id}`);
        expect(raw.shadow[app]).toEqual({ $value: value, $description: token.usage });
        expect(theme?.shadow[app]).toBe(value);
      }
      for (const key of ["12", "16", "20", "pill"] as const) {
        const token = radii.get(`radius-${key}`);
        if (token === undefined) throw new Error(`no radius-${key}`);
        const value = Number.parseFloat(token.value);
        expect(raw.radius[key]).toEqual({ $value: { value, unit: "px" }, $description: token.usage });
        expect(theme?.radius[key]).toBe(value);
      }
      const style = styles.get(id.startsWith("paper") ? "title-paper" : "title");
      if (style === undefined) throw new Error(`no title style for ${id}`);
      const title = Number.parseFloat(style.fontSize);
      expect(raw.size.title).toEqual({ $value: { value: title, unit: "px" }, $description: style.usage });
      expect(theme?.size.title).toBe(title);
    }
  });

  test("a theme that extends one gives only what it changes; one that extends nothing and lacks a shadow is refused", () => {
    const set = only({
      "own.tokens": file({ $extensions: { "io.operad.desktop": { extends: "light" } }, shadow: { lift: { $value: "0 1px 2px #00000033" } } }),
      "bare.tokens": file({ shadow: { lift: { $value: "0 1px 2px #00000033" } } }),
    });
    expect(set.themes.get("own")?.shadow.lift).toBe("0 1px 2px #00000033");
    expect(set.themes.get("own")?.shadow.pri).toBe(BOARD.light.prish);
    expect(set.themes.has("bare")).toBe(false);
    expect(set.refused.join("\n")).toContain("bare.tokens");
  });

  for (const [what, value] of [
    ["words", "a soft shadow"],
    ["a layer without a color", "0 1px 2px"],
    ["a trailing comma", "0 1px 2px #000000, "],
    ["a number", 3],
  ] as const) {
    test(`a shadow of ${what} is refused with one line`, () => {
      const set = only({ "x.tokens": file({ $extensions: { "io.operad.desktop": { extends: "light" } }, shadow: { pri: { $value: value } } }) });
      expect(set.themes.has("x")).toBe(false);
      expect(set.refused).toHaveLength(1);
      expect(set.refused[0]).toContain("shadow.pri");
    });
  }

  test("a color of surface is checked like any color", () => {
    const set = only({ "x.tokens": file({ $extensions: { "io.operad.desktop": { extends: "light" } }, surface: { well: { $value: "grey" } } }) });
    expect(set.refused[0]).toContain("surface.well");
  });

  test("nsh gets lift and well as colors and the shadows as shadow-lift and shadow-pri", () => {
    const dark = only({}).themes.get("dark");
    if (dark === undefined) throw new Error("no dark");
    const tokens = nshTokens(dark);
    expect([tokens.lift, tokens.menu, tokens.well]).toEqual(["#212126ff", "#27272dff", "#111114ff"]);
    expect([tokens["shadow-lift"], tokens["shadow-pri"], tokens["shadow-card"]]).toEqual([BOARD.dark.liftsh, BOARD.dark.prish, BOARD.dark.card]);
    expect(tokens["shadow-pop"]).toBe((only({}).themes.get("dark")?.shadow.pop) ?? "");
    expect(tokens["radius-20"]).toBe("20px");
    expect(tokens["radius-pill"]).toBe("999px");
  });
});

describe("the schema", () => {
  const schema = read("theme.schema.json") as {
    $defs: { color: { pattern: string }; shadow: { pattern: string } };
    properties: Record<string, { properties?: Record<string, unknown> }>;
  };
  test("checks colors with the same pattern as the app", () => {
    expect(schema.$defs.color.pattern).toBe(COLOR_PATTERN);
  });
  test("checks shadows with the same pattern as the app", () => {
    expect(schema.$defs.shadow.pattern).toBe(SHADOW_PATTERN);
  });
  test("names exactly the contract's tokens", () => {
    for (const group of Object.keys(GROUPS) as Group[]) {
      const names = Object.keys(schema.properties[group]?.properties ?? {}).filter((name) => !name.startsWith("$"));
      expect(names).toEqual([...GROUPS[group].names]);
    }
  });
});

describe("the contrast table", () => {
  test("holds every pair the design's usages name", () => {
    const design = read("design/system/tokens.json") as DesignTokens;
    const has = (text: string, on: string): boolean => CONTRAST_PAIRS.some((pair) => pair.text === text && pair.on === on);
    const list = (words: string): string[] => words.split(/,\s*|\s+and\s+/).map((word) => word.trim());
    for (const token of design.color.tokens) {
      const hosts = /Hosts ([a-z, ]+) text/.exec(token.usage)?.[1];
      for (const text of hosts === undefined ? [] : list(hosts)) expect(`${text} on ${token.name}: ${has(text, token.name)}`).toBe(`${text} on ${token.name}: true`);
      const reads = /Reads (?:as text )?on ([a-z, ]+)/.exec(token.usage)?.[1];
      for (const on of reads === undefined ? [] : list(reads)) expect(`${token.name} on ${on}: ${has(token.name, on)}`).toBe(`${token.name} on ${on}: true`);
    }
    expect(CONTRAST_PAIRS.filter((pair) => pair.min === 3)).toEqual([
      { text: "step", on: "ground", min: 3 },
      { text: "step", on: "sheet", min: 3 },
      { text: "past", on: "ground", min: 3 },
      { text: "past", on: "sheet", min: 3 },
      { text: "past", on: "fill", min: 3 },
      { text: "past", on: "lift", min: 3 },
      { text: "past", on: "well", min: 3 },
    ]);
    expect(CONTRAST_PAIRS.filter((pair) => pair.min !== 3).every((pair) => pair.min === 4.5)).toBe(true);
  });

  test("computes the WCAG 2.x ratio", () => {
    const white = parseColor("#fff");
    const black = parseColor("#000000");
    if (white === undefined || black === undefined) throw new Error("unread");
    expect(contrastRatio(white, black)).toBeCloseTo(21, 5);
    const grey = parseColor("#777777");
    if (grey === undefined) throw new Error("unread");
    expect(contrastRatio(white, grey)).toBeCloseTo(4.48, 2);
  });

  test("reads oklch() colors", () => {
    expect(hexOf("oklch(1 0 0)")).toBe("#ffffffff");
    expect(hexOf("oklch(0% 0 0)")).toBe("#000000ff");
    expect(hexOf("oklch(62.8% 0.2577 29.23deg / 50%)")).toBe("#ff000080");
  });
});

describe("a person's theme", () => {
  test("extends a built-in theme and overrides some tokens; an alias follows the override", () => {
    const set = only({
      "dusk.tokens": file({
        $extensions: { "io.operad.desktop": { name: "Dusk", extends: "dark" } },
        color: { now: { $value: "oklch(80% 0.1 250)" } },
      }),
    });
    expect(set.refused).toEqual([]);
    const dusk = set.themes.get("dusk");
    expect(dusk?.name).toBe("Dusk");
    expect(dusk?.color.ground).toBe("#09090B");
    expect(dusk?.color.now).toBe("oklch(80% 0.1 250)");
    expect(dusk?.color["syn-k"]).toBe("oklch(80% 0.1 250)");
  });

  test("extends a built-in theme without naming lift or well and gets them from it", () => {
    const set = only({
      "mine.tokens": file({ $extensions: { "io.operad.desktop": { extends: "light" } }, color: { now: { $value: "#35569E" } } }),
      "raised.tokens": file({ $extensions: { "io.operad.desktop": { extends: "light" } }, color: { lift: { $value: "#FAFAFA" } } }),
    });
    expect(set.refused).toEqual([]);
    expect(set.themes.get("mine")?.color.lift).toBe("#FFFFFF");
    expect(set.themes.get("mine")?.color.well).toBe("#EFEFF3");
    expect(set.themes.get("raised")?.color.lift).toBe("#FAFAFA");
    expect(set.themes.get("raised")?.surface.lift).toBe("#FAFAFA");
  });

  test("with a built-in theme's name overrides that theme", () => {
    const set = only({ "light.tokens": file({ color: { ink: { $value: "#000000" } } }) });
    expect(set.themes.get("light")?.color.ink).toBe("#000000");
    expect(set.themes.get("light")?.color.sheet).toBe("#F9F9FB");
  });

  test("files not named <id>.tokens are not read: the old app's themes stay apart", () => {
    const set = only({ "theme.schema.json": "{}", "old.json": file({ id: "old", title: "Old" }) });
    expect(set.refused).toEqual([]);
    expect(set.themes.size).toBe(4);
  });

  const refusals: [string, string, string][] = [
    ["not JSON", "{", "bad.tokens: it is not JSON"],
    ["a bad color", file({ $extensions: { "io.operad.desktop": { extends: "light" } }, color: { ink: { $value: "#12" } } }), 'bad.tokens: color.ink: "#12" is not a color'],
    ["rgb()", file({ $extensions: { "io.operad.desktop": { extends: "light" } }, color: { ink: { $value: "rgb(0,0,0)" } } }), 'bad.tokens: color.ink: "rgb(0,0,0)" is not a color'],
    ["an unknown token", file({ color: { brand: { $value: "#000" } } }), "bad.tokens: color.brand is not a token of the theme"],
    ["an unknown group", file({ colour: {} }), "bad.tokens: colour is not a group of the theme"],
    ["a wrong $type", file({ color: { $type: "dimension" } }), "bad.tokens: color.$type is not color"],
    ["no $value", file({ color: { ink: { value: "#000" } } }), "bad.tokens: color.ink has no $value"],
    ["a bad size", file({ size: { title: { $value: "2em" } } }), 'bad.tokens: size.title: "2em" is not a dimension'],
    ["an unknown base", file({ $extensions: { "io.operad.desktop": { extends: "solar" } } }), 'bad.tokens: extends "solar" is not light, dark, paper, paper-dark'],
    ["missing tokens without a base", file({ color: { ink: { $value: "#000" } } }), "bad.tokens: color.ground is missing"],
    [
      "an alias loop",
      file({ $extensions: { "io.operad.desktop": { extends: "light" } }, color: { now: { $value: "{color.syn-k}" } } }),
      "bad.tokens: color.now → color.syn-k → color.now is a loop",
    ],
    [
      "an alias to nothing",
      file({ $extensions: { "io.operad.desktop": { extends: "light" } }, color: { ink: { $value: "{color.brand}" } } }),
      "bad.tokens: color.ink: {color.brand} names no token",
    ],
    [
      "a failing contrast pair",
      file({ $extensions: { "io.operad.desktop": { extends: "light" } }, color: { weak: { $value: "#A0A0A8" } } }),
      "bad.tokens: weak on ground is 2.10:1, below 4.5:1",
    ],
    [
      "a faint step",
      file({ $extensions: { "io.operad.desktop": { extends: "light" } }, color: { step: { $value: "#C0C8E0" } } }),
      "bad.tokens: step on ground is 1.35:1, below 3:1",
    ],
  ];
  for (const [what, text, line] of refusals) {
    test(`is refused with one line for ${what}`, () => {
      const set = only({ "bad.tokens": text });
      expect(set.refused).toEqual([line]);
      expect(set.themes.has("bad")).toBe(false);
    });
  }

  test("refused under a built-in name leaves the built-in theme", () => {
    const set = only({ "dark.tokens": file({ color: { ink: { $value: "#1C1C21" } } }) });
    expect(set.refused).toEqual(["dark.tokens: ink on ground is 1.17:1, below 4.5:1"]);
    expect(set.themes.get("dark")?.color.ink).toBe("#EDEDF0");
  });
});

describe("the light and dark choice", () => {
  test("defaults to light and dark, and reads desktop.json's theme", () => {
    expect(themeChoiceOf(undefined)).toEqual({ light: "light", dark: "dark" });
    expect(themeChoiceOf("not json")).toEqual({ light: "light", dark: "dark" });
    expect(themeChoiceOf(JSON.stringify({ address: "x", theme: { light: "paper" } }))).toEqual({ light: "paper", dark: "dark" });
    expect(themeChoiceOf(JSON.stringify({ theme: { light: "paper", dark: "paper-dark" } }))).toEqual({ light: "paper", dark: "paper-dark" });
  });

  test("follows the system's appearance", () => {
    const set = only({});
    const choice = { light: "paper", dark: "paper-dark" };
    expect(themeFor("light", choice, set).theme.id).toBe("paper");
    expect(themeFor("dark", choice, set).theme.id).toBe("paper-dark");
  });

  test("keeps the built-in theme, with the reason, when the chosen one is refused or missing", () => {
    const set = only({ "dusk.tokens": "{" });
    const choice = { light: "nope", dark: "dusk" };
    expect(themeFor("dark", choice, set)).toEqual({ theme: set.themes.get("dark") as never, problem: "dusk.tokens: it is not JSON" });
    expect(themeFor("light", choice, set)).toEqual({ theme: set.themes.get("light") as never, problem: "nope.tokens: there is no such theme" });
  });
});

describe("nsh's tokens", () => {
  test("name every color, font and size, and shadcn's tokens", () => {
    const light = only({}).themes.get("light");
    if (light === undefined) throw new Error("no light");
    const tokens = nshTokens(light);
    expect(tokens.ground).toBe("#e7e7ecff");
    expect(tokens.background).toBe("#e7e7ecff");
    expect(tokens["primary-foreground"]).toBe("#ffffffff");
    expect(tokens["font-read"]).toBe(light.font.sans);
    expect(tokens["size-sidebar"]).toBe("196px");
    expect(tokens["radius-14"]).toBe("14px");
    expect(terminalPalette(light)).toEqual({
      foreground: "#1a1a1eff",
      background: "#f9f9fbff",
      ansi: TERMINAL_ANSI.light.map((c) => hexOf(c)),
    });
  });

  test("terminalPalette gives each theme its 16 ANSI colors, each >= 4.5:1 on sheet", () => {
    const set = only({
      "dusk.tokens": file({ $extensions: { "io.operad.desktop": { extends: "paper-dark" } } }),
    });
    for (const id of BUILT_IN_IDS) {
      const theme = set.themes.get(id);
      if (theme === undefined) throw new Error(`missing ${id}`);
      const palette = terminalPalette(theme);
      expect(palette.ansi.length).toBe(16);
      expect(palette.ansi).toEqual(TERMINAL_ANSI[id].map((c) => hexOf(c)));
      const sheet = parseColor(theme.color.sheet);
      if (sheet === undefined) throw new Error("bad sheet");
      for (const color of palette.ansi) {
        const parsed = parseColor(color);
        if (parsed === undefined) throw new Error(`bad ansi ${color}`);
        expect(contrastRatio(parsed, sheet)).toBeGreaterThanOrEqual(4.5);
      }
    }
    const dusk = set.themes.get("dusk");
    if (dusk === undefined) throw new Error("missing dusk");
    expect(terminalPalette(dusk).ansi).toEqual(TERMINAL_ANSI["paper-dark"].map((c) => hexOf(c)));
  });

  for (const folder of ["app", "chat-check"]) {
    test(`${folder}/nsh.json's theme is the built-in light and dark themes`, () => {
      const set = only({});
      const nsh = read(`${folder}/nsh.json`) as { theme: { cssVars: { light: unknown; dark: unknown } } };
      const light = set.themes.get("light");
      const dark = set.themes.get("dark");
      if (light === undefined || dark === undefined) throw new Error("missing");
      expect(nsh.theme.cssVars.light).toEqual(nshTokens(light));
      expect(nsh.theme.cssVars.dark).toEqual(nshTokens(dark));
    });
  }
});
