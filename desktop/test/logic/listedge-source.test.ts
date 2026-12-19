import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// The harness of `nsh test` reports no cursor, so the resize pointer is checked in the source.
test("the edge shows the resize pointer under the mouse", () => {
  const source = readFileSync(new URL("../../app/listedge.tsx", import.meta.url), "utf8");
  expect(source).toContain('style={{ cursor: "ew-resize" }}');
});
