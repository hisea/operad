// How much of what is behind the window shows through the sidebar (Settings >
// Theme, "Transparency"): one number from 0 to 100, kept in `desktop.json` as
// `transparency`, and the look of the window's ground it makes.
//
// The slider's path (owner, 2026-12-20; every step to the right shows at least
// as much of what is behind as the step before):
//
// - 0, the left end: the ground opaque, no material.
// - 1 to 50: the `sidebar` material under the ground at a falling alpha, from
//   100% to 68%. 50 is the default and exactly the look the app had before
//   the setting: the `sidebar` material under `bg-ground/68` (`GLASS_PERCENT`).
// - 51 to 100: the material gives way to glass, under a wash that thins to the
//   right. On a light ground the wash goes from 68% to 56% while its color is
//   mixed toward white up to 0.55, and the glass takes the ground's tint from
//   0 up to 0.28 (the trial's look C). On a
//   dark ground the glass has no tint and the wash goes from 83% to 72%: a tint
//   costs more contrast than it shows, and a wash that rose to the right made
//   the slider show the most near its middle. On macOS 26 and later the glass
//   is Liquid Glass on the root view; before it, the `underWindowBackground`
//   blur (Nex's `glassBackdrop`), where a dark ground's wash goes from 65% to
//   55%. Never a see-through ground without blur. A backdrop wins over
//   `glassEffect`, so one look sets only one of them.
import { parseColor, type Rgba } from "./theme";

export const TRANSPARENCY_DEFAULT = 50;
export const TRANSPARENCY_MIN = 0;
export const TRANSPARENCY_MAX = 100;

export function isTransparency(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= TRANSPARENCY_MIN && value <= TRANSPARENCY_MAX;
}

/** The value a screen reader's increment (1) or decrement (-1) asks for, held to 0..100; any other action changes nothing. */
export function nudgedTransparency(value: number, action: string): number {
  const delta = action === "increment" ? 1 : action === "decrement" ? -1 : 0;
  return Math.min(TRANSPARENCY_MAX, Math.max(TRANSPARENCY_MIN, value + delta));
}

/** The wash of the window's ground over the `sidebar` material at the default, in percent: the frame's glass (`.op-glass`). */
export const GLASS_PERCENT = 68;

/**
 * The glass's part of the slider, on a light ground and on a dark one: the
 * wash's alpha just right of the default and at 100 over Liquid Glass (`glass`)
 * and over the blur before macOS 26 (`blur`), the glass's tint at 100 (it starts
 * at none), and how far the wash's color is mixed toward white at 100. The older
 * blur lets less through than the glass, so a dark ground's wash over it is
 * thinner. The right end keeps the weakest text at 4.5:1 or more (see the test).
 */
const GLASS = {
  light: { glass: { from: GLASS_PERCENT / 100, to: 0.56 }, blur: { from: GLASS_PERCENT / 100, to: 0.56 }, tint: 0.28, white: 0.55 },
  dark: { glass: { from: 0.83, to: 0.72 }, blur: { from: 0.65, to: 0.55 }, tint: 0, white: 0 },
} as const;

export interface SidebarLook {
  /** The window's own material. */
  readonly windowBackdrop: "none" | "sidebar";
  readonly transparent: boolean;
  /** The root view's macOS material; none when the root draws glass or is opaque. */
  readonly backdrop?: { readonly material: "sidebar" | "underWindowBackground"; readonly blending: "behindWindow" };
  /** The root view's ground class; none when its style paints the ground. */
  readonly groundClass: string;
  /** The root view's style. */
  readonly style: { readonly glassEffect?: "regular"; readonly glassTintColor?: string; readonly backgroundColor?: string };
}

/** Whether a macOS version (`platform.version`, "26.1") has Liquid Glass. */
export function hasLiquidGlass(version: string): boolean {
  return Number.parseInt(version, 10) >= 26;
}

/** Whether a ground reads as light, as the trial decided it. */
function isLight(ground: Rgba): boolean {
  return 0.2126 * ground.r * 255 + 0.7152 * ground.g * 255 + 0.0722 * ground.b * 255 >= 128;
}

function css(r: number, g: number, b: number, alpha: number): string {
  const byte = (channel: number): number => Math.round(Math.min(1, Math.max(0, channel)) * 255);
  return `rgba(${byte(r)}, ${byte(g)}, ${byte(b)}, ${Math.round(alpha * 1000) / 1000})`;
}

/** The look of the window's ground and the sidebar for a slider value, on the theme's `ground` (a CSS color). */
export function sidebarLook(value: number, ground: string, glass: boolean): SidebarLook {
  const at = Math.min(TRANSPARENCY_MAX, Math.max(TRANSPARENCY_MIN, Math.round(value)));
  if (at === TRANSPARENCY_MIN) return { windowBackdrop: "none", transparent: false, groundClass: "bg-ground", style: {} };
  if (at <= TRANSPARENCY_DEFAULT) {
    const percent = Math.round(100 - ((100 - GLASS_PERCENT) * at) / TRANSPARENCY_DEFAULT);
    return {
      windowBackdrop: "sidebar",
      transparent: false,
      backdrop: { material: "sidebar", blending: "behindWindow" },
      groundClass: `bg-ground/${percent}`,
      style: {},
    };
  }
  const base = parseColor(ground) ?? { r: 0.9, g: 0.9, b: 0.92, a: 1 };
  const range = GLASS[isLight(base) ? "light" : "dark"];
  const u = (at - TRANSPARENCY_DEFAULT) / (TRANSPARENCY_MAX - TRANSPARENCY_DEFAULT);
  const mix = range.white * u;
  const { from, to } = glass ? range.glass : range.blur;
  const alpha = from + (to - from) * u;
  const wash = css(base.r * (1 - mix) + mix, base.g * (1 - mix) + mix, base.b * (1 - mix) + mix, alpha);
  if (!glass) {
    return { windowBackdrop: "none", transparent: true, backdrop: { material: "underWindowBackground", blending: "behindWindow" }, groundClass: "", style: { backgroundColor: wash } };
  }
  return {
    windowBackdrop: "none",
    transparent: true,
    groundClass: "",
    style: { glassEffect: "regular", glassTintColor: css(base.r, base.g, base.b, range.tint * u), backgroundColor: wash },
  };
}
