import { describe, expect, test } from "bun:test";
import { modelEntriesOf, modelLabel, modelTextOf } from "../../src/logic/modelnames";

describe("the name shown for a model", () => {
  test("a name when the agent gives one, the short value without a name, and both the name and the value when two models share it", () => {
    const named = modelEntriesOf({
      models: ["opus", "sonnet", "bare"],
      modelOptions: [
        { value: "opus", displayName: "Opus 5.6" },
        { value: "sonnet", displayName: "Sonnet 5.6" },
        { value: "bare" },
      ],
    });
    const cases = [
      { what: "named", value: "opus", entries: named, expect: { label: "Opus 5.6", tooltip: "opus" } },
      { what: "no name", value: "bare", entries: named, expect: { label: "bare", tooltip: "bare" } },
      {
        what: "same name",
        value: "provider/a",
        entries: modelEntriesOf({
          models: ["provider/a", "provider/b"],
          modelOptions: [
            { value: "provider/a", displayName: "Opus" },
            { value: "provider/b", displayName: "Opus" },
          ],
        }),
        expect: { label: "Opus", detail: "provider/a", tooltip: "provider/a" },
      },
      {
        what: "same name, the other one",
        value: "provider/b",
        entries: modelEntriesOf({
          models: ["provider/a", "provider/b"],
          modelOptions: [
            { value: "provider/a", displayName: "Opus" },
            { value: "provider/b", displayName: "Opus" },
          ],
        }),
        expect: { label: "Opus", detail: "provider/b", tooltip: "provider/b" },
      },
      {
        what: "empty name counts as none",
        value: "provider/a",
        entries: modelEntriesOf({ models: ["provider/a"], modelOptions: [{ value: "provider/a", displayName: "  " }] }),
        expect: { label: "a", tooltip: "provider/a" },
      },
    ];
    for (const one of cases) expect([one.what, modelLabel(one.value, one.entries)]).toEqual([one.what, one.expect]);
  });

  test("the entries read modelOptions, parallel display names or a map of names, and older options with values alone", () => {
    expect(modelEntriesOf({ models: ["opus", "sonnet"], modelOptions: [{ value: "opus", displayName: "Opus 5.6" }] })).toEqual([
      { value: "opus", displayName: "Opus 5.6" },
      { value: "sonnet" },
    ]);
    expect(modelEntriesOf({ models: ["opus", "sonnet"], modelNames: ["Opus 5.6", ""] })).toEqual([{ value: "opus", displayName: "Opus 5.6" }, { value: "sonnet" }]);
    expect(modelEntriesOf({ models: ["opus"], names: { opus: "Opus 5.6" } })).toEqual([{ value: "opus", displayName: "Opus 5.6" }]);
    expect(modelEntriesOf({ models: ["opus", "sonnet"] })).toEqual([{ value: "opus" }, { value: "sonnet" }]);
  });

  test("a task or chat shows its display name beside its value, else the short value as before", () => {
    expect(modelTextOf("anthropic/claude-opus-5", "Opus 5.6")).toBe("Opus 5.6");
    expect(modelTextOf("anthropic/claude-opus-5", undefined)).toBe("claude-opus-5");
    expect(modelTextOf("opus", "  Opus 5.6  ")).toBe("Opus 5.6");
    expect(modelTextOf(undefined, undefined)).toBe("");
  });
});
