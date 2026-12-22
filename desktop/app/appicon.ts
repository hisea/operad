// The app's icon (../src/logic/appicon.ts) as a signal, its choice kept in desktop.json, and the running app's icon
// set through the app's own module: nsh sets it once, from nsh.json, and has no call that changes it.
import { platform, signal } from "nsh";
import type { ImageAsset } from "nsh";
import { AppIcon } from "nsh-appicon";
import dark from "./icons/dark.png";
import light from "./icons/light.png";
import paperDark from "./icons/paper-dark.png";
import paper from "./icons/paper.png";
import { APP_ICON_DEFAULT, RunningIcon, type AppIconLook } from "../src/logic/appicon";
import { ChoiceStore } from "../src/logic/choicestore";
import { readAppIcon, writeAppIcon } from "./ports";

/** Only a Mac has a running app's icon to change. */
export const appIconListed = platform.os === "macos";

/** Each look's picture, for the Dock and for Settings: `../assets/icon/<look>/AppIcon-macos-1024.png`, copied as an app ships only files of its own folder. */
export const APP_ICON_PICTURES: Readonly<Record<AppIconLook, ImageAsset>> = { light, dark, paper, "paper-dark": paperDark };

/** The look chosen. */
export const appIcon = signal<AppIconLook>(APP_ICON_DEFAULT);

const running = new RunningIcon({
  read: async (look) => new Uint8Array(await (await fetch(APP_ICON_PICTURES[look].url)).arrayBuffer()),
  set: (picture) => AppIcon.set(picture),
});

const store = new ChoiceStore<AppIconLook>(APP_ICON_DEFAULT, readAppIcon, writeAppIcon, (look) => {
  appIcon.set(look);
  void running.show(look);
});

/** Reads the choice from desktop.json and shows it, at every start. */
export async function loadAppIcon(): Promise<void> {
  if (appIconListed) await store.load();
}

/** The person chooses a look: the Dock and the app switcher follow at once, and desktop.json keeps it. */
export function chooseAppIcon(look: AppIconLook): void {
  store.change(() => look);
}
