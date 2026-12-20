// What a bot's message field offers beside the text (board Composer, states 4 and 5): the menu on the model's name
// (model, effort and access for this chat only) and the list of commands that "/" at the start of the line opens.
// What can be chosen comes from the server (`ChatSettings.options`); a server that sends none offers none of it.
import type { BotAccess, ChatSettings, ChatSettingsChange, Message } from "../api/operad-api";
import { ACCESS_LEVELS } from "./botform";
import { shortModel } from "./steps";
import { WORDS } from "./words";

/** The commands that are built: the board's `/retry` and `/status` are not. */
export type CommandName = "/model" | "/effort" | "/new";

export interface Command {
  readonly name: CommandName;
  /** The line after the name. */
  readonly line: string;
}

/** The menu's three lists. */
export type MenuList = "model" | "effort" | "access";

/** The commands the field offers for what is typed, in the board's order; none when the server has no menu or the text is not a "/" and a name's start. */
export function commandsFor(text: string, settings: ChatSettings | undefined): readonly Command[] {
  if (settings === undefined || !text.startsWith("/")) return [];
  const typed = text.toLowerCase();
  const all: readonly Command[] = [
    { name: "/model", line: WORDS.chooseModel },
    { name: "/effort", line: WORDS.chooseEffort },
    { name: "/new", line: WORDS.startNewChat },
  ];
  return all.filter((command) => command.name.startsWith(typed) && (command.name !== "/model" || hasList(settings, "model")) && (command.name !== "/effort" || hasList(settings, "effort")));
}

/** The highlighted row after an arrow: it wraps at both ends. */
export function moved(index: number, count: number, key: "up" | "down"): number {
  if (count <= 0) return 0;
  return key === "down" ? (index + 1) % count : (index - 1 + count) % count;
}

/** Whether the menu has a list to choose from: a model the agent lists, an effort it takes, and always the levels of access. */
export function hasList(settings: ChatSettings, list: MenuList): boolean {
  if (list === "model") return settings.options.models.length > 0;
  if (list === "effort") return settings.options.efforts.length > 0;
  return true;
}

/** How many rows of a list the menu shows without scrolling (its greatest height is 320px, a row 34px, Default one of them). */
export const ROWS_IN_VIEW = 8;

export interface Choice {
  /** What to send for it; null puts the bot's own back. */
  readonly value: string | null;
  readonly label: string;
  readonly chosen: boolean;
  /** The agent cannot carry it: shown dimmed and not chosen. */
  readonly dimmed: boolean;
}

/** The word of an access level, as the bot's settings page says it. */
export function accessWord(level: BotAccess): string {
  return level === "plan" ? WORDS.accessAsk : level === "edits" ? WORDS.accessEdits : WORDS.accessFull;
}

/** Each list's choices: Default first (the bot's own), then what the server says the agent carries; access has the three levels, those the agent cannot carry dimmed. */
export function choicesOf(settings: ChatSettings, list: MenuList): readonly Choice[] {
  const own: Choice = { value: null, label: WORDS.defaultChoice, chosen: settings[list].isDefault, dimmed: false };
  const now = settings[list];
  if (list === "access") {
    return [own, ...ACCESS_LEVELS.map((level) => ({ value: level, label: accessWord(level), chosen: !now.isDefault && now.value === level, dimmed: !settings.options.access.includes(level) }))];
  }
  const values = list === "model" ? settings.options.models : settings.options.efforts;
  const rows = values.map((value) => ({ value, label: list === "model" ? shortModel(value) : value, chosen: !now.isDefault && now.value === value, dimmed: false }));
  // A list longer than the menu's height scrolls from its top and opens on no row of its own: the chosen row goes right
  // after Default then, so it is in view when the list opens.
  const chosen = rows.findIndex((row) => row.chosen);
  if (rows.length > ROWS_IN_VIEW && chosen > 0) return [own, ...rows.slice(chosen, chosen + 1), ...rows.slice(0, chosen), ...rows.slice(chosen + 1)];
  return [own, ...rows];
}

/** What a list's row at the top of the menu shows as its value: the value in force (the bot's own too), or Default when the agent's own is used. */
export function valueText(settings: ChatSettings, list: MenuList, model: string | undefined): string {
  const value = settings[list].value;
  if (list === "model") return shortModel(value ?? model) || WORDS.defaultChoice;
  if (value === undefined) return WORDS.defaultChoice;
  const level = ACCESS_LEVELS.find((one) => one === value);
  return list === "access" && level !== undefined ? accessWord(level) : value;
}

/** The body of the request that makes a choice. */
export function changeOf(list: MenuList, value: string | null): ChatSettingsChange {
  return { [list]: value };
}

/** Why a dimmed level cannot be chosen, when one line says it: the agent carries only full access. */
export function reasonFor(settings: ChatSettings, agent: string | undefined, choice: Choice): string | undefined {
  if (!choice.dimmed) return undefined;
  const only = settings.options.access.length === 1 && settings.options.access[0] === "full";
  return only && agent !== undefined ? WORDS.onlyFull(agent) : undefined;
}

/** What a waiting message shows of itself on its line: its text, or the names of its files when it has none. */
export function waitingLine(message: Message): string {
  return message.text.trim() !== "" ? message.text : message.attachments.map((file) => file.name).join(", ");
}
