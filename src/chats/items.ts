/**
 * The steps of an agent's reply, in order: its thinking, its tool calls and
 * the pieces of its text between them. Tool output is never stored.
 */

import {
  REFUSED_IN_LOG,
  summarizeCall,
  type AccessProfile,
} from "../agents/index.ts";
import type { ChatLiveItem, ChatMessageItem, ChatMessageToolResult } from "./types.ts";

/** The most items one message keeps; anything past it is only counted. */
export const MESSAGE_ITEM_LIMIT = 500;
/** The most characters one thinking item keeps. */
export const THINKING_ITEM_CHARS = 4000;
/** The most characters one tool summary or error keeps. */
export const TOOL_TEXT_CHARS = 300;

const SECRET_NAME = /(KEY|TOKEN|SECRET|PASS|PASSWORD|AUTH|CREDENTIAL)/i;
const SECRET_MIN_CHARS = 6;
const MASK = "***";
const REFUSED_PATTERN = /\b(?:denied|refused) by the access profile\b/i;

/** The environment secrets the access summary already masks, plus any given. */
function secretValuesOf(
  secrets: readonly string[] | undefined,
  env: Readonly<Record<string, string | undefined>>,
): readonly string[] {
  const values = new Set<string>();
  for (const value of secrets ?? []) if (value.length > 0) values.add(value);
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && value.length >= SECRET_MIN_CHARS && SECRET_NAME.test(name)) values.add(value);
  }
  return [...values].sort((left, right) => right.length - left.length);
}

/** Masks every known secret value in a stored string. */
export function maskStoredText(
  text: string,
  secrets: readonly string[] | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  let masked = text;
  for (const secret of secretValuesOf(secrets, env)) {
    masked = masked.split(secret).join(MASK);
    const escaped = JSON.stringify(secret).slice(1, -1);
    if (escaped !== secret) masked = masked.split(escaped).join(MASK);
  }
  return masked;
}

function cut(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return cut(flat, max);
}

function deniedSummary(summary: string | undefined): boolean {
  return summary !== undefined && REFUSED_PATTERN.test(summary);
}

type RawItem =
  | { readonly kind: "text"; text: string }
  | { readonly kind: "thinking"; text: string }
  | {
      readonly kind: "tool";
      name: string;
      summary?: string | undefined;
      result: ChatMessageToolResult;
      error?: string | undefined;
      reason?: string | undefined;
    };

interface Entry {
  readonly item: RawItem;
  readonly at: number;
  /** The step's place among the reply's live steps; absent when it is past the item limit. */
  index?: number;
  /** The stored form last sent, to skip a publish that changed nothing. */
  published?: string;
}

interface OpenTool {
  readonly item: Extract<RawItem, { kind: "tool" }>;
  readonly entry: Entry;
}

export interface BuiltItems {
  readonly items: readonly ChatMessageItem[];
  readonly omitted: number;
}

/** Builds one message's items, keeping their order and the limits. */
export class MessageItemBuilder {
  private readonly items: Entry[] = [];
  private readonly open = new Map<string, OpenTool>();
  private total = 0;
  private tail: Entry | undefined;
  private nextIndex = 0;
  private readonly secretsGiven: readonly string[] | (() => readonly string[]) | undefined;
  private readonly profile: AccessProfile;
  private readonly cwd: string;
  private readonly emit: ((item: ChatLiveItem) => void) | undefined;
  private readonly at: () => number;

  constructor(options: {
    readonly profile: AccessProfile;
    readonly cwd: string;
    // A list, or a function asked each time: the values of the moment.
    readonly secrets?: readonly string[] | (() => readonly string[]) | undefined;
    readonly emit?: ((item: ChatLiveItem) => void) | undefined;
    readonly at?: (() => number) | undefined;
  }) {
    this.profile = options.profile;
    this.cwd = options.cwd;
    this.secretsGiven = options.secrets;
    this.emit = options.emit;
    this.at = options.at ?? (() => 0);
  }

  /** Adds a piece of the reply's text, joining it to the text item before it. */
  text(text: string): void {
    if (text.length === 0) return;
    const last = this.tail;
    if (last?.item.kind === "text") {
      last.item.text += text;
      return;
    }
    this.add({ kind: "text", text });
  }

