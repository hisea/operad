import { readFileSync } from "node:fs";
import { expect, test } from "bun:test";
import { schemeOfTheme } from "../../src/logic/phonetheme";

test("the two dark themes set the dark appearance and the others the light one", () => {
  expect(schemeOfTheme("light")).toBe("light");
  expect(schemeOfTheme("paper")).toBe("light");
  expect(schemeOfTheme("dark")).toBe("dark");
  expect(schemeOfTheme("paper-dark")).toBe("dark");
});

// A headless run does not show the appearance of the system's own parts, so the wiring is read from the source.
test("the phone's theme code sets the system's appearance from the chosen theme", () => {
  const theme = readFileSync(new URL("../../../ios/app/theme.ts", import.meta.url), "utf8");
  expect(theme).toContain("setColorScheme(schemeOfTheme(id))");
});
