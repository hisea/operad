/**
 * One proposed change to `.operad/project.json`, worked out and checked before
 * anyone is asked: the edits applied to the file's text, the result read by the
 * project settings reader, and the limits an agent may not loosen. Nothing is
 * written here.
 */

import { createHash } from "node:crypto";
import { messageOf } from "../platform/support.ts";
import {
  PROJECT_SETTINGS_FILE,
  ProjectSettingsError,
  projectSettingsFromText,
  type ResolvedProjectSettings,
} from "./project-settings.ts";
import { chainChangeLines } from "./settings-chains.ts";
import {
  applySettingsEdits,
  changedLines,
  SettingsEditError,
  type SettingsEdit,
} from "./settings-edit.ts";
import { looseningRefusal } from "./settings-limits.ts";
import { schemaProblems } from "./settings-schema.ts";

function parsed(text: string): unknown {
  return JSON.parse(text.trim().length === 0 ? "{}" : text);
}

/** A change that is refused, with the line its proposer reads. */
export class SettingsChangeRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettingsChangeRefused";
  }
}

/** A proposed change that passed every check, and what to show about it. */
export interface SettingsChange {
  /** The file's text now, and its text after the change. */
  readonly before: string;
  readonly after: string;
  /** The lines the change takes out and puts in. */
  readonly removed: readonly string[];
  readonly added: readonly string[];
  /** Before and after lines of each chain the change alters. */
  readonly chains: readonly string[];
}

/** A hash of a file's text, so a later write can tell whether the file is still the one proposed against. */
export function textHash(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function reading(text: string, projectPath: string): ResolvedProjectSettings {
  try {
    return projectSettingsFromText(text.trim().length === 0 ? "{}" : text, PROJECT_SETTINGS_FILE, projectPath);
  } catch (error) {
    if (error instanceof ProjectSettingsError) {
      throw new SettingsChangeRefused(
        `the project settings file "${PROJECT_SETTINGS_FILE}" ${error.message}`,
      );
    }
    throw error;
  }
}

/**
 * Works out one change to the file's text (empty when the file is missing).
 * Throws SettingsChangeRefused with the reader's own message when the result
 * is not valid settings, and with one line when it loosens a limit.
 */
export function workOutSettingsChange(
  text: string,
  edits: readonly SettingsEdit[],
  projectPath: string,
): SettingsChange {
  if (edits.length === 0) throw new SettingsChangeRefused("a change names at least one edit");
  const now = reading(text, projectPath);
  let after: string;
  try {
    after = applySettingsEdits(text, edits);
  } catch (error) {
    if (error instanceof SettingsEditError) throw new SettingsChangeRefused(error.message);
    throw new SettingsChangeRefused(messageOf(error));
  }
  if (after === text) {
    throw new SettingsChangeRefused("the file already says that: nothing changes");
  }
  const next = reading(after, projectPath);
  // The reader accepts old names and fills defaults; the schema is what the file may say.
  const known = new Set(schemaProblems(parsed(text)));
  const fresh = schemaProblems(parsed(after)).filter((problem) => !known.has(problem));
  if (fresh.length > 0) {
    throw new SettingsChangeRefused(
      `the project settings file "${PROJECT_SETTINGS_FILE}" breaks project.schema.json: ${fresh.join("; ")}`,
    );
  }
  const refusal = looseningRefusal(now, next);
  if (refusal !== undefined) throw new SettingsChangeRefused(refusal);
  const lines = changedLines(text, after);
  return {
    before: text,
    after,
    removed: lines.removed,
    added: lines.added,
    chains: chainChangeLines(now, next),
  };
}
