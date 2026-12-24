// The New bot page and a bot's settings (boards BotNew, BotNewErrors, BotSettings, BotSettingsEnd): what the form
// holds, which values it sends, where a refusal goes. Plain logic; app/botform.tsx draws it.
//
// What can be chosen comes from the options route, read when the page opens and again when the change stream says an
// agent's list of models arrived. A later read never touches what the person typed or chose: the draft is the form's own.
// An answer is taken only while the page is the one that asked: leaving the page, or a new server (a new page), makes
// every answer under way late, and a late answer changes nothing.
import {
  OperadApiError,
  type AgentOption,
  type Bot,
  type BotAccess,
  type BotOptions,
  type BotUpdate,
  type McpServer,
  type NewBot,
  type DreamingStarted,
  type ReviewStarted,
  type SkillOption,
} from "../api/operad-api";
import { Answers, touchesModels, type Change } from "./changes";
import { addBody, removedBody, switchedBody } from "./botservers";
import { WORDS } from "./words";

/** The three levels, in the order the page lists them. */
export const ACCESS_LEVELS: readonly BotAccess[] = ["plan", "edits", "full"];

/** What a bot gets when nothing is chosen. */
export const DEFAULT_ACCESS: BotAccess = "edits";

/** The rows a refusal can stand under. */
export type FormField = "name" | "agent" | "model" | "effort" | "access" | "folder" | "skills" | "servers" | "memory" | "dreaming";

/** What the form holds. `model`, `effort` and `folder` are undefined for the agent's own default, and (new bot) the default folder. */
export interface BotDraft {
  readonly name: string;
  readonly agent: string;
  readonly model: string | undefined;
  readonly effort: string | undefined;
  readonly access: BotAccess;
  readonly folder: string | undefined;
  readonly skillPaths: readonly string[];
  /** The bot reflects on its recent chats by itself; a bot's settings show it, a new bot starts without. */
  readonly autoReview: boolean;
  /** Dreaming runs once a night; shown and starting as the one above. */
  readonly dreaming: boolean;
}

export type DraftKey = keyof BotDraft;

export function agentOf(options: BotOptions, name: string): AgentOption | undefined {
  return options.agents.find((agent) => agent.name === name);
}

/** The agent carries the level; an agent the options do not list is not held to any. */
function carries(agent: AgentOption | undefined, level: BotAccess): boolean {
  return agent === undefined || agent.access.includes(level);
}

/** The level a bot starts on with this agent: Edit its folder, or the first the agent carries. */
export function startingAccess(agent: AgentOption | undefined): BotAccess {
  if (carries(agent, DEFAULT_ACCESS)) return DEFAULT_ACCESS;
  return agent?.access[0] ?? DEFAULT_ACCESS;
}

/** What a new bot's form starts with where it is not the New bot page: the first run's card. */
export interface NewBotStart {
  readonly name: string;
  /** Taken when the server lists it. */
  readonly agent: string;
  /** The rows the place shows: a refusal of another stands above the buttons. */
  readonly fields: readonly FormField[];
}

/**
 * The form of a new bot: the first agent the server lists (or the one asked for) on its default model and effort, the
 * default access, the skills the server marks for a new bot.
 */
export function startingDraft(options: BotOptions, start?: NewBotStart): BotDraft | undefined {
  const agent = (start === undefined ? undefined : agentOf(options, start.agent)) ?? options.agents[0];
  if (agent === undefined) return undefined;
  return { name: start?.name ?? "", agent: agent.name, model: undefined, effort: undefined, access: startingAccess(agent), folder: undefined, skillPaths: options.skills.filter((skill) => skill.newBots === true).map((skill) => skill.path), autoReview: false, dreaming: false };
}

/** The form of a bot that is made already. */
export function draftOf(bot: Bot): BotDraft {
  return {
    name: bot.name,
    agent: bot.agent,
    model: bot.model,
    effort: bot.effort,
    access: bot.access ?? DEFAULT_ACCESS,
    folder: bot.folder,
    skillPaths: bot.skillPaths ?? [],
    autoReview: bot.autoReview === true,
    dreaming: bot.dreaming === true,
  };
}

/** The level kept after another agent: the one the person chose while the agent carries it, else the agent's default. */
function keptAccess(agent: AgentOption | undefined, chosen: BotAccess | null): BotAccess {
  return chosen !== null && carries(agent, chosen) ? chosen : startingAccess(agent);
}

