/** The four built-in themes, shipped with the app (`desktop/themes/`, from the design system's tokens). */
import dark from "../../themes/dark.tokens.json";
import light from "../../themes/light.tokens.json";
import paperDark from "../../themes/paper-dark.tokens.json";
import paper from "../../themes/paper.tokens.json";
import { builtInFiles, type ThemeFile } from "./theme";

export function builtInThemes(): Map<string, ThemeFile> {
  return builtInFiles({ light, dark, paper, "paper-dark": paperDark });
}
