/** The findings block a review ends with (ADR 0002 D6). */

import { isRecord } from "../platform/support.ts";
import type { TaskFinding, TaskFindingSeverity } from "./types.ts";

const SEVERITIES: readonly TaskFindingSeverity[] = ["critical", "major", "minor", "nit"];

function isSeverity(value: unknown): value is TaskFindingSeverity {
  return typeof value === "string" && (SEVERITIES as readonly string[]).includes(value);
}

function isFinding(value: unknown): value is TaskFinding {
  if (!isRecord(value)) return false;
  return (
    isSeverity(value["severity"]) &&
    typeof value["file"] === "string" &&
    typeof value["line"] === "number" &&
    Number.isFinite(value["line"]) &&
    typeof value["summary"] === "string" &&
    typeof value["fix"] === "string"
  );
}

function parseFindings(content: string): readonly TaskFinding[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content.trim());
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed) || !parsed.every(isFinding)) return undefined;
  return parsed.map((finding) => ({
    severity: finding.severity,
    file: finding.file,
    line: finding.line,
    summary: finding.summary,
    fix: finding.fix,
  }));
}

interface FindingsCandidate {
  readonly start: number;
  readonly content: string;
}

interface TextSpan {
  readonly start: number;
  readonly end: number;
}

/** The spans of Markdown code fences, so wrappers inside code are not read. */
function codeFenceSpans(text: string): readonly TextSpan[] {
  const spans: TextSpan[] = [];
  let open: { readonly character: string; readonly length: number; readonly start: number } | undefined;
  for (const match of text.matchAll(/^[^\n]*$/gm)) {
    const line = match[0].replace(/\r$/, "");
    const start = match.index ?? 0;
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (open === undefined) {
      const marker = fence?.[1];
      if (marker !== undefined) {
        open = { character: marker.charAt(0), length: marker.length, start };
      }
      continue;
    }
    const marker = fence?.[1];
    if (
      marker !== undefined &&
      marker.charAt(0) === open.character &&
      marker.length >= open.length &&
      line.slice(fence?.[0].length ?? 0).trim().length === 0
    ) {
      spans.push({ start: open.start, end: start + line.length });
      open = undefined;
    }
  }
  if (open !== undefined) spans.push({ start: open.start, end: text.length });
  return spans;
}

function insideSpan(spans: readonly TextSpan[], at: number): boolean {
  return spans.some((span) => at >= span.start && at < span.end);
}

/** The index just past the JSON array starting at `start`, or undefined when unclosed. */
function arrayEnd(text: string, start: number): number | undefined {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const character = text.charAt(index);
    if (inString) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === "\"") inString = false;
      continue;
    }
    if (character === "\"") inString = true;
    else if (character === "[") depth += 1;
    else if (character === "]") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return undefined;
}

function findingsCandidates(result: string): readonly FindingsCandidate[] {
  const explicit: FindingsCandidate[] = [];
  const spans = codeFenceSpans(result);
  const fenced = /```findings[^\n]*\r?\n([\s\S]*?)```/g;
  for (const match of result.matchAll(fenced)) {
    explicit.push({ start: match.index ?? 0, content: match[1] ?? "" });
  }
  const tagged = /<findings>([\s\S]*?)<\/findings>/g;
  for (const match of result.matchAll(tagged)) {
    const start = match.index ?? 0;
    if (insideSpan(spans, start)) continue;
    explicit.push({ start, content: match[1] ?? "" });
  }
  const heading = /^[ \t]*findings[ \t]*\r?$/gm;
  for (const match of result.matchAll(heading)) {
    const start = match.index ?? 0;
    if (insideSpan(spans, start)) continue;
    let cursor = start + match[0].length;
    while (cursor < result.length && /\s/.test(result.charAt(cursor))) cursor += 1;
    if (result.charAt(cursor) !== "[") continue;
    const end = arrayEnd(result, cursor);
    explicit.push({
      start,
      content: end === undefined ? result.slice(cursor) : result.slice(cursor, end),
    });
  }
  if (explicit.length > 0) return explicit;
  const json: FindingsCandidate[] = [];
  const jsonFenced = /```json[^\n]*\r?\n([\s\S]*?)```/g;
  for (const match of result.matchAll(jsonFenced)) {
    const content = match[1] ?? "";
    const findings = parseFindings(content);
    if (findings === undefined || findings.length === 0) continue;
    json.push({ start: match.index ?? 0, content });
  }
  return json;
}

/**
 * The last findings block of a result, parsed, or undefined when none parses.
 * It reads a fenced `findings` block, a `<findings>...</findings>` block and a
 * line with only `findings` followed by an array. When there is none of those,
 * it reads the last fenced `json` block whose content is a non-empty array of
 * findings; any other json block is no candidate. An explicit block always
 * wins over a json block, wherever each stands.
 */
export function parseFindingsBlock(result: string): readonly TaskFinding[] | undefined {
  const candidates = findingsCandidates(result);
  let last: FindingsCandidate | undefined;
  for (const candidate of candidates) {
    if (last === undefined || candidate.start >= last.start) last = candidate;
  }
  if (last === undefined) return undefined;
  return parseFindings(last.content);
}
