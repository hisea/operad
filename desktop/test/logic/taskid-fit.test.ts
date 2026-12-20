// Which ids of a line are drawn: the widths decide, never what is drawn now.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { idFits } from "../../src/logic/taskid";

describe("which ids of a line are drawn", () => {
  test("an id is drawn when it and the ids before it fit", () => {
    expect(idFits([101], 101)).toEqual(["fits"]);
    expect(idFits([101], 100)).toEqual(["none"]);
    expect(idFits([101, 101], 201)).toEqual(["fits", "none"]);
    expect(idFits([101, 101], 202)).toEqual(["fits", "fits"]);
  });

  test("once one does not fit, none after it is drawn", () => {
    expect(idFits([150, 50], 100)).toEqual(["none", "none"]);
  });

  test("it is pending until the line and the pill are measured", () => {
    expect(idFits([0], 300)).toEqual(["pending"]);
    expect(idFits([101], 0)).toEqual(["pending"]);
    expect(idFits([101, 0], 300)).toEqual(["fits", "pending"]);
  });
});

test("the line and the top bar clip only their words, never the pill and its focus ring", () => {
  const taskid = readFileSync(new URL("../../app/taskid.tsx", import.meta.url), "utf8");
  const chat = readFileSync(new URL("../../app/chat.tsx", import.meta.url), "utf8");
  expect(taskid).not.toMatch(/w-full flex-row items-center overflow-hidden/);
  expect(taskid).toContain("min-w-0 shrink overflow-hidden");
  expect(chat).not.toMatch(/testID="toolbar-task"[^\n]*overflow-hidden/);
});
