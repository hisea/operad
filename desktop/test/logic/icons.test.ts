import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import { ICONS, iconSource, iconSvg, MARK_SVG, markSource } from "../../src/logic/icons";

const FOLDER = join(import.meta.dir, "..", "..", "design", "system", "assets", "icons");

test("the icons are the design's files with the raised look's thinner line: 1.9 (the dots 2.9), was 2.5 (3.5)", () => {
  const files = readdirSync(FOLDER)
    .filter((name) => name.endsWith(".svg"))
    .sort();
  expect(Object.keys(ICONS).sort()).toEqual(files.map((name) => name.slice(0, -4)));
  for (const name of files) {
    const text: string = ICONS[name.slice(0, -4) as keyof typeof ICONS];
    const old = readFileSync(join(FOLDER, name), "utf8").trim();
    expect(text).toBe(old.replaceAll('stroke-width="3.5"', 'stroke-width="2.9"').replaceAll('stroke-width="2.5"', 'stroke-width="1.9"'));
    expect(text).toContain('stroke-width="1.9"');
    expect(text).not.toContain('stroke-width="2.5"');
  }
});

test("the six sidebar icons have one marked stroke, colored now on the current page", () => {
  for (const name of ["inbox", "tasks", "term", "folder", "bot", "gear"] as const) {
    const on = iconSvg(name, "#1a1a1eff", "#35569eff");
    expect(on).not.toContain("var(");
    expect(on).not.toContain("currentColor");
    expect(on.split('stroke="#35569e"').length - 1).toBe(1);
    expect(iconSvg(name, "#65656fff")).not.toContain("#35569e");
  }
  expect(iconSvg("x", "#65656fff", "#35569eff")).not.toContain("#35569e");
  expect(iconSource("x", "#000000ff").startsWith("data:image/svg+xml,")).toBe(true);
});

test("the operad mark is the Pair board's drawing, in the colour given", () => {
  expect(MARK_SVG.match(/<circle/g)?.length).toBe(6);
  expect(MARK_SVG).toContain('stroke-width="1.5"');
  const text = decodeURIComponent(markSource("#1a1a1eff").slice("data:image/svg+xml,".length));
  expect(text).toContain('stroke="#1a1a1e"');
  expect(text).not.toContain("currentColor");
});
