/**
 * The two tools that let a person ask about and change a project's settings by
 * talking (design: no settings page): one reads the settings in force, the
 * other proposes one change. A proposal writes nothing: it asks the person a
 * question that shows before and after, and only the person's own answer
 * applies it (ADR 0002 D9). Offered to a bot's own session and to an operator's
 * session named after a bot's chat (`offered.ts`).
 */

import { randomUUID } from "node:crypto";
import type { AgentAnswer } from "../agents/index.ts";
import type { Chats, ServerQuestions } from "../chats/index.ts";
import { messageOf, readTextIfThere } from "../platform/support.ts";
import {
  answerSettingsChangeWith,
  finishSettingsChange,
  getSettingsChange,
  pendingSettingsChange,
  recordSettingsChange,
  recoverSettingsChanges,
  settingsChangeTold,
  untoldSettingsChanges,
  type SettingsChangeOutcome,
  type SettingsChangeRecord,
} from "../projects/index.ts";
import type { NewFact, Store } from "../store/index.ts";
import {
  PROJECT_SETTINGS_FILE,
  parseEditLine,
  projectSettingsPath,
  projectSettingsView,
  readProjectSettingsSync,
  SettingsChangeRefused,
  SettingsEditError,
  textHash,
  workOutSettingsChange,
  type SettingsChange,
} from "../tasks/index.ts";
import { botOfChat } from "../bots/index.ts";
import { tellBot } from "./bot-feed.ts";
import { askingChat } from "./bot-own-tools.ts";
import {
  list,
  optionalText,
  projectNamed,
  refusing,
  schema,
  string,
  strings,
  ToolRefused,
  visible,
  type ServedProject,
  type ToolContext,
  type ToolDefinition,
} from "./tools.ts";
import type { SessionGrant } from "./tokens.ts";

/** The two answers of the question that asks the person about a change. */
export const APPLY_CHOICE = "Apply";
export const DECLINE_CHOICE = "Do not apply";

/** A question the person answers with Apply or not, and nothing else. */
export function applyQuestion(id: string, prompt: string) {
  return { id, prompt, choices: [{ label: APPLY_CHOICE }, { label: DECLINE_CHOICE }], multiple: false, freeText: false };
}

/** Most changed lines of each side that a question shows; the rest is counted. */
const SHOWN_LINES = 40;

/** True for an operator's session named after a bot's chat; a bot's own session has its list in `tool-names.ts`. */
export function offersSettingsTools(grant: SessionGrant): boolean {
  return grant.bot === undefined && botOfChat(grant.session) !== undefined;
}

function projectOf(args: Record<string, unknown>, context: ToolContext): ServedProject {
  const named = optionalText(args.project);
  if (named !== undefined) return projectNamed(context, named);
  const only = visible(context);
  const first = only[0];
  if (only.length === 1 && first !== undefined) return first;
  throw new ToolRefused("name the project");
}

function readSettings(args: Record<string, unknown>, context: ToolContext): unknown {
  const project = projectOf(args, context);
  const path = project.projects.projectPath;
  const read = readProjectSettingsSync(path);
  return {
    project: project.id,
    ...projectSettingsView(project.projects.settings()),
    // The settings above stay in force when the file on disk is refused.
    ...(read.ok
      ? {}
      : { file_refused: read.message.replace(projectSettingsPath(path), PROJECT_SETTINGS_FILE) }),
  };
}

function limited(lines: readonly string[], sign: "-" | "+"): readonly string[] {
  const shown = lines.slice(0, SHOWN_LINES).map((line) => `${sign} ${line}`);
  return lines.length > SHOWN_LINES
    ? [...shown, `${sign} (${lines.length - SHOWN_LINES} more lines)`]
    : shown;
}

/** What the question shows: the file, why, the changed lines, and each changed chain before and after. */
export function settingsQuestionText(
  project: string,
  change: SettingsChange,
  reason: string | undefined,
): string {
  const parts = [
    `Change ${PROJECT_SETTINGS_FILE} of ${project}?`,
    ...(reason === undefined ? [] : [reason]),
    [...limited(change.removed, "-"), ...limited(change.added, "+")].join("\n"),
    ...(change.chains.length === 0 ? [] : [change.chains.join("\n")]),
  ];
  return parts.join("\n\n");
}

async function proposeChange(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const project = projectOf(args, context);
  // A bot's own session asks in the chat that started it; an operator's session is named after its chat.
  const { bot, session } = context.grant;
  const chat = bot === undefined ? session : await askingChat(context, bot);
  if ((await context.chats.get(chat)) === undefined) {
    throw new ToolRefused(`there is no chat "${chat}" to ask the person in`);
  }
  const file = projectSettingsPath(project.projects.projectPath);
  const change = refusing(
    () =>
      workOutSettingsChange(
        readTextIfThere(file),
        (list(args.changes) ?? []).map(parseEditLine),
        project.projects.projectPath,
      ),
    SettingsChangeRefused,
    SettingsEditError,
  );
  const id = randomUUID();
  recordSettingsChange(context.store, {
    id,
    project: project.id,
    chat,
    ...(bot === undefined ? {} : { bot }),
    beforeHash: textHash(change.before),
    after: change.after,
  });
  await context.chats.ask(chat, applyQuestion(id, settingsQuestionText(project.id, change, optionalText(args.reason))));
  return {
    project: project.id,
    question: id,
    asked: true,
    waits_for: "person",
    removed: change.removed,
    added: change.added,
    chains: change.chains,
  };
}

