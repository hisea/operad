import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as real from "fs/promises";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { builtInThemes } from "../../src/logic/builtin-themes";
import { cleanLine, cleanName, isEntryName, THEME_FILE_MAX_BYTES } from "../../src/logic/untrusted";
import {
  choiceAfterRemoval,
  idFromFileName,
  importThemeFile,
  markedVsCode,
  readThemeFolder,
  removeThemeFile,
  type Fs,
} from "../../src/logic/themefiles";
import { loadThemes } from "../../src/logic/theme";
import { fileRows, notUsedLine } from "../../src/logic/settingspage";

const builtIns = builtInThemes();
const SEP = "/";

let root = "";
let themes = "";
/** The paths the folder's functions read, so a test can say what was not read. */
let reads: string[] = [];

const fs: Fs = {
  readFile: async (path, encoding) => {
    reads.push(path);
    return real.readFile(path, encoding);
  },
  writeFile: (path, text) => real.writeFile(path, text),
  readdir: (path) => real.readdir(path),
  lstat: (path) => real.lstat(path),
  stat: (path) => real.stat(path),
  unlink: (path) => real.unlink(path),
  mkdir: (path, options) => real.mkdir(path, options),
};

beforeEach(async () => {
  root = await real.mkdtemp(join(tmpdir(), "operad-themes-"));
  themes = join(root, "themes");
  reads = [];
});

afterEach(async () => {
  await real.rm(root, { recursive: true, force: true });
});

const DAWN = JSON.stringify({ $extensions: { "io.operad.desktop": { extends: "light", name: "Dawn" } }, color: { sheet: { $value: "#FFFDF8" } } });
const DAYLIGHT = `// small, light
{ "name": "Test Daylight", "type": "light",
  "colors": { "editor.background": "#FAF6EC", "editor.foreground": "#2A2A33", "descriptionForeground": "#9A9A9A", },
}`;
const names = (): string[] => (existsSync(themes) ? readdirSync(themes).sort() : []);
const picked = (name: string, text: string) => ({ name, size: new TextEncoder().encode(text).length, text });
const importing = (name: string, text: string) => importThemeFile(fs, themes, SEP, picked(name, text), builtIns);

describe("what a theme file may show", () => {
  test("a name loses control and invisible characters, is on one line and is capped", () => {
    expect(cleanName("Dawn\u202E\n\t Light\u200B")).toBe("Dawn Light");
    expect(cleanName("a".repeat(100))).toBe("a".repeat(40));
    expect(cleanName("\u0000\u0007")).toBe("");
    // The cap counts characters, not halves of a pair.
    expect(cleanName("😀".repeat(50))).toBe("😀".repeat(40));
    expect(cleanLine(`${"b".repeat(300)}`).length).toBe(160);
  });

  test("an entry name is one name of a folder", () => {
    for (const name of ["a.tokens", "a b.tokens", ".hidden"]) expect(isEntryName(name)).toBe(true);
    for (const name of ["", ".", "..", "a/b", "../a", "a\\b", "a\0b"]) expect(isEntryName(name)).toBe(false);
  });
});

describe("idFromFileName", () => {
  test("is lowercase letters, digits and single dashes from the name, without its extension", () => {
    expect(idFromFileName("Dusk Theme.tokens")).toBe("dusk-theme");
    expect(idFromFileName("GitHub_Dark (v2).JSON")).toBe("github-dark-v2");
    expect(idFromFileName("--nord--.tokens")).toBe("nord");
    expect(idFromFileName("café.json")).toBe("cafe");
    expect(idFromFileName("主题.json")).toBe("theme");
    expect(idFromFileName(".tokens")).toBe("theme");
    expect(idFromFileName("x".repeat(80) + ".json").length).toBe(48);
  });
});

