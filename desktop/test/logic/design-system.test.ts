import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

const DESKTOP = join(import.meta.dir, "..", "..");

describe("the design system's transcript", () => {
  test("an opened calls list has no height limit or inner scroll and its opened run line stays at the top on the sheet", () => {
    const css = readFileSync(join(DESKTOP, "design", "system", "components", "bundle.css"), "utf8");
    const calls = /\.op-calls\{([^}]*)\}/.exec(css)?.[1] ?? "";
    const run = /\.op-run\{([^}]*)\}/.exec(css)?.[1] ?? "";
    const opened = /\.op-run\[aria-expanded="true"\]\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(calls).not.toContain("max-height");
    expect(calls).not.toContain("overflow-y");
    expect(run).not.toContain("position:sticky");
    expect(opened).toContain("position:sticky");
    expect(opened).toContain("top:0");
    expect(opened).toContain("background:var(--sheet)");

    const readme = readFileSync(join(DESKTOP, "design", "system", "components", "Transcript", "README.md"), "utf8");
    expect(readme).not.toContain("13 lines");
    expect(readme).toContain("no height of its own");
    expect(readme).toContain("stays at the top");
  });
});