/**
 * The form after another agent is chosen: a model, an effort or a level the new agent does not know goes back to Default.
 * The level is the one the person chose (`chosenAccess`) while the new agent offers it; with none given, the form keeps
 * its own while the new agent carries it, as a bot's settings do. An agent with no list of models has none a typed name
 * is held to, so a name typed for the one before does not stay.
 */
export function afterAgent(draft: BotDraft, options: BotOptions, name: string, chosenAccess?: BotAccess | null): BotDraft {
  if (name === draft.agent) return draft;
  const agent = agentOf(options, name);
  const models = agent?.models ?? [];
  const efforts = agent?.efforts ?? [];
  const chosen = chosenAccess === undefined ? draft.access : chosenAccess;
  return {
    ...draft,
    agent: name,
    model: draft.model !== undefined && models.includes(draft.model) ? draft.model : undefined,
    effort: draft.effort !== undefined && efforts.includes(draft.effort) ? draft.effort : undefined,
    access: keptAccess(agent, chosen),
  };
}

/** The Effort row is shown for an agent that has efforts only. */
export function hasEffort(agent: AgentOption | undefined): boolean {
  return agent !== undefined && agent.efforts.length > 0;
}

/** A row of the page is shown, for this agent: every row but Effort always; Effort for an agent that has efforts. A refusal of a row that is not shown stands above the buttons. */
export function rowShown(agent: AgentOption | undefined, field: FormField): boolean {
  return field !== "effort" || hasEffort(agent);
}

/** An agent whose models the server cannot list (it says so, or it names none) takes a model's name typed in the row. */
export function takesTypedModel(agent: AgentOption | undefined): boolean {
  return agent === undefined || agent.typed || agent.models.length === 0;
}

export interface AccessChoice {
  readonly level: BotAccess;
  /** The agent can carry it; the others cannot be chosen. */
  readonly carried: boolean;
}

export function accessChoices(agent: AgentOption | undefined): readonly AccessChoice[] {
  return ACCESS_LEVELS.map((level) => ({ level, carried: carries(agent, level) }));
}

/** An agent that carries only full access says why the others cannot be chosen, in one line. */
export function carriesOnlyFull(agent: AgentOption | undefined): boolean {
  return agent !== undefined && agent.access.length === 1 && agent.access[0] === "full";
}

export function canCreate(draft: BotDraft): boolean {
  return draft.name.trim() !== "";
}

/** What Create sends: a model, effort or folder only when one was chosen. */
export function newBotBody(draft: BotDraft): NewBot {
  const model = draft.model?.trim() ?? "";
  const folder = draft.folder?.trim() ?? "";
  return {
    name: draft.name.trim(),
    agent: draft.agent,
    ...(model === "" ? {} : { model }),
    ...(draft.effort === undefined ? {} : { effort: draft.effort }),
    access: draft.access,
    ...(folder === "" ? {} : { folder }),
    skillPaths: [...draft.skillPaths],
  };
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((item, at) => item === right[at]);
}

/** A typed model of nothing, or of spaces, is Default. */
function modelValue(model: string | undefined): string | undefined {
  const trimmed = model?.trim() ?? "";
  return trimmed === "" ? undefined : trimmed;
}

function valueOf(draft: BotDraft, key: DraftKey): string | boolean | readonly string[] | undefined {
  if (key === "name") return draft.name.trim();
  if (key === "model") return modelValue(draft.model);
  if (key === "folder") return draft.folder?.trim();
  return draft[key];
}

/** The keys of `after` that are not what `before` holds. */
export function changedKeys(before: BotDraft, after: BotDraft): readonly DraftKey[] {
  const keys: DraftKey[] = ["name", "agent", "model", "effort", "access", "folder", "skillPaths", "autoReview", "dreaming"];
  return keys.filter((key) => {
    const was = valueOf(before, key);
    const now = valueOf(after, key);
    return Array.isArray(was) && Array.isArray(now) ? !sameList(was, now) : was !== now;
  });
}

/** What a change of `keys` sends: the new values, a cleared model or effort as null; what is not named stays. */
export function updateBody(after: BotDraft, keys: readonly DraftKey[]): BotUpdate {
  const body: { -readonly [K in keyof BotUpdate]: BotUpdate[K] } = {};
  for (const key of keys) {
    if (key === "name") body.name = after.name.trim();
    else if (key === "agent") body.agent = after.agent;
    else if (key === "model") body.model = modelValue(after.model) ?? null;
    else if (key === "effort") body.effort = after.effort ?? null;
    else if (key === "access") body.access = after.access;
    else if (key === "folder") {
      const folder = after.folder?.trim() ?? "";
      if (folder !== "") body.folder = folder;
    } else if (key === "autoReview") body.autoReview = after.autoReview;
    else if (key === "dreaming") body.dreaming = after.dreaming;
    else body.skillPaths = [...after.skillPaths];
  }
  return body;
}

