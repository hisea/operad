/**
 * A second guard for the bots' memory and skills (ADR 0001 D6). The access
 * profile stops an agent's write where its agent can be made to (see
 * `docs/bots-protected-files.md`); this watches the files themselves. Bots
 * share the folder they work in, so a round of one bot can reach every bot's
 * memory: when a round of a bot ends and a file of any bot's memory or skills,
 * its own or another's, differs from what was accepted, one line in the chat of
 * that round says which. Nothing is changed back. "Accepted" is the state when
 * the server first saw the bot's chat speak (for a bot made later, when the
 * round first saw it), and after each proposal the person accepted. A change
 * is told once, in the first round that ends after it. The person's profile,
 * `<home>/profile.md`, is shared by every bot and read-only to them (ADR 0002
 * D12): it is watched the same way, and no proposal accepts a change to it.
 */

import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import {
  botOfChat,
  botOfApartChat,
  botProtectedFolders,
  getBot,
  linkedProtectedTargetsOf,
  listBots,
  memoryDirectory,
  sharedProfilePath,
  skillsDirectory,
  type Bot,
  type BotProposal,
} from "../bots/index.ts";
import { MESSAGE_FACT, type Chats } from "../chats/index.ts";
import { isRecord, messageOf } from "../platform/support.ts";
import type { Store } from "../store/index.ts";
import { TASK_OBJECT_TYPE } from "../tasks/persistence.ts";
import { chatOfStoredTask } from "./bot-session.ts";

/** Most files one fingerprint reads: a folder with more is not followed further. */
const MOST_FILES = 5000;

/** The folders whose files a bot's round is watched through: its protected folders and where its linked protected folders lead. */
function watchedFoldersOf(bot: Bot): readonly string[] {
  return [...new Set([...botProtectedFolders(bot), ...linkedProtectedTargetsOf(bot)].map((folder) => resolve(folder)))];
}

/** Every file under the watched folders, by absolute path, with the hash of its text. Links are not followed. */
export function fingerprintOf(bot: Bot): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  const visit = (directory: string): void => {
    let names: string[];
    try {
      if (lstatSync(directory).isSymbolicLink()) {
        found.set(directory, "link");
        return;
      }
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
        else if (info.isFile()) found.set(path, createHash("sha256").update(readFileSync(path)).digest("hex"));
        else if (info.isSymbolicLink()) found.set(path, "link");
      } catch {
        // A file that vanished while it was read is a change the next round says.
      }
    }
  };
  for (const folder of watchedFoldersOf(bot)) visit(folder);
  return found;
}

/** The paths that were added, removed or changed. */
export function differing(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): readonly string[] {
  const paths = new Set([...before.keys(), ...after.keys()]);
  return [...paths].filter((path) => before.get(path) !== after.get(path)).sort();
}

/** A changed file as the chat names it: inside the folder the round's bot works in, relative to it; else whole. */
export function shownPath(folder: string, path: string): string {
  const inside = relative(resolve(folder), path);
  return inside !== "" && !inside.startsWith("..") && !isAbsolute(inside) ? inside : path;
}

/** The line a round that changed files adds to the chat. */
export function changedLine(paths: readonly string[], task?: string | undefined): string {
  return `Changed without a proposal: ${paths.join(", ")}${task === undefined ? "" : ` (task ${task})`}.`;
}

/** The files of a proposal, by absolute path in the bot's own folder. */
function pathsOf(bot: Bot, proposal: BotProposal): readonly string[] {
  const root =
    proposal.kind === "memory"
      ? memoryDirectory(bot.ownFolder)
      : join(skillsDirectory(bot.ownFolder), proposal.skill ?? "");
  return proposal.changes.map((change) => resolve(root, change.path));
}

export interface BotFileGuard {
  /** A proposal was applied: its files, and only those, are as the person accepted them now. */
  accept(bot: string, proposal: BotProposal): void;
  /** A bot wrote these files of its own memory directly, as the person said: they are as accepted now. */
  acceptFiles(bot: string, paths: readonly string[]): void;
  close(): void;
}

export interface BotFileGuardOptions {
  readonly store: Store;
  /** The operad home, whose shared profile is watched too; without it only the bots' own folders are. */
  readonly home?: string | undefined;
  readonly chats: Chats;
  readonly log: (message: string) => void;
}

/** The bot that owns a task, found from the stored task, when the chat is a task's. */
function botOfTask(store: Store, chat: string): string | undefined {
  const data = store.get(TASK_OBJECT_TYPE, chat)?.data;
  return data !== undefined && data["ownerType"] === "bot" && typeof data["ownerId"] === "string"
    ? data["ownerId"]
    : undefined;
}

/** What a round's bot accepted of one bot's files: where they are (a folder that moves is seen anew) and their state. */
interface Seen {
  readonly places: string;
  readonly files: Map<string, string>;
}

const placesOf = (bot: Bot): string => watchedFoldersOf(bot).join("\u0000");

