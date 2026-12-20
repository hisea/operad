// What decides the terminal's columns and rows: the Code family and size, the interface scale, the width of
// a cell in that font, the line height and the box it draws in. nsh's terminal works its cells out itself and
// says so (`onResize`); this follows the same sum for a change the platform has not reported yet (a family
// with another cell width), and tells the server once for each size that differs from the one it knows.

/** The width of one cell, in points, of `family` at `size` points (the scale not in it); undefined when it cannot be measured. */
export type CellMeasure = (family: string, size: number) => number | undefined;

export interface TerminalBox {
  readonly width: number;
  readonly height: number;
}

export interface TerminalSizeInput {
  readonly family: string;
  /** The Code size, in points before the interface scale. */
  readonly size: number;
  /** The height of a row, in points before the interface scale. */
  readonly lineHeight: number;
  /** The interface scale in percent: nsh's font scale grows the cell and the row by it. */
  readonly scale: number;
  readonly box: TerminalBox;
  readonly measure: CellMeasure;
}

export interface TerminalCells {
  readonly cols: number;
  readonly rows: number;
}

/** A rounding error must not take a whole column away: 99.99999 columns are 100. */
const EPSILON = 1e-6;

/** The cells of `input`, with the platform's own cell and row scaled by `calibration` (1 when it is not known). */
export function terminalCells(input: TerminalSizeInput, calibration: { readonly cell: number; readonly row: number } = { cell: 1, row: 1 }): TerminalCells | undefined {
  const width = input.measure(input.family, input.size);
  if (width === undefined || !(width > 0) || !(input.lineHeight > 0) || !(input.box.width > 0) || !(input.box.height > 0)) return undefined;
  const grow = input.scale / 100;
  const cell = width * calibration.cell * grow;
  const row = input.lineHeight * calibration.row * grow;
  return { cols: Math.max(1, Math.floor(input.box.width / cell + EPSILON)), rows: Math.max(1, Math.floor(input.box.height / row + EPSILON)) };
}

export interface TerminalSizer {
  /** The font, the scale or the box changed: report the new cells once if they differ from the last told (after the platform has measured once). */
  update(input: TerminalSizeInput): void;
  /** The platform measured its own cells for `input`: they are the truth, told once if new, and the sum is made to agree with them. Without `input` (the layout is not known yet) the size is kept for the first `update`. */
  platform(size: TerminalCells, input?: TerminalSizeInput): void;
}

/** The factor to put on a measured size so that it fits what the platform made of the box: `count` whole cells of it fit in `room`,
 * and a whole cell more does not, so the cell is in (room / (count + 1), room / count]. The room left over at the edge is not part of
 * a cell. A measure inside that interval is right as it is (1); outside it, the middle of the interval is taken. */
function factorFor(room: number, count: number, measured: number): number {
  const low = room / (count + 1) / measured;
  const high = room / count / measured;
  return 1 > low && 1 <= high + EPSILON ? 1 : (low + high) / 2;
}

/** A sizer that tells `report` each size once; nothing is told twice in a row. */
export function terminalSizer(report: (size: TerminalCells) => void): TerminalSizer {
  let told: TerminalCells | undefined;
  let calibration: { readonly cell: number; readonly row: number } | undefined;
  // What the platform told before the layout was known: kept, and made the sum's footing once a layout arrives.
  let early: TerminalCells | undefined;
  const tell = (size: TerminalCells): void => {
    if (told !== undefined && told.cols === size.cols && told.rows === size.rows) return;
    told = size;
    report(size);
  };
  const calibrate = (size: TerminalCells, input: TerminalSizeInput): void => {
    const width = input.measure(input.family, input.size);
    if (width === undefined || !(width > 0) || !(input.lineHeight > 0) || size.cols < 1 || size.rows < 1 || !(input.box.width > 0) || !(input.box.height > 0)) return;
    const grow = input.scale / 100;
    calibration = { cell: factorFor(input.box.width, size.cols, width * grow), row: factorFor(input.box.height, size.rows, input.lineHeight * grow) };
  };
  return {
    update(input) {
      if (calibration === undefined && early !== undefined) calibrate(early, input);
      // Before the platform has measured once, the sum has nothing to agree with: it tells nothing.
      if (calibration === undefined) return;
      const cells = terminalCells(input, calibration);
      if (cells !== undefined) tell(cells);
    },
    platform(size, input) {
      if (input === undefined) early = size;
      else {
        early = undefined;
        calibrate(size, input);
      }
      tell(size);
    },
  };
}
