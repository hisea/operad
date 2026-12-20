import { expect, test } from "bun:test";
import { lateGuard } from "../../src/logic/lateread";

// A read that ends when the test says so.
function delayed<T>(): { readonly read: () => Promise<T>; readonly end: (value: T) => void } {
  let end: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    end = resolve;
  });
  return { read: () => promise, end };
}

test("a read that ends with nothing changed meanwhile is applied", async () => {
  const guard = lateGuard();
  const file = delayed<string>();
  let shown = "theme's";
  const done = guard.read(file.read, (value) => (shown = value));
  file.end("from the file");
  expect(await done).toBe(true);
  expect(shown).toBe("from the file");
});

test("a font choice made while the read was on its way is not overwritten by it", async () => {
  const guard = lateGuard();
  const file = delayed<{ code: number }>();
  let choice = { code: 13 };
  const done = guard.read(file.read, (value) => (choice = value));
  // The person steps the Code size before the file has been read.
  choice = { code: 14 };
  guard.changed();
  file.end({ code: 12 });
  expect(await done).toBe(false);
  expect(choice).toEqual({ code: 14 });
});

test("a scale chosen while its read was on its way is not overwritten; the font read of its own guard still applies", async () => {
  const fonts = lateGuard();
  const scale = lateGuard();
  const fontFile = delayed<string>();
  const scaleFile = delayed<number>();
  let font = "theme";
  let shownScale = 100;
  const fontDone = fonts.read(fontFile.read, (value) => (font = value));
  const scaleDone = scale.read(scaleFile.read, (value) => (shownScale = value));
  shownScale = 125;
  scale.changed();
  scaleFile.end(90);
  fontFile.end("Geist");
  expect(await scaleDone).toBe(false);
  expect(await fontDone).toBe(true);
  expect(shownScale).toBe(125);
  expect(font).toBe("Geist");
});

test("a read that begins after a change is applied", async () => {
  const guard = lateGuard();
  guard.changed();
  let shown = 0;
  expect(await guard.read(() => Promise.resolve(7), (value) => (shown = value))).toBe(true);
  expect(shown).toBe(7);
});
