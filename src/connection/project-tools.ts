/**
 * The two tools by which a bot adds a folder as a project and takes a project
 * out of the list (ADR 0002 D9). A bot looks at the folder and proposes; the
 * server checks it and asks the person once, in the bot's chat. Nothing is
 * written until the person's own answer, at any access level: a session cannot
 * relay it and `answer_question` cannot answer it. Offered to a bot's own
 * session only.
 */

import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { AgentAnswer, QuestionDetail } from "../agents/index.ts";
import type { Chats, ServerQuestions } from "../chats/index.ts";
import { messageOf } from "../platform/support.ts";
import {
  answerProjectRequestWith,
  dropProjectRequest,
  finishProjectRequest,
  getProjectRequest,
  pendingProjectRequest,
  planAdd,
  planRemove,
  ProjectRequestRefused,
  recordProjectRequest,
  recoverProjectRequests,
  type AddPlan,
  type ProjectRequest,
  type RemovePlan,
  type ProjectRequestOutcome,
  type ProjectRequestWorld,
} from "../projects/index.ts";
import type { NewFact, Store } from "../store/index.ts";
import { PROJECT_SETTINGS_FILE } from "../tasks/index.ts";
import { tellBot } from "./bot-feed.ts";
import { chatOfBotSession } from "./bot-session.ts";
import { BOT_CHAT_PREFIX } from "./resources.ts";
import { optionalText, schema, string, text, ToolRefused, type ServedProject, type ToolContext, type ToolDefinition } from "./tools.ts";

/** The words of the two questions a person answers. */
export const ADD_QUESTION = "Add this project?";
export const ADD_CHOICE = "Add";
export const DONT_ADD_CHOICE = "Don't add";
export const REMOVE_QUESTION = "Remove this project? Its folder stays on this computer.";
export const REMOVE_CHOICE = "Remove";
export const KEEP_CHOICE = "Cancel";

/** The labels of the rows a question shows. */
const FOLDER = "Folder";
const TEST_COMMAND = "Test command";
const AGENT = "Agent";

/** What the checks need of the server: its home, the projects served now, their unended tasks and the agents. */
export function requestWorld(
  home: string,
  served: () => readonly ServedProject[],
  agentNames: readonly string[],
): ProjectRequestWorld {
  return {
    home,
    agentNames,
    served: () =>
      served().map((project) => ({
        id: project.id,
        path: project.projects.projectPath,
        worktrees: resolve(project.projects.projectPath, project.projects.settings().worktreeRoot),
      })),
    unended: (id) => {
      const project = served().find((item) => item.id === id);
      if (project === undefined) return 0;
      return project.projects.tasks
        .list({ owner: { type: "project", id } })
        .filter((task) => task.state !== "done" && task.state !== "closed").length;
    },
  };
}

function worldOf(context: ToolContext): ProjectRequestWorld {
  if (context.home === undefined) throw new ToolRefused("projects cannot be added on this server");
  return requestWorld(context.home, () => context.served, context.agentNames ?? []);
}

function botOf(context: ToolContext): string {
  const id = context.grant.bot;
  if (id === undefined) throw new ToolRefused("these tools are for a bot's own session");
  return id;
}

/** `~` is the person's own home folder; any other folder is named whole. */
function folderOf(value: string): string {
  const text_ = value.trim();
  const named = text_ === "~" ? homedir() : text_.startsWith("~/") ? join(homedir(), text_.slice(2)) : text_;
  if (!isAbsolute(named)) throw new ToolRefused("name the folder whole, from the root or from ~");
  return resolve(named);
}

function planDetails(
  plan: Pick<AddPlan, "path" | "testCommands" | "agent">,
  settings: string | undefined,
): readonly QuestionDetail[] {
  return [
    { label: FOLDER, value: plan.path },
    ...(plan.testCommands.length === 0 ? [] : [{ label: TEST_COMMAND, value: plan.testCommands.join("\n") }]),
    ...(plan.agent === undefined ? [] : [{ label: AGENT, value: plan.agent }]),
    ...(settings === undefined ? [] : [{ label: PROJECT_SETTINGS_FILE, value: settings.trimEnd() }]),
  ];
}

function addDetails(plan: Pick<AddPlan, "path" | "testCommands" | "agent" | "shown">): readonly QuestionDetail[] {
  return planDetails(plan, plan.shown.length === 0 ? undefined : plan.shown);
}

function removeDetails(plan: Pick<RemovePlan, "path" | "testCommands" | "agent" | "shown" | "hasSettings">): readonly QuestionDetail[] {
  return planDetails(plan, plan.hasSettings ? plan.shown : undefined);
}

