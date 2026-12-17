/**
 * The brief of a project's tasks (ADR 0002 D2, D9): the standing part of a
 * task's first message, in `.operad/brief/`. The server ships a default for
 * work tasks and for review tasks, writes it into a project that has none,
 * and reads the project's copy from its main checkout when a task opens.
 */

import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { errorCode, isMissingFile, messageOf } from "../platform/support.ts";

export type BriefKind = "work" | "review";

export const BRIEF_WORK_PATH = ".operad/brief/work.md";
export const BRIEF_REVIEW_PATH = ".operad/brief/review.md";

/** What separates the opener's text from the brief in the first message. */
export const BRIEF_SEPARATOR = "\n\n---\n\n";

const BRIEF_PATHS: Readonly<Record<BriefKind, string>> = {
  work: BRIEF_WORK_PATH,
  review: BRIEF_REVIEW_PATH,
};

export const BRIEF_KINDS: readonly BriefKind[] = ["work", "review"];

/** The path a brief kind has inside a project, relative to its folder. */
export function briefPath(kind: BriefKind): string {
  return BRIEF_PATHS[kind];
}

/** Where the server ships the default brief for a kind. */
export function defaultBriefPath(kind: BriefKind): string {
  return join(import.meta.dir, "brief", `${kind}.md`);
}

/** The default brief text the server ships for a kind. */
export function defaultBrief(kind: BriefKind): string {
  return readFileSync(defaultBriefPath(kind), "utf8");
}

/** The full path of a project's brief file. */
export function projectBriefPath(projectPath: string, kind: BriefKind): string {
  return join(projectPath, ...briefPath(kind).split("/"));
}

/**
 * Reads a project's brief from its main checkout. A missing or unreadable file
 * falls back to the default the server ships, so a task still opens.
 */
export function readProjectBrief(projectPath: string, kind: BriefKind): string {
  try {
    return readFileSync(projectBriefPath(projectPath, kind), "utf8");
  } catch {
    return defaultBrief(kind);
  }
}

/** A task's first message: the opener's text, a separator, then the brief. */
export interface ComposedBrief {
  readonly message: string;
  readonly brief: string;
}

export function composeBrief(
  projectPath: string,
  kind: BriefKind,
  openerText: string,
): ComposedBrief {
  return {
    message: `${openerText}${BRIEF_SEPARATOR}${readProjectBrief(projectPath, kind)}`,
    brief: briefPath(kind),
  };
}

function writeNewFile(path: string, text: string): boolean {
  mkdirSync(dirname(path), { recursive: true });
  let file: number;
  try {
    file = openSync(path, "wx");
  } catch (error) {
    if (errorCode(error) === "EEXIST") return false;
    throw error;
  }
  try {
    writeSync(file, text);
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
  return true;
}

/**
 * Puts the default briefs into a project that has none. An existing file is
 * never overwritten. Returns the relative paths that were written.
 */
export function ensureProjectBriefs(
  projectPath: string,
  log?: ((message: string) => void) | undefined,
): readonly string[] {
  if (!existsSync(projectPath) || !statSync(projectPath).isDirectory()) return [];
  const written: string[] = [];
  for (const kind of BRIEF_KINDS) {
    const target = projectBriefPath(projectPath, kind);
    if (existsSync(target)) continue;
    if (writeNewFile(target, defaultBrief(kind))) written.push(briefPath(kind));
  }
  if (written.length > 0) {
    const files = written.length === 1 ? written[0] : `${written[0]} and ${written[1]}`;
    log?.(
      `wrote ${files} in ${projectPath}; commit ${written.length === 1 ? "it" : "them"}`,
    );
  }
  return written;
}

/** Whether a project's brief files are both there and readable, for doctor. */
export interface BriefReadStatus {
  readonly ok: boolean;
  readonly detail: string;
}

export function checkProjectBriefs(projectPath: string): BriefReadStatus {
  const problems: string[] = [];
  for (const kind of BRIEF_KINDS) {
    const path = projectBriefPath(projectPath, kind);
    try {
      readFileSync(path, "utf8");
    } catch (error) {
      problems.push(
        isMissingFile(error)
          ? `${briefPath(kind)} is missing`
          : `${briefPath(kind)} cannot be read: ${messageOf(error)}`,
      );
    }
  }
  if (problems.length > 0) return { ok: false, detail: problems.join("; ") };
  return {
    ok: true,
    detail: `${BRIEF_WORK_PATH} and ${BRIEF_REVIEW_PATH} are readable`,
  };
}