// --- refusals --------------------------------------------------------------

/** The lines a form shows: under a field, and the one with no field of its own, above the buttons. */
export interface Problems {
  readonly fields: Readonly<Partial<Record<FormField, string>>>;
  readonly form: string | undefined;
}

export const NO_PROBLEMS: Problems = { fields: {}, form: undefined };

/** The row a refusal's field names (the server calls the skills `skillPaths`). */
export function fieldOf(name: string | undefined): FormField | undefined {
  if (name === "skillPaths") return "skills";
  if (name === "mcpServers") return "servers";
  if (name === "name" || name === "agent" || name === "model" || name === "effort" || name === "access" || name === "folder") return name;
  return undefined;
}

/**
 * The line a refusal shows. Three the server says in its own words are said in the owner's: a name that is taken, a folder
 * another bot uses, and an agent this computer does not have (`agent` is then the agent's own name). Any other is the server's words.
 */
export function refusalLine(field: FormField | undefined, message: string, agent: string): string {
  if (field === "name" && /^there is already a bot named /.test(message)) return WORDS.nameTaken;
  if (field === "folder" && (/ uses this folder$/.test(message) || /^this folder is inside the folder of bot /.test(message))) return WORDS.folderTaken;
  if (field === "agent" && /^this server does not run an agent named /.test(message)) return WORDS.notInstalled(agent);
  return message;
}

/** The refusals after `error`: under the field the server names when the form shows that row, else above the buttons. */
export function problemsAfter(before: Problems, error: unknown, shown: (field: FormField) => boolean, agent: string): Problems {
  const message = error instanceof Error ? error.message : String(error);
  const named = error instanceof OperadApiError ? fieldOf(error.field) : undefined;
  const field = named !== undefined && shown(named) ? named : undefined;
  const line = refusalLine(field ?? named, message, agent);
  if (field === undefined) return { fields: before.fields, form: line };
  return { fields: { ...before.fields, [field]: line }, form: before.form };
}

const KEY_FIELD: Readonly<Record<DraftKey, FormField>> = {
  name: "name",
  agent: "agent",
  model: "model",
  effort: "effort",
  access: "access",
  folder: "folder",
  skillPaths: "skills",
  autoReview: "memory",
  dreaming: "dreaming",
};

/** The refusals left once the tool servers are changed again: their own line and the one above the buttons are gone. */
function problemsWithoutServers(problems: Problems): Problems {
  const fields: Partial<Record<FormField, string>> = { ...problems.fields };
  delete fields.servers;
  return { fields, form: undefined };
}

/** The refusals left once these keys are chosen again: their own lines and the one above the buttons are gone. */
export function problemsWithout(problems: Problems, keys: readonly DraftKey[]): Problems {
  const fields: Partial<Record<FormField, string>> = { ...problems.fields };
  for (const key of keys) delete fields[KEY_FIELD[key]];
  return { fields, form: undefined };
}

// --- skills ----------------------------------------------------------------

export interface SkillRow {
  readonly path: string;
  readonly name: string;
  readonly description: string;
  readonly ticked: boolean;
}

/** The skills of one folder; `total` and `ticked` count the folder's whole list, not only what the filter leaves. */
export interface SkillGroup {
  readonly folder: string;
  readonly rows: readonly SkillRow[];
  readonly total: number;
  readonly ticked: number;
}

function cleanPath(path: string): string {
  const trimmed = path.trim();
  return trimmed.length > 1 ? trimmed.replace(/\/+$/, "") : trimmed;
}

export function parentOf(path: string): string {
  const clean = cleanPath(path);
  const at = clean.lastIndexOf("/");
  if (at < 0) return "";
  return at === 0 ? "/" : clean.slice(0, at);
}

export function baseName(path: string): string {
  const clean = cleanPath(path);
  return clean.slice(clean.lastIndexOf("/") + 1);
}

/**
 * The skills in folders, in the order the server lists them, then any a bot has from elsewhere (an added folder) each
 * in the folder it stands in. The filter keeps the skills whose name has what was typed in it, ignoring case; a folder
 * with none left is not shown.
 */
