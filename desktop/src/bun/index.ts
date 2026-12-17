// The shell: the Electrobun main process. Only this file and
// `src/mainview/electrobun.ts` import Electrobun; everything they call is a
// plain module tested with bun:test.
import Electrobun, { BrowserView, BrowserWindow, Tray, Updater, Utils, type RPCSchema } from "electrobun/main";
import type { HostEvent, ShellRequests } from "../shared/host";
import { Connection } from "./connection";
import { openInboxLink } from "./links";
import { ensureLocal, findOperad, loginPath, operadHome } from "./local";
import { platformSecrets } from "./secrets";
import { fileSettings, settingsFolder, settingsPath } from "./settings";
import { InboxTray } from "./tray";
import { Updates } from "./updates";

type HostRPC = {
  bun: RPCSchema<{ requests: ShellRequests; messages: Record<string, never> }>;
  webview: RPCSchema<{ requests: Record<string, never>; messages: { hostEvent: HostEvent } }>;
};

const DEV_SERVER_URL = "http://localhost:5173";

/** The Vite dev server when it runs in a dev build, the bundled view otherwise. */
async function mainViewUrl(): Promise<string> {
  if ((await Updater.localInfo.channel()) === "dev") {
    try {
      await fetch(DEV_SERVER_URL, { method: "HEAD" });
      return DEV_SERVER_URL;
    } catch {
      // No dev server: use the bundled view.
    }
  }
  return "views://mainview/index.html";
}

let resolvedPath: Promise<string> | undefined;
const path = (): Promise<string> => (resolvedPath ??= loginPath());

const folder = settingsFolder();
const secrets = platformSecrets(folder);
const home = operadHome();

let send: (event: HostEvent) => void = () => undefined;

const connection = new Connection({
  settings: fileSettings(settingsPath(folder)),
  secrets,
  local: () =>
    ensureLocal({
      home,
      secrets,
      operad: async () => findOperad(await path()),
      env: async () => ({ ...process.env, PATH: await path() }),
    }),
  emit: (event) => send(event),
});

const updates = new Updates({
  port: {
    channel: () => Updater.localInfo.channel(),
    version: () => Updater.localInfo.version(),
    check: () => Updater.checkForUpdate(),
    download: () => Updater.downloadUpdate(),
    apply: () => Updater.applyUpdate(),
    info: () => Updater.updateInfo(),
  },
  onChange: (state) => send({ kind: "update", state }),
});

const rpc = BrowserView.defineRPC<HostRPC>({
  maxRequestTime: 60_000,
  handlers: {
    requests: {
      ensureServer: async () => {
        const state = await connection.start();
        void tray.refresh();
        return state;
      },
      pair: (input) => connection.pair(input),
      useLocal: () => connection.useLocal(),
      choice: () => connection.choice(),
      fetch: (request) => connection.request(request),
      cancel: ({ id }) => {
        connection.cancel(id);
        return {};
      },
      updateState: () => updates.state(),
      checkForUpdates: () => updates.check(),
      restartForUpdate: async () => {
        await updates.restart();
        return {};
      },
      openInboxLink: async ({ item }) => ({
        opened: await openInboxLink(item, () => connection.client()?.readInbox(), (url) => Utils.openExternal(url)),
      }),
    },
    messages: {},
  },
});

const mainWindow = new BrowserWindow({
  title: "operad",
  url: await mainViewUrl(),
  rpc,
  frame: { width: 1180, height: 780, x: 160, y: 120 },
});

send = (event) => rpc.send.hostEvent(event);

const trayIcon = new Tray({ title: "", image: "views://trayTemplate.png", template: true, width: 18, height: 18 });
const tray = new InboxTray({
  port: {
    setTitle: (title) => trayIcon.setTitle(title),
    setMenu: (entries) => trayIcon.setMenu(entries.map((entry) => ({ ...entry }))),
  },
  read: () => connection.client()?.readInbox(),
  open: (target) => {
    mainWindow.show();
    send({ kind: "open", target });
  },
  openLink: (url) => Utils.openExternal(url),
  quit: () => Utils.quit(),
});
trayIcon.on("tray-clicked", (event: unknown) => {
  const data: unknown = typeof event === "object" && event !== null ? Reflect.get(event, "data") : undefined;
  if (typeof data !== "object" || data === null) return;
  const action: unknown = Reflect.get(data, "action");
  if (typeof action === "string" && action !== "") tray.choose(action, Reflect.get(data, "data"));
});
connection.onChange(() => void tray.refresh());
tray.start();

void updates.start();
Electrobun.events.on("reopen", () => mainWindow.show());
