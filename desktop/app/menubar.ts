// The menu bar item on nsh's tray (`../src/logic/tray.ts`): the icon and, beside
// it, how many things wait and the tightest usage window; a click on the icon
// opens the panel (./panel.tsx) under it. It reads on the app's clock
// (`setTimeout`, which `nsh test` runs on a manual clock), and again when the
// panel opens or the app is reopened. A secondary click, and a system that does
// not say where its icon is (always Linux), show a native menu instead.
import { colorScheme, effect, host, openUrl, signal } from "nsh";
import { Application, Menu, Tray, windows } from "nsh/desktop";
import type { Bounds } from "nsh/types";
import type { Inbox, OperadClient } from "../src/api/operad-api";
import type { OpenTarget } from "../src/logic/host";
import { hideWindow } from "../src/logic/mainwindow";
import { readUsage } from "../src/logic/usage";
import { shownLanguage } from "./language";
import {
  EMPTY_PANEL,
  MenuBar,
  dropFailure,
  nativeMenu,
  systemMenuClock,
  trayIconSource,
  type NativeMenuItem,
  type PanelModel,
  type TrayEntry,
} from "../src/logic/tray";
import { PanelWindows } from "./panel";

/** The person closed the app's window on macOS: it is hidden, and `showWindow` brings it back. */
export function closeWindow(): void {
  const main = windows().find((window) => window.main);
  if (main !== undefined) hideWindow(main);
}

/** Shows the app's window in front. */
export function showWindow(): void {
  windows()
    .find((window) => window.main)
    ?.focus();
}

export function startMenuBar(options: {
  readonly client: () => OperadClient | undefined;
  readonly open: (target: OpenTarget) => void;
  // Reads the inbox for the menu bar; the app's one owner of the held inbox answers.
  readonly readInbox: () => Promise<Inbox | undefined>;
  /** Restarts into the update that waits. */
  readonly restartToUpdate: () => void;
}): MenuBar {
  let title = "";
  let menu: NativeMenuItem[] = [];
  const panel = signal<PanelModel>(EMPTY_PANEL);
  const set = (): void => {
    dropFailure(() =>
      Tray.set({
        icon: trayIconSource(colorScheme()),
        title: [{ text: title }],
        tooltip: "operad",
        menu,
        onClick: (event) => clicked(event.bounds),
      }),
    );
  };
  const clicked = (bounds: Bounds | null): void => {
    if (bounds === null) void Menu.popup(menu);
    else panels.click(bounds);
  };
  const bar: MenuBar = new MenuBar({
    port: {
      setTitle: (next) => (title = next),
      setMenu: (entries: readonly TrayEntry[]) => {
        menu = nativeMenu(entries, (action, data) => bar.choose(action, data));
        set();
      },
      setPanel: (model) => panel.set(model),
    },
    readInbox: options.readInbox,
    readUsage: () => {
      const client = options.client();
      return client === undefined ? undefined : readUsage(client);
    },
    open: (target) => {
      options.open(target);
      showWindow();
    },
    openLink: (url) => void openUrl(url),
    quit: () => Application.quit(),
    restartToUpdate: options.restartToUpdate,
    clock: systemMenuClock,
  });
  const panels = new PanelWindows({
    model: panel,
    choose: (action, data) => bar.choose(action, data),
    opened: () => void bar.opened(),
    clock: systemMenuClock,
  });
  Application.on("reopen", () => {
    showWindow();
    void bar.opened();
  });
  host.on("tray-choose", (payload) => {
    const fields = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : {};
    const action = fields["action"];
    if (typeof action === "string") bar.choose(action, fields["data"]);
  });
  // The click on the icon as a host message, for the tests: a stand-in of the tray cannot call `onClick`.
  host.on("tray-click", (payload) => {
    const fields = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : {};
    clicked((fields["bounds"] ?? null) as Bounds | null);
  });
  bar.start();
  // The panel and the menu are words: draw them again when the language changes; the tray icon follows the system's appearance.
  effect(() => {
    shownLanguage();
    colorScheme();
    bar.show();
  });
  return bar;
}
