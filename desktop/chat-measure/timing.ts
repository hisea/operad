// Times one opening inside the app, so that the test harness's own delays are not
// counted: from the press to the first frame after a message's row is made, and
// to the end of all work (the last frame that made a row or took long).

/** A frame longer than this had work in it. */
const BUSY_MS = 45;
/** This many quiet frames in a row end the measurement. */
const QUIET_FRAMES = 30;

export function timeOpening(rows: () => number, report: (line: string, start: number) => void): void {
  const start = performance.now();
  const before = rows();
  let last = start;
  let made = before;
  let shown: number | undefined;
  let done = start;
  let quiet = 0;
  const frame = (): void => {
    const now = performance.now();
    const count = rows();
    if (count !== made || now - last > BUSY_MS) {
      done = now;
      quiet = 0;
    } else quiet += 1;
    // The frame after the one that found the row: the row has been laid out and drawn.
    if (shown === undefined && made > before) shown = now;
    made = count;
    last = now;
    if (shown !== undefined && quiet >= QUIET_FRAMES) {
      const all = Math.max(done, shown);
      report(`first message ${(shown - start).toFixed(0)} ms; all work ${(all - start).toFixed(0)} ms; rows made ${made - before}`, start);
      return;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
