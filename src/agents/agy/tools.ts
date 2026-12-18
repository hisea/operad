/**
 * agy's tools as `agy-tools.json` beside this module records them: how each
 * one is held, the tools agy adds by itself, and the agent a read-only run
 * starts. The file's shape is in `agy-tools.schema.json`; this module checks it
 * when it is loaded and fails with one line naming the problem.
 *
 * What makes a read-only run safe stays in code whatever the file or the
 * person's settings say: a read-only agent's list may name no `unheld` tool
 * and no tool the table does not know (`readOnlyToolsProblem`), the agent
 * adopts no customization (`inheritCustomizations: false`), every write is
 * denied, the agent's name is random, the run waits for its marker command,
 * and the verdict refuses an `unheld` tool (see `settings.ts`, `index.ts` and
 * `refusal.ts`). The file only describes agy and narrows the agent.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isRecord } from "../../platform/support.ts";

/**
 * How one tool is held: `asks` the ACP client, so the profile judges it;
 * stopped by the `settings`' deny rules; `unheld`, so nothing operad controls
 * stops it; or `inert`, running no command and changing no file.
 */
export type AgyToolHold = "asks" | "settings" | "unheld" | "inert";

const HOLDS: readonly AgyToolHold[] = ["asks", "settings", "unheld", "inert"];

/** The checked contents of `agy-tools.json`. */
export interface AgyToolTable {
  readonly agyVersion: string;
  readonly tools: Readonly<Record<string, { readonly hold: AgyToolHold; readonly reason: string }>>;
  readonly addedTools: Readonly<Record<string, { readonly reason: string }>>;
  readonly readOnlyAgent: {
    readonly description: string;
    readonly instructions: string;
    readonly tools: readonly string[];
  };
}

/** The shipped table's path. */
export const AGY_TOOLS_FILE = join(import.meta.dir, "agy-tools.json");

const TOOL_NAME = /^[a-z][a-z0-9_]*$/;
const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+$/;

function isHold(value: unknown): value is AgyToolHold {
  return typeof value === "string" && (HOLDS as readonly string[]).includes(value);
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function unknownKey(value: Record<string, unknown>, allowed: readonly string[], at: string): string | undefined {
  const extra = Object.keys(value).find((key) => !allowed.includes(key));
  return extra === undefined ? undefined : `${at}${extra} is not a field`;
}

/**
 * Why a read-only agent's tool list cannot be used, or undefined when it can:
 * every tool must be one the table knows and holds `asks`, `settings` or
 * `inert`. An `unheld` or unknown tool is refused, so no list weakens a
 * read-only run.
 */
export function readOnlyToolsProblem(tools: readonly string[], table: AgyToolTable, at: string): string | undefined {
  if (tools.length === 0) return `${at} names no tool`;
  for (const tool of tools) {
    const entry = Object.hasOwn(table.tools, tool) ? table.tools[tool] : undefined;
    if (entry === undefined) return `${at} names ${tool}, which agy ${table.agyVersion} has not been read to have`;
    if (entry.hold === "unheld") {
      return `${at} names ${tool}, which agy runs without asking, so a read-only run cannot have it`;
    }
  }
  if (new Set(tools).size !== tools.length) return `${at} names a tool twice`;
  return undefined;
}

/** The table a value holds, or one line naming what is wrong with it. */
export function checkAgyTools(value: unknown): AgyToolTable | string {
  if (!isRecord(value)) return "must be a JSON object";
  const extra = unknownKey(value, ["$schema", "agyVersion", "tools", "addedTools", "readOnlyAgent"], "");
  if (extra !== undefined) return extra;
  const version = value["agyVersion"];
  if (typeof version !== "string" || !VERSION.test(version)) return "agyVersion must be a version such as 1.6.0";

  const rawTools = value["tools"];
  if (!isRecord(rawTools) || Object.keys(rawTools).length === 0) return "tools must be an object naming at least one tool";
  const tools: Record<string, { hold: AgyToolHold; reason: string }> = {};
  for (const [name, entry] of Object.entries(rawTools)) {
    if (!TOOL_NAME.test(name)) return `tools.${name} is not a tool name`;
    if (!isRecord(entry)) return `tools.${name} must be an object`;
    const bad = unknownKey(entry, ["hold", "reason"], `tools.${name}.`);
    if (bad !== undefined) return bad;
    const hold = entry["hold"];
    if (!isHold(hold)) return `tools.${name}.hold must be one of ${HOLDS.join(", ")}`;
    const reason = entry["reason"];
    if (!text(reason)) return `tools.${name}.reason must be a non-empty line`;
    tools[name] = { hold, reason };
  }

  const rawAdded = value["addedTools"];
  if (!isRecord(rawAdded)) return "addedTools must be an object";
  const addedTools: Record<string, { reason: string }> = {};
  for (const [name, entry] of Object.entries(rawAdded)) {
    if (!Object.hasOwn(tools, name)) return `addedTools.${name} is not in tools`;
    if (!isRecord(entry)) return `addedTools.${name} must be an object`;
    const bad = unknownKey(entry, ["reason"], `addedTools.${name}.`);
    if (bad !== undefined) return bad;
    const reason = entry["reason"];
    if (!text(reason)) return `addedTools.${name}.reason must be a non-empty line`;
    addedTools[name] = { reason };
  }

  const agent = value["readOnlyAgent"];
  if (!isRecord(agent)) return "readOnlyAgent must be an object";
  const bad = unknownKey(agent, ["description", "instructions", "tools"], "readOnlyAgent.");
  if (bad !== undefined) return bad;
  const description = agent["description"];
  if (!text(description)) return "readOnlyAgent.description must be a non-empty string";
  const instructions = agent["instructions"];
  if (!text(instructions)) return "readOnlyAgent.instructions must be a non-empty string";
  const list = agent["tools"];
  if (!Array.isArray(list) || !list.every((item): item is string => typeof item === "string")) {
    return "readOnlyAgent.tools must be a list of tool names";
  }
  const table: AgyToolTable = {
    agyVersion: version,
    tools,
    addedTools,
    readOnlyAgent: { description, instructions, tools: list },
  };
  const problem = readOnlyToolsProblem(list, table, "readOnlyAgent.tools");
  return problem ?? table;
}

/** Reads and checks a table file; throws one line naming the file and the problem. */
export function loadAgyTools(path: string): AgyToolTable {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`agy's tool table ${path} cannot be read: ${error instanceof Error ? error.message : String(error)}`);
  }
  const checked = checkAgyTools(raw);
  if (typeof checked === "string") throw new Error(`agy's tool table ${path}: ${checked}`);
  return checked;
}

/** The shipped table, checked when this module loads. */
export const AGY_TOOL_TABLE: AgyToolTable = loadAgyTools(AGY_TOOLS_FILE);
