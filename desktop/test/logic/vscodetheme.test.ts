import { describe, expect, test } from "bun:test";
import { builtInThemes } from "../../src/logic/builtin-themes";
import { CONTRAST_PAIRS, loadThemes, pairRatio, parseColor, type ResolvedTheme } from "../../src/logic/theme";
import { convertVsCodeTheme, parseJsonc, VSCODE_MARK } from "../../src/logic/vscodetheme";

const builtIns = builtInThemes();
const bases = loadThemes(builtIns, new Map()).themes;

/** The converted file as the loader reads it, with its resolved theme or its refusal. */
function loaded(value: unknown, id = "probe") {
  const converted = convertVsCodeTheme(value, id, bases);
  if (!converted.ok) return { converted } as const;
  const set = loadThemes(builtIns, new Map([[`${id}.tokens`, converted.value.text]]));
  return { converted, set, theme: set.themes.get(id) } as const;
}

/** A small light theme written for these tests. */
const LIGHT = {
  name: "Small Light",
  type: "light",
  colors: {
    "editor.background": "#FBF7EE",
    "editor.foreground": "#2B2B33",
    "sideBar.background": "#EEE7D6",
    "textLink.foreground": "#1F5FBF",
    "descriptionForeground": "#A0A0A0",
    "button.background": "#1F5FBF",
    "button.foreground": "#FFFFFF",
  },
  tokenColors: [
    { scope: ["comment"], settings: { foreground: "#555566" } },
    { scope: ["keyword"], settings: { foreground: "#7B1FA2" } },
    { scope: ["string"], settings: { foreground: "#0A7A3C" } },
    { scope: "keyword.control, storage", settings: { foreground: "#8A2BE2" } },
  ],
};

/** A small dark theme written for these tests. */
const DARK = {
  name: "Small Dark",
  type: "dark",
  colors: {
    "editor.background": "#14181F",
    "editor.foreground": "#D5DBE6",
    "sideBar.background": "#0E1117",
    "descriptionForeground": "#4A5260",
    "focusBorder": "#6AA0FF",
  },
};

describe("parseJsonc", () => {
  test("reads comments and trailing commas, keeps comment marks inside strings, and drops a byte order mark", () => {
    const text = `\uFEFF// a theme
{
  /* the colors */
  "a": "http://not-a-comment", // after
  "b": [1, 2,],
  "c": { "d": "/* kept */", },
}`;
    expect(parseJsonc(text)).toEqual({ a: "http://not-a-comment", b: [1, 2], c: { d: "/* kept */" } });
  });

  test("an escaped quote does not end a string, and text that is not JSON throws", () => {
    expect(parseJsonc(String.raw`{"a": "say \"hi\" // not a comment"}`)).toEqual({ a: 'say "hi" // not a comment' });
    expect(() => parseJsonc("{nope")).toThrow();
  });
});

