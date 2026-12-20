// A text input drawn in the Code font takes the person's Code weight too. The headless run cannot
// read an input's font, so this reads the source: every `<Input` of the app's views with `font-mono`
// also has `style={codeStyle()}`.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const APP = join(import.meta.dir, "..", "..", "app");

test("every text input drawn in the Code font takes codeStyle()", () => {
  const files = readdirSync(APP).filter((name) => name.endsWith(".tsx") && !name.includes(".test.") && !name.includes("-check"));
  let mono = 0;
  for (const file of files) {
    const source = readFileSync(join(APP, file), "utf8");
    for (const input of source.match(/<Input\b[\s\S]*?\n\s*\/>/g) ?? []) {
      if (!input.includes("font-mono")) continue;
      mono += 1;
      expect(input, `${file}: an input in the Code font`).toContain("style={codeStyle()}");
    }
  }
  // The terminal's command field and the form fields.
  expect(mono).toBeGreaterThanOrEqual(2);
});
