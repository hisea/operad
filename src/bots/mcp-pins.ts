/**
 * What a bot's MCP server offered when it first started: each tool's name,
 * description and input schema. A later start that finds any of them changed
 * (or a tool added or taken away) keeps the server off until the person agrees
 * (owner, 2026-12-20). A tool's description is text from outside: it is only
 * ever shown as quoted data, cut short, and never as an instruction.
 */

import { createHash } from "node:crypto";
import type { JsonObject, Store } from "../store/index.ts";
import { isRecord } from "../platform/support.ts";
import type { BotMcpServer } from "./mcp.ts";

export const MCP_PIN_TYPE = "bot-mcp-pin";

/** One tool as the server described it. `schema` is the input schema as canonical JSON text. */
export interface ToolPin {
  readonly name: string;
  readonly description: string;
  readonly schema: string;
}

/** What is kept for one server of one bot. */
export interface McpPin {
  /** Which setting of the server the tools were read under: another command or arguments start again. */
  readonly spec: string;
  readonly tools: readonly ToolPin[];
  /** The hash of the tools as the server gave them, before any text was masked; the tools above are masked. */
  readonly hash?: string | undefined;
  /** The tools a question was asked about, while it waits. */
  readonly asked?: { readonly hash: string; readonly question: string } | undefined;
  /** The tools the person did not agree to. */
  readonly declined?: string | undefined;
}

const pinId = (bot: string, server: string): string => `${bot}\u0000${server}`;

/** The text of a JSON value with its keys in order, so two equal schemas are equal texts. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** What the settings of one server come to: the pin is read again when it changes. */
export function specOf(server: BotMcpServer): string {
  return createHash("sha256").update(canonicalJson([server.command, server.args, [...server.envNames].sort()])).digest("hex");
}

/** The tools of a list as one text, equal when no tool differs. */
export function toolsHash(tools: readonly ToolPin[]): string {
  const sorted = [...tools].sort((left, right) => left.name.localeCompare(right.name));
  return createHash("sha256").update(canonicalJson(sorted)).digest("hex");
}

/** A tool as a server's `tools/list` gave it. */
export function toolPinOf(tool: unknown): ToolPin | undefined {
  if (!isRecord(tool) || typeof tool["name"] !== "string") return undefined;
  return {
    name: tool["name"],
    description: typeof tool["description"] === "string" ? tool["description"] : "",
    schema: canonicalJson(tool["inputSchema"] ?? null),
  };
}

function decodeTools(value: unknown): ToolPin[] {
  if (!Array.isArray(value)) return [];
  const found: ToolPin[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item["name"] !== "string") continue;
    found.push({
      name: item["name"],
      description: typeof item["description"] === "string" ? item["description"] : "",
      schema: typeof item["schema"] === "string" ? item["schema"] : "null",
    });
  }
  return found;
}

/** The pin kept for a server, or undefined when it never started. */
export function readPin(store: Store, bot: string, server: string): McpPin | undefined {
  const stored = store.get(MCP_PIN_TYPE, pinId(bot, server));
  if (stored === undefined) return undefined;
  const data = stored.data;
  const asked = data["asked"];
  return {
    spec: typeof data["spec"] === "string" ? data["spec"] : "",
    tools: decodeTools(data["tools"]),
    ...(typeof data["hash"] === "string" ? { hash: data["hash"] } : {}),
    ...(isRecord(asked) && typeof asked["hash"] === "string" && typeof asked["question"] === "string"
      ? { asked: { hash: asked["hash"], question: asked["question"] } }
      : {}),
    ...(typeof data["declined"] === "string" ? { declined: data["declined"] } : {}),
  };
}

/** What hides the secret values in a text. */
export interface TextMask {
  text(text: string): string;
}

// Keeps a pin: the only code that stores one. The texts that came from outside, the names, descriptions
// and schemas of the tools, pass the mask here; the spec, the hashes and the question's id are the
// module's own and are never touched.
export function writePin(store: Store, bot: string, server: string, pin: McpPin, mask: TextMask): void {
  const data: JsonObject = {
    spec: pin.spec,
    tools: pin.tools.map((tool) => ({ name: mask.text(tool.name), description: mask.text(tool.description), schema: mask.text(tool.schema) })),
    ...(pin.hash === undefined ? {} : { hash: pin.hash }),
    ...(pin.asked === undefined ? {} : { asked: { hash: pin.asked.hash, question: pin.asked.question } }),
    ...(pin.declined === undefined ? {} : { declined: pin.declined }),
  };
  store.put(MCP_PIN_TYPE, pinId(bot, server), data, `bot.mcp.pin:${bot}`);
}

/**
 * Forgets the pins of a bot's servers that are not in `keep` as they are now:
 * a server taken out, or one whose command, arguments or secret names differ
 * from what the pin was made for, starts again as a first start.
 */
export function dropPins(store: Store, bot: string, keep: readonly BotMcpServer[]): void {
  const specs = new Map(keep.map((server) => [server.name, specOf(server)]));
  let cursor: string | undefined;
  do {
    const page = store.list(MCP_PIN_TYPE, { ...(cursor === undefined ? {} : { cursor }), limit: 1000 });
    for (const object of page.objects) {
      const [owner, server] = object.id.split("\u0000");
      if (owner !== bot || server === undefined) continue;
      const wanted = specs.get(server);
      if (wanted === undefined || readPin(store, bot, server)?.spec !== wanted) store.remove(MCP_PIN_TYPE, object.id, `bot.mcp.unpin:${bot}`);
    }
    cursor = page.next;
  } while (cursor !== undefined);
}

/** How one of a bot's tool servers stands: given to its sessions, kept off, or off until the person answers. */
export type McpServerState = "on" | "off" | "waiting";

/** The state of a server by its setting and the tools kept for it; nothing of the server itself is read. */
export function mcpServerState(store: Store, bot: string, server: BotMcpServer): McpServerState {
  if (server.off === true) return "off";
  const pin = readPin(store, bot, server.name);
  if (pin === undefined || pin.spec !== specOf(server)) return "on";
  if (pin.asked !== undefined) return "waiting";
  return pin.declined === undefined ? "on" : "off";
}

/** A text of outside origin as quoted data, cut short. */
function quoted(text: string): string {
  const cut = [...text.replace(/\s+/g, " ").trim()];
  return JSON.stringify(cut.length > 160 ? `${cut.slice(0, 160).join("")}…` : cut.join(""));
}

/** What differs between the tools a server was pinned with and what it offers now, one line each. */
export function toolChanges(before: readonly ToolPin[], now: readonly ToolPin[]): string[] {
  const lines: string[] = [];
  const earlier = new Map(before.map((tool) => [tool.name, tool]));
  const later = new Map(now.map((tool) => [tool.name, tool]));
  for (const tool of now) {
    const old = earlier.get(tool.name);
    if (old === undefined) {
      lines.push(`new tool ${quoted(tool.name)}, description ${quoted(tool.description)}`);
      continue;
    }
    if (old.description !== tool.description) {
      lines.push(`tool ${quoted(tool.name)}: description was ${quoted(old.description)}, is now ${quoted(tool.description)}`);
    }
    if (old.schema !== tool.schema) lines.push(`tool ${quoted(tool.name)}: its input changed`);
  }
  for (const tool of before) if (!later.has(tool.name)) lines.push(`tool ${quoted(tool.name)} is gone`);
  return lines;
}
