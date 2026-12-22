/**
 * Where the index reads from: a bot's memory directory, the shared knowledge
 * base (the wiki), and a chat's messages as a document with numbered lines.
 * Chat facts are read by their recorded kind so the search module does not
 * depend on the module that writes chats.
 */

import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { isRecord } from "../../platform/support.ts";
import { OBJECT_PUT_FACT, type Fact, type Store } from "../../store/index.ts";
import { botsFolder, oldBotsFolder } from "../bots.ts";

/** The directory a bot's memory lives in, under its own folder (`Bot.ownFolder`). */
export function botMemoryDirectory(ownFolder: string): string {
  return join(ownFolder, "memory");
}

function directoryExists(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function insideFolder(folder: string, path: string): boolean {
  try {
    const inside = relative(realpathSync(folder), realpathSync(path));
    return inside !== "" && !inside.startsWith("..") && !isAbsolute(inside);
  } catch {
    return false;
  }
}

/**
 * The folders that hold bots: `home/bots` and the `home/bot` of the earlier
 * operad, which stays on disks and is still read.
 */
function botRoots(home: string): readonly string[] {
  return [botsFolder(home), oldBotsFolder(home)];
}

/** One key for a folder, so two names for one folder count once. */
function folderKey(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/**
 * Every existing bot memory directory: `home/bots/<name>/memory`, the old
 * `home/bot/<name>/memory` layout and the memory of each bot's own folder
 * (`Bot.ownFolder`) given by the caller.
 */
export function botMemoryDirectories(
  home: string,
  botFolders: readonly string[] = [],
): readonly string[] {
  const found = new Map<string, string>();
  const add = (path: string): void => {
    const key = folderKey(path);
    if (!found.has(key)) found.set(key, resolve(path));
  };
  // The callers' folders first: of two names for one folder, the bot's own stays.
  for (const folder of botFolders) {
    const memory = botMemoryDirectory(folder);
    // A memory folder that is a link leading out of the bot's own folder is not the bot's own.
    if (directoryExists(memory) && insideFolder(folder, memory)) add(memory);
  }
  for (const root of botRoots(home)) {
    if (!directoryExists(root)) continue;
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const memory = join(root, entry.name, "memory");
      if (directoryExists(memory) && insideFolder(join(root, entry.name), memory)) add(memory);
    }
    // Only in the old root is `<root>/memory` a memory folder; under `bots` it is the bot named "memory".
    const oldDefault = join(root, "memory");
    if (root === oldBotsFolder(home) && directoryExists(oldDefault)) add(oldDefault);
  }
  return [...found.values()].sort();
}

/** The bots' own folders under the bot roots and those a caller knows (not the shared folder they work in). */
export function botWorkingDirectories(
  home: string,
  botFolders: readonly string[] = [],
): readonly string[] {
  const found = new Map<string, string>();
  const add = (path: string): void => {
    const key = folderKey(path);
    if (!found.has(key)) found.set(key, resolve(path));
  };
  for (const root of botRoots(home)) {
    if (!directoryExists(root)) continue;
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      add(join(root, entry.name));
    }
  }
  for (const folder of botFolders) add(folder);
  return [...found.values()].sort();
}

/** Every Markdown file under a directory, hidden directories left out but those named in `hiddenKept` at its top. */
export function markdownFiles(directory: string, hiddenKept: readonly string[] = []): readonly string[] {
  if (!directoryExists(directory)) return [];
  const found: string[] = [];
  const visit = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const kept = current === directory && entry.isDirectory() && hiddenKept.includes(entry.name);
      if ((entry.name.startsWith(".") && !kept) || entry.name === "node_modules") continue;
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        visit(path);
        continue;
      }
      if (entry.isFile() && /\.(?:md|markdown)$/iu.test(entry.name)) found.push(path);
    }
  };
  visit(directory);
  return found.sort();
}

/** A chat message as the index reads it. */
export interface IndexedChatMessage {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly text: string;
}

const MESSAGE_FACT = "chat.message";
const MESSAGE_CHANGE_FACT = "chat.message_change";

function messageOfPayload(payload: unknown): IndexedChatMessage | undefined {
  if (!isRecord(payload)) return undefined;
  if (typeof payload["id"] !== "string" || typeof payload["text"] !== "string") return undefined;
  // The chats module writes `person` and `agent`; a note is a line of the server, not something said.
  const written = payload["role"];
  const role = written === "user" || written === "person" ? "user" : written === "assistant" || written === "agent" ? "assistant" : undefined;
  if (role === undefined) return undefined;
  // A message of a stretch that is not remembered stays out of the index (ADR 0038 D10).
  if (payload["private"] === true) return undefined;
  // A hidden message is not the person's.
  if (payload["hidden"] === true) return undefined;
  return { id: payload["id"], role, text: payload["text"] };
}

function messagesOfChatData(data: Readonly<Record<string, unknown>>): readonly IndexedChatMessage[] {
  const messages = data["messages"];
  if (!Array.isArray(messages)) return [];
  const found: IndexedChatMessage[] = [];
  for (const item of messages) {
    const message = messageOfPayload(item);
    if (message !== undefined) found.push(message);
  }
  return found;
}

/**
 * A chat's messages with the latest text and the withdrawn ones left out. It
 * reads the chat.message and chat.message_change facts of the chat object.
 */
