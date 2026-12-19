/** Edits to the text of project.json keep every byte outside the changed lines. */

import { describe, expect, test } from "bun:test";
import {
  applySettingsEdits,
  changedLines,
  parseEditLine,
  SettingsEditError,
} from "../../src/index.ts";

const FILE = `{
  "remote": null,
  "defaultQueue": "pi",
  "queues": {
    "pi": { "agents": ["fake"], "places": 1 },
    "checks": { "places": 1 }
  },
  "checks": ["bun test"],
  "defaultKind": "code",
  "kinds": {
    "code": { "queue": "pi", "brief": "work.md", "then": "check" },
    "check": { "run": ["true"], "queue": "checks" }
  }
}
`;

function edit(text: string, ...lines: string[]): string {
  return applySettingsEdits(text, lines.map(parseEditLine));
}

describe("edit lines", () => {
  test("a line is a pointer and a JSON value, or remove", () => {
    expect(parseEditLine('/kinds/code/then = "check"')).toEqual({ path: "/kinds/code/then", value: "check" });
    expect(parseEditLine("/kinds/old = remove")).toEqual({ path: "/kinds/old", remove: true });
    expect(parseEditLine('/kinds/a~1b = {"person": true}')).toEqual({ path: "/kinds/a~1b", value: { person: true } });
    expect(() => parseEditLine("kinds = 1")).toThrow(SettingsEditError);
    expect(() => parseEditLine("/kinds/code/then = check")).toThrow(SettingsEditError);
    expect(() => parseEditLine("nothing")).toThrow(SettingsEditError);
  });
});

