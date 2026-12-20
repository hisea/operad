import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { pairKeyboard } from "../../src/logic/phonefields";

test("an address and a token are typed as they are: no capital, no correction, no offer to save", () => {
  for (const field of ["address", "token"] as const) {
    const keyboard = pairKeyboard(field);
    expect(keyboard.autoCapitalize).toBe("none");
    expect(keyboard.autoCorrect).toBe(false);
    expect(keyboard.autoComplete).toBe("off");
  }
});

test("the address has the keyboard of a URL and the token the plain one", () => {
  expect(pairKeyboard("address").keyboardType).toBe("url");
  expect(pairKeyboard("token").keyboardType).toBe("default");
});

// A headless run cannot read an input's props, so the wiring is read from the source.
test("the Pair page gives each field its keyboard and the field puts it on its input", () => {
  const pair = readFileSync(new URL("../../../ios/app/pair.tsx", import.meta.url), "utf8");
  const ui = readFileSync(new URL("../../../ios/app/ui.tsx", import.meta.url), "utf8");
  expect(pair).toContain('keyboard={pairKeyboard("address")}');
  expect(pair).toContain('keyboard={pairKeyboard("token")}');
  expect(ui).toContain("{...props.keyboard}");
});
