// The design's icons (desktop/design/system/assets/icons, with the raised look's
// thinner line: 1.9 on the 24 grid, was 2.5; the boards' dots 2.9, was 3.5), as SVG text, and the
// colors filled into them: nsh draws an icon from this text, so neither the
// theme's colors nor `--mark` depend on its SVG renderer knowing CSS `var()`.

export const ICONS = {
  "arrow-down": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M12 5v13.5M6 13l6 6 6-6\"/></svg>",
  "book": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M5 5.5A1.5 1.5 0 0 1 6.5 4H19v13H6.5A1.5 1.5 0 0 0 5 18.5v-13Z\"/><path d=\"M5 18.5A1.5 1.5 0 0 0 6.5 20H19v-3\"/></svg>",
  "bot": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect x=\"3.5\" y=\"8\" width=\"17\" height=\"11.5\" rx=\"2.5\"/><path d=\"M12 3.5V8\"/><path style=\"stroke:var(--mark,currentColor)\" d=\"M9 13v1.5M15 13v1.5\"/></svg>",
  "check": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M4.5 12.5l5 5L19.5 7\"/></svg>",
  "clip": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M17.5 8v7.5a5.5 5.5 0 0 1-11 0V7.5a3.5 3.5 0 0 1 7 0V15\"/></svg>",
  "clock": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><circle cx=\"12\" cy=\"12\" r=\"8.5\"/><path d=\"M12 7.5V12l3 2\"/></svg>",
  "code": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M8.5 8L4.5 12l4 4M15.5 8l4 4-4 4\"/></svg>",
  "copy": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect x=\"9.5\" y=\"9.5\" width=\"11\" height=\"11\" rx=\"2.5\"/><path d=\"M14.5 3.5H6A2.5 2.5 0 0 0 3.5 6v8.5\"/></svg>",
  "down": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M5.5 9.5L12 16l6.5-6.5\"/></svg>",
  "file": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M5 6a2.5 2.5 0 0 1 2.5-2.5H13l6 6V18a2.5 2.5 0 0 1-2.5 2.5h-9A2.5 2.5 0 0 1 5 18z\"/></svg>",
  "gear": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M3.5 8H10M18.5 8h2M3.5 16H6M14.5 16h6\"/><circle style=\"stroke:var(--mark,currentColor)\" cx=\"14.25\" cy=\"8\" r=\"2.75\"/><circle cx=\"10\" cy=\"16\" r=\"2.75\"/></svg>",
  "inbox": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path style=\"stroke:var(--mark,currentColor)\" d=\"M4.5 12.5H8a4 4 0 0 0 8 0h3.5\"/><rect x=\"3.5\" y=\"4.5\" width=\"17\" height=\"15\" rx=\"2.5\"/></svg>",
  "left": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M14.5 5.5L8 12l6.5 6.5\"/></svg>",
  "more": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path stroke-width=\"2.9\" d=\"M5 12h.01M12 12h.01M19 12h.01\"/></svg>",
  "plane": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M20.5 4 3.5 10.7l5.7 2.1 2.1 5.7L20.5 4Z\"/><path d=\"M9.2 12.8 20.5 4\"/></svg>",
  "plus": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M12 5v14M5 12h14\"/></svg>",
  "right": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M9.5 5.5L16 12l-6.5 6.5\"/></svg>",
  "search": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><circle cx=\"11\" cy=\"11\" r=\"6.5\"/><path d=\"m16 16 4 4\"/></svg>",
  "send": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M12 19V5.5M6 11l6-6 6 6\"/></svg>",
  "side": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect x=\"3.5\" y=\"4.5\" width=\"17\" height=\"15\" rx=\"2.5\"/><path d=\"M9.5 5v14\"/></svg>",
  "spark": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M10 6.500c.600 4.200 2.300 5.900 6.500 6.500-4.200.600-5.900 2.300-6.500 6.500-.600-4.200-2.300-5.900-6.500-6.500 4.200-.600 5.900-2.300 6.500-6.500Z\"/><path d=\"M18.500 3.500v4M16.500 5.500h4\"/></svg>",
  "stack": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect x=\"3.5\" y=\"9\" width=\"17\" height=\"10.5\" rx=\"2.5\"/><path style=\"stroke:var(--mark,currentColor)\" d=\"M6 5.5h12\"/></svg>",
  "tasks": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M4 6.5h16M4 17.5h6\"/><path style=\"stroke:var(--mark,currentColor)\" d=\"M4 12h11\"/><path d=\"M14 17.5l2 2 4-4.5\"/></svg>",
  "term": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M4.5 6l6 6-6 6\"/><path style=\"stroke:var(--mark,currentColor)\" d=\"M13.5 18h6\"/></svg>",
  "update": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M12 16.500V8M8.200 11.600L12 7.800l3.800 3.800\"/></svg>",
  "x": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M6.5 6.5l11 11M17.5 6.5l-11 11\"/></svg>",
} as const;

