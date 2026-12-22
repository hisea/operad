// The app's icon (Settings > App icon): one of the operad mark's four looks,
// kept in `desktop.json` as `appIcon`, and the running app's icon that follows
// it. The packaged app's own icon is the dark one (`icon` in app/nsh.json), so
// the Dock shows that while the app is not running.
import { WORDS } from "./words";

/** The looks, in the order Settings offers them: the built-in themes' ids. */
export const APP_ICONS = ["light", "dark", "paper", "paper-dark"] as const;
export type AppIconLook = (typeof APP_ICONS)[number];
export const APP_ICON_DEFAULT: AppIconLook = "dark";

export function isAppIcon(value: unknown): value is AppIconLook {
  return APP_ICONS.some((look) => look === value);
}

/** A look's name: the theme's of the same id, in the language in use. */
export function appIconName(look: AppIconLook): string {
  if (look === "light") return WORDS.themeLight;
  if (look === "dark") return WORDS.themeDark;
  return look === "paper" ? WORDS.themePaper : WORDS.themePaperDark;
}

export interface AppIconPorts {
  /** The bytes of a look's picture. */
  readonly read: (look: AppIconLook) => Promise<Uint8Array>;
  /** Makes a picture the running app's icon. */
  readonly set: (picture: Uint8Array) => Promise<void>;
}

/** The running app's icon: the last look asked for wins, however long the pictures take to read. */
export class RunningIcon {
  private wanted: AppIconLook | undefined;

  constructor(private readonly ports: AppIconPorts) {}

  /** Shows a look in the Dock and the app switcher. Never rejects: an icon that cannot be set leaves the one shown. */
  async show(look: AppIconLook): Promise<void> {
    this.wanted = look;
    try {
      const picture = await this.ports.read(look);
      if (this.wanted === look) await this.ports.set(picture);
    } catch {
      // The choice is kept all the same, and is tried again at the next start.
    }
  }
}
