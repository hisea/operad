// The list of commands (boards Commands, CommandsFilter, CommandsWiki, CommandsNone; desktop/design/README.md): which
// rows show, in which groups and order, what "+N" hides and where each row leads. Plain logic; app/commands.tsx draws it.
import type { Bot, Project, TaskSummary, Topic } from "../api/operad-api";
import { chainFailed, chainRows } from "./chain";
import { entryScore, matchPositions, type FuzzyEntry } from "./fuzzy";
import { withoutTemplates } from "./scheduled";
import { namedStateIcon, stateIcon, type StateIcon } from "./stateicon";
import { taskListRows } from "./tasks";
import { topicTitle } from "./topics";
import { WORDS } from "./words";

/** Where a row leads. */
export type CommandTarget =
  | { readonly kind: "search-wiki" }
  | { readonly kind: "find-note" }
  | { readonly kind: "page"; readonly page: "inbox" | "tasks" | "terminal" | "wiki" | "settings" }
  | { readonly kind: "new-bot" }
  | { readonly kind: "project"; readonly project: string; readonly name: string; readonly chat: string }
  | { readonly kind: "bot"; readonly bot: string; readonly name: string; readonly chat: string }
  | { readonly kind: "topic"; readonly bot: string; readonly name: string; readonly chat: string }
  | { readonly kind: "task"; readonly chat: string }
  /** The "+N" row: it shows the rest of a kind, here. */
  | { readonly kind: "more"; readonly of: CommandKind };

export type CommandKind = "projects" | "bots" | "topics" | "tasks";

export type CommandIcon = "search" | "file" | "inbox" | "tasks" | "term" | "book" | "gear" | "plus" | "stack" | "bot";

export interface CommandRow {
  /** Stays the same while the row means the same thing, so the selection stays on it. */
  readonly key: string;
  readonly target: CommandTarget;
  readonly title: string;
  /** The code points of the title that what was typed matched. */
  readonly marks: readonly number[];
  readonly icon?: CommandIcon;
  readonly state?: StateIcon;
  /** Stands beside the title, weak: a bot, "Main", a project. */
  readonly beside?: string;
  /** At the end of the row: a shortcut or a task's id. */
  readonly end?: string;
  /** The "+N" row's number. */
  readonly more?: number;
}

/** How long typing pauses before Search the wiki asks. */
export const WIKI_PAUSE_MS = 200;

/** How many rows of a kind are shown before the rest go behind "+N", as in the bot's column. */
export const ROWS_OF_A_KIND = 3;

export interface CommandSources {
  readonly connected: boolean;
  /** Whether the app shows its pages: with no server at all there is only the pairing page. */
  readonly pages: boolean;
  /** Whether the server has a wiki with a note in it. */
  readonly wiki: boolean;
  /** How the keyboard writes the shortcut of Find a note. */
  readonly findNoteKeys: string;
  readonly projects: readonly Pick<Project, "id" | "name" | "chat">[];
  readonly bots: readonly Pick<Bot, "id" | "name" | "chat">[];
  /** The open and closed topics of the bots, by the bot's id, each the most recently used first. */
  readonly topics: ReadonlyMap<string, readonly Topic[]>;
  readonly tasks: readonly TaskSummary[];
  /** The ids of the scheduled tasks, which are no rows of Tasks. */
  readonly scheduled: ReadonlySet<string>;
  /** Whether a task has an open question for the person. */
  readonly asking?: ((task: TaskSummary) => boolean) | undefined;
}

interface Command {
  readonly target: CommandTarget;
  readonly key: string;
  readonly title: string;
  readonly icon: CommandIcon;
  readonly end?: string;
}

