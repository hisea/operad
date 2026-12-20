// A text drawn in the Code font (`font-mono`) takes the person's Code weight and the Code size. The
// headless run cannot read an input's font, so this reads the source: every `<Text` and `<Input` of
// the app's views with `font-mono` has `style={codeStyle()}` and a `--fs-code-` size.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const APP = join(import.meta.dir, "..", "..", "app");

test("every text and input drawn in the Code font takes codeStyle() and the Code size", () => {
  const files = readdirSync(APP).filter((name) => name.endsWith(".tsx") && !name.includes(".test.") && !name.includes("-check"));
  let inputs = 0;
  let texts = 0;
  for (const file of files) {
    const source = readFileSync(join(APP, file), "utf8");
    for (const match of source.matchAll(/<(Text|Input)\b[\s\S]*?(?:\n\s*\/>|>\s*\n|\/>)/g)) {
      const element = match[0];
      if (!element.includes("font-mono")) continue;
      if (match[1] === "Input") inputs += 1;
      else texts += 1;
      expect(element, `${file}: ${match[1]} in the Code font`).toContain("style={codeStyle()}");
      expect(element, `${file}: ${match[1]} in the Code font`).toContain("--fs-code-");
    }
  }
  // The terminal's command field and the form fields; the working line's object and the other mono texts.
  expect(inputs).toBeGreaterThanOrEqual(2);
  expect(texts).toBeGreaterThanOrEqual(5);
});
