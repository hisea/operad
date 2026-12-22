// What the views that `nsh test` opens alone (the *-check.tsx files) set up the same way.
import { colorScheme, effect, setFontScale, setTheme } from "nsh";
import type { OperadClient } from "../src/api/operad-api";
import { builtInThemes } from "../src/logic/builtin-themes";
import { applyFonts, fontTokens, scaleTokens, textScale, type Scale } from "../src/logic/fonts";
import { loadThemes, nshTokens, themeFor } from "../src/logic/theme";

/** A client that answers the calls given; any other call fails and names itself. */
export function fakeClient(answers: Readonly<Record<string, unknown>>): OperadClient {
  return new Proxy(
    {},
    {
      get: (_target, name) => {
        const answer = answers[String(name)];
        if (typeof answer === "function") return answer;
        return async () => {
          throw new Error(`no ${String(name)} here`);
        };
      },
    },
  ) as OperadClient;
}

/** The sizes and the text follow the interface scale a test gives, as in the app. Called while drawing. */
export function followScale(scale: () => Scale): void {
  effect(() => {
    const now = scale();
    if (now === 100) return;
    const theme = themeFor(colorScheme(), { light: "light", dark: "dark" }, loadThemes(builtInThemes(), new Map())).theme;
    setTheme({ cssVars: { theme: scaleTokens({ ...nshTokens(theme), ...fontTokens(applyFonts(theme, {})) }, now) } });
    setFontScale(textScale(now));
  });
}
