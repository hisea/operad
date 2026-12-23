// A bot's page (boards BotColumn, BotColumnTopic, BotColumnScheduled, BotColumnMany, BotColumnEmpty, BotColumnNarrow
// and the phone's PhoneBotList): what its list holds, in what order, and what each row says. One logic for the desktop
// app and the phone; desktop/app/botlist.tsx and ios/app/botpage.tsx draw it. The server's one read gives the facts
// (`readBotPage`); the order, the limit and the words are here.
import { OperadApiError, type BotPage, type Inbox, type Scheduled, type TaskSummary } from "../api/operad-api";
import { chainRows } from "./chain";
import { recentLine, runDay, timeOfDay, whenLine, type Reading } from "./scheduled";
import { namedStateIcon, stateIcon, type StateIcon } from "./stateicon";
import { ago } from "./steps";
import { taskListRows, taskNote } from "./tasks";
import { topicTitle } from "./topics";
import { STATE_WORDS, WORDS } from "./words";

/** How many tasks the list shows before the rest go behind one row. */
export const TASKS_SHOWN = 3;

/**
 * Whether a failed read of a bot's page means the server does not have the read:
 * a 404 whose answer is the one of an address the server does not know. A missing
 * bot is also a 404, with its own line, and is not this.
 */
export function cannotGiveBotPage(error: unknown): boolean {
  return error instanceof OperadApiError && error.status === 404 && error.message === "there is nothing at this address";
}

/** The second line of Main and of a topic: the last words, or that it works, or that it waits for the person. */
export type ChatLine = { readonly kind: "text"; readonly text: string } | { readonly kind: "working" } | { readonly kind: "waiting"; readonly icon: StateIcon };

/** What stands before "waiting for you": the icon of a question that asks, in its colour. */
const ASKING = namedStateIcon("state-asking");

export interface ChatRow {
  readonly chat: string;
  readonly title: string;
  readonly time?: string | undefined;
  readonly line?: ChatLine | undefined;
  readonly telegram: boolean;
}

export interface TaskRow {
  readonly id: string;
  readonly chat: string;
  readonly title: string;
  readonly time?: string | undefined;
  readonly line: string;
  readonly icon: StateIcon;
}

export interface ScheduledRow {
  readonly id: string;
  readonly title: string;
  /** `Next: tomorrow at 09:00` or `Paused`; absent while no time is coming. */
  readonly when?: string | undefined;
  /** That a run waits for the person, else what went wrong lately or how the last run ended. */
  readonly result?: { readonly text: string; readonly icon: StateIcon; readonly waits: boolean } | undefined;
}

export interface BotList {
  readonly main: ChatRow;
  /** `count` is all of them; `more` how many are behind the row that opens them. */
  readonly tasks: { readonly count: number; readonly rows: readonly TaskRow[]; readonly more: number };
  /** The open topics. `any` is whether the bot has a topic at all, a closed one too. */
  readonly topics: { readonly count: number; readonly rows: readonly ChatRow[]; readonly any: boolean };
  readonly scheduled: { readonly count: number; readonly rows: readonly ScheduledRow[] };
  readonly closedTopics: number;
}

export interface ListOptions {
  readonly now: number;
  /** Whether the person opened the rest of the tasks. */
  readonly expanded?: boolean | undefined;
  /** The language and zone times are written in; the app's and the computer's unless a test gives others. */
  readonly reading?: Reading | undefined;
}

/** When something was last said, as a row says it: `09:04` today, `Fri` within the last days, else `12 Dec`. */
export function saidAt(at: number, now: number, reading: Reading = {}): string {
  const day = runDay(at, now, reading);
  // `runDay` names today by its weekday; a row of today says the time.
  return day === runDay(now, now, reading) && now - at < 86_400_000 ? timeOfDay(at, reading) : day;
}

function readableLine(text: string): string {
  const code: string[] = [];
  let work = text.replace(/(`+)([^`\n]+?)\1/g, (_match, _ticks: string, body: string) => {
    code.push(body);
    return `\u0000${code.length - 1}\u0000`;
  });
  work = work
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?)/u, "")
        .replace(/^\s*(?:[-*+]|\d+[.)])\s+/u, "")
        .replace(/^\s*\[[ xX]\]\s+/u, ""),
    )
    .join(" ");
  work = work.replace(/!?\[([^\]\n]*)\]\(\s*(?:<[^>\n]*>|[^)\n]*?)\s*\)/g, (_match, label: string) => label);
  work = work
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/(^|[^\w])__([^_\n]+)__(?!\w|\.\w)/g, "$1$2")
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1$2")
    .replace(/(^|[^\w])_([^_\n]+)_(?!\w)/g, "$1$2")
    .replace(/~~([^~\n]+)~~/g, "$1");
  work = work.replace(/\u0000(\d+)\u0000/g, (_match, index: string) => code[Number(index)] ?? "");
  return work.replace(/\s+/g, " ").trim();
}

