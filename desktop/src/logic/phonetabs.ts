/**
 * The phone's five tabs, in the order of the boards (Inbox, Projects, Bots,
 * Tasks, Settings): each one's drawing from the design's set, its word, and
 * the Inbox tab's mark, a dot while something waits. Pure; the system's tab
 * bar draws them.
 */
import type { IconName } from "./icons";
import { WORDS } from "./words";

export type PhoneTab = "inbox" | "projects" | "bots" | "tasks" | "settings";

export const PHONE_TABS: readonly { readonly tab: PhoneTab; readonly icon: IconName }[] = [
  { tab: "inbox", icon: "inbox" },
  { tab: "projects", icon: "folder" },
  { tab: "bots", icon: "bot" },
  { tab: "tasks", icon: "tasks" },
  { tab: "settings", icon: "gear" },
];

/** The word of a tab (ADR 0002 D2), in the language in use. */
export function tabTitle(tab: PhoneTab): string {
  return WORDS[tab];
}

/** The tab's badge: `""` is the system's small dot, drawn on the Inbox's tab while at least one thing waits; none elsewhere. */
export function tabBadge(tab: PhoneTab, waiting: number): string | undefined {
  return tab === "inbox" && waiting > 0 ? "" : undefined;
}
