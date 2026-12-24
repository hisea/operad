import { afterEach, describe, expect, test } from "bun:test";
import type { Question } from "../../src/api/operad-api";
import { choiceWord, questionHeading, questionRows, serverWord } from "../../src/logic/serverquestion";
import { answerFor } from "../../src/logic/tasks";
import { setWordsLanguage } from "../../src/logic/words";

afterEach(() => setWordsLanguage("en"));

const ADD: Question = {
  id: "q1",
  text: "Add this project?\n\nFolder: /work/harbor\n\nTest command: bun test",
  askedAt: 1,
  details: [
    { label: "Folder", value: "/work/harbor" },
    { label: "Test command", value: "bun test" },
    { label: "Agent", value: "claude · opus" },
  ],
};

describe("a question of the server with rows", () => {
  test("its title is the first line, and its rows keep their values", () => {
    expect(questionHeading(ADD)).toBe("Add this project?");
    expect(questionRows(ADD)).toEqual([
      { label: "Folder", value: "/work/harbor" },
      { label: "Test command", value: "bun test" },
      { label: "Agent", value: "claude · opus" },
    ]);
  });

  test("in Chinese the approved words are the Chinese ones and the values stay as they are", () => {
    setWordsLanguage("zh-Hans");
    expect(questionHeading(ADD)).toBe("添加这个项目？");
    expect(questionRows(ADD).map((row) => row.label)).toEqual(["文件夹", "测试命令", "Agent"]);
    expect(questionRows(ADD)[1]?.value).toBe("bun test");
    expect(serverWord("Add")).toBe("添加");
    expect(serverWord("Don't add")).toBe("不添加");
    expect(serverWord("Remove this project? Its folder stays on this computer.")).toBe("移除这个项目？它的文件夹会留在这台电脑上。");
    expect(serverWord("Cancel")).toBe("取消");
  });

  test("the choice that allows all commands of a chat is the approved word, shown and sent as the server's", () => {
    const question: Question = { id: "q3", text: "Run this command? pwd", askedAt: 1, choices: [{ label: "allow_once" }, { label: "Allow all in this chat" }, { label: "reject_once" }] };
    const given = { choice: "Allow all in this chat" };
    expect(serverWord("Allow all in this chat")).toBe("Allow all in this chat");
    expect(answerFor(question, given)).toEqual({ body: given, shown: "Allow all in this chat" });
    setWordsLanguage("zh-Hans");
    expect(serverWord("Allow all in this chat")).toBe("这个对话里都允许");
    expect(choiceWord(question, "Allow all in this chat")).toBe("这个对话里都允许");
    // What is sent stays the server's label; only the line that shows it is translated.
    expect(answerFor(question, given)).toEqual({ body: given, shown: "这个对话里都允许" });
  });

  test.each([
    ["allow_once", "Allow once", "只允许这一次"],
    ["reject_once", "Don't allow", "不允许"],
    ["send_once", "Send once", "只发这一次"],
    ["allow_always", "allow_always", "allow_always"],
    ["Allow_once", "Allow_once", "Allow_once"],
    ["allow_once please", "allow_once please", "allow_once please"],
  ])("the choice %s reads %s, or %s in Chinese, and is sent as its label", (label, english, chinese) => {
    const one: Question = { id: "q4", text: "Run this command? pwd", askedAt: 1, choices: [{ label }] };
    for (const [language, word] of [["en", english], ["zh-Hans", chinese]] as const) {
      setWordsLanguage(language);
      expect([choiceWord(one, label), serverWord(label)]).toEqual([word, word]);
      expect(answerFor(one, { choice: label })).toEqual({ body: { choice: label }, shown: word });
      expect(answerFor({ ...one, multiple: true }, { choices: [label] })).toEqual({ body: { choices: [label] }, shown: word });
    }
  });

  test.each([
    ["Add", "添加"],
    ["Don't add", "不添加"],
    ["Remove", "移除"],
    ["Cancel", "取消"],
  ])("the choice %s of the server's question reads %s in Chinese, an agent's own stays, and both are sent as the label", (label, chinese) => {
    const agents: Question = { id: "q5", text: "Which?", askedAt: 1, choices: [{ label }] };
    const servers: Question = { ...ADD, choices: [{ label }] };
    for (const [language, word] of [["en", label], ["zh-Hans", chinese]] as const) {
      setWordsLanguage(language);
      expect(answerFor(servers, { choice: label })).toEqual({ body: { choice: label }, shown: word });
      expect(answerFor({ ...servers, multiple: true }, { choices: [label] })).toEqual({ body: { choices: [label] }, shown: word });
      expect(answerFor(agents, { choice: label })).toEqual({ body: { choice: label }, shown: label });
      expect(choiceWord({ details: [] }, label)).toBe(label);
    }
  });

  test("a question with no rows, and a word with no translation, are shown as they came", () => {
    setWordsLanguage("zh-Hans");
    const plain: Question = { id: "q2", text: "Change .operad/project.json of harbor?\n\n- a\n+ b", askedAt: 1 };
    expect(questionHeading(plain)).toBe(plain.text);
    expect(questionRows(plain)).toEqual([]);
    expect(serverWord("Apply")).toBe("Apply");
    expect(questionHeading({ ...ADD, text: "Some other question?\n\nFolder: x" })).toBe("Some other question?");
  });
});
