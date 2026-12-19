/**
 * The sidebar's state logic, apart from how it is drawn: whether it shows as
 * the 72px rail (when closed by the person or in a narrow window), how toggling
 * updates and persists the choice, a project's initial square on the rail, and
 * the accessible labels of the toggle button and rail items.
 */
import { WORDS } from "./words";

/** The width of the closed rail, `--size-sidebar-icon` (72px). */
export const SIDEBAR_RAIL_WIDTH = 72;

/** The hidden title bar's height, the sidebar's first row (52px). */
export const TITLE_BAR_HEIGHT = 52;

/** Left padding of the open sidebar (`pl-3` on the nav). */
export const SIDEBAR_OPEN_PADDING_X = 12;

/** Extra left padding of the open title row (`pl-1.5`). */
export const TITLE_ROW_PADDING_X = 6;

/**
 * AppKit's traffic lights: three 14px buttons, 23px from one left edge to
 * the next, so the group spans 60px from the close button's left edge to the
 * zoom button's right edge.
 */
export const TRAFFIC_LIGHT_HEIGHT = 14;
export const TRAFFIC_LIGHTS_WIDTH = 60;

export interface WindowTitleBarOptions {
  readonly style: "hidden";
  readonly height: number;
  readonly controlsOffset?: { readonly x: number; readonly y: number };
}

/**
 * nsh's `controlsOffset` is the close button's top-left corner from the
 * window's top-left. Vertical centre is the 52px title row that holds the
 * sidebar toggle when open. Horizontal: the open nav's left padding plus the
 * title row's, or the 60px group centred in the 72px rail when closed.
 */
export function trafficLightsOffset(closed: boolean): { readonly x: number; readonly y: number } {
  return {
    x: closed
      ? (SIDEBAR_RAIL_WIDTH - TRAFFIC_LIGHTS_WIDTH) / 2
      : SIDEBAR_OPEN_PADDING_X + TITLE_ROW_PADDING_X,
    y: TITLE_BAR_HEIGHT / 2 - TRAFFIC_LIGHT_HEIGHT / 2,
  };
}

/**
 * The window's hidden title bar: 52px tall everywhere, with the
 * `controlsOffset` only on macOS. nsh applies a new offset when `titleBar`
 * changes (`WindowRef.set` / the Window attribute). On Windows nsh reads an
 * offset as an inset from the top-right with as much room below the caption
 * buttons, so Windows keeps its own placement until an inset of its own is
 * chosen.
 */
export function windowTitleBar(os: string, closed: boolean): WindowTitleBarOptions {
  const titleBar = { style: "hidden", height: TITLE_BAR_HEIGHT } as const;
  if (os !== "macos") return titleBar;
  return {
    ...titleBar,
    controlsOffset: trafficLightsOffset(closed),
  };
}

export interface SidebarState {
  /** The person's remembered wide-window choice (`desktop.json`). */
  readonly savedClosed: boolean;
  /** Temporary override when the person opens the sidebar in a narrow window. */
  readonly narrowOpen: boolean;
}

export function initialSidebarState(savedClosed: boolean): SidebarState {
  return { savedClosed, narrowOpen: false };
}

/** Whether the sidebar shows as the 72px rail. */
export function sidebarClosed(state: SidebarState, narrow: boolean): boolean {
  return narrow ? !state.narrowOpen : state.savedClosed;
}

/**
 * Toggle the sidebar open or closed. On a wide window this changes and
 * persists the remembered choice; on a narrow window it toggles temporarily
 * without overwriting the saved choice.
 */
export function toggleSidebar(
  state: SidebarState,
  narrow: boolean,
): { readonly state: SidebarState; readonly persist?: boolean } {
  if (narrow) {
    return { state: { ...state, narrowOpen: !state.narrowOpen } };
  }
  const savedClosed = !state.savedClosed;
  return { state: { savedClosed, narrowOpen: false }, persist: savedClosed };
}

/**
 * Applies a saved choice read from `desktop.json` against toggles made before
 * the read resolved: a saved toggle wins, a temporary narrow toggle does not.
 */
export class SidebarLoad {
  private touched = false;

  /** The saved choice to apply, or undefined when a saved toggle already won. */
  loaded(savedClosed: boolean): boolean | undefined {
    return this.touched ? undefined : savedClosed;
  }

  /** Records a toggle; only a saved toggle marks the sidebar touched. */
  toggle(next: { readonly persist?: boolean }): void {
    if (next.persist !== undefined) this.touched = true;
  }
}

/** The single uppercase initial shown in a project's square on the rail. */
export function projectInitial(name: string): string {
  const first = Array.from(name.trim())[0];
  return first === undefined ? "" : first.toUpperCase();
}

/** The toggle button's accessible label (ADR 0002 D2). */
export function sidebarToggleLabel(closed: boolean): string {
  return closed ? WORDS.showSidebar : WORDS.hideSidebar;
}

/** The accessible label of a rail item: its name, with the count when > 0. */
export function railItemLabel(label: string, count?: number): string {
  return count !== undefined && count > 0 ? WORDS.joined([label, String(count)]) : label;
}
