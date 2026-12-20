// The `themes` folder of the settings folder: reading its theme files, adding
// one the person picked (a `.tokens` file or a VS Code theme) and removing
// one. A file the person picked is untrusted: it is limited in size, checked
// by the same loader as a file already in the folder before anything is
// written, never overwrites a file or takes a built-in theme's id, and puts
// nothing on screen but its name, cleaned. The folder is reached through the
// small `Fs` port, which the app gives nsh's `fs/promises` and the tests a
// real folder.
import { BUILT_IN_IDS, loadThemes, THEME_FILE_SUFFIX, type Checked, type ThemeChoice, type ThemeFile } from "./theme";
import { cleanLine, cleanName, isEntryName, THEME_FILE_MAX_BYTES } from "./untrusted";
import { convertVsCodeTheme, parseJsonc, VSCODE_MARK } from "./vscodetheme";
import { THEME_REFUSAL_WORDS } from "./words";

/** The part of `fs/promises` the folder needs. */
export interface Fs {
  readFile(path: string, encoding: "utf8"): Promise<string>;
  writeFile(path: string, text: string): Promise<void>;
  readdir(path: string): Promise<string[]>;
  // What the entry is, by its `mode` (the file-type bits of a stat): nsh answers a stat with plain numbers beside its methods.
  lstat(path: string): Promise<{ readonly mode: number }>;
  stat(path: string): Promise<{ readonly size: number }>;
  unlink(path: string): Promise<void>;
  mkdir(path: string, options: { recursive: true }): Promise<unknown>;
}

/** What is in the folder: each `.tokens` file's text, the files not read with their reason, and every name. */
export interface FolderRead {
  readonly files: Map<string, string>;
  readonly skipped: Map<string, string>;
  /** The names of the `.tokens` files, in order, read or not. */
  readonly names: readonly string[];
  /** The files that came from a VS Code theme (they carry its mark). */
  readonly fromVsCode: ReadonlySet<string>;
}

const kib = THEME_FILE_MAX_BYTES / 1024;
// The file-type bits of a `mode`, and the value of a plain file (a link, a folder or anything else differs).
const FILE_TYPE = 0o170000;
const PLAIN_FILE = 0o100000;

/**
 * Reads the `.tokens` files of `folder`. A file larger than the limit is not
 * read at all; one that cannot be read is skipped with its reason. A missing
 * folder holds nothing.
 */
export async function readThemeFolder(fs: Fs, folder: string, separator: string): Promise<FolderRead> {
  const files = new Map<string, string>();
  const skipped = new Map<string, string>();
  const fromVsCode = new Set<string>();
  let listed: readonly string[] = [];
  try {
    listed = await fs.readdir(folder);
  } catch {
    listed = [];
  }
  const names = listed.filter((name) => name.endsWith(THEME_FILE_SUFFIX) && isEntryName(name)).sort((a, b) => a.localeCompare(b));
  for (const name of names) {
    const path = `${folder}${separator}${name}`;
    try {
      if ((await fs.stat(path)).size > THEME_FILE_MAX_BYTES) {
        skipped.set(name, THEME_REFUSAL_WORDS.tooLarge(kib));
        continue;
      }
      const text = await fs.readFile(path, "utf8");
      files.set(name, text);
      if (markedVsCode(text)) fromVsCode.add(name);
    } catch {
      skipped.set(name, THEME_REFUSAL_WORDS.unreadable);
    }
  }
  return { files, skipped, names, fromVsCode };
}

/** Whether a theme file's text carries the mark of a converted VS Code theme. */
export function markedVsCode(text: string): boolean {
  try {
    const data: unknown = JSON.parse(text);
    return typeof data === "object" && data !== null && (data as Record<string, unknown>).$description === VSCODE_MARK;
  } catch {
    return false;
  }
}

/** The id a file name gives: lowercase letters and digits, runs of anything else one dash; `theme` when nothing is left. */
export function idFromFileName(name: string): string {
  const stem = name.replace(/\.(tokens|json)$/i, "");
  const id = stem
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return id === "" ? "theme" : id.slice(0, 48).replace(/-+$/g, "");
}

/** What the person picked: its name, its size and its text (none when it was too large to be read). */
export interface Picked {
  readonly name: string;
  readonly size: number;
  readonly text: string | undefined;
}

