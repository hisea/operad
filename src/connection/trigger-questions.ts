/**
 * The question before a trigger's command first runs, and again when the
 * command changed (ADR 0002 D9): asked in the first bot's chat, since a project
 * has none, and answered by a person only, as every question of the server is.
 */

import { randomUUID } from "node:crypto";
import type { AgentAnswer } from "../agents/index.ts";
import { botChatInput, type Bot } from "../bots/index.ts";
import type { Chats, ServerQuestions } from "../chats/types.ts";
import { messageOf } from "../platform/support.ts";
import type { Projects } from "../projects/projects.ts";
import type { NewFact, Store } from "../store/index.ts";
import {
  allowed,
  askedBy,
  commandHash,
  readConsent,
  recordAnswer,
  recordAsk,
  triggerId,
  type TriggerSettings,
} from "../tasks/index.ts";
import { questionText } from "./project-tools.ts";
import { APPLY_CHOICE, DECLINE_CHOICE } from "./settings-tools.ts";

export interface TriggerQuestionsOptions {
  readonly store: Store;
  readonly chats: Chats;
  readonly served: () => readonly { readonly id: string; readonly projects: Projects }[];
  readonly bots: () => readonly Bot[];
  readonly home: string;
  readonly log: (message: string) => void;
  /** Called after a yes, so the command runs without waiting for the next tick. */
  readonly approved?: (() => void) | undefined;
}

export interface TriggerQuestions {
  /** Asks about every command that has no answer and no open question. */
  check(): Promise<void>;
}

/**
 * A command as the person reads it: a character that would not show, or would
 * turn the text around, is written as its number, so nothing is hidden in it.
 */
export function shownCommand(command: string): string {
  return command.replace(/(?![\n\t])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (character) => {
    const code = (character.codePointAt(0) ?? 0).toString(16).padStart(4, "0");
    return `\\u{${code}}`;
  });
}

export function openTriggerQuestions(options: TriggerQuestionsOptions): TriggerQuestions {
  const { store, chats, log } = options;
  const handler: ServerQuestions = {
    owns: (chat, question) => askedBy(store, chat, question) !== undefined,
    answer: (chat: string, question: string, answer: AgentAnswer, end: NewFact) => {
      const id = askedBy(store, chat, question);
      if (id === undefined) return false;
      return recordAnswer(store, id, question, answer.skipped !== true && answer.choices?.[0] === APPLY_CHOICE, end);
    },
    settle: () => options.approved?.(),
  };
  chats.addServerQuestions(handler);

  async function ask(project: string, path: string, name: string, trigger: TriggerSettings): Promise<void> {
    const id = triggerId(project, name);
    const hash = commandHash(path, trigger.run);
    const consent = readConsent(store, id);
    if (allowed(consent, hash) !== "unanswered") return;
    const bot = options.bots()[0];
    if (bot === undefined) return;
    const chat = `bot-${bot.id}`;
    const open = (await chats.openQuestions(chat)).get(chat) ?? [];
    const waiting = consent.asks.some((item) => item.hash === hash && open.some((pending) => pending.id === item.question));
    if (waiting) return;
    if ((await chats.get(chat)) === undefined) chats.open({ id: chat, ...botChatInput(bot, options.home, options.bots()) });
    const question = `trigger-${randomUUID().slice(0, 8)}`;
    recordAsk(store, id, { question, chat, hash });
    const title = `Run this command by itself for the trigger "${name}" of the project ${project}? It runs on this computer, ${trigger.everyMinutes === 1 ? "every minute" : `every ${trigger.everyMinutes} minutes`}.`;
    const details = [
      { label: "Command", value: shownCommand(trigger.run) },
      { label: "Folder", value: shownCommand(path) },
    ];
    await chats.ask(chat, {
      id: question,
      prompt: questionText(title, details),
      details,
      choices: [{ label: APPLY_CHOICE }, { label: DECLINE_CHOICE }],
      multiple: false,
      freeText: false,
    });
  }

  let checking: Promise<void> | undefined;
  async function checkAll(): Promise<void> {
    for (const served of options.served()) {
      for (const [name, trigger] of Object.entries(served.projects.settings().triggers ?? {})) {
        if (trigger.off === true) continue;
        try {
          await ask(served.id, served.projects.projectPath, name, trigger);
        } catch (error) {
          log(`asking about the trigger ${served.id}/${name} failed: ${messageOf(error)}`);
        }
      }
    }
  }

  return {
    check() {
      checking ??= checkAll().finally(() => {
        checking = undefined;
      });
      return checking;
    },
  };
}
