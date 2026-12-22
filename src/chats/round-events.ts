/** What a running round's session has said so far: the reply's text, its steps, its usage and its end. */

import type { AgentEndReason, AgentEvent, AgentUsage } from "../agents/index.ts";
import type { MessageItemBuilder } from "./items.ts";

/** How a session ended, as the reply keeps it. */
export interface RoundEnd {
  readonly reason: AgentEndReason;
  readonly sessionId?: string | undefined;
  readonly message?: string | undefined;
  readonly retryable?: boolean | undefined;
  readonly usage?: AgentUsage | undefined;
  /** The agent says it compacted its context in this turn. */
  readonly compacted?: boolean | undefined;
}

export interface HeardOptions {
  readonly clock: () => number;
  /** Makes the builder of the reply's steps; `at` is the length of the reply's text so far. */
  readonly items: (at: () => number) => MessageItemBuilder;
  /** Sends a piece of the reply's text to who watches it. */
  readonly push: (piece: string) => void;
  /** Takes the secret values out of what the agent says of its end. */
  readonly mask: (text: string) => string;
}

export class Heard {
  readonly items: MessageItemBuilder;
  /** The reply's text so far, as the agent said it. */
  text = "";
  /** When the last piece of text came, or the end when none did. */
  lastPiece: number | undefined;
  /** What the agent last reported while it ran. */
  usage: AgentUsage | undefined;
  /** Undefined while it runs, and for a stream that closed without an end. */
  end: RoundEnd | undefined;
  private readonly options: HeardOptions;
  private afterTool = false;

  constructor(options: HeardOptions) {
    this.options = options;
    this.items = options.items(() => this.text.length);
  }

  /** Takes one event. A question is the chat's to store; the other kinds leave nothing in a reply. */
  take(event: AgentEvent): void {
    switch (event.type) {
      case "text":
        this.takeText(event.text);
        break;
      case "thinking":
        this.items.thinking(event.text);
        break;
      case "tool-start":
        this.items.toolStart(event);
        this.toolSeen();
        break;
      case "tool-end":
        this.items.toolEnd(event);
        this.toolSeen();
        break;
      case "usage":
        this.usage = event.usage;
        break;
      case "end":
        this.takeEnd(event);
        break;
      default:
        break;
    }
  }

  private toolSeen(): void {
    if (this.text.length > 0) this.afterTool = true;
  }

  private takeText(text: string): void {
    if (text.length === 0) return;
    this.items.text(text);
    // Text after a tool call is a paragraph of its own.
    const apart = this.afterTool && !this.text.endsWith("\n\n") && !text.startsWith("\n\n");
    const piece = apart ? `\n\n${text}` : text;
    this.text += piece;
    this.lastPiece = this.options.clock();
    this.options.push(piece);
    this.afterTool = false;
  }

  private takeEnd(event: Extract<AgentEvent, { type: "end" }>): void {
    this.end = {
      reason: event.reason,
      sessionId: event.sessionId ?? undefined,
      message: event.message === undefined ? undefined : this.options.mask(event.message),
      retryable: event.retryable === true,
      usage: event.usage,
      compacted: event.compaction !== undefined,
    };
    this.lastPiece ??= this.options.clock();
  }
}