export type Imported =
  | { readonly ok: true; readonly id: string; readonly file: string }
  // `line` is `<file>: <reason>`, cleaned, as the loader words a refusal; `name` is the picked file's name, cleaned.
  | { readonly ok: false; readonly name: string; readonly line: string };

/**
 * Adds the picked file to `folder` as `<id>.tokens`. A `.tokens` file is
 * copied as it is and a `.json` file is read as a VS Code theme and written
 * in the app's format; each is checked by the loader first, and a refused
 * file writes nothing. The id is lowercase, from the file's name, with a
 * number when another file or a built-in theme has it.
 */
export async function importThemeFile(
  fs: Fs,
  folder: string,
  separator: string,
  picked: Picked,
  builtIns: ReadonlyMap<string, ThemeFile>,
): Promise<Imported> {
  const shown = cleanName(picked.name);
  const wanted = idFromFileName(picked.name);
  const refuse = (reason: string, id: string = wanted): Imported => ({ ok: false, name: shown, line: cleanLine(`${id}${THEME_FILE_SUFFIX}: ${reason}`) });
  if (!isEntryName(picked.name)) return refuse(THEME_REFUSAL_WORDS.leavesFolder);
  if (picked.size > THEME_FILE_MAX_BYTES) return refuse(THEME_REFUSAL_WORDS.tooLarge(kib));
  if (picked.text === undefined) return refuse(THEME_REFUSAL_WORDS.unreadable);
  const lower = picked.name.toLowerCase();
  const isTokens = lower.endsWith(THEME_FILE_SUFFIX);
  if (!isTokens && !lower.endsWith(".json")) return refuse(THEME_REFUSAL_WORDS.notThemeFile);

  let listed: readonly string[] = [];
  try {
    listed = await fs.readdir(folder);
  } catch {
    listed = [];
  }
  const taken = new Set(listed.map((name) => name.toLowerCase()));
  let id = wanted;
  for (let number = 2; builtIns.has(id) || taken.has(`${id}${THEME_FILE_SUFFIX}`); number += 1) id = `${wanted}-${number}`;

  let text = picked.text;
  if (!isTokens) {
    let data: unknown;
    try {
      data = parseJsonc(picked.text);
    } catch {
      return refuse(THEME_REFUSAL_WORDS.notJson, id);
    }
    const bases = loadThemes(builtIns, new Map()).themes;
    const converted = convertVsCodeTheme(data, id, bases);
    if (!converted.ok) return refuse(converted.reason, id);
    text = converted.value.text;
  }
  const checked = loadThemes(builtIns, new Map([[`${id}${THEME_FILE_SUFFIX}`, text]]));
  const line = checked.refused[0];
  if (line !== undefined) return { ok: false, name: shown, line: cleanLine(line) };

  const file = `${id}${THEME_FILE_SUFFIX}`;
  try {
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(`${folder}${separator}${file}`, text);
  } catch {
    return refuse(THEME_REFUSAL_WORDS.unreadable, id);
  }
  return { ok: true, id, file };
}

/**
 * Deletes `file` from `folder`, and only that: the name must be one entry of
 * the folder ending `.tokens`, and the entry must be a plain file, not a link
 * (a link may lead out of the folder).
 */
export async function removeThemeFile(fs: Fs, folder: string, separator: string, file: string): Promise<Checked<string>> {
  const id = file.slice(0, -THEME_FILE_SUFFIX.length);
  if (!isEntryName(file) || !file.endsWith(THEME_FILE_SUFFIX) || id === "") return { ok: false, reason: THEME_REFUSAL_WORDS.leavesFolder };
  const path = `${folder}${separator}${file}`;
  try {
    const entry = await fs.lstat(path);
    if ((entry.mode & FILE_TYPE) !== PLAIN_FILE) return { ok: false, reason: THEME_REFUSAL_WORDS.notFileInFolder };
    await fs.unlink(path);
  } catch {
    return { ok: false, reason: THEME_REFUSAL_WORDS.notFileInFolder };
  }
  return { ok: true, value: id };
}

/**
 * The choice after theme `id` was removed: an appearance that had it goes
 * back to the built-in theme for that appearance (`light` or `dark`).
 */
export function choiceAfterRemoval(choice: ThemeChoice, id: string): ThemeChoice {
  // A built-in theme stays whatever file was removed, so nothing goes back.
  if ((BUILT_IN_IDS as readonly string[]).includes(id)) return choice;
  return { light: choice.light === id ? "light" : choice.light, dark: choice.dark === id ? "dark" : choice.dark };
}
