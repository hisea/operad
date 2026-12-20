import { afterAll, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeMarker } from "./marker.ts";
import { cleanupTempRoots, tempRoot } from "./support.ts";

afterAll(cleanupTempRoots);

test("a marker is never seen without its whole content", async () => {
  const root = await tempRoot();
  const marker = join(root, "marker");
  let sawNew = false;
  writeMarker(marker, "new text", {
    beforeRename: (temporary, path) => {
      sawNew = true;
      expect(path).toBe(marker);
      expect(existsSync(marker)).toBe(false);
      expect(readFileSync(temporary, "utf8")).toBe("new text");
    },
  });
  expect(sawNew).toBe(true);
  expect(readFileSync(marker, "utf8")).toBe("new text");

  let sawOld = false;
  writeMarker(marker, "whole replacement", {
    beforeRename: () => {
      sawOld = true;
      expect(readFileSync(marker, "utf8")).toBe("new text");
    },
  });
  expect(sawOld).toBe(true);
  expect(readFileSync(marker, "utf8")).toBe("whole replacement");
});
