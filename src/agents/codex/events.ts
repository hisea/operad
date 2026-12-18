/**
 * Turns the item stream of `codex app-server` into AgentEvents: streamed and
 * completed assistant text, tool start/end with a summary and first error
 * line, and the open-call bookkeeping that suppresses a refused call's error.
 */

import {
  firstErrorLine,
  summarizeCall,
  type AccessProfile,
} from "../access/index.ts";
import { isRecord } from "../../platform/support.ts";
import { maskSecrets, type SessionRuntime } from "../runtime/session.ts";
import { TextBlocks } from "../worker/lines.ts";

const TOOL_ITEMS = new Set([
  "commandExecution",
  "fileChange",
  "mcpToolCall",
  "dynamicToolCall",
  "collabAgentToolCall",
  "imageGeneration",
  "webSearch",
  "imageView",
]);

function isToolItem(item: Readonly<Record<string, unknown>>): boolean {
  return typeof item["type"] === "string" && TOOL_ITEMS.has(item["type"]);
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** The name a tool item goes by. */
export function toolNameOf(item: Readonly<Record<string, unknown>>): string {
  switch (item["type"]) {
    case "commandExecution":
      return "bash";
    case "fileChange":
      return "edit";
    case "mcpToolCall": {
      const server = textOf(item["server"]);
      const tool = textOf(item["tool"]) ?? "tool";
      return server === undefined ? tool : `mcp__${server}__${tool}`;
    }
    case "dynamicToolCall":
      return textOf(item["tool"]) ?? "tool";
    case "imageGeneration":
      return "image_gen";
    case "webSearch":
      return "web_search";
    case "imageView":
      return "image_view";
    case "collabAgentToolCall":
      return "collab_agent";
    default: {
      const type = textOf(item["type"]) ?? "tool";
      return type.slice(0, 60);
    }
  }
}

function changesOf(item: Readonly<Record<string, unknown>>): readonly Readonly<Record<string, unknown>>[] {
  const changes = item["changes"];
  return Array.isArray(changes)
    ? changes.filter((change): change is Readonly<Record<string, unknown>> => isRecord(change))
    : [];
}

/** The input of a tool item in the words `summarizeCall` takes. */
function inputOf(item: Readonly<Record<string, unknown>>): Record<string, unknown> {
  switch (item["type"]) {
    case "commandExecution": {
      const command = textOf(item["command"]);
      return command === undefined ? {} : { command };
    }
    case "fileChange": {
      const path = textOf(changesOf(item)[0]?.["path"]);
      return path === undefined ? {} : { path };
    }
    case "mcpToolCall":
      return { description: `${textOf(item["server"]) ?? "mcp"} ${textOf(item["tool"]) ?? "tool"}` };
    case "dynamicToolCall":
      return { description: textOf(item["tool"]) ?? "tool" };
    case "imageGeneration":
      return { description: "Image generation" };
    case "webSearch": {
      const query = textOf(item["query"]);
      return query === undefined ? {} : { query };
    }
    case "imageView": {
      const path = textOf(item["path"]);
      return path === undefined ? {} : { path };
    }
    default:
      return {};
  }
}

function contentText(value: unknown): string {
  if (!Array.isArray(value)) return "";
  const parts: string[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const text = textOf(entry["text"]);
    if (text !== undefined) parts.push(text);
  }
  return parts.join("\n");
}

/** The text a tool item carries; images are not text and are left out. */
function outputOf(
  item: Readonly<Record<string, unknown>>,
  accumulated: string,
  patches: unknown,
): string {
  const parts: string[] = [];
  switch (item["type"]) {
    case "commandExecution": {
      const aggregated = textOf(item["aggregatedOutput"]);
      if (aggregated !== undefined) parts.push(aggregated);
      break;
    }
    case "fileChange": {
      const changes = Array.isArray(patches) ? patches : item["changes"];
      if (Array.isArray(changes)) {
        for (const change of changes) {
          if (isRecord(change) && typeof change["path"] === "string") {
            parts.push(`changed ${change["path"]}`);
          }
        }
      }
      break;
    }
    case "mcpToolCall": {
      const error = isRecord(item["error"]) ? textOf(item["error"]["message"]) : undefined;
      if (error !== undefined) parts.push(error);
      const result = isRecord(item["result"]) ? item["result"] : undefined;
      if (result !== undefined) {
        const content = contentText(result["content"]);
        if (content.length > 0) parts.push(content);
      }
      break;
    }
    case "dynamicToolCall": {
      const content = contentText(item["contentItems"]);
      if (content.length > 0) parts.push(content);
      break;
    }
    case "imageGeneration": {
      const saved = textOf(item["savedPath"]);
      if (saved !== undefined) parts.push(`saved ${saved}`);
      break;
    }
    case "imageView": {
      const path = textOf(item["path"]);
      if (path !== undefined) parts.push(`read ${path}`);
      break;
    }
    default:
      break;
  }
  if (accumulated.length > 0 && !parts.includes(accumulated)) parts.push(accumulated);
  return parts.join("\n");
}

function failedOf(item: Readonly<Record<string, unknown>>): boolean {
  switch (item["type"]) {
    case "commandExecution":
    case "fileChange":
    case "mcpToolCall":
    case "dynamicToolCall":
      return item["status"] === "failed" || item["status"] === "declined";
    case "imageGeneration":
      return isRecord(item["failure"]);
    default:
      return false;
  }
}

function terminal(item: Readonly<Record<string, unknown>>): boolean {
  return (
    item["status"] === "completed" ||
    item["status"] === "failed" ||
    item["status"] === "declined"
  );
}

interface OpenCall {
  readonly name: string;
  readonly at: number;
  denied: boolean;
}

export interface CodexEventsOptions {
  readonly runtime: SessionRuntime;
  readonly now: () => number;
  readonly cwd: string;
  readonly profile: AccessProfile;
  readonly secrets: readonly string[];
  readonly active: () => boolean;
}

/** Turns Codex app-server notifications into AgentEvents. */
export class CodexEvents {
  private readonly options: CodexEventsOptions;
  private readonly open = new Map<string, OpenCall>();
  private readonly messages = new Map<string, string>();
  private readonly outputs = new Map<string, string>();
  private readonly patches = new Map<string, unknown>();
  private readonly blocks = new TextBlocks();
  private lastTextId: string | undefined;
  private text = "";

  constructor(options: CodexEventsOptions) {
    this.options = options;
  }

  /** What the agent said after its last tool call. */
  get finalText(): string {
    return this.text;
  }

  /** Takes one notification of the running turn. */
  handle(method: string, params: Readonly<Record<string, unknown>>): void {
    if (!this.options.active()) return;
    switch (method) {
      case "item/started": {
        const item = params["item"];
        if (!isRecord(item)) return;
        const id = item["id"];
        if (item["type"] === "agentMessage" && typeof id === "string" && !this.messages.has(id)) {
          this.messages.set(id, "");
        }
        if (isToolItem(item)) this.start(item);
        return;
      }
      case "item/completed": {
        const item = params["item"];
        if (!isRecord(item)) return;
        if (item["type"] === "agentMessage") {
          this.completeMessage(item);
          return;
        }
        if (isToolItem(item)) this.end(item);
        return;
      }
      case "item/agentMessage/delta": {
        const delta = params["delta"];
        if (typeof delta !== "string" || delta.length === 0) return;
        const id = params["itemId"];
        if (typeof id === "string") {
          this.messages.set(id, (this.messages.get(id) ?? "") + delta);
        }
        this.emitText(typeof id === "string" ? id : undefined, delta);
        return;
      }
      case "item/reasoning/textDelta":
      case "item/reasoning/summaryTextDelta": {
        const delta = params["delta"];
        if (typeof delta !== "string" || delta.length === 0) return;
        this.options.runtime.emit({
          type: "thinking",
          text: maskSecrets(delta, this.options.secrets),
        });
        return;
      }
      case "item/commandExecution/outputDelta": {
        const delta = params["delta"];
        const id = params["itemId"];
        if (typeof delta !== "string" || typeof id !== "string") return;
        this.outputs.set(id, (this.outputs.get(id) ?? "") + delta);
        return;
      }
      case "item/fileChange/patchUpdated": {
        const id = params["itemId"];
        if (typeof id === "string" && Array.isArray(params["changes"])) {
          this.patches.set(id, params["changes"]);
        }
        return;
      }
      default:
        return;
    }
  }

  /** Marks the call an approval request refused so its error is not logged. */
  blocked(toolCallId: string): void {
    const open = this.open.get(toolCallId);
    if (open !== undefined) open.denied = true;
  }

  private completeMessage(item: Readonly<Record<string, unknown>>): void {
    const id = item["id"];
    if (typeof id !== "string") return;
    const seen = this.messages.get(id) ?? "";
    const full = textOf(item["text"]);
    if (seen.length === 0 && full !== undefined) {
      this.messages.set(id, full);
      this.emitText(id, full);
    }
  }

  private emitText(id: string | undefined, text: string): void {
    if (text.length === 0) return;
    const key = id ?? this.lastTextId ?? "";
    if (this.lastTextId !== undefined && key !== this.lastTextId) this.blocks.end();
    this.lastTextId = key;
    const masked = maskSecrets(text, this.options.secrets);
    this.text += text;
    this.options.runtime.emit({ type: "text", text: this.blocks.join(masked) });
  }

  private start(item: Readonly<Record<string, unknown>>): void {
    const id = item["id"];
    if (typeof id !== "string" || this.open.has(id)) return;
    this.text = "";
    this.blocks.end();
    const name = toolNameOf(item);
    const at = this.options.now();
    const summary = summarizeCall(
      this.options.profile,
      name,
      inputOf(item),
      this.options.cwd,
      { secrets: this.options.secrets, keepLines: true },
    );
    const denied = summary?.includes(" denied by the access profile") === true;
    this.open.set(id, { name, at, denied });
    this.options.runtime.emit({
      type: "tool-start",
      id,
      name,
      ...(summary === undefined ? {} : { summary }),
    });
    if (terminal(item)) this.end(item);
  }

  private end(item: Readonly<Record<string, unknown>>): void {
    const id = item["id"];
    if (typeof id !== "string") return;
    const call = this.open.get(id);
    if (call === undefined) return;
    this.open.delete(id);
    const output = outputOf(item, this.outputs.get(id) ?? "", this.patches.get(id));
    this.outputs.delete(id);
    this.patches.delete(id);
    const failed = failedOf(item);
    const error =
      failed && !call.denied
        ? firstErrorLine(output.length > 0 ? output : "the call failed", {
            secrets: this.options.secrets,
          })
        : undefined;
    const duration = item["durationMs"];
    const durationMs =
      typeof duration === "number"
        ? Math.max(0, duration)
        : Math.max(0, this.options.now() - call.at);
    this.options.runtime.emit({
      type: "tool-end",
      id,
      name: call.name,
      ...(failed && error !== undefined ? { error } : {}),
      durationMs,
    });
  }
}