/** The commands in the order of the just opened list, parted as the board parts them. */
function commandGroups(sources: CommandSources): readonly (readonly Command[])[] {
  const page = (name: "inbox" | "tasks" | "terminal" | "wiki" | "settings", title: string, icon: CommandIcon): Command => ({
    target: { kind: "page", page: name },
    key: `page:${name}`,
    title,
    icon,
  });
  const settings = page("settings", WORDS.settings, "gear");
  // Without a server only the app's own settings work.
  if (!sources.connected) return sources.pages ? [[settings]] : [];
  const wiki: readonly Command[] = sources.wiki
    ? [
        { target: { kind: "search-wiki" }, key: "search-wiki", title: WORDS.searchTheWiki, icon: "search" },
        { target: { kind: "find-note" }, key: "find-note", title: WORDS.findANote, icon: "file", end: sources.findNoteKeys },
      ]
    : [];
  return [
    wiki,
    [page("inbox", WORDS.inbox, "inbox"), page("tasks", WORDS.tasks, "tasks"), page("terminal", WORDS.terminal, "term"), page("wiki", WORDS.wiki, "book"), settings],
    [{ target: { kind: "new-bot" }, key: "new-bot", title: WORDS.newBot, icon: "plus" }],
  ];
}

const nameEntry = (name: string, group = ""): FuzzyEntry => ({ name, group, title: "" });

function commandRow(command: Command, query: string): CommandRow {
  return { ...command, marks: query === "" ? [] : matchPositions(query, nameEntry(command.title)) };
}

/** The commands that match, the best first; equally good ones by name. */
function matchingCommands(sources: CommandSources, query: string): readonly CommandRow[] {
  return commandGroups(sources)
    .flat()
    .flatMap((command) => {
      const score = entryScore(query, nameEntry(command.title));
      return score === undefined ? [] : [{ command, score }];
    })
    .sort((left, right) => right.score - left.score || (left.command.title < right.command.title ? -1 : left.command.title > right.command.title ? 1 : 0))
    .map(({ command }) => commandRow(command, query));
}

const matches = (query: string, entry: FuzzyEntry): boolean => entryScore(query, entry) !== undefined;

/** The rows of one kind, cut to the first few with the "+N" row, unless the person opened the rest. */
function kind(of: CommandKind, rows: readonly CommandRow[], expanded: ReadonlySet<CommandKind>): readonly CommandRow[] {
  if (rows.length <= ROWS_OF_A_KIND || expanded.has(of)) return rows;
  const more = rows.length - ROWS_OF_A_KIND;
  return [...rows.slice(0, ROWS_OF_A_KIND), { key: `more:${of}`, target: { kind: "more", of }, title: `+${more}`, marks: [], more }];
}

function chatRows(sources: CommandSources, query: string, expanded: ReadonlySet<CommandKind>): readonly CommandRow[] {
  const projects = sources.projects.flatMap((project): CommandRow[] => {
    const name = project.name ?? project.id;
    if (!matches(query, nameEntry(name))) return [];
    return [
      {
        key: `project:${project.id}`,
        target: { kind: "project", project: project.id, name, chat: project.chat },
        title: name,
        marks: matchPositions(query, nameEntry(name)),
        icon: "stack",
      },
    ];
  });
  const bots = sources.bots.flatMap((bot): CommandRow[] => {
    if (!matches(query, nameEntry(bot.name))) return [];
    return [
      {
        key: `bot:${bot.id}`,
        target: { kind: "bot", bot: bot.id, name: bot.name, chat: bot.chat },
        title: bot.name,
        marks: matchPositions(query, nameEntry(bot.name)),
        icon: "bot",
        beside: WORDS.mainChat,
      },
    ];
  });
  const topics = sources.bots.flatMap((bot) =>
    (sources.topics.get(bot.id) ?? []).flatMap((topic): CommandRow[] => {
      const title = topicTitle(topic);
      if (!matches(query, nameEntry(title))) return [];
      return [
        {
          key: `topic:${topic.chat}`,
          target: { kind: "topic", bot: bot.id, name: bot.name, chat: topic.chat },
          title,
          marks: matchPositions(query, nameEntry(title)),
          icon: "bot",
          beside: bot.name,
        },
      ];
    }),
  );
  return [...kind("projects", projects, expanded), ...kind("bots", bots, expanded), ...kind("topics", topics, expanded)];
}

