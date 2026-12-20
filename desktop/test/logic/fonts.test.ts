import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { builtInThemes } from "../../src/logic/builtin-themes";
import {
  applyFonts,
  chooseFamily,
  chooseSize,
  chooseWeight,
  clampSize,
  familiesOffered,
  familyList,
  firstFamily,
  fontChoiceFrom,
  fontTokens,
  isFamilyName,
  nearestWeight,
  isScale,
  scaleTokens,
  SCALES,
  SIZE_LIMITS,
  stepSize,
  textScale,
  weightsOf,
  type FontChoice,
  type ThemeFonts,
} from "../../src/logic/fonts";
import { fontChoiceOf, scaleOf, withFontChoice, withScale } from "../../src/logic/settings";
import { loadThemes, nshTokens } from "../../src/logic/theme";

const GEIST = "Geist, 'PingFang SC', 'Noto Sans SC', sans-serif";
const MONO = "'JetBrains Mono', 'PingFang SC', 'Noto Sans SC', monospace";
const THEME: ThemeFonts = {
  font: { sans: GEIST, read: "Newsreader, 'Songti SC', serif", mono: MONO },
  size: { reading: 15, title: 26, question: 16, "reading-line": 24 },
};

describe("sizes", () => {
  test("a size is whole and inside its part's limits, and a value that is no number has none", () => {
    expect(clampSize("interface", 40)).toBe(SIZE_LIMITS.interface.max);
    expect(clampSize("interface", 1)).toBe(SIZE_LIMITS.interface.min);
    expect(clampSize("code", 14.4)).toBe(14);
    expect(clampSize("reading", 14.6)).toBe(15);
    for (const bad of ["13", null, undefined, Number.NaN, Number.POSITIVE_INFINITY, {}, [13]]) expect(clampSize("code", bad)).toBeUndefined();
  });

  test("no part goes under 12 points", () => {
    for (const part of ["interface", "reading", "code"] as const) expect(SIZE_LIMITS[part].min).toBeGreaterThanOrEqual(12);
  });

  test("a step stops at the lowest and the highest size", () => {
    expect(stepSize("interface", 13, 1)).toBe(14);
    expect(stepSize("interface", 13, -1)).toBe(12);
    expect(stepSize("interface", SIZE_LIMITS.interface.min, -1)).toBeUndefined();
    expect(stepSize("reading", SIZE_LIMITS.reading.max, 1)).toBeUndefined();
    // From outside the limits a step towards them goes to the nearest one; the other gives nothing.
    expect(stepSize("reading", 24, -1)).toBe(SIZE_LIMITS.reading.max);
    expect(stepSize("reading", 24, 1)).toBeUndefined();
    expect(stepSize("reading", 10, 1)).toBe(SIZE_LIMITS.reading.min);
    expect(stepSize("reading", 10, -1)).toBeUndefined();
  });
});

describe("weights", () => {
  test("a family offers the weights it has: the shipped faces, the system's own, and all four for a name written by hand", () => {
    expect(weightsOf("Geist")).toEqual([400, 500, 600]);
    expect(weightsOf("Newsreader")).toEqual([400, 600]);
    expect(weightsOf("JetBrains Mono")).toEqual([400]);
    expect(weightsOf("system-ui")).toEqual([300, 400, 500, 600]);
    expect(weightsOf("monospace")).toEqual([400]);
    expect(weightsOf("Some Font")).toEqual([300, 400, 500, 600]);
  });

  test("the shipped faces are the files the app ships", () => {
    const folder = join(import.meta.dir, "..", "..", "app", "fonts");
    const text = readFileSync(join(import.meta.dir, "..", "..", "app", "theme.ts"), "utf8");
    for (const file of ["Geist-Regular", "Geist-Medium", "Geist-SemiBold", "Newsreader-Regular", "Newsreader-SemiBold", "JetBrainsMono-Regular"]) {
      expect(text).toContain(`./fonts/${file}.ttf`);
      expect(readFileSync(join(folder, `${file}.ttf`)).length).toBeGreaterThan(1000);
    }
  });

  test("Interface has no weight", () => {
    expect(chooseWeight({}, "interface", 500)).toEqual({});
    expect(fontChoiceFrom({ interface: { weight: 500 } })).toEqual({});
  });

  test("a weight the new family lacks stays in the choice; the family's nearest is what is drawn", () => {
    const start: FontChoice = { reading: { family: "Geist", weight: 500 } };
    expect(chooseFamily(start, "reading", "Newsreader")).toEqual({ reading: { family: "Newsreader", weight: 500 } });
    expect(chooseFamily(start, "reading", "system-ui")).toEqual({ reading: { family: "system-ui", weight: 500 } });
    // There and back: Geist has 500, Newsreader has not, Geist again: 500 itself.
    const there = chooseFamily(start, "reading", "Newsreader");
    expect(applyFonts(THEME, there).weight).toEqual({ reading: 600 });
    expect(applyFonts(THEME, there).chosen).toEqual({ reading: 500 });
    expect(applyFonts(THEME, chooseFamily(there, "reading", "Geist")).weight).toEqual({ reading: 500 });
  });

  test("the nearest weight a family has: the weight itself, else the nearest, of two equally near the heavier", () => {
    expect(nearestWeight("Geist", 500)).toBe(500);
    expect(nearestWeight("Newsreader", 500)).toBe(600);
    expect(nearestWeight("Newsreader", 300)).toBe(400);
    expect(nearestWeight("JetBrains Mono", 600)).toBe(400);
    expect(nearestWeight("JetBrains Mono", 300)).toBe(400);
    // 500 is as near 400 as it is to 600 in a family with those two: the heavier.
    expect(nearestWeight("Newsreader", 500)).toBe(600);
    expect(nearestWeight("system-ui", 300)).toBe(300);
  });

  test("a stored weight its family lacks is drawn as the family's nearest and kept as chosen", () => {
    const applied = applyFonts(THEME, { code: { weight: 500 }, reading: { family: "Newsreader", weight: 500 } });
    expect(applied.weight).toEqual({ code: 400, reading: 600 });
    expect(applied.chosen).toEqual({ code: 500, reading: 500 });
    expect(applyFonts(THEME, { code: { family: "system-ui", weight: 500 } }).weight).toEqual({ code: 500 });
  });
});