describe("convertVsCodeTheme", () => {
  test("a light file is laid over the nearer of the two light built-in themes, and a dark one over the nearer dark", () => {
    expect(loaded(LIGHT).converted).toMatchObject({ ok: true, value: { base: "paper" } });
    expect(loaded({ ...LIGHT, colors: { ...LIGHT.colors, "editor.background": "#FFFFFF" } }).converted).toMatchObject({ ok: true, value: { base: "light" } });
    expect(loaded(DARK).converted).toMatchObject({ ok: true, value: { base: "dark" } });
    expect(loaded({ ...DARK, colors: { ...DARK.colors, "editor.background": "#241E19" } }).converted).toMatchObject({ ok: true, value: { base: "paper-dark" } });
  });

  test("the file's type says light or dark, and without one its background does; the high-contrast types count as their kind", () => {
    const colors = { "editor.foreground": "#888888" };
    const base = (value: unknown): unknown => {
      const converted = convertVsCodeTheme(value, "x", bases);
      return converted.ok ? converted.value.base : converted.reason;
    };
    // A dark background with the type light: the type wins.
    expect(base({ type: "light", colors: { ...colors, "editor.background": "#101010" } })).toMatch(/light|paper/);
    expect(base({ colors: { ...colors, "editor.background": "#101010" } })).toMatch(/dark/);
    expect(base({ colors: { ...colors, "editor.background": "#F4F4F4" } })).toMatch(/light|paper/);
    expect(base({ type: "hc", colors })).toMatch(/dark/);
    expect(base({ type: "hc-black", colors })).toMatch(/dark/);
    expect(base({ type: "hc-light", colors })).toMatch(/light|paper/);
    expect(base({ colors })).toBe("color.sheet is missing");
  });

  test("a value that is not a theme, has no colors or none this app uses is refused with a line", () => {
    const reason = (value: unknown): string | undefined => {
      const converted = convertVsCodeTheme(value, "x", bases);
      return converted.ok ? undefined : converted.reason;
    };
    expect(reason(null)).toBe("it is not a JSON object");
    expect(reason([1])).toBe("it is not a JSON object");
    // No `colors` is an empty set of them: with no mapped token there is still nothing to use.
    expect(reason({ type: "dark" })).toBe("color.sheet is missing");
    expect(reason({ type: "dark", colors: [] })).toBe("colors is not an object");
    expect(reason({ type: "dark", colors: { "some.unknown.key": "#FFFFFF" } })).toBe("color.sheet is missing");
    // A colour that is not a hex colour is not a colour here.
    expect(reason({ type: "dark", colors: { "editor.background": "red", "editor.foreground": 3 } })).toBe("color.sheet is missing");
    // A theme that only includes another file has nothing of its own: nothing is read from the path.
    expect(reason({ type: "dark", include: "./other.json", colors: {} })).toBe("color.sheet is missing");
  });

  test("a VS Code theme with no colors but with type and tokenColors is read, with colors taken as empty", () => {
    const result = loaded({
      name: "Tokens Only",
      type: "dark",
      tokenColors: [
        { scope: ["keyword"], settings: { foreground: "#C792EA" } },
        { scope: ["string"], settings: { foreground: "#C3E88D" } },
        { scope: ["comment"], settings: { foreground: "#9AA5B1" } },
      ],
    });
    expect(result.converted).toMatchObject({ ok: true, value: { base: "dark" } });
    expect(result.theme).toBeDefined();
    expect(result.theme?.color.sheet).toBe(bases.get("dark")?.color.sheet.toLowerCase());
    expect(result.theme?.color["syn-k"]).toBe("#c792ea");
    expect(result.theme?.color["syn-s"]).toBe("#c3e88d");
    expect(result.theme?.color["syn-c"]).toBe("#9aa5b1");
  });

  test("without a type and editor background, the scheme looks at window.background and then sideBar.background", () => {
    const base = (colors: Record<string, string>): unknown => {
      const converted = convertVsCodeTheme({ colors }, "x", bases);
      return converted.ok ? converted.value.base : converted.reason;
    };
    expect(base({ "window.background": "#101010", "editor.foreground": "#D8DEE9" })).toMatch(/dark/);
    expect(base({ "window.background": "#F4F4F4", "editor.foreground": "#2B2B33" })).toMatch(/light|paper/);
    expect(base({ "sideBar.background": "#101010", "editor.foreground": "#D8DEE9" })).toMatch(/dark/);
    expect(base({ "sideBar.background": "#F4F4F4", "editor.foreground": "#2B2B33" })).toMatch(/light|paper/);
    // The type wins over the fallback, and window.background comes before sideBar.background.
    expect(base({ "window.background": "#101010", "sideBar.background": "#F4F4F4", "editor.foreground": "#D8DEE9" })).toMatch(/dark/);
  });

  test("the colors the file has are the tokens they stand for, and what it lacks is the base theme's", () => {
    const result = loaded(LIGHT);
    expect(result.theme).toBeDefined();
    const light = result.theme as ResolvedTheme;
    const paper = bases.get("paper") as ResolvedTheme;
    expect(light.color.sheet).toBe("#fbf7ee");
    expect(light.color.ground).toBe("#eee7d6");
    expect(light.color.ink).toBe("#2b2b33");
    expect(light.color.now).toBe("#1f5fbf");
    expect(light.color.step).toBe("#1f5fbf");
    expect(light.color.pri).toBe("#1f5fbf");
    expect(light.color.onpri).toBe("#ffffff");
    // Syntax colors come from the last rule that names the scope or one below it (keyword.control is below keyword).
    expect(light.color["syn-k"]).toBe("#8a2be2");
    expect(light.color["syn-s"]).toBe("#0a7a3c");
    expect(light.color["syn-c"]).toBe("#555566");
    // Not in the file: the nearest built-in theme's, and its fonts, sizes and shadows.
    expect(light.color.hov).toBe(paper.color.hov.toLowerCase());
    expect(light.color["tl-close"]).toBe(paper.color["tl-close"].toLowerCase());
    expect(light.font).toEqual(paper.font);
    expect(light.shadow).toEqual(paper.shadow);
    expect(light.base).toBe("paper");
  });

  test("a text color below its pair is moved until it passes; a color the file gives a ground is never moved", () => {
    const result = loaded(LIGHT);
    const light = result.theme as ResolvedTheme;
    // The file's description colour (#A0A0A0) is too faint on its sheet: it moved, and only toward more contrast.
    expect(light.color.weak).not.toBe("#a0a0a0");
    expect(parseColor(light.color.weak)?.r ?? 1).toBeLessThan(parseColor("#a0a0a0")?.r ?? 0);
    // The grounds are exactly the file's.
    expect(light.color.sheet).toBe("#fbf7ee");
    expect(light.color.ground).toBe("#eee7d6");
    // Every pair passes.
    for (const pair of CONTRAST_PAIRS) expect(pairRatio(light, pair)).toBeGreaterThanOrEqual(pair.min);
    const dark = loaded(DARK).theme as ResolvedTheme;
    expect(dark.color.sheet).toBe("#14181f");
    // A dark file's faint text moves lighter.
    expect(parseColor(dark.color.weak)?.r ?? 0).toBeGreaterThan(parseColor("#4a5260")?.r ?? 1);
    for (const pair of CONTRAST_PAIRS) expect(pairRatio(dark, pair)).toBeGreaterThanOrEqual(pair.min);
  });

  test("a ground with some transparency is drawn over the sheet, as the window draws it", () => {
    const value = { type: "dark", colors: { "editor.background": "#102030", "sideBar.background": "#FFFFFF20", "editor.foreground": "#EEEEEE" } };
    const theme = loaded(value).theme as ResolvedTheme;
    expect(theme.color.sheet).toBe("#102030");
    // White at 32/255 over #102030, 8 bits per channel.
    expect(theme.color.ground).toBe("#2e3c4a");
  });

  test("where no text color can pass on the file's grounds the file is refused with the loader's line, and the grounds are not touched", () => {
    const value = { type: "dark", colors: { "editor.background": "#808080", "sideBar.background": "#000000", "list.hoverBackground": "#FFFFFF" } };
    const result = loaded(value);
    expect(result.converted.ok).toBe(true);
    expect(result.set?.themes.has("probe")).toBe(false);
    expect(result.set?.refused[0]).toMatch(/^probe\.tokens: \w+ on \w+ is \d+\.\d+:1, below \d(\.\d)?:1$/);
    const written = JSON.parse(result.converted.ok ? result.converted.value.text : "{}");
    expect(written.color.sheet.$value).toBe("#808080");
    expect(written.color.ground.$value).toBe("#000000");
    expect(written.color.hov.$value).toBe("#ffffff");
  });

  test("the file is the app's format: marked as converted, extending a built-in theme, with every color written", () => {
    const converted = convertVsCodeTheme(LIGHT, "small-light", bases);
    expect(converted.ok).toBe(true);
    const written = JSON.parse(converted.ok ? converted.value.text : "{}");
    expect(written.$description).toBe(VSCODE_MARK);
    expect(written.$extensions["io.operad.desktop"]).toEqual({ name: "Small Light", extends: "paper" });
    expect(Object.keys(written.color).length).toBe(34);
    expect(written.color.$type).toBe("color");
  });

  test("a name is cleaned and capped, and the id stands in for an empty one", () => {
    const named = (name: unknown): string => {
      const converted = convertVsCodeTheme({ ...DARK, name }, "the-id", bases);
      return converted.ok ? converted.value.name : "refused";
    };
    expect(named("Nord\u202E\n\tNight")).toBe("Nord Night");
    expect(named("x".repeat(100))).toBe("x".repeat(40));
    expect(named("   ")).toBe("the-id");
    expect(named(42)).toBe("the-id");
    expect(named(undefined)).toBe("the-id");
  });

  test("the menu colour is the file's menu.background, else its editor widget's", () => {
    const menu = (colors: Record<string, string>): string | undefined => loaded({ ...DARK, colors: { ...DARK.colors, ...colors } }).theme?.color.menu;
    expect(menu({ "menu.background": "#22262F", "editorWidget.background": "#1B1F27" })).toBe("#22262f");
    expect(menu({ "editorWidget.background": "#1B1F27" })).toBe("#1b1f27");
  });
});
