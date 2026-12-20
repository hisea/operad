// The ring beside the model's name in a chat's message field (the boards'
// TaskReview, Chat, Main, Project: a 14px ring of a 16 grid, circle radius 5.6, line
// 2.2): how much of the model's context is used. Pure; the view draws the SVG.
import type { Context } from "../api/operad-api";
import { svgColor } from "./icons";
import { WORDS } from "./words";

/**
 * A ring turns to the warning colour when this share of the window or more is
 * used, that is when 15% or less is left: the limit at which a usage row says a
 * subscription is nearly used up (design system: `warn` is usage that is nearly
 * spent; the MenuBar board shows it at 12% left and not at 44%). The owner
 * settled 85% used on 2026-12-19.
 */
export const NEARLY_USED_UP_PERCENT = 85;

/** What the ring shows for a chat's context. */
export interface ContextRing {
  /** The share used, a whole percent from 0 to 100: over 100 shows as full. */
  readonly percent: number;
  /** The share of the circle drawn, from 0 to 1. */
  readonly fraction: number;
  readonly nearlyUsedUp: boolean;
  /** The tooltip and the accessible name: `Context used: 38%`. */
  readonly label: string;
}

/**
 * The ring of a chat's context, or undefined when the server sent none (an
 * agent that did not say both numbers): there is no ring then, never 0%. A
 * context with no usable window is treated the same.
 */
export function contextRing(context: Context | undefined): ContextRing | undefined {
  if (context === undefined) return undefined;
  const { used, window } = context;
  if (!Number.isFinite(used) || !Number.isFinite(window) || window <= 0 || used < 0) return undefined;
  const fraction = Math.min(1, used / window);
  const percent = Math.round(fraction * 100);
  return {
    percent,
    fraction,
    nearlyUsedUp: fraction * 100 >= NEARLY_USED_UP_PERCENT,
    label: WORDS.contextUsed(percent),
  };
}

/** The ring's label as two columns, as the menu on the model's name draws it (board Composer, state 5): `Context used` and `38%`. Both come from the word of the label. */
export function contextColumns(ring: Pick<ContextRing, "percent" | "label">): { readonly name: string; readonly value: string } {
  const value = `${ring.percent}%`;
  const name = ring.label.endsWith(value) ? ring.label.slice(0, -value.length).replace(/\s*[:：]\s*$/, "") : ring.label;
  return { name, value };
}

/** The theme tokens the ring is drawn in: the track `faint`, the used share `weak`, or `warn` when nearly used up. */
export function ringTokens(ring: Pick<ContextRing, "nearlyUsedUp">): { readonly track: "faint"; readonly arc: "weak" | "warn" } {
  return { track: "faint", arc: ring.nearlyUsedUp ? "warn" : "weak" };
}

const CENTER = 8;
const RADIUS = 5.6;

const coordinate = (value: number): string => String(Math.round(value * 1000) / 1000);

/**
 * The ring's SVG: a track circle in `track`, and over it the used share as an
 * arc from the top, clockwise, round ends, in `arc`. Nothing used draws the
 * track alone; all used draws a whole circle.
 */
export function contextRingSvg(fraction: number, track: string, arc: string): string {
  const share = Math.min(1, Math.max(0, fraction));
  const head = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke-width="2.2" stroke-linecap="round">`;
  const circle = (color: string): string => `<circle cx="${CENTER}" cy="${CENTER}" r="${RADIUS}" stroke="${color}"/>`;
  if (share <= 0) return `${head}${circle(track)}</svg>`;
  if (share >= 1) return `${head}${circle(arc)}</svg>`;
  const angle = share * 2 * Math.PI;
  const x = CENTER + RADIUS * Math.sin(angle);
  const y = CENTER - RADIUS * Math.cos(angle);
  const large = share > 0.5 ? 1 : 0;
  const path = `<path d="M${CENTER} ${coordinate(CENTER - RADIUS)}A${RADIUS} ${RADIUS} 0 ${large} 1 ${coordinate(x)} ${coordinate(y)}" stroke="${arc}"/>`;
  return `${head}${circle(track)}${path}</svg>`;
}

/** The ring as an image source (a data URI of its SVG text). */
export function contextRingSource(fraction: number, track: string, arc: string): string {
  return `data:image/svg+xml,${encodeURIComponent(contextRingSvg(fraction, svgColor(track), svgColor(arc)))}`;
}
