/** A fake Telegram Bot API and small helpers for the Telegram tests. */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AgentSessions,
  openBots,
  openChats,
  openStore,
  openTasks,
  type Bots,
  type Chats,
  type Store,
  type Tasks,
} from "../../../src/index.ts";
import type {
  AnswerCallbackRequest,
  BotApi,
  CreateForumTopicRequest,
  EditForumTopicRequest,
  TelegramBotInfo,
  BotCommand,
  DeleteMessageRequest,
  DownloadFileRequest,
  EditMessageRequest,
  GetFileRequest,
  GetUpdatesRequest,
  SendChatActionRequest,
  SendFileRequest,
  SendMessageRequest,
  SetMessageReactionRequest,
  SetMyCommandsRequest,
  TelegramFile,
  TelegramUpdate,
} from "../../../src/connection/telegram/index.ts";
import { secretsDirectory, InboxSender, TelegramSource, telegramSecretPath } from "../../../src/connection/telegram/index.ts";
import { AwaitedAdapter } from "../../fixtures/runner-world.ts";
import { tempRoot } from "../../support.ts";

/** A fake Bot API: updates, files, and every request it was given. Never the network. */
export class FakeApi implements BotApi {
  updates: readonly TelegramUpdate[] = [];
  readonly calls: GetUpdatesRequest[] = [];
  ignoreOffset = true;
  readonly files = new Map<string, { readonly path: string; readonly bytes: Uint8Array; readonly size?: number }>();
  readonly getFileCalls: GetFileRequest[] = [];
  readonly downloadCalls: DownloadFileRequest[] = [];
  beforeGetFile: ((request: GetFileRequest, count: number) => void) | undefined;
  beforeDownload: ((request: DownloadFileRequest, count: number) => void) | undefined;
  private getFileAttempts = 0;
  private downloadAttempts = 0;

  readonly sent: SendMessageRequest[] = [];
  readonly sentFiles: { readonly method: "sendPhoto" | "sendDocument"; readonly request: SendFileRequest }[] = [];
  beforeFile:
    | ((method: "sendPhoto" | "sendDocument", request: SendFileRequest, count: number) => void | Promise<void>)
    | undefined;
  private fileAttempts = 0;

  username = "test_bot";
  /** What `getMe` says of `has_topics_enabled`; undefined leaves it out, as an older Bot API does. */
  hasTopicsEnabled: boolean | undefined;
  async getMe(): Promise<TelegramBotInfo> {
    return { username: this.username, ...(this.hasTopicsEnabled === undefined ? {} : { hasTopicsEnabled: this.hasTopicsEnabled }) };
  }

  /** The topics made, in order; each gets the thread id `nextThread` had. */
  readonly createdTopics: CreateForumTopicRequest[] = [];
  readonly editedTopics: EditForumTopicRequest[] = [];
  nextThread = 500;
  /** Makes `createForumTopic` refuse, as Telegram does for a chat without topics. */
  refuseTopics = false;

  async createForumTopic(request: CreateForumTopicRequest): Promise<number> {
    if (this.refuseTopics) throw new Error("Bad Request: the chat is not a forum");
    this.createdTopics.push(request);
    this.changed();
    const thread = this.nextThread;
    this.nextThread += 1;
    return thread;
  }

  async editForumTopic(request: EditForumTopicRequest): Promise<void> {
    this.editedTopics.push(request);
    this.changed();
  }
  async getFile(request: GetFileRequest): Promise<TelegramFile> {
    this.getFileAttempts += 1;
    this.getFileCalls.push(request);
    this.beforeGetFile?.(request, this.getFileAttempts);
    const found = this.files.get(request.fileId);
    if (found === undefined) throw new Error("Telegram has no such file");
    return {
      filePath: found.path,
      ...(found.size === undefined ? {} : { fileSize: found.size }),
    };
  }
  async downloadFile(request: DownloadFileRequest): Promise<Uint8Array> {
    this.downloadAttempts += 1;
    this.downloadCalls.push(request);
    this.beforeDownload?.(request, this.downloadAttempts);
    for (const file of this.files.values()) {
      if (file.path === request.filePath) return file.bytes;
    }
    throw new Error("Telegram did not send the file");
  }

