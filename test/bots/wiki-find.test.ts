/** Finding a note by its name: the old desktop file finder's matching (operad-desktop's fuzzyfiles.test.ts), for the notes of the wiki. */

import { describe, expect, test } from "bun:test";
import { findNotes, FIND_LIMIT } from "../../src/bots/wiki-find.ts";

const paths = (found: readonly { readonly path: string }[]): string[] => found.map((note) => note.path);

describe("finding a note by its name", () => {
  test("a file-name match ranks above a scattered one", () => {
    const found = findNotes(["templates/user/interface.md", "packages/x/tui.md", "t/u/i/other.md"], "tui");
    expect(found[0]?.path).toBe("packages/x/tui.md");
  });

  test("the start of a path segment and a shorter path rank higher", () => {
    expect(paths(findNotes(["lib/xxfoo.md", "lib/foo.md", "deep/er/path/foo.md"], "foo"))).toEqual([
      "lib/foo.md",
      "deep/er/path/foo.md",
      "lib/xxfoo.md",
    ]);
  });

  test("every space-separated part must match somewhere in the path", () => {
    const notes = ["agents/memory.md", "agents/other.md", "notes/memory.md"];
    expect(paths(findNotes(notes, "agent memory"))).toEqual(["agents/memory.md"]);
    expect(paths(findNotes(notes, "memory nothing-like-this"))).toEqual([]);
    expect(paths(findNotes(notes, "zzz"))).toEqual([]);
  });

  test("the extension is not matched: md names no note", () => {
    expect(paths(findNotes(["a.md", "b.markdown"], "md"))).toEqual([]);
  });

  test("matched characters are marked in the name's own indexes, not in its folder", () => {
    const [hit] = findNotes(["学习/agent-memory.md"], "学习 mem");
    expect(hit?.name).toBe("agent-memory");
    expect((hit?.marks ?? []).map((at) => hit?.name[at]).join("")).toBe("mem");
    const [partial] = findNotes(["src/tui.md"], "tu");
    expect(partial?.marks).toEqual([0, 1]);
  });

  test("Chinese names match as written, and upper case as lower", () => {
    expect(paths(findNotes(["学习/记忆评测.md", "学习/README.md"], "记忆"))).toEqual(["学习/记忆评测.md"]);
    expect(paths(findNotes(["学习/README.md"], "readme"))).toEqual(["学习/README.md"]);
  });

  test("only the best lines are kept, and the cap is the limit", () => {
    const many = Array.from({ length: 500 }, (_, number) => `dir/file${number}.md`);
    expect(findNotes(many, "file").length).toBe(FIND_LIMIT);
    expect(findNotes(many, "file", 3).length).toBe(3);
    // Lines that come later and rank higher push the worst out; the result stays at the cap.
    const shrinking = Array.from({ length: 60 }, (_, number) => `${"d/".repeat(60 - number)}file.md`);
    expect(findNotes(shrinking, "file").length).toBe(FIND_LIMIT);
    const lengths = findNotes(shrinking, "file", 3).map((hit) => hit.path.length);
    expect(lengths).toEqual([...lengths].sort((x, y) => x - y));
  });

  test("with nothing typed the first notes are listed in their order", () => {
    expect(paths(findNotes(["a.md", "b.md", "c.md"], "  ", 2))).toEqual(["a.md", "b.md"]);
  });
});
