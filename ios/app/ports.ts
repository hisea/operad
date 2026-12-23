// What the app reaches outside itself, behind one port: the keychain, the
// storage, and how bytes travel to the server. The pages know a client and a
// state (./connection.ts), never this file. An address ending in `.ts.net` or in
// 100.64.0.0/10 goes through the app's own tailnet node (./node.ts), every other
// one over the system's network by nsh's `fetch`; the chat's and the change
// stream are requests like the rest.
import { Storage } from "nsh";
import { Keychain as NativeKeychain } from "nsh-keychain";
import type { Choice } from "../../desktop/src/logic/host";
import type { Fetch } from "../../desktop/src/logic/request";
import type { Keychain } from "../../desktop/src/logic/service";
import type { SessionPorts } from "../../desktop/src/logic/session";
import { choiceOf, withChoice } from "../../desktop/src/logic/settings";
import { createTailnetFetch } from "../../desktop/src/logic/tailnet";
import { tailnetManager } from "./node";

/** The storage key of the saved choice of server (an address), as the desktop keeps it in `desktop.json`. */
export const SETTINGS_KEY = "settings";
/** The storage key of the chosen theme's id. */
export const THEME_KEY = "theme";
/** The storage key of the chosen language (`system`, `en` or `zh-Hans`). */
export const LANGUAGE_KEY = "language";
/** The storage key of the chosen text size, a step in percent; absent while the app follows the iPhone. */
export const SCALE_KEY = "scale";
/** The keychain service of this app's tokens, one account for each server's address. */
export const KEYCHAIN_SERVICE = "io.operad.ios";

async function readSettings(): Promise<string | undefined> {
  return (await Storage.getItem(SETTINGS_KEY)) ?? undefined;
}

export const keychain: Keychain = {
  get: (server) => NativeKeychain.get(KEYCHAIN_SERVICE, server),
  set: (server, token) => NativeKeychain.set(KEYCHAIN_SERVICE, server, token),
  delete: (server) => NativeKeychain.delete(KEYCHAIN_SERVICE, server),
};

/** How a request reaches the server: through the node for a tailnet address, else the system's network. */
const transport: Fetch = createTailnetFetch({ systemFetch: (url, init) => fetch(url, init), node: tailnetManager });

export const sessionPorts: SessionPorts = {
  readChoice: async (): Promise<Choice> => choiceOf(await readSettings()),
  writeChoice: async (choice) => Storage.setItem(SETTINGS_KEY, withChoice(await readSettings(), choice)),
  keychain,
  // The phone has no server of its own to start: pairing is the only way in.
  local: () => Promise.resolve({ state: "declined" }),
  fetch: transport,
};

/** Forgets a pairing: the token in the keychain and the address in storage. */
export async function clearSavedPairing(address: string | undefined): Promise<void> {
  if (address !== undefined) await keychain.delete(address).catch(() => undefined);
  await Storage.removeItem(SETTINGS_KEY);
}
