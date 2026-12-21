import { describe, expect, test } from "bun:test";
import {
  BACK_SHIFT,
  ICON_END_SHIFT,
  linesUpWithText,
  scaled,
  TEXT_FILL_BELOW,
  TOOLBAR_SIDE,
  textLeft,
  toolbarLeft,
  toolbarRight,
} from "../../src/logic/toolbaredge";

describe("the toolbar's edge", () => {
  test("the numbers are the board's: 32 on the sides, -6 for a back button, -10 for the dots", () => {
    expect([TOOLBAR_SIDE, BACK_SHIFT, ICON_END_SHIFT]).toEqual([32, -6, -10]);
  });

  test("the toolbar's left and right edges are 32 in from the pane, whatever its width", () => {
    expect(toolbarLeft()).toBe(32);
    expect(toolbarRight(600)).toBe(568);
    expect(toolbarRight(1100)).toBe(1068);
  });

  test("it lines up with the text while the pane is narrower than 824, and the text is the centred column from there", () => {
    expect(TEXT_FILL_BELOW).toBe(824);
    expect(linesUpWithText(823)).toBe(true);
    expect(linesUpWithText(824)).toBe(false);
    expect(textLeft(600)).toBe(toolbarLeft());
    expect(textLeft(823)).toBe(toolbarLeft());
    expect(textLeft(824)).toBe(toolbarLeft());
    expect(textLeft(1000)).toBe(120);
  });

  test("a length follows the interface scale", () => {
    expect(scaled(32, 100)).toBe(32);
    expect(scaled(32, 125)).toBe(40);
    expect(scaled(-6, 150)).toBe(-9);
  });
});
