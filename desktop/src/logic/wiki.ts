// The Wiki page's logic (boards Wiki, WikiLinks, WikiFind, WikiSearch,
// WikiMissing, WikiEmpty): the folder tree from the server's list of notes,
// the rows the tree shows with some folders open, a note's place as crumbs,
// and a note's links made into links the page can open. Free of nsh: the
// reader's document is walked as plain data.
import type { WikiEntry, WikiLink } from "../api/operad-api";

/** A folder of the tree: its notes, then its folders, each by name in code-point order (README before agent-memory, as the board lists them). */
export interface WikiFolder {
  readonly path: string;
  readonly name: string;
  /** Every note under it, its folders' too. */
  readonly count: number;
  readonly folders: readonly WikiFolder[];
  readonly notes: readonly WikiEntry[];
}

/** One row of the tree as the list shows it. */
export type WikiRow =
  | { readonly kind: "note"; readonly path: string; readonly name: string; readonly depth: number }
  | { readonly kind: "folder"; readonly path: string; readonly name: string; readonly depth: number; readonly count: number; readonly open: boolean };

const byName = (left: { readonly name: string }, right: { readonly name: string }): number =>
  left.name < right.name ? -1 : left.name > right.name ? 1 : 0;

/** The folder tree of the notes; the root has the path "". */
export function wikiTree(notes: readonly WikiEntry[]): WikiFolder {
  interface Building {
    readonly path: string;
    readonly name: string;
    count: number;
    readonly folders: Map<string, Building>;
    readonly notes: WikiEntry[];
  }
  const root: Building = { path: "", name: "", count: 0, folders: new Map(), notes: [] };
  for (const note of notes) {
    const parts = note.path.split("/");
    let at = root;
    at.count += 1;
    for (const part of parts.slice(0, -1)) {
      let next = at.folders.get(part);
      if (next === undefined) {
        next = { path: at.path === "" ? part : `${at.path}/${part}`, name: part, count: 0, folders: new Map(), notes: [] };
        at.folders.set(part, next);
      }
      next.count += 1;
      at = next;
    }
    at.notes.push(note);
  }
  const done = (folder: Building): WikiFolder => ({
    path: folder.path,
    name: folder.name,
    count: folder.count,
    folders: [...folder.folders.values()].map(done).sort(byName),
    notes: [...folder.notes].sort(byName),
  });
  return done(root);
}

/** The rows of the tree: in each folder its notes, then its folders; an open folder's rows under it. */
export function wikiRows(tree: WikiFolder, open: ReadonlySet<string>): readonly WikiRow[] {
  const rows: WikiRow[] = [];
  const visit = (folder: WikiFolder, depth: number): void => {
    for (const note of folder.notes) rows.push({ kind: "note", path: note.path, name: note.name, depth });
    for (const inner of folder.folders) {
      const isOpen = open.has(inner.path);
      rows.push({ kind: "folder", path: inner.path, name: inner.name, depth, count: inner.count, open: isOpen });
      if (isOpen) visit(inner, depth + 1);
    }
  };
  visit(tree, 0);
  return rows;
}

/** The folders a note is in, outermost first: what is opened to show it. */
export function foldersOf(path: string): readonly string[] {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
}

/** The folder part of a note's path as a reader sees it, `学习 / 笔记`; empty at the top. */
export function folderLine(path: string): string {
  return path.split("/").slice(0, -1).join(" / ");
}

/** How a note that links to this one is named: its name, or its path without the extension when another note has the same name. */
export function backlinkName(entry: WikiEntry, notes: readonly WikiEntry[]): string {
  const twins = notes.filter((note) => note.name === entry.name).length;
  return twins > 1 ? entry.path.replace(/\.(?:md|markdown)$/iu, "") : entry.name;
}

/** The note's Markdown without the heading the title came from, so the title is not shown twice. */
export function bodyWithoutTitle(text: string, title: string): string {
  const lines = text.split("\n");
  const first = lines.findIndex((line) => line.trim().length > 0);
  if (first < 0) return text;
  const heading = /^#{1,6}\s+(.+?)\s*#*\s*$/u.exec(lines[first] ?? "");
  if (heading === null || heading[1] !== title) return text;
  return lines.slice(first + 1).join("\n").replace(/^\s*\n/u, "");
}

