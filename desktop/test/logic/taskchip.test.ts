// A task's id as a chip in a chat's text: which ids of a text are ids, where a chip is put in a read document, what the chip shows and says.
import { describe, expect, test } from "bun:test";
import { candidateIds, chipFace, chipLabel, copyMarkSource, idsIn, isTaskId, withChips } from "../../src/logic/taskchip";

describe("which ids stand alone", () => {
  test("an id with spaces, punctuation or the ends of the text around it is one", () => {
    expect(idsIn("261219-53zg")).toEqual(["261219-53zg"]);
    expect(idsIn("see 261219-53zg, then (261219-abcd).")).toEqual(["261219-53zg", "261219-abcd"]);
    expect(idsIn("Task 261219-53zg: done. It was 261219-0001.")).toEqual(["261219-53zg", "261219-0001"]);
    expect(idsIn("261219-53zg\n261219-54aa")).toEqual(["261219-53zg", "261219-54aa"]);
  });

  test("an id beside Chinese text is one", () => {
    expect(idsIn("任务261219-53zg已经完成")).toEqual(["261219-53zg"]);
  });

  test("a longer id, a branch, a path or a file name is not", () => {
    expect(idsIn("261219-53zg-M24")).toEqual([]);
    expect(idsIn("work/261219-53zg")).toEqual([]);
    expect(idsIn("a/b/261219-53zg/c")).toEqual([]);
    expect(idsIn("261219-53zg.ts")).toEqual([]);
    expect(idsIn("x261219-53zg")).toEqual([]);
    expect(idsIn("261219-53zgx")).toEqual([]);
    expect(idsIn("2612190-53zg")).toEqual([]);
    expect(idsIn("26121-53zg")).toEqual([]);
    expect(idsIn("261219-53z")).toEqual([]);
    expect(idsIn("C:\\work\\261219-53zg")).toEqual([]);
  });

  test("the whole of a text is an id or it is not", () => {
    expect(isTaskId("261219-53zg")).toBe(true);
    expect(isTaskId(" 261219-53zg")).toBe(false);
    expect(isTaskId("261219-53zg-M24")).toBe(false);
  });

  test("what could be a chip in a read document, each once, and nothing that could not", () => {
    const document = {
      blocks: [
        { type: "paragraph", content: [{ type: "text", text: "261219-53zg and work/261219-53zg and 261219-abcd-M1 and 261219-cdef.ts" }, { type: "code", code: "261219-abcd" }, { type: "link", url: "https://example.com", content: [{ type: "text", text: "261219-bbbb" }] }] },
        { type: "codeBlock", language: "text", code: "261219-cccc" },
        { type: "paragraph", content: [{ type: "text", text: "261219-53zg again" }] },
      ],
    };
    expect(candidateIds(document)).toEqual(["261219-53zg", "261219-abcd"]);
    expect(candidateIds({ blocks: [{ type: "paragraph", content: [{ type: "text", text: "nothing here" }] }] })).toEqual([]);
  });
});

const text = (value: string) => ({ type: "text", text: value });
const chip = (id: string) => ({ type: "custom", name: "taskid", text: id, attributes: { id } });
const all = () => true;

