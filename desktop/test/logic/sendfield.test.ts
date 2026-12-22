import { describe, expect, test } from "bun:test";
import type { Chip } from "../../src/logic/botfield";
import { takeForSend, type FieldValue } from "../../src/logic/sendfield";

function field<T>(first: T): FieldValue<T> {
  let value = first;
  return Object.assign(() => value, {
    set: (next: T) => {
      value = next;
    },
  });
}

const chip = (key: string, upload?: string): Chip => ({ key, name: key, size: 1, picture: false, ...(upload === undefined ? { state: "failed" } : { state: "ready", upload }) });
const keys = (chips: readonly Chip[]): readonly string[] => chips.map((one) => one.key);

describe("takeForSend", () => {
  test("empties the field at once; a message the server takes leaves what was written since as it is", () => {
    const text = field("first");
    takeForSend(text);
    expect(text()).toBe("");
    text.set("second");
    expect(text()).toBe("second");
  });

  test("a message not taken comes back in front of what was written since, an empty line between", () => {
    const text = field(" first ");
    const putBack = takeForSend(text);
    text.set("second");
    putBack();
    expect(text()).toBe(" first \n\nsecond");
  });

  test("spaces sent with files and not taken come back in front of what was written since", () => {
    const text = field("  ");
    const putBack = takeForSend(text);
    text.set("since");
    putBack();
    expect(text()).toBe("  \n\nsince");
  });

  test("a message not taken comes back as it was when nothing was written since", () => {
    const text = field("first");
    takeForSend(text)();
    expect(text()).toBe("first");
  });

  test("the files of the message leave the field; a failed one and one added since stay, and they come back in front", () => {
    const text = field("");
    const files = field<readonly Chip[]>([chip("sent", "u1"), chip("failed")]);
    const putBack = takeForSend(text, files, ["u1"]);
    expect(keys(files())).toEqual(["failed"]);
    files.set([...files(), chip("later", "u2")]);
    text.set("since");
    expect(keys(files())).toEqual(["failed", "later"]);
    putBack();
    expect(keys(files())).toEqual(["sent", "failed", "later"]);
    // A message of files alone puts no empty line before what was written.
    expect(text()).toBe("since");
  });
});
