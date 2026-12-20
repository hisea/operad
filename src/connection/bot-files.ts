/**
 * A second guard for a bot's memory and skills (ADR 0001 D6). The access
 * profile stops an agent's write where its agent can be made to (see
 * `docs/bots-protected-files.md`); this watches the files themselves. When a
 * round of a bot ends and a file of its memory or skills differs from what was
 * accepted, one line in the chat says which. Nothing is changed back.
 * "Accepted" is the state when the server first saw the bot's chat speak, and
 * after each proposal the person accepted.
 */

import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import {
  botProtectedFolders,
  getBot,
  memoryDirectory,
  skillsDirectory,
  type Bot,
  type BotProposal,
} from "../bots/index.ts";
import { MESSAGE_FACT, type Chats } from "../chats/index.ts";
import { isRecord, messageOf } from "../platform/support.ts";
import type { Store } from "../store/index.ts";
import { TASK_OBJECT_TYPE } from "../tasks/persistence.ts";
import { BOT_CHAT_PREFIX } from "./resources.ts";

/** Most files one fingerprint reads: a folder with more is not followed further. */
const MOST_FILES = 5000;

/** Every file under the bot's protected folders, by path, with the hash of its text. Links are not followed. */
export function fingerprintOf(bot: Bot): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  const visit = (directory: string): void => {
    let names: string[];
    try {
      names = readdirSync(directory);
    } catch {
      return;
    }
    for (const name of names.sort()) {
      if (found.size >= MOST_FILES) return;
      const path = join(directory, name);
      try {
        const info = lstatSync(path);
        if (info.isDirectory()) visit(path);
        else if (info.isFile()) {
          found.set(relative(bot.folder, path), createHash("sha256").update(readFileSync(path)).digest("hex"));
        } else if (info.isSymbolicLink()) found.set(relative(bot.folder, path), "link");
      } catch {
        // A file that vanished while it was read is a change the next round says.
      }
    }
  };
  for (const folder of botProtectedFolders(bot)) visit(folder);
  return found;
}

/** The paths that were added, removed or changed. */
export function differing(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): readonly string[] {
  const paths = new Set([...before.keys(), ...after.keys()]);
  return [...paths].filter((path) => before.get(path) !== after.get(path)).sort();
}

/** The line a round that changed files adds to the chat. */
export function changedLine(paths: readonly string[], task?: string | undefined): string {
  return `Changed without a proposal: ${paths.join(", ")}${task === undefined ? "" : ` (task ${task})`}.`;
}

/** The files of a proposal, by path in the bot's folder. */
function pathsOf(bot: Bot, proposal: BotProposal): readonly string[] {
  const root =
    proposal.kind === "memory"
      ? memoryDirectory(bot.folder)
      : join(skillsDirectory(bot.folder), proposal.skill ?? "");
  return proposal.changes.map((change) => relative(bot.folder, join(root, change.path)));
}

export interface BotFileGuard {
  /** A proposal was applied: its files, and only those, are as the person accepted them now. */
  accept(bot: string, proposal: BotProposal): void;
  close(): void;
}

export interface BotFileGuardOptions {
  readonly store: Store;
  readonly chats: Chats;
  readonly log: (message: string) => void;
}

function botOfChat(chat: string): string | undefined {
  return chat.startsWith(BOT_CHAT_PREFIX) && chat.length > BOT_CHAT_PREFIX.length
    ? chat.slice(BOT_CHAT_PREFIX.length)
    : undefined;
}

/** The bot that owns a task, found from the stored task, when the chat is a task's. */
function botOfTask(store: Store, chat: string): string | undefined {
  const data = store.get(TASK_OBJECT_TYPE, chat)?.data;
  return data !== undefined && data["ownerType"] === "bot" && typeof data["ownerId"] === "string"
    ? data["ownerId"]
    : undefined;
}

/** Watches the chats of the bots and of the tasks they own: the first message of a chat takes the state as accepted, the end of a reply checks it. */
export function openBotFileGuard(options: BotFileGuardOptions): BotFileGuard {
  const { store, chats, log } = options;
  const accepted = new Map<string, ReadonlyMap<string, string>>();
  const botNamed = (id: string): Bot | undefined => {
    try {
      return getBot(store, id);
    } catch {
      return undefined;
    }
  };
  const stop = store.watch((fact) => {
    if (fact.kind !== MESSAGE_FACT || fact.object?.type !== "chat") return;
    const task = botOfChat(fact.object.id) === undefined;
    const id = botOfChat(fact.object.id) ?? botOfTask(store, fact.object.id);
    if (id === undefined) return;
    const bot = botNamed(id);
    if (bot === undefined) return;
    try {
      const before = accepted.get(id);
      const now = fingerprintOf(bot);
      if (before === undefined) {
        accepted.set(id, now);
        return;
      }
      const role = isRecord(fact.payload) ? fact.payload["role"] : undefined;
      if (role !== "agent") return;
      const paths = differing(before, now);
      if (paths.length === 0) return;
      accepted.set(id, now);
      // The person reads the bot's own chat, whichever round it was.
      chats.note(`${BOT_CHAT_PREFIX}${id}`, changedLine(paths, task ? fact.object.id : undefined));
    } catch (error) {
      log(`bot ${id}: looking at its memory and skills failed: ${messageOf(error)}`);
    }
  });
  return {
    accept(bot, proposal) {
      const found = botNamed(bot);
      const before = accepted.get(bot);
      // Before the chat has spoken nothing is accepted yet: its first message takes the state as it is.
      if (found === undefined || before === undefined) return;
      const now = fingerprintOf(found);
      const next = new Map(before);
      for (const path of pathsOf(found, proposal)) {
        const state = now.get(path);
        if (state === undefined) next.delete(path);
        else next.set(path, state);
      }
      accepted.set(bot, next);
    },
    close: stop,
  };
}
