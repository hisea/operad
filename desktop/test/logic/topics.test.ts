// A bot's topics in the sidebar and on the All topics page: which show, in what order, and the second level's line.
import { expect, test } from "bun:test";
import type { Topic } from "../../src/api/operad-api";
import { BRANCH, childBranchPath, childBranchSvg, childLeadSvg } from "../../src/logic/sidegroups";
import { isTopicChat, sidebarTopics, titleToSave, topicGroups, topicTitle } from "../../src/logic/topics";

const topic = (n: number, lastAt: number, closed = false): Topic => ({
  chat: `bot-b1.topic-${n}`,
  bot: "b1",
  title: `Topic ${n}`,
  lastAt,
  fromTelegram: false,
  closed,
});

const chats = (list: readonly Topic[]): readonly string[] => list.map((one) => one.chat);

test("the sidebar shows the three most recently used open topics, the most recent first", () => {
  const topics = [topic(1, 10), topic(2, 50), topic(3, 30), topic(4, 40), topic(5, 60, true)];
  expect(chats(sidebarTopics(topics))).toEqual(["bot-b1.topic-2", "bot-b1.topic-4", "bot-b1.topic-3"]);
  expect(chats(sidebarTopics([topic(1, 10)]))).toEqual(["bot-b1.topic-1"]);
  expect(sidebarTopics([])).toEqual([]);
});

test("the open topic shows at its own place when it is not one of the three, a closed one never", () => {
  const topics = [topic(1, 10), topic(2, 50), topic(3, 30), topic(4, 40), topic(5, 60, true)];
  expect(chats(sidebarTopics(topics, "bot-b1.topic-1"))).toEqual(["bot-b1.topic-2", "bot-b1.topic-4", "bot-b1.topic-3", "bot-b1.topic-1"]);
  expect(chats(sidebarTopics(topics, "bot-b1.topic-5"))).toEqual(["bot-b1.topic-2", "bot-b1.topic-4", "bot-b1.topic-3"]);
  expect(chats(sidebarTopics(topics, "bot-b1.topic-4"))).toEqual(["bot-b1.topic-2", "bot-b1.topic-4", "bot-b1.topic-3"]);
});

test("All topics groups them into open and closed, each the most recently used first", () => {
  const groups = topicGroups([topic(1, 10, true), topic(2, 50), topic(3, 30, true), topic(4, 40)]);
  expect(chats(groups.open)).toEqual(["bot-b1.topic-2", "bot-b1.topic-4"]);
  expect(chats(groups.closed)).toEqual(["bot-b1.topic-3", "bot-b1.topic-1"]);
});

test("a topic without a title is New topic, and Save sends the trimmed title or nothing", () => {
  expect(topicTitle({})).toBe("New topic");
  expect(topicTitle({ title: "  " })).toBe("New topic");
  expect(topicTitle({ title: "Tea" })).toBe("Tea");
  expect(titleToSave("  Merges ")).toBe("Merges");
  expect(titleToSave("   ")).toBeUndefined();
});

test("a topic's chat is one beside the bot's own", () => {
  expect(isTopicChat("bot-b1.topic-2")).toBe(true);
  expect(isTopicChat("bot-b1.telegram-555-7")).toBe(true);
  expect(isTopicChat("bot-b1")).toBe(false);
  expect(isTopicChat("chat-1")).toBe(false);
});

test("the second level's line: the first level goes on past it unless its item is last, and its own turns into the row", () => {
  // The board's `M40 61V69Q40 77 46 77H48` from a row that starts at 62: 8 down and 6 across into the row's middle.
  expect(childBranchPath(false, false)).toBe(`M${BRANCH.lineX} 0V31M40 0V31M40 7Q40 15 46 15H48`);
  expect(childBranchPath(true, false)).toBe(`M${BRANCH.lineX} 0V31M40 0V7Q40 15 46 15H48`);
  expect(childBranchPath(true, true)).toBe("M40 0V7Q40 15 46 15H48");
  for (const [last, parentLast] of [[false, false], [false, true], [true, false], [true, true]] as const) {
    expect(childBranchSvg(last, parentLast, "#000").match(/<path /g)?.length).toBe(1);
  }
  // The 1px above the first row, on the second level's vertical only: the first level's own piece already covers it.
  expect(childLeadSvg("#000")).toContain('width="50" height="1"');
  expect(childLeadSvg("#000")).toContain('d="M40 0V1"');
  expect(childBranchSvg(true, true, "#000")).toContain('width="50" height="30"');
  expect(childBranchSvg(false, true, "#000")).toContain('width="50" height="31"');
});
