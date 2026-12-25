import { describe, expect, test } from "bun:test";
import { builtInThemes } from "../../src/logic/builtin-themes";
import {
  apart,
  BLOCKS_APART,
  CATEGORIES,
  diagramStyle,
  inTurn,
  MARKS_APART,
  packageBlocks,
  packageSeries,
  textOn,
  type DiagramGround,
  type DiagramStyle,
} from "../../src/logic/diagramtheme";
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

const hex = (color: Rgba): string => `#${[color.r, color.g, color.b].map((part) => Math.round(part * 255).toString(16).padStart(2, "0")).join("")}`;

/** A theme file of the person's over Light, with `color` for its colors. */
function imported(id: string, color: Readonly<Record<string, string>>): ResolvedTheme {
  const file = {
    $extensions: { "io.operad.desktop": { extends: "light" } },
    color: Object.fromEntries(Object.entries(color).map(([name, value]) => [name, { $value: value }])),
  };
  const loaded = loadThemes(builtIns, new Map([[`${id}.tokens`, JSON.stringify(file)]]));
  const theme = loaded.themes.get(id);
  if (theme === undefined) throw new Error(loaded.refused.join("\n"));
  return theme;
}

/** A theme file of the person's, with colors of its own, one of them with alpha. */
const OWN = imported("own", {
  sheet: "#FDF6E3",
  ink: "#002B36",
  fill: "#EEE8D5",
  weak: "#4A5C62",
  past: "#6A7A80",
  now: "#6C2C91",
  mid: "#073642CC",
  ok: "#14532D",
});

/** A theme whose sheet has alpha of its own. */
const TRANSLUCENT = imported("translucent", { sheet: "#FDF6E380" });

/** A theme whose colors are all one blue. */
const BLUE = "#35569E";
const ALIKE = imported("alike", { now: BLUE, step: BLUE, ok: BLUE, warn: BLUE, err: BLUE, past: BLUE });

/** A theme whose `ink` and `mid` barely read on its grounds. */
const GREY = "#767676";
const DIM = imported("dim", {
  ...Object.fromEntries(["sheet", "fill", "ground", "hov", "tint", "lift", "menu", "well", "errbg", "addbg", "delbg"].map((name) => [name, "#FFFFFF"])),
  ink: GREY,
  mid: GREY,
  weak: GREY,
});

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

// A theme of a middle tone: every ground `ground`, every text in `ink`, and `color` besides.
const midTone = (id: string, ground: string, ink: string, color: Readonly<Record<string, string>>): ResolvedTheme =>
  imported(id, {
    ...Object.fromEntries(["sheet", "fill", "ground", "hov", "tint", "lift", "menu", "well", "errbg", "addbg", "delbg"].map((name) => [name, ground])),
    ...Object.fromEntries(["ink", "mid", "weak", "past"].map((name) => [name, ink])),
    ...color,
  });

// Grey grounds on which the white of the ink and of every status color leaves no tint that white reads on.
const WHITED = midTone("whited", GREY, "#FFFFFF", Object.fromEntries([...["now", "step", "ok", "warn", "err"].map((name) => [name, "#FFFFFF"]), ["onerr", "#000000"]]));

// Slate grounds, as far into the middle as colored statuses can still read at 4.5:1, with status colors of the usual hues.
const SLATE = midTone("slate", "#4B5160", "#FFFFFF", { now: "#BFD6FF", step: "#BFD6FF", ok: "#9CF0BA", warn: "#FCD34D", err: "#FFC2C2", onpri: "#000000", onerr: "#000000", pri: "#FFFFFF" });

const THEMES: readonly ResolvedTheme[] = [...BUILT_IN_IDS.map((id) => themeOf(bases, id)), OWN, CODE, ALIKE, DIM, WHITED, SLATE];

// --- What the CSS gives an element, as usvg reads it ------------------------

interface Element {
  readonly tag: string;
  readonly classes: readonly string[];
  readonly attributes: Readonly<Record<string, string>>;
  readonly parent?: Element;
  /** The element before this one, where that is the same kind of element. */
  readonly previous?: Element;
}
const element = (tag: string, classes = "", attributes: Readonly<Record<string, string>> = {}, parent?: Element): Element => ({
  tag,
  classes: classes.split(" "),
  attributes,
  ...(parent === undefined ? {} : { parent }),
});

