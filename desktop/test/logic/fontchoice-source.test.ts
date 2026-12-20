// The headless run cannot hold the first read of desktop.json (the app does not draw before it), so the wiring of
// the late-read guard is read from the source: every way a choice is made says so to its guard, and the load reads
// through the guards.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = readFileSync(join(import.meta.dir, "..", "..", "app", "fontchoice.ts"), "utf8");

function body(name: string): string {
  const start = source.indexOf(`function ${name}(`);
  expect(start).toBeGreaterThanOrEqual(0);
  return source.slice(start, source.indexOf("\n}\n", start));
}

test("a font choice and a scale choice tell their guard that they changed; the load reads through the guards", () => {
  expect(body("keep")).toContain("choiceRead.changed()");
  expect(body("chooseScale")).toContain("scaleRead.changed()");
  const load = body("loadFonts");
  expect(load).toContain("choiceRead.read(");
  expect(load).toContain("scaleRead.read(");
  // The three ways of choosing a font and "Use the theme's fonts" all go through keep.
  for (const name of ["chooseFontFamily", "chooseFontSize", "chooseFontWeight", "useThemeFonts"]) expect(body(name)).toContain("keep(");
});