describe("readThemeFolder", () => {
  test("reads the .tokens files, in order, and no other file", async () => {
    await real.mkdir(themes);
    writeFileSync(join(themes, "b.tokens"), DAWN);
    writeFileSync(join(themes, "a.tokens"), DAWN);
    writeFileSync(join(themes, "old.json"), "{}");
    writeFileSync(join(themes, "notes.txt"), "x");
    const read = await readThemeFolder(fs, themes, SEP);
    expect(read.names).toEqual(["a.tokens", "b.tokens"]);
    expect([...read.files.keys()]).toEqual(["a.tokens", "b.tokens"]);
    expect(read.skipped.size).toBe(0);
    expect(reads.map((path) => path.slice(themes.length + 1)).sort()).toEqual(["a.tokens", "b.tokens"]);
  });

  test("a file over the limit is not read and is skipped with its reason; one that cannot be read is skipped too", async () => {
    await real.mkdir(themes);
    writeFileSync(join(themes, "big.tokens"), "x".repeat(THEME_FILE_MAX_BYTES + 1));
    writeFileSync(join(themes, "edge.tokens"), " ".repeat(THEME_FILE_MAX_BYTES - DAWN.length) + DAWN);
    await real.mkdir(join(themes, "folder.tokens"));
    const read = await readThemeFolder(fs, themes, SEP);
    expect(read.skipped.get("big.tokens")).toBe("");
    expect(read.skipped.get("folder.tokens")).toBe("");
    expect(read.files.has("edge.tokens")).toBe(true);
    expect(reads.some((path) => path.endsWith("big.tokens"))).toBe(false);
    const set = loadThemes(builtIns, read.files, read.skipped);
    expect(set.refused).toContain("big.tokens: ");
    expect(set.themes.has("big")).toBe(false);
  });

  test("a missing folder holds nothing, and a converted VS Code theme is told by its mark", async () => {
    expect((await readThemeFolder(fs, join(root, "nowhere"), SEP)).names).toEqual([]);
    expect(markedVsCode(DAWN)).toBe(false);
    expect(markedVsCode("{nope")).toBe(false);
    expect(markedVsCode(JSON.stringify({ $description: "Converted from a VS Code theme" }))).toBe(true);
  });
});