export function skillGroups(skills: readonly SkillOption[], paths: readonly string[], query: string): readonly SkillGroup[] {
  const ticked = new Set(paths.map(cleanPath));
  const known = new Set(skills.map((skill) => cleanPath(skill.path)));
  const all: { readonly path: string; readonly name: string; readonly description: string }[] = [
    ...skills.map((skill) => ({ path: cleanPath(skill.path), name: skill.name, description: skill.description })),
    ...paths
      .map(cleanPath)
      .filter((path, at, list) => path !== "" && !known.has(path) && list.indexOf(path) === at)
      .map((path) => ({ path, name: baseName(path), description: "" })),
  ];
  const folders: string[] = [];
  for (const skill of all) if (!folders.includes(parentOf(skill.path))) folders.push(parentOf(skill.path));
  const needle = query.trim().toLowerCase();
  return folders
    .map((folder) => {
      const mine = all.filter((skill) => parentOf(skill.path) === folder);
      const rows = mine
        .filter((skill) => needle === "" || skill.name.toLowerCase().includes(needle))
        .map((skill) => ({ ...skill, ticked: ticked.has(skill.path) }));
      return { folder, rows, total: mine.length, ticked: mine.filter((skill) => ticked.has(skill.path)).length };
    })
    .filter((group) => group.rows.length > 0);
}

/** A folder's count: how many skills it has, or how many are ticked of them once one is. */
export function countText(group: SkillGroup): string {
  return group.ticked === 0 ? String(group.total) : `${group.ticked} / ${group.total}`;
}

/** The skills with this one ticked, or not when it was. */
export function toggledSkill(paths: readonly string[], path: string): readonly string[] {
  const clean = cleanPath(path);
  return paths.map(cleanPath).includes(clean) ? paths.filter((item) => cleanPath(item) !== clean) : [...paths, clean];
}

/** The skills with a folder the person typed added; nothing for an empty line, and a folder already there stays once. */
export function addedSkill(paths: readonly string[], typed: string): readonly string[] {
  const clean = cleanPath(typed);
  if (clean === "" || paths.map(cleanPath).includes(clean)) return paths;
  return [...paths, clean];
}

/** The home folder a path starts with, as the server's machine has it: `/Users/<name>` or `/home/<name>`. */
export function homeOf(path: string): string | undefined {
  return /^\/(?:Users|home)\/[^/]+/.exec(path)?.[0];
}

/** A path with its home folder written as `~`, as the boards show them. */
export function shownPath(path: string): string {
  const home = homeOf(path);
  if (home === undefined) return path;
  const rest = path.slice(home.length);
  return rest === "" || rest.startsWith("/") ? `~${rest}` : path;
}

/** A path with a leading `~` written out with the home folder of `like` (a path of the same machine); as it is when there is none. */
export function expandedPath(path: string, like: string | undefined): string {
  const home = like === undefined ? undefined : homeOf(like);
  if (home === undefined) return path;
  return path === "~" || path.startsWith("~/") ? `${home}${path.slice(1)}` : path;
}

function withoutSlashes(path: string): string {
  let end = path.length;
  while (end > 1 && path[end - 1] === "/") end -= 1;
  return path.slice(0, end);
}

/**
 * The text the Folder field starts with: what the line showed. In a new bot the folder already chosen, or else the default
 * folder of the options with its slash at the end (nothing while the options are not there); in a bot's settings its
 * present folder. The home folder is written `~`.
 */
export function folderStart(mode: "new" | "settings", chosen: string | undefined, defaultFolder: string | undefined): string {
  if (chosen !== undefined) return shownPath(chosen);
  if (mode === "settings" || defaultFolder === undefined) return "";
  return `${shownPath(defaultFolder)}/`;
}

/**
 * What the open Folder field holds and where its caret is given: until something is typed (`typed` undefined) the text is
 * the start, so the default folder of options that come later fills it, with the caret at its end; what was typed stays as
 * it is and the caret is the person's own (`undefined`).
 */
export function folderField(
  typed: string | undefined,
  mode: "new" | "settings",
  chosen: string | undefined,
  defaultFolder: string | undefined,
): { readonly text: string; readonly caret: number | undefined } {
  if (typed !== undefined) return { text: typed, caret: undefined };
  const text = folderStart(mode, chosen, defaultFolder);
  return { text, caret: text.length };
}

/**
 * What a typed Folder text means. In a new bot: nothing chosen (`undefined`) for an emptied field or the default folder
 * unchanged, with or without its slash; else the folder as typed, `~` written out. In a bot's settings: the folder as
 * typed, `~` written out; an emptied field means no change (`undefined`).
 */
