// What the app reaches outside itself, behind one port: the keychain, the
// storage, and how bytes travel to the server. The pages know a client and a
// state (./connection.ts), never this file. For now the bytes travel by nsh's
// `fetch`. Step 4 puts the tailnet node behind the same port: `fetch` becomes
// `createTailnetFetch({ systemFetch, node })` (desktop/src/logic/tailnet.ts,
// as ios/tailnet-probe/ports.ts does) and this file starts the node's lifecycle
// and network observers; no page changes.
import { Storage } from "nsh";
import { Keychain as NativeKeychain } from "nsh-keychain";
import type { Choice } from "../../desktop/src/logic/host";
import type { Fetch } from "../../desktop/src/logic/request";
import type { Keychain } from "../../desktop/src/logic/service";
import type { SessionPorts } from "../../desktop/src/logic/session";
import { choiceOf, withChoice } from "../../desktop/src/logic/settings";

/** The storage key of the saved choice of server (an address), as the desktop keeps it in `desktop.json`. */
export const SETTINGS_KEY = "settings";
/** The storage key of the chosen theme's id. */
export const THEME_KEY = "theme";
/** The keychain service of this app's tokens, one account for each server's address. */
export const KEYCHAIN_SERVICE = "io.operad.ios.next";

async function readSettings(): Promise<string | undefined> {
  return (await Storage.getItem(SETTINGS_KEY)) ?? undefined;
}

export const keychain: Keychain = {
  get: (server) => NativeKeychain.get(KEYCHAIN_SERVICE, server),
  set: (server, token) => NativeKeychain.set(KEYCHAIN_SERVICE, server, token),
  delete: (server) => NativeKeychain.delete(KEYCHAIN_SERVICE, server),
};

/** How a request reaches the server: the system's network. */
const transport: Fetch = (url, init) => fetch(url, init);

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
