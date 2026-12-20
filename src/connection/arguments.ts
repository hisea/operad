/** Checking a tool call's arguments against the small JSON Schema it declares. */

import { isRecord } from "../platform/support.ts";

export interface PropertySchema {
  readonly type: "string" | "boolean" | "number" | "array" | "object";
  readonly description: string;
  readonly enum?: readonly string[] | undefined;
  readonly items?: ItemSchema | undefined;
}

/** What an array holds: text, or an object of named text properties. */
export type ItemSchema =
  | { readonly type: "string" }
  | {
      readonly type: "object";
      readonly properties: Readonly<Record<string, { readonly type: "string"; readonly description: string }>>;
      readonly required: readonly string[];
      readonly additionalProperties: false;
    };

export interface InputSchema {
  readonly type: "object";
  readonly properties: Readonly<Record<string, PropertySchema>>;
  readonly required?: readonly string[] | undefined;
  readonly additionalProperties: false;
}

/** The arguments do not match the tool's input schema. */
export class InvalidToolArguments extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidToolArguments";
  }
}

function checkText(name: string, value: unknown): void {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new InvalidToolArguments(`argument "${name}" must be a non-empty string`);
  }
}

function checkObject(name: string, schema: Extract<ItemSchema, { type: "object" }>, value: unknown): void {
  if (!isRecord(value)) throw new InvalidToolArguments(`argument "${name}" must be an object`);
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(schema.properties, key)) {
      throw new InvalidToolArguments(`unknown argument "${name}.${key}"`);
    }
  }
  for (const key of schema.required) {
    if (!Object.hasOwn(value, key)) throw new InvalidToolArguments(`missing required argument "${name}.${key}"`);
  }
  for (const key of Object.keys(value)) {
    if (typeof value[key] !== "string") throw new InvalidToolArguments(`argument "${name}.${key}" must be a string`);
  }
}

function checkOne(name: string, property: PropertySchema, value: unknown): void {
  if (property.type === "boolean") {
    if (typeof value !== "boolean") {
      throw new InvalidToolArguments(`argument "${name}" must be a boolean`);
    }
    return;
  }
  if (property.type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new InvalidToolArguments(`argument "${name}" must be a number`);
    }
    return;
  }
  if (property.type === "object") {
    if (!isRecord(value)) throw new InvalidToolArguments(`argument "${name}" must be an object`);
    return;
  }
  if (property.type === "array") {
    if (!Array.isArray(value)) {
      throw new InvalidToolArguments(`argument "${name}" must be an array`);
    }
    for (const [index, item] of value.entries()) {
      const items = property.items;
      if (items?.type === "object") checkObject(`${name}[${index}]`, items, item);
      else checkText(`${name}[${index}]`, item);
    }
    return;
  }
  checkText(name, value);
  if (property.enum !== undefined && !property.enum.includes(value as string)) {
    throw new InvalidToolArguments(`argument "${name}" must be one of: ${property.enum.join(", ")}`);
  }
}

/**
 * Returns the arguments a tool receives, or throws when one is missing, of the
 * wrong type, or not declared by its schema.
 */
export function validateArguments(schema: InputSchema, value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new InvalidToolArguments("arguments must be an object");
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(schema.properties, key)) {
      throw new InvalidToolArguments(`unknown argument "${key}"`);
    }
  }
  for (const name of schema.required ?? []) {
    if (!Object.hasOwn(value, name)) {
      throw new InvalidToolArguments(`missing required argument "${name}"`);
    }
  }
  for (const [name, property] of Object.entries(schema.properties)) {
    if (Object.hasOwn(value, name)) checkOne(name, property, value[name]);
  }
  return value;
}
