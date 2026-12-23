import { describe, expect, test } from "bun:test";
import { builtInThemes } from "../../src/logic/builtin-themes";
import { blockFills, diagramStyle, textOn, type DiagramGround, type DiagramStyle } from "../../src/logic/diagramtheme";
import { BUILT_IN_IDS, contrastRatio, loadThemes, over, parseColor, type ResolvedTheme, type Rgba } from "../../src/logic/theme";
import { convertVsCodeTheme } from "../../src/logic/vscodetheme";

const builtIns = builtInThemes();
const bases = loadThemes(builtIns, new Map()).themes;

function themeOf(themes: ReadonlyMap<string, ResolvedTheme>, id: string): ResolvedTheme {
  const theme = themes.get(id);
  if (theme === undefined) throw new Error(`no theme ${id}`);
  return theme;
}

function rgb(text: string): Rgba {
  const color = parseColor(text);
  if (color === undefined) throw new Error(`not a color: ${text}`);
  return color;
}

/** A theme file of the person's, with colors of its own, one of them with alpha. */
const OWN = themeOf(
  loadThemes(
    builtIns,
    new Map([
      [
        "own.tokens",
        JSON.stringify({
          $extensions: { "io.operad.desktop": { extends: "light" } },
          color: {
            sheet: { $value: "#FDF6E3" },
            ink: { $value: "#002B36" },
            fill: { $value: "#EEE8D5" },
            weak: { $value: "#4A5C62" },
            past: { $value: "#6A7A80" },
            now: { $value: "#6C2C91" },
            mid: { $value: "#073642CC" },
            ok: { $value: "#14532D" },
          },
        }),
      ],
    ]),
  ).themes,
  "own",
);

/** A theme whose sheet has alpha of its own. */
const TRANSLUCENT = (() => {
  const loaded = loadThemes(
    builtIns,
    new Map([
      [
        "translucent.tokens",
        JSON.stringify({
          $extensions: { "io.operad.desktop": { extends: "light" } },
          color: { sheet: { $value: "#FDF6E380" } },
        }),
      ],
    ]),
  );
  const theme = loaded.themes.get("translucent");
  if (theme === undefined) throw new Error(loaded.refused.join("\n"));
  return theme;
})();

/** A VS Code theme that names every color the seven come from. */
const CODE = (() => {
  const converted = convertVsCodeTheme(
    {
      name: "Probe Night",
      type: "dark",
      colors: {
        "editor.background": "#101820",
        "editor.foreground": "#E8E8E0",
        "input.background": "#1C2833",
        descriptionForeground: "#A8B4C0",
        "editorLineNumber.foreground": "#8894A0",
        "textLink.foreground": "#60C0A0",
        "sideBar.background": "#0C1218",
      },
    },
    "code",
    bases,
  );
  if (!converted.ok) throw new Error("the VS Code theme was refused");
  return themeOf(loadThemes(builtIns, new Map([["code.tokens", converted.value.text]])).themes, "code");
})();

const THEMES: readonly ResolvedTheme[] = [...BUILT_IN_IDS.map((id) => themeOf(bases, id)), OWN, CODE];

interface Element {
  readonly tag: string;
  readonly classes: readonly string[];
  readonly prev?: Element;
  readonly parent?: Element;
}
const element = (tag: string, classes: string, around: { readonly prev?: Element; readonly parent?: Element } = {}): Element => ({
  tag,
  classes: classes.split(" "),
  ...around,
});

/** Whether `selector` (types, classes, `+` and `>`) names `target`. */
function names(selector: string, target: Element | undefined): boolean {
  if (target === undefined) return false;
  const at = Math.max(selector.lastIndexOf("+"), selector.lastIndexOf(">"));
  const [tag, ...classes] = selector.slice(at + 1).split(".");
  if ((tag !== "" && tag !== target.tag) || !classes.every((one) => target.classes.includes(one))) return false;
  return at < 0 || names(selector.slice(0, at), selector[at] === "+" ? target.prev : target.parent);
}

/**
 * The fill usvg gives `target` from the CSS of an SVG: rules from the least specific to the most, in the document's
 * order where equal, then the element's own `style`; an `!important` rule is never replaced, even by another.
 */
