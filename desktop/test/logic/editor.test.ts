// Opening a task's folder in an editor: which button shows, what a press does and what is stored. Nothing here
// starts a program: the calls are stand-ins that record.
import { expect, test } from "bun:test";
import {
  EditorChoice,
  editorFrom,
  editorState,
  folderButton,
  folderToOpen,
  KNOWN_EDITORS,
  pressOf,
  type Editor,
  type EditorState,
  type FolderButton,
} from "../../src/logic/editor";
import { editorOf, withEditor } from "../../src/logic/settings";
import { setWordsLanguage, WORDS } from "../../src/logic/words";

const ZED: Editor = { id: "dev.zed.Zed", name: "Zed" };
const OWN: Editor = { id: "com.example.edit", name: "My Edit" };

test("the button is there only for an absolute folder the server named, on a Mac", () => {
  const rows: readonly (readonly [string | undefined, string, string | undefined])[] = [
    ["/p/.operad-worktrees/t1", "macos", "/p/.operad-worktrees/t1"],
    ["/p/a folder \"with\" 'quotes' $(x); &", "macos", "/p/a folder \"with\" 'quotes' $(x); &"],
    ["/-leading/-dash", "macos", "/-leading/-dash"],
    [undefined, "macos", undefined],
    ["", "macos", undefined],
    ["-a", "macos", undefined],
    ["--args", "macos", undefined],
    ["relative/path", "macos", undefined],
    ["https://example.com/", "macos", undefined],
    ["/p/t1", "linux", undefined],
    ["/p/t1", "windows", undefined],
  ];
  for (const [folder, platform, shown] of rows) expect([folder, platform, folderToOpen(folder, platform)]).toEqual([folder, platform, shown]);
});

test("the button opens a folder on this Mac, takes no press for one on another machine, and else is not there", () => {
  const open = { kind: "open", folder: "/p/t1" } as const;
  const elsewhere = { kind: "elsewhere" } as const;
  const none = { kind: "none" } as const;
  const rows: readonly (readonly [string | undefined, boolean | undefined, string, FolderButton])[] = [
    ["/p/t1", undefined, "macos", open],
    [undefined, true, "macos", elsewhere],
    [undefined, false, "macos", none],
    [undefined, undefined, "macos", none],
    ["", undefined, "macos", none],
    [undefined, true, "linux", none],
    [undefined, true, "windows", none],
    ["/p/t1", undefined, "linux", none],
  ];
  for (const [folder, away, platform, button] of rows) expect([folder, away, platform, folderButton(folder, away, platform)]).toEqual([folder, away, platform, button]);
});

test("a press with no editor opens Settings; with one, `open` gets the folder as one argument of a list", () => {
  expect(pressOf(undefined, "/p/t1")).toEqual({ kind: "settings" });
  for (const folder of ["/p/t1", "/p/with space/and \"quotes\"", "/p/-dash", "/p/$(rm -rf x)"]) {
    expect(pressOf(ZED, folder)).toEqual({ kind: "open", program: "/usr/bin/open", args: ["-b", "dev.zed.Zed", folder] });
  }
});

test("the list is the known editors found, then the chosen other app; a removed one counts as none chosen", () => {
  const [code, cursor, zed, xcode] = KNOWN_EDITORS;
  const rows: readonly (readonly [Editor | undefined, readonly string[], Editor | undefined, readonly (Editor | undefined)[]])[] = [
    [undefined, [], undefined, []],
    [undefined, ["com.apple.dt.Xcode", "com.microsoft.VSCode"], undefined, [code, xcode]],
    [ZED, ["dev.zed.Zed", "com.todesktop.230313mzl4w4u92"], ZED, [cursor, zed]],
    [ZED, ["com.apple.dt.Xcode"], undefined, [xcode]],
    [OWN, ["com.example.edit", "dev.zed.Zed"], OWN, [zed, OWN]],
    [OWN, ["dev.zed.Zed"], undefined, [zed]],
  ];
  for (const [saved, installed, chosen, listed] of rows) {
    expect(editorState(saved, installed)).toEqual({ chosen, listed: listed as readonly Editor[] });
  }
});

