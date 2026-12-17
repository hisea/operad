import { describe, expect, test } from "bun:test";
import type { Inbox } from "../../src/api/operad-api";
import { httpsLink, LOGIN_ITEM, openInboxLink } from "../../src/logic/links";

const SERVER_LINK = "https://login.tailscale.com/a/abc";

function inboxWith(url: string): Inbox {
  return { items: [{ kind: "login", prompt: "Log in to Tailscale", url }] };
}

async function opens(item: string, read: () => Promise<Inbox> | undefined): Promise<string[]> {
  const opened: string[] = [];
  await openInboxLink(item, read, (url) => opened.push(url));
  return opened;
}

describe("opening an inbox item's link", () => {
  test("opens the https link the server gives for its login item", async () => {
    expect(await opens(LOGIN_ITEM, () => Promise.resolve(inboxWith(SERVER_LINK)))).toEqual([SERVER_LINK]);
  });

  test("opens nothing the server did not give: no login item, another item, no server, a failed read", async () => {
    const question: Inbox = { items: [{ kind: "question", chat: "c1", question: { id: "q1", text: "Go?", askedAt: 1 } }] };
    expect(await opens(LOGIN_ITEM, () => Promise.resolve(question))).toEqual([]);
    expect(await opens("https://evil.example/x", () => Promise.resolve(inboxWith(SERVER_LINK)))).toEqual([]);
    expect(await opens(LOGIN_ITEM, () => undefined)).toEqual([]);
    expect(await opens(LOGIN_ITEM, () => Promise.reject(new Error("no answer")))).toEqual([]);
  });

  test("opens only https, whatever the server gives", async () => {
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "operad://pair?url=x&token=y", "http://login.tailscale.com/a/abc", "not a url"]) {
      expect(await opens(LOGIN_ITEM, () => Promise.resolve(inboxWith(url)))).toEqual([]);
      expect(httpsLink(url)).toBeUndefined();
    }
    expect(httpsLink(SERVER_LINK)).toBe(SERVER_LINK);
  });
});
