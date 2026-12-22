import { describe, expect, test } from "bun:test";
import { folderAt, folderEntries, NAMES_FIRST, searchRows, withoutImages } from "../../src/logic/phonewiki";
import { wikiTree } from "../../src/logic/wiki";

const tree = wikiTree(
  ["README.md", "学习/README.md", "学习/agent-memory.md", "学习/笔记/a.md", "tools/git.md"].map((path) => ({ path, name: path.split("/").pop()?.replace(".md", "") ?? path })),
);

describe("a folder of the phone's wiki", () => {
  test("is found by its path, the top by an empty one", () => {
    expect(folderAt(tree, "")?.count).toBe(5);
    expect(folderAt(tree, "学习/笔记")?.notes.map((note) => note.name)).toEqual(["a"]);
    expect(folderAt(tree, "学习/nothing")).toBeUndefined();
  });

  test("lists its folders, with their counts, then its notes", () => {
    expect(folderEntries(tree).map((entry) => (entry.kind === "folder" ? `${entry.name} ${entry.count}` : entry.name))).toEqual(["tools 1", "学习 3", "README"]);
  });
});

describe("the rows of a search", () => {
  const found = Array.from({ length: NAMES_FIRST + 2 }, (_, at) => ({ path: `n${at}.md`, name: `n${at}`, marks: [0] }));
  const hit = (path: string) => ({ path, name: path.replace(".md", ""), title: path, snippet: `in ${path}` });

  test("are the best names, then the text's notes, then the other names, each note once with its text", () => {
    const rows = searchRows(found, [hit("text.md"), hit("n0.md"), hit(`n${NAMES_FIRST + 1}.md`)]);
    expect(rows.map((row) => row.path)).toEqual(["n0.md", "n1.md", "n2.md", "n3.md", "n4.md", "text.md", "n6.md", "n5.md"]);
    expect(rows[0]).toEqual({ path: "n0.md", name: "n0", marks: [0], snippet: "in n0.md" });
    expect(rows.find((row) => row.path === "n1.md")?.snippet).toBeUndefined();
  });

  test("keep the marks of a name past the first names that matched in its text too", () => {
    const path = `n${NAMES_FIRST + 1}.md`;
    expect(searchRows(found, [hit(path)]).find((row) => row.path === path)?.marks).toEqual([0]);
  });
});

describe("a note's images", () => {
  const text = (value: string) => ({ type: "text", text: value });
  const embed = (inner: string) => ({ type: "custom", name: "wikilink", attributes: { "1": inner } });
  const read = (content: unknown[]) => withoutImages({ content }, "wikilink").content;

  test("are their description, or their file's name", () => {
    expect(read([{ type: "image", src: "a/b.png", alt: "the layers" }, { type: "image", src: "https://x.test/c/d.png?w=1", alt: "" }])).toEqual([text("the layers"), text("d.png")]);
  });

  test("embedded with [[…]] are their file's name, and an embedded note stays a link", () => {
    expect(read([text("see !"), embed("shots/e.PNG|300")])).toEqual([text("see "), text("e.PNG")]);
    expect(read([text("!"), embed("claude-code")])).toEqual([text(""), embed("claude-code")]);
    expect(read([text("see "), embed("shots/e.png")])).toEqual([text("see "), embed("shots/e.png")]);
  });
});