describe("the person's choice over the theme's", () => {
  test("a part that is not set follows the theme in family, size and weight", () => {
    const applied = applyFonts(THEME, {});
    expect(applied.sans).toBe(GEIST);
    expect(applied.read).toBe("Newsreader, 'Songti SC', serif");
    expect(applied.mono).toBe(MONO);
    expect(applied.family).toEqual({ interface: "Geist", reading: "Newsreader", code: "JetBrains Mono" });
    expect(applied.size).toEqual({ interface: 13, reading: 15, code: 13 });
    expect(applied.weight).toEqual({});
    expect([applied.title, applied.question, applied.readingLine]).toEqual([26, 16, 24]);
  });

  test("a family chosen goes first and the theme's fonts follow it, for what the system lacks", () => {
    const applied = applyFonts(THEME, { reading: { family: "Gone Sans" }, code: { family: "monospace" } });
    expect(applied.read).toBe("'Gone Sans', Newsreader, 'Songti SC', serif");
    expect(applied.mono).toBe(`monospace, ${MONO}`);
    expect(applied.sans).toBe(GEIST);
    expect(applied.family.reading).toBe("Gone Sans");
  });

  test("the reading size carries the title, the question and the line with it", () => {
    const applied = applyFonts(THEME, { reading: { size: 18 } });
    expect(applied.size.reading).toBe(18);
    expect(applied.title).toBeCloseTo(31.2, 5);
    expect(applied.question).toBeCloseTo(19.2, 5);
    expect(applied.readingLine).toBeCloseTo(28.8, 5);
  });

  test("a change of theme under a choice changes only the parts that were not chosen", () => {
    const choice: FontChoice = { reading: { family: "Geist" }, interface: { size: 15 } };
    const other: ThemeFonts = { font: { sans: "Inter, sans-serif", read: "Lora, serif", mono: "Menlo, monospace" }, size: { reading: 17, title: 28, question: 17, "reading-line": 26 } };
    const first = applyFonts(THEME, choice);
    const second = applyFonts(other, choice);
    expect(second.read).toBe(first.read.replace("Newsreader, 'Songti SC', serif", "Lora, serif"));
    expect(second.family.reading).toBe("Geist");
    expect(second.size.interface).toBe(15);
    expect(second.sans).toBe("Inter, sans-serif");
    expect(second.mono).toBe("Menlo, monospace");
    expect(second.size.reading).toBe(17);
  });
});

