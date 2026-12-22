// The larger soft shadow of the message field and the question card (261219-drtm part 3):
// its value is the owner's (2026-12-20), it is in the four themes, and only those two views use it.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { builtInThemes } from "../../src/logic/builtin-themes";
import { loadThemes, nshTokens } from "../../src/logic/theme";

const DESKTOP = join(import.meta.dir, "..", "..");
const text = (path: string): string => readFileSync(join(DESKTOP, path), "utf8");
const set = loadThemes(builtInThemes(), new Map());

describe("the soft shadow", () => {
  test("each of the four themes has it: a ring and one small layer, its own and not the control's shadow (owner, 2026-12-20; the boards draw the old one)", () => {
    const wanted = {
      light: "0 0 0 1px rgba(20,20,30,.10),0 1px 3px rgba(20,20,30,.05)",
      dark: "0 0 0 1px rgba(255,255,255,.10),0 1px 3px rgba(0,0,0,.25)",
      paper: "0 0 0 1px rgba(60,40,20,.10),0 1px 3px rgba(60,40,20,.05)",
      "paper-dark": "0 0 0 1px rgba(255,240,220,.10),0 1px 3px rgba(0,0,0,.25)",
    };
    for (const [id, value] of Object.entries(wanted)) {
      expect(set.themes.get(id)?.shadow.soft).toBe(value);
      expect(set.themes.get(id)?.shadow.soft).not.toBe(set.themes.get(id)?.shadow.lift);
    }
  });

  test("nsh gets it as shadow-soft, in the app's and the chat page's nsh.json too", () => {
    const light = set.themes.get("light");
    if (light === undefined) throw new Error("no light");
    expect(nshTokens(light)["shadow-soft"]).toBe(light.shadow.soft);
    for (const folder of ["app", "chat-check"]) {
      const config = JSON.parse(text(`${folder}/nsh.json`)) as { theme: { cssVars: Record<string, Record<string, string>> } };
      expect(config.theme.cssVars.light?.["shadow-soft"]).toBe(light.shadow.soft);
    }
  });

  test("the design system has it as soft-shadow, equal to the four themes", () => {
    const design = JSON.parse(text("design/system/tokens.json")) as {
      shadow: { tokens: { name: string; value: Record<string, string> }[] };
    };
    const token = design.shadow.tokens.find((entry) => entry.name === "soft-shadow");
    if (token === undefined) throw new Error("no soft-shadow");
    for (const id of ["light", "dark", "paper", "paper-dark"]) expect(set.themes.get(id)?.shadow.soft).toBe(token.value[id]);
  });

  test("only the message field and the question card use it", () => {
    const uses: string[] = [];
    for (const file of ["app/chat.tsx", "app/messagefield.tsx", "app/pages.tsx", "app/ui.tsx", "app/settings.tsx", "app/terminal.tsx", "app/App.tsx"]) {
      for (const line of text(file).split("\n")) if (line.includes('shadow("soft")')) uses.push(`${file}: ${line.trim()}`);
    }
    expect(uses).toEqual([
      'app/messagefield.tsx: const boxShadow = inCard() && !onCorner() ? `0 0 0 2px ${token("now")}, ${shadow("soft")}` : shadow("soft");',
      'app/pages.tsx: style={{ boxShadow: shadow("soft") }}',
    ]);
  });
});