describe("importThemeFile", () => {
  test("a .tokens file is copied in as it is, under a lowercase id from its name", async () => {
    const result = await importing("Dusk Theme.tokens", DAWN);
    expect(result).toEqual({ ok: true, id: "dusk-theme", file: "dusk-theme.tokens" });
    expect(readFileSync(join(themes, "dusk-theme.tokens"), "utf8")).toBe(DAWN);
    expect(names()).toEqual(["dusk-theme.tokens"]);
  });

  test("it never overwrites a file: a taken name, in any case, gets a number", async () => {
    await real.mkdir(themes);
    writeFileSync(join(themes, "dusk.tokens"), "kept");
    writeFileSync(join(themes, "dusk-2.tokens"), "kept too");
    const result = await importing("Dusk.tokens", DAWN);
    expect(result).toMatchObject({ ok: true, id: "dusk-3" });
    expect(readFileSync(join(themes, "dusk.tokens"), "utf8")).toBe("kept");
    expect(readFileSync(join(themes, "dusk-2.tokens"), "utf8")).toBe("kept too");
    // A file whose name differs only in case from the one wanted is taken as well.
    writeFileSync(join(themes, "Nord.tokens"), "kept");
    expect(await importing("nord.tokens", DAWN)).toMatchObject({ ok: true, id: "nord-2" });
    expect(readFileSync(join(themes, "Nord.tokens"), "utf8")).toBe("kept");
  });

  test("it never takes a built-in theme's id", async () => {
    for (const [name, id] of [["light.tokens", "light-2"], ["Dark.tokens", "dark-2"], ["paper-dark.json", "paper-dark-2"], ["Paper.TOKENS", "paper-2"]] as const) {
      const result = await importing(name, name.toLowerCase().endsWith(".json") ? DAYLIGHT : DAWN);
      expect(result).toMatchObject({ ok: true, id });
    }
    expect(names()).toEqual(["dark-2.tokens", "light-2.tokens", "paper-2.tokens", "paper-dark-2.tokens"]);
  });

  test("a link in the folder with the name wanted is a taken name, and is not followed", async () => {
    await real.mkdir(themes);
    writeFileSync(join(root, "elsewhere.txt"), "outside");
    await real.symlink(join(root, "elsewhere.txt"), join(themes, "dusk.tokens"));
    expect(await importing("dusk.tokens", DAWN)).toMatchObject({ ok: true, id: "dusk-2" });
    expect(readFileSync(join(root, "elsewhere.txt"), "utf8")).toBe("outside");
    expect(reads).toEqual([]);
  });

  test("a refused file writes nothing, not even the folder, and shows the loader's line", async () => {
    const weak = JSON.stringify({ $extensions: { "io.operad.desktop": { extends: "light" } }, color: { weak: { $value: "#A0A0A8" } } });
    expect(await importing("weak.tokens", weak)).toEqual({ ok: false, name: "weak.tokens", line: "weak.tokens: weak on ground is 2.10:1, below 4.5:1" });
    expect(await importing("broken.tokens", "{nope")).toMatchObject({ ok: false, line: "broken.tokens: it is not JSON" });
    expect(await importing("odd.tokens", JSON.stringify({ mystery: {} }))).toMatchObject({ ok: false, line: "odd.tokens: mystery is not a group of the theme" });
    expect(await importing("notes.txt", "hello")).toMatchObject({ ok: false, line: "notes-txt.tokens:" });
    expect(await importing("x.json", "{nope")).toMatchObject({ ok: false, line: "x.tokens: it is not JSON" });
    expect(await importing("x.json", "[1]")).toMatchObject({ ok: false, line: "x.tokens: it is not a JSON object" });
    expect(existsSync(themes)).toBe(false);
  });

  test("a file larger than the limit is refused whatever it holds, and one with no text is refused as unreadable", async () => {
    expect(await importThemeFile(fs, themes, SEP, { name: "big.tokens", size: THEME_FILE_MAX_BYTES + 1, text: undefined }, builtIns)).toMatchObject({
      ok: false,
      line: "big.tokens:",
    });
    expect(await importThemeFile(fs, themes, SEP, { name: "big.tokens", size: THEME_FILE_MAX_BYTES + 1, text: DAWN }, builtIns)).toMatchObject({ ok: false });
    expect(await importThemeFile(fs, themes, SEP, { name: "a.tokens", size: 10, text: undefined }, builtIns)).toMatchObject({ ok: false, line: "a.tokens:" });
    const edge = " ".repeat(THEME_FILE_MAX_BYTES - DAWN.length) + DAWN;
    expect(await importThemeFile(fs, themes, SEP, picked("edge.tokens", edge), builtIns)).toMatchObject({ ok: true });
  });

  test("a name that leaves the folder is refused and nothing is written", async () => {
    for (const name of ["../escape.tokens", "a/b.tokens", "..\\escape.tokens", "sub/../x.json", "a\0b.tokens", ".."]) {
      expect(await importing(name, DAWN)).toMatchObject({ ok: false });
    }
    expect(await importing("../escape.tokens", DAWN)).toMatchObject({ name: "../escape.tokens", line: "escape.tokens:" });
    expect(existsSync(join(root, "escape.tokens"))).toBe(false);
    expect(existsSync(themes)).toBe(false);
  });

  test("a VS Code theme is written in the app's format, the loader accepts it, and the same file would be listed as a VS Code theme", async () => {
    const result = await importing("Test Daylight.json", DAYLIGHT);
    expect(result).toEqual({ ok: true, id: "test-daylight", file: "test-daylight.tokens" });
    const read = await readThemeFolder(fs, themes, SEP);
    expect(read.fromVsCode.has("test-daylight.tokens")).toBe(true);
    const set = loadThemes(builtIns, read.files, read.skipped);
    expect(set.refused).toEqual([]);
    expect(set.themes.get("test-daylight")?.name).toBe("Test Daylight");
    expect(set.themes.get("test-daylight")?.color.sheet).toBe("#faf6ec");
    expect(fileRows(read, set)).toEqual([{ file: "test-daylight.tokens", shown: "test-daylight.tokens", name: "Test Daylight", vsCode: true }]);
  });

  test("a VS Code theme's include and every path in it are not followed: nothing but the folder is read", async () => {
    const secret = join(root, "secret.json");
    writeFileSync(secret, JSON.stringify({ colors: { "editor.background": "#010203" } }));
    const text = JSON.stringify({
      type: "light",
      include: secret,
      name: "Fixed short",
      colors: { "editor.background": "#FAF6EC", "editor.foreground": "#2A2A33", "sideBar.background": "../secret.json" },
      tokenColors: secret,
    });
    expect(await importing("p.json", text)).toMatchObject({ ok: true });
    expect(reads).toEqual([]);
    const written = readFileSync(join(themes, "p.tokens"), "utf8");
    expect(written).toContain('"name": "Fixed short"');
    // The included file's colour never reaches the converted theme.
    expect(written).not.toContain("#010203");
    expect(written).not.toContain("secret");
  });

  test("a VS Code theme that cannot pass on its own grounds is refused with the loader's line and writes nothing", async () => {
    const clash = JSON.stringify({ type: "dark", colors: { "editor.background": "#808080", "sideBar.background": "#000000", "list.hoverBackground": "#FFFFFF" } });
    const result = await importing("clash.json", clash);
    expect(result).toMatchObject({ ok: false });
    expect(result.ok ? "" : result.line).toMatch(/^clash\.tokens: \w+ on \w+ is \d+\.\d+:1, below \d(\.\d)?:1$/);
    expect(existsSync(themes)).toBe(false);
  });

  test("the name the file gives is cleaned and capped in the theme the person sees, whatever format it came in", async () => {
    const named = JSON.stringify({ $extensions: { "io.operad.desktop": { extends: "light", name: `Evil\u202E\n${"z".repeat(100)}` } }, color: { sheet: { $value: "#FFFDF8" } } });
    await importing("evil.tokens", named);
    const read = await readThemeFolder(fs, themes, SEP);
    const set = loadThemes(builtIns, read.files, read.skipped);
    expect(set.themes.get("evil")?.name).toBe(`Evil ${"z".repeat(35)}`);
    // The file's text still holds the name as it came; the text on screen is the cleaned one.
    expect(readFileSync(join(themes, "evil.tokens"), "utf8")).toBe(named);
  });
});