/** The parts of the text a search matched, for the snippet to mark: the query's words, as the server splits them. */
export function markedParts(snippet: string, query: string): readonly { readonly text: string; readonly marked: boolean }[] {
  const terms = query
    .trim()
    .split(/[\s,，.。;；:：!！?？()（）[\]【】{}"'“”‘’、/\\|]+/u)
    .filter((term) => term.length > 0)
    .map((term) => term.toLocaleLowerCase());
  const lower = snippet.toLocaleLowerCase();
  const parts: { text: string; marked: boolean }[] = [];
  let at = 0;
  let plain = "";
  while (at < snippet.length) {
    const term = terms.find((one) => lower.startsWith(one, at));
    if (term === undefined) {
      plain += snippet[at] ?? "";
      at += 1;
      continue;
    }
    if (plain.length > 0) parts.push({ text: plain, marked: false });
    plain = "";
    parts.push({ text: snippet.slice(at, at + term.length), marked: true });
    at += term.length;
  }
  if (plain.length > 0) parts.push({ text: plain, marked: false });
  return parts;
}

/** The name's characters in runs, the matched ones marked (`marks` from the server's find). */
export function markedName(name: string, marks: readonly number[]): readonly { readonly text: string; readonly marked: boolean }[] {
  const set = new Set(marks);
  const parts: { text: string; marked: boolean }[] = [];
  for (let index = 0; index < name.length; index += 1) {
    const marked = set.has(index);
    const last = parts[parts.length - 1];
    if (last !== undefined && last.marked === marked) last.text += name[index] ?? "";
    else parts.push({ text: name[index] ?? "", marked });
  }
  return parts;
}

// --- the links of a note --------------------------------------------------

/** The Markdown extension the reader parses with: `[[target#heading|label]]` becomes a node named `wikilink`. */
export const WIKILINK_EXTENSION = { name: "wikilink", pattern: "\\[\\[([^\\[\\]]+)\\]\\]" } as const;

/** Where a link of the reader leads. */
export type WikiTarget =
  | { readonly kind: "note"; readonly path: string }
  | { readonly kind: "missing"; readonly name: string };

/** The URL scheme of the reader's own links; a press on one is looked up in the page's targets. */
const SCHEME = "operad-wiki:";

/** A wikilink's text split at its pipe: the note it names and the label. */
export function wikilinkParts(inner: string): { readonly target: string; readonly label: string } {
  const pipe = /\\?\|/u.exec(inner);
  const written = pipe === null ? inner : inner.slice(0, pipe.index);
  const label = pipe === null ? undefined : inner.slice(pipe.index + pipe[0].length).trim();
  const hash = written.indexOf("#");
  const target = (hash < 0 ? written : written.slice(0, hash)).trim();
  return { target, label: label !== undefined && label.length > 0 ? label : written.trim() };
}

/** The links of one note: each made a URL of the page's own, and what a press on it opens. */
export class WikiLinks {
  private readonly targets: WikiTarget[] = [];

  constructor(private readonly links: readonly WikiLink[]) {}

  /** Where a link the note writes leads: a note, or a missing one by its name; undefined for a link out of the wiki. */
  targetOf(kind: "wikilink" | "markdown", written: string): WikiTarget | undefined {
    const target = kind === "markdown" ? safeDecode(written.split("#")[0] ?? "").trim() : written;
    const found = this.links.find((link) => link.kind === kind && link.target === target);
    if (found?.path !== undefined) return { kind: "note", path: found.path };
    if (kind === "markdown" && (found === undefined || /^[a-z][a-z0-9+.-]*:/iu.test(written))) return undefined;
    const name = target.split("/").pop() ?? target;
    return { kind: "missing", name: name.replace(/\.(?:md|markdown)$/iu, "") };
  }

  /** A URL of the page's own for a target. */
  private urlOf(target: WikiTarget): string {
    this.targets.push(target);
    return `${SCHEME}${this.targets.length - 1}`;
  }

  /** What a pressed URL opens; undefined for a URL that is not one of the page's own. */
  pressed(url: string): WikiTarget | undefined {
    if (url.startsWith(SCHEME)) return this.targets[Number(url.slice(SCHEME.length))];
    return this.targetOf("markdown", url);
  }

  /**
   * The parsed document with each `wikilink` node made a link: to a note in
   * the link colour, to a missing note with its text in `missing` (the
   * board's dashed `weak` link). A Markdown link to a note keeps its place; a
   * press on it is looked up by its URL.
   */
  linked<T>(document: T, missing: string): T {
    return this.walk(document, missing) as T;
  }

  private walk(value: unknown, missing: string): unknown {
    if (Array.isArray(value)) return value.map((item) => this.walk(item, missing));
    if (value === null || typeof value !== "object") return value;
    const node = value as Record<string, unknown>;
    if (node["type"] === "custom" && node["name"] === WIKILINK_EXTENSION.name) {
      const attributes = node["attributes"];
      const inner =
        attributes !== null && typeof attributes === "object" ? String((attributes as Record<string, unknown>)["1"] ?? "") : "";
      const parts = wikilinkParts(inner);
      const target = this.targetOf("wikilink", parts.target) ?? { kind: "missing", name: parts.target };
      const text = { type: "text", text: parts.label };
      return {
        type: "link",
        url: this.urlOf(target),
        content: target.kind === "note" ? [text] : [{ type: "textStyle", color: missing, content: [text] }],
      };
    }
    const copy: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(node)) copy[key] = this.walk(item, missing);
    return copy;
  }
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
