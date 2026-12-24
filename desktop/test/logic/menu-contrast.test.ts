// The highlight of a row on a `menu` ground (owner, 2026-12-23): the colors the shared classes of `menurow.ts` name,
// drawn over `menu` in the four themes. The ground of a row shows against `menu`, and its text stays at 4.5:1.
import { describe, expect, test } from "bun:test";
import { builtInThemes } from "../../src/logic/builtin-themes";
import { BUTTON_WEAK, ITEM_WEAK, MENU_BUTTON, MENU_HOVER, MENU_ITEM, MENU_ON, menuMark, menuWeak } from "../../src/logic/menurow";
import { contrastRatio, loadThemes, over, parseColor, type ColorToken, type ResolvedTheme, type Rgba } from "../../src/logic/theme";

const set = loadThemes(builtInThemes(), new Map());
const IDS = ["light", "dark", "paper", "paper-dark"] as const;

function themeOf(id: string): ResolvedTheme {
  const theme = set.themes.get(id);
  if (theme === undefined) throw new Error(`no theme ${id}`);
  return theme;
}

function colorOf(theme: ResolvedTheme, token: string): Rgba {
  const color = parseColor(theme.color[token as ColorToken]);
  if (color === undefined) throw new Error(`unreadable ${token}`);
  return color;
}

/** The one class of `classes` under `variant` ("" for none) that starts with `prefix`, without both. */
function classOf(classes: string, variant: string, prefix: "bg-" | "text-"): string {
  for (const name of classes.split(" ")) {
    const at = name.lastIndexOf(":");
    const rest = name.slice(at + 1);
    if (name.slice(0, at + 1) === variant && rest.startsWith(prefix)) return rest.slice(prefix.length);
  }
  throw new Error(`no ${variant}${prefix} class in "${classes}"`);
}

/** The ground a `bg-` class (`ink/10`, `fill`) makes on `menu`. */
function ground(theme: ResolvedTheme, classes: string, variant: string): Rgba {
  const [token = "", percent] = classOf(classes, variant, "bg-").split("/");
  const color = colorOf(theme, token);
  return over(percent === undefined ? color : { ...color, a: Number(percent) / 100 }, colorOf(theme, "menu"));
}

const textRatio = (theme: ResolvedTheme, token: string, back: Rgba): number => contrastRatio(over(colorOf(theme, token), back), back);

/** Every line that fails, so one run says all of them. */
const below = (checks: readonly (readonly [string, number, number])[]): string[] =>
  checks.filter(([, value, min]) => value < min).map(([name, value, min]) => `${name}: ${value.toFixed(3)} < ${min}`);

describe("a row on a menu ground", () => {
  test("the chosen row shows against menu at 1.2:1 or more, and apart from a row under the mouse, in all four themes", () => {
    const checks: [string, number, number][] = [];
    for (const id of IDS) {
      const theme = themeOf(id);
      const menu = colorOf(theme, "menu");
      for (const [name, classes, variant] of [["chosen", MENU_ON, ""], ["item", MENU_ITEM, "focus:"], ["button", MENU_BUTTON, "focus-visible:"]] as const) {
        const on = ground(theme, classes, variant);
        const hover = ground(theme, classes === MENU_ON ? MENU_HOVER : classes, "hover:");
        checks.push([`${id} ${name} on menu`, contrastRatio(on, menu), 1.2]);
        checks.push([`${id} hovered on menu`, contrastRatio(hover, menu), 1.1]);
        checks.push([`${id} ${name} on hovered`, contrastRatio(on, hover), 1.05]);
      }
    }
    expect(below(checks)).toEqual([]);
  });

  test("its text is at 4.5:1: the ink, the grey that steps up with the row, and the marked letters", () => {
    const checks: [string, number, number][] = [];
    for (const id of IDS) {
      const theme = themeOf(id);
      const on = ground(theme, MENU_ON, "");
      const hover = ground(theme, MENU_HOVER, "hover:");
      const texts: readonly (readonly [string, string, Rgba])[] = [
        ...["ink", "mid", "warn"].flatMap((token) => [["chosen", token, on], ["hovered", token, hover]] as const),
        ["chosen weak", classOf(menuWeak(true), "", "text-"), on],
        ["hovered weak", classOf(menuWeak(false), "", "text-"), hover],
        ["focused item's weak", classOf(ITEM_WEAK, "group-focus:", "text-"), ground(theme, MENU_ITEM, "focus:")],
        ["focused button's weak", classOf(BUTTON_WEAK, "group-focus-visible:", "text-"), ground(theme, MENU_BUTTON, "focus-visible:")],
        ["chosen mark", classOf(menuMark(true), "", "text-"), on],
        ["hovered mark", classOf(menuMark(false), "group-hover:", "text-"), hover],
        ["mark at rest", classOf(menuMark(false), "", "text-"), colorOf(theme, "menu")],
      ];
      for (const [name, token, back] of texts) checks.push([`${id} ${name} ${token}`, textRatio(theme, token, back), 4.5]);
    }
    expect(below(checks)).toEqual([]);
  });
});