describe("removeThemeFile", () => {
  test("deletes that file and no other", async () => {
    await real.mkdir(themes);
    for (const name of ["a.tokens", "b.tokens", "c.json"]) writeFileSync(join(themes, name), DAWN);
    expect(await removeThemeFile(fs, themes, SEP, "a.tokens")).toEqual({ ok: true, value: "a" });
    expect(names()).toEqual(["b.tokens", "c.json"]);
  });

  test("refuses a name that is not one .tokens entry of the folder, and deletes nothing", async () => {
    await real.mkdir(themes);
    writeFileSync(join(themes, "a.tokens"), DAWN);
    writeFileSync(join(root, "outside.tokens"), "outside");
    writeFileSync(join(themes, "c.json"), DAWN);
    for (const name of ["../outside.tokens", "..", ".", "", "a/../../outside.tokens", "..\\outside.tokens", ".tokens", "c.json", "a.tokens\0"]) {
      expect((await removeThemeFile(fs, themes, SEP, name)).ok).toBe(false);
    }
    expect(readFileSync(join(root, "outside.tokens"), "utf8")).toBe("outside");
    expect(names()).toEqual(["a.tokens", "c.json"]);
  });

  test("refuses a link, even one to a file in the folder, and leaves both the link and its target", async () => {
    await real.mkdir(themes);
    writeFileSync(join(root, "outside.txt"), "outside");
    await real.symlink(join(root, "outside.txt"), join(themes, "out.tokens"));
    writeFileSync(join(themes, "real.tokens"), DAWN);
    await real.symlink(join(themes, "real.tokens"), join(themes, "inner.tokens"));
    await real.symlink(join(root, "nowhere.txt"), join(themes, "dangling.tokens"));
    for (const name of ["out.tokens", "inner.tokens", "dangling.tokens"]) {
      expect(await removeThemeFile(fs, themes, SEP, name)).toEqual({ ok: false, reason: "" });
    }
    expect(readFileSync(join(root, "outside.txt"), "utf8")).toBe("outside");
    expect(names()).toEqual(["dangling.tokens", "inner.tokens", "out.tokens", "real.tokens"]);
  });

  test("refuses a folder named like a theme file and a file that is not there", async () => {
    await real.mkdir(join(themes, "dir.tokens"), { recursive: true });
    expect(await removeThemeFile(fs, themes, SEP, "dir.tokens")).toEqual({ ok: false, reason: "" });
    expect(await removeThemeFile(fs, themes, SEP, "gone.tokens")).toEqual({ ok: false, reason: "" });
    expect(names()).toEqual(["dir.tokens"]);
  });
});