describe("what desktop.json holds", () => {
  test("a field that is missing, broken or unknown is left out, and a size out of range is brought in", () => {
    expect(fontChoiceFrom(undefined)).toEqual({});
    expect(fontChoiceFrom("text")).toEqual({});
    expect(fontChoiceFrom([1])).toEqual({});
    expect(fontChoiceFrom({ interface: "x", reading: [], code: 3 })).toEqual({});
    expect(fontChoiceFrom({ interface: { family: 4, size: "big" }, reading: { family: "", weight: 450 }, code: { weight: "bold" } })).toEqual({});
    expect(fontChoiceFrom({ interface: { size: 40 }, reading: { size: 3, weight: 500 }, code: { size: 14.4, family: " Menlo " } })).toEqual({
      interface: { size: 16 },
      reading: { size: 13, weight: 500 },
      code: { size: 14, family: "Menlo" },
    });
  });

  test("a family name that would end its quotes or the list is not taken", () => {
    for (const bad of ['A"B', "A'B", "A,B", "A;B", "A{B}", "A\\B", "A\nB", "", "   ", "x".repeat(81), 5, null]) expect(isFamilyName(bad)).toBe(false);
    for (const good of ["Menlo", "JetBrains Mono", "PingFang SC", "system-ui", "思源黑体"]) expect(isFamilyName(good)).toBe(true);
    expect(fontChoiceFrom({ reading: { family: 'A"B' } })).toEqual({});
  });

  test("the fonts and the scale are read from and written to the file, with every other key kept", () => {
    const before = JSON.stringify({ askedService: true, extra: [1], language: "en" });
    const choice: FontChoice = { interface: { size: 14 }, reading: { family: "Geist", weight: 500 } };
    const after = withFontChoice(before, choice);
    expect(JSON.parse(after)).toEqual({ askedService: true, extra: [1], language: "en", fonts: choice });
    expect(fontChoiceOf(after)).toEqual(choice);
    const scaled = withScale(after, 125);
    expect(JSON.parse(scaled)).toEqual({ askedService: true, extra: [1], language: "en", fonts: choice, scale: 125 });
    expect(scaleOf(scaled)).toBe(125);
    expect(fontChoiceOf(scaled)).toEqual(choice);
  });

  test("a part left out of the choice leaves the file, and the whole key goes when nothing is chosen; a key of the file's own stays", () => {
    const before = JSON.stringify({ scale: 110, fonts: { interface: { family: "serif", other: true }, reading: { size: 17 }, extra: 1 } });
    const some = JSON.parse(withFontChoice(before, { reading: { size: 18 } })) as Record<string, unknown>;
    expect(some).toEqual({ scale: 110, fonts: { interface: { other: true }, reading: { size: 18 }, extra: 1 } });
    const none = JSON.parse(withFontChoice(JSON.stringify({ scale: 110, fonts: { reading: { size: 17 } } }), {})) as Record<string, unknown>;
    expect(none).toEqual({ scale: 110 });
  });

  test("a file that is missing, broken or not an object gives the defaults and is written over", () => {
    for (const text of [undefined, "", "{broken", "[]", "null", '{"fonts":3,"scale":"big"}']) {
      expect(fontChoiceOf(text)).toEqual({});
      expect(scaleOf(text)).toBe(100);
    }
    expect(JSON.parse(withFontChoice("{broken", { code: { size: 14 } }))).toEqual({ fonts: { code: { size: 14 } } });
    expect(JSON.parse(withScale(undefined, 90))).toEqual({ scale: 90 });
  });

  test("the scale is one of 90, 100, 110 and 125; any other value is 100", () => {
    expect(SCALES).toEqual([90, 100, 110, 125]);
    for (const scale of SCALES) expect(scaleOf(JSON.stringify({ scale }))).toBe(scale);
    for (const bad of [0, 95, 105, 200, "125", null, true, [100]]) expect(scaleOf(JSON.stringify({ scale: bad }))).toBe(100);
    expect(isScale(125)).toBe(true);
    expect(isScale(120)).toBe(false);
  });

  test("the schema names the same fields, limits, weights and scales", () => {
    const schema = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "desktop.schema.json"), "utf8")) as {
      properties: { scale: { enum: number[] }; fonts: { properties: Record<string, { properties: Record<string, { minimum?: number; maximum?: number; enum?: number[] }> }> } };
    };
    expect(schema.properties.scale.enum).toEqual([...SCALES]);
    for (const part of ["interface", "reading", "code"] as const) {
      const size = schema.properties.fonts.properties[part]?.properties.size;
      expect([size?.minimum, size?.maximum]).toEqual([SIZE_LIMITS[part].min, SIZE_LIMITS[part].max]);
    }
    expect(schema.properties.fonts.properties.interface?.properties.weight).toBeUndefined();
    expect(schema.properties.fonts.properties.reading?.properties.weight?.enum).toEqual([300, 400, 500, 600]);
    expect(schema.properties.fonts.properties.code?.properties.weight?.enum).toEqual([300, 400, 500, 600]);
  });
});

