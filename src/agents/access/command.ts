/**
 * Splits a `bash` command into parts and matches the parts against
 * `denyCommands` rules. The tables are in `../README.md`.
 */

/** One command between operators; `sep` is the operator before it ("" for the first). */
export interface Part {
  readonly sep: string;
  readonly words: readonly string[];
  readonly text: string;
}

export interface Scan {
  readonly parts: readonly Part[];
  /** The first command or process substitution seen outside single quotes. */
  readonly substitution: string | undefined;
  /** An extended glob (`@(a|b)`, `!(a)`, `+(a)`) was seen outside quotes; the shell may expand it to any path. */
  readonly extglob: boolean;
  /** A `$'…'` word with escapes was seen; its characters are not decoded. */
  readonly ansiC: boolean;
}

const WHITESPACE = new Set([" ", "\t", "\r"]);

export function scan(command: string): Scan {
  const parts: Part[] = [];
  let substitution: string | undefined;
  let extglob = false;
  let ansiC = false;
  let words: string[] = [];
  let word: string | undefined;
  let sep = "";
  let start = 0;

  const endWord = (): void => {
    if (word !== undefined) words.push(word);
    word = undefined;
  };
  const endPart = (end: number, next: string, nextStart: number): void => {
    endWord();
    if (words.length > 0) parts.push({ sep, words, text: command.slice(start, end).trim() });
    words = [];
    sep = next;
    start = nextStart;
  };
  const note = (form: string): void => {
    substitution ??= form;
  };

  let i = 0;
  while (i < command.length) {
    const ch = command.charAt(i);
    const next = command.charAt(i + 1);
    if (ch === "$" && next === "'") {
      let end = i + 2;
      while (end < command.length && command.charAt(end) !== "'") end += command.charAt(end) === "\\" ? 2 : 1;
      const content = command.slice(i + 2, end);
      if (content.includes("\\")) ansiC = true;
      word = (word ?? "") + content;
      i = end + 1;
      continue;
    }
    if (ch === "'") {
      const close = command.indexOf("'", i + 1);
      const end = close === -1 ? command.length : close;
      word = (word ?? "") + command.slice(i + 1, end);
      i = end + 1;
      continue;
    }
    if (ch === '"') {
      word ??= "";
      i += 1;
      while (i < command.length && command.charAt(i) !== '"') {
        const inner = command.charAt(i);
        if (inner === "\\" && i + 1 < command.length) {
          const escaped = command.charAt(i + 1);
          word += '"\\`$'.includes(escaped) ? escaped : `\\${escaped}`;
          i += 2;
          continue;
        }
        if (inner === "`") note("`");
        if (inner === "$" && command.charAt(i + 1) === "(") note("$(");
        word += inner;
        i += 1;
      }
      i += 1;
      continue;
    }
    if (ch === "\\") {
      if (next === "\n") {
        i += 2;
        continue;
      }
      if (i + 1 < command.length) word = (word ?? "") + next;
      i += 2;
      continue;
    }
    if (ch === "`") {
      note("`");
      word = (word ?? "") + ch;
      i += 1;
      continue;
    }
    if (ch === "$" && next === "(") {
      note("$(");
      word = (word ?? "") + ch;
      i += 1;
      continue;
    }
    if ((ch === "<" || ch === ">") && next === "(") {
      note(`${ch}(`);
      word = (word ?? "") + ch;
      i += 1;
      continue;
    }
    if (ch === "(" && word !== undefined && "@!+?*".includes(word.slice(-1)) && word.length > 0) {
      let depth = 0;
      let end = i;
      for (; end < command.length; end += 1) {
        const c = command.charAt(end);
        if (c === "(") depth += 1;
        if (c === ")" && --depth === 0) break;
      }
      extglob = true;
      word += command.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    if (WHITESPACE.has(ch)) {
      endWord();
      i += 1;
      continue;
    }
    if (ch === "&" && (command.charAt(i - 1) === ">" || command.charAt(i - 1) === "<" || next === ">")) {
      word = (word ?? "") + ch; // 2>&1 and &> are redirections, not operators
      i += 1;
      continue;
    }
    if (ch === "&" && next === "&") {
      endPart(i, "&&", i + 2);
      i += 2;
      continue;
    }
    if (ch === "|" && (next === "|" || next === "&")) {
      endPart(i, `|${next}`, i + 2);
      i += 2;
      continue;
    }
    if (ch === "|" || ch === ";" || ch === "&" || ch === "\n" || ch === "(" || ch === ")") {
      endPart(i, ch === "\n" ? ";" : ch, i + 1);
      i += 1;
      continue;
    }
    word = (word ?? "") + ch;
    i += 1;
  }
  endPart(command.length, "", command.length);
  return { parts, substitution, extglob, ansiC };
}

const WRAPPERS = new Set(["env", "command", "exec", "nohup", "time", "builtin", "sudo", "doas"]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

export function baseName(word: string): string {
  const slash = word.lastIndexOf("/");
  return slash === -1 ? word : word.slice(slash + 1);
}

function skipAssignments(words: readonly string[]): readonly string[] {
  let index = 0;
  while (index < words.length && ASSIGNMENT.test(words.at(index) ?? "")) index += 1;
  return words.slice(index);
}

/** The part's words as the part itself, then after each wrapper in front. */
export function levels(words: readonly string[]): ReadonlyArray<readonly string[]> {
  const result: Array<readonly string[]> = [];
  let current = skipAssignments(words);
  while (current.length > 0) {
    result.push(current);
    if (!WRAPPERS.has(baseName(current.at(0) ?? ""))) break;
    let rest = current.slice(1);
    for (;;) {
      const first = rest.at(0);
      if (first === undefined || !(first.startsWith("-") || ASSIGNMENT.test(first))) break;
      rest = rest.slice(1);
    }
    current = rest;
  }
  return result;
}

const CLUSTER = /^-[A-Za-z0-9]+$/;

function letters(args: readonly string[]): Set<string> {
  const found = new Set<string>();
  for (const arg of args) {
    if (CLUSTER.test(arg)) for (const letter of arg.slice(1)) found.add(letter);
  }
  return found;
}

const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
const INLINE_E = new Set(["node", "bun", "osascript"]);
const FIND_EXEC = new Set(["-exec", "-execdir", "-ok", "-okdir"]);

/** Find tests whose argument is a filter pattern, not a path find reads. */
const FIND_FILTER = new Set([
  "-path",
  "-ipath",
  "-wholename",
  "-iwholename",
  "-name",
  "-iname",
  "-lname",
  "-ilname",
  "-regex",
  "-iregex",
]);

/** Find primaries and operators that take no argument. */
const FIND_ZERO = new Set([
  "!", "-not", "-a", "-and", "-o", "-or", ",", "(", ")",
  "-true", "-false", "-empty", "-readable", "-writable", "-executable",
  "-nouser", "-nogroup", "-acl", "-xattr",
  "-delete", "-ls", "-print", "-print0", "-prune", "-quit",
  "-daystart", "-depth", "-d", "-follow", "-ignore_readdir_race", "-noignore_readdir_race",
  "-mount", "-noleaf", "-nowarn", "-warn", "-xdev",
]);

/** Find primaries that take one argument. */
const FIND_ONE = new Set([
  ...FIND_FILTER,
  "-amin", "-anewer", "-atime", "-cmin", "-cnewer", "-ctime", "-mmin", "-mtime",
  "-Bmin", "-Bnewer", "-Btime", "-Bused", "-Bwtime",
  "-gid", "-group", "-uid", "-user", "-inum", "-links",
  "-perm", "-size", "-type", "-xtype", "-used", "-samefile", "-fstype", "-context",
  "-newer", "-flags", "-xattrname",
  "-maxdepth", "-mindepth", "-regextype", "-files0-from",
  "-printf", "-fprint", "-fprint0", "-fls",
]);

/** Find actions that take two arguments. */
const FIND_TWO = new Set(["-fprintf"]);

/** `-newerXY`, whose two-letter suffix names the timestamps to compare. */
const FIND_NEWER_XY = /^-newer[A-Za-z]{2}$/;

/** A shell redirection word, with any target glued to the operator. */
const FIND_REDIRECT = /^(?:\d*|&)(?:<<<|<<-|<<|>>|<>|>\||>&|<&|>|<)(.*)$/;

/** How many words a redirection token takes, or 0 when the word is none. */
function findRedirection(words: readonly string[], at: number): number {
  const match = FIND_REDIRECT.exec(words[at] ?? "");
  if (match === null) return 0;
  return (match[1] ?? "").length > 0 ? 1 : 2;
}

/** One find argument word with its position in the part's words. */
interface FindWord {
  readonly word: string;
  readonly index: number;
}

/** The words after find, with redirections and their separate targets removed. */
function findWords(words: readonly string[], start: number): FindWord[] {
  const result: FindWord[] = [];
  let at = start;
  while (at < words.length) {
    const redirection = findRedirection(words, at);
    if (redirection > 0) {
      at += redirection;
      continue;
    }
    result.push({ word: words[at] ?? "", index: at });
    at += 1;
  }
  return result;
}

interface FindExpression {
  /** Indices of filter pattern words, which are not paths find reads. */
  readonly filters: ReadonlySet<number>;
  /** Ranges of words after an exec action, before its `;` or `+` terminator. */
  readonly execs: ReadonlyArray<readonly [number, number]>;
  /** An unknown primary was met, so later words are judged as paths. */
  readonly fallback: boolean;
}

/** The index after a part's leading assignments and wrappers, when it runs `find`. */
function findStart(words: readonly string[]): number | undefined {
  let index = 0;
  while (index < words.length && ASSIGNMENT.test(words[index] ?? "")) index += 1;
  while (index < words.length) {
    const name = baseName(words[index] ?? "");
    if (name === "find") return index + 1;
    if (!WRAPPERS.has(name)) return undefined;
    index += 1;
    while (index < words.length) {
      const word = words[index] ?? "";
      if (word.startsWith("-") || ASSIGNMENT.test(word)) index += 1;
      else break;
    }
  }
  return undefined;
}

/** Find's filter arguments and exec action ranges, in expression order. */
function findExpression(words: readonly string[]): FindExpression {
  const filters = new Set<number>();
  const execs: Array<readonly [number, number]> = [];
  const start = findStart(words);
  if (start === undefined) return { filters, execs, fallback: false };
  const tokens = findWords(words, start);
  let at = 0;
  // Global options before the start paths.
  while (at < tokens.length) {
    const word = tokens[at]?.word ?? "";
    if (word === "-H" || word === "-L" || word === "-P") {
      at += 1;
      continue;
    }
    if (word === "-D") {
      at += 2;
      continue;
    }
    if (/^-O\d*$/.test(word)) {
      at += 1;
      continue;
    }
    break;
  }
  // Start paths come before the first expression token.
  while (at < tokens.length) {
    const word = tokens[at]?.word ?? "";
    if (word === "!" || word === "(" || word === ")" || word === "," || word.startsWith("-")) break;
    at += 1;
  }
  while (at < tokens.length) {
    const word = tokens[at]?.word ?? "";
    if (FIND_EXEC.has(word)) {
      const argsStartToken = at + 1;
      let endToken = argsStartToken;
      while (endToken < tokens.length) {
        const token = tokens[endToken]?.word ?? "";
        const prev = tokens[endToken - 1]?.word;
        const plusTerminator = token === "+" && (prev === "{}" || endToken === tokens.length - 1);
        if (token === ";" || plusTerminator) break;
        endToken += 1;
      }
      const argsStart = tokens[argsStartToken]?.index ?? words.length;
      const end = tokens[endToken]?.index ?? words.length;
      execs.push([argsStart, end]);
      at = endToken < tokens.length ? endToken + 1 : endToken;
      continue;
    }
    if (FIND_FILTER.has(word)) {
      const operand = tokens[at + 1];
      if (operand !== undefined) filters.add(operand.index);
      at += 2;
      continue;
    }
    if (FIND_TWO.has(word)) {
      at += 3;
      continue;
    }
    if (FIND_ONE.has(word) || FIND_NEWER_XY.test(word)) {
      at += 2;
      continue;
    }
    if (FIND_ZERO.has(word)) {
      at += 1;
      continue;
    }
    return { filters, execs, fallback: true };
  }
  return { filters, execs, fallback: false };
}

/** The indices of a part's words that are find filter patterns rather than paths. */
export function findFilterWords(words: readonly string[]): ReadonlySet<number> {
  return findExpression(words).filters;
}

/** The inline-code form a part runs at one wrapper level, or undefined. */
function inlineForm(words: readonly string[]): string | undefined {
  const name = baseName(words.at(0) ?? "");
  const args = words.slice(1);
  if (SHELLS.has(name) && letters(args).has("c")) return `${name} -c`;
  if (/^python[0-9.]*$/.test(name) && letters(args).has("c")) return `${name} -c`;
  if (INLINE_E.has(name) && letters(args).has("e")) return `${name} -e`;
  if (name === "find") {
    const hit = args.find((arg) => FIND_EXEC.has(arg));
    if (hit !== undefined) return `find ${hit}`;
  }
  if (name === "xargs" || name === "eval") return name;
  return undefined;
}

export function inlineFormOf(part: Part): string | undefined {
  for (const level of levels(part.words)) {
    const form = inlineForm(level);
    if (form !== undefined) return form;
  }
  return undefined;
}

/** The argument of the first option whose single-dash letters include `letter`. */
function optionArgument(args: readonly string[], letter: string): string | undefined {
  const at = args.findIndex((arg) => CLUSTER.test(arg) && arg.slice(1).includes(letter));
  return at === -1 ? undefined : args[at + 1];
}

/** The index of the `)` that closes the `(` at `open`, or -1. */
function closingParen(text: string, open: number): number {
  let depth = 0;
  let i = open;
  while (i < text.length) {
    const c = text.charAt(i);
    if (c === "'") {
      const close = text.indexOf("'", i + 1);
      if (close === -1) return -1;
      i = close + 1;
      continue;
    }
    if (c === '"') {
      i += 1;
      while (i < text.length && text.charAt(i) !== '"') i += text.charAt(i) === "\\" ? 2 : 1;
      i += 1;
      continue;
    }
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "(") depth += 1;
    if (c === ")" && --depth === 0) return i;
    i += 1;
  }
  return -1;
}

/** The text inside each command, process or backtick substitution, outside single quotes. */
function substitutionContents(command: string): string[] {
  const found: string[] = [];
  let i = 0;
  while (i < command.length) {
    const c = command.charAt(i);
    const next = command.charAt(i + 1);
    if (c === "'") {
      const close = command.indexOf("'", i + 1);
      if (close === -1) return found;
      i = close + 1;
      continue;
    }
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "`") {
      const close = command.indexOf("`", i + 1);
      if (close === -1) return found;
      found.push(command.slice(i + 1, close));
      i = close + 1;
      continue;
    }
    if ((c === "$" || c === "<" || c === ">") && next === "(") {
      const close = closingParen(command, i + 1);
      if (close === -1) return found;
      found.push(command.slice(i + 2, close));
      i = close + 1;
      continue;
    }
    i += 1;
  }
  return found;
}

