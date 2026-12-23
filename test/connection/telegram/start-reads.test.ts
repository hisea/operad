/**
 * A start of Telegram looks for the messages from Telegram that no reply
 * answers. It reads the end of each chat, not the chats whole.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { messageFactPayload } from "../../../src/chats/persistence.ts";
import { CHAT_OBJECT_TYPE, MESSAGE_FACT } from "../../../src/chats/types.ts";
import { openChats, type NewFact, type Store } from "../../../src/index.ts";
import { cleanupTempRoots } from "../../support.ts";
import { createTelegramWorld, FakeApi, openTelegramChats, telegramSource, type TelegramTestWorld } from "./support.ts";

afterAll(cleanupTempRoots);

function message(chat: string, at: number, replyTo?: readonly string[]): NewFact {
  const base = { id: `${chat}-m${at}`, text: `message ${at}`, attachments: [] };
  return {
    kind: MESSAGE_FACT,
    cause: "test:message",
    object: { type: CHAT_OBJECT_TYPE, id: chat },
    payload: messageFactPayload(
      replyTo === undefined
        ? { ...base, role: "person", sender: { type: "person", telegram: { chat: 42 } } }
        : { ...base, role: "agent", replyTo },
    ),
  };
}

/** A chat with this many messages, each answered. */
function answeredChat(w: TelegramTestWorld, id: string, pairs: number): void {
  w.chats.open({ id, agent: "fake", folder: w.root });
  for (let at = 0; at < pairs; at += 1) w.store.append([message(id, 2 * at), message(id, 2 * at + 1, [`${id}-m${2 * at}`])]);
}

/** Starts Telegram and waits until it asks for updates: what a start does before that is done. */
async function started(w: TelegramTestWorld, chats: TelegramTestWorld["chats"], atFirstPoll: () => void): Promise<void> {
  let polled = (): void => undefined;
  const first = new Promise<void>((resolve) => (polled = resolve));
  const api = new FakeApi();
  api.getUpdates = (request) => {
    atFirstPoll();
    polled();
    return new Promise((_resolve, reject) => request.signal?.addEventListener("abort", () => reject(new Error("stopped"))));
  };
  const source = telegramSource({ store: w.store, chats, home: w.home }, api);
  const running = source.start();
  await first;
  await running.stop();
}

describe("a start of Telegram", () => {
  test("reads no more of the chats when their history is longer", async () => {
    const reads = async (pairs: number): Promise<number> => {
      const w = await createTelegramWorld();
      for (const id of ["one", "two", "three"]) answeredChat(w, id, pairs);
      let read = 0;
      const counting: Store = Object.assign(Object.create(w.store) as Store, {
        readSync: (options: Parameters<Store["readSync"]>[0]) => {
          const facts = w.store.readSync(options);
          read += facts.length;
          return facts;
        },
        read: async function* (options: Parameters<Store["read"]>[0]) {
          for await (const fact of w.store.read(options)) {
            read += 1;
            yield fact;
          }
        },
      });
      const chats = openChats({ store: counting, adapters: [] });
      await chats.unanswered("one");
      let atPoll = 0;
      const before = read;
      await started(w, chats, () => (atPoll = read - before));
      w.close();
      return atPoll;
    };
    const few = await reads(10);
    expect(few).toBeGreaterThan(0);
    expect(await reads(100)).toBe(few);
  });

  test("answers the chats that have a message from Telegram left, also one that came while a reply was written", async () => {
    const w = await createTelegramWorld();
    answeredChat(w, "answered", 6);
    answeredChat(w, "left", 6);
    w.store.append([message("left", 100)]);
    // Stored while the reply to the one before it was written, so it stands before that reply.
    answeredChat(w, "during", 6);
    w.store.append([message("during", 100), message("during", 101), message("during", 102, ["during-m100"])]);
    const { chats } = openTelegramChats(w.store, w.home);
    const run: string[] = [];
    chats.run = (id) => {
      run.push(id);
      return Promise.resolve();
    };
    await started(w, chats, () => undefined);
    expect(run.sort()).toEqual(["during", "left"]);
    w.close();
  });
});
