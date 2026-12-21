/**
 * Reading the knowledge base (the wiki, ADR 0002 D12) for the apps: the list
 * of its notes, one note with its title and tags, and finding a note by name.
 * Reading only: a change to the wiki goes through a bot. Nothing outside the
 * knowledge base folder is read: a path is a note's path inside it, with no
 * `..`, no hidden part and no symbolic link on the way, and the file it names
 * must really be inside the folder. The list leaves out hidden folders and
 * symbolic links, as the bots' search index does.
 */

import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import type { KnowledgeBase } from "./knowledge.ts";
import { splitMarkdown, titleFromName, titleOf } from "./search/frontmatter.ts";
import { documentPath, markdownFiles } from "./search/sources.ts";
import { findNotes, type FoundNote } from "./wiki-find.ts";

/** One note of the list: its path inside the knowledge base and its file name without the extension. */
export interface WikiEntry {
  readonly path: string;
  readonly name: string;
}

/** One note as a reader shows it. */
export interface WikiNoteRead {
  readonly path: string;
  readonly name: string;
  /** The frontmatter's title, the first heading, or the file name. */
  readonly title: string;
  /** The frontmatter's tags. */
  readonly tags: readonly string[];
  /** The Markdown after the frontmatter. */
  readonly text: string;
}

/** The largest note a reader is given, in bytes. */
export const WIKI_NOTE_BYTES = 2 * 1024 * 1024;

/** A path that is not a note of the knowledge base, or a note that cannot be read. */
export class WikiPathError extends Error {
  constructor(
    message: string,
    /** `missing`: there is no such note; `refused`: the path does not name one. */
    readonly kind: "missing" | "refused",
  ) {
    super(message);
    this.name = "WikiPathError";
  }
}

const MARKDOWN_EXTENSION = /\.(?:md|markdown)$/iu;

/** A note's file name without its extension. */
export function noteName(path: string): string {
  const at = path.lastIndexOf("/");
  return titleFromName(at < 0 ? path : path.slice(at + 1));
}

/** Every note of the knowledge base, by path; none when the folder is not there. */
export function wikiNotes(knowledge: KnowledgeBase): readonly WikiEntry[] {
  return markdownFiles(knowledge.directory).map((file) => {
    const path = documentPath(file, knowledge.directory);
    return { path, name: noteName(path) };
  });
}

/** The notes whose name matches a query, best first (`wiki-find.ts`). */
export function findWikiNotes(knowledge: KnowledgeBase, query: string, limit?: number): readonly FoundNote[] {
  return findNotes(
    wikiNotes(knowledge).map((entry) => entry.path),
    query,
    limit,
  );
}

function inside(folder: string, path: string): boolean {
  const rel = relative(folder, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * The file a note's path names, checked: a relative path of parts that are
 * not empty, `.`, `..` or hidden, ending in `.md` or `.markdown`, with no
 * symbolic link from the folder to the file, inside the folder for real.
 */
export function wikiNoteFile(knowledge: KnowledgeBase, path: string): string {
  if (path.length === 0 || path.includes("\0") || path.includes("\\") || isAbsolute(path)) {
    throw new WikiPathError(`"${path}" is not a note of the wiki`, "refused");
  }
  const parts = path.split("/");
  if (parts.some((part) => part === "" || part === "." || part === ".." || part.startsWith("."))) {
    throw new WikiPathError(`"${path}" is not a note of the wiki`, "refused");
  }
  if (!MARKDOWN_EXTENSION.test(path)) throw new WikiPathError(`"${path}" is not a note of the wiki`, "refused");
  let at = knowledge.directory;
  for (const [index, part] of parts.entries()) {
    at = join(at, part);
    const stat = lstatSync(at, { throwIfNoEntry: false });
    if (stat === undefined) throw new WikiPathError(`There is no note named ${noteName(path)}`, "missing");
    if (stat.isSymbolicLink()) throw new WikiPathError(`"${path}" is not a note of the wiki`, "refused");
    const last = index === parts.length - 1;
    if (last ? !stat.isFile() : !stat.isDirectory()) throw new WikiPathError(`There is no note named ${noteName(path)}`, "missing");
  }
  let real: string;
  let root: string;
  try {
    real = realpathSync(at);
    root = realpathSync(knowledge.directory);
  } catch {
    throw new WikiPathError(`There is no note named ${noteName(path)}`, "missing");
  }
  if (!inside(root, real)) throw new WikiPathError(`"${path}" is not a note of the wiki`, "refused");
  return at;
}

/** One note: its title, tags and text. */
export function readWikiNote(knowledge: KnowledgeBase, path: string): WikiNoteRead {
  const file = wikiNoteFile(knowledge, path);
  const raw = readFileSync(file);
  if (raw.byteLength > WIKI_NOTE_BYTES) throw new WikiPathError(`the note "${path}" is too large to show`, "refused");
  const { fields, body } = splitMarkdown(raw.toString("utf8"));
  const name = noteName(path);
  return { path, name, title: titleOf(fields, body, name), tags: fields["tags"] ?? [], text: body };
}