function chatLine(row: { readonly working: boolean; readonly waiting: boolean }, last: string | undefined): ChatLine | undefined {
  if (row.waiting) return { kind: "waiting", icon: ASKING };
  if (row.working) return { kind: "working" };
  if (last === undefined) return undefined;
  const text = readableLine(last);
  return text.length === 0 ? undefined : { kind: "text", text };
}

/** Whether a task waits for the person: it is pending, or a question of it is open. */
function waits(task: Pick<TaskSummary, "state">, asking: boolean): boolean {
  return task.state === "pending" || asking;
}

/** The open tasks as rows: those that wait for the person first, then by when each last changed, newest first. */
function taskRows(page: BotPage, now: number): readonly TaskRow[] {
  const asking = new Set(page.tasks.filter((item) => item.asking).map((item) => item.task.id));
  const listed = taskListRows(chainRows(page.tasks.map((item) => item.task)), { asking: (task) => asking.has(task.id) });
  const rank = (task: TaskSummary): number => (waits(task, asking.has(task.id)) ? 0 : 1);
  return [...listed]
    .sort((left, right) => rank(left) - rank(right) || right.updatedAt - left.updatedAt || (left.id < right.id ? -1 : 1))
    .map((task) => {
      const asks = asking.has(task.id);
      return {
        id: task.id,
        chat: task.chat,
        title: task.title ?? task.id,
        ...(task.state === "queued" ? {} : { time: ago(now, task.updatedAt) }),
        line: asks && task.state === "working" ? WORDS.waitingForYou : (taskNote(task, now) ?? STATE_WORDS[task.state]),
        icon: stateIcon(task, { asking: asks }),
      };
    });
}

function scheduledRow(task: Scheduled, waiting: TaskSummary | undefined, now: number, reading: Reading): ScheduledRow {
  const recent = recentLine(task.runs, now, reading, task.failedCount);
  const result =
    waiting !== undefined
      ? { text: WORDS.waitingForYou, icon: ASKING, waits: true }
      : recent === undefined
        ? undefined
        : { text: recent.text, icon: namedStateIcon(recent.icon), waits: false };
  const when = whenLine(task, now, reading);
  return { id: task.id, title: task.title ?? task.id, ...(when === undefined ? {} : { when }), ...(result === undefined ? {} : { result }) };
}

export function botList(page: BotPage, options: ListOptions): BotList {
  const { now } = options;
  const reading = options.reading ?? {};
  const tasks = taskRows(page, now);
  const shown = options.expanded === true ? tasks : tasks.slice(0, TASKS_SHOWN);
  const { main } = page;
  // Before its first message the bot's own chat says so; a server gives neither a line nor a time of it then.
  const mainLine = chatLine(main, main.lastLine) ?? (main.lastAt === undefined ? ({ kind: "text", text: WORDS.noMessage } as const) : undefined);
  return {
    main: {
      chat: "",
      title: WORDS.mainChat,
      ...(main.lastAt === undefined ? {} : { time: saidAt(main.lastAt, now, reading) }),
      ...(mainLine === undefined ? {} : { line: mainLine }),
      telegram: false,
    },
    tasks: { count: tasks.length, rows: shown, more: tasks.length - shown.length },
    topics: {
      count: page.topics.length,
      rows: page.topics.map((item) => {
        const line = chatLine(item, item.topic.lastLine);
        return {
          chat: item.topic.chat,
          title: topicTitle(item.topic),
          time: saidAt(item.topic.lastAt, now, reading),
          ...(line === undefined ? {} : { line }),
          telegram: item.topic.fromTelegram,
        };
      }),
      any: page.topics.length > 0 || page.closedTopics > 0,
    },
    scheduled: {
      count: page.scheduled.length,
      rows: page.scheduled.map((item) => scheduledRow(item.scheduled, item.waiting, now, reading)),
    },
    closedTopics: page.closedTopics,
  };
}

/** The bot a chat beside or of a bot's belongs to: `bot-<bot>` and `bot-<bot>.<rest>`; undefined for another chat. */
function botOfChatId(chat: string): string | undefined {
  if (!chat.startsWith("bot-")) return undefined;
  const dot = chat.indexOf(".");
  return chat.slice("bot-".length, dot < 0 ? chat.length : dot);
}

/** The bots a chat of which waits for the person, from the inbox: a question of its chats, or a task of its that waits. */
export function waitingBots(inbox: Inbox | undefined): ReadonlySet<string> {
  const bots = new Set<string>();
  for (const item of inbox?.items ?? []) {
    if (item.kind === "login") continue;
    const owner = item.task?.owner;
    if (owner !== undefined) {
      if (owner.type === "bot") bots.add(owner.id);
    } else if (item.kind === "question") {
      const bot = botOfChatId(item.chat);
      if (bot !== undefined) bots.add(bot);
    }
  }
  return bots;
}
