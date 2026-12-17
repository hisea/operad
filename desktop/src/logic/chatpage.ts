// What the chat page shows, free of any view: its title, who said each
// message, the rows of its list (newest first, for a list that rests at the
// bottom), the reply this window sent, the draft it may send and which code
// blocks are diagrams.
import type { Message, Question } from "../api/operad-api";
import type { ChatView, EndedQuestion } from "./chatstate";
import { WORDS } from "./words";

/** One row of the chat's list. */
export type ChatRow =
  | { readonly kind: "message"; readonly key: string; readonly message: Message }
  | { readonly kind: "output"; readonly key: string; readonly text: string }
  | { readonly kind: "ended"; readonly key: string; readonly ended: EndedQuestion }
  | { readonly kind: "question"; readonly key: string; readonly question: Question };

/** The page's title: the task's, else the bot's or project's. */
export function chatTitle(view: ChatView): string {
  if (view.task !== undefined) return view.task.title ?? view.task.id;
  if (view.kind === "project") return `${WORDS.project} · ${view.owner}`;
  if (view.kind === "bot") return `${WORDS.bot} · ${view.owner}`;
  return `${WORDS.task} · ${view.owner}`;
}

/** Who said a message: the person, the chat's agent, or nobody for a note. */
export function speakerOf(message: Message, view: ChatView): string {
  if (message.from === "person") return WORDS.you;
  if (message.from === "agent") return view.agent ?? WORDS.agent;
  return "";
}

/**
 * The rows in reading order (the messages, the reply being written, the
 * questions that ended, the open questions) given newest first: item 0 is
 * the bottom of an inverted list.
 */
export function chatRows(view: ChatView): readonly ChatRow[] {
  const rows: ChatRow[] = view.messages.map((message) => ({ kind: "message", key: `message:${message.id}`, message }));
  if (view.output !== "") rows.push({ kind: "output", key: "output", text: view.output });
  for (const ended of view.ended) rows.push({ kind: "ended", key: `ended:${ended.id}`, ended });
  for (const question of view.questions) rows.push({ kind: "question", key: `question:${question.id}`, question });
  return rows.reverse();
}

/** The reply this window sent, added once: the stream may have brought it already. */
export function withSent(view: ChatView, sent: Message): ChatView {
  if (view.messages.some((message) => message.id === sent.id)) return view;
  return { ...view, messages: [...view.messages, sent] };
}

/** The text to send, or undefined while nothing is typed or an input method still composes. */
export function draftToSend(draft: string, composing: boolean): string | undefined {
  if (composing) return undefined;
  const text = draft.trim();
  return text === "" ? undefined : text;
}

/** A code block drawn as a diagram: one in the language mermaid. */
export function isDiagram(block: { readonly language?: string }): boolean {
  return block.language?.toLowerCase() === "mermaid";
}

/** An SVG as the source of an image. */
export function svgSource(svg: string): string {
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

// How long a reply took: "45s", "3m 48s", "1h 5m"; whole seconds, "<1s" under half a second.
export function formatTook(ms: number): string {
  const total = Math.round(ms / 1000);
  if (total < 1) return "<1s";
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
  if (minutes > 0) return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

// How many tokens a reply used: the count under 1,000, then "1.5k", "86k", "1.2M".
export function formatTokens(count: number): string {
  const tokens = Math.round(count);
  const word = tokens === 1 ? "token" : "tokens";
  if (tokens < 1000) return `${tokens} ${word}`;
  const tenths = (value: number): string => String(Math.round(value * 10) / 10);
  if (tokens < 10_000) return `${tenths(tokens / 1000)}k ${word}`;
  if (tokens < 999_500) return `${Math.round(tokens / 1000)}k ${word}`;
  return `${tenths(tokens / 1_000_000)}M ${word}`;
}

// The line under an agent's reply, "3m 48s · 86k tokens": each half only when known, nothing when neither is.
export function replyStats(message: Pick<Message, "from" | "tookMs" | "tokens">): string | undefined {
  if (message.from !== "agent") return undefined;
  const parts = [
    ...(message.tookMs === undefined ? [] : [formatTook(message.tookMs)]),
    ...(message.tokens === undefined ? [] : [formatTokens(message.tokens)]),
  ];
  return parts.length === 0 ? undefined : parts.join(" · ");
}
