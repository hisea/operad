// The menu bar item on nsh's tray (`../src/logic/tray.ts`): how many things
// wait and the tightest usage window in its title; the inbox, one row per
// agent and opening or quitting the app in its menu. It reads on the app's
// clock (`setTimeout`, which `nsh test` runs on a manual clock), and again
// when the app is reopened. nsh's tray tells the app of a primary click only
// in place of opening the menu, so the menu does not read again as it opens.
import { effect, host, openUrl } from "nsh";
import { Application, Tray, windows } from "nsh/desktop";
import type { Inbox, OperadClient } from "../src/api/operad-api";
import type { OpenTarget } from "../src/logic/host";
import { shownLanguage } from "./language";
import { MenuBar, nativeMenu, systemMenuClock } from "../src/logic/tray";

/** Shows the app's window in front. */
export function showWindow(): void {
  windows()
    .find((window) => window.main)
    ?.focus();
}

export function startMenuBar(options: {
  readonly client: () => OperadClient | undefined;
  readonly open: (target: OpenTarget) => void;
  readonly onInbox?: (inbox: Inbox) => void;
}): MenuBar {
  let title = "";
  const bar: MenuBar = new MenuBar({
    port: {
      setTitle: (next) => (title = next),
      setMenu: (entries) =>
        Tray.set({
          title: [{ text: title }],
          tooltip: "operad",
          menu: nativeMenu(entries, (action, data) => bar.choose(action, data)),
        }),
    },
    readInbox: () => {
      const reading = options.client()?.readInbox();
      if (reading === undefined) return undefined;
      return reading.then((inbox) => {
        options.onInbox?.(inbox);
        return inbox;
      });
    },
    readWorking: () => options.client()?.listTasks({ state: "working" }),
    readUsage: () => options.client()?.readAgentUsage(),
    open: (target) => {
      options.open(target);
      showWindow();
    },
    openLink: (url) => void openUrl(url),
    // Quitting is the tray's own quit item.
    quit: () => undefined,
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
  bar.start();
  // The menu and its title are words: draw them again when the language changes.
  effect(() => {
    shownLanguage();
    bar.show();
  });
  return bar;
}
