// The app's own tailnet node (nsh-tailnet) and what it needs of the phone: the switch kept in storage, the app's
// lifecycle, and the network's path. The node starts when the person turned it on (Settings), stops when the app
// goes to the background (the change stream stays open only in the foreground) and starts again on return; a request
// to a `.ts.net` or 100.64.0.0/10 address goes through it (./ports.ts), every other one over the system's network.
import { effect, lifecycle, network, openUrl, signal, Storage, untracked } from "nsh";
import { Tailnet } from "nsh-tailnet";
import {
  PollingTailnetBackend,
  tailnetHostname,
  TailnetNodeManager,
  type NetworkPathSnapshot,
  type NetworkPathSource,
  type TailnetNodeState,
} from "../../desktop/src/logic/tailnet";

/** The storage key of the switch. */
export const TAILNET_ENABLED_KEY = "tailnet.enabled";
// Set once the node has run (a login was made), cleared by Log out: the node keeps its login while it is stopped.
export const TAILNET_LOGIN_KEY = "tailnet.login";

/** The network's path as the node knows it: a change of kind is a change of path. */
class NshNetworkPathSource implements NetworkPathSource {
  private epoch = 0;
  private previousKind: string;
  private snapshot: NetworkPathSnapshot;
  private readonly observers = new Set<(snapshot: NetworkPathSnapshot) => void>();

  constructor() {
    const initial = network();
    this.previousKind = initial.kind;
    this.snapshot = { isOnWifi: initial.kind === "wifi", epoch: 0, isKnown: initial.kind !== "unknown" };
  }

  get current(): NetworkPathSnapshot {
    return this.snapshot;
  }

  addObserver(observer: (snapshot: NetworkPathSnapshot) => void): () => void {
    this.observers.add(observer);
    return () => {
      this.observers.delete(observer);
    };
  }

  update(kind: string): void {
    if (kind === this.previousKind) return;
    this.previousKind = kind;
    this.epoch += 1;
    this.snapshot = { isOnWifi: kind === "wifi", epoch: this.epoch, isKnown: kind !== "unknown" };
    for (const observer of [...this.observers]) observer(this.snapshot);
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

let savedEnabled = false;
let openOnPress = false;

export const tailnetManager = new TailnetNodeManager({
  hostname: tailnetHostname("iPhone"),
  backend,
  readEnabled: () => savedEnabled,
  writeEnabled: (enabled) => {
    savedEnabled = enabled;
    void Storage.setItem(TAILNET_ENABLED_KEY, enabled ? "1" : "0");
  },
  // The browser opens only when the person presses the login row: opening it by itself would send the app to the
  // background before they finish typing.
  presentLogin: (url) => {
    if (openOnPress && isHttps(url)) void openUrl(url);
  },
  network: networkSource,
});

/** The login link opens only when it is https. */
export function isHttps(url: string): boolean {
  return url.toLowerCase().startsWith("https://");
}

/** What Settings draws of the node, as signals that follow the manager. */
export const nodeEnabled = signal(tailnetManager.isEnabled);
export const nodeState = signal<TailnetNodeState>(tailnetManager.state);
export const nodeMessage = signal<string | undefined>(tailnetManager.message);

/** Whether there is a login to leave: the node ran since the last Log out, so its login is kept even while it is stopped. */
export const nodeLoggedIn = signal(false);

function keepLogin(kept: boolean): void {
  if (nodeLoggedIn() === kept) return;
  nodeLoggedIn.set(kept);
  void (kept ? Storage.setItem(TAILNET_LOGIN_KEY, "1") : Storage.removeItem(TAILNET_LOGIN_KEY));
}

/** Log out: the node forgets its login, and so does the mark. */
export async function leaveLogin(): Promise<void> {
  await tailnetManager.logOut();
  keepLogin(false);
}

tailnetManager.subscribe(() => {
  if (tailnetManager.state.state === "running") keepLogin(true);
  nodeEnabled.set(tailnetManager.isEnabled);
  nodeState.set(tailnetManager.state);
  nodeMessage.set(tailnetManager.message);
});

/** The login row was pressed: opens Tailscale's page when its link is https. */
export function openLoginLink(): void {
  openOnPress = true;
  try {
    tailnetManager.openLoginPage();
  } finally {
    openOnPress = false;
  }
}

/** Reads the switch and starts the node when it is on. Awaited before the app reads its server, so a first request to a tailnet address waits for the node. */
export async function loadNode(): Promise<void> {
  nodeLoggedIn.set((await Storage.getItem(TAILNET_LOGIN_KEY)) === "1");
  const saved = await Storage.getItem(TAILNET_ENABLED_KEY);
  if (saved !== "1") return;
  savedEnabled = true;
  void tailnetManager.setEnabled(true);
}

/** Follows the app's lifecycle and the network's path: the node stops in the background and starts on return. */
export function observeNode(): void {
  let previous: "active" | "inactive" | "background" | undefined;
  let reachedBackground = false;
  effect(() => {
    const phase = lifecycle();
    untracked(() => {
      if (phase === previous) return;
      previous = phase;
      if (phase === "background") {
        if (!reachedBackground) {
          reachedBackground = true;
          // No chat's stream keeps the node up: the app's streams end in the background.
          void Promise.resolve().then(() => tailnetManager.enteredBackground(false));
        }
      } else if (phase === "active" && reachedBackground) {
        reachedBackground = false;
        void Promise.resolve().then(() => tailnetManager.enteredForeground());
      }
    });
  });
  effect(() => {
    const kind = network().kind;
    void Promise.resolve().then(() => networkSource.update(kind));
  });
}
