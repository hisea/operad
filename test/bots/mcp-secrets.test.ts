/** The file of secrets of the tool servers: its schema beside the module, and the file the module writes keeps to it. */

import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  McpSecretsError,
  MCP_SECRETS_SCHEMA,
  MCP_SECRETS_SCHEMA_FILE,
  mcpSecretsPath,
  readMcpSecrets,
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

describe("the file of secrets is read as its schema says", () => {
  const VALUE = "abcdef-value-12";
  const cases: readonly [string, unknown, RegExp][] = [
    ["a value that is too short", { ada: { files: { API_KEY: "short" } } }, /a value of API_KEY that is not a text of 6 to 20000 characters/],
    ["a value that is not text", { ada: { files: { API_KEY: 7 } } }, /a value of API_KEY that is not a text/],
    ["a name of an environment value that is not allowed", { ada: { files: { "bad name": VALUE } } }, /a name that is not allowed: "bad name"/],
    ["a name of a server that is not allowed", { ada: { "bad name": { API_KEY: VALUE } } }, /a name that is not allowed: "bad name"/],
    ["a server that has no values", { ada: { files: "text" } }, /no list of values under "files"/],
    ["a bot that has no servers", { ada: "text" }, /no list of servers for this bot/],
  ];
  for (const [what, file, line] of cases) {
    test(`${what}: the bot's secrets are not used, the line names the name and never a value, and the others are read`, async () => {
      const home = await tempRoot();
      writeFileSync(mcpSecretsPath(home), JSON.stringify({ ...(file as Record<string, unknown>), bob: { notes: { TOKEN: VALUE } } }));
      let thrown: unknown;
      try {
        readMcpSecrets(home, "ada");
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(McpSecretsError);
      const message = thrown instanceof Error ? thrown.message : "";
      expect(message).toMatch(line);
      expect(message).not.toContain(VALUE);
      expect(message).not.toContain("short");
      expect(readMcpSecrets(home, "bob")).toEqual({ notes: { TOKEN: VALUE } });
      // A write for another bot leaves the entry as it is, and a write for the bot itself repairs it.
      await writeMcpSecrets(home, "carl", { files: { API_KEY: VALUE } });
      expect((JSON.parse(readFileSync(mcpSecretsPath(home), "utf8")) as Record<string, unknown>)["ada"]).toEqual((file as Record<string, unknown>)["ada"]);
      await writeMcpSecrets(home, "ada", { files: { API_KEY: VALUE } });
      expect(readMcpSecrets(home, "ada")).toEqual({ files: { API_KEY: VALUE } });
    });
  }

  test("a bot name that is not allowed is not used by anyone, and says so only when the file is read for it", async () => {
    const home = await tempRoot();
    writeFileSync(mcpSecretsPath(home), JSON.stringify({ "Bad Bot": { files: { API_KEY: VALUE } }, ada: { files: { API_KEY: VALUE } } }));
    expect(readMcpSecrets(home, "ada")).toEqual({ files: { API_KEY: VALUE } });
    expect(() => readMcpSecrets(home, "Bad Bot")).toThrow(/a name that is not allowed: "Bad Bot"/);
  });
});