function fillOf(css: string, target: Element, style?: string): string | undefined {
  const found = [...css.matchAll(/([^{}]+)\{fill:(#[0-9a-f]{6})(!important)?;?\}/g)].flatMap((one) =>
    (one[1] ?? "").split(",").map((selector) => ({ selector: selector.replace("#merman ", ""), color: one[2] ?? "", important: one[3] !== undefined })),
  );
  const weight = (selector: string): number => 1000 * (selector.split(".").length - 1) + selector.split(/[+>]/).filter((part) => !part.startsWith(".")).length;
  let kept: { readonly color: string; readonly important: boolean } | undefined;
  for (const one of found.sort((x, y) => weight(x.selector) - weight(y.selector))) {
    if (kept?.important !== true && names(one.selector, target)) kept = one;
  }
  return kept?.important === true ? kept.color : (style ?? kept?.color);
}

/** The rules of nsh-mermaid's SVG that color the same texts, as they stand after the app's. */
const PACKAGE = [
  "#merman .slice{fill:#010101;}",
  "#merman .taskTextOutsideRight{fill:#020202;}",
  "#merman .taskTextOutsideLeft{fill:#020202;}",
  "#merman .taskText0{fill:#030303;}",
  "#merman .taskTextOutside0{fill:#030303;}",
  "#merman .activeText0{fill:#040404!important;}",
  "#merman .doneText0{fill:#040404!important;}",
  "#merman .doneText0.taskTextOutsideRight{fill:#050505!important;}",
  "#merman .activeCritText0{fill:#040404!important;}",
  "#merman .doneCritText0{fill:#040404!important;}",
  "#merman .section-type-1{fill:#060606;}",
  "#merman .task-type-1{fill:#060606;}",
].join("");

const colorOn = (style: DiagramStyle, target: Element, own?: string): Rgba => rgb(fillOf(style.customCss + PACKAGE, target, own) ?? "no color");

/** The nth label of a pie, from 0. */
function slice(at: number): Element {
  let label = element("text", "slice");
  for (let before = 0; before < at; before += 1) label = element("text", "slice", { prev: label });
  return label;
}

/** The text of a journey task, after its box and the dots of `people`. */
function journeyTask(box: Element, people: number): Element {
  let last = box;
  for (let dot = 0; dot < people; dot += 1) last = element("circle", "actor", { prev: last });
  return element("text", "task", { parent: element("g", "", { prev: last }) });
}

const percent = (top: Rgba, under: Rgba): Rgba => over({ ...top, a: 0.95 }, under);

describe("the colors of a picture", () => {
  test.each(THEMES.map((theme) => [theme.id, theme] as const))("%s: each of the seven is the theme's own, and text reads on `surface` and on `bg`", (_id, theme) => {
    const { colors } = diagramStyle(theme);
    const sheet = rgb(theme.color.sheet);
    const solid = (value: string): string => {
      const mixed = over(rgb(value), sheet);
      return `#${[mixed.r, mixed.g, mixed.b].map((part) => Math.round(part * 255).toString(16).padStart(2, "0")).join("")}`;
    };
    expect(colors).toEqual({
      bg: solid(theme.color.sheet),
      fg: solid(theme.color.ink),
      surface: solid(theme.color.fill),
      line: solid(theme.color.weak),
      border: solid(theme.color.past),
      accent: solid(theme.color.now),
      muted: solid(theme.color.mid),
    });
    for (const text of [colors.fg, colors.muted]) {
      for (const ground of [colors.bg, colors.surface]) expect(contrastRatio(rgb(text), rgb(ground))).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("a color with alpha is laid over the sheet first", () => {
    // #073642 at 80% on #fdf6e3.
    expect(diagramStyle(OWN).colors.muted).toBe("#385c62");
  });

  test("on the ground `sheet`, `bg` is the opaque sheet itself", () => {
    const style = diagramStyle(TRANSLUCENT);
    const sheet = over(rgb(TRANSLUCENT.color.sheet), { r: 1, g: 1, b: 1, a: 1 });
    expect(style.colors.bg).toBe(`#${[sheet.r, sheet.g, sheet.b].map((part) => Math.round(part * 255).toString(16).padStart(2, "0")).join("")}`);
  });

  test("on the ground of a message to the agent, `bg` is `fill`", () => {
    const theme = themeOf(bases, "dark");
    expect(diagramStyle(theme, "fill").colors).toEqual({ ...diagramStyle(theme).colors, bg: "#282830" });
  });

  const grounds: readonly DiagramGround[] = ["sheet", "fill"];
  test.each(THEMES.flatMap((theme) => grounds.map((ground) => [theme.id, ground, theme] as const)))("%s on %s: the text on every block reads at 4.5:1", (_id, ground, theme) => {
    const style = diagramStyle(theme, ground);
    const fills = blockFills(style.colors);
    const reads = (target: Element, fill: Rgba, own?: string): void => expect(contrastRatio(colorOn(style, target, own), fill)).toBeGreaterThanOrEqual(4.5);
    // The fullest pie: 100 slices of one hundredth each.
    for (let at = 0; at < 100; at += 1) reads(slice(at), percent(fills.categories[at % 12] ?? fills.active, rgb(style.colors.bg)));
    const bar = (state: string): Element => element("text", `taskText taskText0 ${state}`);
    reads(bar("activeText0"), fills.active);
    reads(bar("activeCritText0 critText0"), fills.active);
    reads(bar("doneText0"), fills.done);
    reads(bar("doneCritText0 critText0"), fills.done);
    reads(bar("critText0"), fills.critical);
    for (let at = 0; at < 8; at += 1) {
      // A journey's texts have the theme's text color in a `style` attribute of their own.
      const heading = element("rect", `journey-section section-type-${at}`);
      reads(element("text", `journey-section section-type-${at}`), colorOn(style, heading), style.colors.fg);
      const box = element("rect", `task task-type-${at}`);
      for (const people of [0, 1, 13, 60]) reads(journeyTask(box, people), colorOn(style, box), style.colors.fg);
    }
  });

  test.each(THEMES.map((theme) => [theme.id, theme] as const))("%s: a journey's box has the package's color, paler only where the text would not read on it", (_id, theme) => {
    const style = diagramStyle(theme);
    const text = colorOn(style, element("text", "task"), style.colors.fg);
    const bg = rgb(style.colors.bg);
    const far = (color: Rgba): number => Math.abs(color.r - bg.r) + Math.abs(color.g - bg.g) + Math.abs(color.b - bg.b);
    blockFills(style.colors)
      .categories.slice(0, 8)
      .forEach((block, at) => {
        // The package's own rule for the second section, in `PACKAGE`, is the less specific one.
        const box = colorOn(style, element("rect", `task task-type-${at}`));
        expect(colorOn(style, element("rect", `journey-section section-type-${at}`))).toEqual(box);
        if (contrastRatio(text, block) >= 4.6) {
          expect(box).toEqual(rgb(`#${[block.r, block.g, block.b].map((part) => Math.round(part * 255).toString(16).padStart(2, "0")).join("")}`));
          return;
        }
        // Toward the ground, and no further than the text needs.
        expect(far(box)).toBeLessThan(far(block));
        expect(contrastRatio(text, box)).toBeLessThan(5.8);
      });
  });

  test("the label beside a bar too narrow for it is the theme's text color, whatever the task's state", () => {
    const style = diagramStyle(themeOf(bases, "dark"));
    for (const state of ["", "activeText0", "doneText0", "critText0", "activeCritText0 critText0", "doneCritText0 critText0"]) {
      for (const side of ["taskTextOutsideLeft", "taskTextOutsideRight"]) {
        const shown = fillOf(style.customCss + PACKAGE, element("text", `taskText ${side} taskTextOutside0 ${state}`));
        expect(shown).toBe(style.colors.fg);
      }
    }
  });

  test("the text on a block is the theme's dark or light color, and black or white where neither reads", () => {
    const own = [rgb("#1c1c21"), rgb("#ededf0")];
    expect(textOn(rgb("#eabe62"), own)).toBe("#1c1c21");
    expect(textOn(rgb("#101040"), own)).toBe("#ededf0");
    // A middle grey: under 4:1 with both of the theme's, 4.7:1 with black.
    expect(textOn(rgb("#777777"), own)).toBe("#000000");
    // The violet slice of Dark, which the package's dark text did not read on.
    expect(textOn(rgb("#664be2"), own)).toBe("#ededf0");
  });
});
