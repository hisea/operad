// What the chat page shows, free of any view: its title, who said each
// message, the rows of its list (newest first, for a list that rests at the
// bottom), the reply this window sent, the draft it may send and which code
// blocks are diagrams.
import type { Message, TaskDetail } from "../api/operad-api";
import { withMessage, type ChatView, type EndedQuestion } from "./chatstate";
import { livePieces, reusePieces, type Piece } from "./transcript";
import { WORDS } from "./words";

/** One finding a review reports in its fenced findings block (ADR 0002 D6). */
export type FindingSeverity = "critical" | "major" | "minor" | "nit";

export interface TaskFinding {
  readonly severity: FindingSeverity;
  readonly file: string;
  readonly line: number;
  readonly summary: string;
  readonly fix: string;
}

const SEVERITY_ORDER: readonly FindingSeverity[] = ["critical", "major", "minor", "nit"];

/** A fenced code block that carries a review's findings. */
export function isFindings(block: { readonly language?: string }): boolean {
  return block.language?.toLowerCase() === "findings";
}

function isSeverity(value: unknown): value is FindingSeverity {
  return typeof value === "string" && (SEVERITY_ORDER as readonly string[]).includes(value);
}

function isFinding(value: unknown): value is TaskFinding {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    isSeverity(record["severity"]) &&
    typeof record["file"] === "string" &&
    typeof record["line"] === "number" &&
    Number.isFinite(record["line"]) &&
    typeof record["summary"] === "string" &&
    typeof record["fix"] === "string"
  );
}

/** Findings ordered critical, major, minor, nit; the rest of each finding is kept. */
export function orderFindings(findings: readonly TaskFinding[]): readonly TaskFinding[] {
  return findings
    .map((finding, index) => ({ index, finding }))
    .sort((a, b) => SEVERITY_ORDER.indexOf(a.finding.severity) - SEVERITY_ORDER.indexOf(b.finding.severity) || a.index - b.index)
    .map((entry) => entry.finding);
}

/** Parses a fenced findings block's JSON and orders findings critical, major, minor, nit; undefined when invalid. */
export function parseFindings(code: string): readonly TaskFinding[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(code.trim());
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed) || !parsed.every(isFinding)) return undefined;
  return orderFindings(
    parsed.map((item) => ({
      severity: item.severity,
      file: item.file,
      line: item.line,
      summary: item.summary,
      fix: item.fix,
    })),
  );
}

/** Whether a finding is critical or major (`bad` in the design system). */
export function isBadFinding(finding: TaskFinding): boolean {
  return finding.severity === "critical" || finding.severity === "major";
}

export type MessageSpeakerKind = "person" | "session" | "server" | "agent" | "note";

/** Who sent a message beyond `from`: the person, an agent session, the server, the agent, or a note. */
export function speakerKindOf(message: Message): MessageSpeakerKind {
  if (message.from === "note") return "note";
  if (message.from === "agent") return "agent";
  if (message.sender?.type === "server") return "server";
  if (message.sender?.type === "session") return "session";
  return "person";
}

/** The heading shown above a message: none for the person or a note, "operad" for server, project name for session, agent name for agent. */
export function senderLabel(
  message: Message,
  view: Pick<ChatView, "owner" | "agent"> & { readonly task?: { readonly owner: { readonly id: string } } },
  ownerName?: string,
): string | undefined {
  const kind = speakerKindOf(message);
  if (kind === "note" || kind === "person") return undefined;
  if (kind === "server") return "operad";
  if (kind === "session") return message.sender?.id === undefined ? undefined : (ownerName ?? view.task?.owner.id ?? view.owner);
  return view.agent ?? WORDS.agent;
}

/**
 * The messages a task shows before it has a chat of its own: its instructions as the chat
 * will hold them once the task starts, each with its sender, so a queued task looks as it
 * will after it starts. A server that does not send who wrote them (an older one) gives a
 * session message without a name: the person's bubble is only for what the person wrote.
 */
export function instructionMessages(detail: Pick<TaskDetail, "instructions" | "instructionMessages" | "createdAt">): readonly Message[] {
  const given = detail.instructionMessages;
  if (given !== undefined) {
    return given.map((item, index) => ({
      id: `instruction:${index}`,
      from: item.from,
      text: item.text,
      ...(item.added === undefined ? {} : { added: item.added }),
      ...(item.sender === undefined ? {} : { sender: item.sender }),
      attachments: [],
      time: item.time,
    }));
  }
  return detail.instructions.map((text, index) => ({
    id: `instruction:${index}`,
    from: "person",
    text,
    sender: { type: "session" },
    attachments: [],
    time: detail.createdAt,
  }));
}

