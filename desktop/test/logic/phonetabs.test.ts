// The phone's five tabs: their order, their words in both languages, and the Inbox's dot.
import { afterEach, expect, test } from "bun:test";
import { PHONE_TABS, tabBadge, tabTitle } from "../../src/logic/phonetabs";
import { wordsFrom } from "../../src/logic/words";

afterEach(() => wordsFrom(() => "en"));

test("the tabs are the boards' five, in their order", () => {
  expect(PHONE_TABS.map((entry) => entry.tab)).toEqual(["inbox", "bots", "projects", "tasks", "settings"]);
  expect(PHONE_TABS.map((entry) => entry.icon)).toEqual(["inbox", "bot", "stack", "tasks", "gear"]);
});

test("each tab is named by its word of the language in use", () => {
  expect(PHONE_TABS.map((entry) => tabTitle(entry.tab))).toEqual(["Inbox", "Bots", "Projects", "Tasks", "Settings"]);
  wordsFrom(() => "zh-Hans");
  expect(PHONE_TABS.map((entry) => tabTitle(entry.tab))).toEqual(["收件箱", "Bot", "项目", "任务", "设置"]);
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
});