export function folderTyped(mode: "new" | "settings", typed: string, defaultFolder: string | undefined, present: string | undefined): string | undefined {
  const text = typed.trim();
  if (text === "") return undefined;
  // `~` in the field stands for the home of the folder it showed: the present or chosen one, else the default.
  const folder = expandedPath(text, present !== undefined && homeOf(present) !== undefined ? present : defaultFolder);
  if (mode === "new" && defaultFolder !== undefined && withoutSlashes(folder) === withoutSlashes(defaultFolder)) return undefined;
  return folder;
}

// --- the forms -------------------------------------------------------------

/** What the New bot form asks of the server. */
export interface NewBotClient {
  readBotOptions(): Promise<BotOptions>;
  makeBot(body: NewBot): Promise<Bot>;
}

/**
 * The New bot page's state. `onChange` is told after every change so the view can read it again; `created` is told once,
 * with the bot, after the server made it. A page that was left (`dispose`) takes no answer.
 */
export class NewBotForm {
  options: BotOptions | undefined;
  /** Why the options could not be read. */
  loadFailed: string | undefined;
  draft: BotDraft | undefined;
  problems: Problems = NO_PROBLEMS;
  busy = false;
  private live = true;
  private readonly answers = new Answers();
  /** A model's name was typed: the row stays a field, also when the agent's list arrives. */
  private typedModel = false;
  /** The agent the person chose; none while the form's own stands. */
  private chosen: string | undefined;
  /** The access the person chose; none while the agent's default stands. */
  private chosenAccess: BotAccess | null = null;

  constructor(
    private readonly client: NewBotClient,
    private readonly onChange: () => void,
    private readonly created: (bot: Bot) => void,
    private start?: NewBotStart,
  ) {}

  /** Reads what can be chosen. The draft is made once, by the first answer; a later read changes the choices, not what was typed. */
  async load(): Promise<void> {
    this.loadFailed = undefined;
    await this.read((error) => {
      this.loadFailed = error instanceof Error ? error.message : String(error);
    });
  }

  /** The change stream said something: the choices are read again when a list of models may have arrived. */
  changed(change: Change): void {
    // A read behind the person's back that fails leaves the form as it is.
    if (touchesModels(change)) void this.read(undefined);
  }

  private async read(failed: ((error: unknown) => void) | undefined): Promise<void> {
    const ticket = this.answers.ticket();
    try {
      const options = await this.client.readBotOptions();
      if (!this.live || !this.answers.accept(ticket)) return;
      this.options = options;
      this.loadFailed = undefined;
      this.draft ??= startingDraft(options, this.start);
    } catch (error) {
      if (failed === undefined || !this.live || !this.answers.accept(ticket)) return;
      failed(error);
    }
    this.onChange();
  }

  /** The text of the name or of a typed model, as it is typed. */
  type(key: "name" | "model", text: string): void {
    if (key === "model" && text !== "") this.typedModel = true;
    this.choose(key === "name" ? { name: text } : { model: text });
  }

  /** The Model row is a field to type in. */
  typesModel(): boolean {
    return this.typedModel || takesTypedModel(this.agent());
  }

  /** Sets what the person chose or typed. A refusal under a row goes when the row changes. */
  choose(change: Partial<BotDraft>): void {
    const draft = this.draft;
    if (draft === undefined) return;
    if (change.access !== undefined) this.chosenAccess = change.access;
    const next = { ...draft, ...change };
    this.draft = next;
    this.problems = problemsWithout(this.problems, changedKeys(draft, next));
    this.onChange();
  }

  /**
   * The first run's form when the agents' logins changed: it moves to the agent `agentFor` gives for the person's choice,
   * on that agent's default model and effort, and the access the person chose while it is offered else the agent's
   * default. Nothing else the person typed or chose changes, and nothing while no agent is given.
   */
  follow(agentFor: (chosen: string | undefined) => string | undefined): void {
    const name = agentFor(this.chosen);
    if (this.start === undefined || name === undefined) return;
    if (name !== this.chosen) this.chosen = undefined;
    // Options that are still on their way make the draft on this agent.
    this.start = { ...this.start, agent: name };
    const draft = this.draft;
    const agent = this.options === undefined ? undefined : agentOf(this.options, name);
    if (draft === undefined || agent === undefined || draft.agent === name) return;
    this.typedModel = false;
    this.draft = { ...draft, agent: name, model: undefined, effort: undefined, access: keptAccess(agent, this.chosenAccess) };
    this.problems = problemsWithout(this.problems, ["agent"]);
    this.onChange();
  }

