import { expect, test } from "bun:test";
import { terminalCells, terminalSizer, type CellMeasure, type TerminalCells, type TerminalSizeInput } from "../../src/logic/termcells";

// A fake measure: the cell of Plain is 8 points wide at 13, of Wide 10.
const widthAt13 = (family: string): number => (family === "Wide" ? 10 : 8);
const measure: CellMeasure = (family, size) => (widthAt13(family) * size) / 13;
const base: TerminalSizeInput = { family: "Plain", size: 13, lineHeight: 18, scale: 100, box: { width: 800, height: 360 }, measure };

test("columns and rows are the box over the cell and the row, grown by the scale", () => {
  expect(terminalCells(base)).toEqual({ cols: 100, rows: 20 });
  expect(terminalCells({ ...base, scale: 125 })).toEqual({ cols: 80, rows: 16 });
  expect(terminalCells({ ...base, measure: () => undefined })).toBeUndefined();
  expect(terminalCells({ ...base, box: { width: 0, height: 360 } })).toBeUndefined();
});

test("a change of the family alone, to one with another cell width, tells the new columns and rows once", () => {
  const told: TerminalCells[] = [];
  const sizer = terminalSizer((size) => told.push(size));
  // Before the platform has measured, the sum tells nothing.
  sizer.update(base);
  expect(told).toEqual([]);
  sizer.platform({ cols: 100, rows: 20 }, base);
  expect(told).toEqual([{ cols: 100, rows: 20 }]);
  // The same font again: nothing new.
  sizer.update(base);
  expect(told).toHaveLength(1);
  // Only the family changes, to a wider cell: 800 / 10 columns, the rows as they were.
  sizer.update({ ...base, family: "Wide" });
  expect(told).toEqual([
    { cols: 100, rows: 20 },
    { cols: 80, rows: 20 },
  ]);
  sizer.update({ ...base, family: "Wide" });
  expect(told).toHaveLength(2);
  // The platform says the same of it: not told again. Back to the first family: told again, once.
  sizer.platform({ cols: 80, rows: 20 }, { ...base, family: "Wide" });
  expect(told).toHaveLength(2);
  sizer.update(base);
  expect(told).toEqual([
    { cols: 100, rows: 20 },
    { cols: 80, rows: 20 },
    { cols: 100, rows: 20 },
  ]);
});

test("the sum agrees with what the platform measured: a cell that is not the measured one is calibrated", () => {
  const told: TerminalCells[] = [];
  const sizer = terminalSizer((size) => told.push(size));
  // The platform's cell is 8.33 wide where the measure says 8 (96 columns): a cell of 10 is then 10.4, and 76 columns fit.
  sizer.platform({ cols: 96, rows: 20 }, base);
  sizer.update({ ...base, family: "Wide" });
  expect(told.at(-1)).toEqual({ cols: 76, rows: 20 });
});