/** `text` cut at `separator`, but not inside an attribute's quotes. */
const cut = (text: string, separator: "," | " "): string[] => text.split(separator === "," ? /,(?=(?:[^"]*"[^"]*")*[^"]*$)/ : / (?=(?:[^"]*"[^"]*")*[^"]*$)/);

/** Whether `part` (a type, classes, attributes, or two such with `+` between) names `target`. */
function is(part: string, target: Element): boolean {
  const beside = part.indexOf("+");
  if (beside >= 0) return target.previous !== undefined && is(part.slice(0, beside), target.previous) && is(part.slice(beside + 1), target);
  const attributes = [...part.matchAll(/\[([a-z]+)="([^"]*)"\]/g)];
  const [tag, ...classes] = part.replace(/\[[^\]]*\]/g, "").split(".");
  return (tag === "" || tag === target.tag) && classes.every((one) => target.classes.includes(one)) && attributes.every((one) => target.attributes[one[1] ?? ""] === one[2]);
}

/** Whether `selector` (compounds and descendants) names `target`. */
function names(selector: string, target: Element): boolean {
  const parts = cut(selector.replace("#merman ", ""), " ");
  const last = parts.pop();
  if (last === undefined || !is(last, target)) return false;
  let around = target.parent;
  for (const part of parts.reverse()) {
    while (around !== undefined && !is(part, around)) around = around.parent;
    if (around === undefined) return false;
    around = around.parent;
  }
  return true;
}

/**
 * The `property` usvg gives `target` from the CSS of an SVG: rules from the least specific to the most, in the
 * document's order where equal, then the element's own `style`; an `!important` rule is never replaced, even by
 * another. Without any, the element's attribute.
 */
function styleOf(css: string, target: Element, property = "fill", style?: string): string | undefined {
  const found = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap((one) => {
    const declaration = new RegExp(`(?:^|;)\\s*${property}:\\s*([^;!]+)(!important)?`).exec(one[2] ?? "");
    if (declaration === null) return [];
    return cut(one[1] ?? "", ",").map((selector) => ({ selector, value: declaration[1] ?? "", important: declaration[2] !== undefined }));
  });
  const weight = (selector: string): number => {
    const bare = selector.replace(/"[^"]*"/g, "");
    const count = (pattern: RegExp): number => bare.match(pattern)?.length ?? 0;
    return 10_000 * count(/#/g) + 100 * count(/[.[]/g) + count(/(^|[\s+])[a-z]/g);
  };
  let kept: { readonly value: string; readonly important: boolean } | undefined;
  for (const one of found.sort((x, y) => weight(x.selector) - weight(y.selector))) {
    if (kept?.important !== true && names(one.selector, target)) kept = one;
  }
  return kept?.important === true ? kept.value : (style ?? kept?.value ?? target.attributes[property]);
}

/** The rules of nsh-mermaid's SVG that color the same things, as they stand after the app's. */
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
  "#merman .done0{fill:#070707;stroke:#070707;}",
  "#merman .activeCrit0{fill:#080808;stroke:#080808;}",
  "#merman .crit0{fill:#090909;stroke:#090909;}",
  "#merman .grid .tick{opacity:0.8;}",
].join("");

const shown = (style: DiagramStyle, target: Element, property = "fill", own?: string): string =>
  styleOf(style.customCss + PACKAGE, target, property, own) ?? "no color";

// --- The texts of each kind of picture, each with what it stands on ----------

interface Reading {
  readonly what: string;
  readonly text: string;
  readonly on: Rgba;
}

/** The package's grey behind a note or a box around others, unless the app's CSS takes its place. */
const grouped = (style: DiagramStyle, target: Element): Rgba => {
  const own = styleOf(style.customCss, target);
  return own === undefined ? style.fills.group : rgb(own);
};

const sliceOf = (style: DiagramStyle, at: number): Rgba =>
  rgb(shown(style, element("path", "pieCircle", { fill: hex(packageBlocks(style.colors)[at] ?? rgb("#000000")) })));

const onGround = (style: DiagramStyle, what: string, ...texts: readonly string[]): Reading[] => texts.map((text) => ({ what, text, on: rgb(style.colors.bg) }));

