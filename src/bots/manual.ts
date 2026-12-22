/**
 * The user manual as an agent reads it: the pages of `docs/user/` beside this
 * server's own code, in the repository as in the package made of it, so an
 * agent answers for the version that runs. No app shows them. Reading only.
 * The settings lists in the pages are made from the schemas by
 * `scripts/manual.ts`.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { BotError } from "./errors.ts";

/** The folder of the manual's pages. */
export const MANUAL_FOLDER = resolve(import.meta.dir, "../../docs/user");

/** The page that lists every other one. */
export const MANUAL_INDEX = "index.md";

/** The most places one search gives, and the most of them from one page. */
const MOST_HITS = 20;
const MOST_OF_A_PAGE = 4;

/** The most lines one read gives; it then says where to go on. */
const MOST_LINES = 200;

export interface ManualHit {
  readonly page: string;
  readonly title: string;
  /** The line's number in the page, from 1. */
  readonly line: number;
  readonly text: string;
}

export interface ManualRead {
  readonly page: string;
  readonly title: string;
  readonly from: number;
  readonly to: number;
  readonly lines: number;
  readonly text: string;
  /** The line to go on from; absent when the page was read to its end. */
  readonly next?: number | undefined;
}

interface Page {
  readonly name: string;
  readonly title: string;
  readonly lines: readonly string[];
}

function pageNames(folder: string): readonly string[] {
  return readdirSync(folder).filter((name) => name.endsWith(".md")).sort();
}

function pageOf(folder: string, name: string): Page {
  // The comments mark the made lists for the script that makes them.
  const text = readFileSync(join(folder, name), "utf8").replaceAll(/^<!-- .* -->\n\n?/gmu, "");
  const lines = text.trimEnd().split("\n");
  return { name, title: lines.find((line) => line.startsWith("# "))?.slice(2).trim() ?? name, lines };
}

/** The lines that hold the most words of the query, from the pages that hold them all; a page with the words in its title comes first. */
export function searchManual(query: string, folder = MANUAL_FOLDER): readonly ManualHit[] {
  const terms = query.toLowerCase().split(/\s+/u).filter((term) => term.length > 0);
  if (terms.length === 0) throw new BotError("say what to look for");
  const count = (text: string): number => terms.filter((term) => text.toLowerCase().includes(term)).length;
  const found = pageNames(folder)
    .map((name) => pageOf(folder, name))
    .filter((page) => count(page.lines.join("\n")) === terms.length)
    .map((page) => {
      const lines = page.lines
        .map((text, at) => ({ text, line: at + 1, words: count(text) }))
        .filter((line) => line.words > 0)
        .sort((left, right) => right.words - left.words || left.line - right.line);
      return { page, lines: lines.slice(0, MOST_OF_A_PAGE), score: count(page.title) * terms.length + (lines[0]?.words ?? 0) };
    })
    .sort((left, right) => right.score - left.score);
  return found
    .flatMap(({ page, lines }) => lines.map(({ line, text }) => ({ page: page.name, title: page.title, line, text })))
    .slice(0, MOST_HITS);
}

/** One page, or its lines from `from`; an unknown name is refused with the names there are. */
export function readManual(name: string, from = 1, folder = MANUAL_FOLDER): ManualRead {
  const names = pageNames(folder);
  const wanted = name.endsWith(".md") ? name : `${name}.md`;
  if (!names.includes(wanted)) throw new BotError(`the manual has no page "${name}"; its pages are ${names.join(", ")}`);
  const page = pageOf(folder, wanted);
  if (!Number.isInteger(from) || from < 1 || from > page.lines.length) {
    throw new BotError(`${wanted} has lines 1 to ${page.lines.length}`);
  }
  const to = Math.min(page.lines.length, from + MOST_LINES - 1);
  return {
    page: wanted,
    title: page.title,
    from,
    to,
    lines: page.lines.length,
    text: page.lines.slice(from - 1, to).join("\n"),
    ...(to < page.lines.length ? { next: to + 1 } : {}),
  };
}

/** What a session of a bot is told of the manual when it starts. */
export const MANUAL_PROMPT = [
  "## The operad manual",
  "When the person asks how operad works, how to do something in it or what a setting does, look it up with search_manual and read_manual before you answer.",
].join("\n");
