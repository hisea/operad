import { describe, expect, test } from "bun:test";
import type { Inbox } from "../../src/api/operad-api";
import { InboxTray, TRAY_READ_MS, type TrayEntry, type TraySchedule } from "../../src/bun/tray";
import type { OpenTarget } from "../../src/shared/host";

const INBOX: Inbox = {
  items: [
    {
      kind: "task",
      task: {
        id: "t1",
        title: "Review the parser",
        owner: { type: "project", id: "web" },
        state: "pending",
        reason: "the review is clean",
        queue: "default",
        chat: "chat-t1",
        createdAt: 1,
        updatedAt: 2,
      },
    },
    { kind: "question", chat: "chat-mail", question: { id: "q1", text: "Send the summary now?", askedAt: 1 } },
    { kind: "login", prompt: "Log in to Tailscale", url: "https://login.tailscale.com/a/abc" },
  ],
};

function setup(read: () => Promise<Inbox> | undefined) {
  const titles: string[] = [];
  let menu: readonly TrayEntry[] = [];
  const opened: OpenTarget[] = [];
  const links: string[] = [];
  let linked: (url: string) => void = () => undefined;
  const firstLink = new Promise<string>((resolve) => (linked = resolve));
  let quits = 0;
  const ticks: (() => void)[] = [];
  const schedule: TraySchedule = (ms, tick) => {
    expect(ms).toBe(TRAY_READ_MS);
    ticks.push(tick);
    return () => undefined;
  };
  const tray = new InboxTray({
    port: { setTitle: (title) => titles.push(title), setMenu: (entries) => (menu = entries) },
    read,
    open: (target) => opened.push(target),
    openLink: (url) => {
      links.push(url);
      linked(url);
    },
    quit: () => (quits += 1),
    schedule,
    log: () => undefined,
  });
  return { tray, titles, menu: () => menu, opened, links, firstLink, quits: () => quits, ticks };
}

describe("the tray", () => {
  test("shows how many things wait in the inbox and lists each, opening its chat", async () => {
    const t = setup(() => Promise.resolve(INBOX));
    await t.tray.refresh();
    expect(t.titles.at(-1)).toBe("3");
    const labels = t.menu().map((entry) => (entry.type === "normal" ? entry.label : "—"));
    expect(labels).toEqual(["Inbox (3)", "Review the parser · the review is clean", "Send the summary now?", "Log in to Tailscale", "—", "Open operad", "Quit operad"]);
    t.tray.choose("open-chat", { chat: "chat-mail" });
    t.tray.choose("open-inbox", undefined);
    t.tray.choose("open-login", { url: "file:///etc/passwd" });
    t.tray.choose("quit", undefined);
    expect(await t.firstLink).toBe("https://login.tailscale.com/a/abc");
    expect(t.links).toEqual(["https://login.tailscale.com/a/abc"]);
    expect(t.opened).toEqual([{ page: "chat", chat: "chat-mail" }, { page: "inbox" }]);
    expect(t.quits()).toBe(1);
  });

  test("reads again on its schedule; with no server or a failed read nothing waits", async () => {
    let inbox: Inbox | undefined = INBOX;
    const t = setup(() => (inbox === undefined ? undefined : Promise.resolve(inbox)));
    t.tray.start();
    await t.tray.refresh();
    expect(t.titles.at(-1)).toBe("3");
    inbox = undefined;
    t.ticks[0]?.();
    await t.tray.refresh();
    expect(t.titles.at(-1)).toBe("");
    const failing = setup(() => Promise.reject(new Error("no answer")));
    await failing.tray.refresh();
    expect(failing.titles.at(-1)).toBe("");
  });
});