  /** Records a thinking piece, joining it to the thinking item before it, and sends it on the live stream. */
  thinking(text: string): void {
    if (text.length === 0) return;
    const last = this.tail;
    if (last?.item.kind === "thinking") {
      last.item.text += text;
      this.publish(last);
      return;
    }
    const entry = this.add({ kind: "thinking", text });
    this.publish(entry);
  }

  /** Records a tool call at its place, with its summary when one is known. */
  toolStart(event: {
    readonly id: string;
    readonly name: string;
    readonly input?: unknown;
    readonly summary?: string | undefined;
  }): void {
    if (this.open.has(event.id)) return;
    const summary =
      event.summary ??
      summarizeCall(this.profile, event.name, event.input, this.cwd, { secrets: this.secrets });
    const item: Extract<RawItem, { kind: "tool" }> = {
      kind: "tool",
      name: event.name,
      ...(summary === undefined ? {} : { summary }),
      result: "running",
    };
    const entry = this.add(item);
    this.open.set(event.id, { item, entry });
    this.publish(entry);
  }

  /** Records how a tool call ended and sends it again at the same index on the live stream. */
  toolEnd(event: {
    readonly id: string;
    readonly name?: string | undefined;
    readonly error?: string | undefined;
  }): void {
    const opened = this.open.get(event.id);
    this.open.delete(event.id);
    let entry: Entry;
    let item: Extract<RawItem, { kind: "tool" }>;
    if (opened === undefined) {
      item = {
        kind: "tool",
        name: event.name ?? "tool",
        result: "ok",
      };
      entry = this.add(item);
    } else {
      item = opened.item;
      entry = opened.entry;
    }
    const error = event.error;
    const refused =
      deniedSummary(item.summary) ||
      error?.toLowerCase() === REFUSED_IN_LOG.toLowerCase() ||
      (error !== undefined && REFUSED_PATTERN.test(error));
    if (refused) {
      item.result = "refused";
      item.reason = deniedSummary(item.summary) ? item.summary : (error ?? REFUSED_IN_LOG);
      delete item.error;
    } else if (error !== undefined) {
      item.result = "failed";
      item.error = error;
      delete item.reason;
    } else {
      item.result = "ok";
      delete item.error;
      delete item.reason;
    }
    this.publish(entry);
  }

  /** The stored items and the count left out past the limit. */
  build(): BuiltItems {
    // A call with no end yet is stored as before: ok, or refused by its access summary.
    for (const opened of this.open.values()) {
      opened.item.result = deniedSummary(opened.item.summary) ? "refused" : "ok";
      if (opened.item.result === "refused") {
        opened.item.reason = opened.item.summary ?? REFUSED_IN_LOG;
      }
    }
    this.open.clear();
    return {
      items: this.items.map((entry) => this.stored(entry.item)),
      omitted: Math.max(0, this.total - this.items.length),
    };
  }

  private add(item: RawItem): Entry {
    this.total += 1;
    const entry: Entry = { item, at: this.at() };
    if (this.items.length < MESSAGE_ITEM_LIMIT) {
      if (item.kind !== "text") entry.index = this.nextIndex++;
      this.items.push(entry);
    }
    this.tail = entry;
    return entry;
  }

  private publish(entry: Entry): void {
    if (entry.item.kind === "text" || entry.index === undefined) return;
    const item = this.stored(entry.item);
    const key = JSON.stringify(item);
    if (entry.published === key) return;
    entry.published = key;
    this.emit?.({ index: entry.index, at: entry.at, item });
  }

  private stored(raw: RawItem): ChatMessageItem {
    if (raw.kind === "text") {
      return { kind: "text", text: this.mask(raw.text) };
    }
    if (raw.kind === "thinking") {
      return { kind: "thinking", text: cut(this.mask(raw.text), THINKING_ITEM_CHARS) };
    }
    return {
      kind: "tool",
      name: this.mask(raw.name),
      ...(raw.summary === undefined ? {} : { summary: oneLine(this.mask(raw.summary), TOOL_TEXT_CHARS) }),
      result: raw.result,
      ...(raw.error === undefined ? {} : { error: oneLine(this.mask(raw.error), TOOL_TEXT_CHARS) }),
      ...(raw.reason === undefined ? {} : { reason: oneLine(this.mask(raw.reason), TOOL_TEXT_CHARS) }),
    };
  }

  private get secrets(): readonly string[] | undefined {
    return typeof this.secretsGiven === "function" ? this.secretsGiven() : this.secretsGiven;
  }

  private mask(text: string): string {
    return maskStoredText(text, this.secrets);
  }
}