  /** Another agent: the model, effort and level it does not know go back to Default. */
  chooseAgent(name: string): void {
    const draft = this.draft;
    const options = this.options;
    if (draft === undefined || options === undefined) return;
    this.chosen = name;
    const next = afterAgent(draft, options, name, this.chosenAccess);
    if (name !== draft.agent) this.typedModel = false;
    this.draft = next;
    this.problems = problemsWithout(this.problems, ["agent", ...changedKeys(draft, next)]);
    this.onChange();
  }

  /** The agent the form is on, or undefined before the options came. */
  agent(): AgentOption | undefined {
    return this.options === undefined || this.draft === undefined ? undefined : agentOf(this.options, this.draft.agent);
  }

  /** Create: asks the server once at a time; a refusal stands where it belongs and the draft stays. */
  async create(): Promise<void> {
    const draft = this.draft;
    if (draft === undefined || this.busy || !canCreate(draft)) return;
    this.busy = true;
    this.problems = NO_PROBLEMS;
    this.onChange();
    try {
      const bot = await this.client.makeBot(newBotBody(draft));
      if (!this.live) return;
      this.busy = false;
      this.created(bot);
    } catch (error) {
      if (!this.live) return;
      this.busy = false;
      const shown = (field: FormField): boolean => rowShown(this.agent(), field) && (this.start?.fields.includes(field) ?? true);
      this.problems = problemsAfter(this.problems, error, shown, draft.agent);
    }
    this.onChange();
  }

  /** The page is left or the server is another: no answer under way is taken. */
  dispose(): void {
    this.live = false;
  }
}

/** What a bot's settings ask of the server. */
export interface SettingsClient {
  readBot(id: string): Promise<Bot>;
  readBotOptions(): Promise<BotOptions>;
  changeBot(id: string, body: BotUpdate): Promise<Bot>;
  deleteBot(id: string): Promise<Bot>;
  startReview(id: string): Promise<ReviewStarted>;
  startDreaming(id: string): Promise<DreamingStarted>;
}

interface Sent {
  readonly keys: readonly DraftKey[];
  /** What is sent; a change of the tool servers is made from the list as the server holds it when its turn comes. */
  readonly body: BotUpdate | ((bot: Bot) => BotUpdate);
  /** The form as it was when the change was made. */
  readonly draft: BotDraft;
  /** Told whether the server took it. */
  readonly done?: (taken: boolean) => void;
}

/** What a tool server is to become while its change is on its way. */
type ServerChange = "on" | "off" | "gone";

/**
 * A bot's settings page: the same form with no Create. A choice is sent at once; a name and a typed model when the
 * field is left (`leave`). The changes are sent one at a time, in the order they were made. A refused change puts every
 * value that was waiting back to what the server holds and shows the reason under its field.
 */
export class BotSettingsForm {
  /** What the server holds. */
  bot: Bot | undefined;
  options: BotOptions | undefined;
  loadFailed: string | undefined;
  /** What the form shows: the server's values with the person's choices, and the text typed in the name and a typed model. */
  draft: BotDraft | undefined;
  problems: Problems = NO_PROBLEMS;
  /** Remove asked "Remove this bot?" and waits for the answer. */
  removing = false;
  private removeBusy = false;
  private live = true;
  private readonly answers = new Answers();
  /** As in the New bot form. */
  private typedModel = false;
  private queue: Sent[] = [];
  private sending: Sent | undefined;
  private chain: Promise<void> = Promise.resolve();
  private running = false;
  /** The tool servers turned on or off, or removed, whose change is not answered yet: the list shows them so at once. */
  private serverChanges = new Map<string, { readonly to: ServerChange; readonly ticket: number }>();
  private serverTickets = 0;

  constructor(
    private readonly client: SettingsClient,
    private readonly id: string,
    private readonly onChange: () => void,
    /** The bot is gone: the app leaves its pages. */
    private readonly removed: () => void,
  ) {}

  async load(): Promise<void> {
    const ticket = this.answers.ticket();
    this.loadFailed = undefined;
    try {
      const [bot, options] = await Promise.all([this.client.readBot(this.id), this.client.readBotOptions()]);
      if (!this.live) return;
      // The bot is taken also when a later read of the choices has answered already.
      this.bot ??= bot;
      this.draft ??= draftOf(bot);
      if (this.answers.accept(ticket)) this.options = options;
    } catch (error) {
      if (!this.live) return;
      this.loadFailed = error instanceof Error ? error.message : String(error);
    }
    this.onChange();
  }

