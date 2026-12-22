// The phone's five tabs: their order, their words in both languages, and the Inbox's dot.
import { afterEach, expect, test } from "bun:test";
import { PHONE_TABS, tabBadge, tabTitle } from "../../src/logic/phonetabs";
import { wordsFrom } from "../../src/logic/words";

afterEach(() => wordsFrom(() => "en"));

test("the tabs are the boards' five, in their order", () => {
  expect(PHONE_TABS.map((entry) => entry.tab)).toEqual(["inbox", "tasks", "bots", "projects", "settings"]);
  expect(PHONE_TABS.map((entry) => entry.icon)).toEqual(["inbox", "tasks", "bot", "stack", "gear"]);
});

test("each tab is named, shown and read out, by its word of the language in use, in the bar's order", () => {
  expect(PHONE_TABS.map((entry) => tabTitle(entry.tab))).toEqual(["Inbox", "Tasks", "Bots", "Projects", "Settings"]);
  wordsFrom(() => "zh-Hans");
  expect(PHONE_TABS.map((entry) => tabTitle(entry.tab))).toEqual(["收件箱", "任务", "Bot", "项目", "设置"]);
});

test("only the Inbox's tab has a mark, a dot while something waits", () => {
  expect(tabBadge("inbox", 0)).toBeUndefined();
  expect(tabBadge("inbox", 3)).toBe("");
  for (const entry of PHONE_TABS) if (entry.tab !== "inbox") expect(tabBadge(entry.tab, 3)).toBeUndefined();
});

// A headless run has no system tab bar, so the wiring is read from the source: the bar's items, its selected
// place and the tab a press chooses all come from the one list, in its order.
test("the phone's root draws the system's tab bar from the list of tabs, in its order", async () => {
  const { readFileSync } = await import("node:fs");
  const root = readFileSync(new URL("../../../ios/app/root.tsx", import.meta.url), "utf8");
  expect(root).toContain("items={PHONE_TABS.map((entry) => {");
  expect(root).toContain("selectedIndex={PHONE_TABS.findIndex((entry) => entry.tab === tab())}");
  expect(root).toContain("const chosen = PHONE_TABS[index];");
  // What the screen reader says of a tab is its item's title, so it reads them in the same order.
  expect(root).toContain("return { title: tabTitle(entry.tab), icon:");
});
