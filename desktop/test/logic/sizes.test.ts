// The app keeps to the two size tables of the design system
// (design/system/README.md, "Sizes come from two short tables"; tokens.json).
// A value outside them fails here, naming the file, the line, the value and the
// nearest table value. The only ways past are the lists in ../sizes-allowed.ts.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { findSizes, judge, message, readTables } from "../sizes";
import { EXCEPTIONS, PENDING } from "../sizes-allowed";

const DESKTOP = join(import.meta.dir, "..", "..");
const tables = readTables(join(DESKTOP, "design", "system", "tokens.json"));

/** The app's sources under `dir`: not the tests, which assert values and draw nothing, nor what a tool wrote there (hidden folders such as `.nsh`, installed packages, declaration files). */
const appSources = (dir: string = join(DESKTOP, "app")): string[] =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f) && !/\.(?:test\.tsx?|d\.ts)$/.test(f) && !f.split("/").some((part) => part.startsWith(".") || part === "node_modules"))
    .sort();

const check = (source: string): string[] => findSizes(tables, "app/x.tsx", source).map(message);

test("the app's paddings, gaps, margins and font sizes are in the tables", () => {
  const sources = appSources();
  expect(sources).toContain("ui.tsx");
  const findings = sources.flatMap((f) => findSizes(tables, `app/${f}`, readFileSync(join(DESKTOP, "app", f), "utf8"), join(DESKTOP, "app", f)));
  expect(judge(findings, [...EXCEPTIONS, ...PENDING])).toEqual([]);
});

describe("the check", () => {
  test("reads the tables from tokens.json", () => {
    expect(tables.spacing).toEqual([0, 2, 4, 6, 8, 10, 12, 16, 20, 24, 32]);
    expect(tables.font).toEqual([12, 13, 14, 15, 16, 26]);
    expect(tables.paper).toEqual([17, 18, 27]);
  });

  test("passes table values, in every way the app writes them", () => {
    const source = `
      const side = edge ? scaled(TOOLBAR, percent()) : undefined;
      const TOOLBAR = 32;
      const COLUMNS = { gap: 8 } as const;
      <View
        class={\`px-3 gap-0.5 m-auto hover:p-4 w-[13px] top-[7px] gap-[calc(var(--u)*12)] mt-(--space-16) text-sm text-mid text-(length:--fs-ui-13) text-(length:--size-title)\`}
        style={{ paddingLeft: side, paddingRight: side, gap: COLUMNS.gap, marginTop: "24px", fontSize: 13, width: 317 }}
      />;
    `;
    expect(check(source)).toEqual([]);
  });

  test("fails a value outside the table, with the file, line, value and nearest", () => {
    expect(check(`const a = 1;\nconst b = "flex p-[13px] px-3.5";`)).toEqual([
      "app/x.tsx:2  p-[13px]  is not in the spacing table; nearest is 12",
      "app/x.tsx:2  px-3.5  is not in the spacing table; nearest is 12 or 16",
    ]);
    expect(check(`<View class={on ? "gap-[22px]" : "mt-[calc(var(--u)*26)]"} style={{ rowGap: 3, margin: -10 }} />;`)).toEqual([
      "app/x.tsx:1  gap-[22px]  is not in the spacing table; nearest is 20 or 24",
      "app/x.tsx:1  mt-[calc(var(--u)*26)]  is not in the spacing table; nearest is 24",
      "app/x.tsx:1  rowGap: 3  is not in the spacing table; nearest is 2 or 4",
      "app/x.tsx:1  margin: -10  is a negative margin, allowed only as a listed exception; nearest table value of its length is 10",
    ]);
  });

  test("fails a font size outside the type table, a half pixel and a paper size", () => {
    expect(check(`<Text class="text-[12.5px] text-lg text-(length:--fs-ui-11)" fontSize={17} />;`)).toEqual([
      "app/x.tsx:1  text-[12.5px]  is a half pixel; nearest in the type table is 12 or 13",
      "app/x.tsx:1  text-lg  is only for the paper reading styles (use their tokens); nearest in the type table is 16",
      "app/x.tsx:1  text-(length:--fs-ui-11)  is not in the type table; nearest is 12",
      "app/x.tsx:1  fontSize: 17  is only for the paper reading styles (use their tokens); nearest in the type table is 16",
    ]);
  });

  test("fails what it cannot read", () => {
    expect(check("const c = `gap-[calc(var(--u)*${n})]`;\n<View style={{ padding: room() }} />;")).toEqual([
      "app/x.tsx:1  gap-[calc(var(--u)*  cannot be read as a number, so it cannot be checked",
      "app/x.tsx:2  padding: room()  cannot be read as a number, so it cannot be checked",
    ]);
  });

  test("fails a class a template builds, which cannot be read", () => {
    const unreadable = "cannot be read as a number, so it cannot be checked";
    expect(check("const a = `flex p-${n}`;")).toEqual([`app/x.tsx:1  p-  ${unreadable}`]);
    expect(check("const a = `text-[${n}px]`;")).toEqual([`app/x.tsx:1  text-[  ${unreadable}`]);
    expect(check("const a = `text-(length:--fs-ui-${n})`;")).toEqual([`app/x.tsx:1  text-(length:--fs-ui-  ${unreadable}`]);
    expect(check("const a = `${x} gap-1${n} ${y} hover:-mt-${n}`;")).toEqual([`app/x.tsx:1  gap-1  ${unreadable}`, `app/x.tsx:1  hover:-mt-  ${unreadable}`]);
    // A color, or a whole class before a `${…}`, is nothing to read.
    expect(check("const a = `text-${tone} p-2 ${extra} w-${n}`;")).toEqual([]);
  });

  test("reads the app's own sources, not what tools write beside them", () => {
    const dir = mkdtempSync(join(tmpdir(), "operad-sizes-"));
    try {
      for (const file of ["a.tsx", "sub/b.ts", "a.test.tsx", "types.d.ts", ".nsh/types/c.ts", "sub/.cache/d.tsx", "node_modules/e/f.ts"]) {
        mkdirSync(dirname(join(dir, file)), { recursive: true });
        writeFileSync(join(dir, file), "");
      }
      expect(appSources(dir)).toEqual(["a.tsx", "sub/b.ts"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("passes a listed exception, no more often than listed, and fails a stale one", () => {
    const listed = [{ file: "app/x.tsx", value: "-ml-2.5", count: 1, reason: "hangs a button" }];
    const once = findSizes(tables, "app/x.tsx", `const a = "-ml-2.5";`);
    expect(judge(once, listed)).toEqual([]);
    const twice = findSizes(tables, "app/x.tsx", `const a = "-ml-2.5";\nconst b = "-ml-2.5";`);
    expect(judge(twice, listed)).toEqual([
      expect.stringContaining("app/x.tsx:1  -ml-2.5"),
      expect.stringContaining("app/x.tsx:2  -ml-2.5"),
    ]);
    expect(judge([], listed)).toEqual(["app/x.tsx  -ml-2.5  is listed 1 times and found 0: update the list"]);
  });
});
