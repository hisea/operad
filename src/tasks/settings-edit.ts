/**
 * One-line edits to the text of `.operad/project.json`. A change is a list of
 * JSON-pointer edits (set a value, add a key, append to a list, remove one);
 * each splices only the text it changes, so the file's formatting, key order
 * and every other line stay byte for byte as they were. Pure: no file is read.
 */

import { isRecord } from "../platform/support.ts";

/** An edit the text cannot take. */
export class SettingsEditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettingsEditError";
  }
}

export type SettingsValue =
  | null
  | boolean
  | number
  | string
  | readonly SettingsValue[]
  | { readonly [key: string]: SettingsValue };

/** One edit: set the value at a JSON pointer, or remove what is there. */
export type SettingsEdit =
  | { readonly path: string; readonly value: SettingsValue }
  | { readonly path: string; readonly remove: true };

/** The separator of an edit line: `<pointer> = <JSON value>` or `<pointer> = remove`. */
const LINE_SEPARATOR = " = ";

function isSettingsValue(value: unknown): value is SettingsValue {
  if (value === null) return true;
  if (["boolean", "number", "string"].includes(typeof value)) return true;
  if (Array.isArray(value)) return value.every(isSettingsValue);
  if (isRecord(value)) return Object.values(value).every(isSettingsValue);
  return false;
}

/** Reads one edit line, such as `/kinds/code/then = "check"` or `/kinds/old = remove`. */
export function parseEditLine(line: string): SettingsEdit {
  const at = line.indexOf(LINE_SEPARATOR);
  if (at < 1) {
    throw new SettingsEditError(
      `"${line}" is not a change: write <JSON pointer> = <JSON value>, or <JSON pointer> = remove`,
    );
  }
  const path = line.slice(0, at).trim();
  const rest = line.slice(at + LINE_SEPARATOR.length).trim();
  pointerTokens(path);
  if (rest === "remove") return { path, remove: true };
  let value: unknown;
  try {
    value = JSON.parse(rest);
  } catch {
    throw new SettingsEditError(`the value in "${line}" is not JSON`);
  }
  if (!isSettingsValue(value)) throw new SettingsEditError(`the value in "${line}" is not JSON`);
  return { path, value };
}

/** The tokens of a JSON pointer; the whole document is not an edit target. */
export function pointerTokens(path: string): readonly string[] {
  if (!path.startsWith("/")) {
    throw new SettingsEditError(`"${path}" is not a JSON pointer: it starts with "/"`);
  }
  return path
    .slice(1)
    .split("/")
    .map((token) => token.replaceAll("~1", "/").replaceAll("~0", "~"));
}

interface Member {
  readonly key: string;
  readonly start: number;
  readonly value: Node;
}

type Node =
  | { readonly type: "object"; readonly start: number; readonly end: number; readonly members: readonly Member[] }
  | { readonly type: "array"; readonly start: number; readonly end: number; readonly items: readonly Node[] }
  | { readonly type: "scalar"; readonly start: number; readonly end: number };

/** Reads where every value of a JSON text starts and ends. The text must already be valid JSON. */
function spans(text: string): Node {
  let at = 0;
  const skip = (): void => {
    while (at < text.length && " \t\r\n".includes(text.charAt(at))) at += 1;
  };
  const stringEnd = (): number => {
    let end = at + 1;
    while (end < text.length && text.charAt(end) !== '"') end += text.charAt(end) === "\\" ? 2 : 1;
    return end + 1;
  };
  const value = (): Node => {
    skip();
    const start = at;
    const char = text.charAt(at);
    if (char === "{") {
      at += 1;
      const members: Member[] = [];
      for (;;) {
        skip();
        if (text.charAt(at) === "}") break;
        if (text.charAt(at) === ",") {
          at += 1;
          continue;
        }
        const keyStart = at;
        at = stringEnd();
        const key: unknown = JSON.parse(text.slice(keyStart, at));
        skip();
        at += 1;
        members.push({ key: String(key), start: keyStart, value: value() });
      }
      at += 1;
      return { type: "object", start, end: at, members };
    }
    if (char === "[") {
      at += 1;
      const items: Node[] = [];
      for (;;) {
        skip();
        if (text.charAt(at) === "]") break;
        if (text.charAt(at) === ",") {
          at += 1;
          continue;
        }
        items.push(value());
      }
      at += 1;
      return { type: "array", start, end: at, items };
    }
    if (char === '"') {
      at = stringEnd();
    } else {
      while (at < text.length && !",]} \t\r\n".includes(text.charAt(at))) at += 1;
    }
    return { type: "scalar", start, end: at };
  };
  return value();
}