const ENDED: ReadonlySet<TaskSummary["state"]> = new Set(["done", "closed"]);

/** The tasks Tasks has rows for, open ones before ended ones, each by when it last changed. */
function listedTasks(sources: CommandSources): readonly TaskSummary[] {
  const rows = taskListRows(withoutTemplates(chainRows(sources.tasks), sources.scheduled), { asking: sources.asking });
  return [...rows].sort(
    (left, right) =>
      Number(ENDED.has(left.state)) - Number(ENDED.has(right.state)) || right.updatedAt - left.updatedAt || (left.id < right.id ? 1 : left.id > right.id ? -1 : 0),
  );
}

function taskRows(sources: CommandSources, query: string, expanded: ReadonlySet<CommandKind>): readonly CommandRow[] {
  const ownerName = (task: TaskSummary): string => {
    if (task.owner.type === "project") return sources.projects.find((project) => project.id === task.owner.id)?.name ?? task.owner.id;
    return sources.bots.find((bot) => bot.id === task.owner.id)?.name ?? task.owner.id;
  };
  const rows = listedTasks(sources).flatMap((task): CommandRow[] => {
    const title = task.title ?? task.id;
    const entry = nameEntry(title, task.id);
    if (!matches(query, entry)) return [];
    const asking = sources.asking?.(task) === true;
    return [
      {
        key: `task:${task.id}`,
        target: { kind: "task", chat: task.chat },
        title,
        marks: matchPositions(query, entry),
        state: asking && task.state !== "working" ? namedStateIcon("state-asking") : stateIcon(task, { checksFailed: chainFailed(task), asking }),
        beside: ownerName(task),
        end: task.id,
      },
    ];
  });
  return kind("tasks", rows, expanded);
}

/**
 * The groups of rows for what was typed, a line between them, none empty. Nothing typed lists the commands;
 * typing filters them and finds chats and tasks by name.
 */
export function commandList(sources: CommandSources, typed: string, expanded: ReadonlySet<CommandKind> = new Set()): readonly (readonly CommandRow[])[] {
  const query = typed.trim();
  const groups =
    query === ""
      ? commandGroups(sources).map((group) => group.map((command) => commandRow(command, "")))
      : [matchingCommands(sources, query), ...(sources.connected ? [chatRows(sources, query, expanded), taskRows(sources, query, expanded)] : [])];
  return groups.filter((group) => group.length > 0);
}

/** The selected row: the one chosen while it is listed, else the first. */
export function selectedRow(rows: readonly CommandRow[], chosen: string | undefined): CommandRow | undefined {
  return rows.find((row) => row.key === chosen) ?? rows[0];
}

/** The row an arrow leads to; it stops at the ends. */
export function movedRow(keys: readonly string[], chosen: string | undefined, step: 1 | -1): string | undefined {
  const at = Math.max(0, keys.indexOf(chosen ?? ""));
  return keys[Math.min(keys.length - 1, Math.max(0, at + step))];
}

/** What a screen reader is told of a row: every text of it. */
export function rowName(row: CommandRow): string {
  return [row.title, row.beside, row.end].filter((part) => part !== undefined && part !== "").join(", ");
}

/** A title cut into the parts that matched and the parts that did not, by code point. */
export function markParts(text: string, marks: readonly number[]): readonly { readonly text: string; readonly marked: boolean }[] {
  const set = new Set(marks);
  const parts: { text: string; marked: boolean }[] = [];
  [...text].forEach((char, index) => {
    const marked = set.has(index);
    const last = parts[parts.length - 1];
    if (last !== undefined && last.marked === marked) last.text += char;
    else parts.push({ text: char, marked });
  });
  return parts;
}
