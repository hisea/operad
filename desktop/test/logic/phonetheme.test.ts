import { expect, test } from "bun:test";
import { schemeOfTheme } from "../../src/logic/phonetheme";

test("the two dark themes set the dark appearance and the others the light one", () => {
  expect(schemeOfTheme("light")).toBe("light");
  expect(schemeOfTheme("paper")).toBe("light");
  expect(schemeOfTheme("dark")).toBe("dark");
  expect(schemeOfTheme("paper-dark")).toBe("dark");
});