/**
 * What a command's inline code or shell substitutions plainly contain, for a
 * deny check where the matcher lets their effect through (ADR 0025 D8, D9).
 */
export function unreadableContentsOf(command: string, parts: readonly Part[]): string[] {
  const found: string[] = [];
  const add = (text: string | undefined): void => {
    if (text !== undefined && text.trim().length > 0 && !found.includes(text)) found.push(text);
  };
  for (const part of parts) {
    for (const level of levels(part.words)) {
      const name = baseName(level.at(0) ?? "");
      const args = level.slice(1);
      if ((SHELLS.has(name) || /^python[0-9.]*$/.test(name)) && letters(args).has("c")) {
        add(optionArgument(args, "c"));
      } else if (INLINE_E.has(name) && letters(args).has("e")) {
        add(optionArgument(args, "e"));
      } else if (name === "find") {
        const expression = findExpression(level);
        if (expression.fallback) {
          const at = args.findIndex((arg) => FIND_EXEC.has(arg));
          if (at !== -1) add(args.slice(at + 1).join(" "));
        } else {
          for (const [start, end] of expression.execs) add(level.slice(start, end).join(" "));
        }
      } else if (name === "xargs" || name === "eval") {
        add(args.join(" "));
      }
    }
  }
  for (const content of substitutionContents(command)) add(content);
  return found;
}

