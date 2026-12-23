// What a bot's message field offers beside the text (board Composer, states 4 and 5): the menu on the model's name
// (agent, model, effort and access for this chat only) and the list of commands that "/" at the start of the line opens.
// What can be chosen comes from the server (`ChatSettings.options`); a server that sends none offers none of it.
import { OperadApiError, type BotAccess, type ChatSettings, type ChatSkill, type ChatSettingsChange, type Message } from "../api/operad-api";
import { ACCESS_LEVELS, refusalLine } from "./botform";
import { cardCommandLine, type CardName } from "./commandcard";
import { entryScore, matchPositions } from "./fuzzy";
import { messageOf } from "./host";
import { modelEntriesOf, modelEntryOf, modelLabel } from "./modelnames";
import { WORDS } from "./words";

/** The commands that are built: the board's `/retry` and `/status` are not. */
export type CommandName = "/model" | "/effort" | "/new" | "/reflect" | CardName;

/** A row of the list "/": a command of the field, or a skill of the bot. */
export interface Command {
  readonly name: CommandName | `/${string}`;
  /** The line after the name. */
  readonly line: string;
  /** The skill's name, on a skill's row. */
  readonly skill?: string;
}

/** The menu's lists. */
export type MenuList = "agent" | "model" | "effort" | "access";

/** The names of the field's own commands: a skill of the same name is not listed. */
const COMMAND_NAMES: readonly string[] = ["/model", "/effort", "/new", "/reflect"];

/**
 * The rows the field offers for what is typed: the commands in the board's order, then the bot's skills. Commands
 * are offered while the whole text is the start of a name and the server has a menu; skills while the first line is,
 * so what is on the lines below stays. The commands with a card (./commandcard.ts) need no menu: `cards` are those
 * the server has the reads for, listed in every chat.
 */
export function commandsFor(text: string, settings: ChatSettings | undefined, skills: readonly ChatSkill[] = [], cards: readonly CardName[] = []): readonly Command[] {
  if (!text.startsWith("/")) return [];
  const typed = text.toLowerCase();
  const all: readonly (Command & { readonly name: CommandName })[] = [
    { name: "/model", line: WORDS.chooseModel },
    { name: "/effort", line: WORDS.chooseEffort },
    { name: "/new", line: WORDS.newTopic },
    { name: "/reflect", line: WORDS.reviewCommandLine },
  ];
  const commands =
    settings === undefined
      ? []
      : all.filter((command) => command.name.startsWith(typed) && (command.name !== "/model" || hasList(settings, "model")) && (command.name !== "/effort" || hasList(settings, "effort")));
  const carded = cards.filter((name) => name.startsWith(typed)).map((name): Command => ({ name, line: cardCommandLine(name) }));
  const own: readonly string[] = [...COMMAND_NAMES, ...cards];
  const first = typed.split("\n", 1)[0] ?? "";
  const found = /\s/.test(first)
    ? []
    : skills
        .filter((skill) => !own.includes(`/${skill.name}`) && `/${skill.name}`.startsWith(first))
        .map((skill): Command => ({ name: `/${skill.name}`, line: skill.description ?? "", skill: skill.name }));
  return [...commands, ...carded, ...found];
}

/** The field's text with `/<name> ` at its start, in place of a `/word` that stood there; the rest is kept. */
export function skillCommandText(text: string, name: string): string {
  return `/${name} ${text.replace(/^\/\S*[ \t]*/, "")}`;
}

/** The highlighted row after an arrow: it wraps at both ends. */
export function moved(index: number, count: number, key: "up" | "down"): number {
  if (count <= 0) return 0;
  return key === "down" ? (index + 1) % count : (index - 1 + count) % count;
}

/** Whether the menu has a list to choose from: a model the agent lists, an effort it takes, and always the levels of access. */
export function hasList(settings: ChatSettings, list: MenuList): boolean {
  if (list === "agent") return (settings.options.agents?.length ?? 0) > 0;
  if (list === "model") return settings.options.models.length > 0;
  if (list === "effort") return settings.options.efforts.length > 0;
  return true;
}

export interface Choice {
  /** What to send for it; null puts the bot's own back. */
  readonly value: string | null;
  readonly label: string;
  /** The full value shown beside a model whose name repeats, or undefined. */
  readonly detail?: string;
  readonly chosen: boolean;
  /** The agent cannot carry it: shown dimmed and not chosen. */
  readonly dimmed: boolean;
  /** The agent a row of the agent list is, for its mark. */
  readonly agent?: string;
}