/** The two tools. They are offered through `toolsOffered`, never in the general list. */
export const SETTINGS_TOOLS: readonly ToolDefinition[] = [
  {
    name: "read_project_settings",
    description:
      "Read a project's settings as they are in force: queues with their agents, models and places, checks (each with the queue it names, if any), review and acceptance rules, and every kind with the chain it expands to (each link's doer, queue, brief or commands, and flags), or the generated default chain when the project has no kinds. Use it to answer how tasks of the project go.",
    inputSchema: schema({ project: string("The project id. Omit when there is only one project.") }),
    run: readSettings,
  },
  {
    name: "propose_settings_change",
    description:
      'Propose one change to the project\'s .operad/project.json. Each change is a line "<JSON pointer> = <JSON value>" or "<JSON pointer> = remove", for example "/kinds/plan/then = \\"approve\\"", "/queues/pi/places = 2", "/checks/- = \\"bun test\\"" (- adds to the end of a list) or "/kinds/approve = {\\"person\\": true, \\"then\\": \\"code\\"}". Nothing is written: the person is asked, with the changed lines and, for a chain, the chain before and after, and only their answer applies it. A change that loosens a limit (acceptByPerson, access, openerMayAccept, checks, the queue a check names, the merged check, a person or review link, rounds, doneBy, review, a queue\'s worker node) is refused: only the person changes that, by editing the file.',
    inputSchema: schema(
      {
        project: string("The project id. Omit when there is only one project."),
        changes: strings('The changes, as lines "<JSON pointer> = <JSON value>" or "<JSON pointer> = remove".'),
        reason: string("One line on why, shown to the person."),
      },
      ["changes"],
    ),
    run: proposeChange,
  },
];

/** What starting the answering of settings questions gives back. */
export interface SettingsQuestions {
  /** Finishes changes the person approved before a restart and drops the ones nobody answered. */
  recover(): Promise<void>;
}

/** Options for answering settings questions. */
export interface SettingsQuestionsOptions {
  readonly store: Store;
  readonly chats: Chats;
  readonly served: () => readonly ServedProject[];
  readonly log: (message: string) => void;
  readonly clock?: (() => number) | undefined;
  /** Runs after an answer is stored and before the file is written. A test kills the process here. */
  readonly beforeWrite?: (() => void) | undefined;
}

const NOTES: Record<SettingsChangeOutcome, string> = {
  applied: `Changed ${PROJECT_SETTINGS_FILE}.`,
  declined: `Did not change ${PROJECT_SETTINGS_FILE}.`,
  "out-of-date": `Did not change ${PROJECT_SETTINGS_FILE}: the file changed after the proposal.`,
};

const RESTARTED = " The server had started again.";

/**
 * Makes the person's answer to a settings question write the change. The
 * chats module calls it for a question it did not ask for an agent. A bot's own
 * session is told how it ended as a message, which wakes the bot; an operator's
 * session gets a note in its chat.
 */
export function openSettingsQuestions(options: SettingsQuestionsOptions): SettingsQuestions {
  const file = (project: string): string => {
    const found = options.served().find((item) => item.id === project);
    if (found === undefined) throw new Error(`project "${project}" is not served`);
    return projectSettingsPath(found.projects.projectPath);
  };
  const deps = {
    store: options.store,
    file,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.beforeWrite === undefined ? {} : { beforeWrite: options.beforeWrite }),
  };
  const tell = async (record: SettingsChangeRecord, outcome: SettingsChangeOutcome, also = ""): Promise<void> => {
    if (record.bot === undefined) {
      options.chats.note(record.chat, `${NOTES[outcome]}${also}`);
      return;
    }
    const told = settingsChangeTold(record.id);
    // Nobody is left to tell: not tried again at the next start.
    if ((await options.chats.get(record.chat)) === undefined) options.store.append([told]);
    await tellBot(options.chats, record.bot, `${NOTES[outcome]}${also}`, options.log, `its change ${record.id}`, record.chat, {
      // For the bot to act on: the apps show a person no English line under what they are told.
      ...(outcome === "out-of-date" ? { appended: "Ask again if the person still wants it.", appendedForAgent: true as const } : {}),
      alongside: [told],
    });
  };
  const handler: ServerQuestions = {
    owns: (chat, question) => pendingSettingsChange(options.store, chat, question) !== undefined,
    answer: (chat: string, question: string, answer: AgentAnswer, end: NewFact) => {
      const record = pendingSettingsChange(options.store, chat, question);
      if (record === undefined) return false;
      const apply = answer.skipped !== true && answer.choices?.[0] === APPLY_CHOICE;
      return answerSettingsChangeWith(deps, record, apply, [end]);
    },
    settle: async (_chat: string, question: string) => {
      const record = getSettingsChange(options.store, question);
      if (record === undefined) return;
      if (record.state === "declined") await tell(record, "declined");
      else if (record.state === "approved") await tell(record, finishSettingsChange(deps, record));
    },
  };
  options.chats.addServerQuestions(handler);
  return {
    async recover() {
      try {
        for (const { record, outcome } of recoverSettingsChanges(deps)) {
          if (record.bot === undefined) await tell(record, outcome, RESTARTED);
        }
        // The bots' changes: those finished just now, and those a killed server ended and did not tell of.
        for (const record of untoldSettingsChanges(options.store)) {
          const { state } = record;
          if (state === "applied" || state === "declined" || state === "out-of-date") await tell(record, state, RESTARTED);
        }
      } catch (error) {
        options.log(`finishing the settings changes failed: ${messageOf(error)}`);
      }
    },
  };
}
