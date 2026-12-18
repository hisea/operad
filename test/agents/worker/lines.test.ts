import { describe, expect, test } from "bun:test";
import {
  Increments,
  maskSecrets,
  splitSecretPrefix,
  STREAM_GROUP_MS,
  TextBlocks,
  type IncrementKind,
  type IncrementLine,
} from "../../../src/agents/worker/lines.ts";

describe("lines", () => {
  test("splitSecretPrefix holds back an escaped secret split across grouped increments", () => {
    const secret = 'a"b';
    const escaped = 'a\\"b';
    const first = splitSecretPrefix(`AAAAa\\"`, [secret]);
    expect(first).toEqual({ emit: "AAAA", held: 'a\\"' });

    const second = splitSecretPrefix(`${first.held}bBBBB`, [secret]);
    const joined = maskSecrets(first.emit, [secret]) + maskSecrets(second.emit, [secret]);
    expect(joined).toBe("AAAA***BBBB");
    expect(joined).not.toContain(escaped);
  });

  test("TextBlocks joins streamed pieces of one block and starts the next block after a blank line", () => {
    const blocks = new TextBlocks();
    expect(blocks.join("first ")).toBe("first ");
    expect(blocks.join("block")).toBe("block");
    blocks.end();
    expect(blocks.join("second ")).toBe("\n\nsecond ");
    expect(blocks.join("block")).toBe("block");
    blocks.end();
    expect(blocks.whole("third block")).toBe("\n\nthird block");
  });

  test("Increments keeps separate text blocks as paragraphs and streams one block together", () => {
    let now = 0;
    const lines: IncrementLine[] = [];
    const increments = new Increments({ line: (line) => lines.push(line) }, () => now, []);
    increments.text("First ");
    now += STREAM_GROUP_MS;
    increments.text("block");
    increments.endMessage("First block");
    now += STREAM_GROUP_MS;
    increments.text("Second ");
    now += STREAM_GROUP_MS;
    increments.text("block");
    increments.endMessage("Second block");
    const deltas = lines.filter((line) => line.type === "text_delta").map((line) => line.text);
    expect(deltas).toEqual(["First ", "block", "\n\nSecond ", "block"]);
  });

  test("Increments groups its first text and thinking when firstImmediately is false", () => {
    for (const kind of ["text", "thinking"] as const satisfies readonly IncrementKind[]) {
      let now = 0;
      const lines: IncrementLine[] = [];
      const increments = new Increments({ line: (line) => lines.push(line) }, () => now, [], {
        firstImmediately: false,
      });
      const delta = kind === "text" ? "text_delta" : "thinking_delta";

      increments[kind]("ab");
      expect(lines).toEqual([]);

      now = STREAM_GROUP_MS;
      increments[kind]("cd");
      expect(lines).toEqual([{ type: delta, text: "ab" }]);

      increments.flush(kind, true);
      expect(lines).toEqual([
        { type: delta, text: "ab" },
        { type: delta, text: "cd" },
      ]);
    }
  });
});
