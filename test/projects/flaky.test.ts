import { describe, expect, test } from "bun:test";
import { isFlaky, type FlakyRecord } from "../../src/index.ts";

function record(load1: number, cores: number): FlakyRecord {
  return {
    repository: "repo",
    name: "widget > shape",
    occurrences: [
      {
        task: "t1",
        at: 0,
        file: "test/widget.test.ts",
        excerpt: "",
        load: { load1, cores },
      },
    ],
  };
}

describe("isFlaky", () => {
  test("uses the configured flaky load limit, counting only loads below it", () => {
    expect(isFlaky(record(3, 10), 1, 2)).toBe(false);
    expect(isFlaky(record(1, 10), 1, 2)).toBe(true);
  });

  test("defaults to twice the cores, counting only loads below that limit", () => {
    expect(isFlaky(record(20, 10), 1)).toBe(false);
    expect(isFlaky(record(19, 10), 1)).toBe(true);
  });
});