function lineIndent(text: string, at: number): string {
  const lineStart = text.lastIndexOf("\n", at - 1) + 1;
  const match = /^[ \t]*/.exec(text.slice(lineStart, at));
  return match?.[0] ?? "";
}

/** The indent one level deeper than the root's own members, or two spaces. */
function indentUnit(text: string, root: Node): string {
  if (root.type !== "object") return "  ";
  const first = root.members[0];
  if (first === undefined) return "  ";
  const indent = lineIndent(text, first.start);
  return indent.length > 0 && text.slice(root.start, first.start).includes("\n") ? indent : "  ";
}

function isScalar(value: SettingsValue): boolean {
  return value === null || typeof value !== "object";
}

/** A value as text at the given indent: short flat lists and objects on one line, the rest one entry a line. */
function render(value: SettingsValue, indent: string, unit: string): string {
  if (Array.isArray(value)) {
    const items: readonly SettingsValue[] = value;
    if (items.length === 0) return "[]";
    if (items.every(isScalar)) {
      const inline = `[${items.map((item) => JSON.stringify(item)).join(", ")}]`;
      if (inline.length <= 100) return inline;
    }
    const inner = indent + unit;
    return `[\n${items.map((item) => `${inner}${render(item, inner, unit)}`).join(",\n")}\n${indent}]`;
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value);
    if (entries.length === 0) return "{}";
    const flat = entries.every(
      ([, item]) => isScalar(item) || (Array.isArray(item) && item.every(isScalar)),
    );
    if (flat && entries.length <= 4) {
      const inline = `{ ${entries.map(([key, item]) => `${JSON.stringify(key)}: ${render(item, indent, unit)}`).join(", ")} }`;
      if (inline.length <= 90) return inline;
    }
    const inner = indent + unit;
    return `{\n${entries.map(([key, item]) => `${inner}${JSON.stringify(key)}: ${render(item, inner, unit)}`).join(",\n")}\n${indent}}`;
  }
  return JSON.stringify(value);
}

function nest(tokens: readonly string[], value: SettingsValue): SettingsValue {
  const last = tokens.at(-1);
  if (last === undefined) return value;
  let nested: SettingsValue = value;
  for (let at = tokens.length - 1; at >= 1; at -= 1) {
    nested = { [tokens[at] ?? ""]: nested };
  }
  return nested;
}

function splice(text: string, start: number, end: number, insert: string): string {
  return `${text.slice(0, start)}${insert}${text.slice(end)}`;
}

function describe(path: string): string {
  return path.length === 0 ? "the file" : path;
}

function insertEntry(
  text: string,
  node: Node,
  entry: string,
  last: { readonly start: number; readonly end: number } | undefined,
  unit: string,
): string {
  if (last === undefined) {
    const outer = lineIndent(text, node.start);
    const open = text.charAt(node.start);
    const close = open === "{" ? "}" : "]";
    const multiline = text.includes("\n");
    return splice(
      text,
      node.start,
      node.end,
      multiline ? `${open}\n${outer}${unit}${entry}\n${outer}${close}` : `${open}${open === "{" ? " " : ""}${entry}${open === "{" ? " " : ""}${close}`,
    );
  }
  const multiline = text.slice(node.start, last.start).includes("\n");
  const indent = lineIndent(text, last.start);
  return splice(text, last.end, last.end, multiline ? `,\n${indent}${entry}` : `, ${entry}`);
}

function setOne(source: string, path: string, value: SettingsValue): string {
  const tokens = pointerTokens(path);
  const root = spans(source);
  const unit = indentUnit(source, root);
  let node: Node = root;
  for (const [at, token] of tokens.entries()) {
    const isLast = at === tokens.length - 1;
    if (node.type === "object") {
      const member = node.members.find((item) => item.key === token);
      if (member === undefined) {
        const rest = tokens.slice(at);
        const entryValue = nest(rest, value);
        const indent = node.members.length === 0 ? `${lineIndent(source, node.start)}${unit}` : lineIndent(source, node.members.at(-1)?.start ?? node.start);
        const entry = `${JSON.stringify(token)}: ${render(entryValue, indent, unit)}`;
        const lastMember = node.members.at(-1);
        return insertEntry(
          source,
          node,
          entry,
          lastMember === undefined ? undefined : { start: lastMember.start, end: lastMember.value.end },
          unit,
        );
      }
      if (isLast) {
        return splice(
          source,
          member.value.start,
          member.value.end,
          render(value, lineIndent(source, member.start), unit),
        );
      }
      node = member.value;
    } else if (node.type === "array") {
      const index = token === "-" ? node.items.length : Number(token);
      if (!Number.isInteger(index) || index < 0 || index > node.items.length) {
        throw new SettingsEditError(`${describe(path)}: "${token}" is not a place in the list`);
      }
      const item = node.items[index];
      if (item === undefined) {
        if (!isLast) throw new SettingsEditError(`${describe(path)}: "${token}" is not a place in the list`);
        const lastItem = node.items.at(-1);
        const indent = lastItem === undefined ? `${lineIndent(source, node.start)}${unit}` : lineIndent(source, lastItem.start);
        return insertEntry(
          source,
          node,
          render(value, indent, unit),
          lastItem === undefined ? undefined : { start: lastItem.start, end: lastItem.end },
          unit,
        );
      }
      if (isLast) {
        return splice(source, item.start, item.end, render(value, lineIndent(source, item.start), unit));
      }
      node = item;
    } else {
      throw new SettingsEditError(`${describe(path)}: "${tokens[at - 1] ?? ""}" holds no keys to set`);
    }
  }
  throw new SettingsEditError("a change names a place inside the file");
}

