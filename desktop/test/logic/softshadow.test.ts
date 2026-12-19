// The larger soft shadow of the message field and the question card (261219-drtm part 3):
// its value is what the boards draw, it is in the four themes, and only those two views use it.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { builtInThemes } from "../../src/logic/builtin-themes";
import { loadThemes, nshTokens } from "../../src/logic/theme";

const DESKTOP = join(import.meta.dir, "..", "..");
const text = (path: string): string => readFileSync(join(DESKTOP, path), "utf8");
const set = loadThemes(builtInThemes(), new Map());

// The shadow of the message field and the question card in the boards' own markup.
const BOARD_LAYER = "0 6px 20px rgba(20,20,30,.05)";

describe("the soft shadow", () => {
  test("the boards that draw the message field or the question card give the lift shadow and one more layer", () => {
    for (const board of ["Chat", "Main", "InboxDark", "InboxPaper"]) {
      expect(text(`design/boards/${board}.dc.html`)).toContain(`box-shadow:var(--liftsh),${BOARD_LAYER}`);
    }
  });

  test("each of the four themes has it: its lift shadow and the boards' layer", () => {
    for (const id of ["light", "dark", "paper", "paper-dark"]) {
      const theme = set.themes.get(id);
      expect(theme?.shadow.soft).toBe(`${theme?.shadow.lift},${BOARD_LAYER}`);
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
    for (const file of ["app/chat.tsx", "app/pages.tsx", "app/ui.tsx", "app/settings.tsx", "app/terminal.tsx", "app/App.tsx"]) {
      for (const line of text(file).split("\n")) if (line.includes('shadow("soft")')) uses.push(`${file}: ${line.trim()}`);
    }
    expect(uses).toEqual([
      'app/chat.tsx: style={{ boxShadow: shadow("soft") }}',
      'app/pages.tsx: style={{ boxShadow: shadow("soft") }}',
    ]);
  });
});