/** What the question says in words, for a client that shows no rows: the title, then each row. */
export function questionText(title: string, details: readonly QuestionDetail[]): string {
  return [title, ...details.map((detail) => (detail.value.includes("\n") ? `${detail.label}:\n${detail.value}` : `${detail.label}: ${detail.value}`))].join("\n\n");
}

/** The chat the call comes from: a bot's session belongs to the chat that started it. */
async function chatOf(context: ToolContext, bot: string): Promise<string> {
  const chat = chatOfBotSession(context.grant.session) ?? `${BOT_CHAT_PREFIX}${bot}`;
  if ((await context.chats.get(chat)) === undefined) {
    throw new ToolRefused(`there is no chat "${chat}" to ask the person in`);
  }
  return chat;
}

/** Refuses with the line the bot reads. */
function refusing<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof ProjectRequestRefused) throw new ToolRefused(error.message);
    throw error;
  }
}

async function ask(
  context: ToolContext,
  record: ProjectRequest,
  title: string,
  details: readonly QuestionDetail[],
  yes: string,
  no: string,
): Promise<void> {
  try {
    await context.chats.ask(record.chat, {
      id: record.id,
      prompt: questionText(title, details),
      details,
      choices: [{ label: yes }, { label: no }],
      multiple: false,
      freeText: true,
    });
  } catch (error) {
    dropProjectRequest(context.store, record.id, context.clock);
    throw error;
  }
}

async function addProject(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const bot = botOf(context);
  const chat = await chatOf(context, bot);
  const plan = refusing(() =>
    planAdd(
      folderOf(text(args.folder)),
      optionalText(args.name),
      {
        testCommand: optionalText(args.test_command),
        agent: optionalText(args.agent),
        model: optionalText(args.model),
      },
      worldOf(context),
    ),
  );
  const record = recordProjectRequest(
    context.store,
    {
      id: randomUUID(),
      kind: "add",
      chat,
      bot,
      project: plan.id,
      path: plan.path,
      settings: plan.settings,
      settingsHash: plan.settingsHash,
      identity: plan.identity,
    },
    context.clock,
  );
  await ask(context, record, ADD_QUESTION, addDetails(plan), ADD_CHOICE, DONT_ADD_CHOICE);
  return {
    question: record.id,
    asked: true,
    waits_for: "person",
    project: plan.id,
    folder: plan.path,
    settings_file: plan.settings === null ? "kept" : "new",
    note:
      plan.settings === null
        ? `${PROJECT_SETTINGS_FILE} in the folder is kept as it is`
        : `${PROJECT_SETTINGS_FILE} is a new file in the folder and nothing is committed there`,
  };
}

async function removeProject(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const bot = botOf(context);
  const chat = await chatOf(context, bot);
  const plan = refusing(() => planRemove(text(args.project), worldOf(context)));
  const record = recordProjectRequest(
    context.store,
    { id: randomUUID(), kind: "remove", chat, bot, project: plan.id, path: plan.path, settings: null, settingsHash: "", identity: "" },
    context.clock,
  );
  await ask(context, record, REMOVE_QUESTION, removeDetails(plan), REMOVE_CHOICE, KEEP_CHOICE);
  return { question: record.id, asked: true, waits_for: "person", project: plan.id, folder: plan.path };
}

/** The two tools; offered through `toolsOffered` to a bot's own session only. */
export const PROJECT_TOOLS: readonly ToolDefinition[] = [
  {
    name: "add_project",
    description:
      "Propose a folder as a project. Look at the folder first: is it a git repository, how it is tested, what its CLAUDE.md or README say, which agent and model fit. The server checks the folder (it exists, is a git repository with a commit, is not a project yet, is not inside operad's own folder or a project's worktrees) and asks the person once: the folder, the commands that will run and who writes the code, exactly as they will be written. Nothing is written until their answer, and you are told what they answered. A folder that already has .operad/project.json keeps it, and the question shows it; agent, model and test_command are then not used. Otherwise .operad/project.json is a new file in that repository and nothing is committed: say so to the person.",
    inputSchema: schema(
      {
        folder: string("The repository's folder, whole, or from ~."),
        name: string("The project's name: letters, digits, . _ -. The folder's name by default."),
        test_command: string("The command that tests the project, such as bun test. Leave out when there is none."),
        agent: string("The agent that writes the code, for a folder with no .operad/project.json."),
        model: string("The agent's model, for a folder with no .operad/project.json."),
      },
      ["folder"],
    ),
    run: addProject,
  },
  {
    name: "remove_project",
    description:
      "Propose taking a project out of the list. Only the list changes: the folder and its .operad/project.json stay. Refused while a task of the project has not ended. The person is asked once, and you are told what they answered.",
    inputSchema: schema({ project: string("The project's name.") }, ["project"]),
    run: removeProject,
  },
];

