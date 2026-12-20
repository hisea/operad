import { describe, expect, test } from "bun:test";
import {
  ListWidthLoad,
  clampListWidth,
  draggedWidth,
  keyedWidth,
  LIST_DEFAULT,
  LIST_MAX,
  LIST_MIN,
  LIST_STEP,
  listMax,
  listWidthOf,
  SHEET_MIN,
  withListWidth,
} from "../../src/logic/listwidth";

describe("the list's limits", () => {
  test("a wide window allows 420 and a narrow one less, never under 260", () => {
    expect(listMax(1600, 196)).toBe(LIST_MAX);
    expect(listMax(950, 196)).toBe(950 - 196 - 10 - SHEET_MIN);
    expect(listMax(900, 196)).toBeLessThan(LIST_MAX);
    expect(listMax(900, 196)).toBeGreaterThanOrEqual(LIST_MIN);
    expect(listMax(300, 196)).toBe(LIST_MIN);
  });

  test("a width is brought into 260 to the maximum", () => {
    expect(clampListWidth(100)).toBe(LIST_MIN);
    expect(clampListWidth(900)).toBe(LIST_MAX);
    expect(clampListWidth(300.4)).toBe(300);
    expect(clampListWidth(500, 350)).toBe(350);
    expect(clampListWidth(Number.NaN)).toBe(LIST_DEFAULT);
  });
});

describe("a drag and the keys", () => {
  test("a drag moves the width from where it began, within the limits", () => {
    expect(draggedWidth(316, 40, 420)).toBe(356);
    expect(draggedWidth(316, -200, 420)).toBe(LIST_MIN);
    expect(draggedWidth(316, 500, 380)).toBe(380);
  });

  test("the arrows move by 16 and Return puts it back to 316", () => {
    expect(keyedWidth(316, "ArrowRight", 420)).toBe(316 + LIST_STEP);
    expect(keyedWidth(316, "ArrowLeft", 420)).toBe(316 - LIST_STEP);
    expect(keyedWidth(LIST_MIN, "ArrowLeft", 420)).toBe(LIST_MIN);
    expect(keyedWidth(420, "ArrowRight", 420)).toBe(420);
    expect(keyedWidth(380, "Enter", 420)).toBe(LIST_DEFAULT);
    expect(keyedWidth(380, "a", 420)).toBeUndefined();
  });
});

describe("the saved width", () => {
  test("a missing, broken or non-number value is 316", () => {
    expect(listWidthOf(undefined)).toBe(LIST_DEFAULT);
    expect(listWidthOf("{ broken")).toBe(LIST_DEFAULT);
    expect(listWidthOf("[]")).toBe(LIST_DEFAULT);
    expect(listWidthOf(JSON.stringify({ listWidth: "wide" }))).toBe(LIST_DEFAULT);
    expect(listWidthOf(JSON.stringify({ listWidth: null }))).toBe(LIST_DEFAULT);
  });

  test("a value out of range is brought into range", () => {
    expect(listWidthOf(JSON.stringify({ listWidth: 10 }))).toBe(LIST_MIN);
    expect(listWidthOf(JSON.stringify({ listWidth: 9000 }))).toBe(LIST_MAX);
    expect(listWidthOf(JSON.stringify({ listWidth: 350 }))).toBe(350);
  });

  test("writing keeps every other key", () => {
    const text = JSON.stringify({ address: "http://x", sidebarClosed: true, theme: { light: "paper" } });
    const next: unknown = JSON.parse(withListWidth(text, 340));
    expect(next).toEqual({ address: "http://x", sidebarClosed: true, theme: { light: "paper" }, listWidth: 340 });
    expect(JSON.parse(withListWidth(undefined, 340))).toEqual({ listWidth: 340 });
  });
});

describe("the saved width read late", () => {
  test("is applied when the person chose nothing, and never after a chosen width", () => {
    const early = new ListWidthLoad();
    expect(early.loaded(340)).toBe(340);
    const late = new ListWidthLoad();
    late.choose();
    expect(late.loaded(340)).toBeUndefined();
  });
});
