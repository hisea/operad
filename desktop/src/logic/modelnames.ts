// What a model is called on screen: the name its agent gave it, beside the value operad stores and sends. What a
// server sends may be a list of the values with a separate list or map of names, or options that carry a value and
// a name each; an older server sends the values alone. The logic is plain, shared by the desktop and the phone.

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

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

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

function nameOf(record: Readonly<Record<string, unknown>>): string | undefined {
  return cleanModelName(record["displayName"]) ?? cleanModelName(record["display_name"]) ?? cleanModelName(record["name"]);
}

function optionEntry(value: unknown): ModelNameEntry | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed === "" ? undefined : { value: trimmed };
  }
  if (!isRecord(value) || typeof value["value"] !== "string") return undefined;
  const trimmed = value["value"].trim();
  if (trimmed === "") return undefined;
  const displayName = nameOf(value);
  return { value: trimmed, ...(displayName === undefined ? {} : { displayName }) };
}

function entriesOf(list: unknown): ModelNameEntry[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((item) => {
    const entry = optionEntry(item);
    return entry === undefined ? [] : [entry];
  });
}

function mergeNamed(entries: ModelNameEntry[], list: unknown, byIndex: boolean): void {
  if (Array.isArray(list)) {
    const found = entriesOf(list);
    // A parallel list of names names each model by its place; an empty string is no name.
    if (byIndex && list.every((item) => typeof item === "string")) {
      for (const [index, item] of list.entries()) {
        const name = cleanModelName(item);
        const base = entries[index];
        if (base === undefined || name === undefined) continue;
        entries[index] = { value: base.value, displayName: name };
      }
      return;
    }
    for (const item of found) {
      if (item.displayName === undefined) continue;
      const at = entries.findIndex((entry) => entry.value === item.value);
      if (at >= 0 && entries[at]?.displayName === undefined) {
        entries[at] = { value: entries[at]?.value ?? item.value, displayName: item.displayName };
      } else if (at < 0) entries.push(item);
    }
    return;
  }
  if (!isRecord(list)) return;
  for (const [value, raw] of Object.entries(list)) {
    const name = typeof raw === "string" ? cleanModelName(raw) : isRecord(raw) ? nameOf(raw) : undefined;
    if (name === undefined) continue;
    const at = entries.findIndex((entry) => entry.value === value);
    if (at >= 0 && entries[at]?.displayName === undefined) entries[at] = { value, displayName: name };
    else if (at < 0) entries.push({ value, displayName: name });
  }
}

/**
 * The models a server answer or a settings form lists, in the agent's order, each with the name the agent gave when
 * one is there. Reads the current `modelOptions` and older or alternate `modelNames`/`displayNames`/`names` shapes.
 */
export function modelEntriesOf(source: unknown): readonly ModelNameEntry[] {
  if (Array.isArray(source)) return entriesOf(source);
  if (!isRecord(source)) return [];
  const entries = entriesOf(source["models"]);
  // A model list carried only as options: keep the values in their order.
  if (entries.length === 0) {
    for (const key of ["modelOptions", "modelChoices", "modelsInfo", "modelsNamed", "namedModels"]) {
      const parsed = entriesOf(source[key]);
      if (parsed.length > 0) {
        entries.push(...parsed);
        break;
      }
    }
  } else {
    for (const key of ["modelOptions", "modelChoices", "modelsInfo", "modelsNamed", "namedModels"]) {
      mergeNamed(entries, source[key], false);
    }
  }
  // Parallel name lists (same order as `models`) and maps by value.
  mergeNamed(entries, source["modelNames"], true);
  mergeNamed(entries, source["displayNames"], true);
  mergeNamed(entries, source["modelDisplayNames"], true);
  mergeNamed(entries, source["names"], true);
  return entries;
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

/** The name beside a model value in a server object, under the current or an earlier field name. */
export function modelNameIn(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  return cleanModelName(value["modelDisplayName"]) ?? cleanModelName(value["modelName"]) ?? cleanModelName(value["displayName"]);
}

/** The visible label of a task's, chat's or scheduled task's model given the value and the name beside it. */
export function modelTextOf(value: string | undefined, displayName?: string): string {
  if (value === undefined || value === "") return "";
  return cleanModelName(displayName) ?? shortValue(value);
}

/** The visible label of the model of a server object that holds `model` and its name beside it. */
export function modelTextFrom(source: unknown): string {
  if (!isRecord(source)) return "";
  const value = typeof source["model"] === "string" ? source["model"] : undefined;
  return modelTextOf(value, modelNameIn(source));
}
