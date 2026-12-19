/**
 * The sidebar's state logic, apart from how it is drawn: whether it shows as
 * the 72px rail (when closed by the person or in a narrow window), how toggling
 * updates and persists the choice, a project's initial square on the rail, and
 * the accessible labels of the toggle button and rail items.
 */
import { WORDS } from "./words";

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
  return count !== undefined && count > 0 ? `${label}, ${count}` : label;
}
