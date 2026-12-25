/**
 * The app's settings file, `desktop.json` in the old operad-desktop app's
 * settings folder: which server the app uses. The token is not here (it is in
 * the keychain). Other keys in the file are kept as they are.
 */
import { APP_ICON_DEFAULT, isAppIcon, type AppIconLook } from "./appicon";
import { editorFrom, type Editor } from "./editor";
import { isTransparency, TRANSPARENCY_DEFAULT } from "./sidebarglass";
import { FONT_PARTS, fontChoiceFrom, isScale, type FontChoice, type Scale } from "./fonts";
import type { Choice } from "./host";
import { isLanguageChoice, type LanguageChoice } from "./language";
import { groupsOpenFrom, withGroupValue, type GroupKey, type GroupsOpen } from "./sidegroups";

type SettingsFile = Record<string, unknown>;

/** The keys of the settings file; none for a file that is missing or is not a JSON object. */
export function parsedSettings(text: string | undefined): Record<string, unknown> {
  if (text === undefined) return {};
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    // Not JSON: the defaults.
  }
  return {};
}

/** The choice the file holds; a missing or unreadable file means this computer's server. */
export function choiceOf(text: string | undefined): Choice {
  const address = parsedSettings(text).address;
  if (typeof address === "string" && address !== "") return { kind: "remote", address };
  return { kind: "local" };
}

/** The file's text with `choice` in it, every other key kept. */
export function withChoice(text: string | undefined, choice: Choice): string {
  const next = { ...parsedSettings(text) };
  if (choice.kind === "remote") next.address = choice.address;
  else delete next.address;
  return `${JSON.stringify(next, null, 2)}\n`;
}

/** Whether the app asked the person about this computer's server before. */
export function askedOf(text: string | undefined): boolean {
  return parsedSettings(text).askedService === true;
}

/** The file's text noting that the person was asked, every other key kept. */
export function withAsked(text: string | undefined): string {
  return `${JSON.stringify({ ...parsedSettings(text), askedService: true }, null, 2)}\n`;
}

function setupServersOf(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : [];
}

/** Whether the first run's page has ended for `server`: skipped, or the server had a bot or a project. */
export function setupDoneOf(text: string | undefined, server: string): boolean {
  return setupServersOf(parsedSettings(text).setupDone).includes(server);
}

/** The file's text with the first run's page ended for `server`, the other servers and every other key kept. */
export function withSetupDone(text: string | undefined, server: string): string {
  const file = parsedSettings(text);
  const done = setupServersOf(file.setupDone);
  return `${JSON.stringify({ ...file, setupDone: done.includes(server) ? done : [...done, server] }, null, 2)}\n`;
}

/** Whether the sidebar is saved as closed to the 72px rail; defaults to open (false). */
export function sidebarClosedOf(text: string | undefined): boolean {
  return parsedSettings(text).sidebarClosed === true;
}

/** The file's text with the sidebar choice in it, every other key kept. */
export function withSidebarClosed(text: string | undefined, closed: boolean): string {
  return `${JSON.stringify({ ...parsedSettings(text), sidebarClosed: closed }, null, 2)}\n`;
}

/** Whether the sidebar's Bots and Projects groups are open; a group with a missing or unknown value is open. */
export function groupsOpenOf(text: string | undefined): GroupsOpen {
  return groupsOpenFrom(parsedSettings(text).sidebarGroups);
}

/** The file's text with one group's choice in it, the other group's choice and every other key kept. */
export function withGroupOpen(text: string | undefined, group: GroupKey, open: boolean): string {
  const file = parsedSettings(text);
  return `${JSON.stringify({ ...file, sidebarGroups: withGroupValue(file.sidebarGroups, group, open) }, null, 2)}\n`;
}

/** The file's text with the theme chosen for `scheme`, the other scheme's choice and every other key kept. */
export function withThemeChoice(text: string | undefined, scheme: "light" | "dark", id: string): string {
  const file = parsedSettings(text);
  const theme = typeof file.theme === "object" && file.theme !== null && !Array.isArray(file.theme) ? (file.theme as SettingsFile) : {};
  return `${JSON.stringify({ ...file, theme: { ...theme, [scheme]: id } }, null, 2)}\n`;
}

/** The language chosen in the file; a missing, broken or unknown value is `system`. */
export function languageChoiceOf(text: string | undefined): LanguageChoice {
  const value = parsedSettings(text).language;
  return isLanguageChoice(value) ? value : "system";
}

/** The file's text with the language choice in it, every other key kept. */
export function withLanguageChoice(text: string | undefined, choice: LanguageChoice): string {
  return `${JSON.stringify({ ...parsedSettings(text), language: choice }, null, 2)}\n`;
}