describe("choiceAfterRemoval", () => {
  test("an appearance that had the removed theme goes back to the built-in theme for it", () => {
    expect(choiceAfterRemoval({ light: "dawn", dark: "dawn" }, "dawn")).toEqual({ light: "light", dark: "dark" });
    expect(choiceAfterRemoval({ light: "dawn", dark: "paper-dark" }, "dawn")).toEqual({ light: "light", dark: "paper-dark" });
    expect(choiceAfterRemoval({ light: "paper", dark: "dawn" }, "dawn")).toEqual({ light: "paper", dark: "dark" });
    expect(choiceAfterRemoval({ light: "paper", dark: "dark" }, "dawn")).toEqual({ light: "paper", dark: "dark" });
  });

  test("a built-in theme stays in use when its own file of the same name is removed", () => {
    const choice = { light: "light", dark: "light" };
    expect(choiceAfterRemoval(choice, "light")).toBe(choice);
  });
});

describe("the rows of the Theme files list", () => {
  test("a used file shows its theme's name, a refused one its line without the file's name, and a name from a file is cleaned", () => {
    const read = {
      names: ["a.tokens", "dim.tokens", "big.tokens", "e\u202Evil\u0007.tokens"],
      fromVsCode: new Set(["a.tokens"]),
    };
    const files = new Map([
      ["a.tokens", JSON.stringify({ $extensions: { "io.operad.desktop": { extends: "light", name: "Alpha" } }, color: { sheet: { $value: "#FFFDF8" } } })],
      ["dim.tokens", JSON.stringify({ $extensions: { "io.operad.desktop": { extends: "light" } }, color: { weak: { $value: "#A0A0A8" } } })],
      ["e\u202Evil\u0007.tokens", "{nope"],
    ]);
    const set = loadThemes(builtIns, files, new Map([["big.tokens", ""]]));
    const rows = fileRows(read, set);
    expect(rows[0]).toEqual({ file: "a.tokens", shown: "a.tokens", name: "Alpha", vsCode: true });
    expect(rows[1]).toEqual({ file: "dim.tokens", shown: "dim.tokens", name: "dim", vsCode: false, problem: "weak on ground is 2.10:1, below 4.5:1" });
    expect(rows[2]).toMatchObject({ file: "big.tokens", problem: "" });
    expect(rows[3]).toEqual({
      file: "e\u202Evil\u0007.tokens",
      shown: "evil .tokens",
      name: "evil",
      vsCode: false,
      problem: String.raw`the name "evil\u0007" is not lowercase letters, digits and dashes`,
    });
  });

  test("a file whose name is only characters that are removed never shows the raw name, and shows its file name once", () => {
    const stems = ["\u202E", "\u0007", "\u200B\u202E"];
    const read = { names: stems.map((stem) => `${stem}.tokens`), fromVsCode: new Set<string>() };
    const set = loadThemes(builtIns, new Map(stems.map((stem) => [`${stem}.tokens`, "{nope"])));
    for (const row of fileRows(read, set)) {
      // Named by what is shown of the file, so the row and its Remove button are not nameless.
      expect(row.name).toBe(".tokens");
      expect(row.shown).toBe(".tokens");
      expect(/[\u202E\u0007\u200B]/.test(`${row.name}${row.shown}${row.problem ?? ""}`)).toBe(false);
    }
    // A file the loader did not list as refused (not in the set at all) is the same.
    for (const row of fileRows(read, { themes: new Map(), refused: [] })) expect(row.name).toBe(".tokens");
  });

  test("a refusal line that repeats the file's text is cleaned and capped before it is shown", () => {
    const line = `x.tokens: color.ink: "${"\u202E".repeat(5)}${"y".repeat(300)}\u0007" is not a color`;
    const shown = notUsedLine(line);
    expect(shown.startsWith("Not used: color.ink:")).toBe(true);
    expect(/[\u202E\u0007]/.test(shown)).toBe(false);
    expect(shown.length).toBe("Not used: ".length + 160);
  });
});
