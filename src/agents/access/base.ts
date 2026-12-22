/**
 * The small helpers and types the access matcher needs. The helpers live in
 * the platform layer, so the module depends on nothing outside the package.
 */

import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { isMissingFile, isRecord, messageOf } from "../../platform/support.ts";

export { isMissingFile, isRecord, messageOf };

/** One line: whitespace collapsed, and cut with an ellipsis when a limit is given. */
export function oneLine(
  text: string,
  limit: number = Number.POSITIVE_INFINITY,
  trimCut = false,
): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= limit) return flat;
  const cut = flat.slice(0, limit - 1);
  return `${trimCut ? cut.trimEnd() : cut}…`;
}

/** Text cut to at most `max` characters, with an ellipsis at the cut. */
export function cut(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** Who a person input came from. */
export interface Actor {
  readonly via: string;
  readonly id: string;
}

/** What one choice of a question is. */
export interface ChoiceInfo {
  readonly label?: string | undefined;
  readonly hint?: string | undefined;
  readonly role?: "primary" | "destructive" | undefined;
  readonly note?: "optional" | "required" | undefined;
}

/** One answer a form's question offers. */
export interface AskQuestionChoice {
  readonly label: string;
  readonly description?: string | undefined;
}

/** One question a person is asked. */
export interface AskQuestion {
  readonly id: string;
  readonly text: string;
  readonly body?: string | undefined;
  readonly header?: string | undefined;
  readonly choices?: readonly AskQuestionChoice[] | undefined;
  readonly multiple?: boolean | undefined;
  readonly freeText?: boolean | undefined;
}

/** A person's answer to one question of a form. */
export interface AskQuestionAnswer {
  readonly id: string;
  readonly choices?: readonly string[] | undefined;
  readonly text?: string | undefined;
  readonly skipped?: true | undefined;
}

/** What a caller asks a person. */
export interface AskRequest {
  readonly prompt: string;
  readonly choices?: readonly string[] | undefined;
  readonly choiceInfo?: Readonly<Record<string, ChoiceInfo>> | undefined;
  readonly questions?: readonly AskQuestion[] | undefined;
  readonly command?: string | undefined;
  readonly graceSecs?: number | undefined;
  readonly onTimeout?: "waiting" | "reject_once" | undefined;
  readonly resume?: unknown;
}

/** A person's answer. */
export interface AskAnswer {
  readonly choice: string | undefined;
  readonly note?: string | undefined;
  readonly actor?: Actor | undefined;
  readonly rejected?: boolean | undefined;
  readonly answers?: readonly AskQuestionAnswer[] | undefined;
}

/** Where a write goes outside operad: one call's target and its content. */
export interface OutwardWrite {
  readonly kind: "channel" | "mail" | "post" | "repository" | "service" | "command";
  readonly target: string;
  readonly content?: string | undefined;
  readonly owner?: boolean | undefined;
}

/** The outward writes of one call, or none. */
export type OutwardWrites = OutwardWrite | readonly OutwardWrite[] | undefined;

/** Names the target of one call a step or action writes outward. */
export type OutwardTargets = (input: unknown) => OutwardWrites;

/** A named definition a target grant is bound to; only its name and content matter here. */
export interface FlowDefinition {
  readonly name: string;
  readonly [key: string]: unknown;
}

/** The first of `names` that is a non-empty string in a tool call's arguments. */
export function firstString(args: Record<string, unknown>, ...names: readonly string[]): string | undefined {
  for (const name of names) {
    const value = args[name];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}

/** One profile path as the absolute path a harness's own settings read. */
export function absolutePath(path: string, cwd: string): string | undefined {
  if (path.length === 0) return undefined;
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return join(homedir(), path.slice(2));
  return resolve(cwd, path);
}

export function within(path: string, parent: string): boolean {
  return path === parent || path.startsWith(`${parent}${sep}`);
}
