import { afterEach, describe, expect, test } from "bun:test";
import { isLanguageChoice, isSimplifiedChinese, languageOf, systemLanguage } from "../../src/logic/language";
import { languageChoiceOf, withLanguageChoice } from "../../src/logic/settings";
import { span } from "../../src/logic/steps";
import { panelAgent, windowLine } from "../../src/logic/tray";
import { formatTook, formatTokens } from "../../src/logic/chatpage";
import { notUsedLine } from "../../src/logic/settingspage";
import { ago, formatDuration } from "../../src/logic/steps";
import { setWordsLanguage, STATE_WORDS, STEP_WORDS, WORD_TABLES, WORDS, wordsFrom, wordsLanguage, type Words } from "../../src/logic/words";

afterEach(() => setWordsLanguage("en"));

describe("the system's language", () => {
  test("any Simplified Chinese tag gives zh-Hans", () => {
    for (const tag of ["zh", "zh-CN", "zh-SG", "zh-Hans", "zh-Hans-CN", "zh-Hans-HK", "zh_CN", "ZH-cn"]) {
      expect(isSimplifiedChinese(tag)).toBe(true);
      expect(systemLanguage([tag])).toBe("zh-Hans");
    }
  });

  test("Traditional Chinese and every other language give English", () => {
    for (const tag of ["zh-TW", "zh-HK", "zh-MO", "zh-Hant", "zh-Hant-TW", "en", "en-US", "fr-FR", "ja-JP", "", "zhx"]) {
      expect(isSimplifiedChinese(tag)).toBe(false);
      expect(systemLanguage([tag])).toBe("en");
    }
    expect(systemLanguage([])).toBe("en");
  });

  test("the most preferred language decides", () => {
    expect(systemLanguage(["zh-CN", "en-US"])).toBe("zh-Hans");
    expect(systemLanguage(["en-US", "zh-CN"])).toBe("en");
    expect(systemLanguage(["zh-TW", "zh-CN"])).toBe("en");
  });

  test("a choice other than system ignores the system", () => {
    expect(languageOf("en", ["zh-CN"])).toBe("en");
    expect(languageOf("zh-Hans", ["en-US"])).toBe("zh-Hans");
    expect(languageOf("system", ["zh-CN"])).toBe("zh-Hans");
  });
});

describe("the language choice in desktop.json", () => {
  test("reads the three values; a missing, broken or unknown value is system", () => {
    for (const value of ["system", "en", "zh-Hans"] as const) expect(languageChoiceOf(JSON.stringify({ language: value }))).toBe(value);
    for (const text of [undefined, "", "{not json", "[]", "{}", '{"language":"fr"}', '{"language":3}', '{"language":null}', '{"language":["en"]}']) {
      expect(languageChoiceOf(text)).toBe("system");
    }
    expect(isLanguageChoice("zh-hans")).toBe(false);
  });

  test("a write keeps every key it does not know", () => {
    const text = JSON.stringify({ address: "http://a", unknown: [1, { x: 2 }], theme: { light: "paper" }, language: "en" });
    expect(JSON.parse(withLanguageChoice(text, "zh-Hans"))).toEqual({ address: "http://a", unknown: [1, { x: 2 }], theme: { light: "paper" }, language: "zh-Hans" });
    expect(JSON.parse(withLanguageChoice(undefined, "en"))).toEqual({ language: "en" });
    expect(JSON.parse(withLanguageChoice("{not json", "system"))).toEqual({ language: "system" });
  });
});

describe("the words by language", () => {
  test("the words follow the language in use, at each read", () => {
    expect(WORDS.inbox).toBe("Inbox");
    expect(STATE_WORDS.pending).toBe("Pending");
    expect(STEP_WORDS.review).toBe("in review");
    setWordsLanguage("zh-Hans");
    expect(WORDS.inbox).toBe("收件箱");
    expect(STATE_WORDS.pending).toBe("待处理");
    expect(STEP_WORDS.review).toBe("审查中");
    let now: "en" | "zh-Hans" = "en";
    wordsFrom(() => now);
    expect(WORDS.settings).toBe("Settings");
    now = "zh-Hans";
    expect(wordsLanguage()).toBe("zh-Hans");
    expect(WORDS.settings).toBe("设置");
  });

  test("the owner's words: 收件箱, 待处理, and Bot, Agent, Token stay English", () => {
    const zh = WORD_TABLES["zh-Hans"];
    expect(zh.inbox).toBe("收件箱");
    expect(zh.states.pending).toBe("待处理");
    expect([zh.bot, zh.bots, zh.agent, zh.token]).toEqual(["Bot", "Bot", "Agent", "Token"]);
  });

  test("every word is there in both languages, of the same kind, and none is empty", () => {
    const en = WORD_TABLES.en;
    const zh = WORD_TABLES["zh-Hans"];
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort());
    for (const key of Object.keys(en) as (keyof Words)[]) {
      expect(typeof zh[key]).toBe(typeof en[key]);
      if (typeof zh[key] === "string") expect(zh[key]).not.toBe("");
    }
  });

  test("the pairing sentence is whole in each language and names the command once", () => {
    expect(WORD_TABLES.en.pairLine).toBe("Run `operad pair` on the computer with the server, then paste its link here.");
    expect(WORD_TABLES["zh-Hans"].pairLine).toBe("在运行服务器的电脑上执行 `operad pair`，然后把链接粘贴到这里。");
  });

  test("numbers and names are a function per language", () => {
    const en = WORD_TABLES.en;
    const zh = WORD_TABLES["zh-Hans"];
    expect([en.steps(1), en.steps(3), zh.steps(1), zh.steps(3)]).toEqual(["1 step", "3 steps", "1 步", "3 步"]);
    expect([en.tasksWait(3), zh.tasksWait(3), zh.oneTaskWaits]).toEqual(["3 tasks wait for this", "有 3 个任务在等它", "有 1 个任务在等它"]);
    expect([en.failedCount(2), zh.failedCount(2), en.refusedCount(1), zh.refusedCount(1)]).toEqual(["2 failed", "2 个失败", "1 refused", "1 个被拒绝"]);
    expect([en.messageAgent("Claude"), zh.messageAgent("Claude")]).toEqual(["Message Claude…", "给 Claude 发消息…"]);
    expect(zh.sentGoesOn("Claude")).toBe("已发给 Claude。任务继续。");
    expect(zh.mergingStarts("t2")).toBe("正在合并。合并后 t2 开始。");
  });
});

