/**
 * The description of the HTTP resources (`api.json`, OpenAPI 3.1), read once:
 * the server's routes come from it, its request bodies are checked against
 * its schemas, and the clients' types and requests are generated from it.
 * Only the part of JSON Schema the generator turns into types is used: named
 * objects, arrays, strings (with enum, minLength and maxLength), integers, numbers,
 * booleans, `$ref`, and `oneOf` with a discriminator.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isRecord } from "../platform/support.ts";

export const API_PATH = join(import.meta.dir, "api.json");

export interface Schema {
  readonly $ref?: string;
  readonly type?: "object" | "array" | "string" | "integer" | "number" | "boolean";
  readonly description?: string;
  readonly properties?: Readonly<Record<string, Schema>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
  readonly items?: Schema;
  readonly enum?: readonly string[];
  /** `binary` on a string: the bytes of a file, in a body or an answer that is not JSON. */
  readonly format?: "binary";
  readonly minLength?: number;
  readonly maxLength?: number;
  /** A string property that may also be null in a request body. */
  readonly nullable?: boolean;
  readonly oneOf?: readonly Schema[];
  readonly discriminator?: { readonly propertyName: string };
}

export interface Parameter {
  readonly $ref?: string;
  readonly name: string;
  readonly in: "path" | "query" | "header";
  readonly required?: boolean;
  readonly schema: Schema;
}

export interface MediaType {
  readonly schema: Schema;
}

export interface ResponseObject {
  readonly $ref?: string;
  readonly description: string;
  readonly content?: Readonly<Record<string, MediaType>>;
}

export interface Operation {
  readonly operationId: string;
  readonly summary?: string;
  readonly parameters?: readonly Parameter[];
  readonly requestBody?: {
    readonly required?: boolean;
    readonly content: Readonly<Record<string, MediaType>>;
  };
  readonly responses: Readonly<Record<string, ResponseObject>>;
}

export const METHODS = ["get", "post", "put", "patch", "delete"] as const;
export type Method = (typeof METHODS)[number];

export interface ApiDescription {
  readonly openapi: string;
  readonly info: { readonly title: string; readonly version: string; readonly description?: string };
  readonly paths: Readonly<Record<string, Partial<Record<Method, Operation>>>>;
  readonly components: {
    readonly schemas: Readonly<Record<string, Schema>>;
    readonly parameters?: Readonly<Record<string, Parameter>>;
    readonly responses?: Readonly<Record<string, ResponseObject>>;
  };
}

/** Reads a description; the shape is checked by `checkDescription`. */
export function readDescription(path: string = API_PATH): ApiDescription {
  return JSON.parse(readFileSync(path, "utf8")) as ApiDescription;
}

export const API: ApiDescription = readDescription();

const REF_PREFIX = "#/components/";

/** What a `$ref` points to in the components. */
export function resolveRef(api: ApiDescription, ref: string): unknown {
  if (!ref.startsWith(REF_PREFIX)) return undefined;
  const [group, name] = ref.slice(REF_PREFIX.length).split("/");
  if (group === undefined || name === undefined) return undefined;
  const table: unknown = (api.components as Record<string, unknown>)[group];
  return isRecord(table) ? table[name] : undefined;
}

export function refName(ref: string): string {
  return ref.slice(ref.lastIndexOf("/") + 1);
}

export function parameterOf(api: ApiDescription, parameter: Parameter): Parameter {
  if (parameter.$ref === undefined) return parameter;
  return resolveRef(api, parameter.$ref) as Parameter;
}

export function responseOf(api: ApiDescription, response: ResponseObject): ResponseObject {
  if (response.$ref === undefined) return response;
  return resolveRef(api, response.$ref) as ResponseObject;
}

/** One operation with its method and path. */
export interface Route {
  readonly method: Method;
  readonly path: string;
  readonly operation: Operation;
  readonly segments: readonly string[];
}

export function routesOf(api: ApiDescription): readonly Route[] {
  const routes: Route[] = [];
  for (const [path, item] of Object.entries(api.paths)) {
    for (const method of METHODS) {
      const operation = item[method];
      if (operation !== undefined) {
        routes.push({ method, path, operation, segments: path.split("/").slice(1) });
      }
    }
  }
  return routes;
}

export type PathMatch =
  | { readonly kind: "found"; readonly route: Route; readonly params: Readonly<Record<string, string>> }
  | { readonly kind: "method"; readonly allow: readonly string[] }
  | { readonly kind: "none" };

