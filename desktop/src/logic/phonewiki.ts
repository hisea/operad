// What the phone's wiki pages (boards Wiki, WikiFolder, WikiNote, WikiSearch in
// ios/design/boards) work out beyond the desktop's ./wiki.ts: what a folder
// lists, the rows of a search, and a note's images as text. Free of nsh.
import type { WikiFoundNote, WikiHit } from "../api/operad-api";
import type { WikiFolder } from "./wiki";

/** Where a page of the wiki is. */
export type WikiPlace =
  | { readonly at: "home"; readonly typing?: boolean }
  | { readonly at: "folder"; readonly path: string }
  | { readonly at: "note"; readonly path: string }
  | { readonly at: "missing"; readonly name: string; readonly from: string };

/** The folder at a path, "" being the top; undefined when there is no such folder. */
export function folderAt(tree: WikiFolder, path: string): WikiFolder | undefined {
  if (path === "") return tree;
  let at: WikiFolder | undefined = tree;
  for (const part of path.split("/")) at = at?.folders.find((folder) => folder.name === part);
  return at;
}

/** One row of a folder's list. */
export type FolderEntry =
  | { readonly kind: "folder"; readonly path: string; readonly name: string; readonly count: number }
  | { readonly kind: "note"; readonly path: string; readonly name: string };

/** What a folder lists, as the boards do: its folders, then its notes. */
export function folderEntries(folder: WikiFolder): readonly FolderEntry[] {
  return [
    ...folder.folders.map((inner): FolderEntry => ({ kind: "folder", path: inner.path, name: inner.name, count: inner.count })),
    ...folder.notes.map((note): FolderEntry => ({ kind: "note", path: note.path, name: note.name })),
  ];
}

/** One row of a search: the note, the characters of its name that matched, and the piece of its text that did. */
export interface SearchRow {
  readonly path: string;
  readonly name: string;
  readonly marks: readonly number[];
  readonly snippet?: string;
}

/** How many notes found by name stand before those found by their text. */
export const NAMES_FIRST = 5;

/**
 * One list for one field: the best notes by name, then the notes whose text
 * matched, then the other names. A note is listed once, with its piece of text
 * when the text matched too.
 */
export function searchRows(found: readonly WikiFoundNote[], hits: readonly WikiHit[]): readonly SearchRow[] {
  const byPath = new Map(hits.map((hit) => [hit.path, hit]));
  const rows = new Map<string, SearchRow>();
  const named = (note: WikiFoundNote): void => {
    const hit = byPath.get(note.path);
    rows.set(note.path, { path: note.path, name: note.name, marks: note.marks, ...(hit === undefined ? {} : { snippet: hit.snippet }) });
  };
  found.slice(0, NAMES_FIRST).forEach(named);
  const marks = new Map(found.map((note) => [note.path, note.marks]));
  for (const hit of hits) {
    if (!rows.has(hit.path)) rows.set(hit.path, { path: hit.path, name: hit.name, marks: marks.get(hit.path) ?? [], snippet: hit.snippet });
  }
  for (const note of found.slice(NAMES_FIRST)) {
    if (!rows.has(note.path)) named(note);
  }
  return [...rows.values()];
}

const IMAGE_FILE = /\.(?:png|jpe?g|gif|webp|svg|bmp|heic|avif|tiff?|pdf)$/iu;

const fileName = (path: string): string => path.split(/[?#]/u)[0]?.split("/").pop() ?? path;

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** The inside of a `[[…]]` node of the wikilink extension named `wikilink`, or undefined for another node. */
function embedded(value: unknown, wikilink: string): string | undefined {
  const node = record(value);
  if (node?.["type"] !== "custom" || node["name"] !== wikilink) return undefined;
  const inner = record(node["attributes"])?.["1"];
  return typeof inner === "string" ? inner : undefined;
}

/**
 * The parsed document with nothing to load: the server gives no file of the
 * wiki but its notes, so an image is its description, or its file's name; the
 * same for an `![[image.png]]`. An `![[note]]` is left a link to the note.
 */
export function withoutImages<T>(document: T, wikilink: string): T {
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      const items = value.map(walk);
      for (let index = 0; index + 1 < items.length; index += 1) {
        const before = record(items[index]);
        const inner = embedded(items[index + 1], wikilink);
        const text = before?.["type"] === "text" ? before["text"] : undefined;
        if (inner === undefined || typeof text !== "string" || !text.endsWith("!")) continue;
        items[index] = { ...before, text: text.slice(0, -1) };
        const target = (inner.split("|")[0] ?? "").trim();
        if (IMAGE_FILE.test(target)) items[index + 1] = { type: "text", text: fileName(target) };
      }
      return items;
    }
    const node = record(value);
    if (node === undefined) return value;
    if (node["type"] === "image") {
      const alt = typeof node["alt"] === "string" ? node["alt"].trim() : "";
      const source = typeof node["src"] === "string" ? node["src"] : "";
      return { type: "text", text: alt !== "" ? alt : fileName(source) };
    }
    return Object.fromEntries(Object.entries(node).map(([key, item]) => [key, walk(item)]));
  };
  return walk(document) as T;
}
