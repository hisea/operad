// What the app reaches outside itself, each through a capability nsh.json
// lists: the settings file in the old operad-desktop folder, the server
// home's serve.json, the `operad` command (./operad.ts), the keychain module,
// the person (a dialog) and time. The logic in ../src/logic takes these as
// ports; the tests stand in for the modules themselves.
import { AppBundle } from "nsh-appicon";
import { Apps } from "nsh-apps";
import process, { run } from "process";
import { mkdir, readFile, writeFile } from "fs/promises";
import { homedir } from "os";
import { Keychain as NativeKeychain } from "nsh-keychain";
import type { AppIconLook } from "../src/logic/appicon";
import type { Choice } from "../src/logic/host";
import type { Editor, EditorCalls } from "../src/logic/editor";
import type { FontChoice, Scale } from "../src/logic/fonts";
import type { LanguageChoice } from "../src/logic/language";
import { ensureService, serverHome, type CommandResult, type Keychain, type KeepToken, type LocalResult } from "../src/logic/service";
import type { SessionPorts } from "../src/logic/session";
import { listWidthOf, withListWidth } from "../src/logic/listwidth";
import type { GroupKey, GroupsOpen } from "../src/logic/sidegroups";
import {
  appIconOf,
  botAvatarOf,
  pixelRoomsOf,
  editorOf,
  withEditor,
  askedOf,
  choiceOf,
  fontChoiceOf,
  groupsOpenOf,
  languageChoiceOf,
  notificationsOf,
  scaleOf,
  settingsFileIn,
  settingsFolderOf,
  setupDoneOf,
  withSetupDone,
  sidebarClosedOf,
  transparencyOf,
  withAppIcon,
  withBotAvatar,
  withPixelRooms,
  withAsked,
  withChoice,
  withFontChoice,
  withGroupOpen,
  withLanguageChoice,
  withNotifications,
  withScale,
  withSidebarClosed,
  withThemeChoice,
  withTransparency,
} from "../src/logic/settings";
import { keepRunning } from "./keeprunning";
import { findResourcesWith, prepareServer, runOperad } from "./operad";

findResourcesWith(() => AppBundle.resources());

/** A file's text, or undefined when it cannot be read. */
export async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

function separator(): string {
  return process.platform === "windows" ? "\\" : "/";
}

async function home(): Promise<string> {
  return await Promise.resolve(homedir());
}

async function settingsFile(): Promise<{ readonly folder: string; readonly file: string }> {
  const folder = settingsFolderOf(process.platform, await home());
  return { folder, file: settingsFileIn(folder, process.platform) };
}

async function readSettings(): Promise<string | undefined> {
  return readText((await settingsFile()).file);
}

async function writeSettings(text: string): Promise<void> {
  const { folder, file } = await settingsFile();
  await mkdir(folder, { recursive: true });
  await writeFile(file, text);
}

let settingsChain: Promise<void> = Promise.resolve();

async function updateSettings(change: (current: string | undefined) => string): Promise<void> {
  const run = settingsChain.then(async () => {
    const current = await readSettings();
    await writeSettings(change(current));
  });
  settingsChain = run.catch(() => undefined);
  await run;
}

/** Runs `operad` in the home folder; undefined when no absolute PATH folder has it. */
async function operad(args: readonly string[]): Promise<CommandResult | undefined> {
  return runOperad(args, await home());
}

/** At every start: the server a release build carries is copied out, and an older service from the app restarted on it. */
export async function prepareBundledServer(): Promise<void> {
  await prepareServer(await home());
}

/** The keychain service the earlier app kept its tokens under. */
const KEYCHAIN_SERVICE = "io.operad.desktop";

/** The app's keychain: its service and each server's address as the account. */
const keychain: Keychain = {
  get: (server) => NativeKeychain.get(KEYCHAIN_SERVICE, server),
  set: (server, token) => NativeKeychain.set(KEYCHAIN_SERVICE, server, token),
  delete: (server) => NativeKeychain.delete(KEYCHAIN_SERVICE, server),
};

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** This computer's server; asks the person only when `ask` is true and they were never asked. */
async function local(ask: boolean, keep: KeepToken): Promise<LocalResult> {
  const serveFile = async (): Promise<string | undefined> =>
    readText(`${serverHome(process.env["OPERAD_HOME"], await home(), process.platform)}${separator()}serve.json`);
  return ensureService(
    {
      readServeFile: serveFile,
      operad,
      ask: async () => {
        await updateSettings(withAsked);
        return keepRunning.ask();
      },
      keychain,
      fetch: (url, init) => fetch(url, init),
      wait,
      bundled: async () => {
        const server = await prepareServer(await home());
        return server.state === "ready" ? server.program : undefined;
      },
    },
    { ask, keep },
  );
}

/** Whether the app may ask about this computer's server on its first open. */
export async function mayAsk(): Promise<boolean> {
  return !askedOf(await readSettings());
}

/** Whether `desktop.json` says the first run's page has ended for `server`. */
export async function readSetupDone(server: string): Promise<boolean> {
  return setupDoneOf(await readSettings(), server);
}

/** Ends the first run's page for `server`. */
export async function writeSetupDone(server: string): Promise<void> {
  await updateSettings((current) => withSetupDone(current, server));
}

/** Whether the sidebar is saved as closed in `desktop.json`. */
export async function readSidebarClosed(): Promise<boolean> {
  return sidebarClosedOf(await readSettings());
}