function removeOne(source: string, path: string): string {
  const tokens = pointerTokens(path);
  const root = spans(source);
  let node: Node = root;
  for (const [at, token] of tokens.entries()) {
    const isLast = at === tokens.length - 1;
    let entries: readonly { readonly start: number; readonly end: number; readonly node: Node }[];
    let target: number;
    if (node.type === "object") {
      entries = node.members.map((member) => ({ start: member.start, end: member.value.end, node: member.value }));
      target = node.members.findIndex((member) => member.key === token);
    } else if (node.type === "array") {
      entries = node.items.map((item) => ({ start: item.start, end: item.end, node: item }));
      target = Number(token);
      if (!Number.isInteger(target)) target = -1;
    } else {
      throw new SettingsEditError(`${describe(path)}: there is nothing to remove there`);
    }
    const entry = entries[target];
    if (entry === undefined) throw new SettingsEditError(`${describe(path)}: there is nothing to remove there`);
    if (!isLast) {
      node = entry.node;
      continue;
    }
    if (entries.length === 1) {
      return splice(source, node.start, node.end, node.type === "object" ? "{}" : "[]");
    }
    const next = entries[target + 1];
    const previous = entries[target - 1];
    if (next !== undefined) return splice(source, entry.start, next.start, "");
    return splice(source, previous?.end ?? entry.start, entry.end, "");
  }
  throw new SettingsEditError("a change names a place inside the file");
}

/**
 * The file text after the edits, in order. A missing or empty file is `{}`.
 * Throws SettingsEditError when an edit has no place or the result is not JSON.
 */
export function applySettingsEdits(text: string, edits: readonly SettingsEdit[]): string {
  let current = text.trim().length === 0 ? "{}\n" : text;
  try {
    JSON.parse(current);
  } catch {
    throw new SettingsEditError("the file is not valid JSON, so nothing can be changed in it");
  }
  if (!isRecord(JSON.parse(current))) {
    throw new SettingsEditError("the file is not a JSON object, so nothing can be changed in it");
  }
  for (const edit of edits) {
    current = "remove" in edit ? removeOne(current, edit.path) : setOne(current, edit.path, edit.value);
  }
  try {
    JSON.parse(current);
  } catch {
    throw new SettingsEditError("the change does not leave valid JSON");
  }
  return current;
}

/** The lines a change removed and added, in order, without the lines both texts share. */
export function changedLines(
  before: string,
  after: string,
): { readonly removed: readonly string[]; readonly added: readonly string[] } {
  const left = before.split("\n");
  const right = after.split("\n");
  let head = 0;
  while (head < left.length && head < right.length && left[head] === right[head]) head += 1;
  let tail = 0;
  while (
    tail < left.length - head &&
    tail < right.length - head &&
    left[left.length - 1 - tail] === right[right.length - 1 - tail]
  ) {
    tail += 1;
  }
  const a = left.slice(head, left.length - tail);
  const b = right.slice(head, right.length - tail);
  if (a.length * b.length > 4_000_000) return { removed: a, added: b };
  // The longest common run of lines inside the differing middle, so edits far
  // apart show only their own lines.
  const table: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      const row = table[i];
      const down = table[i + 1];
      if (row === undefined || down === undefined) continue;
      row[j] = a[i] === b[j] ? (down[j + 1] ?? 0) + 1 : Math.max(down[j] ?? 0, row[j + 1] ?? 0);
    }
  }
  const removed: string[] = [];
  const added: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i += 1;
      j += 1;
    } else if (j >= b.length || (i < a.length && (table[i + 1]?.[j] ?? 0) >= (table[i]?.[j + 1] ?? 0))) {
      removed.push(a[i] ?? "");
      i += 1;
    } else {
      added.push(b[j] ?? "");
      j += 1;
    }
  }
  return { removed, added };
}
