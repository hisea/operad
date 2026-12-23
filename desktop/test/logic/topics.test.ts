// A bot's topics: the groups of the All topics page, a topic's name, a title as it is sent and which chat is a topic.
import { expect, test } from "bun:test";
import type { Topic } from "../../src/api/operad-api";
import { isTopicChat, titleToSave, topicGroups, topicTitle } from "../../src/logic/topics";

const topic = (n: number, lastAt: number, closed = false): Topic => ({
  chat: `bot-b1.topic-${n}`,
  bot: "b1",
  title: `Topic ${n}`,
  lastAt,
  fromTelegram: false,
  closed,
});

const chats = (list: readonly Topic[]): readonly string[] => list.map((one) => one.chat);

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