/** The chat's messages, then those its running agent has not said it took; one it took is the chat's own, with the same id. */
export function withOffered(view: Pick<ChatView, "messages" | "task">): readonly Message[] {
  const offered = (view.task?.offered ?? []).filter((one) => !view.messages.some((message) => message.id === one.id));
  return offered.length === 0 ? view.messages : [...view.messages, ...offered];
}

/** The single-letter mark shown in the circle before an agent's name. */
export function agentMark(name: string): string {
  const first = Array.from(name.trim())[0];
  return first === undefined ? "" : first.toUpperCase();
}

/** Whether `curr` continues `prev`'s agent run (same agent within 5 minutes, so name and time show once). */
export function sameSenderRun(prev: Message | undefined, curr: Message): boolean {
  if (prev === undefined) return false;
  if (prev.from !== "agent" || curr.from !== "agent") return false;
  const delta = curr.time - prev.time;
  return delta >= 0 && delta <= 5 * 60_000;
}

/** Short 24-hour clock time `HH:MM` shown beside a speaker's name. */
export function formatMessageTime(ms: number): string {
  const date = new Date(ms);
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

/** Folds a message to the agent longer than `maxLines` (default 6) lines. */
export function foldLongText(text: string, maxLines = 6): { readonly foldable: boolean; readonly preview: string } {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (lines.length <= maxLines) return { foldable: false, preview: text };
  return { foldable: true, preview: `${lines.slice(0, maxLines).join("\n")}…` };
}

/** What separates the opener's text from the brief in the server's first task message (`src/projects/brief.ts`). */
export const BRIEF_SEPARATOR = "\n\n---\n\n";

export interface SplitMessageBrief {
  /** The message text shown to the person (opener's own words, without the brief). */
  readonly text: string;
  /** The folded brief and/or server-added text, when present. */
  readonly brief?: string;
  /** The brief file path shown on the folded Brief line (only on the task's first message). */
  readonly briefFile?: string;
}

/**
 * Splits the task's brief out of its first message so the person sees their own
 * words and the brief sits in one folded Brief line. The server embeds the brief
 * in `messages[0].text` after `instructions[0] + "\n\n---\n\n"` and puts trailing
 * server instructions (such as the commit line or failure details) in `message.added`.
 *
 * Before `readTask` answers (or when it fails), `detail` is undefined: on a task's
 * first message we still fold everything after the first `\n\n---\n\n` so the
 * embedded brief never flashes or sits in the open. Once `detail` arrives, the
 * split uses `detail.instructions[0]` and attaches `detail.brief` (or shows the
 * whole message when `detail.brief` is absent).
 */
export function splitMessageBrief(
  message: Pick<Message, "text" | "added">,
  options: {
    readonly isFirst: boolean;
    readonly isTask?: boolean;
    readonly detail?: Pick<TaskDetail, "brief" | "instructions">;
  },
): SplitMessageBrief {
  const { isFirst, isTask, detail } = options;
  const added = message.added?.trim();
  const hasAdded = added !== undefined && added !== "";

  if (isFirst && detail !== undefined) {
    if (detail.brief !== undefined && Array.isArray(detail.instructions) && detail.instructions.length > 0) {
      const opener = detail.instructions[0];
      if (opener !== undefined) {
        const prefix = `${opener}${BRIEF_SEPARATOR}`;
        if (message.text.startsWith(prefix)) {
          let rest = message.text.slice(prefix.length);
          const extras: string[] = [];
          for (let i = detail.instructions.length - 1; i >= 1; i -= 1) {
            const extra = detail.instructions[i];
            if (extra === undefined) continue;
            const suffix = `${BRIEF_SEPARATOR}${extra}`;
            if (rest.endsWith(suffix)) {
              rest = rest.slice(0, rest.length - suffix.length);
              extras.unshift(extra);
            }
          }
          const text = [opener, ...extras].join(BRIEF_SEPARATOR);
          const briefParts = [rest.trim(), ...(hasAdded ? [added] : [])].filter((part) => part !== "");
          const brief = briefParts.length > 0 ? briefParts.join(BRIEF_SEPARATOR) : undefined;
          return {
            text,
            ...(brief === undefined ? {} : { brief }),
            briefFile: detail.brief,
          };
        }
      }
    }
  } else if (isFirst && isTask === true) {
    const sep = message.text.indexOf(BRIEF_SEPARATOR);
    if (sep >= 0) {
      const text = message.text.slice(0, sep);
      const embedded = message.text.slice(sep + BRIEF_SEPARATOR.length).trim();
      const briefParts = [embedded, ...(hasAdded ? [added] : [])].filter((part) => part !== "");
      const brief = briefParts.length > 0 ? briefParts.join(BRIEF_SEPARATOR) : undefined;
      return {
        text,
        ...(brief === undefined ? {} : { brief }),
      };
    }
  }

  if (hasAdded) {
    const briefFile = isFirst ? detail?.brief : undefined;
    return {
      text: message.text,
      brief: added,
      ...(briefFile === undefined ? {} : { briefFile }),
    };
  }

  return { text: message.text };
}

/** One row of the chat's list. */
export type ChatRow =
  | {
      readonly kind: "message";
      readonly key: string;
      readonly message: Message;
      /** The message's place in the chat: where its runs' fold state is kept. */
      readonly index: number;
      readonly continued: boolean;
      readonly first: boolean;
    }
  /** Where a new session of a bot's chat begins: a line between what was said before and after. */
  | { readonly kind: "begin"; readonly key: string }
  | { readonly kind: "output"; readonly key: string; readonly text: string; readonly index: number; readonly pieces: readonly Piece[] }
  | { readonly kind: "ended"; readonly key: string; readonly ended: EndedQuestion }
  /** The working line of a running task or turn: after the last message, a view of its own that reads the chat itself. */
  | { readonly kind: "working"; readonly key: string };

/** What sits at the chat's foot: the open question(s) while any wait for an answer, otherwise the message field. */
export type ChatFootKind = "question" | "message";

export function chatFootKind(view: Pick<ChatView, "questions">): ChatFootKind {
  return view.questions.length > 0 ? "question" : "message";
}

/** The page's title: the task's, else the bot's or project's. `botName` is the bot's name as a person sees it. */
export function chatTitle(view: ChatView, botName?: string): string {
  if (view.task !== undefined) return view.task.title ?? view.task.id;
  if (view.kind === "project") return `${WORDS.project} · ${view.owner}`;
  if (view.kind === "bot") return `${WORDS.bot} · ${botName ?? view.owner}`;
  return `${WORDS.task} · ${view.owner}`;
}

/** Who said a message: the person, an agent session, "operad", the chat's agent, or nobody for a note. */
export function speakerOf(message: Message, view: ChatView): string {
  const kind = speakerKindOf(message);
  if (kind === "person") return WORDS.you;
  if (kind === "server") return "operad";
  if (kind === "session") return view.task?.owner.id ?? view.owner;
  if (kind === "agent") return view.agent ?? WORDS.agent;
  return "";
}

/**
 * About how tall one of these messages is, in points: what a list takes a row it has not made yet to be. It comes
 * from the length of their words. An estimate far above the rows of a chat of short lines makes the list's height
 * jump as they are measured; one far below makes it build rows nobody sees.
 */
export function messageSize(messages: readonly { readonly text: string }[]): number {
  if (messages.length === 0) return MESSAGE_SIZE_LEAST;
  const mean = messages.reduce((sum, message) => sum + 40 + message.text.length * 0.4, 0) / messages.length;
  return Math.round(Math.min(Math.max(mean, MESSAGE_SIZE_LEAST), MESSAGE_SIZE_MOST));
}

const MESSAGE_SIZE_LEAST = 50;
const MESSAGE_SIZE_MOST = 800;

/**
 * The rows in reading order (the messages, the reply being written, the
 * questions that ended) given newest first: item 0 is the bottom of an
 * inverted list. Open questions dock at the chat's foot instead.
 */
export function chatRows(view: ChatView, options: { readonly turn?: boolean } = {}): readonly ChatRow[] {
  // The chat's first message of a person is known only when nothing older is left out.
  const firstPersonIndex = view.earlier === true ? -1 : view.messages.findIndex((message) => message.from === "person");
  const base = view.base ?? 0;
  const begin = (after: string): ChatRow => ({ kind: "begin", key: `begin:${after}` });
  const rows: ChatRow[] = [];
  const settled = new Set(view.settled);
  // A question that ended stays where it was asked: after the message before it. One whose place is not known (an older server, a message not in the chat) comes last.
  const known = new Set(["", ...view.messages.map((message) => message.id)]);
  const endedRow = (ended: EndedQuestion): ChatRow => ({ kind: "ended", key: `ended:${ended.id}`, ended });
  const endedAfter = (id: string): ChatRow[] => view.ended.filter((ended) => ended.after === id).map(endedRow);
  if (view.begins.includes("")) rows.push(begin(""));
  rows.push(...endedAfter(""));
  view.messages.forEach((message, index) => {
    rows.push({
      kind: "message",
      key: `message:${message.id}`,
      message,
      index: base + index,
      continued: !settled.has(message.id) && sameSenderRun(view.messages[index - 1], message),
      first: index === firstPersonIndex && !settled.has(message.id),
    });
    rows.push(...endedAfter(message.id));
    // A new session began after this message, or begins with the next one.
    if (view.begins.includes(message.id) || (view.fresh === true && index === view.messages.length - 1)) rows.push(begin(message.id));
  });
  if (view.fresh === true && view.messages.length === 0) rows.push(begin(""));
  // The reply being written: its words so far and the steps it has taken, even before any words.
  if (view.output !== "" || view.steps.length > 0) {
    rows.push({ kind: "output", key: "output", text: view.output, index: base + view.messages.length, pieces: livePieces(view.steps, view.output) });
  }
  for (const ended of view.ended) if (ended.after === undefined || !known.has(ended.after)) rows.push(endedRow(ended));
  // A running task whose words are not arriving ends with the working line (the caret stands for it otherwise).
  if (view.task?.state === "working" && view.output === "") rows.push({ kind: "working", key: "working" });
  // The same for a turn that runs in a chat with no task, until it asks a question (it waits for the person then).
  if (view.task === undefined && options.turn === true && view.output === "" && view.questions.length === 0) rows.push({ kind: "working", key: "working" });
  return rows.reverse();
}

/**
 * The rows again after the chat changed: a row that shows what it showed is the same object as before, and the
 * reply being written keeps each piece that did not change, so the view of a row or piece that did not change stays.
 */
export function reuseRows(previous: readonly ChatRow[], next: readonly ChatRow[]): readonly ChatRow[] {
  const before = new Map(previous.map((row) => [row.key, row]));
  const rows = next.map((row): ChatRow => {
    const old = before.get(row.key);
    if (old === undefined) return row;
    if (old.kind === "message" && row.kind === "message") {
      return old.message === row.message && old.index === row.index && old.continued === row.continued && old.first === row.first ? old : row;
    }
    if (old.kind === "output" && row.kind === "output") {
      const pieces = reusePieces(old.pieces, row.pieces);
      return old.text === row.text && old.index === row.index && pieces === old.pieces ? old : { ...row, pieces };
    }
    if (old.kind === "ended" && row.kind === "ended") return old.ended === row.ended ? old : row;
    if (old.kind === "working" && row.kind === "working") return old;
    if (old.kind === "begin" && row.kind === "begin") return old;
    return row;
  });
  return rows.length === previous.length && rows.every((row, index) => row === previous[index]) ? previous : rows;
}

/** The reply this window sent, added once: the stream may have brought it already. */
export function withSent(view: ChatView, sent: Message): ChatView {
  return withMessage(view, sent);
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
  if (total < 1) return WORDS.underSecond;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return WORDS.durationText(minutes === 0 ? { hours } : { hours, minutes });
  if (minutes > 0) return WORDS.durationText(seconds === 0 ? { minutes } : { minutes, seconds });
  return WORDS.durationText({ seconds });
}

// How many tokens a reply used: the count under 1,000, then "1.5k", "86k", "1.2M".
export function formatTokens(count: number): string {
  const tokens = Math.round(count);
  if (tokens < 1000) return WORDS.tokenCount(String(tokens), tokens);
  const tenths = (value: number): string => String(Math.round(value * 10) / 10);
  if (tokens < 10_000) return WORDS.tokenCount(`${tenths(tokens / 1000)}k`, tokens);
  if (tokens < 999_500) return WORDS.tokenCount(`${Math.round(tokens / 1000)}k`, tokens);
  return WORDS.tokenCount(`${tenths(tokens / 1_000_000)}M`, tokens);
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