describe("applying edits to the file's text", () => {
  test("replacing a value changes only that value", () => {
    const after = edit(FILE, '/kinds/code/then = "approve"');
    expect(after).toBe(FILE.replace('"then": "check" }', '"then": "approve" }'));
  });

  test("a number and a boolean replace in place", () => {
    expect(edit(FILE, "/queues/pi/places = 3")).toBe(
      FILE.replace('"places": 1 },\n    "checks"', '"places": 3 },\n    "checks"'),
    );
    expect(edit(FILE, "/remote = true")).toBe(FILE.replace('"remote": null', '"remote": true'));
  });

  test("a new key is added after the last one, in the file's own layout", () => {
    const after = edit(FILE, '/kinds/approve = {"person": true, "then": "code"}');
    expect(after).toBe(
      FILE.replace(
        '"queue": "checks" }\n  }',
        '"queue": "checks" },\n    "approve": { "person": true, "then": "code" }\n  }',
      ),
    );
  });

  test("a new top level key goes last", () => {
    const after = edit(FILE, "/commandTimeoutSecs = 600");
    expect(after).toBe(FILE.replace("  }\n}\n", '  },\n  "commandTimeoutSecs": 600\n}\n'));
  });

  test("a missing parent is made", () => {
    const after = edit(FILE, "/check/rerun = 2");
    expect(after).toBe(FILE.replace("  }\n}\n", '  },\n  "check": { "rerun": 2 }\n}\n'));
  });

  test("a list takes an item at the end with -, and by index", () => {
    expect(edit(FILE, '/checks/- = "bun run lint"')).toBe(
      FILE.replace('"checks": ["bun test"]', '"checks": ["bun test", "bun run lint"]'),
    );
    expect(edit(FILE, '/checks/0 = "bun test --bail"')).toBe(
      FILE.replace('"checks": ["bun test"]', '"checks": ["bun test --bail"]'),
    );
  });

  test("removing the middle, the last and the first key leaves the other lines alone", () => {
    const three = '{\n  "a": 1,\n  "b": 2,\n  "c": 3\n}\n';
    expect(edit(three, "/b = remove")).toBe('{\n  "a": 1,\n  "c": 3\n}\n');
    expect(edit(three, "/c = remove")).toBe('{\n  "a": 1,\n  "b": 2\n}\n');
    expect(edit(three, "/a = remove")).toBe('{\n  "b": 2,\n  "c": 3\n}\n');
    expect(edit(FILE, "/kinds/check = remove")).toBe(
      FILE.replace(',\n    "check": { "run": ["true"], "queue": "checks" }', ""),
    );
  });

  test("a list item is removed by index", () => {
    const text = '{\n  "checks": ["a", "b", "c"]\n}\n';
    expect(edit(text, "/checks/1 = remove")).toBe('{\n  "checks": ["a", "c"]\n}\n');
  });

  test("several edits apply in order and an object with a long value spreads over lines", () => {
    const after = edit(
      FILE,
      '/kinds/plan = {"queue": "pi", "brief": "plan.md", "changes": false, "commit": "server", "then": "approve"}',
      '/kinds/code/then = "check"',
    );
    expect(after).toContain('    "plan": {\n      "queue": "pi",\n');
    expect(JSON.parse(after).kinds.plan.then).toBe("approve");
    expect(after.startsWith(FILE.slice(0, FILE.indexOf('"check": { "run"')))).toBe(true);
  });

  test("a compact file stays compact", () => {
    const compact = '{"a":1,"b":{"c":2}}';
    expect(edit(compact, "/b/c = 3")).toBe('{"a":1,"b":{"c":3}}');
    expect(edit(compact, "/d = 4")).toBe('{"a":1,"b":{"c":2}, "d": 4}');
  });

  test("keys with a slash or a tilde use ~1 and ~0, and a string with quotes survives", () => {
    const text = '{\n  "a/b": "x \\" y"\n}\n';
    expect(edit(text, "/a~1b = 1")).toBe('{\n  "a/b": 1\n}\n');
    expect(JSON.parse(edit(text, '/n = "say \\"hi\\""')).n).toBe('say "hi"');
  });

  test("a missing or empty file starts from an empty object", () => {
    const made = edit("", '/defaultQueue = "pi"');
    expect(JSON.parse(made)).toEqual({ defaultQueue: "pi" });
    expect(made.endsWith("\n")).toBe(true);
  });

  test("an edit with no place is refused", () => {
    expect(() => edit(FILE, "/remote/x = 1")).toThrow(SettingsEditError);
    expect(() => edit(FILE, "/checks/5 = 1")).toThrow(SettingsEditError);
    expect(() => edit(FILE, "/nothing = remove")).toThrow(SettingsEditError);
    expect(() => edit(FILE, "/checks/9 = remove")).toThrow(SettingsEditError);
    expect(() => edit("{not json", "/a = 1")).toThrow(SettingsEditError);
    expect(() => edit("[1]", "/a = 1")).toThrow(SettingsEditError);
  });
});

describe("the changed lines", () => {
  test("a one-line edit is one line out and one line in", () => {
    const after = edit(FILE, '/kinds/code/then = "approve"');
    const lines = changedLines(FILE, after);
    expect(lines.removed).toEqual(['    "code": { "queue": "pi", "brief": "work.md", "then": "check" },']);
    expect(lines.added).toEqual(['    "code": { "queue": "pi", "brief": "work.md", "then": "approve" },']);
  });

  test("two edits far apart show only their own lines", () => {
    const after = edit(FILE, '/kinds/code/then = "approve"', "/queues/pi/places = 2");
    const lines = changedLines(FILE, after);
    expect(lines.removed).toHaveLength(2);
    expect(lines.added).toHaveLength(2);
  });

  test("every line outside the changed ones is the same text", () => {
    const after = edit(FILE, '/kinds/code/then = "approve"', '/checks/- = "x"');
    const { removed, added } = changedLines(FILE, after);
    const kept = FILE.split("\n").filter((line) => !removed.includes(line));
    const keptAfter = after.split("\n").filter((line) => !added.includes(line));
    expect(keptAfter).toEqual(kept);
  });
});
