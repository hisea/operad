import { afterEach, describe, expect, test } from "bun:test";
import { memoryCard } from "../../src/logic/memoryhint";
import { setWordsLanguage } from "../../src/logic/words";

describe("the card under a reply whose context reached 75% or 90%", () => {
  afterEach(() => setWordsLanguage("en"));

  test("75: save what matters before the chat is compacted", () => {
    expect(memoryCard({ memoryHint: 75 })).toEqual({ used: "Context used: 75%", line: "Save what matters before the chat is compacted." });
  });

  test("90: the chat will be compacted soon", () => {
    expect(memoryCard({ memoryHint: 90 })).toEqual({ used: "Context used: 90%", line: "The chat will be compacted soon." });
  });

  test("a reply without a hint has no card", () => {
    expect(memoryCard({})).toBeUndefined();
    expect(memoryCard({ memoryHint: 50 })).toBeUndefined();
  });

  test("in Chinese, the owner's words", () => {
    setWordsLanguage("zh-Hans");
    expect(memoryCard({ memoryHint: 75 })?.line).toBe("在对话被压缩之前，先把重要的存下来。");
    expect(memoryCard({ memoryHint: 90 })?.line).toBe("对话很快会被压缩。");
  });
});
