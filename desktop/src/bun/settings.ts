import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Choice } from "../shared/host";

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

type SettingsFile = Record<string, unknown>;

function readFile(path: string): SettingsFile {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as SettingsFile;
  } catch {
    // No file, or not JSON: the defaults.
  }
  return {};
}

/** Settings kept in a JSON file; a missing or unreadable file means this computer's server. */
export function fileSettings(path: string = settingsPath()): SettingsStore {
  return {
    read() {
      const address = readFile(path).address;
      if (typeof address === "string" && address !== "") return { kind: "remote", address };
      return { kind: "local" };
    },
    write(choice) {
      const next = { ...readFile(path) };
      if (choice.kind === "remote") next.address = choice.address;
      else delete next.address;
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
    },
  };
}
