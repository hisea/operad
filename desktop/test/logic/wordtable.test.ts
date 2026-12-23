import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { wordRows, wordTableMarkdown } from "../../src/logic/wordtable";
import { WORD_TABLES, type Words } from "../../src/logic/words";

const ROOT = new URL("../../", import.meta.url).pathname;

describe("the table of words", () => {
  test("every key has a text in both languages, none empty, of the same kind", () => {
    const en = WORD_TABLES.en;
    const zh = WORD_TABLES["zh-Hans"];
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort());
    for (const key of Object.keys(en) as (keyof Words)[]) {
      expect(typeof zh[key]).toBe(typeof en[key]);
      if (typeof en[key] === "string") {
        expect(en[key]).not.toBe("");
        expect(zh[key]).not.toBe("");
      }
    }
  });

  test("every line with a number or a name shows an example, in both languages, and none is empty", () => {
    const rows = wordRows();
    const functions = Object.entries(WORD_TABLES.en).filter(([, value]) => typeof value === "function");
    for (const [key] of functions) {
      expect(rows.some((row) => row.key === key)).toBe(true);
    }
    for (const row of rows) {
      expect(row.en).not.toBe("");
      expect(row.zh).not.toBe("");
    }
    // The Chinese is not the English with a number in it.
    expect(rows.filter((row) => row.key === "durationText").map((row) => row.zh)).toEqual(["8 秒", "3 分 48 秒", "2 小时 5 分"]);
    expect(rows.filter((row) => row.key === "spanText").map((row) => row.zh)).toEqual(["45 分钟", "2 小时 5 分钟", "3 天 4 小时"]);
    expect(rows.filter((row) => row.key === "questionEnded").map((row) => row.zh)).toEqual(["已回答", "已回答：yes", "已不再等待"]);
    expect(rows.filter((row) => row.key === "tokenCount").map((row) => row.zh)).toEqual(["86k Token", "1 Token"]);
    expect(rows.filter((row) => row.key === "usageLine").map((row) => row.zh)).toEqual(["5h 剩余 60% · 2 小时 5 分钟后重置", "7d 剩余 20%"]);
    expect(rows.find((row) => row.key === "notCurrentRead")?.zh).toBe("数据不是最新，5 分钟前读取");
    expect(rows.find((row) => row.key === "checksFailed")?.zh).toBe("测试失败");
    expect(rows.filter((row) => row.key === "endedLine").map((row) => row.zh)).toEqual(["已结束", "已结束（退出码 1）"]);
    expect(rows.find((row) => row.key === "joined")?.zh).toBe("工作中，审查中");
    expect(rows.find((row) => row.key === "backTo")?.zh).toBe("返回：收件箱");
    expect(rows.find((row) => row.key === "closeTerminalNamed")?.zh).toBe("关闭终端 main");
    expect(rows.find((row) => row.key === "notCurrentLine")?.zh).toBe("数据不是最新：grok is not logged in");
    expect(rows.find((row) => row.key === "contextUsed")?.zh).toBe("已用上下文：38%");
    expect(rows.find((row) => row.key === "notUsed")?.zh).toBe("未使用：weak on sheet is 3.1:1, below 4.5:1");
  });

  test("ADR 0002 D2 holds the table as it is built", () => {
    const adr = readFileSync(`${ROOT}../docs/adr/0002-core-boundary.md`, "utf8");
    for (const line of wordTableMarkdown().split("\n")) expect(adr).toContain(line);
  });
});

/** The statements at the top of a module (not inside a function or a class), each as its text. */
function topLevelStatements(text: string): string[] {
  const found: string[] = [];
  const lines = text.split("\n");
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at] ?? "";
    if (!/^(export )?(const|let|var) /.test(line)) continue;
    const start = at;
    while (at + 1 < lines.length && !/;\s*$/.test(lines[at] ?? "") ) at += 1;
    // A block closed at column 0 ends the statement too.
    found.push(lines.slice(start, at + 1).join("\n"));
  }
  return found;
}

describe("no module keeps a word it read when it loaded", () => {
  const files = [
    ...readdirSync(`${ROOT}app`).filter((name) => /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) && !/-check\.tsx$/.test(name)).map((name) => `app/${name}`),
    ...readdirSync(`${ROOT}src/logic`).filter((name) => name.endsWith(".ts") && name !== "words.ts").map((name) => `src/logic/${name}`),
  ];

  test("a top-level statement that reads a word is a function or a getter", () => {
    expect(files.length).toBeGreaterThan(20);
    const kept: string[] = [];
    for (const file of files) {
      for (const statement of topLevelStatements(readFileSync(`${ROOT}${file}`, "utf8"))) {
        if (!/\b(WORDS|STATE_WORDS|STEP_WORDS|wordsLanguage)\b/.test(statement)) continue;
        if (/=>|\bfunction\b|\bget [A-Za-z]+\(\)/.test(statement)) continue;
        kept.push(`${file}: ${statement.split("\n")[0]}`);
      }
    }
    expect(kept).toEqual([]);
  });
});

test("the working line's words in Chinese are the ones the owner approved", () => {
  const zh = WORD_TABLES["zh-Hans"];
  expect([zh.thinking, zh.reading, zh.searching, zh.editing, zh.running, zh.states.working]).toEqual(["思考中", "读取", "搜索", "编辑", "运行", "工作中"]);
  // `fontReading` (阅读) is another key from the working line's Reading.
  expect(zh.fontReading).toBe("阅读");
});

test("the checks of a task are 测试 in Chinese, and no word for them keeps 检查 (owner, 2026-12-19)", () => {
  const zh = WORD_TABLES["zh-Hans"];
  expect([zh.stepNames.check, zh.runChecksAgain, zh.checks, zh.checksFailed]).toEqual(["测试中", "重新测试", "测试", "测试失败"]);
  // The 检查 left are looks over something, not a task's checks: a theme file, the server with its connections (owner, 2026-12-23), and an agent's login (owner, 2026-12-22).
  const kept = wordRows().filter((row) => row.zh.includes("检查")).map((row) => row.key);
  expect(kept).toEqual(["themeFileHint", "doctorCommandLine", "checkingAgent"]);
});
