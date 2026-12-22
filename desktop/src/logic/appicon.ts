// The app's icon (Settings > App icon): one of the operad mark's four looks. The
// desktop keeps it in `desktop.json` as `appIcon`, and the running app's icon
// follows it; the packaged app's own icon is the dark one (`icon` in
// app/nsh.json), so the Dock shows that while the app is not running. The phone
// keeps nothing of its own: the system holds the name of the alternate icon it
// shows, and the dark one is the app's own.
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

/** The looks a phone app is packaged with besides its own: every one but the default. */
export const ALTERNATE_APP_ICONS: readonly AppIconLook[] = APP_ICONS.filter((look) => look !== APP_ICON_DEFAULT);

/** The name a phone's system knows a look by: the alternate icon's, or null for the app's own. */
export function alternateIconName(look: AppIconLook): string | null {
  return look === APP_ICON_DEFAULT ? null : look;
}

/** The look of the name the system holds; a name this app has no look for is shown as its own icon. */
export function lookOfAlternateIcon(name: string | null): AppIconLook {
  return isAppIcon(name) ? name : APP_ICON_DEFAULT;
}

export interface SystemIconPorts {
  /** The name of the alternate icon the system shows; null for the app's own. */
  readonly chosen: () => Promise<string | null>;
  /** Asks the system for an icon by name; rejects when it refuses. */
  readonly choose: (name: string | null) => Promise<void>;
  /** The look Settings shows chosen. */
  readonly show: (look: AppIconLook) => void;
  /** Whether the last choice was refused. */
  readonly refused: (refused: boolean) => void;
}

/** A phone app's icon. What the system holds is the truth: a choice is shown at once, then what the system says. */
export class SystemIcon {
  private look: AppIconLook = APP_ICON_DEFAULT;

  constructor(private readonly ports: SystemIconPorts) {}

  private show(look: AppIconLook): void {
    this.look = look;
    this.ports.show(look);
  }

  /** Shows the look the system holds. Never rejects: a system that does not say leaves the one shown. */
  async read(): Promise<void> {
    try {
      this.show(lookOfAlternateIcon(await this.ports.chosen()));
    } catch {
      // Nothing to show in its place.
    }
  }

  /** The person chooses a look. Never rejects: a refusal puts the choice back and is told. */
  async choose(look: AppIconLook): Promise<void> {
    const before = this.look;
    // The system tells the person of every change it is asked for, so the chosen one is not asked for again.
    if (look === before) return;
    this.ports.refused(false);
    this.show(look);
    try {
      await this.ports.choose(alternateIconName(look));
    } catch {
      this.show(before);
      this.ports.refused(true);
    }
    await this.read();
  }
}