const STATE_SVG = (inner: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
const DISC = '<circle cx="10" cy="10" r="7.9" fill="currentColor" stroke="none"/>';
const CUT = (path: string): string => `<path style="stroke:var(--mark,currentColor)" d="${path}"/>`;

/**
 * The state icons that start a task row, from the raised look's boards (Tasks,
 * TasksDark, Chain): a 20 grid, line 1.5, shown at 16. A disc's glyph is cut
 * out in the `mark` color (the board's `sheet`). Which task gets which is
 * ./stateicon.ts.
 */
export const STATE_ICONS = {
  "state-working": STATE_SVG('<circle cx="10" cy="10" r="7"/><path d="M10 3a7 7 0 0 0 0 14z" fill="currentColor"/>'),
  "state-merging": STATE_SVG('<path d="M5.5 17c0-4.2 4.5-5 4.5-9M14.5 17c0-4.2-4.5-5-4.5-9M10 8V3.4M7.3 6L10 3.3 12.7 6"/>'),
  "state-checking": STATE_SVG('<circle cx="10" cy="10" r="7"/><path d="M10 3a7 7 0 1 0 7 7h-7z" fill="currentColor"/>'),
  "state-reviewing": STATE_SVG('<circle cx="9" cy="9" r="5.6"/><path d="M13.2 13.2L17 17"/>'),
  "state-waiting": STATE_SVG('<circle cx="10" cy="10" r="7" stroke-dasharray="2.6 3.2"/>'),
  "state-queued": STATE_SVG('<circle cx="10" cy="10" r="7"/>'),
  "state-later": STATE_SVG('<circle cx="10" cy="10" r="7"/>'),
  "state-pending": STATE_SVG(DISC + CUT("M10 6v4.6M10 13.7v.1")),
  "state-failed": STATE_SVG(DISC + CUT("M7.3 7.3l5.4 5.4M12.7 7.3l-5.4 5.4")),
  "state-done": STATE_SVG(DISC + CUT("M6.6 10.3l2.3 2.3 4.5-4.9")),
  "state-asking": STATE_SVG(DISC + CUT("M7.9 8a2.2 2.2 0 1 1 3.3 1.9c-.7.4-1.2.9-1.2 1.7M10 14v.1")),
  "state-paused": STATE_SVG('<path d="M7.5 5.4v9.2M12.5 5.4v9.2"/>'),
} as const;
export type StateIconName = keyof typeof STATE_ICONS;
export type IconName = keyof typeof ICONS | StateIconName;

const svgOf = (name: IconName): string => (name in STATE_ICONS ? STATE_ICONS[name as StateIconName] : ICONS[name as keyof typeof ICONS]);

const MARK = /style="stroke:var\(--mark,\s*currentColor\)"/g;

/** A color nsh's SVG reads: `#rrggbbaa` cut to `#rrggbb` when opaque. */
export function svgColor(color: string): string {
  return /^#[0-9a-fA-F]{8}$/.test(color) && color.toLowerCase().endsWith("ff") ? color.slice(0, 7) : color;
}

/**
 * The icon's SVG text in `color`; the one marked stroke of a sidebar icon in
 * `mark` (the current page's, in `now`), else in `color` too.
 */
export function iconSvg(name: IconName, color: string, mark?: string): string {
  return svgOf(name).replace(MARK, `stroke="${svgColor(mark ?? color)}"`).replaceAll("currentColor", svgColor(color));
}

/** The operad mark of the Pair board (an inline SVG there), 1.5 line on the 24 grid. */
export const MARK_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M12 15v-4.6M10 15.7L7.2 10.9M14 15.7l2.8-4.8M5.7 7.6L4.4 5M7.1 7.6L8.4 5"/><circle cx="12" cy="18.2" r="3.2"/><circle cx="6.4" cy="9.2" r="2"/><circle cx="12" cy="8.4" r="2"/><circle cx="17.6" cy="9.2" r="2"/><circle cx="3.8" cy="3.6" r="1.5"/><circle cx="9" cy="3.6" r="1.5"/></svg>';

/** The operad mark as an image source in `color`. */
export function markSource(color: string): string {
  return `data:image/svg+xml,${encodeURIComponent(MARK_SVG.replaceAll("currentColor", svgColor(color)))}`;
}

/** The icon as an image source (a data URI of its SVG text). */
export function iconSource(name: IconName, color: string, mark?: string): string {
  return `data:image/svg+xml,${encodeURIComponent(iconSvg(name, color, mark))}`;
}
