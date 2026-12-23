// Links in a message to a page of the apps (owner, 2026-12-23): an ordinary Markdown link with an address of operad's
// own, `operad://open/…`. This is the one table of those addresses, for both apps, and the reading of one. An address
// only names a page: none does or fills in anything, and none takes free text or a web address. `operad://pair?…` is
// the pairing link (./pairlink.ts) and no address of this table. The manual lists the same addresses (docs/user/bots.md).

import type { Section } from "./settingspage";

/** A page an address names. A project or a bot is named by its id; whether it is there is the app's to say. */
export type AppPage =
  | { readonly page: "settings"; readonly section?: Section }
  | { readonly page: "inbox" }
  | { readonly page: "wiki" }
  | { readonly page: "project"; readonly project: string }
  | { readonly page: "bot"; readonly bot: string };

const OPEN = "operad://open/";

/** The addresses that are whole as they stand. */
export const PAGE_ADDRESSES: Readonly<Record<string, AppPage>> = {
  [`${OPEN}settings`]: { page: "settings" },
  [`${OPEN}settings/agents`]: { page: "settings", section: "agents" },
  [`${OPEN}settings/language`]: { page: "settings", section: "language" },
  [`${OPEN}settings/theme`]: { page: "settings", section: "theme" },
  [`${OPEN}settings/app-icon`]: { page: "settings", section: "appIcon" },
  [`${OPEN}settings/fonts`]: { page: "settings", section: "fonts" },
  [`${OPEN}settings/notifications`]: { page: "settings", section: "notifications" },
  [`${OPEN}settings/tailnet`]: { page: "settings", section: "tailnet" },
  [`${OPEN}settings/worker-nodes`]: { page: "settings", section: "nodes" },
  [`${OPEN}settings/editor`]: { page: "settings", section: "editor" },
  [`${OPEN}inbox`]: { page: "inbox" },
  [`${OPEN}wiki`]: { page: "wiki" },
};

/** The addresses that end with an id: a project's page (its tasks) and a bot's. */
export const NAMED_ADDRESSES: Readonly<Record<string, (id: string) => AppPage>> = {
  [`${OPEN}projects/`]: (project) => ({ page: "project", project }),
  [`${OPEN}bots/`]: (bot) => ({ page: "bot", bot }),
};

/** The sections of Settings the phone's one page has. */
export const PHONE_SECTIONS: readonly Section[] = ["language", "theme", "appIcon", "fonts", "tailnet"];

/** The id an address ends with: one part of it, nothing after it. */
function idOf(part: string): string | undefined {
  if (part === "" || /[/?#]/.test(part)) return undefined;
  try {
    return decodeURIComponent(part);
  } catch {
    return undefined;
  }
}

/** The page an address names; undefined for anything that is not exactly an address of the table. */
export function readAddress(url: string): AppPage | undefined {
  if (Object.hasOwn(PAGE_ADDRESSES, url)) return PAGE_ADDRESSES[url];
  for (const [start, page] of Object.entries(NAMED_ADDRESSES)) {
    if (!url.startsWith(start)) continue;
    const id = idOf(url.slice(start.length));
    return id === undefined ? undefined : page(id);
  }
  return undefined;
}

/** Whether a link's address is operad's own and not the pairing link's: such a link opens a page or is plain text. */
export function isAppLink(url: string): boolean {
  return /^operad:/i.test(url) && !/^operad:\/\/pair(\?|$)/.test(url);
}

/** The words of a link that is not to be one; undefined for every other node. */
function wordsOf(item: unknown, opens: (page: AppPage) => boolean): readonly unknown[] | undefined {
  if (typeof item !== "object" || item === null) return undefined;
  const node = item as Record<string, unknown>;
  const url = node["url"];
  const content = node["content"];
  if (node["type"] !== "link" || typeof url !== "string" || !Array.isArray(content) || !isAppLink(url)) return undefined;
  const page = readAddress(url);
  return page !== undefined && opens(page) ? undefined : content;
}

function plain(value: unknown, opens: (page: AppPage) => boolean): unknown {
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.flatMap((item: unknown) => {
      const words = wordsOf(item, opens);
      const inner = plain(words ?? item, opens);
      if (words !== undefined || inner !== item) changed = true;
      return words === undefined ? [inner] : (inner as readonly unknown[]);
    });
    return changed ? next : value;
  }
  if (typeof value !== "object" || value === null) return value;
  let changed = false;
  const copy: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    const next = plain(inner, opens);
    if (next !== inner) changed = true;
    copy[key] = next;
  }
  return changed ? copy : value;
}

/**
 * A read document in which a link of operad's own that does not open a page here is its words alone. Every other link
 * stays. A document with none is returned as it was.
 */
export function withPageLinks<Doc>(document: Doc, opens: (page: AppPage) => boolean): Doc {
  return plain(document, opens) as Doc;
}
