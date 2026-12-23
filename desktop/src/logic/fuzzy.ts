// The fuzzy search of the old terminal app's command palette (its `fuzzyScore`, `matchPositions` and the scoring they
// share, in packages/tui of the old repository), copied here with its tests. A space in the query separates words that
// may match in any order; each word is a subsequence of the text, best where it starts a word. The one change: the
// text is split in code points, where the old app split it in grapheme clusters, so the module needs no segmenter.

/** What is searched: the name a person reads, the group it is listed under and one more line (the id of a model). */
export interface FuzzyEntry {
  readonly name: string;
  readonly group: string;
  readonly title: string;
}

/** The characters after which a letter starts a word. */
const WORD_BREAKS = ":-. /";

const HIT = 1;
const RUN = 4;
const WORD_START = 10;

/** The best way `word` is a subsequence of `text`: its score (higher is better) and where it matched. */
function matchWord(
  word: readonly string[],
  text: readonly string[],
): { readonly score: number; readonly at: readonly number[] } | undefined {
  const n = text.length;
  const m = word.length;
  if (m === 0) return { score: 0, at: [] };
  if (m > n) return undefined;
  const start = (i: number): boolean => i === 0 || WORD_BREAKS.includes(text[i - 1] ?? "");
  // best[j][i]: the best score with word[j] matched at text[i]; from[j][i] is the previous index.
  const best: number[][] = [];
  const from: number[][] = [];
  for (let j = 0; j < m; j++) {
    const row: number[] = new Array<number>(n).fill(-1);
    const back: number[] = new Array<number>(n).fill(-1);
    for (let i = j; i < n; i++) {
      if (text[i] !== word[j]) continue;
      const own = HIT + (start(i) ? WORD_START : 0);
      if (j === 0) {
        row[i] = own;
        continue;
      }
      const previous = best[j - 1] ?? [];
      let top = -1;
      let topAt = -1;
      for (let k = j - 1; k < i; k++) {
        const base = previous[k] ?? -1;
        if (base < 0) continue;
        const value = base + (k === i - 1 ? RUN : 0);
        if (value > top) {
          top = value;
          topAt = k;
        }
      }
      if (topAt >= 0) {
        row[i] = top + own;
        back[i] = topAt;
      }
    }
    best.push(row);
    from.push(back);
  }
  const last = best[m - 1] ?? [];
  let end = -1;
  for (let i = 0; i < n; i++) {
    // An earlier end wins a tie, so the match sits near the start.
    if ((last[i] ?? -1) > (last[end] ?? -1)) end = i;
  }
  if (end < 0) return undefined;
  const at: number[] = [];
  for (let j = m - 1, i = end; j >= 0; j--) {
    at.unshift(i);
    i = from[j]?.[i] ?? -1;
  }
  return { score: last[end] ?? 0, at };
}

function unitsOf(text: string): string[] {
  return [...text.toLowerCase()];
}

function wordsOf(query: string): string[][] {
  return query
    .split(/\s+/)
    .filter((word) => word !== "")
    .map(unitsOf);
}

/** Above any word score, so a match never goes negative (-1 means no match). */
const FUZZY_BASE = 100000;

/**
 * Does `query` match `name`? A space in the query separates words that may
 * match in any order; each word is a subsequence, best where it starts a word.
 * Lower is better; -1 is no match.
 */
export function fuzzyScore(query: string, name: string): number {
  const words = wordsOf(query);
  if (words.length === 0) return 0;
  const text = unitsOf(name);
  let total = 0;
  for (const word of words) {
    const found = matchWord(word, text);
    if (found === undefined) return -1;
    total += found.score;
  }
  return Math.max(0, FUZZY_BASE - total * 10) + text.length;
}

/** The matches of one entry: its rank (higher first) and the characters of its name that matched. */
function matchEntry(
  words: readonly (readonly string[])[],
  entry: FuzzyEntry,
): { readonly score: number; readonly name: readonly number[] } | undefined {
  const fields = [
    { units: unitsOf(entry.name), bonus: 2000, name: true },
    { units: unitsOf(entry.group), bonus: 1000, name: false },
    { units: unitsOf(entry.title), bonus: 0, name: false },
  ];
  let score = 0;
  const marked = new Set<number>();
  for (const word of words) {
    let top: { score: number; at: readonly number[]; name: boolean } | undefined;
    for (const field of fields) {
      const found = matchWord(word, field.units);
      if (found === undefined) continue;
      const value = found.score + field.bonus;
      if (top === undefined || value > top.score) top = { score: value, at: found.at, name: field.name };
    }
    if (top === undefined) return undefined;
    score += top.score;
    if (top.name) for (const index of top.at) marked.add(index);
  }
  return { score, name: [...marked].sort((a, b) => a - b) };
}

/** The positions (code point indexes) in an entry's name that `query` matched. */
export function matchPositions(query: string, entry: FuzzyEntry): readonly number[] {
  return matchEntry(wordsOf(query), entry)?.name ?? [];
}

/**
 * Cuts `text` into runs of marked and unmarked characters, `marks` counted by code point or by UTF-16 code unit.
 */
export function markedRuns(
  text: string,
  marks: readonly number[],
  units: "codePoint" | "codeUnit" = "codePoint",
): readonly { readonly text: string; readonly marked: boolean }[] {
  const set = new Set(marks);
  const runs: { text: string; marked: boolean }[] = [];
  const add = (char: string, at: number): void => {
    const marked = set.has(at);
    const last = runs[runs.length - 1];
    if (last !== undefined && last.marked === marked) last.text += char;
    else runs.push({ text: char, marked });
  };
  if (units === "codeUnit") for (let at = 0; at < text.length; at += 1) add(text[at] ?? "", at);
  else [...text].forEach((char, at) => add(char, at));
  return runs;
}

/** How well an entry matches `query` (higher first), or undefined when a word of the query matches none of its three texts. */
export function entryScore(query: string, entry: FuzzyEntry): number | undefined {
  return matchEntry(wordsOf(query), entry)?.score;
}