  beforeSend: ((request: SendMessageRequest, count: number) => void) | undefined;
  private attempts = 0;
  private readonly watchers: (() => void)[] = [];

  async sendMessage(request: SendMessageRequest): Promise<number> {
    this.attempts += 1;
    this.beforeSend?.(request, this.attempts);
    this.sent.push(request);
    this.changed();
    return 9_000 + this.sent.length;
  }

  async sendPhoto(request: SendFileRequest): Promise<number> {
    return this.sendFile("sendPhoto", request);
  }

  async sendDocument(request: SendFileRequest): Promise<number> {
    return this.sendFile("sendDocument", request);
  }

  private async sendFile(method: "sendPhoto" | "sendDocument", request: SendFileRequest): Promise<number> {
    this.fileAttempts += 1;
    await this.beforeFile?.(method, request, this.fileAttempts);
    this.sentFiles.push({ method, request });
    this.changed();
    return 9_000 + this.sent.length + this.sentFiles.length;
  }

  readonly reactions: SetMessageReactionRequest[] = [];
  reactionAttempts = 0;
  beforeReaction: ((request: SetMessageReactionRequest, count: number) => void) | undefined;

  async setMessageReaction(request: SetMessageReactionRequest): Promise<void> {
    this.reactionAttempts += 1;
    this.beforeReaction?.(request, this.reactionAttempts);
    this.reactions.push(request);
    this.changed();
  }

  readonly edits: EditMessageRequest[] = [];
  editAttempts = 0;
  beforeEdit: ((request: EditMessageRequest, count: number) => void) | undefined;
  readonly deleted: DeleteMessageRequest[] = [];
  readonly callbacks: AnswerCallbackRequest[] = [];

  async editMessage(request: EditMessageRequest): Promise<void> {
    this.editAttempts += 1;
    this.beforeEdit?.(request, this.editAttempts);
    this.edits.push(request);
    this.changed();
  }

  async deleteMessage(request: DeleteMessageRequest): Promise<void> {
    this.deleted.push(request);
    this.changed();
  }

  async answerCallback(request: AnswerCallbackRequest): Promise<void> {
    this.callbacks.push(request);
    this.changed();
  }

  async setMyCommands(request: SetMyCommandsRequest): Promise<void> {
    this.menus.push(request.commands);
    this.changed();
  }

  readonly menus: (readonly BotCommand[])[] = [];
  readonly chatActions: SendChatActionRequest[] = [];

  async sendChatAction(request: SendChatActionRequest): Promise<void> {
    this.chatActions.push(request);
    this.changed();
  }

  async getUpdates(request: GetUpdatesRequest): Promise<readonly TelegramUpdate[]> {
    this.calls.push(request);
    if (request.signal?.aborted === true) return [];
    if (this.ignoreOffset) return this.updates;
    return this.updates.filter((update) => update.update_id >= request.offset);
  }

  private changed(): void {
    for (const watcher of [...this.watchers]) watcher();
  }

  /** Resolves when `found` holds; looked at again after every API call. */
  async until(found: () => boolean): Promise<void> {
    if (found()) return;
    await new Promise<void>((resolve) => {
      const watcher = (): void => {
        if (!found()) return;
        this.watchers.splice(this.watchers.indexOf(watcher), 1);
        resolve();
      };
      this.watchers.push(watcher);
    });
  }
}

/** One message from a person, in a private chat unless `type` says otherwise. */
export function update(
  updateId: number,
  userId: number,
  chatId: number,
  text: string,
  type = "private",
): TelegramUpdate {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: 1_700_000_000,
      chat: { id: chatId, type },
      from: { id: userId },
      text,
    },
  };
}

/** One tap on a button of the message `messageId` in the private chat `chatId`. */
export function tap(
  updateId: number,
  userId: number,
  chatId: number,
  messageId: number,
  data: string,
): TelegramUpdate {
  return {
    update_id: updateId,
    callback_query: {
      id: `cb-${updateId}`,
      from: { id: userId },
      message: { message_id: messageId, chat: { id: chatId, type: "private" } },
      data,
    },
  };
}