/** The word of an access level, as the bot's settings page says it. */
export function accessWord(level: BotAccess): string {
  return level === "plan" ? WORDS.accessAsk : level === "edits" ? WORDS.accessEdits : WORDS.accessFull;
}

/**
 * Each list's choices: Default first (the bot's own), then what the server says can be chosen; access has the three
 * levels, those the agent cannot carry dimmed, and an agent that cannot carry the bot's access is dimmed.
 */
export function choicesOf(settings: ChatSettings, list: MenuList): readonly Choice[] {
  const now = settings[list] ?? { isDefault: true };
  const own: Choice = { value: null, label: WORDS.defaultChoice, chosen: now.isDefault, dimmed: false };
  if (list === "agent") {
    return [own, ...(settings.options.agents ?? []).map((agent) => ({ value: agent.name, label: agent.name, chosen: !now.isDefault && now.value === agent.name, dimmed: !agent.choosable, agent: agent.name }))];
  }
  if (list === "access") {
    return [own, ...ACCESS_LEVELS.map((level) => ({ value: level, label: accessWord(level), chosen: !now.isDefault && now.value === level, dimmed: !settings.options.access.includes(level) }))];
  }
  if (list === "model") {
    const entries = modelEntriesOf(settings.options);
    const rows = settings.options.models.map((value) => {
      const label = modelLabel(value, entries);
      return { value, label: label.label, ...(label.detail === undefined ? {} : { detail: label.detail }), chosen: !now.isDefault && now.value === value, dimmed: false };
    });
    return [own, ...rows];
  }
  const rows = settings.options.efforts.map((value) => ({ value, label: value, chosen: !now.isDefault && now.value === value, dimmed: false }));
  return [own, ...rows];
}

/** What a list's row at the top of the menu shows as its value: the value in force (the bot's own too), or Default when the agent's own is used. */
export function valueText(settings: ChatSettings, list: MenuList, model: string | undefined): string {
  const value = settings[list]?.value;
  if (list === "model") {
    const shown = value ?? model;
    if (shown === undefined || shown === "") return WORDS.defaultChoice;
    const entries = modelEntriesOf(settings.options);
    const explicit = typeof settings.model === "object" && settings.model !== null ? (settings.model as { readonly displayName?: unknown; readonly modelDisplayName?: unknown }) : undefined;
    const name = explicit?.displayName ?? explicit?.modelDisplayName;
    return modelLabel(shown, entries, { displayName: typeof name === "string" ? name : undefined }).label || WORDS.defaultChoice;
  }
  if (value === undefined) return WORDS.defaultChoice;
  const level = ACCESS_LEVELS.find((one) => one === value);
  return list === "access" && level !== undefined ? accessWord(level) : value;
}

/** The body of the request that makes a choice. */
export function changeOf(list: MenuList, value: string | null): ChatSettingsChange {
  return { [list]: value };
}

/** Why a dimmed level or agent cannot be chosen. */
export function reasonFor(settings: ChatSettings, agent: string | undefined, choice: Choice): string | undefined {
  if (!choice.dimmed) return undefined;
  const of = choice.agent ?? agent;
  const levels = choice.agent === undefined ? settings.options.access : settings.options.agents?.find((one) => one.name === choice.agent)?.access;
  if (of === undefined) return undefined;
  if (levels?.length === 1 && levels[0] === "full") return WORDS.onlyFull(of);
  // A level's row is dimmed for its own level, an agent's for the bot's.
  const level = choice.agent === undefined ? ACCESS_LEVELS.find((one) => one === choice.value) : settings.options.botAccess;
  if (level === undefined) return undefined;
  return choice.agent === undefined ? WORDS.noAccess(of, accessWord(level)) : WORDS.noBotAccess(of, accessWord(level));
}

/** The line under the field for a refused call: an agent this computer does not have is said in the app's words. */
export function chatRefusalLine(error: unknown): string {
  const message = messageOf(error);
  if (!(error instanceof OperadApiError) || error.field !== "agent") return message;
  return refusalLine("agent", message, /"(.*)"/.exec(message)?.[1] ?? "");
}

