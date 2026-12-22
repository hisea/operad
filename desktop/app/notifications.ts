// The Mac's notifications (../src/logic/notifier.ts) on nsh's `Notifications`, and the switch of Settings kept in
// desktop.json. macOS shows them only for a packaged app: one run from its source gets `unavailable`. A headless run
// (`nsh test`) shows none either, so the tests stand in for `Notifications` and send a press as a host message.
import { host, Notifications, platform, signal } from "nsh";
import { ChoiceStore } from "../src/logic/choicestore";
import { Notifier, type NoticePermission, type NoticePort, type NotifierOptions } from "../src/logic/notifier";
import { readNotifications, writeNotifications } from "./ports";

/** Only a Mac has the switch: its words name the Mac's System Settings. */
export const notificationsListed = platform.os === "macos";

/** Whether the switch is on. */
export const notificationsOn = signal(false);
/** What the system allows, as it last said; undefined until it is asked. */
export const notificationPermission = signal<NoticePermission | undefined>(undefined);

const store = new ChoiceStore<boolean>(false, readNotifications, writeNotifications, (on) => notificationsOn.set(on));

let notifier: Notifier | undefined;

const system: NoticePort = {
  permission: () => Notifications.permission(),
  requestPermission: () => Notifications.requestPermission(),
  show: (notice) => Notifications.show({ id: notice.id, title: notice.title, body: notice.body ?? null }),
  close: (id) => Notifications.close(id),
  closeAll: () => Notifications.closeAll(),
  setBadge: (count) => Notifications.setBadge(count),
  onPress: (listener) => {
    Notifications.on("press", ({ id }) => listener(id));
    // The press as a host message, for the tests: a stand-in of `Notifications` cannot call the listener.
    host.on("notification-press", (payload) => {
      const id: unknown = typeof payload === "object" && payload !== null ? Reflect.get(payload, "id") : undefined;
      if (typeof id === "string") listener(id);
    });
  },
};

/** Reads the switch and starts; undefined on a system without it. */
export async function startNotifications(options: Pick<NotifierOptions, "view" | "nameOf" | "open">): Promise<Notifier | undefined> {
  if (!notificationsListed) return undefined;
  await store.load();
  notifier = new Notifier({ ...options, port: system, on: store.current(), onPermission: (permission) => notificationPermission.set(permission) });
  return notifier;
}

/** The person turns the switch: kept at once, and the system asks them if it never did. */
export function turnNotifications(on: boolean): void {
  store.change(() => on);
  void notifier?.turn(on);
}

/** Reads again what the system allows. */
export async function readNotificationPermission(): Promise<void> {
  await notifier?.readPermission();
}
