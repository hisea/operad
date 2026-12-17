import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Choice } from "../logic/host";
import { choiceOf, withChoice } from "../logic/settings";

/** The app's settings: which server it uses. The token is not here (see `secrets.ts`). */
export interface SettingsStore {
  read(): Choice;
  write(choice: Choice): void;
}

/**
 * The settings folder of the old operad-desktop app, per system (the old app is
 * retired). Its `settings.json` is in the old app's format; this app keeps its
 * own `desktop.json` beside it and leaves the old app's files alone.
 */
export function settingsFolder(
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): string {
  if (platform === "darwin") return join(home, "Library", "Application Support", "operad-desktop");
  if (platform === "win32") return join(env["APPDATA"] ?? join(home, "AppData", "Roaming"), "operad-desktop");
  return join(env["XDG_CONFIG_HOME"] ?? join(home, ".config"), "operad-desktop");
}

export function settingsPath(folder: string = settingsFolder()): string {
  return join(folder, "desktop.json");
}

function readFile(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** Settings kept in a JSON file; a missing or unreadable file means this computer's server. */
export function fileSettings(path: string = settingsPath()): SettingsStore {
  return {
    read() {
      return choiceOf(readFile(path));
    },
    write(choice) {
      const next = withChoice(readFile(path), choice);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, next);
    },
  };
}
