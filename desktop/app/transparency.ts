// The sidebar's transparency (../src/logic/sidebarglass.ts) as a signal, and its choice kept in desktop.json: the
// slider of Settings > Theme changes it and the window's ground follows at once. It is read before the window opens.
import { platform, signal } from "nsh";
import { ChoiceStore } from "../src/logic/choicestore";
import { hasLiquidGlass, sidebarLook, TRANSPARENCY_DEFAULT, type SidebarLook } from "../src/logic/sidebarglass";
import { readTransparency, writeTransparency } from "./ports";
import { currentTheme } from "./theme";

export const transparency = signal<number>(TRANSPARENCY_DEFAULT);
const store = new ChoiceStore<number>(TRANSPARENCY_DEFAULT, readTransparency, writeTransparency, (next) => transparency.set(next));

/** Reads the choice from desktop.json. */
export async function loadTransparency(): Promise<void> {
  await store.load();
}

/** The person moves the slider: the window follows at once, and desktop.json keeps the value. */
export function chooseTransparency(next: number): void {
  store.change(() => next);
}

/** The window's ground and sidebar look now, for the chosen theme. */
export const windowLook = (): SidebarLook => (platform.os !== "macos" ? ELSEWHERE : look());

/** Other systems keep the solid ground and the window's `sidebar` material, as before. */
const ELSEWHERE: SidebarLook = { windowBackdrop: "sidebar", transparent: false, groundClass: "bg-ground", style: {} };

const look = (): SidebarLook => sidebarLook(transparency(), currentTheme().color.ground, hasLiquidGlass(platform.version));
