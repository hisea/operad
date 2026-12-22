// What a model is called on screen: the name its agent gave it, beside the value operad stores and sends. A server
// sends the values with options that carry a value and a name each; an older server sends the values alone. The
// logic is plain, shared by the desktop and the phone.
import type { AgentOption } from "../api/operad-api";

/** The part of a model value after its last slash, or the value itself when it has none. */
function shortValue(value: string): string {
  const slash = value.lastIndexOf("/");
  return slash < 0 ? value : value.slice(slash + 1);
}

/** One model as a view reads it: its stored value and, when the agent gave one, the name to show. */
export interface ModelNameEntry {
  readonly value: string;
  readonly displayName?: string;
}

/** What a row or a button shows of a model: its visible label, the value shown beside it when names repeat, and the full value for a tooltip. */
export interface ModelLabel {
  readonly label: string;
  readonly detail?: string;
  readonly tooltip: string;
}

/** The longest model name shown, in characters; a longer one is cut. */
export const MODEL_NAME_MAX = 80;

/** A model name as one trimmed line of at most MODEL_NAME_MAX characters; empty is none. */
export function cleanModelName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const line = value
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Cf}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (line === "") return undefined;
  const cut = [...line].slice(0, MODEL_NAME_MAX).join("").trim();
  return cut === "" ? undefined : cut;
}

/** The models a server answer or a settings form lists, in the agent's order, each with the name the agent gave when one is there. */
export function modelEntriesOf(source: Pick<AgentOption, "models" | "modelOptions"> | undefined): readonly ModelNameEntry[] {
  if (source === undefined) return [];
  const names = new Map<string, string>();
  for (const option of source.modelOptions ?? []) {
    const value = option.value.trim();
    const displayName = cleanModelName(option.displayName);
    if (value !== "" && displayName !== undefined) names.set(value, displayName);
  }
  return source.models.flatMap((raw) => {
    const value = raw.trim();
    if (value === "") return [];
    const displayName = names.get(value);
    return [{ value, ...(displayName === undefined ? {} : { displayName }) }];
  });
}

/** The entry of one model value, if the list has it. */
export function modelEntryOf(entries: readonly ModelNameEntry[], value: string | undefined): ModelNameEntry | undefined {
  return value === undefined ? undefined : entries.find((entry) => entry.value === value);
}

/** The display name of one model value from its options or an explicit name beside the value. */
export function modelDisplayNameOfValue(
  value: string | undefined,
  entries: readonly ModelNameEntry[] = [],
  explicitName?: string,
): string | undefined {
  if (value === undefined) return cleanModelName(explicitName);
  return cleanModelName(explicitName) ?? modelEntryOf(entries, value)?.displayName;
}

/**
 * The visible label of one model value: the display name when there is one (with the full value shown beside it
 * when two models share the name), else the fallback, which is what was shown before names existed.
 */
export function modelLabel(
  value: string,
  entries: readonly ModelNameEntry[] = [],
  options: { readonly displayName?: string | undefined; readonly fallback?: string } = {},
): ModelLabel {
  const fallback = options.fallback ?? shortValue(value);
  const name = modelDisplayNameOfValue(value, entries, options.displayName);
  if (name === undefined) return { label: fallback, tooltip: value };
  const repeated = entries.filter((entry) => entry.displayName === name).length > 1;
  return { label: name, ...(repeated ? { detail: value } : {}), tooltip: value };
}

/** The name beside a model value in a server object. */
export function modelNameIn(value: { readonly modelDisplayName?: string } | undefined): string | undefined {
  return cleanModelName(value?.modelDisplayName);
}

/** The visible label of a task's, chat's or scheduled task's model given the value and the name beside it. */
export function modelTextOf(value: string | undefined, displayName?: string): string {
  if (value === undefined || value === "") return "";
  return cleanModelName(displayName) ?? shortValue(value);
}

/** The visible label of the model of a server object that holds `model` and its name beside it. */
export function modelTextFrom(source: { readonly model?: string; readonly modelDisplayName?: string } | undefined): string {
  return modelTextOf(source?.model, modelNameIn(source));
}
