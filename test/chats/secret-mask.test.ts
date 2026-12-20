/** The one set of secret values: what it holds, when it is built, and that with nothing in it the text is left alone. */

import { describe, expect, test } from "bun:test";
import { SecretMask } from "../../src/index.ts";

describe("the set of secret values", () => {
  test("with no value the text and the object are the very ones given, and nothing is read", () => {
    let reads = 0;
    const mask = new SecretMask({
      present: () => {
        reads += 1;
        return [];
      },
    });
    const text = "nothing to hide here";
    const value = { a: ["b", { c: "d" }] };
    expect(mask.text(text)).toBe(text);
    expect(mask.walk(value)).toBe(value);
    expect(mask.values()).toEqual([]);
    expect(reads).toBe(1);
  });

  test("holds the values of every running session and the present ones, and a session's go when it ends", () => {
    let present: readonly string[] = ["present-value-1"];
    const mask = new SecretMask({ present: () => present });
    mask.begin("one", ["value-of-one"]);
    mask.begin("two", ["value-of-two"]);
    expect([...mask.values()].sort()).toEqual(["present-value-1", "value-of-one", "value-of-two"]);
    present = [];
    expect(mask.values()).toContain("present-value-1");
    mask.refresh();
    expect(mask.values()).not.toContain("present-value-1");
    mask.end("one");
    expect(mask.text("value-of-one value-of-two")).toBe("value-of-one ***");
    mask.end("one");
    mask.end("two");
    expect(mask.values()).toEqual([]);
  });

  test("masks every text of a value, a key's too, and a value written as JSON", () => {
    const mask = new SecretMask();
    mask.begin("s", ['quo"te-value-1']);
    const given: Record<string, unknown> = { 'quo"te-value-1': ['quo"te-value-1', 3, null] };
    expect(mask.walk(given)).toEqual({ "***": ["***", 3, null] });
    expect(mask.text(JSON.stringify('quo"te-value-1'))).toBe('"***"');
  });
});
