/**
 * What the Terminal page asks of the thing that draws a terminal, copied from
 * the old operad-desktop app's `terminalscreen.ts` without its fonts and
 * themes. The app draws with xterm.js (`xtermscreen.ts`); a test passes a fake.
 */

export interface TerminalSize {
  readonly cols: number;
  readonly rows: number;
}

export interface TerminalScreen {
  /** Clears everything shown. */
  reset(): void;
  write(data: string): void;
  /** The size that fills the box now; none while the box is not drawn. */
  fit(): TerminalSize | undefined;
  /** Sets the size the screen draws at. */
  resize(size: TerminalSize): void;
  /** What the person types or pastes, and the terminal's answers to the program. */
  onInput(listener: (data: string) => void): void;
  /** The box changed size. */
  onBoxChange(listener: () => void): void;
  focus(): void;
  dispose(): void;
}

export type OpenScreen = (box: HTMLElement) => Promise<TerminalScreen>;

/** The part of an xterm.js terminal that input comes from. */
export interface InputTerminal {
  onData(listener: (data: string) => void): unknown;
  /** Reports that are bytes, not text: mouse reports in the old encoding. */
  onBinary(listener: (data: string) => void): unknown;
}

/**
 * Everything the terminal says to the program. The server takes input as text,
 * so a report of bytes goes only while each byte is the same as text: one with a
 * higher byte (a place past column or row 95) would arrive as something else.
 */
export function forwardInput(terminal: InputTerminal, listener: (data: string) => void): void {
  terminal.onData(listener);
  terminal.onBinary((data) => {
    if ([...data].every((byte) => byte.charCodeAt(0) < 0x80)) listener(data);
  });
}

/** The part of an xterm.js terminal that output goes through. */
export interface OutputTerminal {
  write(data: string, done?: () => void): void;
  reset(): void;
  resize(cols: number, rows: number): void;
}

/**
 * Output, resets and size changes in the order they are asked for. xterm.js
 * parses what is written later, while `reset` and `resize` act at once, so each
 * of those waits for the output written before it.
 */
export function orderedOutput(terminal: OutputTerminal): Pick<TerminalScreen, "reset" | "write" | "resize"> {
  return {
    reset: () => terminal.write("", () => terminal.reset()),
    write: (data) => terminal.write(data),
    resize: ({ cols, rows }) => terminal.write("", () => terminal.resize(cols, rows)),
  };
}
