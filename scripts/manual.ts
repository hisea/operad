/**
 * The user manual (`docs/user/`). Its lists of settings are made from the JSON
 * Schemas of the settings files, so what the manual says of a setting is what
 * its schema says: a page holds `<!-- settings: <schema> -->` and
 * `<!-- /settings -->`, and the lines between them are written here. The
 * desktop app carries a copy of the pages (`desktop/src/logic/manual.gen.json`),
 * because nsh packs only what lies in the app's own folder.
 *
 *   bun scripts/manual.ts          says what is out of date and exits 1
 *   bun scripts/manual.ts --write  writes the lists and the copy
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dir, "..");
export const MANUAL_FOLDER = "docs/user";
export const DESKTOP_COPY = "desktop/src/logic/manual.gen.json";

type Schema = Readonly<Record<string, unknown>>;

/** One setting as the manual lists it. */
export interface SettingRow {
  readonly path: string;
  readonly type: string;
  readonly fallback: string;
  readonly allowed: string;
  readonly text: string;
}

function isRecord(value: unknown): value is Schema {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function records(value: unknown): readonly Schema[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function strings(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}

/** What stands for the name a person gives, by the setting that holds the names. */
const PLACEHOLDERS: Readonly<Record<string, string>> = {
  agents: "<agent>",
  bots: "<bot>",
  projects: "<project>",
  queues: "<queue>",
  kinds: "<kind>",
  mcpServers: "<server>",
  tools: "<tool>",
  addedTools: "<tool>",
};

/** The names of a file that is a map from its top, one for each level. */
const ROOT_PLACEHOLDERS: Readonly<Record<string, readonly string[]>> = {
  "https://operad.io/schemas/mcp-secrets.schema.json": ["<bot>", "<server>", "<NAME>"],
};

/** A shape used in several places is listed once, under this name, with what it takes. */
const SHARED_SHAPES: Readonly<Record<string, string>> = {
  checkCommand: "<check command>",
  color: "<color>",
  fontFamily: "<font family>",
  dimension: "<size>",
  number: "<number>",
  shadow: "<shadow>",
};

/** The type of a setting of a named shape; the shape's own line says what it takes. */
const SHAPE_WORDS: Readonly<Record<string, string>> = {
  checkCommand: "check command",
  dimension: "`<size>`",
  color: "`<color>`",
  fontFamily: "`<font family>`",
  number: "`<number>`",
  shadow: "`<shadow>`",
};

/** The keys that belong to the file format, the same wherever they are. */
const FORMAT_KEYS: Readonly<Record<string, string>> = {
  $schema: "The address of this file's JSON Schema, for an editor. It changes nothing in operad.",
  $value: "The value of the token.",
  $type:
    "The kind of the token, as the Design Tokens format names it. It may be left out. If given, it is `color` in color and surface, `fontFamily` in font, `dimension` in size, radius and space, `number` in opacity and `shadow` in shadow.",
  $description: "A note for the reader of the file.",
  $extensions: "Data of other programs, kept as it is.",
};

/** The patterns the schemas use, in words. A new pattern gets its words here. */
const PATTERN_WORDS: Readonly<Record<string, string>> = {
  "^[a-z0-9][a-z0-9_-]*$": "small letters, digits, `-` and `_`",
  "^[a-z0-9][a-z0-9-]*$": "small letters, digits and `-`",
  "^[A-Za-z0-9][A-Za-z0-9._-]*$": "letters, digits, `.`, `-` and `_`",
  "^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$": "letters, digits, `.`, `-` and `_`, up to 63 characters",
  "^[A-Za-z_][A-Za-z0-9_]*$": "letters, digits and `_`, not starting with a digit",
  "^[a-z][a-z0-9_]*$": "small letters, digits and `_`",
  "^[0-9]+\\.[0-9]+\\.[0-9]+$": "three numbers, such as `1.2.3`",
  "^[A-Za-z0-9_-]{43}$": "43 characters of base64url",
};

function patternWords(pattern: string): string {
  const words = PATTERN_WORDS[pattern];
  if (words !== undefined) return words;
  // The name of a bot: the description says it in words.
  if (pattern.startsWith("^\\s*[^\\s\\u0000")) return "1 to 60 characters on one line";
  throw new Error(`scripts/manual.ts has no words for the pattern ${pattern}`);
}

function refName(schema: Schema): string | undefined {
  const ref = schema["$ref"];
  return typeof ref === "string" ? ref.split("/").at(-1) : undefined;
}

function defOf(root: Schema, name: string): Schema {
  const defs = root["$defs"];
  const found = isRecord(defs) ? defs[name] : undefined;
  if (!isRecord(found)) throw new Error(`no $defs.${name}`);
  return found;
}

function typeWords(schema: Schema, root: Schema): string {
  const name = refName(schema);
  if (name !== undefined) return SHAPE_WORDS[name] ?? typeWords(defOf(root, name), root);
  const token = isRecord(schema["properties"]) ? schema["properties"]["$value"] : undefined;
  if (isRecord(token)) return typeWords(token, root);
  if (schema["enum"] !== undefined || schema["const"] !== undefined) {
    const values: readonly unknown[] = Array.isArray(schema["enum"]) ? schema["enum"] : [schema["const"]];
    if (values.every((value) => typeof value === "number")) return "number";
    return values.every((value) => typeof value === "boolean") ? "true or false" : "text";
  }
  const choices = [...records(schema["oneOf"]), ...records(schema["anyOf"])];
  if (schema["type"] === undefined && choices.length > 0) {
    return [...new Set(choices.map((choice) => typeWords(choice, root)))].join(" or ");
  }
  const kinds: readonly unknown[] = Array.isArray(schema["type"]) ? schema["type"] : [schema["type"]];
  return kinds
    .map((kind) => {
      if (kind === "string") return "text";
      if (kind === "integer") return "whole number";
      if (kind === "boolean") return "true or false";
      if (kind === "object") return "group";
      if (kind === "array") return isRecord(schema["items"]) ? listWords(schema["items"], root) : "list";
      if (kind === "number" || kind === "null") return kind;
      throw new Error(`scripts/manual.ts has no words for the type ${JSON.stringify(schema["type"])}`);
    })
    .join(" or ");
}

function listWords(items: Schema, root: Schema): string {
  const choices = records(items["oneOf"]);
  const kinds = (choices.length > 0 ? choices : [items]).map((item) => typeWords(item, root));
  const words = kinds.map((kind) => (kind === "text" ? kind : `${kind}s`));
  return `list of ${[...new Set(words)].join(" or ")}`;
}

function code(value: unknown): string {
  return `\`${typeof value === "string" && value !== "" ? value : JSON.stringify(value)}\``;
}

function allowedWords(schema: Schema, root: Schema): string {
  const name = refName(schema);
  if (name !== undefined && SHAPE_WORDS[name] !== undefined) return "";
  const node = name === undefined ? schema : defOf(root, name);
  if (Array.isArray(node["enum"])) return node["enum"].map(code).join(", ");
  if (node["const"] !== undefined) return `only ${code(node["const"])}`;
  const found: string[] = [];
  const { minimum, maximum, exclusiveMinimum, minLength, maxLength, minItems, minProperties, pattern } = node;
  if (minimum !== undefined && maximum !== undefined) found.push(`${String(minimum)} to ${String(maximum)}`);
  else if (minimum !== undefined) found.push(`${String(minimum)} or more`);
  if (exclusiveMinimum !== undefined) found.push(`more than ${String(exclusiveMinimum)}`);
  if (typeof pattern === "string") found.push(patternWords(pattern));
  if (maxLength !== undefined) found.push(`${String(minLength ?? 0)} to ${String(maxLength)} characters`);
  else if (minLength !== undefined && pattern === undefined) found.push("not empty");
  if (minItems !== undefined || minProperties !== undefined) found.push(`at least ${String(minItems ?? minProperties)}`);
  if (node["uniqueItems"] === true) found.push("each once");
  const items = isRecord(node["items"]) ? node["items"] : undefined;
  if (items !== undefined && records(items["oneOf"]).length === 0) {
    const words = allowedWords(items, root);
    if (words !== "" && words !== "not empty") found.push(`each ${words}`);
  }
  const names = isRecord(node["propertyNames"]) ? node["propertyNames"]["pattern"] : undefined;
  if (typeof names === "string") found.push(`names of ${patternWords(names)}`);
  return found.join("; ");
}

/** The settings of one schema in its own order; `text` is empty where the schema describes nothing. */
export function settingRows(root: Schema): readonly SettingRow[] {
  const rows: SettingRow[] = [];

  const property = (path: string, key: string, schema: Schema, required: boolean): void => {
    const name = refName(schema);
    const own = schema["description"] ?? (name === undefined ? undefined : defOf(root, name)["description"]);
    const format = FORMAT_KEYS[key];
    const type = key === "$extensions" ? "group" : key === "$value" ? "as the token" : "text";
    const row: SettingRow = {
      path,
      type: format === undefined ? typeWords(schema, root) : type,
      fallback: schema["default"] === undefined ? (required ? "required" : "no default") : `default ${code(schema["default"])}`,
      allowed: format === undefined ? allowedWords(schema, root) : "",
      text: format ?? (typeof own === "string" ? own : ""),
    };
    // Two shapes of one entry may give the same setting two meanings: both are listed.
    if (!rows.some((known) => known.path === path && known.text === row.text)) rows.push(row);
    if (key !== "$value") inside(path, schema, key);
  };

  /** What a value of this schema holds. */
  const inside = (path: string, schema: Schema, key: string): void => {
    const name = refName(schema);
    if (name !== undefined) {
      if (SHAPE_WORDS[name] === undefined) inside(path, defOf(root, name), key);
      return;
    }
    const properties = isRecord(schema["properties"]) ? schema["properties"] : {};
    const required = new Set(strings(schema["required"]));
    const token = properties["$value"] !== undefined;
    for (const [inner, value] of Object.entries(properties)) {
      if (!isRecord(value)) continue;
      // Every token and every group of tokens takes the same format keys: each is listed once.
      const holder = path === "" || FORMAT_KEYS[inner] === undefined ? path : token ? "<token>" : "<group>";
      property(holder === "" ? inner : `${holder}.${inner}`, inner, value, required.has(inner));
    }
    for (const list of ["oneOf", "anyOf"]) {
      for (const choice of records(schema[list])) inside(path, choice, key);
    }
    if (isRecord(schema["items"])) inside(`${path}[]`, schema["items"], key);
    const more = schema["additionalProperties"];
    if (!isRecord(more)) return;
    const id = schema === root ? root["$id"] : undefined;
    const top = typeof id === "string" ? ROOT_PLACEHOLDERS[id] : undefined;
    if (top !== undefined) {
      mapOf(more, top);
      return;
    }
    const placeholder = PLACEHOLDERS[key];
    if (placeholder === undefined) throw new Error(`scripts/manual.ts has no placeholder for the names in ${path === "" ? "the file" : path}`);
    inside(`${path}.${placeholder}`, more, key);
  };

  /** A file that is a map of maps down to one value. */
  const mapOf = (first: Schema, names: readonly string[]): void => {
    let node = first;
    for (let level = 1; level < names.length; level += 1) {
      const next = node["additionalProperties"];
      if (!isRecord(next)) throw new Error(`a map of ${names.length} levels ends at level ${level}`);
      node = next;
    }
    property(names.join("."), "", node, false);
  };

  inside("", root, "");
  for (const [name, title] of Object.entries(SHARED_SHAPES)) {
    if (!isRecord(root["$defs"]) || root["$defs"][name] === undefined) continue;
    const shape = defOf(root, name);
    const text = shape["description"];
    rows.push({ path: title, type: typeWords(shape, root), fallback: "", allowed: "", text: typeof text === "string" ? text : "" });
    inside(title, shape, name);
  }
  return rows;
}

/** One line of the manual for one setting. */
export function settingLine(row: SettingRow): string {
  const facts = [row.type, row.fallback, row.allowed].filter((part) => part !== "").join("; ");
  // A name in angle brackets is a tag to Markdown unless it is code.
  const text = row.text
    .split("`")
    .map((part, at) => (at % 2 === 1 ? part : part.replaceAll(/[^\s(]*<[a-zA-Z][a-zA-Z ]*>[^\s,;:)]*/gu, (word) => {
      const end = word.endsWith(".") ? 1 : 0;
      return `\`${word.slice(0, word.length - end)}\`${end === 1 ? "." : ""}`;
    })))
    .join("`");
  return `- \`${row.path}\` (${facts}): ${text}`;
}

export function readSchema(path: string, root = ROOT): Schema {
  const parsed: unknown = JSON.parse(readFileSync(join(root, path), "utf8"));
  if (!isRecord(parsed)) throw new Error(`${path} is not a schema`);
  return parsed;
}

const BLOCK = /^<!-- settings: (\S+) -->\n[\s\S]*?^<!-- \/settings -->$/gmu;

/** The schemas a page lists the settings of. */
export function schemasOf(page: string): readonly string[] {
  return [...page.matchAll(BLOCK)].map((match) => match[1] ?? "");
}

/** A page with its lists of settings made anew from the schemas. */
export function withSettings(page: string, root = ROOT): string {
  return page.replaceAll(BLOCK, (_, path: string) => {
    const lines = settingRows(readSchema(path, root)).map(settingLine);
    return `<!-- settings: ${path} -->\n\n${lines.join("\n")}\n\n<!-- /settings -->`;
  });
}

/** The pages of the manual by file name. */
export function manualFiles(root = ROOT): ReadonlyMap<string, string> {
  const folder = join(root, MANUAL_FOLDER);
  const names = readdirSync(folder).filter((name) => name.endsWith(".md")).sort();
  return new Map(names.map((name) => [name, readFileSync(join(folder, name), "utf8")]));
}

/** The names of the pages in the order the index links them; a page the index misses comes last. */
export function pageOrder(files: ReadonlyMap<string, string>): readonly string[] {
  const index = files.get("index.md") ?? "";
  const linked = [...index.matchAll(/\]\(([a-z0-9-]+\.md)\)/gu)].map((match) => match[1] ?? "");
  return [...new Set(["index.md", ...linked, ...files.keys()])].filter((name) => files.has(name));
}

/**
 * A page as a reader is shown it: without the comments, and without the file's
 * name after an example's language, which the app would take for the language.
 */
function shownText(page: string): string {
  return page
    .replaceAll(/^<!-- .* -->\n\n?/gmu, "")
    .replaceAll(/^( *```\w+) .*$/gmu, "$1")
    .trimEnd();
}

/** What the desktop app carries: each page's name and its lines. */
export function desktopCopy(files: ReadonlyMap<string, string>): string {
  const pages = pageOrder(files).map((path) => ({
    path,
    lines: shownText(files.get(path) ?? "").split("\n"),
  }));
  return `${JSON.stringify({ pages }, null, 1)}\n`;
}

/** The files this script writes whose text is not the one it would write. */
export function outOfDate(root = ROOT): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  const pages = new Map<string, string>();
  for (const [name, text] of manualFiles(root)) {
    const wanted = withSettings(text, root);
    pages.set(name, wanted);
    if (wanted !== text) found.set(`${MANUAL_FOLDER}/${name}`, wanted);
  }
  const copy = desktopCopy(pages);
  const path = join(root, DESKTOP_COPY);
  if (!existsSync(path) || readFileSync(path, "utf8") !== copy) found.set(DESKTOP_COPY, copy);
  return found;
}

if (import.meta.main) {
  const stale = outOfDate();
  if (process.argv.includes("--write")) {
    for (const [path, text] of stale) writeFileSync(join(ROOT, path), text);
    console.log(stale.size === 0 ? "the manual is up to date" : `wrote ${[...stale.keys()].join(", ")}`);
  } else if (stale.size > 0) {
    console.error(`out of date, run bun scripts/manual.ts --write: ${[...stale.keys()].join(", ")}`);
    process.exitCode = 1;
  }
}
