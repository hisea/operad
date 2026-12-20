// The phone's five tabs: their order, their words in both languages, and the Inbox's dot.
import { afterEach, expect, test } from "bun:test";
import { PHONE_TABS, tabBadge, tabTitle } from "../../src/logic/phonetabs";
import { wordsFrom } from "../../src/logic/words";

afterEach(() => wordsFrom(() => "en"));

test("the tabs are the boards' five, in their order", () => {
  expect(PHONE_TABS.map((entry) => entry.tab)).toEqual(["inbox", "projects", "bots", "tasks", "settings"]);
  expect(PHONE_TABS.map((entry) => entry.icon)).toEqual(["inbox", "folder", "bot", "tasks", "gear"]);
});

test("each tab is named by its word of the language in use", () => {
  expect(PHONE_TABS.map((entry) => tabTitle(entry.tab))).toEqual(["Inbox", "Projects", "Bots", "Tasks", "Settings"]);
  wordsFrom(() => "zh-Hans");
  expect(PHONE_TABS.map((entry) => tabTitle(entry.tab))).toEqual(["收件箱", "项目", "Bot", "任务", "设置"]);
});

test("only the Inbox's tab has a mark, a dot while something waits", () => {
  expect(tabBadge("inbox", 0)).toBeUndefined();
  expect(tabBadge("inbox", 3)).toBe("");
  for (const entry of PHONE_TABS) if (entry.tab !== "inbox") expect(tabBadge(entry.tab, 3)).toBeUndefined();
});
