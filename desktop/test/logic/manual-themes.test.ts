/** What the manual says of theme files (settings-theme.md), against the app's own reader of them. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { builtInFiles, loadThemes, OPTIONAL_TOKENS, type ThemeSet } from "../../src/logic/theme";

type Groups = Record<string, Record<string, unknown>>;

const builtIn = (id: string): Groups =>
  JSON.parse(readFileSync(new URL(`../../themes/${id}.tokens.json`, import.meta.url).pathname, "utf8")) as Groups;
const BUILT_INS = builtInFiles({ light: builtIn("light"), dark: builtIn("dark"), paper: builtIn("paper"), "paper-dark": builtIn("paper-dark") });
const PAGE = readFileSync(new URL("../../../docs/user/settings-theme.md", import.meta.url).pathname, "utf8");

const load = (id: string, theme: unknown): ThemeSet => loadThemes(BUILT_INS, new Map([[`${id}.tokens`, JSON.stringify(theme)]]));

/** The light theme's tokens as a theme that extends nothing, without the ones named. */
function standalone(without: readonly string[]): Groups {
  const theme = builtIn("light");
  delete theme["$extensions"];
  for (const path of without) {
    const [group = "", name = ""] = path.split(".");
    delete theme[group]?.[name];
  }
  return theme;
}

describe("the tokens a theme must give", () => {
  test("with extends, or named after a built-in theme, only what it changes: the page's example is taken", () => {
    expect(PAGE).toContain("- **With `extends`**, only the ones it changes.");
    const example: unknown = JSON.parse(/```json mine\.tokens\n([\s\S]*?)```/u.exec(PAGE)?.[1] ?? "");
    expect(load("mine", example).refused).toEqual([]);
    const change = { color: { now: { $value: "#0a6b5e" } } };
    expect(load("light", change).refused).toEqual([]);
    expect(load("mine", change).refused).toHaveLength(1);
  });

  test("without it, all but the three the page names, which then are the lift ones", () => {
    const rule = PAGE.split("\n").find((line) => line.startsWith("- **Without it**")) ?? "";
    const named = [...rule.matchAll(/`([a-z]+\.[a-z]+)`/gu)].map((match) => match[1] ?? "");
    expect(named.filter((path) => !path.endsWith(".lift")).sort()).toEqual([...OPTIONAL_TOKENS].sort());
    const set = load("mine", standalone(OPTIONAL_TOKENS));
    expect(set.refused).toEqual([]);
    const theme = set.themes.get("mine");
    if (theme === undefined) throw new Error("no theme");
    expect([theme.color.menu, theme.surface.menu, theme.shadow.card]).toEqual([theme.color.lift, theme.surface.lift, theme.shadow.lift]);
    expect(load("mine", standalone(["color.edge"])).refused).toHaveLength(1);
  });
});

test("every value the page gives for a shape is taken by the app, and one of another group is not", () => {
  const shape = (name: string): readonly string[] => {
    const line = PAGE.split("\n").find((one) => one.startsWith(`- \`<${name}>\` (`)) ?? "";
    return [...line.slice(line.indexOf("): ")).matchAll(/`([^`]+)`/gu)].map((match) => match[1] ?? "");
  };
  const refusals = (group: string, token: string, value: unknown): readonly string[] =>
    load("mine", { $extensions: { "io.operad.desktop": { extends: "light" } }, [group]: { [token]: { $value: value } } }).refused;
  // The forms are given with letters for the digits; a digit stands for each here.
  const digits = (value: string): string => (/^#[rgba]+$/u.test(value) ? value.replaceAll(/[rgba]/gu, "8") : value);
  const colors = shape("color").map(digits);
  expect(colors).toHaveLength(7);
  // edge has no text on it, so no contrast is asked of it.
  expect(colors.flatMap((value) => refusals("color", "edge", value))).toEqual([]);
  expect(shape("font family").flatMap((value) => refusals("font", "read", value.startsWith("{") ? value : JSON.parse(value)))).toEqual([]);
  expect(shape("size").flatMap((value) => refusals("size", "toolbar", value.startsWith("{ ") ? JSON.parse(value) : value))).toEqual([]);
  expect(refusals("opacity", "disabled", 0.5)).toEqual([]);
  expect(refusals("opacity", "disabled", 1.5)).toHaveLength(1);
  const layer = shape("shadow").find((value) => value.startsWith("0 ")) ?? "";
  for (const value of [layer, `inset ${layer}, 0 1px #abc`, "0 0 0 1px rgb(0,0,0)", "{shadow.lift}"]) expect(refusals("shadow", "pop", value)).toEqual([]);
  expect(refusals("color", "edge", "{surface.lift}")).toHaveLength(1);
});
