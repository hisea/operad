/**
 * Finding a note of the knowledge base by its name, as the old desktop app's
 * file finder (⌘P) matched a line: copied from operad-desktop's
 * `src/mainview/fuzzyfiles.ts` with its tests, for one list (the notes) with
 * no source prefix. A note is matched by its path without the Markdown
 * extension. The query is split on spaces and every part must match somewhere
 * in that text, each part as an in-order subsequence; the file name is tried
 * first, a run of characters ranks above scattered ones, and so do the start of
 * a word and the file name.
 */

/** The most notes one search gives: a person reads the first few and types more. */
export const FIND_LIMIT = 50;

/** One note found, with which characters of its name matched. */
export interface FoundNote {
  /** Its path inside the knowledge base, with its extension. */
  readonly path: string;
  /** Its file name without the extension. */
  readonly name: string;
  /** Indexes into `name`, ascending: the characters the query matched there. */
  readonly marks: readonly number[];
}

const MARKDOWN_EXTENSION = /\.(?:md|markdown)$/iu;

function lowered(text: string): string {
  const lower = text.toLowerCase();
  // A few letters change length in lower case; their line keeps its own case, so marks stay aligned.
  return lower.length === text.length ? lower : text;
}

function isSeparator(code: number): boolean {
  // space / . _ - \ and the like open a new word.
  return code === 32 || code === 47 || code === 46 || code === 95 || code === 45 || code === 92;
}

/** Where the characters of `part` sit in `hay`: written to `pos`; false when it does not match. */
function locate(hay: string, part: string, nameAt: number, pos: Int32Array): boolean {
  const length = part.length;
  // The part as one run in the file name, then as a subsequence inside the name,
  // then as one run anywhere, then as a subsequence anywhere.
  const run = hay.indexOf(part, nameAt);
  if (run >= 0) {
    for (let index = 0; index < length; index += 1) pos[index] = run + index;
    return true;
  }
  return subsequence(hay, part, nameAt, pos) || contiguous(hay, part, pos) || subsequence(hay, part, 0, pos);
}

function contiguous(hay: string, part: string, pos: Int32Array): boolean {
  const run = hay.indexOf(part);
  if (run < 0) return false;
  for (let index = 0; index < part.length; index += 1) pos[index] = run + index;
  return true;
}

/** The tightest window of an in-order match that starts at or after `from`. */
function subsequence(hay: string, part: string, from: number, pos: Int32Array): boolean {
  const length = part.length;
  let matched = 0;
  let end = -1;
  for (let index = from; index < hay.length; index += 1) {
    if (hay.charCodeAt(index) === part.charCodeAt(matched)) {
      matched += 1;
      if (matched === length) {
        end = index;
        break;
      }
    }
  }
  if (end < 0) return false;
  // Walk back from the end: the match that stays closest together.
  let at = length - 1;
  for (let index = end; index >= from && at >= 0; index -= 1) {
    if (hay.charCodeAt(index) === part.charCodeAt(at)) {
      pos[at] = index;
      at -= 1;
    }
  }
  return true;
}

/** Consecutive runs, the start of a path segment and the file name score higher; gaps cost. */
function scoreOf(hay: string, length: number, nameAt: number, pos: Int32Array): number {
  let score = 0;
  let before = -2;
  for (let index = 0; index < length; index += 1) {
    const at = pos[index] ?? 0;
    score += 1;
    if (at === before + 1) score += 5;
    if (at === 0 || at === nameAt || isSeparator(hay.charCodeAt(at - 1))) score += 6;
    if (at >= nameAt) score += 3;
    before = at;
  }
  const gaps = (pos[length - 1] ?? 0) - (pos[0] ?? 0) - (length - 1);
  return score - gaps * 0.3;
}

/** The parts of a query: split on spaces, lower case. */
export function partsOf(query: string): string[] {
  return lowered(query)
    .split(/\s+/u)
    .filter((part) => part !== "");
}

interface Line {
  readonly path: string;
  /** The path without its extension, lower case: the text a part is matched in. */
  readonly hay: string;
  /** Where the file name starts in `hay`. */
  readonly nameAt: number;
  /** The file name without its extension, as written. */
  readonly name: string;
}

function lineOf(path: string): Line {
  const bare = path.replace(MARKDOWN_EXTENSION, "");
  const nameAt = bare.lastIndexOf("/") + 1;
  return { path, hay: lowered(bare), nameAt, name: bare.slice(nameAt) };
}

/**
 * The notes whose path matches a query, best first, at most `limit`. With
 * nothing typed, the first notes in the order given.
 */
export function findNotes(paths: readonly string[], query: string, limit: number = FIND_LIMIT): readonly FoundNote[] {
  const lines = paths.map(lineOf);
  const parts = partsOf(query);
  if (parts.length === 0) return lines.slice(0, limit).map((line) => ({ path: line.path, name: line.name, marks: [] }));
  const pos = new Int32Array(256);
  const best: { score: number; length: number; line: Line }[] = [];
  for (const line of lines) {
    let score = 0;
    let ok = true;
    for (const part of parts) {
      if (part.length > pos.length || !locate(line.hay, part, line.nameAt, pos)) {
        ok = false;
        break;
      }
      score += scoreOf(line.hay, part.length, line.nameAt, pos);
    }
    if (!ok) continue;
    const length = line.path.length;
    // A bounded selection: only the best `limit` lines are ever kept in order.
    const worst = best[best.length - 1];
    if (best.length >= limit && worst !== undefined && (score < worst.score || (score === worst.score && length >= worst.length))) {
      continue;
    }
    let at = best.length;
    while (at > 0) {
      const above = best[at - 1];
      if (above === undefined || score < above.score || (score === above.score && length >= above.length)) break;
      at -= 1;
    }
    best.splice(at, 0, { score, length, line });
    if (best.length > limit) best.pop();
  }
  return best.map(({ line }) => ({ path: line.path, name: line.name, marks: marksOf(line, parts) }));
}

/** The characters of the name the parts matched, found again, in the name's own indexes. */
function marksOf(line: Line, parts: readonly string[]): readonly number[] {
  const marked = new Set<number>();
  const pos = new Int32Array(256);
  for (const part of parts) {
    if (part.length > pos.length || !locate(line.hay, part, line.nameAt, pos)) continue;
    for (let at = 0; at < part.length; at += 1) {
      const index = (pos[at] ?? 0) - line.nameAt;
      if (index >= 0) marked.add(index);
    }
  }
  return [...marked].sort((a, b) => a - b);
}