describe("chips in a read document", () => {
  test("an id in a paragraph, a heading, a list, a quote and a table cell becomes a chip between its words", () => {
    const document = {
      blocks: [
        { type: "paragraph", content: [text("Look at 261219-53zg now")] },
        { type: "heading", level: 2, content: [text("About 261219-abcd")] },
        { type: "list", items: [{ children: [{ type: "paragraph", content: [text("261219-0001")] }] }] },
        { type: "blockquote", children: [{ type: "paragraph", content: [{ type: "strong", content: [text("in 261219-0002 bold")] }] }] },
        { type: "table", head: [{ content: [text("261219-0003")] }], rows: [[{ content: [text("x 261219-0004")] }]] },
      ],
    };
    expect(withChips(document, all)).toEqual({
      blocks: [
        { type: "paragraph", content: [text("Look at "), chip("261219-53zg"), text(" now")] },
        { type: "heading", level: 2, content: [text("About "), chip("261219-abcd")] },
        { type: "list", items: [{ children: [{ type: "paragraph", content: [chip("261219-0001")] }] }] },
        { type: "blockquote", children: [{ type: "paragraph", content: [{ type: "strong", content: [text("in "), chip("261219-0002"), text(" bold")] }] }] },
        { type: "table", head: [{ content: [chip("261219-0003")] }], rows: [[{ content: [text("x "), chip("261219-0004")] }]] },
      ],
    });
  });

  test("an inline code span that is the whole of an id becomes a chip; one with more in it does not", () => {
    const document = { blocks: [{ type: "paragraph", content: [text("run "), { type: "code", code: "261219-53zg" }, text(" and "), { type: "code", code: "work/261219-53zg" }, { type: "code", code: "261219-53zg-M24" }] }] };
    expect(withChips(document, all)).toEqual({
      blocks: [{ type: "paragraph", content: [text("run "), chip("261219-53zg"), text(" and "), { type: "code", code: "work/261219-53zg" }, { type: "code", code: "261219-53zg-M24" }] }],
    });
  });

  test("nothing inside a code block, a link, a formula or a node of the app's own is read", () => {
    const document = {
      blocks: [
        { type: "codeBlock", language: "text", code: "261219-53zg" },
        { type: "paragraph", content: [{ type: "link", url: "https://example.com", content: [text("261219-53zg")] }, { type: "math", tex: "261219-53zg" }, { type: "custom", name: "other", text: "261219-53zg" }] },
        { type: "paragraph", content: [{ type: "link", url: "https://example.com", content: [{ type: "code", code: "261219-53zg" }] }] },
      ],
    };
    expect(withChips(document, all)).toBe(document);
  });

  test("an id the app does not know stays text, or the code span it was, and the others are chips", () => {
    const document = { blocks: [{ type: "paragraph", content: [text("261219-53zg and 261219-abcd "), { type: "code", code: "261219-0001" }] }] };
    const known = (id: string): boolean => id === "261219-abcd";
    expect(withChips(document, known)).toEqual({
      blocks: [{ type: "paragraph", content: [text("261219-53zg and "), chip("261219-abcd"), text(" "), { type: "code", code: "261219-0001" }] }],
    });
    expect(withChips(document, () => false)).toBe(document);
  });

  test("a document with no id is the same object, and the blocks that hold none are the same objects", () => {
    const first = { type: "paragraph", content: [text("nothing")] };
    const second = { type: "paragraph", content: [text("an id 261219-53zg")] };
    const document = { blocks: [first, second] };
    const made = withChips(document, all);
    expect(made.blocks[0]).toBe(first);
    expect(made.blocks[1]).not.toBe(second);
    expect(withChips({ blocks: [first] }, all).blocks[0]).toBe(first);
  });

  test("two ids side by side keep the text between them", () => {
    const document = { blocks: [{ type: "paragraph", content: [text("261219-53zg 261219-abcd")] }] };
    expect(withChips(document, all)).toEqual({ blocks: [{ type: "paragraph", content: [chip("261219-53zg"), text(" "), chip("261219-abcd")] }] });
  });
});

describe("what a chip shows and says", () => {
  test("the steps at rest, the copy mark under the pointer on the steps, the check mark after a copy, whatever the pointer does", () => {
    expect(chipFace({ over: false, copied: false })).toBe("steps");
    expect(chipFace({ over: true, copied: false })).toBe("copy");
    expect(chipFace({ over: false, copied: true })).toBe("check");
    expect(chipFace({ over: true, copied: true })).toBe("check");
  });

  test("the label is the id and the state, and the marks are SVG in the colors they are given", () => {
    expect(chipLabel("261219-53zg", "Working", (parts) => parts.join(", "))).toBe("261219-53zg, Working");
    expect(decodeURIComponent(copyMarkSource("#1a1a1eff"))).toContain('stroke="#1a1a1e"');
    expect(decodeURIComponent(copyMarkSource("#1a1a1eff"))).toContain('width="24"');
  });
});
