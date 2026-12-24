// The pages a link in a message can open (../src/logic/applinks.ts), as the app knows them now: a project or a bot that
// is there, with its name and its chat, and a page this app has. Each app says it once; both apps read their chats' text
// with it. What it reads of the app's lists is tracked, so a link becomes one when its project is read.
import type { AppPage } from "../src/logic/applinks";
import type { Section } from "../src/logic/settingspage";

export type PageTarget =
  | { readonly page: "settings"; readonly section?: Section }
  | { readonly page: "inbox" }
  | { readonly page: "wiki" }
  | { readonly page: "project"; readonly project: string; readonly name: string; readonly chat: string }
  | { readonly page: "bot"; readonly bot: string; readonly name: string; readonly chat: string };

let find: (page: AppPage) => PageTarget | undefined = () => undefined;

export function knowPages(of: (page: AppPage) => PageTarget | undefined): void {
  find = of;
}

/** Where a page leads in this app; undefined when the app has no such page. */
export function pageTarget(page: AppPage): PageTarget | undefined {
  return find(page);
}
