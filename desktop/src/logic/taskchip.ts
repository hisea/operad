// A task's id in a chat's text is a chip: the task's steps and the id (boards Chat, ChipCopy and ChipCopyDark;
// owner, 2026-12-19). What is not drawing: which ids of a text are ids, taking them out of a read document
// (the text of a message, in an inline code span or not), what the chip shows at a moment, and its words.

import { svgColor } from "./icons";

/** The name of the custom node a chip is in a `TextView`'s document. */
export const CHIP_NODE = "taskid";

/** The id's own shape: six digits, a dash, four letters or digits. */
const WHOLE = /^\d{6}-[A-Za-z0-9]{4}$/;

// An id standing alone: not in a longer word (`261219-53zg-M24`), not in a path (`work/261219-53zg`,
// `a/b/261219-53zg`, `261219-53zg.ts`). A word character, a slash, a backslash, a dot or a dash before it makes
// it part of something longer, and so does a word character, a slash, a backslash or a dash after it, or a dot
// with a word after that (a sentence's last dot does not).
const STANDING = /(?<![\w/\\.~-])\d{6}-[A-Za-z0-9]{4}(?![\w/\\-]|\.\w)/g;

/** Whether `text` is an id and nothing more. */
export function isTaskId(text: string): boolean {
  return WHOLE.test(text);
}

/** The ids standing alone in a plain text, in order. */
export function idsIn(text: string): readonly string[] {
  return [...text.matchAll(STANDING)].map((found) => found[0]);
}

/** Everything in a read document that could become an id chip: an id standing alone in its text or the whole of an inline code span, never one in a path, a longer id, a file name, a code block or a link. */
export function candidateIds(document: unknown): readonly string[] {
  const found = new Set<string>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (typeof value !== "object" || value === null) return;
    const node = value as Record<string, unknown>;
    const type = node["type"];
    if (type === "code" && typeof node["code"] === "string") {
      if (isTaskId(node["code"])) found.add(node["code"]);
      return;
    }
    if (type === "text" && typeof node["text"] === "string") {
      for (const id of idsIn(node["text"])) found.add(id);
      return;
    }
    if (typeof type === "string" && LEAVE.has(type)) return;
    for (const inner of Object.values(node)) visit(inner);
  };
  visit(document);
  return [...found];
}

type Cut = string | { readonly id: string };

/** A text cut where an id the app knows stands alone. */
function cutText(text: string, known: (id: string) => boolean): readonly Cut[] {
  const parts: Cut[] = [];
  let from = 0;
  for (const found of text.matchAll(STANDING)) {
    if (!known(found[0])) continue;
    const at = found.index ?? 0;
    if (at > from) parts.push(text.slice(from, at));
    parts.push({ id: found[0] });
    from = at + found[0].length;
  }
  if (parts.length === 0) return [text];
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}

/** What a chip is in a document. */
function chipNode(id: string): Record<string, unknown> {
  return { type: "custom", name: CHIP_NODE, text: id, attributes: { id } };
}

// Nodes whose insides are not read for ids: code, formulas, links (and what is inside them), images, keys, notes and nodes of the app's own.
const LEAVE = new Set(["codeBlock", "math", "link", "image", "keyboard", "footnoteReference", "break", "custom", "rule"]);

/** The nodes an inline text or an inline code span becomes when it holds ids the app knows; undefined when it stays. */
function becomes(item: unknown, known: (id: string) => boolean): readonly unknown[] | undefined {
  if (typeof item !== "object" || item === null) return undefined;
  const node = item as Record<string, unknown>;
  const code = node["code"];
  if (node["type"] === "code" && typeof code === "string") return isTaskId(code) && known(code) ? [chipNode(code)] : undefined;
  const text = node["text"];
  if (node["type"] === "text" && typeof text === "string") {
    const cut = cutText(text, known);
    if (cut.length === 1 && typeof cut[0] === "string") return undefined;
    return cut.map((part) => (typeof part === "string" ? { ...node, text: part } : chipNode(part.id)));
  }
  return undefined;
}

function read(value: unknown, known: (id: string) => boolean): unknown {
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.flatMap((item: unknown) => {
      const made = becomes(item, known);
      if (made !== undefined) {
        changed = true;
        return made;
      }
      const inner = read(item, known);
      if (inner !== item) changed = true;
      return [inner];
    });
    return changed ? next : value;
  }
  if (typeof value !== "object" || value === null) return value;
  const node = value as Record<string, unknown>;
  const type = node["type"];
  if (typeof type === "string" && LEAVE.has(type)) return value;
  let changed = false;
  const copy: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(node)) {
    const next = read(inner, known);
    if (next !== inner) changed = true;
    copy[key] = next;
  }
  return changed ? copy : value;
}

/**
 * A read document with a chip in place of each id the app knows that stands alone in its text, or is the whole of an
 * inline code span. Code blocks, links, formulas and the nodes of the app's own are not read. A document with none
 * is returned as it was.
 */
export function withChips<Doc>(document: Doc, known: (id: string) => boolean): Doc {
  return read(document, known) as Doc;
}

/** What the chip's 34px show: its steps, the copy mark while the pointer is on them, the check mark for a second after a copy. */
export type ChipFace = "steps" | "copy" | "check";

export function chipFace(state: { readonly over: boolean; readonly copied: boolean }): ChipFace {
  if (state.copied) return "check";
  return state.over ? "copy" : "steps";
}

/** The screen reader's label of a chip: the id and the state of its task. */
export function chipLabel(id: string, state: string, joined: (parts: readonly string[]) => string): string {
  return joined([id, state]);
}

/** The board's copy mark: two rounded squares, 2 line on the 24 grid, shown at 12, drawn in `color`. */
export function copyMarkSource(color: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${svgColor(color)}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5 15V6.5A1.5 1.5 0 0 1 6.5 5H15"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