describe("times in the menu and the lists", () => {
  const minute = 60_000;
  test("English reads as it did", () => {
    expect(span(45 * minute)).toBe("45m");
    expect(span(125 * minute)).toBe("2h 5m");
    expect(span(60 * minute)).toBe("1h");
    expect(span((3 * 24 + 4) * 60 * minute)).toBe("3d 4h");
    expect(ago(30 * minute, 28 * minute)).toBe("2m");
    expect(windowLine({ label: "5h", leftPercent: 60, resetsAt: 125 * minute }, 0)).toBe("5h 60% left · resets in 2h 5m");
    expect(windowLine({ label: "5h", leftPercent: 62 }, 0)).toBe("5h 62% left");
    expect(WORDS.notCurrentRead("5m")).toBe("Not current, read 5m ago");
    expect(WORDS.agoLine("5m")).toBe("5m ago");
  });

  test("Chinese is whole sentences with the number and its unit in Chinese", () => {
    setWordsLanguage("zh-Hans");
    expect(span(45 * minute)).toBe("45 分钟");
    expect(span(125 * minute)).toBe("2 小时 5 分钟");
    expect(span((3 * 24 + 4) * 60 * minute)).toBe("3 天 4 小时");
    expect(windowLine({ label: "5h", leftPercent: 60, resetsAt: 180 * minute }, 0)).toBe("5h 剩余 60% · 3 小时后重置");
    expect(windowLine({ label: "5h", leftPercent: 62 }, 0)).toBe("5h 剩余 62%");
    expect(WORDS.notCurrentRead(span(5 * minute))).toBe("数据不是最新，5 分钟前读取");
    expect(WORDS.agoLine(ago(10 * minute, 0))).toBe("10 分钟前");
    const grok = panelAgent({ id: "x", title: "Grok", windows: [], stale: true, error: "e" }, 0);
    expect([grok.shareText, grok.note]).toEqual(["还没有数据", "数据不是最新：e"]);
    expect(panelAgent({ id: "c", title: "Claude", windows: [{ label: "5h", leftPercent: 12 }], stale: false }, 0).shareText).toBe("剩余 12%");
  });
});

describe("durations, token counts and the not-used line", () => {
  test("English reads as it did", () => {
    expect(formatTook(0)).toBe("<1s");
    expect(formatTook(8_000)).toBe("8s");
    expect(formatTook(228_000)).toBe("3m 48s");
    expect(formatTook(3_900_000)).toBe("1h 5m");
    expect(formatDuration(228_000)).toBe("3m 48s");
    expect(formatTokens(1)).toBe("1 token");
    expect(formatTokens(86_000)).toBe("86k tokens");
    expect(notUsedLine("a.tokens: weak is 3:1")).toBe("Not used: weak is 3:1");
  });

  test("Chinese: one function for each, the unit in Chinese", () => {
    setWordsLanguage("zh-Hans");
    expect(formatTook(0)).toBe("不到 1 秒");
    expect(formatTook(8_000)).toBe("8 秒");
    expect(formatTook(228_000)).toBe("3 分 48 秒");
    expect(formatTook(120_000)).toBe("2 分");
    expect(formatTook(7_500_000)).toBe("2 小时 5 分");
    expect(formatDuration(228_000)).toBe("3 分 48 秒");
    expect(formatTokens(1)).toBe("1 Token");
    expect(formatTokens(86_000)).toBe("86k Token");
    expect(formatTokens(1_500_000)).toBe("1.5M Token");
    expect(notUsedLine("a.tokens: weak is 3:1")).toBe("未使用：weak is 3:1");
  });
});
