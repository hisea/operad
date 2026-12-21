// How much of what is behind the window shows through the sidebar (Settings >
// Theme, "Transparency"): one number from 0 to 100, kept in `desktop.json` as
// `transparency`, and the look of the window's ground it makes.
//
// The slider's path (owner, 2026-12-20; trial 261220-u67d, look C):
//
// - 0, the left end: the ground opaque, no material.
// - 1 to 50: the `sidebar` material under the ground at a falling alpha, from
//   100% to 68%. 50 is the default and exactly the look the app had before
//   the setting: the `sidebar` material under `bg-ground/68`.
// - 51 to 100: the material gives way to glass, the wash over it thins and the
//   glass tints toward Nex's values at 100 (the trial's look C). On macOS 26
//   and later that is Liquid Glass on the root view with the theme's ground as
//   its tint; before it, the `underWindowBackground` blur (Nex's
//   `glassBackdrop`), never a see-through ground without blur. A backdrop wins
//   over `glassEffect`, so one look sets only one of them.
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

/** Today's wash over the `sidebar` material, in percent: the look at the default. */
const TODAY_PERCENT = 68;

/**
 * Look C of the trial at 100, on a light ground and on a dark one: the glass's
 * tint, the wash's alpha, and how far the wash's color is mixed toward white.
 */
const END = {
  light: { tint: 0.28, wash: 0.56, white: 0.55 },
  // The trial's dark wash of 0.66 left the weakest text at 3.9:1, under 4.5:1; at 0.75 it measures 4.7:1 or more on real windows (see the test).
  dark: { tint: 0.65, wash: 0.75, white: 0 },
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
    const percent = Math.round(100 - ((100 - TODAY_PERCENT) * at) / TRANSPARENCY_DEFAULT);
    return {
      windowBackdrop: "sidebar",
      transparent: false,
      backdrop: { material: "sidebar", blending: "behindWindow" },
      groundClass: `bg-ground/${percent}`,
      style: {},
    };
  }
  const base = parseColor(ground) ?? { r: 0.9, g: 0.9, b: 0.92, a: 1 };
  const end = END[isLight(base) ? "light" : "dark"];
  const u = (at - TRANSPARENCY_DEFAULT) / (TRANSPARENCY_MAX - TRANSPARENCY_DEFAULT);
  const mix = end.white * u;
  const alpha = TODAY_PERCENT / 100 + (end.wash - TODAY_PERCENT / 100) * u;
  const wash = css(base.r * (1 - mix) + mix, base.g * (1 - mix) + mix, base.b * (1 - mix) + mix, alpha);
  if (!glass) {
    return { windowBackdrop: "none", transparent: true, backdrop: { material: "underWindowBackground", blending: "behindWindow" }, groundClass: "", style: { backgroundColor: wash } };
  }
  return {
    windowBackdrop: "none",
    transparent: true,
    groundClass: "",
    style: { glassEffect: "regular", glassTintColor: css(base.r, base.g, base.b, end.tint * u), backgroundColor: wash },
  };
}
