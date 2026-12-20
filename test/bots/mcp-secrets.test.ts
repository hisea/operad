/** The file of secrets of the tool servers: its schema beside the module, and the file the module writes keeps to it. */

import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MCP_SECRETS_SCHEMA,
  MCP_SECRETS_SCHEMA_FILE,
  mcpSecretsPath,
  writeMcpSecrets,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

interface Rule {
  readonly type?: string;
  readonly pattern?: string;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly propertyNames?: Rule;
  readonly additionalProperties?: Rule;
}

interface Schema extends Rule {
  readonly $id: string;
}

const schema = JSON.parse(readFileSync(fileURLToPath(new URL(`../../src/bots/${MCP_SECRETS_SCHEMA_FILE}`, import.meta.url)), "utf8")) as Schema;

/** The problems of a value against the part of JSON Schema this file's schema uses. */
function problems(rule: Rule, value: unknown, at: string): string[] {
  if (rule.type === "string") {
    if (typeof value !== "string") return [`${at} is not a string`];
    const found: string[] = [];
    if (rule.minLength !== undefined && value.length < rule.minLength) found.push(`${at} is shorter than ${rule.minLength}`);
    if (rule.maxLength !== undefined && value.length > rule.maxLength) found.push(`${at} is longer than ${rule.maxLength}`);
    if (rule.pattern !== undefined && !new RegExp(rule.pattern).test(value)) found.push(`${at} does not match ${rule.pattern}`);
    return found;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [`${at} is not an object`];
  const found: string[] = [];
  for (const [key, item] of Object.entries(value)) {
    if (rule.propertyNames !== undefined) found.push(...problems(rule.propertyNames, key, `${at}.${key} (name)`));
    if (rule.additionalProperties !== undefined) found.push(...problems(rule.additionalProperties, item, `${at}.${key}`));
  }
  return found;
}

describe("the schema of the file of secrets", () => {
  test("sits beside the module under the name and the id the module exports", () => {
    expect(schema.$id).toBe(MCP_SECRETS_SCHEMA);
    expect(MCP_SECRETS_SCHEMA_FILE).toBe("mcp-secrets.schema.json");
    expect(schema.type).toBe("object");
  });

  test("accepts the file the module writes, and refuses a short value, a value that is not text and a bad name", async () => {
    const home = await tempRoot();
    await writeMcpSecrets(home, "ada", { files: { API_KEY: "abcdef12", OTHER_KEY: "x".repeat(20_000) } });
    await writeMcpSecrets(home, "bob", { notes: { TOKEN: "tok-123456" } });
    const written: unknown = JSON.parse(readFileSync(mcpSecretsPath(home), "utf8"));
    expect(problems(schema, written, "file")).toEqual([]);
    expect(problems(schema, { ada: { files: { API_KEY: "short" } } }, "file")).toHaveLength(1);
    expect(problems(schema, { ada: { files: { API_KEY: 7 } } }, "file")).toHaveLength(1);
    expect(problems(schema, { ada: { files: { "bad name": "abcdef12" } } }, "file")).toHaveLength(1);
    expect(problems(schema, { "Bad Bot": {} }, "file")).toHaveLength(1);
    expect(problems(schema, { ada: { files: { API_KEY: "x".repeat(20_001) } } }, "file")).toHaveLength(1);
    expect(join(home, "mcp-secrets.json")).toBe(mcpSecretsPath(home));
  });
});
