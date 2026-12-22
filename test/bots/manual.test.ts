/** Searching and reading the pages of a manual, over a small one made here. */

import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { readManual, searchManual } from "../../src/bots/index.ts";
import { cleanupTempRoots, tempRootSync } from "../support.ts";

afterAll(cleanupTempRoots);

function manual(pages: Readonly<Record<string, string>>): string {
  const folder = tempRootSync("operad-manual-");
  for (const [name, text] of Object.entries(pages)) writeFileSync(join(folder, name), text);
  return folder;
}

test("a long page is read in parts of 200 lines, each saying where to go on", () => {
  const lines = Array.from({ length: 450 }, (_, at) => (at === 0 ? "# Long" : `line ${at + 1}`));
  const folder = manual({ "long.md": `${lines.join("\n")}\n` });
  expect(readManual("long.md", 1, folder)).toMatchObject({ title: "Long", from: 1, to: 200, lines: 450, next: 201 });
  expect(readManual("long", 201, folder)).toMatchObject({ page: "long.md", from: 201, to: 400, next: 401 });
  const last = readManual("long.md", 401, folder);
  expect(last).toMatchObject({ from: 401, to: 450 });
  expect(last.next).toBeUndefined();
  expect(last.text.split("\n")).toEqual(lines.slice(400));
  expect(() => readManual("long.md", 451, folder)).toThrow("long.md has lines 1 to 450");
});

test("a search gives the lines with the most of the words, at most four of a page and twenty in all", () => {
  const many = Object.fromEntries(Array.from({ length: 8 }, (_, at) => [`p${at}.md`, `# Page ${at}\n\n${"tea\n".repeat(9)}`]));
  const folder = manual({ ...many, "both.md": "# Drinks\n\ntea\ncoffee and Tea\n", "z.md": "# Tea and coffee\n\nneither\n" });
  const found = searchManual("tea", folder);
  expect(found).toHaveLength(20);
  expect(found.filter((hit) => hit.page === "p0.md").length).toBeLessThanOrEqual(4);
  expect(searchManual("TEA coffee", folder)).toEqual([
    { page: "z.md", title: "Tea and coffee", line: 1, text: "# Tea and coffee" },
    { page: "both.md", title: "Drinks", line: 4, text: "coffee and Tea" },
    { page: "both.md", title: "Drinks", line: 3, text: "tea" },
  ]);
});

test("the marks of the settings lists are not shown and not counted", () => {
  const folder = manual({ "a.md": "# A\n\n<!-- settings: a.json -->\n\n- `one`: tea\n\n<!-- /settings -->\n" });
  expect(readManual("a.md", 1, folder).text).toBe("# A\n\n- `one`: tea");
  expect(searchManual("tea", folder)[0]?.line).toBe(3);
});

test("the package of the server holds the manual, and the code in it reads that copy", () => {
  const root = resolve(import.meta.dir, "../..");
  const folder = tempRootSync("operad-package-");
  const run = (cmd: readonly string[], cwd: string): string => {
    const done = Bun.spawnSync({ cmd: [...cmd], cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    if (done.exitCode !== 0) throw new Error(done.stderr.toString());
    return done.stdout.toString();
  };
  run([process.execPath, "pm", "pack", "--ignore-scripts", "--gzip-level", "1", "--filename", join(folder, "server.tgz")], root);
  mkdirSync(join(folder, "out"));
  run(["tar", "-xzf", join(folder, "server.tgz"), "-C", join(folder, "out"), "package/docs/user", "package/src"], folder);
  const packed = join(folder, "out", "package");
  const pages = readdirSync(join(root, "docs/user")).sort();
  expect(readdirSync(join(packed, "docs/user")).sort()).toEqual(pages);
  for (const page of pages) expect([page, readFileSync(join(packed, "docs/user", page), "utf8") === readFileSync(join(root, "docs/user", page), "utf8")]).toEqual([page, true]);
  // A line only this copy has shows which one is read.
  writeFileSync(join(packed, "docs/user", "index.md"), "# Of the package\n");
  const title = run([process.execPath, "-e", `import { readManual } from ${JSON.stringify(join(packed, "src/bots/manual.ts"))}; console.log(readManual("index.md").title);`], folder);
  expect(title.trim()).toBe("Of the package");
  expect(readManual("index.md").title).not.toBe("Of the package");
});
