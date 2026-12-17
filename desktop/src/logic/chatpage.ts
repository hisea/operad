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
