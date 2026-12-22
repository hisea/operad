import { describe, expect, test } from "bun:test";
import { cornerLook, cornerSource, expandedHeight, listRoom, type CornerState } from "../../src/logic/messagefield";

const rest: CornerState = { hover: false, pressed: false, keyboard: false, fieldFocused: false };
const look = (state: Partial<CornerState>) => cornerLook({ ...rest, ...state });
const svgOf = (source: string): string => decodeURIComponent(source.slice("data:image/svg+xml,".length));

describe("the corner line of the message field", () => {
  test("its colour and width by state", () => {
    expect(look({})).toEqual({ color: "weak", width: 2 });
    expect(look({ fieldFocused: true })).toEqual({ color: "now", width: 2 });
    expect(look({ hover: true })).toEqual({ color: "ink", width: 2 });
    expect(look({ hover: true, fieldFocused: true })).toEqual({ color: "ink", width: 2 });
    expect(look({ pressed: true, hover: true, fieldFocused: true })).toEqual({ color: "ink", width: 3 });
    expect(look({ keyboard: true })).toEqual({ color: "now", width: 3 });
    expect(look({ keyboard: true, hover: true })).toEqual({ color: "now", width: 3 });
  });

  test("its picture is the board's path, with round ends, in the colour given", () => {
    const thin = svgOf(cornerSource("#5b5b65ff", 2));
    expect(thin).toContain('width="32" height="32" viewBox="0 0 32 32"');
    expect(thin).toContain('<path d="M8 1h4a19 19 0 0 1 19 19v4"/>');
    expect(thin).toContain('stroke-width="2" stroke-linecap="round"');
    expect(thin).toContain('stroke="#5b5b65');
    const thick = svgOf(cornerSource("#35569eff", 3));
    expect(thick).toContain('<path d="M8 1.5h4a18.5 18.5 0 0 1 18.5 18.5v4"/>');
    expect(thick).toContain('stroke-width="3"');
    expect(thick).toContain('stroke="#35569e');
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
