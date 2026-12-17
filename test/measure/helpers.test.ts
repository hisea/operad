import { describe, expect, test } from "bun:test";
import { median, parseCpuTime } from "../../scripts/measure/lib.ts";

describe("measurement helpers", () => {
  test("median reads odd and even samples", () => {
    expect(median([9, 1, 5])).toBe(5);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(() => median([])).toThrow("median of an empty list");
  });

  test("parseCpuTime reads ps minute, hour and plain second forms", () => {
    expect(parseCpuTime("0:00.07")).toBeCloseTo(0.07);
    expect(parseCpuTime("1:02.50")).toBeCloseTo(62.5);
    expect(parseCpuTime("1:02:03.50")).toBeCloseTo(3723.5);
    expect(parseCpuTime(" 0.25 ")).toBeCloseTo(0.25);
  });
});
