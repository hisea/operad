import { describe, expect, test } from "bun:test";
import { prepareNothingAnswer } from "../../src/index.ts";

describe("a prepare command's answer", () => {
  test("a prepare marker on exit 0 also means nothing to do", () => {
    expect(prepareNothingAnswer("answer line\nNOTHING_TO_DO\n", 0)).toEqual({
      nothing: true,
      answer: "answer line",
    });
    expect(prepareNothingAnswer("NOTHING_TO_DO: no new mail\n", 0)).toEqual({
      nothing: true,
      answer: "no new mail",
    });
    expect(prepareNothingAnswer("done\n", 0)).toEqual({ nothing: false });
  });
});
