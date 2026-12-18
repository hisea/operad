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

/**
 * AppKit's traffic lights: three 14px buttons, 23px from one left edge to
 * the next, so the group spans 60px from the close button's left edge to the
 * zoom button's right edge.
 */
export const TRAFFIC_LIGHT_HEIGHT = 14;
export const TRAFFIC_LIGHTS_WIDTH = 60;

/** The sheet's 8px top inset and 1px edge, then half of the 56px toolbar. */
export const TOOLBAR_ROW_CENTRE = 8 + 1 + 56 / 2;

/**
 * The hidden title bar's button position, passed to the window as
 * `titleBar.controlsOffset`: the traffic lights centred across the closed
 * rail (6px on each side) and vertically on the sheet toolbar's first row.
 */
export const WINDOW_TITLE_BAR = {
  style: "hidden",
  height: TITLE_BAR_HEIGHT,
  controlsOffset: {
    x: (SIDEBAR_RAIL_WIDTH - TRAFFIC_LIGHTS_WIDTH) / 2,
    y: TOOLBAR_ROW_CENTRE - TRAFFIC_LIGHT_HEIGHT / 2,
  },
} as const;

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
  return count !== undefined && count > 0 ? `${label}, ${count}` : label;
}