/** A reply from a person to the message `replyTo`. */
export function replyUpdate(
  updateId: number,
  userId: number,
  chatId: number,
  text: string,
  replyTo: number,
): TelegramUpdate {
  const base = update(updateId, userId, chatId, text);
  if (base.message === undefined) return base;
  return { ...base, message: { ...base.message, reply_to_message: { message_id: replyTo } } };
}

export interface TelegramTestWorld {
  readonly root: string;
  readonly home: string;
  readonly store: Store;
  readonly chats: Chats;
  readonly tasks: Tasks;
  readonly bots: Bots;
  readonly adapter: AwaitedAdapter;
  close(): void;
}

/** Builds a store, chats, tasks and a bot; writes the token and optional settings. */
/** The chats of a world's store, as one server opens them. */
export function openTelegramChats(store: Store, home: string): { readonly adapter: AwaitedAdapter; readonly chats: Chats } {
  const adapter = new AwaitedAdapter("fake");
  const chats = openChats({
    store,
    adapters: [adapter],
    sessions: new AgentSessions({ settings: { agents: { fake: { sessions: 10, wallTimeSecs: 600, stallSecs: 600 } } } }),
    attachmentsDir: join(home, "attachments"),
    clock: () => 1_700_000_000_000,
  });
  return { adapter, chats };
}

/** The token file as the manual has the person write it: theirs alone to read. */
export function putTelegramToken(home: string, token: string): void {
  mkdirSync(secretsDirectory(home), { recursive: true, mode: 0o700 });
  writeFileSync(telegramSecretPath(home), JSON.stringify({ token }), { mode: 0o600 });
}

export async function createTelegramWorld(options: {
  readonly users?: readonly number[];
  readonly bot?: string;
  readonly token?: string | null;
  readonly withBot?: string | null;
} = {}): Promise<TelegramTestWorld> {
  const root = await tempRoot("telegram-test-");
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const store = openStore({ path: join(root, "store.sqlite"), clock: () => 1_700_000_000_000 });
  const botName = options.bot ?? "default";
  const bots = openBots({ store, home, clock: () => 1_700_000_000_000 });
  const createdName = options.withBot === null ? undefined : (options.withBot ?? botName);
  if (createdName !== undefined) bots.apply({ name: createdName, agent: "fake" });
  const { adapter, chats } = openTelegramChats(store, home);
  const tasks = openTasks({
    store,
    clock: () => 1_700_000_000_000,
    agents: { agents: { fake: { sessions: 10, wallTimeSecs: 600, stallSecs: 600 } } },
  });
  writeFileSync(
    join(home, "telegram.json"),
    JSON.stringify({ users: [...(options.users ?? [42])], bot: botName }),
  );
  if (options.token !== null) putTelegramToken(home, options.token ?? "test-token");
  return {
    root,
    home,
    store,
    chats,
    tasks,
    bots,
    adapter,
    close: () => store.close(),
  };
}

/** A wait between tries that passes at once. */
export const instant = async (): Promise<void> => undefined;

/** A source over a world: one allowed person, the default bot and a fixed clock; a test gives what differs. */
export function telegramSource(
  w: Pick<TelegramTestWorld, "store" | "chats" | "home">,
  api: BotApi,
  given: Partial<ConstructorParameters<typeof TelegramSource>[0]> = {},
): TelegramSource {
  return new TelegramSource({
    api,
    store: w.store,
    chats: w.chats,
    home: w.home,
    allowed: [42],
    defaultBot: "default",
    clock: () => 1_700_000_000_000,
    wait: instant,
    ...given,
  });
}

/** The inbox sent to the one allowed person, started and ready. */
export async function startInbox(
  w: TelegramTestWorld,
  api: BotApi,
  given: Partial<ConstructorParameters<typeof InboxSender>[0]> = {},
): Promise<{ readonly inbox: InboxSender; readonly stop: () => Promise<void> }> {
  const inbox = new InboxSender({
    api,
    store: w.store,
    chats: w.chats,
    tasks: w.tasks,
    home: w.home,
    targets: [42],
    clock: () => 1_700_000_000_000,
    ...given,
  });
  const handle = inbox.start();
  await handle.ready;
  return { inbox, stop: () => handle.stop() };
}
