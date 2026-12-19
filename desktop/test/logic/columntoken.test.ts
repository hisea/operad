// The one reading column (261219-drtm part 6): `chat-column` (760) is the only column size; `text-column` is gone.
import { expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { builtInThemes } from "../../src/logic/builtin-themes";
import { loadThemes, nshTokens } from "../../src/logic/theme";

const DESKTOP = join(import.meta.dir, "..", "..");
const text = (path: string): string => readFileSync(join(DESKTOP, path), "utf8");
const only = (files: Record<string, string>) => loadThemes(builtInThemes(), new Map(Object.entries(files)));
const own = (size: Record<string, unknown>): string =>
  JSON.stringify({ $extensions: { "io.operad.desktop": { extends: "light" } }, size: { $type: "dimension", ...size } });

const FILES = [
  "themes/light.tokens.json",
  "themes/dark.tokens.json",
  "themes/paper.tokens.json",
  "themes/paper-dark.tokens.json",
  "theme.schema.json",
  "app/nsh.json",
  "chat-check/nsh.json",
  "design/system/tokens.json",
];

test("no theme, schema, nsh.json or design token list has text-column; every theme has chat-column 760", () => {
  for (const file of FILES) expect(text(file), file).not.toContain("text-column");
  for (const theme of only({}).themes.values()) {
    expect(theme.size["chat-column"]).toBe(760);
    expect(Object.keys(theme.size)).not.toContain("text-column");
    expect(Object.keys(nshTokens(theme))).not.toContain("size-text-column");
  }
});

test("a person's theme file that still names text-column loads, with it ignored", () => {
  const set = only({ "mine.tokens": own({ "text-column": { $value: "600px" }, "chat-column": { $value: "700px" } }) });
  expect(set.refused).toEqual([]);
  const mine = set.themes.get("mine");
  expect(mine?.size["chat-column"]).toBe(700);
  expect(Object.keys(mine?.size ?? {})).not.toContain("text-column");
});

test("a token that never existed is still refused", () => {
  const set = only({ "mine.tokens": own({ "wide-column": { $value: "600px" } }) });
  expect(set.themes.has("mine")).toBe(false);
  expect(set.refused[0]).toContain("size.wide-column");
});

test("the code has no wide or besideList switch and no text-column class", () => {
  for (const file of ["app/ui.tsx", "app/pages.tsx", "app/chat.tsx", "app/App.tsx", "app/settings.tsx"]) {
    const source = text(file);
    expect(source, file).not.toContain("text-column");
    expect(source, file).not.toContain("besideList");
  }
  expect(text("app/ui.tsx")).not.toMatch(/Column\(props: \{ readonly wide/);
});
