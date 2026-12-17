import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const config = readFileSync(join(import.meta.dir, "../../electrobun.config.ts"), "utf8");

describe("the app's identity", () => {
  test("is the old operad app's, whose app is retired", () => {
    expect(config).toMatch(/\bname:\s*"operad"/);
    expect(config).toMatch(/\bidentifier:\s*"io\.operad\.desktop"/);
    expect(config).not.toContain("io.operad.next.desktop");
    expect(config).not.toContain("operad next");
    expect(config).not.toContain("side by side");
  });

  test("updates come from the old app's release address", () => {
    expect(config).toContain("https://github.com/operad-io/operad/releases/latest/download");
  });
});
