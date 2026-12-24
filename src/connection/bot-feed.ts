/**
 * What happens to the tasks a bot opened reaches its chat: the same events a
 * lead's session is told of (`events.ts`), written into the bot's chat as
 * messages from the server, which wake the bot. The bot's session id is the
 * same in every session, so a task it opened in an earlier one still tells.
 */

import type { Chats } from "../chats/index.ts";
import { messageOf } from "../platform/support.ts";
import type { NewFact, Store } from "../store/index.ts";
import { TASK_OBJECT_TYPE } from "../tasks/persistence.ts";
import type { Tasks } from "../tasks/types.ts";
import { botOfSession, botSessionId, chatOfOpener, sessionOfOpener } from "./bot-session.ts";
import { openFeed, type ChannelNotification, type Feed } from "./events.ts";
import type { SessionGrant } from "./tokens.ts";
import type { ServedProject } from "./tools.ts";

export interface BotFeedsOptions {
  readonly store: Store;
  readonly chats: Chats;
  /** The projects now; read at each event, so a project added later is seen. */
  readonly served: readonly ServedProject[];
  /** The home's tasks, where the bots' own tasks are. */
  readonly tasks?: Tasks | undefined;
  readonly log: (message: string) => void;
}

export interface BotFeeds {
  close(): void;
}

/**
 * Tells a bot something as a message from the server: stored in its chat, then
 * handed to its running session, or else answered by a new reply. `about` names what it is
 * for in the log.
 */
export async function tellBot(
  chats: Chats,
  bot: string,
  content: string,
  log: (message: string) => void,
  about: string,
  chat: string = `bot-${bot}`,
  also: { readonly appended?: string | undefined; readonly alongside?: readonly NewFact[] | undefined } = {},
): Promise<void> {
  if ((await chats.get(chat)) === undefined) {
    log(`bot ${bot}: its chat is gone, so it is not told of ${about}`);
    return;
  }
  const sender = { type: "server" } as const;
  // Stored before a running reply is given it: what told of it is not told again.
  await chats.post(chat, { text: content }, { sender, toRunning: true, ...also });
  void chats.run(chat).catch((error: unknown) => {
    log(`bot ${bot}: the reply to ${about} failed: ${messageOf(error)}`);
  });
}

/** Opens a feed for each bot that has opened a task, now and as one opens its first. */
export function openBotFeeds(options: BotFeedsOptions): BotFeeds {
  const { store, chats, log } = options;
  const feeds = new Map<string, Feed>();
  let closed = false;
  /** Messages go in order, one after another. */
  let sending: Promise<void> = Promise.resolve();

  // The task is told in the chat that opened it: the chat a bot's session belongs to.
  const deliver = (bot: string, session: string, notification: ChannelNotification): Promise<void> =>
    tellBot(chats, bot, notification.content, log, `task ${notification.meta.id}`, chatOfOpener({ type: "session", id: session }, bot));

  const open = (session: string): void => {
    const bot = botOfSession(session);
    if (closed || bot === undefined || feeds.has(session)) return;
    const grant: SessionGrant = { session, projects: [], createdAt: 0, bot };
    feeds.set(
      session,
      openFeed({
        store,
        chats,
        served: options.served,
        tasks: options.tasks,
        grant: () => grant,
        revoked: () => undefined,
        send: (notification) => {
          sending = sending
            .then(() => deliver(bot, session, notification))
            .catch((error: unknown) => {
              log(`bot ${bot}: telling it of task ${notification.meta.id} failed: ${messageOf(error)}`);
            });
        },
        log,
      }),
    );
  };

  /** The session of a bot that opened this task, one per chat. */
  const sessionOpening = (id: string): string | undefined => {
    const own = options.tasks?.get(id);
    if (own !== undefined && own.owner.type === "bot") {
      return sessionOfOpener(own.opener, own.owner.id) ?? botSessionId(own.owner.id);
    }
    for (const project of options.served) {
      const task = project.projects.tasks.get(id);
      if (task === undefined) continue;
      return task.opener.type === "session" && botOfSession(task.opener.id) !== undefined ? task.opener.id : undefined;
    }
    return undefined;
  };

  for (const project of options.served) {
    for (const task of project.projects.tasks.list({ owner: { type: "project", id: project.id } })) {
      if (task.opener.type === "session") open(task.opener.id);
    }
  }
  for (const task of options.tasks?.list() ?? []) {
    if (task.owner.type === "bot") open(sessionOfOpener(task.opener, task.owner.id) ?? botSessionId(task.owner.id));
  }
  const stop = store.watch((fact) => {
    if (fact.object?.type !== TASK_OBJECT_TYPE) return;
    const session = sessionOpening(fact.object.id);
    if (session !== undefined) open(session);
  });

  return {
    close() {
      if (closed) return;
      closed = true;
      stop();
      for (const feed of feeds.values()) feed.close();
      feeds.clear();
    },
  };
}
