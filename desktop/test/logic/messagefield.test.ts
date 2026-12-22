import { describe, expect, test } from "bun:test";
import { cornerLook, cornerSource, expandedHeight, listRoom, type CornerState } from "../../src/logic/messagefield";

const rest: CornerState = { hover: false, pressed: false, keyboard: false, fieldFocused: false };
const look = (state: Partial<CornerState>) => cornerLook({ ...rest, ...state });
const svgOf = (source: string): string => decodeURIComponent(source.slice("data:image/svg+xml,".length));

describe("the corner arc of the message field", () => {
  test("its colour and width by state", () => {
    expect(look({})).toEqual({ color: "ink", width: 3 });
    expect(look({ fieldFocused: true })).toEqual({ color: "now", width: 3 });
    expect(look({ hover: true })).toEqual({ color: "ink", width: 3.5 });
    expect(look({ hover: true, fieldFocused: true })).toEqual({ color: "ink", width: 3.5 });
    expect(look({ pressed: true })).toEqual({ color: "ink", width: 4 });
    expect(look({ pressed: true, hover: true, fieldFocused: true })).toEqual({ color: "ink", width: 4 });
    expect(look({ keyboard: true })).toEqual({ color: "now", width: 3.5 });
    expect(look({ keyboard: true, fieldFocused: true })).toEqual({ color: "now", width: 3.5 });
    expect(look({ keyboard: true, hover: true })).toEqual({ color: "now", width: 3.5 });
  });

  test("its picture is the board's path, with round ends, in the colour given", () => {
    const rest = svgOf(cornerSource("#1a1a1eff", 3));
    expect(rest).toContain('width="32" height="32" viewBox="0 0 32 32"');
    expect(rest).toContain('<path d="M13.8 7.1A13 13 0 0 1 24.9 18.2"/>');
    expect(rest).toContain('stroke-width="3" stroke-linecap="round"');
    expect(rest).toContain('stroke="#1a1a1e');
    const hovered = svgOf(cornerSource("#1a1a1eff", 3.5));
    expect(hovered).toContain('<path d="M13.8 7.1A13 13 0 0 1 24.9 18.2"/>');
    expect(hovered).toContain('stroke-width="3.5" stroke-linecap="round"');
    const pressed = svgOf(cornerSource("#1a1a1eff", 4));
    expect(pressed).toContain('<path d="M13.8 7.1A13 13 0 0 1 24.9 18.2"/>');
    expect(pressed).toContain('stroke-width="4" stroke-linecap="round"');
    const focused = svgOf(cornerSource("#35569eff", 3.5));
    expect(focused).toContain('<path d="M13.8 7.1A13 13 0 0 1 24.9 18.2"/>');
    expect(focused).toContain('stroke-width="3.5" stroke-linecap="round"');
    expect(focused).toContain('stroke="#35569e');
  });
});

describe("the sizes of the expanded message field", () => {
  test("half the chat area, or what the files, one line and the buttons need at the interface's scale", () => {
    expect(expandedHeight(644, 0, 100)).toBe(322);
    expect(expandedHeight(645, 0, 100)).toBe(323);
    expect(expandedHeight(300, 100, 100)).toBe(188);
    expect(expandedHeight(200, 100, 150)).toBe(232);
  });

  test("the '/' list has from the chat area's top to the card's, and no limit before the page is laid out", () => {
    expect(listRoom(644, 354, 0)).toBe(286);
    expect(listRoom(644, 420, 66)).toBe(286);
    expect(listRoom(300, 400, 0)).toBe(0);
    expect(listRoom(0, 354, 0)).toBeUndefined();
    expect(listRoom(644, 0, 0)).toBeUndefined();
  });
});
