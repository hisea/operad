// What the phone app reaches outside itself. The logic in desktop/src/logic
// takes these as ports, as the desktop app's own ports.ts gives them: here
// the saved choice is in nsh's Storage (the desktop keeps a file), the
// keychain is the same module built for iOS, and a phone has no server of
// its own, so "this computer" always answers declined.
import { Storage } from "nsh";
import { Keychain as NativeKeychain } from "nsh-keychain";
import type { Choice } from "./desktop/src/logic/host";
import type { Keychain } from "./desktop/src/logic/service";
import type { SessionPorts } from "./desktop/src/logic/session";
import { choiceOf, withChoice } from "./desktop/src/logic/settings";

/** The key of the saved choice in the app's storage. */
const SETTINGS = "settings";

/** The keychain service of the spike: its own id, so it never meets the Swift app's item. */
const KEYCHAIN_SERVICE = "io.operad.ios.spike";

async function readSettings(): Promise<string | undefined> {
  return (await Storage.getItem(SETTINGS)) ?? undefined;
}

const keychain: Keychain = {
  get: (server) => NativeKeychain.get(KEYCHAIN_SERVICE, server),
  set: (server, token) => NativeKeychain.set(KEYCHAIN_SERVICE, server, token),
  delete: (server) => NativeKeychain.delete(KEYCHAIN_SERVICE, server),
};

export const sessionPorts: SessionPorts = {
  readChoice: async (): Promise<Choice> => choiceOf(await readSettings()),
  writeChoice: async (choice) => Storage.setItem(SETTINGS, withChoice(await readSettings(), choice)),
  keychain,
  local: () => Promise.resolve({ state: "declined" }),
  fetch: (url, init) => fetch(url, init),
};