/** Persists the sidebar choice in `desktop.json`, keeping every other key. */
export async function writeSidebarClosed(closed: boolean): Promise<void> {
  await updateSettings((current) => withSidebarClosed(current, closed));
}

/** Which of the sidebar's groups `desktop.json` saves as open; both when it holds nothing. */
export async function readGroupsOpen(): Promise<GroupsOpen> {
  return groupsOpenOf(await readSettings());
}

/** Persists one group's choice in `desktop.json`, keeping the other group's and every other key. */
export async function writeGroupOpen(group: GroupKey, open: boolean): Promise<void> {
  await updateSettings((current) => withGroupOpen(current, group, open));
}

/** The list width saved in `desktop.json`: 316 when missing or broken, brought into range when out of it. */
export async function readListWidth(): Promise<number> {
  return listWidthOf(await readSettings());
}

/** Persists the list width in `desktop.json`, keeping every other key. */
export async function writeListWidth(width: number): Promise<void> {
  await updateSettings((current) => withListWidth(current, width));
}

/** Persists a theme choice in `desktop.json`, keeping every other key. */
export async function writeThemeChoice(scheme: "light" | "dark", id: string): Promise<void> {
  await updateSettings((current) => withThemeChoice(current, scheme, id));
}

export const sessionPorts: SessionPorts = {
  readChoice: async (): Promise<Choice> => choiceOf(await readSettings()),
  writeChoice: async (choice) => updateSettings((current) => withChoice(current, choice)),
  keychain,
  local,
  fetch: (url, init) => fetch(url, init),
  plainHttp: { tailnet: true },
};

/** The language chosen in `desktop.json`; `system` when it holds none. */
export async function readLanguageChoice(): Promise<LanguageChoice> {
  return languageChoiceOf(await readSettings());
}

/** Persists the language choice in `desktop.json`, keeping every other key. */
export async function writeLanguageChoice(choice: LanguageChoice): Promise<void> {
  await updateSettings((current) => withLanguageChoice(current, choice));
}

/** The fonts chosen in `desktop.json`; a part with none follows the theme. */
export async function readFontChoice(): Promise<FontChoice> {
  return fontChoiceOf(await readSettings());
}

/** Persists the fonts chosen in `desktop.json`, keeping every other key. */
export async function writeFontChoice(choice: FontChoice): Promise<void> {
  await updateSettings((current) => withFontChoice(current, choice));
}

/** The interface scale chosen in `desktop.json`, 100 when it holds none. */
export async function readScale(): Promise<Scale> {
  return scaleOf(await readSettings());
}

/** Persists the interface scale in `desktop.json`, keeping every other key. */
export async function writeScale(scale: Scale): Promise<void> {
  await updateSettings((current) => withScale(current, scale));
}

/** The sidebar's transparency chosen in `desktop.json`, the default when it holds none. */
export async function readTransparency(): Promise<number> {
  return transparencyOf(await readSettings());
}

/** Persists the sidebar's transparency in `desktop.json`, keeping every other key. */
export async function writeTransparency(transparency: number): Promise<void> {
  await updateSettings((current) => withTransparency(current, transparency));
}

/** The Bot Avatar switch kept in `desktop.json`, off when it holds none. */
export async function readBotAvatar(): Promise<boolean> {
  return botAvatarOf(await readSettings());
}

/** Persists the Bot Avatar switch in `desktop.json`, keeping every other key. */
export async function writeBotAvatar(on: boolean): Promise<void> {
  await updateSettings((current) => withBotAvatar(current, on));
}

/** The Pixel rooms switch kept in `desktop.json`, off when it holds none. */
export async function readPixelRooms(): Promise<boolean> {
  return pixelRoomsOf(await readSettings());
}

/** Persists the Pixel rooms switch in `desktop.json`, keeping every other key. */
export async function writePixelRooms(on: boolean): Promise<void> {
  await updateSettings((current) => withPixelRooms(current, on));
}

/** The app icon's look chosen in `desktop.json`, dark when it holds none. */
export async function readAppIcon(): Promise<AppIconLook> {
  return appIconOf(await readSettings());
}

/** Persists the app icon's look in `desktop.json`, keeping every other key. */
export async function writeAppIcon(look: AppIconLook): Promise<void> {
  await updateSettings((current) => withAppIcon(current, look));
}

/** The editor `desktop.json` holds, if any. */
export async function readEditor(): Promise<Editor | undefined> {
  return editorOf(await readSettings());
}

/** Persists the editor chosen in `desktop.json`, keeping every other key. */
export async function writeEditor(editor: Editor): Promise<void> {
  await updateSettings((current) => withEditor(current, editor));
}

/** What opening a task's folder asks of this Mac: the register of apps, its panel, desktop.json and `open`. */
export const editorCalls: EditorCalls = {
  installed: (ids) => Apps.installed(ids),
  choose: () => Apps.choose(),
  read: readEditor,
  write: writeEditor,
  run: (program, args) => run(program, args),
};

/** Whether notifications are turned on in `desktop.json`; off when it does not say. */
export async function readNotifications(): Promise<boolean> {
  return notificationsOf(await readSettings());
}

/** Persists the notifications switch in `desktop.json`, keeping every other key. */
export async function writeNotifications(on: boolean): Promise<void> {
  await updateSettings((current) => withNotifications(current, on));
}
