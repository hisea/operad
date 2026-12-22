// The user manual in the app (Help): the pages of docs/user/, carried in
// manual.gen.json (written by `bun scripts/manual.ts --write` at the root, and
// kept equal to the pages by a test), the groups the index puts them in, and
// the search of their text. Free of nsh.
import type { WikiNote } from "../api/operad-api";
import copy from "./manual.gen.json";

export interface ManualPage {
  /** The page's file name, which the pages' links use. */
  readonly path: string;
  readonly title: string;
  readonly text: string;
}

export interface ManualGroup {
  /** The index's heading over these pages; the index itself is in a group with none. */
  readonly title: string;
  readonly pages: readonly ManualPage[];
}

export interface ManualHit {
  readonly page: ManualPage;
  /** The line that was found, without its Markdown. */
  readonly snippet: string;
}

/** The first page, which links to every other one. */
export const MANUAL_INDEX = "index.md";

function pageOf(path: string, lines: readonly string[]): ManualPage {
  const title = lines.find((line) => line.startsWith("# "))?.slice(2).trim();
  return { path, title: title ?? path, text: lines.join("\n") };
}

export const MANUAL_PAGES: readonly ManualPage[] = copy.pages.map((page) => pageOf(page.path, page.lines));

export function manualPage(path: string): ManualPage | undefined {
  return MANUAL_PAGES.find((page) => page.path === path);
}

/** The pages under the headings of the index, in its order. */
export function manualGroups(pages: readonly ManualPage[] = MANUAL_PAGES): readonly ManualGroup[] {
  const index = pages.find((page) => page.path === MANUAL_INDEX);
  if (index === undefined) return pages.length === 0 ? [] : [{ title: "", pages }];
  const groups: { title: string; pages: ManualPage[] }[] = [{ title: "", pages: [index] }];
  for (const line of index.text.split("\n")) {
    if (line.startsWith("## ")) groups.push({ title: line.slice(3).trim(), pages: [] });
    const target = /^- \[[^\]]+\]\(([^)]+)\)/u.exec(line)?.[1];
    const page = pages.find((one) => one.path === target);
    if (page !== undefined) groups.at(-1)?.pages.push(page);
  }
  return groups.filter((group) => group.pages.length > 0);
}

/** A line as a reader sees it: no link targets, no marks of Markdown. */
function plain(line: string): string {
  return line
    .replaceAll(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replaceAll(/\*\*|`/gu, "")
    .replace(/^\s*(?:#+|-|\d+\.)\s+/u, "")
    .trim();
}

/** The part of a long line around the first word found in it. */
function around(line: string, terms: readonly string[]): string {
  const lower = line.toLowerCase();
  const first = Math.min(...terms.map((term) => lower.indexOf(term)).filter((at) => at >= 0));
  if (!Number.isFinite(first) || first <= 60) return line;
  return `…${line.slice(line.indexOf(" ", first - 50) + 1)}`;
}

/** The pages that hold every word of the query, those with the words in their title first, each with its best line. */
export function searchManual(query: string, pages: readonly ManualPage[] = MANUAL_PAGES): readonly ManualHit[] {
  const terms = query.toLowerCase().split(/\s+/u).filter((term) => term.length > 0);
  if (terms.length === 0) return [];
  const found: { readonly hit: ManualHit; readonly inTitle: number }[] = [];
  for (const page of pages) {
    const lines = page.text.split("\n").map(plain);
    const whole = lines.join("\n").toLowerCase();
    if (!terms.every((term) => whole.includes(term))) continue;
    const count = (line: string): number => terms.filter((term) => line.toLowerCase().includes(term)).length;
    // The title is shown over the line, so another line says more.
    const body = lines.filter((line) => line !== page.title);
    const best = body.reduce((now, line) => (count(line) > count(now) ? line : now), "");
    const line = best === "" ? (body.find((one) => one !== "") ?? "") : best;
    found.push({ hit: { page, snippet: around(line, terms) }, inTitle: count(page.title) });
  }
  return found.sort((left, right) => right.inTitle - left.inTitle).map((one) => one.hit);
}

/** A page as the wiki's reader takes a note: its links lead to the other pages. */
export function manualNote(page: ManualPage, pages: readonly ManualPage[] = MANUAL_PAGES): WikiNote {
  return {
    path: page.path,
    name: page.title,
    title: page.title,
    tags: [],
    text: page.text,
    links: pages.map((one) => ({ target: one.path, kind: "markdown", path: one.path })),
    linkedFrom: [],
  };
}
