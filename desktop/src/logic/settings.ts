/**
 * The app's settings file, `desktop.json` in the old operad-desktop app's
 * settings folder: which server the app uses. The token is not here (it is in
 * the keychain). Other keys in the file are kept as they are.
 */
import type { Choice } from "./host";
import { isLanguageChoice, type LanguageChoice } from "./language";

type SettingsFile = Record<string, unknown>;

function parsed(text: string | undefined): SettingsFile {
  if (text === undefined) return {};
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as SettingsFile;
  } catch {
    // Not JSON: the defaults.
  }
  return {};
}

/** The choice the file holds; a missing or unreadable file means this computer's server. */
export function choiceOf(text: string | undefined): Choice {
  const address = parsed(text).address;
  if (typeof address === "string" && address !== "") return { kind: "remote", address };
  return { kind: "local" };
}

/** The file's text with `choice` in it, every other key kept. */
export function withChoice(text: string | undefined, choice: Choice): string {
  const next = { ...parsed(text) };
  if (choice.kind === "remote") next.address = choice.address;
  else delete next.address;
  return `${JSON.stringify(next, null, 2)}\n`;
}

/** Whether the app asked the person about this computer's server before. */
export function askedOf(text: string | undefined): boolean {
  return parsed(text).askedService === true;
}

/** The file's text noting that the person was asked, every other key kept. */
export function withAsked(text: string | undefined): string {
  return `${JSON.stringify({ ...parsed(text), askedService: true }, null, 2)}\n`;
}

/** Whether the sidebar is saved as closed to the 72px rail; defaults to open (false). */
export function sidebarClosedOf(text: string | undefined): boolean {
  return parsed(text).sidebarClosed === true;
}

/** The file's text with the sidebar choice in it, every other key kept. */
export function withSidebarClosed(text: string | undefined, closed: boolean): string {
  return `${JSON.stringify({ ...parsed(text), sidebarClosed: closed }, null, 2)}\n`;
}

/** The file's text with the theme chosen for `scheme`, the other scheme's choice and every other key kept. */
export function withThemeChoice(text: string | undefined, scheme: "light" | "dark", id: string): string {
  const file = parsed(text);
  const theme = typeof file.theme === "object" && file.theme !== null && !Array.isArray(file.theme) ? (file.theme as SettingsFile) : {};
  return `${JSON.stringify({ ...file, theme: { ...theme, [scheme]: id } }, null, 2)}\n`;
}

/** The language chosen in the file; a missing, broken or unknown value is `system`. */
export function languageChoiceOf(text: string | undefined): LanguageChoice {
  const value = parsed(text).language;
  return isLanguageChoice(value) ? value : "system";
}

/** The file's text with the language choice in it, every other key kept. */
export function withLanguageChoice(text: string | undefined, choice: LanguageChoice): string {
  return `${JSON.stringify({ ...parsed(text), language: choice }, null, 2)}\n`;
}

/**
 * The old operad-desktop app's settings folder, per system (`platform` as
 * Native Shell names it: macos, windows, linux), under the home folder `home`.
 */
export function settingsFolderOf(platform: string, home: string): string {
  if (platform === "macos") return `${home}/Library/Application Support/operad-desktop`;
  if (platform === "windows") return `${home}\\AppData\\Roaming\\operad-desktop`;
  return `${home}/.config/operad-desktop`;
}

/** The settings file in `folder`. */
export function settingsFileIn(folder: string, platform: string): string {
  return `${folder}${platform === "windows" ? "\\" : "/"}desktop.json`;
}