/** An edge's label stands on a pill: on `surface` where the picture is transparent, as the app draws it, else on `bg`. */
const edgeLabel = (style: DiagramStyle): Reading[] => [style.colors.surface, style.colors.bg].map((on) => ({ what: "edge label", text: style.colors.fg, on: rgb(on) }));

const node = (style: DiagramStyle): Reading => ({ what: "node", text: style.colors.fg, on: rgb(style.colors.surface) });

const boxAround = (style: DiagramStyle): Reading => ({ what: "box around others", text: style.colors.fg, on: grouped(style, element("rect", "", {}, element("g", "cluster"))) });

const KINDS: Readonly<Record<string, (style: DiagramStyle) => readonly Reading[]>> = {
  flowchart: (style) => [node(style), boxAround(style), ...edgeLabel(style), ...onGround(style, "title", style.colors.fg)],
  sequence: (style) => [
    node(style),
    { what: "note", text: style.colors.muted, on: grouped(style, element("rect", "note")) },
    // The number of a message stands on the arrow's color.
    { what: "number", text: style.colors.bg, on: rgb(style.colors.accent) },
    ...onGround(style, "message and loop", style.colors.fg, style.colors.muted),
  ],
  class: (style) => [node(style), ...edgeLabel(style)],
  state: (style) => [
    node(style),
    ...edgeLabel(style),
    { what: "note", text: style.colors.muted, on: grouped(style, element("path", "", { stroke: "none" }, element("g", "statediagram-note"))) },
    { what: "inside a state", text: style.colors.fg, on: grouped(style, element("rect", "inner", {}, element("g", "statediagram-cluster"))) },
  ],
  er: (style) => [
    node(style),
    ...edgeLabel(style),
    ...["odd", "even"].map((row) => ({
      what: `${row} row`,
      text: style.colors.fg,
      on: rgb(shown(style, element("path", "", { stroke: "none" }, element("g", `row-rect-${row}`)))),
    })),
  ],
  pie: (style) => [
    ...Array.from({ length: CATEGORIES }, (_, at) => ({
      what: `slice ${at}`,
      text: shown(style, element("text", "slice")),
      // A slice is drawn at 95% over the ground.
      on: over({ ...sliceOf(style, at), a: 0.95 }, rgb(style.colors.bg)),
    })),
    ...onGround(style, "title and legend", style.colors.fg),
  ],
  gantt: (style) => {
    const bar = (what: string, classes: string, box: string): Reading => ({
      what,
      text: shown(style, element("text", `taskText taskText0 ${classes}`)),
      on: rgb(shown(style, element("rect", `task ${box}`))),
    });
    return [
      bar("active", "activeText0", "active0"),
      bar("done", "doneText0", "done0"),
      bar("critical", "critText0", "crit0"),
      bar("critical and active", "activeCritText0 critText0", "activeCrit0"),
      bar("critical and done", "doneCritText0 critText0", "doneCrit0"),
      { what: "planned", text: style.colors.fg, on: rgb(style.colors.surface) },
      { what: "beside a bar", text: shown(style, element("text", "taskTextOutsideLeft")), on: rgb(style.colors.bg) },
      { what: "section", text: style.colors.fg, on: grouped(style, element("rect", "section")) },
      ...onGround(style, "dates", style.colors.muted),
    ];
  },
  journey: (style) => [
    ...Array.from({ length: 8 }, (_, at) =>
      [`journey-section section-type-${at}`, `task task-type-${at}`].map((classes) => ({
        what: classes,
        // A journey's texts have the theme's text color in a `style` attribute of their own.
        text: shown(style, element("text", classes.split(" ")[0]), "fill", style.colors.fg),
        on: rgb(shown(style, element("rect", classes))),
      })),
    ).flat(),
    ...onGround(style, "title and legend", style.colors.fg),
  ],
  xychart: (style) => onGround(style, "title, axes and legend", style.colors.fg, style.colors.muted),
};

const grounds: readonly DiagramGround[] = ["sheet", "fill"];