  /** As in the New bot form: the choices are read again, the draft stays. */
  changed(change: Change): void {
    if (touchesModels(change)) void this.readChoices();
  }

  private async readChoices(): Promise<void> {
    const ticket = this.answers.ticket();
    try {
      const options = await this.client.readBotOptions();
      if (!this.live || !this.answers.accept(ticket)) return;
      this.options = options;
      this.onChange();
    } catch {
      // The form stays as it is.
    }
  }

  /** The Model row is a field to type in. */
  typesModel(): boolean {
    return this.typedModel || takesTypedModel(this.agent());
  }

  agent(): AgentOption | undefined {
    return this.options === undefined || this.draft === undefined ? undefined : agentOf(this.options, this.draft.agent);
  }

  private shown = (field: FormField): boolean => rowShown(this.agent(), field);

  /** A choice: the form shows it and the server is asked at once. */
  choose(change: Partial<BotDraft>): void {
    const draft = this.draft;
    if (draft === undefined) return;
    this.apply(draft, { ...draft, ...change });
  }

  /** Another agent; what the new one does not know goes back to Default, in the same change. */
  chooseAgent(name: string): void {
    const draft = this.draft;
    const options = this.options;
    if (draft === undefined || options === undefined) return;
    if (name !== draft.agent) this.typedModel = false;
    this.apply(draft, afterAgent(draft, options, name));
  }

  /** The text of the name or of a typed model, as it is typed: nothing is sent until the field is left. */
  type(key: "name" | "model", text: string): void {
    const draft = this.draft;
    if (draft === undefined) return;
    if (key === "model" && text !== "") this.typedModel = true;
    this.draft = { ...draft, [key]: text };
    this.onChange();
  }

  /** The name or a typed model was left, or Return was pressed in it: it is sent when it is not what the server holds. */
  leave(key: "name" | "model"): void {
    const draft = this.draft;
    const bot = this.bot;
    if (draft === undefined || bot === undefined) return;
    const held = { ...draft, [key]: draftOf(bot)[key] };
    this.send(held, draft, [key]);
  }

  private apply(before: BotDraft, next: BotDraft): void {
    this.draft = next;
    this.send(before, next, changedKeys(before, next));
  }

  private send(before: BotDraft, next: BotDraft, keys: readonly DraftKey[]): void {
    const differing = changedKeys(before, next);
    // A value already on its way (Return, then the field is left) is not sent twice.
    const changed = keys.filter((key) => differing.includes(key) && !this.onItsWay(key, next));
    this.problems = problemsWithout(this.problems, changed);
    const body = updateBody(next, changed);
    if (Object.keys(body).length === 0) {
      this.onChange();
      return;
    }
    this.enqueue({ keys: changed, body, draft: next });
  }

  private enqueue(sent: Sent): void {
    this.queue.push(sent);
    this.onChange();
    if (this.running) return;
    this.running = true;
    this.chain = this.sendAll();
  }

  /** The tool servers as the list shows them: what the server holds, with the changes on their way. */
  servers(): readonly McpServer[] {
    return (this.bot?.mcpServers ?? []).flatMap((server) => {
      const change = this.serverChanges.get(server.name)?.to;
      if (change === "gone") return [];
      if (change === undefined) return [server];
      return [{ ...server, off: change === "off" }];
    });
  }

  private changeServer(name: string, to: ServerChange): void {
    const draft = this.draft;
    if (draft === undefined) return;
    this.serverTickets += 1;
    const ticket = this.serverTickets;
    this.serverChanges.set(name, { to, ticket });
    this.problems = problemsWithoutServers(this.problems);
    const done = (): void => {
      if (this.serverChanges.get(name)?.ticket === ticket) this.serverChanges.delete(name);
    };
    this.enqueue({
      keys: [],
      draft,
      body: (bot) => {
        const servers = bot.mcpServers ?? [];
        return to === "gone" ? removedBody(servers, name) : switchedBody(servers, name, to === "on");
      },
      done,
    });
  }

  /** A tool server turned on or off. */
  switchServer(name: string, on: boolean): void {
    this.changeServer(name, on ? "on" : "off");
  }

  /** A tool server taken out of the list, with its secrets. */
  removeServer(name: string): void {
    this.changeServer(name, "gone");
  }

