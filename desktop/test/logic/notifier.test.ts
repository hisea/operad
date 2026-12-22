// The Mac's notifications on a stand-in of the system: the switch, the system's question, the Dock's count and the order of what it is told.
import { describe, expect, test } from "bun:test";
import type { Inbox, InboxItem } from "../../src/api/operad-api";
import { HeldInbox } from "../../src/logic/heldinbox";
import type { OpenTarget } from "../../src/logic/host";
import type { InView } from "../../src/logic/notices";
import { Notifier, type NoticePermission } from "../../src/logic/notifier";
import { hideWindow } from "../../src/logic/mainwindow";
import { notificationsOf, withNotifications } from "../../src/logic/settings";
import { listedSections } from "../../src/logic/settingspage";

const task = (id: string): InboxItem => ({
  kind: "task",
  task: { id, title: `task ${id}`, owner: { type: "project", id: "p1" }, state: "pending", queue: "default", chat: `chat-${id}`, createdAt: 1, updatedAt: 1 },
});
const inbox = (...ids: string[]): Inbox => ({ items: ids.map(task) });

function setUp(options: { readonly on?: boolean; readonly permission?: NoticePermission } = {}) {
  const calls: string[] = [];
  const opened: OpenTarget[] = [];
  const permissions: NoticePermission[] = [];
  const logged: string[] = [];
  const system = {
    permission: options.permission ?? ("granted" as NoticePermission),
    answer: Promise.resolve<NoticePermission>("granted"),
    asked: 0,
    view: undefined as InView | undefined,
    press: (_id: string): void => undefined,
    showFails: false,
  };
  const notifier = new Notifier({
    on: options.on ?? true,
    port: {
      permission: () => Promise.resolve(system.permission),
      requestPermission: () => {
        system.asked += 1;
        return system.answer;
      },
      show: (notice) => {
        if (system.showFails) return Promise.reject(new Error("no answer"));
        calls.push(`show ${notice.title}`);
        return Promise.resolve(system.permission === "granted");
      },
      close: (id) => Promise.resolve(void calls.push(`close ${id}`)),
      closeAll: () => Promise.resolve(void calls.push("close all")),
      setBadge: (count) => Promise.resolve(void calls.push(`badge ${count}`)),
      onPress: (listener) => {
        system.press = listener;
      },
    },
    view: () => system.view,
    nameOf: () => undefined,
    open: (target) => void opened.push(target),
    onPermission: (permission) => void permissions.push(permission),
    log: (line) => void logged.push(line),
  });
  /** What the system was told since the last look. */
  const told = async (): Promise<string[]> => {
    await notifier.settled();
    return calls.splice(0);
  };
  return { notifier, system, told, opened, permissions, logged };
}