/** The names of the two. */
export const PROJECT_TOOL_NAMES: readonly string[] = PROJECT_TOOLS.map((tool) => tool.name);

/** Options for answering the questions of these tools. */
export interface ProjectQuestionsOptions {
  readonly store: Store;
  readonly chats: Chats;
  /** The projects now. */
  readonly served: () => readonly ServedProject[];
  readonly home: string;
  readonly agentNames: readonly string[];
  readonly log: (message: string) => void;
  readonly clock?: (() => number) | undefined;
  /** Runs after an answer is stored and before a file is written. A test kills the process here. */
  readonly beforeWrite?: (() => void) | undefined;
  /** Runs after the settings file is written and before `projects.json` is. A test kills the process here. */
  readonly betweenWrites?: (() => void) | undefined;
  readonly afterAnswer?: (() => void) | undefined;
  readonly afterWrites?: (() => void) | undefined;
}

/** What starting the answering gives back. */
export interface ProjectQuestions {
  /** Finishes what the person approved before a restart and ends what nobody answered. */
  recover(): Promise<void>;
}

function told(record: ProjectRequest, result: ProjectRequestOutcome | "declined" | "expired"): string {
  const what = record.kind === "add" ? "Added" : "Removed";
  if (result === "declined") return record.kind === "add" ? `Not added: ${record.path}.` : `Not removed: ${record.project}.`;
  if (result === "expired") return "Not done: the server started again before an answer.";
  if (result.outcome === "out-of-date") {
    return `Not ${what.toLowerCase()}: ${result.why}. Ask again if the person still wants it.`;
  }
  if (record.kind === "remove") return `Removed: project ${record.project}. The folder ${record.path} stays.`;
  return result.wroteSettings
    ? `Added: project ${record.project} (${record.path}). ${PROJECT_SETTINGS_FILE} is a new file in that repository and nothing is committed there.`
    : `Added: project ${record.project} (${record.path}). Its own ${PROJECT_SETTINGS_FILE} was kept as it was.`;
}

/**
 * Makes the person's answer to one of these questions write it, and tells the
 * bot what came of it. The chats module calls it for a question it did not ask
 * for an agent.
 */
export function openProjectQuestions(options: ProjectQuestionsOptions): ProjectQuestions {
  const { store, chats, log } = options;
  const deps = {
    store,
    get world() {
      return requestWorld(options.home, options.served, options.agentNames);
    },
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.beforeWrite === undefined ? {} : { beforeWrite: options.beforeWrite }),
    ...(options.afterAnswer === undefined ? {} : { afterAnswer: options.afterAnswer }),
    ...(options.betweenWrites === undefined ? {} : { betweenWrites: options.betweenWrites }),
    ...(options.afterWrites === undefined ? {} : { afterWrites: options.afterWrites }),
  };
  const tell = (record: ProjectRequest, result: ProjectRequestOutcome | "declined" | "expired", also = ""): Promise<void> =>
    tellBot(chats, record.bot, `${told(record, result)}${also}`, log, `its request ${record.id}`, record.chat);
  const handler: ServerQuestions = {
    owns: (chat, question) => pendingProjectRequest(store, chat, question) !== undefined,
    answer: (chat: string, question: string, answer: AgentAnswer, end: NewFact) => {
      const record = pendingProjectRequest(store, chat, question);
      if (record === undefined) return false;
      const yes = record.kind === "add" ? ADD_CHOICE : REMOVE_CHOICE;
      const accept = answer.skipped !== true && answer.choices?.[0] === yes;
      return answerProjectRequestWith(deps, record, accept, [end]);
    },
    settle: async (chat: string, question: string) => {
      const record = getProjectRequest(store, question);
      if (record === undefined) return;
      // What the person wrote goes to the bot as their answer. It adds and removes nothing, whatever it says.
      const wrote = (await chats.get(chat))?.answered.find((item) => item.id === question)?.answer.text?.trim();
      const also = wrote === undefined || wrote.length === 0 ? "" : ` The person wrote: ${JSON.stringify(wrote)}`;
      if (record.state === "declined") await tell(record, "declined", also);
      else if (record.state === "approved") await tell(record, finishProjectRequest(deps, record), also);
    },
  };
  chats.addServerQuestions(handler);
  return {
    async recover() {
      try {
        const { finished, expired } = recoverProjectRequests(deps);
        for (const { record, result } of finished) await tell(record, result);
        for (const record of expired) await tell(record, "expired");
      } catch (error) {
        log(`finishing the project requests failed: ${messageOf(error)}`);
      }
    },
  };
}
