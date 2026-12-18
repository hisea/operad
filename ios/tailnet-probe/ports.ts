// Platform ports for the iOS tailnet probe app: Keychain, Storage, the native
// nsh-tailnet module, lifecycle/network hooks, and tailnet-aware fetch.
import { effect, lifecycle, network, openUrl, Storage } from "nsh";
import { Keychain as NativeKeychain } from "nsh-keychain";
import { Tailnet } from "nsh-tailnet";
import type { Choice } from "../../desktop/src/logic/host";
import type { Keychain } from "../../desktop/src/logic/service";
import type { SessionPorts } from "../../desktop/src/logic/session";
import { choiceOf, withChoice } from "../../desktop/src/logic/settings";
import {
  createTailnetFetch,
  PollingTailnetBackend,
  tailnetHostname,
  TailnetNodeManager,
  type NetworkPathSnapshot,
  type NetworkPathSource,
} from "../../desktop/src/logic/tailnet";

const SETTINGS_KEY = "settings";
const TAILNET_ENABLED_KEY = "tailnet.enabled";
const KEYCHAIN_SERVICE = "io.operad.ios.tailnetprobe";

async function readSettings(): Promise<string | undefined> {
  return (await Storage.getItem(SETTINGS_KEY)) ?? undefined;
}

export const keychain: Keychain = {
  get: (server) => NativeKeychain.get(KEYCHAIN_SERVICE, server),
  set: (server, token) => NativeKeychain.set(KEYCHAIN_SERVICE, server, token),
  delete: (server) => NativeKeychain.delete(KEYCHAIN_SERVICE, server),
};

class NshNetworkPathSource implements NetworkPathSource {
  private epoch = 0;
  private previousKind: string;
  private _current: NetworkPathSnapshot;
  private readonly observers = new Set<(snapshot: NetworkPathSnapshot) => void>();

  constructor() {
    const initial = network();
    this.previousKind = initial.kind;
    this._current = {
      isOnWifi: initial.kind === "wifi",
      epoch: 0,
      isKnown: initial.kind !== "unknown",
    };
  }

  get current(): NetworkPathSnapshot {
    return this._current;
  }

  addObserver(observer: (snapshot: NetworkPathSnapshot) => void): () => void {
    this.observers.add(observer);
    return () => {
      this.observers.delete(observer);
    };
  }

  update(kind: string): void {
    if (kind === this.previousKind) {
      return;
    }
    this.previousKind = kind;
    this.epoch += 1;
    this._current = {
      isOnWifi: kind === "wifi",
      epoch: this.epoch,
      isKnown: kind !== "unknown",
    };
    for (const observer of [...this.observers]) {
      observer(this._current);
    }
  }
}

const networkSource = new NshNetworkPathSource();

const backend = new PollingTailnetBackend({
  start: (hostname, controlUrl) => Tailnet.start(hostname, controlUrl),
  status: () => Tailnet.status(),
  stop: () => Tailnet.stop(),
  logOut: () => Tailnet.logOut(),
  dropSession: () => Tailnet.dropSession(),
});

let cachedEnabled = false;

let openOnDemand = false;

export const tailnetManager = new TailnetNodeManager({
  hostname: tailnetHostname("iPhone"),
  backend,
  readEnabled: () => cachedEnabled,
  writeEnabled: (enabled) => {
    cachedEnabled = enabled;
    void Storage.setItem(TAILNET_ENABLED_KEY, enabled ? "1" : "0");
  },
  // Opening an external browser automatically would background the app before
  // the person finishes typing or taps Log in; only open when they tap the row.
  presentLogin: (url) => {
    if (openOnDemand) void openUrl(url);
  },
  network: networkSource,
});

export function openLoginLink(): void {
  openOnDemand = true;
  try {
    tailnetManager.openLoginPage();
  } finally {
    openOnDemand = false;
  }
}

/** Loads the saved enabled switch and connects lifecycle & network observers once. */
export async function startPlatformObservers(hasOpenStream: () => boolean): Promise<void> {
  let previousLifecycle: "active" | "inactive" | "background" | undefined;
  let reachedBackground = false;
  effect(() => {
    const phase = lifecycle();
    if (phase === previousLifecycle) return;
    previousLifecycle = phase;
    if (phase === "background") {
      if (!reachedBackground) {
        reachedBackground = true;
        void Promise.resolve().then(() => tailnetManager.enteredBackground(hasOpenStream()));
      }
    } else if (phase === "active" && reachedBackground) {
      reachedBackground = false;
      void Promise.resolve().then(() => tailnetManager.enteredForeground());
    }
  });

  effect(() => {
    const kind = network().kind;
    void Promise.resolve().then(() => networkSource.update(kind));
  });

  const stored = await Storage.getItem(TAILNET_ENABLED_KEY);
  if (stored === "1") {
    cachedEnabled = true;
    void tailnetManager.setEnabled(true);
  }
}

export async function clearSavedPairing(address: string | undefined): Promise<void> {
  if (address !== undefined) {
    await keychain.delete(address).catch(() => undefined);
  }
  await Storage.removeItem(SETTINGS_KEY);
}

export const sessionPorts: SessionPorts = {
  readChoice: async (): Promise<Choice> => choiceOf(await readSettings()),
  writeChoice: async (choice) => Storage.setItem(SETTINGS_KEY, withChoice(await readSettings(), choice)),
  keychain,
  local: () => Promise.resolve({ state: "declined" }),
  fetch: createTailnetFetch({
    systemFetch: (url, init) => fetch(url, init),
    node: tailnetManager,
  }),
};