  /** Adds tool servers by a command line under a name, or by pasted JSON; resolves whether the server took them. */
  addServers(name: string, text: string): Promise<boolean> {
    const draft = this.draft;
    if (draft === undefined) return Promise.resolve(false);
    this.problems = problemsWithoutServers(this.problems);
    return new Promise((resolve) => this.enqueue({ keys: [], draft, body: addBody(name, text), done: resolve }));
  }

  private async sendAll(): Promise<void> {
    try {
      while (this.queue.length > 0 && this.live) await this.sendNext();
    } finally {
      this.running = false;
    }
  }

  /** Resolves when every change made so far has been answered. */
  async idle(): Promise<void> {
    while (this.running) await this.chain;
  }

  private onItsWay(key: DraftKey, next: BotDraft): boolean {
    const latest = [...(this.sending === undefined ? [] : [this.sending]), ...this.queue].reverse().find((sent) => sent.keys.includes(key));
    return latest !== undefined && changedKeys(latest.draft, next).every((other) => other !== key);
  }

  private async sendNext(): Promise<void> {
    const sent = this.queue.shift();
    if (sent === undefined) return;
    this.sending = sent;
    try {
      const held = this.bot;
      if (held === undefined) throw new Error("the bot is not read yet");
      const bot = await this.client.changeBot(this.id, typeof sent.body === "function" ? sent.body(held) : sent.body);
      if (!this.live) return;
      this.bot = bot;
      this.sending = undefined;
      sent.done?.(true);
      // What the server answered is what stands, for the keys the person has not changed again since.
      const now = this.draft;
      if (now !== undefined && this.queue.length === 0) {
        const same = sent.keys.filter((key) => changedKeys(sent.draft, now).every((other) => other !== key));
        this.draft = { ...now, ...pick(draftOf(bot), same) };
      }
    } catch (error) {
      if (!this.live) return;
      this.sending = undefined;
      const waiting = [...sent.keys, ...this.queue.flatMap((later) => later.keys)];
      // Every change that waited is dropped: the list and the fields go back to what the server holds.
      for (const dropped of [sent, ...this.queue]) dropped.done?.(false);
      this.queue = [];
      if (this.draft !== undefined && this.bot !== undefined) this.draft = { ...this.draft, ...pick(draftOf(this.bot), waiting) };
      this.problems = problemsAfter(this.problems, error, this.shown, sent.draft.agent);
    }
    this.onChange();
  }

  askRemove(): void {
    this.removing = true;
    this.problems = { fields: this.problems.fields, form: undefined };
    this.onChange();
  }

  cancelRemove(): void {
    this.removing = false;
    this.problems = { fields: this.problems.fields, form: undefined };
    this.onChange();
  }

  /** Remove, after the question: the app leaves the bot's pages when the server has removed it. */
  async remove(): Promise<void> {
    if (!this.removing || this.removeBusy) return;
    this.removeBusy = true;
    try {
      await this.client.deleteBot(this.id);
      if (!this.live) return;
      this.removeBusy = false;
      this.removed();
    } catch (error) {
      if (!this.live) return;
      this.removeBusy = false;
      this.problems = problemsAfter(this.problems, error, () => false, this.draft?.agent ?? "");
    }
    this.onChange();
  }

  /** Reflect now: the bot reflects on its recent chats; its chat says when reflecting starts and ends. A refusal shows under Memory. */
  reviewNow(): Promise<void> {
    return this.start("memory", () => this.client.startReview(this.id));
  }

  /** Dream now: Dreaming looks at the bot's memory; its chat says what it proposed. A refusal shows under Dreaming. */
  dreamNow(): Promise<void> {
    return this.start("dreaming", () => this.client.startDreaming(this.id));
  }

  /** Asks the server to start something of the bot; a refusal shows under `field` until the next press. */
  private async start(field: "memory" | "dreaming", ask: () => Promise<unknown>): Promise<void> {
    const fields: Partial<Record<FormField, string>> = { ...this.problems.fields };
    delete fields[field];
    this.problems = { fields, form: this.problems.form };
    this.onChange();
    try {
      await ask();
    } catch (error) {
      if (!this.live) return;
      this.problems = { fields: { ...this.problems.fields, [field]: error instanceof Error ? error.message : String(error) }, form: this.problems.form };
      this.onChange();
    }
  }

  dispose(): void {
    this.live = false;
  }
}

function pick(draft: BotDraft, keys: readonly DraftKey[]): Partial<BotDraft> {
  const picked: { -readonly [K in keyof BotDraft]?: BotDraft[K] } = {};
  for (const key of keys) Object.assign(picked, { [key]: draft[key] });
  return picked;
}
