// How the phone app's tests open it (`nsh/test`): on iOS, against the stand-in server (./stand-in.ts), paired with it,
// and with a map for the keychain. A test names only what differs from that.
import { open, type App } from "nsh/test";
import { routes, SERVER, TOKEN, type StandIn } from "./stand-in";

/** The keychain service the app keeps its token under. */
const SERVICE = "io.operad.ios.next";

type Given = NonNullable<Parameters<typeof open>[1]>;

export interface PhoneOptions extends Omit<Given, "platform" | "localeSettings"> {
  /** What the keychain holds, by account; the stand-in's token when not given. */
  readonly keychain?: Map<string, string>;
  /** The system's languages. */
  readonly languages?: string[] | undefined;
}

export function openPhone(page: "./App.tsx" | "./tab-check.tsx" | "./wiki-note-check.tsx", w: StandIn, options: PhoneOptions = {}): Promise<App> {
  const { keychain = new Map([[SERVER, TOKEN]]), languages, modules, storage, network, ...rest } = options;
  return open(page, {
    platform: "ios",
    ...rest,
    storage: storage === undefined ? { settings: JSON.stringify({ address: SERVER }) } : storage,
    network: network ?? routes(w),
    ...(languages === undefined ? {} : { localeSettings: { languages } }),
    modules: {
      "nsh-appicon": {
        "AppIcon.chosen": () => null,
        "AppIcon.choose": () => undefined,
      },
      "nsh-keychain": {
        "Keychain.get": (service: string, account: string) => (service === SERVICE ? (keychain.get(account) ?? null) : null),
        "Keychain.set": (service: string, account: string, value: string) => {
          if (service === SERVICE) keychain.set(account, value);
        },
        "Keychain.delete": (service: string, account: string) => {
          if (service === SERVICE) keychain.delete(account);
        },
      },
      ...modules,
    },
  });
}