/** The route of a request path; a path segment `{name}` takes any one segment. */
export function matchRoute(routes: readonly Route[], method: string, pathname: string): PathMatch {
  const parts = pathname.split("/").slice(1);
  const allow: string[] = [];
  for (const route of routes) {
    if (route.segments.length !== parts.length) continue;
    const params: Record<string, string> = {};
    let fits = true;
    for (const [index, segment] of route.segments.entries()) {
      const part = parts[index] ?? "";
      if (segment.startsWith("{") && segment.endsWith("}")) {
        let value: string;
        try {
          value = decodeURIComponent(part);
        } catch {
          fits = false;
          break;
        }
        if (value.length === 0) {
          fits = false;
          break;
        }
        params[segment.slice(1, -1)] = value;
      } else if (segment !== part) {
        fits = false;
        break;
      }
    }
    if (!fits) continue;
    if (route.method === method.toLowerCase()) return { kind: "found", route, params };
    allow.push(route.method.toUpperCase());
  }
  return allow.length > 0 ? { kind: "method", allow } : { kind: "none" };
}

/**
 * Why a value does not fit a schema, or undefined when it fits. `where` names
 * the place in the value for the message.
 */
export function schemaProblem(
  api: ApiDescription,
  schema: Schema,
  value: unknown,
  where = "the body",
): string | undefined {
  if (schema.$ref !== undefined) {
    const target = resolveRef(api, schema.$ref);
    if (!isRecord(target)) return `${where}: unknown schema ${schema.$ref}`;
    return schemaProblem(api, target as Schema, value, where);
  }
  if (schema.oneOf !== undefined) {
    const key = schema.discriminator?.propertyName;
    if (key === undefined || !isRecord(value)) return `${where} must be an object`;
    for (const option of schema.oneOf) {
      const target = option.$ref === undefined ? option : (resolveRef(api, option.$ref) as Schema);
      if (target.properties?.[key]?.enum?.includes(String(value[key])) === true) {
        return schemaProblem(api, target, value, where);
      }
    }
    return `${where}: ${key} "${String(value[key])}" is not one of the kinds`;
  }
  if (value === null && schema.nullable === true) return undefined;
  switch (schema.type) {
    case "string":
      if (typeof value !== "string") return `${where} must be a string`;
      if (schema.enum !== undefined && !schema.enum.includes(value)) {
        return `${where} must be one of ${schema.enum.join(", ")}`;
      }
      if (schema.minLength !== undefined && value.trim().length < schema.minLength) {
        return `${where} must not be empty`;
      }
      if (schema.maxLength !== undefined && [...value].length > schema.maxLength) {
        return `${where} must have at most ${schema.maxLength} characters`;
      }
      return undefined;
    case "integer":
      return Number.isInteger(value) ? undefined : `${where} must be a whole number`;
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? undefined : `${where} must be a number`;
    case "boolean":
      return typeof value === "boolean" ? undefined : `${where} must be true or false`;
    case "array": {
      if (!Array.isArray(value)) return `${where} must be a list`;
      const items = schema.items;
      if (items === undefined) return undefined;
      for (const [index, item] of value.entries()) {
        const problem = schemaProblem(api, items, item, `${where}[${index}]`);
        if (problem !== undefined) return problem;
      }
      return undefined;
    }
    case "object": {
      if (!isRecord(value)) return `${where} must be an object`;
      const properties = schema.properties ?? {};
      for (const name of schema.required ?? []) {
        if (value[name] === undefined) return `${where} needs "${name}"`;
      }
      for (const [name, item] of Object.entries(value)) {
        const property = properties[name];
        if (property === undefined) {
          if (schema.additionalProperties === false) return `${where} has an unknown field "${name}"`;
          continue;
        }
        if (item === undefined) continue;
        const problem = schemaProblem(api, property, item, where === "the body" ? `"${name}"` : `${where}.${name}`);
        if (problem !== undefined) return problem;
      }
      return undefined;
    }
    default:
      return `${where}: the schema has no type`;
  }
}

/** The schema of an operation's JSON body, and whether a body is required. */
export function bodySchema(operation: Operation): { schema: Schema; required: boolean } | undefined {
  const media = operation.requestBody?.content["application/json"];
  if (media === undefined) return undefined;
  return { schema: media.schema, required: operation.requestBody?.required === true };
}

/** True when an operation's body is a file's raw bytes, which its handler reads itself. */
export function bytesBody(operation: Operation): boolean {
  return operation.requestBody?.content["application/octet-stream"] !== undefined;
}

/** The success status and schema of an operation's answer. */
export function successOf(
  api: ApiDescription,
  operation: Operation,
): { status: number; type: string; schema: Schema } {
  for (const [status, raw] of Object.entries(operation.responses)) {
    if (!/^2\d\d$/.test(status)) continue;
    const response = responseOf(api, raw);
    const [type, media] = Object.entries(response.content ?? {})[0] ?? [];
    if (type === undefined || media === undefined) continue;
    return { status: Number(status), type, schema: media.schema };
  }
  throw new Error(`operation ${operation.operationId} has no success response`);
}
