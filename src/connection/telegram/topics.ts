/**
 * Telegram's side of a topic a person makes or renames in an app (ADR 0002
 * D13). When a bot's own chat is bound to a Telegram chat and the token's bot
 * has topics turned on in private chats (`has_topics_enabled`, Bot API 9.4),
 * a topic made in an app is made there too and bound to the app's chat, so
 * messages and replies go both ways as for a topic made in Telegram; renaming
 * renames it there. With no bound chat or topics off the topic is the app's
 * only, and nothing is said. The Bot API cannot close a private chat's topic:
 * closing stays in the app.
 */

import { botOfChat } from "../../bots/index.ts";
import { messageOf } from "../../platform/support.ts";
import type { BotApi } from "./api.ts";
import { bindTopic, readBindings, targetKey, telegramChatsForBot, topicOfChatId, type TelegramTarget } from "./bindings.ts";
import { writeTopicName } from "./state.ts";

/** The longest name Telegram takes for a topic. */
export const TOPIC_NAME_MAX = 128;

export interface TelegramTopicsOptions {
  readonly api: BotApi;
  readonly home: string;
  readonly clock: () => number;
  readonly log: (line: string) => void;
}

/** A topic's name as Telegram takes it: one line, at most 128 characters. */
function topicName(name: string): string {
  return [...name.replace(/\s+/g, " ").trim()].slice(0, TOPIC_NAME_MAX).join("");
}

export interface TelegramTopics {
  create(botId: string, name: string): Promise<TelegramTarget | undefined>;
  rename(chatId: string, name: string): Promise<void>;
}

export function telegramTopics(options: TelegramTopicsOptions): TelegramTopics {
  return {
    async create(botId, name) {
      const chatId = telegramChatsForBot(options.home, botId)[0];
      if (chatId === undefined) return undefined;
      const me = await options.api.getMe();
      if (me.hasTopicsEnabled !== true) return undefined;
      const shown = topicName(name);
      const threadId = await options.api.createForumTopic({ chatId, name: shown });
      const target = { chatId, threadId };
      bindTopic(options.home, target, botId);
      writeTopicName(options.home, chatId, threadId, shown, options.clock());
      return target;
    },
    async rename(chatId, name) {
      const topic = topicOfChatId(chatId);
      const bot = botOfChat(chatId);
      if (topic?.threadId === undefined || bot === undefined || readBindings(options.home)[targetKey(topic)] !== bot) return;
      const shown = topicName(name);
      try {
        await options.api.editForumTopic({ chatId: topic.chatId, threadId: topic.threadId, name: shown });
      } catch (error) {
        options.log(`the topic ${topic.threadId} of Telegram chat ${topic.chatId} was not renamed: ${messageOf(error)}`);
        return;
      }
      writeTopicName(options.home, topic.chatId, topic.threadId, shown, options.clock());
    },
  };
}
