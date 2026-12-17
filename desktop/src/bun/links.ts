import type { Inbox } from "../api/operad-api";

/**
 * The one inbox item with a link: the server's Tailscale login. The generated
 * API gives a login item no id of its own (the server lists at most one), so
 * its kind names it. The window names the item, never a URL.
 */
export const LOGIN_ITEM = "login";

/** The link if it is https, else undefined: nothing else is opened in the browser. */
export function httpsLink(url: string): string | undefined {
  try {
    return new URL(url).protocol === "https:" ? url : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Opens the link of the inbox item `item`, as the shell reads it from the
 * server now: only a login item the server lists, and only an https link.
 * Returns whether it opened one.
 */
export async function openInboxLink(
  item: string,
  read: () => Promise<Inbox> | undefined,
  open: (url: string) => void,
): Promise<boolean> {
  if (item !== LOGIN_ITEM) return false;
  const reading = read();
  if (reading === undefined) return false;
  let inbox: Inbox;
  try {
    inbox = await reading;
  } catch {
    return false;
  }
  for (const entry of inbox.items) {
    if (entry.kind !== "login") continue;
    const url = httpsLink(entry.url);
    if (url === undefined) return false;
    open(url);
    return true;
  }
  return false;
}
