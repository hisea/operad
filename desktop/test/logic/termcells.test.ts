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
  // The platform's cell is a little over 8 wide where the measure says 8 (96 columns in 800): a cell of 10 is then about 10.4, and 77 columns fit.
  sizer.platform({ cols: 96, rows: 20 }, base);
  sizer.update({ ...base, family: "Wide" });
  expect(told.at(-1)).toEqual({ cols: 77, rows: 20 });
});

test("room left over at the edge of the box is not part of a cell", () => {
  const told: TerminalCells[] = [];
  const sizer = terminalSizer((size) => told.push(size));
  // 807 points and cells of 8: 100 columns and 7 points left. The cell is still 8, not 8.07.
  const box = { width: 807, height: 369 };
  sizer.platform({ cols: 100, rows: 20 }, { ...base, box });
  // A family with a cell of 10: 80 columns (807 / 10), not 79 (807 / 10.07).
  sizer.update({ ...base, box, family: "Wide" });
  expect(told.at(-1)).toEqual({ cols: 80, rows: 20 });
  // A cell of 10.0875 fits 80 times in 807 exactly; a cell stretched by the 7 left over would fit 79.
  const exact: CellMeasure = (family, size) => (family === "Exact" ? 10.0875 : measure(family, size));
  sizer.update({ ...base, box, family: "Exact", measure: exact });
  expect(told.at(-1)).toEqual({ cols: 80, rows: 20 });
  // The same font again is still 100 columns, and tells nothing new.
  sizer.update({ ...base, box });
  expect(told.at(-1)).toEqual({ cols: 100, rows: 20 });
  expect(told).toHaveLength(3);
});

test("a size the platform tells before the layout is known reaches the sizer, and a change of the family alone follows from it", () => {
  const told: TerminalCells[] = [];
  const sizer = terminalSizer((size) => told.push(size));
  // The resize comes first, with no layout yet: it is told, and kept.
  sizer.platform({ cols: 100, rows: 20 });
  expect(told).toEqual([{ cols: 100, rows: 20 }]);
  // The layout arrives: the same font is the same size, nothing is told again.
  sizer.update(base);
  expect(told).toHaveLength(1);
  // Then only the family changes: the new columns, once.
  sizer.update({ ...base, family: "Wide" });
  expect(told).toEqual([
    { cols: 100, rows: 20 },
    { cols: 80, rows: 20 },
  ]);
  sizer.update({ ...base, family: "Wide" });
  expect(told).toHaveLength(2);
});