function glob(pattern: string): RegExp {
  const source = pattern
    .split("*")
    .map((piece) => piece.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}$`);
}

interface Segment {
  readonly command: RegExp;
  readonly conditions: readonly string[];
}

export interface Rule {
  readonly text: string;
  readonly segments: readonly Segment[];
}

export function parseRule(text: string): Rule | undefined {
  const segments: Segment[] = [];
  for (const piece of text.split("|")) {
    const words = piece.split(/\s+/).filter((w) => w.length > 0 && w !== "…" && w !== "...");
    const first = words.at(0);
    if (first === undefined) return undefined;
    segments.push({ command: glob(first), conditions: words.slice(1) });
  }
  return { text, segments };
}

function trimSlash(arg: string): string {
  return arg.length > 1 ? arg.replace(/\/+$/, "") || "/" : arg;
}

function segmentMatches(segment: Segment, words: readonly string[]): boolean {
  if (!segment.command.test(baseName(words.at(0) ?? ""))) return false;
  const args = words.slice(1);
  const found = letters(args);
  return segment.conditions.every((condition) => {
    if (CLUSTER.test(condition)) return [...condition.slice(1)].every((letter) => found.has(letter));
    const pattern = glob(condition);
    return args.some((arg) => pattern.test(arg) || pattern.test(trimSlash(arg)));
  });
}

function partMatches(segment: Segment, part: Part): boolean {
  return levels(part.words).some((level) => segmentMatches(segment, level));
}

/** Whether the rule matches the parts starting at `from`. */
function matchesAt(rule: Rule, parts: readonly Part[], from: number): boolean {
  return rule.segments.every((segment, offset) => {
    const part = parts[from + offset];
    if (part === undefined) return false;
    if (offset > 0 && part.sep !== "|" && part.sep !== "|&") return false;
    return partMatches(segment, part);
  });
}

/** The text of the matched parts for the first rule that matches, or undefined. */
export function findDenied(
  rules: readonly Rule[],
  parts: readonly Part[],
): { readonly text: string; readonly rule: string } | undefined {
  for (let from = 0; from < parts.length; from += 1) {
    for (const rule of rules) {
      if (!matchesAt(rule, parts, from)) continue;
      const matched = parts.slice(from, from + rule.segments.length);
      return { text: matched.map((p) => p.text).join(" | "), rule: rule.text };
    }
  }
  return undefined;
}
