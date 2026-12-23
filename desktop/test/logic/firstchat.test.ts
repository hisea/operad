// A bot's empty Main chat: when its three rows show, what each says in both languages, and what a press leaves in the
// field.
import { afterAll, describe, expect, test } from "bun:test";
import { draftWithStart, FIRST_ROWS, showsFirstRows } from "../../src/logic/firstchat";
import { wordsFrom, type Language } from "../../src/logic/words";

let language: Language = "en";
wordsFrom(() => language);
afterAll(() => {
  language = "en";
});

describe("the three rows show in an empty Main chat of a bot, and nowhere else", () => {
  const cases: readonly (readonly [string, boolean, string, boolean, boolean])[] = [
    ["a bot's Main chat with nothing in it", true, "bot-bot-1a2b3c", true, true],
    ["after the first message", true, "bot-helper", false, false],
    ["a topic of the bot", true, "bot-helper.1", true, false],
    ["a chat that is no bot's own", false, "task-1", true, false],
  ];
  for (const [name, bot, id, nothingSaid, shows] of cases) {
    test(name, () => expect(showsFirstRows({ bot, id }, nothingSaid)).toBe(shows));
  }
});

test("each row has its words and the start of its message, in both languages", () => {
  const rows = (of: Language) => {
    language = of;
    return FIRST_ROWS.map((row) => [row.title(), row.line(), row.start()]);
  };
  expect(rows("en")).toEqual([
    ["Make something new", "Say what you want. No code needed.", "I want to make "],
    ["Add a project", "Give it a folder. It opens tasks there and follows them.", "Add the project in the folder "],
    ["Do something on a schedule", "Every morning, a summary of what was merged.", "Every morning at 9, "],
  ]);
  expect(rows("zh-Hans")).toEqual([
    ["做个新东西", "说说你想要什么，不需要懂代码。", "我想做一个"],
    ["添加一个项目", "给它一个文件夹。它会在那里开任务并跟进。", "添加这个文件夹里的项目："],
    ["定时做一件事", "每天早上，总结合并了什么。", "每天早上 9 点，"],
  ]);
  language = "en";
});

test("a press starts the message, another row takes the place of an untouched start, and what was written stays", () => {
  const cases: readonly (readonly [string, string])[] = [
    ["", "I want to make "],
    ["Every morning at 9, ", "I want to make "],
    ["I want to make ", "I want to make "],
    ["a game", "I want to make a game"],
    ["I want to make a game", "I want to make a game"],
  ];
  for (const [draft, after] of cases) expect([draft, draftWithStart(draft, "I want to make ")]).toEqual([draft, after]);
});