describe("the notifier", () => {
  test("the first inbox sets the count and tells nothing; then new items are told and handled ones taken away", async () => {
    const { notifier, told } = setUp();
    notifier.inbox(inbox("1"), true);
    expect(await told()).toEqual(["badge 1"]);
    notifier.inbox(inbox("1", "2"), true);
    expect(await told()).toEqual(["show task 2", "badge 2"]);
    notifier.inbox(inbox("1"), true);
    expect(await told()).toEqual(["close chat:chat-2|task:2", "badge 1"]);
    notifier.inbox(inbox("1"), true);
    expect(await told()).toEqual([]);
  });

  test("items handled elsewhere take their notices with them, and the Dock's count follows the same list", async () => {
    const { notifier, told } = setUp();
    notifier.inbox(inbox(), true);
    notifier.inbox(inbox("1", "2", "3", "4", "5"), true);
    await told();
    // One of the two the line counts was handled: the line goes, and nothing is shown in its place.
    notifier.inbox(inbox("1", "2", "3", "4"), true);
    expect(await told()).toEqual(["close inbox|more", "badge 4"]);
    notifier.inbox(inbox("2", "3", "4"), true);
    expect(await told()).toEqual(["close chat:chat-1|task:1", "badge 3"]);
  });

  test("another server's empty stand-in is not an inbox: what was shown goes, and what waits there is not told", async () => {
    const { notifier, told } = setUp();
    const held = new HeldInbox((now, known) => notifier.inbox(now, known));
    held.reset();
    held.give(inbox("1"));
    expect(await told()).toEqual(["close all", "badge 1"]);
    held.give(inbox("1", "2"));
    await told();
    held.reset();
    held.give(inbox("8", "9"));
    expect(await told()).toEqual(["close all", "badge 0", "badge 2"]);
    held.give(inbox("8"));
    expect(await told()).toEqual(["badge 1"]);
  });

  test("the same server again tells what came while the app was away", async () => {
    const { notifier, told } = setUp();
    const held = new HeldInbox((now, known) => notifier.inbox(now, known));
    held.give(inbox("1"));
    held.restart();
    held.give(inbox("1", "2"));
    expect(await told()).toEqual(["badge 1", "show task 2", "badge 2"]);
  });

  test("what the person is looking at is not told, but is counted", async () => {
    const { notifier, system, told } = setUp();
    notifier.inbox(inbox(), true);
    system.view = { inbox: false, chats: ["chat-1"] };
    notifier.inbox(inbox("1", "2"), true);
    expect(await told()).toEqual(["show task 2", "badge 2"]);
    system.view = undefined;
    notifier.inbox(inbox("1", "2"), true);
    expect(await told()).toEqual([]);
  });

  test("off, the system is told nothing; turned on, the count shows and only what comes after is told", async () => {
    const { notifier, system, told } = setUp({ on: false });
    notifier.inbox(inbox(), false);
    notifier.inbox(inbox("1"), true);
    notifier.inbox(inbox("1", "2"), true);
    expect(await told()).toEqual([]);
    await notifier.turn(true);
    expect(system.asked).toBe(0);
    expect(await told()).toEqual(["badge 2"]);
    notifier.inbox(inbox("1", "2", "3"), true);
    expect(await told()).toEqual(["show task 3", "badge 3"]);
  });

  test("turned off, everything shown goes with the count, once", async () => {
    const { notifier, told } = setUp();
    notifier.inbox(inbox(), true);
    notifier.inbox(inbox("1"), true);
    await told();
    await notifier.turn(false);
    expect(await told()).toEqual(["close all", "badge 0"]);
    await notifier.turn(true);
    notifier.inbox(inbox(), true);
    // Its notification went with the switch: there is none to take away.
    expect(await told()).toEqual(["badge 1", "badge 0"]);
  });

  test("the system asks the person only when the switch is turned on and it never asked", async () => {
    const { notifier, system, permissions } = setUp({ on: false, permission: "default" });
    await notifier.readPermission();
    expect(system.asked).toBe(0);
    system.answer = Promise.resolve("denied");
    await notifier.turn(true);
    expect(system.asked).toBe(1);
    expect(permissions).toEqual(["default", "denied"]);
    system.permission = "denied";
    await notifier.turn(false);
    await notifier.turn(true);
    expect(system.asked).toBe(1);
    expect(permissions.at(-1)).toBe("denied");
  });

  test("a permission read that began before the person answered does not hide the answer", async () => {
    const { notifier, system, permissions } = setUp({ on: false, permission: "default" });
    let answer: (permission: NoticePermission) => void = () => undefined;
    system.answer = new Promise((resolve) => (answer = resolve));
    const turned = notifier.turn(true);
    // The question is up; the app's window comes to the front and what is allowed is read.
    await Promise.resolve();
    await Promise.resolve();
    expect(system.asked).toBe(1);
    let read: (permission: NoticePermission) => void = () => undefined;
    const slow = new Promise<NoticePermission>((resolve) => (read = resolve));
    Object.defineProperty(system, "permission", { get: () => slow });
    const reading = notifier.readPermission();
    answer("denied");
    await turned;
    read("default");
    await reading;
    expect(permissions).toEqual(["denied"]);
  });

  test("a notification the system does not take reads what it allows", async () => {
    const { notifier, permissions, told } = setUp({ permission: "denied" });
    notifier.inbox(inbox(), true);
    notifier.inbox(inbox("1"), true);
    await told();
    expect(permissions).toEqual(["denied"]);
  });

  test("a call the system fails is logged, and the next ones are made", async () => {
    const { notifier, system, told, logged } = setUp();
    notifier.inbox(inbox(), true);
    system.showFails = true;
    notifier.inbox(inbox("1"), true);
    expect(await told()).toEqual(["badge 1"]);
    expect(logged).toEqual(["notifications: no answer"]);
  });

  test("a press opens what its id names", () => {
    const { system, opened } = setUp({ on: false });
    system.press("chat:chat-7|task:7");
    system.press("inbox|more");
    expect(opened).toEqual([{ page: "chat", chat: "chat-7" }, { page: "inbox" }]);
  });
});

test("the switch is off unless desktop.json says true, and a change keeps every other key", () => {
  for (const text of [undefined, "{broken", "{}", '{"notifications":"yes"}', '{"notifications":false}']) expect(notificationsOf(text)).toBe(false);
  const on = withNotifications('{"scale":110}', true);
  expect(JSON.parse(on)).toEqual({ scale: 110, notifications: true });
  expect(notificationsOf(on)).toBe(true);
  expect(notificationsOf(withNotifications(on, false))).toBe(false);
});

test("the settings list has Notifications after Fonts, only where the app has them", () => {
  expect(listedSections(true, true, true)).toEqual(["language", "theme", "fonts", "notifications", "tailnet", "nodes"]);
  expect(listedSections(true, true)).not.toContain("notifications");
});

test("closing hides the window at once, or after it left full screen", () => {
  const done: string[] = [];
  let mode = "normal";
  let changed: ((event: { readonly mode: string }) => void) | undefined;
  const window = {
    state: () => ({ mode }),
    hide: () => void done.push("hide"),
    setMode: (next: string) => void done.push(`mode ${next}`),
    on: (_event: "modeChange", listener: (event: { readonly mode: string }) => void) => {
      changed = listener;
      return () => void done.push("stop");
    },
  };
  hideWindow(window);
  expect(done.splice(0)).toEqual(["hide"]);
  mode = "fullScreen";
  hideWindow(window);
  changed?.({ mode: "fullScreen" });
  expect(done.splice(0)).toEqual(["mode normal"]);
  changed?.({ mode: "normal" });
  expect(done).toEqual(["stop", "hide"]);
});
