// The app's icon (Settings > App icon): the four looks of ../../desktop/src/logic/appicon.ts. The system holds which
// one the home screen shows and nothing is stored beside it; the app's own module asks and tells it.
import { signal } from "nsh";
import type { ImageAsset } from "nsh";
import { AppIcon } from "nsh-appicon";
import { APP_ICON_DEFAULT, SystemIcon, type AppIconLook } from "../../desktop/src/logic/appicon";
import dark from "./icons/dark.png";
import light from "./icons/light.png";
import paperDark from "./icons/paper-dark.png";
import paper from "./icons/paper.png";

/** Each look's picture for Settings: the files the home screen's icons are made of, square; the page rounds them. */
export const APP_ICON_PICTURES: Readonly<Record<AppIconLook, ImageAsset>> = { light, dark, paper, "paper-dark": paperDark };

/** The look shown chosen. */
export const appIcon = signal<AppIconLook>(APP_ICON_DEFAULT);
/** Whether the system refused the last choice. */
export const appIconRefused = signal(false);

const icon = new SystemIcon({
  chosen: () => AppIcon.chosen(),
  choose: (name) => AppIcon.choose(name),
  show: (look) => appIcon.set(look),
  refused: (refused) => appIconRefused.set(refused),
});

/** Reads the look the system holds. */
export const readAppIcon = (): Promise<void> => icon.read();

/** The person chooses a look. */
export const chooseAppIcon = (look: AppIconLook): Promise<void> => icon.choose(look);
