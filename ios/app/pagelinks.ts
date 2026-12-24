// The pages of the phone that a link in a message opens (../../desktop/src/logic/applinks.ts), above the chat it was
// pressed in. A section of Settings the phone does not have is no page here, so its link is its words.
import { PHONE_SECTIONS, type AppPage } from "../../desktop/src/logic/applinks";
import { WORDS } from "../../desktop/src/logic/words";
import type { PageTarget } from "../../desktop/app/pagebook";
import type { Connection } from "./connection";
import type { Opened } from "./inbox";
import { wikiOpened } from "./wiki";

export function phoneTarget(page: AppPage, connection: Connection): PageTarget | undefined {
  if (page.page === "project") {
    const found = connection.projects.value()?.projects.find((item) => item.id === page.project);
    return found === undefined ? undefined : { page: "project", project: found.id, name: found.name ?? found.id, chat: found.chat };
  }
  if (page.page === "bot") {
    const found = connection.bots.value()?.bots.find((item) => item.id === page.bot);
    return found === undefined ? undefined : { page: "bot", bot: found.id, name: found.name, chat: found.chat };
  }
  if (page.page === "settings" && page.section !== undefined && !PHONE_SECTIONS.includes(page.section)) return undefined;
  return page;
}

/** What is opened above the chat for a page; `from` is the word on the way back. */
export function openedOfPage(target: PageTarget, from: string): Opened {
  if (target.page === "settings") return { chat: "", title: WORDS.settings, appPage: "settings", from, ...(target.section === undefined ? {} : { section: target.section }) };
  if (target.page === "inbox") return { chat: "", title: WORDS.inbox, appPage: "inbox", from };
  if (target.page === "wiki") return wikiOpened({ at: "home" }, WORDS.wiki, from);
  if (target.page === "project") return { chat: target.chat, title: target.name, owner: { type: "project", id: target.project }, from, projectPage: true };
  return { chat: target.chat, title: target.name, owner: { type: "bot", id: target.bot }, from, botPage: true };
}