/** The key the shared profile is kept under beside the bots: no bot's name holds a NUL. */
const PROFILE_KEY = "\u0000profile";

/** The shared profile's state: its path with the hash of its text, or nothing when it is missing. */
function profileFingerprint(home: string): ReadonlyMap<string, string> {
  const path = sharedProfilePath(home);
  try {
    const info = lstatSync(path);
    if (info.isSymbolicLink()) return new Map([[path, "link"]]);
    if (info.isFile()) return new Map([[path, createHash("sha256").update(readFileSync(path)).digest("hex")]]);
  } catch {
    // A missing profile is a state too.
  }
  return new Map();
}

/** Watches the chats of the bots and of the tasks they own: the first message of a chat takes the state as accepted, the end of a reply checks every bot's files. */
export function openBotFileGuard(options: BotFileGuardOptions): BotFileGuard {
  const { store, chats, log, home } = options;
  // By the bot whose rounds are checked, then by the bot whose files they are.
  const accepted = new Map<string, Map<string, Seen>>();
  const botNamed = (id: string): Bot | undefined => {
    try {
      return getBot(store, id);
    } catch {
      return undefined;
    }
  };
  /** Takes these files of a bot as accepted, in what every round's bot has seen of it. */
  const acceptEverywhere = (owner: Bot, paths: readonly string[], now: ReadonlyMap<string, string>): void => {
    const places = placesOf(owner);
    for (const seen of accepted.values()) {
      const files = seen.get(owner.id);
      if (files === undefined || files.places !== places) continue;
      for (const path of paths) {
        const state = now.get(path);
        if (state === undefined) files.files.delete(path);
        else files.files.set(path, state);
      }
    }
  };
  const stop = store.watch((fact) => {
    if (fact.kind !== MESSAGE_FACT || fact.object?.type !== "chat") return;
    const apart = botOfApartChat(fact.object.id);
    const task = botOfChat(fact.object.id) === undefined && apart === undefined;
    const id = botOfChat(fact.object.id) ?? apart ?? botOfTask(store, fact.object.id);
    if (id === undefined) return;
    const bot = botNamed(id);
    if (bot === undefined) return;
    try {
      const first = !accepted.has(id);
      const mine = accepted.get(id) ?? new Map<string, Seen>();
      accepted.set(id, mine);
      const role = isRecord(fact.payload) ? fact.payload["role"] : undefined;
      const check = !first && role === "agent";
      if (!first && !check) return;
      const bots = listBots(store);
      const changed = new Set<string>();
      for (const owner of bots) {
        const now = fingerprintOf(owner);
        const places = placesOf(owner);
        const before = mine.get(owner.id);
        // A bot first seen, or whose folders moved, is taken as it is.
        if (before === undefined || before.places !== places || !check) {
          mine.set(owner.id, { places, files: new Map(now) });
          continue;
        }
        const paths = differing(before.files, now);
        if (paths.length === 0) continue;
        for (const path of paths) changed.add(path);
        acceptEverywhere(owner, paths, now);
      }
      if (home !== undefined) {
        const now = profileFingerprint(home);
        const places = sharedProfilePath(home);
        const before = mine.get(PROFILE_KEY);
        if (before === undefined || before.places !== places || !check) {
          mine.set(PROFILE_KEY, { places, files: new Map(now) });
        } else {
          const paths = differing(before.files, now);
          for (const path of paths) changed.add(path);
          // Told once: what it is now is what every round's bot has seen.
          for (const seen of accepted.values()) {
            const files = seen.get(PROFILE_KEY);
            if (files !== undefined && files.places === places) seen.set(PROFILE_KEY, { places, files: new Map(now) });
          }
        }
      }
      const present = new Set([...bots.map((owner) => owner.id), PROFILE_KEY]);
      for (const owner of [...mine.keys()]) if (!present.has(owner)) mine.delete(owner);
      if (changed.size === 0) return;
      const shown = [...changed].sort().map((path) => shownPath(bot.folder, path));
      // The person reads the chat of the round: the bot's chat that ran it, the bot's own chat for a review or Dreaming (no app
      // lists the chat of one), or the chat of the bot that owns the task.
      const where = task ? chatOfStoredTask(store, fact.object.id, id) : apart === undefined ? fact.object.id : `bot-${id}`;
      chats.note(where, changedLine(shown, task ? fact.object.id : undefined));
    } catch (error) {
      log(`bot ${id}: looking at the bots' memory and skills failed: ${messageOf(error)}`);
    }
  });
  return {
    accept(bot, proposal) {
      const found = botNamed(bot);
      // Before any chat has spoken nothing is accepted yet: its first message takes the state as it is.
      if (found === undefined) return;
      acceptEverywhere(found, pathsOf(found, proposal), fingerprintOf(found));
    },
    acceptFiles(bot, paths) {
      const found = botNamed(bot);
      if (found === undefined) return;
      const root = memoryDirectory(found.ownFolder);
      acceptEverywhere(found, paths.map((path) => resolve(root, path)), fingerprintOf(found));
    },
    close: stop,
  };
}