describe("the families offered", () => {
  test("the shipped families, then the system's own, then the theme's and the chosen one when they are neither", () => {
    expect(familiesOffered("Geist", undefined)).toEqual(["Geist", "Newsreader", "JetBrains Mono", "system-ui", "sans-serif", "serif", "monospace"]);
    expect(familiesOffered("Inter", "Gone Sans").slice(-2)).toEqual(["Inter", "Gone Sans"]);
    expect(familiesOffered("Geist", "Geist")).toHaveLength(7);
  });

  test("a family is quoted in a font list, a generic one is not", () => {
    expect(familyList("Gone Sans", "Geist, sans-serif")).toBe("'Gone Sans', Geist, sans-serif");
    expect(familyList("serif", "Geist")).toBe("serif, Geist");
    expect(firstFamily("'JetBrains Mono', monospace")).toBe("JetBrains Mono");
    expect(firstFamily('"Gone Sans", serif')).toBe("Gone Sans");
    expect(firstFamily("Geist")).toBe("Geist");
  });
});

describe("tokens", () => {
  test("every text size the views name follows its part's size, at 13 of 13 it is the design's own", () => {
    const own = fontTokens(applyFonts(THEME, {}));
    expect(own).toMatchObject({ "fs-ui-13": "13px", "fs-ui-14": "14px", "fs-ui-145": "14.5px", "fs-ui-15": "15px", "text-xs": "12px", "text-sm": "14px", "text-base": "16px" });
    expect(own).toMatchObject({ "fs-code-12": "12px", "fs-code-13": "13px", "fs-read-13": "13px", "size-reading": "15px", "size-title": "26px" });
    const grown = fontTokens(applyFonts(THEME, { interface: { size: 16 }, code: { size: 16 }, reading: { size: 18 } }));
    expect(grown["fs-ui-13"]).toBe("16px");
    expect(grown["text-xs"]).toBe("14.77px");
    expect(grown["fs-code-13"]).toBe("16px");
    expect(grown["fs-code-12"]).toBe("14.77px");
    expect(grown["size-reading"]).toBe("18px");
    expect(grown["fs-read-13"]).toBe("15.6px");
    expect(grown["size-title"]).toBe("31.2px");
    expect(grown["font-read"]).toBe("Newsreader, 'Songti SC', serif");
  });

  test("the app's own nsh tokens already carry the sizes, so nsh.json names them", () => {
    const set = loadThemes(builtInThemes(), new Map());
    const light = set.themes.get("light");
    if (light === undefined) throw new Error("no light");
    expect(nshTokens(light)).toMatchObject({ "fs-ui-13": "13px", "fs-code-13": "13px", "text-xs": "12px" });
  });

  test("the scale multiplies controls, steps, rows, radii and spaces, and leaves the frame and the columns", () => {
    const tokens = {
      "size-control": "30px",
      "size-control-sm": "26px",
      "size-control-input": "38px",
      "size-table-row": "50px",
      "size-step-w": "22px",
      "size-step-h": "4px",
      "radius-8": "8px",
      "radius-pill": "999px",
      radius: "8px",
      "space-16": "16px",
      "size-toolbar": "56px",
      "size-sidebar": "196px",
      "size-sidebar-icon": "72px",
      "size-list-column": "316px",
      "size-chat-column": "760px",
      "size-title": "26px",
      "text-sm": "14px",
      "fs-ui-13": "13px",
      ink: "#1a1a1eff",
      "opacity-disabled": 0.45,
    };
    expect(scaleTokens(tokens, 100)).toEqual(tokens);
    expect(scaleTokens(tokens, 125)).toEqual({
      ...tokens,
      "size-control": "37.5px",
      "size-control-sm": "32.5px",
      "size-control-input": "47.5px",
      "size-table-row": "62.5px",
      "size-step-w": "27.5px",
      "size-step-h": "5px",
      "radius-8": "10px",
      radius: "10px",
      "space-16": "20px",
    });
    expect(scaleTokens(tokens, 90)["size-control"]).toBe("27px");
    expect(scaleTokens(tokens, 110)["size-control"]).toBe("33px");
    expect(textScale(125)).toBe(1.25);
  });

  test("the pixel the views' gaps and paddings are written in is 1px, and the scale multiplies it", () => {
    const light = loadThemes(builtInThemes(), new Map()).themes.get("light");
    expect(light === undefined ? undefined : nshTokens(light).u).toBe("1px");
    expect(scaleTokens({ u: "1px" }, 100)).toEqual({ u: "1px" });
    expect(scaleTokens({ u: "1px" }, 125)).toEqual({ u: "1.25px" });
    expect(scaleTokens({ u: "1px" }, 90)).toEqual({ u: "0.9px" });
  });

  test("a size is chosen into its limits", () => {
    expect(chooseSize({}, "code", 99)).toEqual({ code: { size: SIZE_LIMITS.code.max } });
    expect(chooseSize({ code: { family: "serif" } }, "code", 14)).toEqual({ code: { family: "serif", size: 14 } });
    expect(chooseSize({}, "code", Number.NaN)).toEqual({});
  });
});
