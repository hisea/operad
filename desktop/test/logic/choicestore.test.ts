import { expect, test } from "bun:test";
import { chooseFamily, chooseSize, chooseWeight, type FontChoice, type Scale } from "../../src/logic/fonts";
import { ChoiceStore } from "../../src/logic/choicestore";

// A read that ends (or fails) when the test says so.
function delayed<T>(): { readonly read: () => Promise<T>; readonly end: (value: T) => void; readonly fail: () => void } {
  let end: (value: T) => void = () => undefined;
  let fail: () => void = () => undefined;
  const promise = new Promise<T>((resolve, reject) => {
    end = resolve;
    fail = () => reject(new Error("no file"));
  });
  return { read: () => promise, end, fail };
}

function fonts(stored: Promise<FontChoice> | (() => Promise<FontChoice>)) {
  const shown: FontChoice[] = [];
  const written: FontChoice[] = [];
  const store = new ChoiceStore<FontChoice>(
    {},
    typeof stored === "function" ? stored : () => stored,
    (choice) => void written.push(choice),
    (choice) => void shown.push(choice),
  );
  return { store, shown, written };
}

const STORED: FontChoice = { interface: { size: 14 }, reading: { family: "Geist", weight: 500 }, code: { size: 15, family: "monospace" } };

test("stored choices in several fields and one change before the read ends: the others are kept", async () => {
  const file = delayed<FontChoice>();
  const { store, shown, written } = fonts(file.read);
  const loaded = store.load();
  store.change((choice) => chooseSize(choice, "code", 13));
  // Shown at once, written not at all yet.
  expect(store.current()).toEqual({ code: { size: 13 } });
  expect(written).toEqual([]);
  file.end(STORED);
  await loaded;
  const expected: FontChoice = { ...STORED, code: { size: 13, family: "monospace" } };
  expect(store.current()).toEqual(expected);
  expect(shown.at(-1)).toEqual(expected);
  expect(written).toEqual([expected]);
});

test("two changes before the end are applied in order to what was read, and written once", async () => {
  const file = delayed<FontChoice>();
  const { store, written } = fonts(file.read);
  const loaded = store.load();
  store.change((choice) => chooseFamily(choice, "reading", "Newsreader"));
  store.change((choice) => chooseWeight(choice, "reading", 600));
  file.end(STORED);
  await loaded;
  expect(store.current()).toEqual({ ...STORED, reading: { family: "Newsreader", weight: 600 } });
  expect(written).toHaveLength(1);
});

test("a reset before the end gives the empty choice, not the stored one; a change after it is on the empty choice", async () => {
  const file = delayed<FontChoice>();
  const { store, written } = fonts(file.read);
  const loaded = store.load();
  store.change(() => ({}));
  store.change((choice) => chooseSize(choice, "interface", 15));
  file.end(STORED);
  await loaded;
  expect(store.current()).toEqual({ interface: { size: 15 } });
  expect(written).toEqual([{ interface: { size: 15 } }]);
  // A reset alone.
  const other = delayed<FontChoice>();
  const second = fonts(other.read);
  const again = second.store.load();
  second.store.change(() => ({}));
  other.end(STORED);
  await again;
  expect(second.store.current()).toEqual({});
  expect(second.written).toEqual([{}]);
});

test("a failed read: the changes are applied to the empty choice and written once", async () => {
  const file = delayed<FontChoice>();
  const { store, written } = fonts(file.read);
  const loaded = store.load();
  store.change((choice) => chooseSize(choice, "code", 14));
  file.fail();
  await loaded;
  expect(store.current()).toEqual({ code: { size: 14 } });
  expect(written).toEqual([{ code: { size: 14 } }]);
});

test("nothing changed before the end: what was read is shown and nothing is written", async () => {
  const file = delayed<FontChoice>();
  const { store, shown, written } = fonts(file.read);
  const loaded = store.load();
  file.end(STORED);
  await loaded;
  expect(shown.at(-1)).toEqual(STORED);
  expect(written).toEqual([]);
  // A failed read with nothing changed shows the empty choice.
  const failed = delayed<FontChoice>();
  const second = fonts(failed.read);
  const again = second.store.load();
  failed.fail();
  await again;
  expect(second.store.current()).toEqual({});
  expect(second.written).toEqual([]);
});

test("a change after the read is applied, shown and written at once", async () => {
  const { store, shown, written } = fonts(() => Promise.resolve(STORED));
  await store.load();
  store.change((choice) => chooseSize(choice, "reading", 17));
  const expected: FontChoice = { ...STORED, reading: { family: "Geist", weight: 500, size: 17 } };
  expect(store.current()).toEqual(expected);
  expect(shown.at(-1)).toEqual(expected);
  expect(written).toEqual([expected]);
});

test("the scale follows the same rule: a scale chosen before the read ends wins over the stored one and is written once", async () => {
  const file = delayed<Scale>();
  const written: Scale[] = [];
  const store = new ChoiceStore<Scale>(100, file.read, (scale) => void written.push(scale), () => undefined);
  const loaded = store.load();
  store.change(() => 125);
  expect(written).toEqual([]);
  file.end(90);
  await loaded;
  expect(store.current()).toBe(125);
  expect(written).toEqual([125]);
});