describe("the colors of a picture", () => {
  test.each(THEMES.map((theme) => [theme.id, theme] as const))("%s: each of the seven is the theme's own", (_id, theme) => {
    const sheet = rgb(theme.color.sheet);
    const solid = (value: string): string => hex(over(rgb(value), sheet));
    expect(diagramStyle(theme).colors).toEqual({
      bg: solid(theme.color.sheet),
      fg: solid(theme.color.ink),
      surface: solid(theme.color.fill),
      line: solid(theme.color.weak),
      border: solid(theme.color.past),
      accent: solid(theme.color.now),
      muted: solid(theme.color.mid),
    });
  });

  test("a color with alpha is laid over the sheet first", () => {
    // #073642 at 80% on #fdf6e3.
    expect(diagramStyle(OWN).colors.muted).toBe("#385c62");
  });

  test("on the ground `sheet`, `bg` is the opaque sheet itself", () => {
    const sheet = over(rgb(TRANSLUCENT.color.sheet), { r: 1, g: 1, b: 1, a: 1 });
    expect(diagramStyle(TRANSLUCENT).colors.bg).toBe(hex(sheet));
  });

  test("on the ground of a message to the agent, `bg` is `fill`", () => {
    const theme = themeOf(bases, "dark");
    expect(diagramStyle(theme, "fill").colors).toEqual({ ...diagramStyle(theme).colors, bg: "#282830" });
  });

  const rows = THEMES.flatMap((theme) => grounds.flatMap((ground) => Object.keys(KINDS).map((kind) => [theme.id, ground, kind, theme] as const)));
  test.each(rows)("%s on %s, %s: every text reads at 4.5:1", (_id, ground, kind, theme) => {
    const style = diagramStyle(theme, ground);
    const readings = KINDS[kind]?.(style) ?? [];
    const failing = readings.filter((one) => contrastRatio(rgb(one.text), one.on) < 4.5).map((one) => `${one.what}: ${one.text} on ${hex(one.on)}`);
    expect(readings.length).toBeGreaterThan(0);
    expect(failing).toEqual([]);
  });

  test.each(THEMES.flatMap((theme) => grounds.map((ground) => [theme.id, ground, theme] as const)))("%s on %s: neighbours are told apart", (_id, ground, theme) => {
    const { fills, colors } = diagramStyle(theme, ground);
    const bg = rgb(colors.bg);
    // Between a middle tone and white there is room for fewer blocks. A theme with no color but white has two marks
    // to tell its series with, so the third and later ones share one.
    const fewestBlocks = theme === WHITED || theme === SLATE ? 5 : 6;
    const marked = theme === WHITED ? [] : [[fills.marks, MARKS_APART, 6] as const];
    for (const [kept, between, fewest] of [[fills.blocks, BLOCKS_APART, fewestBlocks] as const, ...marked]) {
      expect(kept.length).toBeGreaterThanOrEqual(fewest);
      kept.forEach((one, at) => {
        expect(apart(one, bg)).toBeGreaterThan(0.03);
        for (const other of kept.slice(at + 1)) expect(apart(one, other)).toBeGreaterThanOrEqual(between);
      });
      // Every pie of up to as many slices as the package has colors: each and the next, and the last and the first.
      for (let count = 2; count <= CATEGORIES; count += 1) {
        for (let at = 0; at < count; at += 1) expect(inTurn(kept, at)).not.toEqual(inTurn(kept, (at + 1) % count));
      }
    }
  });

  test.each([...BUILT_IN_IDS])("%s: every block and mark is a step of a color of the theme", (id) => {
    const theme = themeOf(bases, id);
    const { fills, colors } = diagramStyle(theme);
    const ends = [rgb(colors.bg), rgb(colors.fg)];
    const tokens = (["now", "ok", "warn", "err", "step", "ink"] as const).map((token) => rgb(theme.color[token]));
    // A step of a token lies on the line from it to the ground or to the ink.
    const stepped = (color: Rgba): boolean =>
      tokens.some((token) =>
        ends.some((end) =>
          Array.from({ length: 101 }, (_, at) => at / 100).some((weight) =>
            (["r", "g", "b"] as const).every((part) => Math.abs(token[part] * weight + end[part] * (1 - weight) - color[part]) <= 3 / 255),
          ),
        ),
      );
    expect([...fills.blocks, ...fills.marks].filter((one) => !stepped(one)).map(hex)).toEqual([]);
    // A chart's first series are the tokens themselves, those far enough from each other.
    expect(fills.marks.slice(0, 2).map(hex)).toEqual([theme.color.now, theme.color.ok].map((token) => token.toLowerCase()));
    expect((["warn", "err", "step"] as const).map((token) => theme.color[token].toLowerCase())).toContain(fills.marks.slice(2, 3).map(hex).join());
  });

  test.each(THEMES.map((theme) => [theme.id, theme] as const))("%s: a gantt's critical bar is the theme's `err`, and its active one is told apart from it", (_id, theme) => {
    const style = diagramStyle(theme);
    const err = over(rgb(theme.color.err), rgb(style.colors.bg));
    expect(shown(style, element("rect", "task crit0"))).toBe(hex(err));
    for (const critical of ["activeCrit0", "doneCrit0"]) expect(shown(style, element("rect", `task ${critical}`), "stroke")).toBe(hex(err));
    expect(apart(rgb(shown(style, element("rect", "task active0"))), err)).toBeGreaterThanOrEqual(MARKS_APART);
    // The dates are drawn whole.
    expect(shown(style, element("g", "tick", {}, element("g", "grid")), "opacity")).toBe("1");
  });

  test("a pie's slice and its legend are told by the color the package drew them with, and get one color", () => {
    const style = diagramStyle(themeOf(bases, "paper"));
    packageBlocks(style.colors).forEach((drawn, at) => {
      const own = hex(inTurn(style.fills.blocks, at));
      expect(shown(style, element("path", "pieCircle", { fill: hex(drawn) }))).toBe(own);
      const rgbText = `rgb(${[drawn.r, drawn.g, drawn.b].map((part) => Math.round(part * 255)).join(", ")})`;
      const swatch = `fill:${rgbText};stroke:${rgbText}`;
      // The package writes the swatch's color in its `style`, which only an `!important` rule replaces.
      expect(shown(style, element("rect", "", { style: swatch }), "fill", rgbText)).toBe(own);
    });
  });

  test.each(THEMES.map((theme) => [theme.id, theme] as const))("%s: a chart's series, its bars, lines, dots and legend, take the theme's marks", (_id, theme) => {
    const style = diagramStyle(theme);
    const bg = rgb(style.colors.bg);
    const paler = (color: Rgba): string =>
      hex({ r: Math.round(color.r * 255 * 0.25 + bg.r * 255 * 0.75) / 255, g: Math.round(color.g * 255 * 0.25 + bg.g * 255 * 0.75) / 255, b: Math.round(color.b * 255 * 0.25 + bg.b * 255 * 0.75) / 255, a: 1 });
    const series = packageSeries(style.colors);
    series.forEach((drawn, at) => {
      // Two of the package's shades may be one color, which is then the first's.
      const first = series.findIndex((one) => hex(one) === hex(drawn));
      const own = inTurn(style.fills.marks, first);
      for (const tag of ["path", "line", "rect"]) expect(shown(style, element(tag, "", { stroke: hex(drawn) }), "stroke")).toBe(hex(own));
      expect(shown(style, element("circle", "", { fill: hex(drawn) }))).toBe(hex(own));
      for (const tag of ["path", "rect"]) expect(shown(style, element(tag, "", { fill: paler(drawn) }))).toBe(paler(own));
      expect(at).toBeLessThan(CATEGORIES);
    });
  });

  // A pie's slices and legend as the package draws them, one after the other.
  const pie = (style: DiagramStyle, count: number): { readonly slices: string[]; readonly legend: string[] } => {
    const drawn = packageBlocks(style.colors);
    const slices: string[] = [];
    const legend: string[] = [];
    let path: Element | undefined;
    let group: Element | undefined;
    for (let at = 0; at < count; at += 1) {
      const color = drawn[at % CATEGORIES] ?? rgb("#000000");
      const rgbText = `rgb(${[color.r, color.g, color.b].map((part) => Math.round(part * 255)).join(", ")})`;
      path = { ...element("path", "pieCircle", { fill: hex(color) }), ...(path === undefined ? {} : { previous: path }) };
      group = { ...element("g", "legend"), ...(group === undefined ? {} : { previous: group }) };
      slices.push(shown(style, path));
      legend.push(shown(style, element("rect", "", { style: `fill:${rgbText};stroke:${rgbText}` }, group), "fill", rgbText));
    }
    return { slices, legend };
  };

  test.each(THEMES.flatMap((theme) => grounds.map((ground) => [theme.id, ground, theme] as const)))("%s on %s: a pie past its twelfth slice keeps neighbours apart", (_id, ground, theme) => {
    const style = diagramStyle(theme, ground);
    for (const count of [12, 13, 14, 24, 25, 36, 37]) {
      const { slices, legend } = pie(style, count);
      expect(legend).toEqual(slices);
      expect(slices.flatMap((fill, at) => (fill === slices[(at + 1) % count] ? [`${at} of ${count}`] : []))).toEqual([]);
      // Only the slices drawn in the first color of the package, past the first, have a color of their own.
      slices.forEach((fill, at) => {
        if (at === 0 || at % CATEGORIES !== 0) expect(fill).toBe(hex(inTurn(style.fills.blocks, at % CATEGORIES)));
      });
    }
  });

  test("a journey's boxes are the blocks, and the dots of its people the marks", () => {
    const style = diagramStyle(themeOf(bases, "dark"));
    for (let at = 0; at < 8; at += 1) {
      const box = hex(inTurn(style.fills.blocks, at));
      expect(shown(style, element("rect", `journey-section section-type-${at}`))).toBe(box);
      expect(shown(style, element("rect", `task task-type-${at}`))).toBe(box);
      expect(shown(style, element("circle", `actor-${at}`, { fill: "#123456" }))).toBe(hex(inTurn(style.fills.marks, at)));
    }
  });

  test("the text on a block is the theme's `ink`, save in a theme too dim for that", () => {
    for (const theme of THEMES) {
      const style = diagramStyle(theme);
      const text = theme === DIM || theme === WHITED ? "#000000" : style.colors.fg;
      expect([theme.id, style.fills.blockText]).toEqual([theme.id, text]);
    }
  });

  // No theme file gets past the loader with status colors that cannot be read on its grounds, so this one is made by hand.
  test.each(["#FFFFFF", GREY, "#000000"])("all colors the ground's %s: no slice or journey box is in that color", (ground) => {
    const light = themeOf(bases, "light");
    const color = { ...light.color };
    for (const name of ["sheet", "fill", "ink", "now", "step", "ok", "warn", "err", "past"] as const) color[name] = ground;
    const style = diagramStyle({ ...light, color });
    const bg = rgb(ground);
    expect(style.fills.blocks.length).toBeGreaterThanOrEqual(1);
    for (const box of [sliceOf(style, 0), rgb(shown(style, element("rect", "task task-type-0")))]) expect(apart(box, bg)).toBeGreaterThan(0.03);
    for (const block of style.fills.blocks) {
      expect(apart(block, bg)).toBeGreaterThan(0.03);
      expect(contrastRatio(rgb(style.fills.blockText), block)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("the package's greys stay where the theme's text reads on them", () => {
    const note = element("rect", "note");
    expect(styleOf(diagramStyle(themeOf(bases, "light")).customCss, note)).toBeUndefined();
    expect(styleOf(diagramStyle(DIM).customCss, note)).toBe("#ffffff");
  });

  test("the label beside a bar too narrow for it is the theme's text color, whatever the task's state", () => {
    const style = diagramStyle(themeOf(bases, "dark"));
    for (const state of ["", "activeText0", "doneText0", "critText0", "activeCritText0 critText0", "doneCritText0 critText0"]) {
      for (const side of ["taskTextOutsideLeft", "taskTextOutsideRight"]) {
        expect(shown(style, element("text", `taskText ${side} taskTextOutside0 ${state}`))).toBe(style.colors.fg);
      }
    }
  });

  test("the text on a gantt's bar is the theme's dark or light color, and black or white where neither reads", () => {
    const own = [rgb("#1c1c21"), rgb("#ededf0")];
    expect(textOn(rgb("#eabe62"), own)).toBe("#1c1c21");
    expect(textOn(rgb("#101040"), own)).toBe("#ededf0");
    // A middle grey: under 4:1 with both of the theme's, 4.7:1 with black.
    expect(textOn(rgb("#777777"), own)).toBe("#000000");
    expect(textOn(rgb("#664be2"), own)).toBe("#ededf0");
  });
});
