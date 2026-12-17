// What the app reaches outside itself, each through a capability nsh.json
// lists: the settings file in the old operad-desktop folder, the server
// home's serve.json, the `operad` command (./operad.ts), the keychain of the desktop's own
// module, the person (a dialog) and time. The logic in ../src/logic takes
// these as ports; the tests stand in for the modules themselves.
import process from "process";
import { mkdir, readFile, writeFile } from "fs/promises";
import { homedir } from "os";
import { AlertDialog } from "nsh/base";
import { Keychain } from "operad-desktop-native";
import type { Choice } from "../src/logic/host";
import { ensureService, serverHome, type CommandResult, type LocalResult } from "../src/logic/service";
import type { SessionPorts } from "../src/logic/session";
import { askedOf, choiceOf, settingsFileIn, settingsFolderOf, withAsked, withChoice } from "../src/logic/settings";
import { NEW_WORDS, WORDS } from "../src/logic/words";
import { runOperad } from "./operad";

async function readText(path: string): Promise<string | undefined> {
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

/** Runs `operad` in the home folder; undefined when no absolute PATH folder has it. */
async function operad(args: readonly string[]): Promise<CommandResult | undefined> {
  return runOperad(args, await home());
}

/** The one question about this computer's server (the FirstOpen board). */
async function askToRegister(): Promise<boolean> {
  const answer = await AlertDialog.show({
    title: NEW_WORDS.keepRunning,
    description: NEW_WORDS.keepRunningDetail,
    actions: [
      { id: "no", label: WORDS.no, role: "cancel" },
      { id: "yes", label: WORDS.yes, role: "default" },
    ],
  });
  return answer.action === "yes";
}

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** This computer's server; asks the person only when `ask` is true and they were never asked. */
async function local(ask: boolean): Promise<LocalResult> {
  const serveFile = async (): Promise<string | undefined> =>
    readText(`${serverHome(process.env["OPERAD_HOME"], await home(), process.platform)}${separator()}serve.json`);
  return ensureService(
    {
      readServeFile: serveFile,
      operad,
      ask: async () => {
        await writeSettings(withAsked(await readSettings()));
        return askToRegister();
      },
      keychain: Keychain,
      fetch: (url, init) => fetch(url, init),
      wait,
    },
    { ask },
  );
}

/** Whether the app may ask about this computer's server on its first open. */
export async function mayAsk(): Promise<boolean> {
  return !askedOf(await readSettings());
}

export const sessionPorts: SessionPorts = {
  readChoice: async (): Promise<Choice> => choiceOf(await readSettings()),
  writeChoice: async (choice) => writeSettings(withChoice(await readSettings(), choice)),
  keychain: Keychain,
  local,
  fetch: (url, init) => fetch(url, init),
};