/** One row of the model list. */
export interface ModelRow {
  /** What to send for it; null puts the bot's own back (the row Default). */
  readonly value: string | null;
  /** The name the row shows: the model's display name, or its short value without a name, or Default. */
  readonly label: string;
  /** The full value to show beside the name when two models share the name; undefined otherwise and on Default. */
  readonly detail?: string;
  /** The display name the agent gave the model, when it gave one; undefined when the row shows its value. */
  readonly displayName?: string;
  /** The model's full value, which the search reads too and a tooltip shows; undefined on Default. */
  readonly id: string | undefined;
  readonly chosen: boolean;
  /** The positions in the label that the search matched, to mark; none without a search. */
  readonly marked: readonly number[];
}

/** The rows of one provider, under its name; the rows that have none stand together with no name. */
export interface ModelGroup {
  readonly provider: string | undefined;
  readonly rows: readonly ModelRow[];
}

/** The provider of a model: the part of its id before the first slash; a bare id has none. */
export function providerOf(model: string): string | undefined {
  const slash = model.indexOf("/");
  return slash <= 0 ? undefined : model.slice(0, slash);
}

/**
 * The model list as groups. Without a search: Default first on its own, then the models grouped by provider in the
 * order each provider's first model is listed, the chosen model first in its group. With a search: the models that
 * match (name, id or provider, fuzzy), the best match first and the groups in the order their best match comes;
 * Default is not offered.
 */
export function modelGroups(settings: ChatSettings, query: string): readonly ModelGroup[] {
  const now = settings.model;
  const searching = query.trim() !== "";
  const entries = modelEntriesOf(settings.options);
  const found = settings.options.models
    .map((id, order) => {
      const label = modelLabel(id, entries);
      const entry = { name: label.label, group: providerOf(id) ?? "", title: id };
      return { id, order, entry, label, score: searching ? entryScore(query, entry) : 0 };
    })
    .filter((model) => model.score !== undefined);
  if (searching) found.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || a.order - b.order);
  const groups = new Map<string, { provider: string | undefined; rows: ModelRow[] }>();
  for (const model of found) {
    const provider = providerOf(model.id);
    const group = groups.get(provider ?? "") ?? { provider, rows: [] };
    groups.set(provider ?? "", group);
    const displayName = modelEntryOf(entries, model.id)?.displayName;
    const row: ModelRow = {
      value: model.id,
      label: model.label.label,
      ...(model.label.detail === undefined ? {} : { detail: model.label.detail }),
      ...(displayName === undefined ? {} : { displayName }),
      id: model.id,
      chosen: !now.isDefault && now.value === model.id,
      marked: searching ? matchPositions(query, model.entry) : [],
    };
    // The chosen model stands first in its group when nothing is searched.
    if (row.chosen && !searching) group.rows.unshift(row);
    else group.rows.push(row);
  }
  const listed = [...groups.values()];
  if (searching) return listed;
  const own: ModelGroup = { provider: undefined, rows: [{ value: null, label: WORDS.defaultChoice, id: undefined, chosen: now.isDefault, marked: [] }] };
  return [own, ...listed];
}

/** The second line of a model row on the phone: its full value only when the agent gave the model a name of its own. */
export function modelRowLine(row: Pick<ModelRow, "id" | "label" | "displayName">): string | undefined {
  return row.displayName === undefined || row.id === undefined || row.id === row.label ? undefined : row.id;
}

/** The rows of the groups in the order the arrows go through them. */
export function modelRowsOf(groups: readonly ModelGroup[]): readonly ModelRow[] {
  return groups.flatMap((group) => group.rows);
}

/** A row's label cut into runs, those the search matched marked (bold and underlined, as the old palette marked them, in the text's own colour). */
export function markedRuns(label: string, marked: readonly number[]): readonly { readonly text: string; readonly marked: boolean }[] {
  const at = new Set(marked);
  const runs: { text: string; marked: boolean }[] = [];
  [...label].forEach((char, index) => {
    const on = at.has(index);
    const last = runs[runs.length - 1];
    if (last !== undefined && last.marked === on) last.text += char;
    else runs.push({ text: char, marked: on });
  });
  return runs;
}

/** What a waiting message shows of itself on its line: its text, or the names of its files when it has none. */
export function waitingLine(message: Message): string {
  return message.text.trim() !== "" ? message.text : message.attachments.map((file) => file.name).join(", ");
}
