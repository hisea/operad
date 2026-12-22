import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { MANUAL_INDEX, MANUAL_PAGES, manualGroups, manualNote, manualPage, searchManual, type ManualPage } from "../../src/logic/manual";

const ROOT = new URL("../../../", import.meta.url).pathname;

const page = (path: string, title: string, text = ""): ManualPage => ({ path, title, text: `# ${title}\n\n${text}` });

const SMALL: readonly ManualPage[] = [
  page("index.md", "Home", "Hello.\n\n## Start\n\n- [One](one.md): the first.\n\n## Empty\n\n## More\n\n- [Two](two.md)\n- [Away](https://example.test)"),
  page("one.md", "One", "- Press **Tea** in [Two](two.md) to brew `strong` tea."),
  page("two.md", "Two of tea", `The kettle.\n\n${"word ".repeat(30)}and then the whistle of the kettle`),
];

describe("the manual the app carries", () => {
  test("is every page of docs/user, with its text", () => {
    const names = readdirSync(`${ROOT}docs/user`).filter((name) => name.endsWith(".md")).sort();
    expect(MANUAL_PAGES.map((one) => one.path).sort()).toEqual(names);
    const checked = Bun.spawnSync([process.execPath, "scripts/manual.ts"], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
    expect(checked.stderr.toString()).toBe("");
    expect(checked.exitCode).toBe(0);
    const chosen = readFileSync(`${ROOT}docs/user/bots.md`, "utf8").trimEnd();
    expect(manualPage("bots.md")?.text).toBe(chosen);
  });

  test("starts with the index, and every page is in one group of it", () => {
    const groups = manualGroups();
    expect(groups[0]).toMatchObject({ title: "", pages: [{ path: MANUAL_INDEX }] });
    const listed = groups.flatMap((group) => group.pages.map((one) => one.path));
    expect([...listed].sort()).toEqual(MANUAL_PAGES.map((one) => one.path).sort());
    expect(groups.slice(1).every((group) => group.title !== "")).toBe(true);
  });
});

describe("the groups", () => {
  test("are the index's headings with the pages they link, in its order; one with no page is left out", () => {
    expect(manualGroups(SMALL).map((group) => [group.title, group.pages.map((one) => one.path)])).toEqual([
      ["", ["index.md"]],
      ["Start", ["one.md"]],
      ["More", ["two.md"]],
    ]);
  });
});

describe("the search", () => {
  test("finds the pages with every word, one with them in its title first, and shows a line as it is read", () => {
    const found = searchManual("TEA", SMALL);
    expect(found.map((hit) => hit.page.path)).toEqual(["two.md", "one.md"]);
    expect(found[1]?.snippet).toBe("Press Tea in Two to brew strong tea.");
    expect(searchManual("tea whistle", SMALL).map((hit) => hit.page.path)).toEqual(["two.md"]);
    expect(searchManual("whistle nothing", SMALL)).toEqual([]);
    expect(searchManual("   ", SMALL)).toEqual([]);
  });

  test("shows a long line from near the word found", () => {
    const snippet = searchManual("whistle", SMALL)[0]?.snippet ?? "";
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.indexOf("whistle")).toBeLessThan(70);
    expect(snippet.endsWith("the whistle of the kettle")).toBe(true);
  });

  test("finds every setting of the app by its name", () => {
    expect(searchManual("askedService").map((hit) => hit.page.path)).toContain("settings-desktop.md");
  });
});

test("a page is read as a note whose links are the manual's pages", () => {
  const one = SMALL[1];
  if (one === undefined) throw new Error("no page");
  const note = manualNote(one, SMALL);
  expect(note).toMatchObject({ path: "one.md", title: "One", tags: [], linkedFrom: [] });
  expect(note.links).toContainEqual({ target: "two.md", kind: "markdown", path: "two.md" });
});
