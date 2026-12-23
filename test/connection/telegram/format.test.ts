import { describe, expect, test } from "bun:test";
import {
  markdownToTelegramHtml,
  splitTelegramMarkdown,
  telegramChunks,
} from "../../../src/connection/telegram/index.ts";

describe("the markdown a reply is reduced to", () => {
  test("emphasis, code, links and headings become Telegram HTML and everything is escaped", () => {
    const html = markdownToTelegramHtml(
      "# Title\n**bold** and *it* and `a<b` and [site](https://x.test/?a=1&b=2)\n- one\n```ts\nif (a < b) {}\n```\n<script>",
    );
    expect(html).toBe(
      [
        "<b>Title</b>",
        '<b>bold</b> and <i>it</i> and <code>a&lt;b</code> and <a href="https://x.test/?a=1&amp;b=2">site</a>',
        "• one",
        "<pre><code>if (a &lt; b) {}</code></pre>",
        "&lt;script&gt;",
      ].join("\n"),
    );
  });

  test("a link that is not http leaves only its label, and a table stays plain text", () => {
    expect(markdownToTelegramHtml("[x](javascript:evil)")).toBe("x");
    expect(markdownToTelegramHtml("| a | b |\n|---|---|")).toBe("| a | b |\n|---|---|");
  });

  test("a link to a page of the apps is its words alone, in the HTML and in the plain text; code keeps it", () => {
    const rows: readonly (readonly [string, string, string])[] = [
      ["[Agents](operad://open/settings/agents)", "Agents", "Agents"],
      ["see [the <project>](operad://open/projects/a%20b), then", "see the &lt;project&gt;, then", "see the <project>, then"],
      ["[](operad://open/inbox)x", "x", "x"],
      ["[later](operad://open/nothing-like-it)", "later", "later"],
      ["`[a](operad://open/wiki)`", "<code>[a](operad://open/wiki)</code>", "`[a](operad://open/wiki)`"],
      ["```\n[a](operad://open/wiki)\n```", "<pre><code>[a](operad://open/wiki)</code></pre>", "```\n[a](operad://open/wiki)\n```"],
    ];
    for (const [markdown, html, plain] of rows) {
      expect(telegramChunks(markdown)).toEqual([{ html, plain }]);
    }
  });

  test("a long reply is split inside the limit, and a code fence is closed and reopened", () => {
    const body = Array.from({ length: 400 }, (_, index) => `line ${index} of code`).join("\n");
    const chunks = telegramChunks(`intro\n\`\`\`ts\n${body}\n\`\`\`\nafter`);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.html.length).toBeLessThanOrEqual(4096);
      expect(chunk.html.split("<pre>").length).toBe(chunk.html.split("</pre>").length);
    }
    const joined = chunks.map((chunk) => chunk.html).join("\n");
    expect(joined).toContain("line 0 of code");
    expect(joined).toContain("line 399 of code");
    expect(joined.trimEnd().endsWith("after")).toBe(true);
  });

  test("every piece of a split reply has its code fences closed", () => {
    const body = Array.from({ length: 400 }, (_, index) => `line ${index}`).join("\n");
    const pieces = splitTelegramMarkdown(`\`\`\`ts\n${body}\n\`\`\``, 1000);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) {
      expect(piece.split("\n").filter((line) => line.startsWith("```")).length % 2).toBe(0);
    }
  });

  test("__x__ is bold only as a whole word, so a dunder name keeps its underscores", () => {
    expect(markdownToTelegramHtml("see __init__.py and __really__ now")).toBe(
      "see __init__.py and <b>really</b> now",
    );
    expect(markdownToTelegramHtml("a__b__c")).toBe("a__b__c");
  });

  test("a fence line with an info string inside a fence does not close it when a reply is split", () => {
    const body = Array.from({ length: 300 }, (_, index) => (index === 150 ? "```py" : `line ${index}`)).join("\n");
    const pieces = splitTelegramMarkdown(`\`\`\`\n${body}\n\`\`\``, 1000);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) {
      expect(piece.startsWith("```")).toBe(true);
      expect(piece.trimEnd().endsWith("```")).toBe(true);
    }
  });

  test("a long line is never cut inside a surrogate pair", () => {
    const pieces = splitTelegramMarkdown("😀".repeat(3_000), 101);
    for (const piece of pieces) {
      expect(piece.length % 2).toBe(0);
      expect(piece).toBe(piece.toWellFormed());
    }
    expect(pieces.join("")).toBe("😀".repeat(3_000));
  });

  test("a single line longer than the limit and text that grows when escaped still fit", () => {
    expect(splitTelegramMarkdown("x".repeat(10_000), 3500).every((piece) => piece.length <= 3500)).toBe(true);
    const chunks = telegramChunks("&".repeat(9_000));
    expect(chunks.every((chunk) => chunk.html.length <= 4096)).toBe(true);
    expect(chunks.map((chunk) => chunk.html.replaceAll("&amp;", "&")).join("")).toBe("&".repeat(9_000));
  });
});
