import { afterEach, describe, expect, test } from "bun:test";
import { OperadApiError } from "../../src/api/operad-api";
import { memoryCard, saveMemoryRefusal } from "../../src/logic/memoryhint";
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

  test("the refusal of a chat that is not a bot's is shown in the app's words; any other in the server's", () => {
    setWordsLanguage("zh-Hans");
    const refused = new OperadApiError(409, "Only a bot's chat has a memory to save.");
    expect(saveMemoryRefusal(refused, refused.message)).toBe("只有 Bot 的聊天才有记忆可以保存。");
    expect(saveMemoryRefusal(new OperadApiError(404, "there is no chat"), "there is no chat")).toBe("there is no chat");
  });

  test("in Chinese, the owner's words", () => {
    setWordsLanguage("zh-Hans");
    expect(memoryCard({ memoryHint: 75 })?.line).toBe("在对话被压缩之前，先把重要的存下来。");
    expect(memoryCard({ memoryHint: 90 })?.line).toBe("对话很快会被压缩。");
  });
});
