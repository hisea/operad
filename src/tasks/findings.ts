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

/** The last fenced findings block of a result, parsed, or undefined when none parses. */
export function parseFindingsBlock(result: string): readonly TaskFinding[] | undefined {
  let last: string | undefined;
  const pattern = /```findings[^\n]*\r?\n([\s\S]*?)```/g;
  for (const match of result.matchAll(pattern)) {
    last = match[1];
  }
  if (last === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(last.trim());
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
