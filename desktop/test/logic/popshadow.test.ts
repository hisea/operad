// The design system's pop shadow (menus, popovers and dialogs) is in the four themes and nsh.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import { builtInThemes } from "../../src/logic/builtin-themes";
import { loadThemes, nshTokens } from "../../src/logic/theme";

const DESKTOP = join(import.meta.dir, "..", "..");
const text = (path: string): string => readFileSync(join(DESKTOP, path), "utf8");
const set = loadThemes(builtInThemes(), new Map());

function sourceFiles(folder: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(DESKTOP, folder), { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name !== ".nsh" && entry.name !== "node_modules") {
        for (const file of sourceFiles(`${folder}/${entry.name}`)) out.push(file);
      }
    } else if (entry.name.endsWith(".tsx") || entry.name.endsWith(".ts")) out.push(`${folder}/${entry.name}`);
  }
  return out;
}

describe("the pop shadow", () => {
  test("each theme has the design system's pop values and usage", () => {
    const design = JSON.parse(text("design/system/tokens.json")) as {
      shadow: { tokens: { name: string; value: Record<string, string>; usage: string }[] };
    };
    const pop = design.shadow.tokens.find((token) => token.name === "pop");
    if (pop === undefined) throw new Error("no pop");
    for (const id of ["light", "dark", "paper", "paper-dark"]) {
      const raw = JSON.parse(text(`themes/${id}.tokens.json`)) as { shadow: Record<string, { $value: string; $description: string }> };
      const value = pop.value[id];
      if (value === undefined) throw new Error(`no pop value in ${id}`);
      expect(set.themes.get(id)?.shadow.pop).toBe(value);
      expect(raw.shadow.pop).toEqual({ $value: value, $description: pop.usage });
    }
  });

  test("nsh gets shadow-pop, in the app's and the chat page's nsh.json too", () => {
    const light = set.themes.get("light");
    if (light === undefined) throw new Error("no light");
    expect(nshTokens(light)["shadow-pop"]).toBe(light.shadow.pop);
    for (const folder of ["app", "chat-check"]) {
      const config = JSON.parse(text(`${folder}/nsh.json`)) as { theme: { cssVars: Record<string, Record<string, string>> } };
      expect(config.theme.cssVars.light?.["shadow-pop"]).toBe(light.shadow.pop);
    }
  });

  test("every menu and popover uses it and no shadow-lg is left", () => {
    for (const file of [...sourceFiles("app"), ...sourceFiles("chat-check")]) {
      expect(text(file), file).not.toContain("shadow-lg");
    }
    // The pop shadow and the way a popup comes and goes are one style (app/motion.ts: `popupMotion`).
    expect(text("app/motion.ts")).toContain('popupStyle: [{ boxShadow: shadow("pop") }, styles.popupStyle]');
    expect(text("app/pages.tsx")).toContain('popupStyle={popupMotion("bottom", "end").popupStyle}');
    expect(text("app/terminal.tsx")).toContain('popupStyle={popupMotion("bottom", "end").popupStyle}');
    expect(text("app/pages.tsx")).not.toContain("border border-edge bg-sheet p-1.5");
  });
});
