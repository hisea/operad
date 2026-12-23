import { describe, expect, test } from "bun:test";
import { markedRuns } from "../../src/logic/fuzzy";
import {
  backlinkName,
  bodyWithoutTitle,
  folderLine,
  foldersOf,
  markedParts,
  WikiLinks,
  wikilinkParts,
  wikiRows,
  wikiTree,
} from "../../src/logic/wiki";

const NOTES = [
  { path: "README.md", name: "README" },
  { path: "学习/agent-memory.md", name: "agent-memory" },
  { path: "学习/README.md", name: "README" },
  { path: "学习/笔记/a.md", name: "a" },
  { path: "学习/笔记/b.md", name: "b" },
  { path: "RULES.md", name: "RULES" },
  { path: "tools/x.md", name: "x" },
];

describe("the tree of the wiki", () => {
  test("folders count every note under them; in each folder its notes come first, then its folders, by name", () => {
    const tree = wikiTree(NOTES);
    expect(tree.count).toBe(7);
    expect(tree.notes.map((note) => note.name)).toEqual(["README", "RULES"]);
    expect(tree.folders.map((folder) => [folder.path, folder.count])).toEqual([
      ["tools", 1],
      ["学习", 4],
    ]);
    expect(tree.folders[1]?.folders.map((folder) => [folder.path, folder.count])).toEqual([["学习/笔记", 2]]);
  });

  test("a closed folder hides its rows and shows its count; an open one shows them a level in", () => {
    const tree = wikiTree(NOTES);
    const closed = wikiRows(tree, new Set());
    expect(closed.map((row) => `${row.depth}:${row.name}`)).toEqual(["0:README", "0:RULES", "0:tools", "0:学习"]);
    const open = wikiRows(tree, new Set(["学习"]));
    expect(open.map((row) => `${row.depth}:${row.name}`)).toEqual(["0:README", "0:RULES", "0:tools", "0:学习", "1:README", "1:agent-memory", "1:笔记"]);
    expect(open.find((row) => row.path === "学习")).toEqual({ kind: "folder", path: "学习", name: "学习", depth: 0, count: 4, open: true });
  });

  test("a note's folders, outermost first, and its folder line", () => {
    expect(foldersOf("学习/笔记/a.md")).toEqual(["学习", "学习/笔记"]);
    expect(foldersOf("README.md")).toEqual([]);
    expect(folderLine("学习/笔记/a.md")).toBe("学习 / 笔记");
    expect(folderLine("README.md")).toBe("");
  });

  test("a note that links here is named by its name, or by its path when another note has the same name", () => {
    expect(backlinkName({ path: "学习/agent-memory.md", name: "agent-memory" }, NOTES)).toBe("agent-memory");
    expect(backlinkName({ path: "学习/README.md", name: "README" }, NOTES)).toBe("学习/README");
  });
});

describe("a note's text", () => {
  test("the heading the title came from is not shown twice", () => {
    expect(bodyWithoutTitle("# Agent Memory\n\nText.\n", "Agent Memory")).toBe("Text.\n");
    expect(bodyWithoutTitle("\n# Agent Memory\nText.", "Agent Memory")).toBe("Text.");
    expect(bodyWithoutTitle("# Other\n\nText.", "Agent Memory")).toBe("# Other\n\nText.");
    expect(bodyWithoutTitle("Text.", "name")).toBe("Text.");
  });

  test("a snippet marks the words of the query, in any case", () => {
    expect(markedParts("…只把 Top-5 相关内容…", "top-5")).toEqual([
      { text: "…只把 ", marked: false },
      { text: "Top-5", marked: true },
      { text: " 相关内容…", marked: false },
    ]);
    expect(markedParts("nothing", "zzz")).toEqual([{ text: "nothing", marked: false }]);
  });

  test("a found name marks the characters the server matched", () => {
    expect(markedRuns("agent-memory", [6, 7, 8], "codeUnit")).toEqual([
      { text: "agent-", marked: false },
      { text: "mem", marked: true },
      { text: "ory", marked: false },
    ]);
  });
});

describe("the links of a note", () => {
  test("a wikilink's text is its note, its heading and its label", () => {
    expect(wikilinkParts("claude-code")).toEqual({ target: "claude-code", label: "claude-code" });
    expect(wikilinkParts("agent-memory#核心|memory")).toEqual({ target: "agent-memory", label: "memory" });
    expect(wikilinkParts("a\\|b")).toEqual({ target: "a", label: "b" });
  });

  const links = new WikiLinks([
    { target: "claude-code", kind: "wikilink", path: "学习/claude-code.md" },
    { target: "记忆评测", kind: "wikilink" },
    { target: "other note.md", kind: "markdown", path: "学习/other note.md" },
  ]);

  test("a wikilink node becomes a link: to a note in the link colour, to a missing one in the missing colour", () => {
    const document = {
      blocks: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "See " },
            { type: "custom", name: "wikilink", attributes: { "1": "claude-code" }, text: "[[claude-code]]" },
            { type: "custom", name: "wikilink", attributes: { "1": "记忆评测|评测" }, text: "[[记忆评测|评测]]" },
            { type: "code", code: "[[not a link]]" },
          ],
        },
      ],
    };
    const shown = links.linked(document, "#9d9da7ff");
    // The input's type is kept, so links are read as plain values here.
    const content: readonly unknown[] = shown.blocks[0]?.content ?? [];
    expect(content[1]).toEqual({ type: "link", url: "operad-wiki:0", content: [{ type: "text", text: "claude-code" }] });
    expect(content[2]).toEqual({
      type: "link",
      url: "operad-wiki:1",
      content: [{ type: "textStyle", color: "#9d9da7ff", content: [{ type: "text", text: "评测" }] }],
    });
    expect(content[3]).toEqual({ type: "code", code: "[[not a link]]" });
    expect(links.pressed("operad-wiki:0")).toEqual({ kind: "note", path: "学习/claude-code.md" });
    expect(links.pressed("operad-wiki:1")).toEqual({ kind: "missing", name: "记忆评测" });
  });

  test("a Markdown link opens its note by its URL; a link out of the wiki opens nothing", () => {
    expect(links.pressed("other%20note.md")).toEqual({ kind: "note", path: "学习/other note.md" });
    expect(links.pressed("https://example.com/")).toBeUndefined();
    expect(links.pressed("operad-wiki:99")).toBeUndefined();
  });
});
