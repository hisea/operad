/** What a bot is told while its reply runs. */

import { afterAll, expect, test } from "bun:test";
import { tellBot } from "../../src/connection/bot-feed.ts";
import { cleanupTempRoots, waitUntil } from "../support.ts";
import { fixture } from "./support.ts";
import { join } from "node:path";

afterAll(cleanupTempRoots);

test("what a bot is told while it replies is stored before its agent takes it", async () => {
  const f = await fixture();
  f.chats.open({ id: "bot-ada", agent: "fake", folder: f.root });
  const log = (line: string): void => void f.logged.push(line);
  await tellBot(f.chats, "ada", "the first note", log, "a test");
  await waitUntil(() => f.adapter.sessions.length === 1);
  const session = f.adapter.lastSession;
  if (session === undefined) throw new Error("no session");
  const asked = Promise.withResolvers<(taken: boolean) => void>();
  session.sendMessage = () =>
    new Promise<boolean>((resolve) => {
      asked.resolve(resolve);
    });
  // It returns while the agent has not answered, and the message is in the chat.
  await tellBot(f.chats, "ada", "the second note", log, "a test");
  const texts = ((await f.chats.get("bot-ada"))?.messages ?? []).map((message) => message.text);
  expect(texts).toEqual(["the first note", "the second note"]);
  (await asked.promise)(false);
  session.end("done");
  await waitUntil(() => f.adapter.sessions.length === 2);
  expect(f.adapter.lastSession?.request.prompt).toContain("the second note");
  f.adapter.lastSession?.end("done");
  await f.chats.run("bot-ada");
  await f.stop();
});