test("desktop.json holds the editor by identifier and name, keeps the other keys, and a broken value is none", () => {
  const text = withEditor('{"address":"http://10.0.0.5:8766","scale":110}', OWN);
  expect(JSON.parse(text)).toEqual({ address: "http://10.0.0.5:8766", scale: 110, editor: { id: "com.example.edit", name: "My Edit" } });
  expect(editorOf(text)).toEqual(OWN);
  const rows: readonly (readonly [unknown, Editor | undefined])[] = [
    [undefined, undefined],
    ["dev.zed.Zed", undefined],
    [null, undefined],
    [{}, undefined],
    [{ id: 3 }, undefined],
    [{ id: "" }, undefined],
    [{ id: "-a" }, undefined],
    [{ id: "a b" }, undefined],
    [{ id: "dev.zed.Zed" }, { id: "dev.zed.Zed", name: "dev.zed.Zed" }],
    [{ id: "dev.zed.Zed", name: "Zed\u202e\n" }, ZED],
  ];
  for (const [value, editor] of rows) expect([value, editorFrom(value)]).toEqual([value, editor]);
});

function world(start: { saved?: Editor; installed: readonly string[]; panel?: readonly string[]; out?: { code: number | null; stderr: string } | Error }) {
  const stored: Editor[] = [];
  const ran: string[][] = [];
  const asked: string[][] = [];
  const shown: EditorState[] = [];
  let saved = start.saved;
  let installed = start.installed;
  const choice = new EditorChoice(
    {
      installed: (ids) => {
        asked.push(ids);
        return Promise.resolve(installed.filter((id) => ids.includes(id)));
      },
      choose: () => Promise.resolve(start.panel ?? []),
      read: () => Promise.resolve(saved),
      write: (editor) => {
        saved = editor;
        stored.push(editor);
        return Promise.resolve();
      },
      run: (program, args) => {
        ran.push([program, ...args]);
        const out = start.out ?? { code: 0, stderr: "" };
        return out instanceof Error ? Promise.reject(out) : Promise.resolve(out);
      },
    },
    (state) => shown.push(state),
  );
  return {
    choice,
    stored,
    ran,
    asked,
    shown,
    remove: (id: string): void => void (installed = installed.filter((one) => one !== id)),
  };
}

test("a choice is stored; \"Other app…\" stores what the panel gives, and nothing when it gives none", async () => {
  const picked = world({ installed: ["dev.zed.Zed"] });
  await picked.choice.pick(ZED);
  expect(picked.stored).toEqual([ZED]);
  expect(picked.shown.at(-1)?.chosen).toEqual(ZED);

  const other = world({ installed: ["com.example.edit"], panel: ["com.example.edit", "My Edit"] });
  await other.choice.other();
  expect(other.stored).toEqual([OWN]);
  expect(other.shown.at(-1)).toEqual({ chosen: OWN, listed: [OWN] });
  // The system is asked about the chosen app too, not only the known ones.
  expect(other.asked.at(-1)).toContain("com.example.edit");

  const cancelled = world({ installed: [], panel: [] });
  await cancelled.choice.other();
  expect(cancelled.stored).toEqual([]);
});

test("a press: none chosen or the chosen one removed since opens Settings and runs nothing", async () => {
  const none = world({ installed: ["dev.zed.Zed"] });
  expect(await none.choice.open("/p/t1")).toEqual({ kind: "settings" });
  expect(none.ran).toEqual([]);

  const gone = world({ saved: OWN, installed: ["com.example.edit"] });
  expect(await gone.choice.open("/p/t1")).toEqual({ kind: "opened" });
  gone.remove("com.example.edit");
  expect(await gone.choice.open("/p/t1")).toEqual({ kind: "settings" });
  expect(gone.ran).toEqual([["/usr/bin/open", "-b", "com.example.edit", "/p/t1"]]);
});

test("a press that fails gives a line: what `open` says, else that it failed", async () => {
  setWordsLanguage("en");
  const rows: readonly (readonly [{ code: number | null; stderr: string } | Error, string])[] = [
    [{ code: 1, stderr: "The file /p/t1 does not exist.\nsecond line\n" }, "The file /p/t1 does not exist."],
    [{ code: 1, stderr: "" }, WORDS.failed],
    [{ code: null, stderr: "" }, WORDS.failed],
    [new Error("spawn ENOENT"), "spawn ENOENT"],
  ];
  for (const [out, line] of rows) {
    const failing = world({ saved: ZED, installed: ["dev.zed.Zed"], out });
    expect(await failing.choice.open("/p/t1")).toEqual({ kind: "failed", line });
  }
});

test("a read that finds what is shown already shows nothing again: the rows under a press stay", async () => {
  const w = world({ saved: ZED, installed: [ZED.id] });
  await w.choice.read();
  await w.choice.read();
  expect(w.shown).toEqual([{ chosen: ZED, listed: [ZED] }]);
  await w.choice.pick(OWN);
  expect(w.shown.length).toBe(2);
});
