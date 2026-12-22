import { afterEach, describe, expect, test } from "bun:test";
import type { Question } from "../../src/api/operad-api";
import { questionHeading, questionRows, serverWord } from "../../src/logic/serverquestion";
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

  test("a question with no rows, and a word with no translation, are shown as they came", () => {
    setWordsLanguage("zh-Hans");
    const plain: Question = { id: "q2", text: "Change .operad/project.json of harbor?\n\n- a\n+ b", askedAt: 1 };
    expect(questionHeading(plain)).toBe(plain.text);
    expect(questionRows(plain)).toEqual([]);
    expect(serverWord("Apply")).toBe("Apply");
    expect(questionHeading({ ...ADD, text: "Some other question?\n\nFolder: x" })).toBe("Some other question?");
  });
});