/** The fonts the person chose, as `desktop.json`'s `fonts` holds them; a missing, broken or unknown field is left out. */
export function fontChoiceOf(text: string | undefined): FontChoice {
  return fontChoiceFrom(parsedSettings(text).fonts);
}

const KNOWN_FIELDS = ["family", "size", "weight"];

function recordOf(value: unknown): SettingsFile {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as SettingsFile) : {};
}

/**
 * The file's text with the fonts chosen in it. Every other key is kept, and
 * so is any key of `fonts` that is not a part's family, size or weight.
 */
export function withFontChoice(text: string | undefined, choice: FontChoice): string {
  const file = parsedSettings(text);
  const fonts: SettingsFile = { ...recordOf(file.fonts) };
  for (const part of FONT_PARTS) {
    const kept: SettingsFile = {};
    for (const [key, value] of Object.entries(recordOf(fonts[part]))) if (!KNOWN_FIELDS.includes(key)) kept[key] = value;
    const one = choice[part];
    const next = one === undefined ? kept : { ...kept, ...one };
    if (Object.keys(next).length === 0) delete fonts[part];
    else fonts[part] = next;
  }
  const { fonts: _old, ...others } = file;
  const out = Object.keys(fonts).length === 0 ? others : { ...others, fonts };
  return `${JSON.stringify(out, null, 2)}\n`;
}

/** The interface scale in the file, in percent; a missing, broken or unknown value is 100. */
export function scaleOf(text: string | undefined): Scale {
  const value = parsedSettings(text).scale;
  return isScale(value) ? value : 100;
}

/** The file's text with the interface scale in it, every other key kept. */
export function withScale(text: string | undefined, scale: Scale): string {
  return `${JSON.stringify({ ...parsedSettings(text), scale }, null, 2)}\n`;
}

/** The sidebar's transparency in the file, 0 to 100; a missing, broken or out-of-range value is the default. */
export function transparencyOf(text: string | undefined): number {
  const value = parsedSettings(text).transparency;
  return isTransparency(value) ? value : TRANSPARENCY_DEFAULT;
}

/** The file's text with the sidebar's transparency in it, every other key kept. */
export function withTransparency(text: string | undefined, transparency: number): string {
  return `${JSON.stringify({ ...parsedSettings(text), transparency }, null, 2)}\n`;
}

/** Whether the person turned the pixel pictures of bots on; off when the file does not say so. */
export function botAvatarOf(text: string | undefined): boolean {
  return parsedSettings(text).botAvatar === true;
}

/** The file's text with the Bot Avatar switch in it, every other key kept. */
export function withBotAvatar(text: string | undefined, on: boolean): string {
  return `${JSON.stringify({ ...parsedSettings(text), botAvatar: on }, null, 2)}\n`;
}

/** Whether the person turned the pixel rooms of projects on; off when the file does not say so. */
export function pixelRoomsOf(text: string | undefined): boolean {
  return parsedSettings(text).pixelRooms === true;
}

/** The file's text with the Pixel rooms switch in it, every other key kept. */
export function withPixelRooms(text: string | undefined, on: boolean): string {
  return `${JSON.stringify({ ...parsedSettings(text), pixelRooms: on }, null, 2)}\n`;
}

/** The app icon's look in the file; a missing or unknown value is the default, dark. */
export function appIconOf(text: string | undefined): AppIconLook {
  const value = parsedSettings(text).appIcon;
  return isAppIcon(value) ? value : APP_ICON_DEFAULT;
}

/** The file's text with the app icon's look in it, every other key kept. */
export function withAppIcon(text: string | undefined, look: AppIconLook): string {
  return `${JSON.stringify({ ...parsedSettings(text), appIcon: look }, null, 2)}\n`;
}

/** The editor a task's folder opens in, as the file holds it; a missing or broken one is none chosen. */
export function editorOf(text: string | undefined): Editor | undefined {
  return editorFrom(parsedSettings(text).editor);
}

/** The file's text with the editor chosen in it, every other key kept. */
export function withEditor(text: string | undefined, editor: Editor): string {
  return `${JSON.stringify({ ...parsedSettings(text), editor: { id: editor.id, name: editor.name } }, null, 2)}\n`;
}

/** Whether the person turned notifications on; off when the file does not say so. */
export function notificationsOf(text: string | undefined): boolean {
  return parsedSettings(text).notifications === true;
}

/** The file's text with the notifications switch in it, every other key kept. */
export function withNotifications(text: string | undefined, on: boolean): string {
  return `${JSON.stringify({ ...parsedSettings(text), notifications: on }, null, 2)}\n`;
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