export async function chatMessages(
  store: Store,
  chat: string,
): Promise<readonly IndexedChatMessage[]> {
  const facts: Fact[] = [];
  for await (const fact of store.read({ object: { type: "chat", id: chat } })) facts.push(fact);
  return messagesOfFacts(chat, facts, () => store.get("chat", chat)?.data);
}

/** A chat's messages as they were at one position of the log, read at once. */
export function chatMessagesAt(store: Store, chat: string, seq: number): readonly IndexedChatMessage[] {
  const facts = store.readSync({ object: { type: "chat", id: chat } }).filter((fact) => fact.seq <= seq);
  return messagesOfFacts(chat, facts, () => {
    // The chat's data as it was then: what the last write of it up to there put.
    const put = facts.findLast((fact) => fact.kind === OBJECT_PUT_FACT)?.payload;
    return isRecord(put) && isRecord(put["data"]) ? put["data"] : undefined;
  });
}

function messagesOfFacts(
  chat: string,
  facts: readonly Fact[],
  chatData: () => Readonly<Record<string, unknown>> | undefined,
): readonly IndexedChatMessage[] {
  const order: string[] = [];
  const messages = new Map<string, IndexedChatMessage>();
  const changes = new Map<string, { readonly text?: string; readonly withdrawn?: true }>();
  let sawFact = false;
  for (const fact of facts) {
    if (fact.kind === MESSAGE_FACT) {
      sawFact = true;
      const message = messageOfPayload(fact.payload);
      if (message === undefined) continue;
      if (!messages.has(message.id)) order.push(message.id);
      messages.set(message.id, message);
      continue;
    }
    if (fact.kind !== MESSAGE_CHANGE_FACT) continue;
    sawFact = true;
    const payload = fact.payload;
    if (!isRecord(payload)) continue;
    const idValue = payload["id"];
    if (typeof idValue !== "string") continue;
    const id = idValue;
    const before = changes.get(id) ?? {};
    if (payload["kind"] === "withdraw") changes.set(id, { ...before, withdrawn: true });
    else if (payload["kind"] === "text" && typeof payload["text"] === "string") {
      changes.set(id, { ...before, text: payload["text"] });
    }
  }

  const found: IndexedChatMessage[] = [];
  for (const id of order) {
    const message = messages.get(id);
    if (message === undefined) continue;
    const change = changes.get(id);
    if (change?.withdrawn === true) continue;
    found.push(change?.text === undefined ? message : { ...message, text: change.text });
  }
  if (!sawFact) {
    const data = chatData();
    if (data !== undefined) return messagesOfChatData(data);
  }
  return found;
}

/**
 * A chat as lines a reader can cite: one heading, then one block per message.
 * The line numbers stay stable as messages are appended, so a hit's range keeps
 * meaning the same message.
 */
export function chatDocument(chat: string, title: string, messages: readonly IndexedChatMessage[]): string {
  const lines = [`# ${title.length > 0 ? title : chat}`, `chat ${chat}`, ""];
  for (const message of messages) {
    lines.push(`${message.role === "user" ? "person" : "assistant"}:`);
    for (const line of message.text.split(/\r?\n/u)) lines.push(line);
    lines.push("");
  }
  return lines.join("\n");
}

/**
 * The message a line of a chat's document belongs to, or undefined for the
 * heading. It walks the layout `chatDocument` writes: a heading of three
 * lines, then per message a speaker line, its text and one blank line.
 */
export function messageAtLine(messages: readonly IndexedChatMessage[], line: number): string | undefined {
  let at = 4;
  for (const message of messages) {
    const end = at + 1 + message.text.split(/\r?\n/u).length;
    if (line >= at && line <= end) return message.id;
    at = end + 1;
  }
  return undefined;
}

/** A chat's title, as its stored object states it. */
export function chatTitle(id: string, data: Readonly<Record<string, unknown>>): string {
  const title = data["title"];
  return typeof title === "string" && title.length > 0 ? title : id;
}

/**
 * The owner a bot search compares for a chat. A chat of a bot (`bot-<id>`, a
 * chat beside it, or a task the bot owns: `bot` names it) belongs to that bot's
 * own folder, since every bot works in the one shared folder; `ownFolders` maps
 * a bot's id to it. Any other chat belongs to its folder (`cwd` in an older
 * record), path-resolved.
 */
export function chatOwner(
  data: Readonly<Record<string, unknown>>,
  bot?: string | undefined,
  ownFolders: ReadonlyMap<string, string> = new Map(),
): string | undefined {
  const own = bot === undefined ? undefined : ownFolders.get(bot);
  if (own !== undefined) return resolve(own);
  const folder = data["folder"] ?? data["cwd"];
  return typeof folder === "string" && folder.length > 0 ? resolve(folder) : undefined;
}

/** The path a file document is shown under: relative to its root. */
export function documentPath(file: string, root: string): string {
  return relative(root, file).split("\\").join("/");
}

/** A file's directory inside its root, empty at the root. */
export function documentDirectory(file: string, root: string): string {
  const rel = documentPath(file, root);
  const directory = dirname(rel);
  return directory === "." ? "" : directory.split("\\").join("/");
}

/** A file's name, as an about lookup and a title use it. */
export function fileName(file: string): string {
  return basename(file);
}
