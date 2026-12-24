// Opening a task's folder in an editor (boards TaskEditor*, SettingsEditor*): which editors are offered, which one
// is chosen, when the task's bar has the button, when it takes no press and what a press does. The choice is kept in desktop.json as
// `editor` (./settings.ts). The app's calls (the system's register of apps, its panel, `open`) are given in, so a
// test starts nothing.
import { cleanLine, cleanName } from "./untrusted";
import { WORDS } from "./words";

/** An app a folder can be opened with: its bundle identifier and its own name. */
export interface Editor {
  readonly id: string;
  readonly name: string;
}

/** The editors looked for, by bundle identifier, in the order the page lists them. Any other is chosen through "Other app…". */
export const KNOWN_EDITORS: readonly Editor[] = [
  { id: "com.microsoft.VSCode", name: "Visual Studio Code" },
  { id: "com.todesktop.230313mzl4w4u92", name: "Cursor" },
  { id: "dev.zed.Zed", name: "Zed" },
  { id: "com.apple.dt.Xcode", name: "Xcode" },
];

/** macOS's `open`, by its full path; the app's manifest grants it. */
export const OPEN_PROGRAM = "/usr/bin/open";

/** The editor a saved value names; none for a missing or broken one. */
export function editorFrom(value: unknown): Editor | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { id, name } = value as { readonly id?: unknown; readonly name?: unknown };
  // An identifier that begins with a dash would read as a flag of `open`.
  if (typeof id !== "string" || !/^[A-Za-z0-9._][A-Za-z0-9._-]*$/.test(id)) return undefined;
  return { id, name: typeof name === "string" && cleanName(name) !== "" ? cleanName(name) : id };
}

/**
 * The folder the button opens, or none: the server names a folder only when it is on its own machine and there,
 * and `open` is macOS's. Only an absolute path is a path: it can never read as a flag.
 */
export function folderToOpen(folder: string | undefined, platform: string): string | undefined {
  return platform === "macos" && folder !== undefined && folder.startsWith("/") ? folder : undefined;
}

/** The button of the opened task's bar: one that opens, one that takes no press, or none. */
export type FolderButton =
  | { readonly kind: "open"; readonly folder: string }
  | { readonly kind: "elsewhere" }
  | { readonly kind: "none" };

/** `elsewhere` is the server's word that the folder is there but on another machine; an older server says nothing. */
export function folderButton(folder: string | undefined, elsewhere: boolean | undefined, platform: string): FolderButton {
  const path = folderToOpen(folder, platform);
  if (path !== undefined) return { kind: "open", folder: path };
  return platform === "macos" && elsewhere === true ? { kind: "elsewhere" } : { kind: "none" };
}

/** What is chosen and what can be: an editor removed since counts as none chosen. */
export interface EditorState {
  readonly chosen: Editor | undefined;
  /** The known editors found, then the chosen other app. */
  readonly listed: readonly Editor[];
}

export const NO_EDITORS: EditorState = { chosen: undefined, listed: [] };

export function editorState(saved: Editor | undefined, installed: readonly string[]): EditorState {
  const found = KNOWN_EDITORS.filter((editor) => installed.includes(editor.id));
  const chosen = saved !== undefined && installed.includes(saved.id) ? saved : undefined;
  if (chosen === undefined || found.some((editor) => editor.id === chosen.id)) return { chosen, listed: found };
  return { chosen, listed: [...found, chosen] };
}

export type Press =
  | { readonly kind: "settings" }
  | { readonly kind: "open"; readonly program: string; readonly args: readonly string[] };

/** What a press does: with no editor chosen it opens Settings at Editor; else `open`, the folder one argument of a list. */
export function pressOf(chosen: Editor | undefined, folder: string): Press {
  if (chosen === undefined) return { kind: "settings" };
  return { kind: "open", program: OPEN_PROGRAM, args: ["-b", chosen.id, folder] };
}

export interface EditorCalls {
  /** Those of these bundle identifiers that are installed. */
  readonly installed: (ids: string[]) => Promise<readonly string[]>;
  /** The system's panel: `[id, name]` of the app chosen, empty when none was. */
  readonly choose: () => Promise<readonly string[]>;
  readonly read: () => Promise<Editor | undefined>;
  readonly write: (editor: Editor) => Promise<void>;
  readonly run: (program: string, args: string[]) => Promise<{ readonly code?: number | null; readonly stderr: string }>;
}

/** Whether two states draw the same rows: equal states made by two reads are one state to the page. */
const sameState = (a: EditorState, b: EditorState): boolean => JSON.stringify(a) === JSON.stringify(b);

export class EditorChoice {
  private shown: EditorState = NO_EDITORS;

  constructor(
    private readonly calls: EditorCalls,
    private readonly show: (state: EditorState) => void,
  ) {}

  /** Reads the file and asks the system again: an editor may have been installed or removed since. */
  async read(): Promise<EditorState> {
    const saved = await this.calls.read();
    const asked = KNOWN_EDITORS.map((editor) => editor.id);
    if (saved !== undefined && !asked.includes(saved.id)) asked.push(saved.id);
    const state = editorState(saved, await this.calls.installed(asked));
    // Showing an equal state again would make the rows anew, and a press that falls meanwhile is lost.
    if (!sameState(state, this.shown)) {
      this.shown = state;
      this.show(state);
    }
    return state;
  }

  /** The person chooses a row. */
  async pick(editor: Editor): Promise<void> {
    await this.calls.write(editor);
    await this.read();
  }

  /** "Other app…": what the panel gives is kept; nothing changes when the person chooses none. */
  async other(): Promise<void> {
    const [id, name] = await this.calls.choose();
    const editor = editorFrom({ id, name });
    if (editor !== undefined) await this.pick(editor);
  }

  /** A press of the task's button. `failed` is the line to show when the folder was not opened. */
  async open(folder: string): Promise<{ readonly kind: "settings" | "opened" } | { readonly kind: "failed"; readonly line: string }> {
    try {
      const press = pressOf((await this.read()).chosen, folder);
      if (press.kind === "settings") return { kind: "settings" };
      const out = await this.calls.run(press.program, [...press.args]);
      if (out.code === 0) return { kind: "opened" };
      return { kind: "failed", line: cleanLine(out.stderr.trim().split("\n")[0] ?? "") || WORDS.failed };
    } catch (error) {
      return { kind: "failed", line: cleanLine(error instanceof Error ? error.message : String(error)) || WORDS.failed };
    }
  }
}
