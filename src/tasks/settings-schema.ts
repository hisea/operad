/**
 * Checks a settings value against `project.schema.json`, the keywords that file
 * uses: type, properties, additionalProperties, required, items, enum, const,
 * oneOf, pattern, $ref to its own $defs, and the size and uniqueness bounds. Pure
 * apart from reading the shipped schema once.
 */

import { readFileSync } from "node:fs";
import { isRecord } from "../platform/support.ts";

type Schema = Readonly<Record<string, unknown>>;

let loaded: Schema | undefined;

function schemaFile(): Schema {
  if (loaded === undefined) {
    const parsed: unknown = JSON.parse(readFileSync(new URL("./project.schema.json", import.meta.url), "utf8"));
    if (!isRecord(parsed)) throw new Error("project.schema.json is not an object");
    loaded = parsed;
  }
  return loaded;
}

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function typeMatches(wanted: string, value: unknown): boolean {
  const actual = typeOf(value);
  return actual === wanted || (wanted === "number" && actual === "integer");
}

function resolve(root: Schema, ref: string): Schema {
  let node: unknown = root;
  for (const part of ref.replace(/^#\//, "").split("/")) {
    node = isRecord(node) ? node[part] : undefined;
  }
  if (!isRecord(node)) throw new Error(`project.schema.json has no ${ref}`);
  return node;
}

function where(path: string, key: string): string {
  return path.length === 0 ? key : `${path}.${key}`;
}

function check(root: Schema, schema: Schema, value: unknown, path: string, out: string[]): void {
  const ref = schema["$ref"];
  if (typeof ref === "string") {
    check(root, resolve(root, ref), value, path, out);
    return;
  }
  const label = path.length === 0 ? "the file" : path;
  const wanted = schema["type"];
  if (typeof wanted === "string" && !typeMatches(wanted, value)) {
    out.push(`${label}: must be ${wanted === "integer" ? "a whole number" : `of type ${wanted}`}`);
    return;
  }
  if ("const" in schema && schema["const"] !== value) {
    out.push(`${label}: must be ${JSON.stringify(schema["const"])}`);
  }
  const allowed = schema["enum"];
  if (Array.isArray(allowed) && !allowed.includes(value)) {
    out.push(`${label}: must be one of ${allowed.map((item) => JSON.stringify(item)).join(", ")}`);
  }
  const options = schema["oneOf"];
  if (Array.isArray(options)) {
    const matching = options.filter((option) => {
      const found: string[] = [];
      if (isRecord(option)) check(root, option, value, path, found);
      return found.length === 0;
    });
    if (matching.length !== 1) out.push(`${label}: does not match any of the forms it may have`);
  }
  if (typeof value === "string" && typeof schema["minLength"] === "number" && value.length < schema["minLength"]) {
    out.push(`${label}: must not be empty`);
  }
  if (typeof value === "string" && typeof schema["pattern"] === "string" && !new RegExp(schema["pattern"], "u").test(value)) {
    out.push(`${label}: must match ${schema["pattern"]}`);
  }
  if (typeof value === "number") {
    if (typeof schema["minimum"] === "number" && value < schema["minimum"]) {
      out.push(`${label}: must be at least ${schema["minimum"]}`);
    }
    if (typeof schema["exclusiveMinimum"] === "number" && value <= schema["exclusiveMinimum"]) {
      out.push(`${label}: must be more than ${schema["exclusiveMinimum"]}`);
    }
    if (typeof schema["maximum"] === "number" && value > schema["maximum"]) {
      out.push(`${label}: must be at most ${schema["maximum"]}`);
    }
  }
  if (Array.isArray(value)) {
    if (typeof schema["minItems"] === "number" && value.length < schema["minItems"]) {
      out.push(`${label}: must have at least ${schema["minItems"]} items`);
    }
    if (schema["uniqueItems"] === true && new Set(value.map((item) => JSON.stringify(item))).size !== value.length) {
      out.push(`${label}: must not repeat an item`);
    }
    const items = schema["items"];
    if (isRecord(items)) {
      for (const [index, item] of value.entries()) check(root, items, item, `${path}[${index}]`, out);
    }
  }
  if (isRecord(value) && !Array.isArray(value)) checkObject(root, schema, value, path, out, label);
}

function checkObject(
  root: Schema,
  schema: Schema,
  value: Readonly<Record<string, unknown>>,
  path: string,
  out: string[],
  label: string,
): void {
  const properties = isRecord(schema["properties"]) ? schema["properties"] : {};
  const required = schema["required"];
  if (Array.isArray(required)) {
    for (const key of required) {
      if (typeof key === "string" && !(key in value)) out.push(`${label}: needs ${key}`);
    }
  }
  const dependent = schema["dependentRequired"];
  if (isRecord(dependent)) {
    for (const [key, needs] of Object.entries(dependent)) {
      if (!(key in value) || !Array.isArray(needs)) continue;
      for (const need of needs) {
        if (typeof need === "string" && !(need in value)) out.push(`${label}: ${key} needs ${need}`);
      }
    }
  }
  if (typeof schema["minProperties"] === "number" && Object.keys(value).length < schema["minProperties"]) {
    out.push(`${label}: must have at least ${schema["minProperties"]} entries`);
  }
  const names = schema["propertyNames"];
  const extra = schema["additionalProperties"];
  for (const [key, item] of Object.entries(value)) {
    if (isRecord(names)) check(root, names, key, where(path, key), out);
    const known = properties[key];
    if (isRecord(known)) check(root, known, item, where(path, key), out);
    else if (extra === false) out.push(`${where(path, key)}: is not a project setting`);
    else if (isRecord(extra)) check(root, extra, item, where(path, key), out);
  }
}

/** What the value breaks in the shipped schema, one line each; empty when it fits. */
export function schemaProblems(value: unknown): readonly string[] {
  const root = schemaFile();
  const out: string[] = [];
  check(root, root, value, "", out);
  return out;
}
