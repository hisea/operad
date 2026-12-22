/**
 * A bot's review: a session of its own reads the chats since the last review
 * and the memory, proposes through the review's tools only, and the bot's chat
 * says when it starts and ends. An automatic review waits for its time, its
 * messages and a chat that is not replying.
 */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  saveBot,
  createSessionToken,
  issueBotTools,
  listMemoryBackups,
  listProposals,
  listSessionTokens,
  openBotDreaming,
  openBotReviews,
  openProposalQuestions,
  readReviewState,
  reviewChatId,
  REVIEW_EVERY_MS,
  REVIEW_PERSON_WAITS_MS,
  REVIEW_TOOL_NAMES,
  toolsOffered,
  type Bot,
  type BotDreaming,
  type BotReviews,
  type ChatMessage,
} from "../../src/index.ts";
import { unaskedLine } from "../../src/connection/bot-apart.ts";
import { cleanupTempRoots, waitUntil } from "../support.ts";
import { call, fixture, ok, refused, type Fixture } from "./support.ts";

afterAll(cleanupTempRoots);

const NOON = new Date(2026, 11, 21, 12, 0, 0).getTime();

let open: Fixture | undefined;
afterEach(async () => {
  await open?.stop();
  open = undefined;
});

interface World extends Fixture {
  readonly ada: Bot;
  readonly reviews: BotReviews;
  readonly dreaming?: BotDreaming;
  readonly homeDir: string;
  readonly written: [string, readonly string[]][];
  readonly time: { now: number };
  readonly bots: Bot[];
}

async function world(options: { readonly autoReview?: boolean; readonly canPropose?: boolean; readonly dreaming?: boolean } = {}): Promise<World> {
  const time = { now: NOON };
  const f = await fixture({ clock: () => time.now, storeClock: () => time.now });
  open = f;
  openProposalQuestions({ store: f.store, chats: f.chats, log: (line) => f.logged.push(line), clock: () => time.now });
  const home = join(f.root, "home");
  const made = saveBot({ store: f.store, home }, { name: "ada", agent: "fake" });
  const ada: Bot = options.autoReview === true ? { ...made, autoReview: true } : made;
  const bots = [ada];
  f.chats.open({ id: "bot-ada", agent: "fake", folder: ada.folder });
  const written: [string, readonly string[]][] = [];
  let dreaming: BotDreaming | undefined;
  const reviews = openBotReviews({
    store: f.store,
    chats: f.chats,
    home,
    bots: () => bots,
    log: (line) => f.logged.push(line),
    clock: () => time.now,
    memoryWritten: (bot, paths) => written.push([bot, paths]),
    canPropose: () => options.canPropose ?? true,
    ...(options.dreaming === true ? { dreaming: (bot: string) => dreaming?.running(bot) } : {}),
  });
  if (options.dreaming === true) {
    dreaming = openBotDreaming({
      store: f.store,
      chats: f.chats,
      home,
      bots: () => bots,
      log: (line) => f.logged.push(line),
      clock: () => time.now,
      reviewing: (bot) => reviews.running(bot),
      canPropose: () => options.canPropose ?? true,
    });
  }
  return Object.assign(f, { ada, reviews, homeDir: home, written, time, bots, ...(dreaming === undefined ? {} : { dreaming }) });
}

async function say(f: World, text: string, chat = "bot-ada"): Promise<void> {
  await f.chats.post(chat, { text });
}

/** The person's messages and the bot's replies in the bot's chat: each reply ends the round. */
async function talk(f: World, count: number): Promise<void> {
  for (let at = 0; at < count; at += 1) {
    await f.chats.post("bot-ada", { text: `person ${at}` });
    const sessions = f.adapter.sessions.length;
    const running = f.chats.run("bot-ada");
    await waitUntil(() => f.adapter.sessions.length > sessions);
    f.adapter.lastSession?.text(`bot ${at}`);
    f.adapter.lastSession?.end("done");
    await running;
  }
}

const notes = async (f: World): Promise<string[]> =>
  (await f.chats.messages("bot-ada")).filter((message: ChatMessage) => message.role === "note").map((message) => message.text);

const reviewStarts = (f: World): number => f.adapter.starts.filter((start) => start.prompt.includes("You are reviewing")).length;

/** Starts a review (or waits for one started), waits for its session, lets it act, ends it and waits for the review. */
async function reviewSession(f: World, begin: () => Promise<unknown> | undefined, act: () => Promise<void> = () => Promise.resolve()): Promise<string> {
  const before = reviewStarts(f);
  const run = begin();
  if (run === undefined) throw new Error("no review started");
  await waitUntil(() => reviewStarts(f) > before);
  const session = f.adapter.lastSession;
  const prompt = session?.request.prompt ?? "";
  await act();
  session?.text("proposed what was worth keeping");
  session?.end("done");
  await run;
  return prompt;
}

describe("a review the person starts", () => {
  test("reads the chats and the memory, proposes through the review's tools in the bot's chat, and the chat says when it starts and ends", async () => {
    const f = await world();
    writeFileSync(join(f.ada.ownFolder, "memory", "index.md"), "# Memory\n\n- likes oolong\n");
    await say(f, "I moved to Lisbon");
    f.chats.open({ id: "bot-ada.topic-1", agent: "fake", folder: f.ada.folder });
    await say(f, "said in a topic", "bot-ada.topic-1");
    const token = createSessionToken(f.store, { session: "review:ada", projects: [], bot: "ada" }).token;
    const prompt = await reviewSession(f, () => f.reviews.start("ada", "person"), async () => {
      const answer = await ok(f, "propose_memory_change", { files: [{ path: "index.md", content: "# Memory\n\n- likes oolong\n- lives in Lisbon\n" }], reason: "moved" }, token);
      expect(answer.asked).toBe(true);
    });
    expect(prompt).toContain("I moved to Lisbon");
    expect(prompt).toContain("said in a topic");
    expect(prompt).toContain("- likes oolong");
    // The review's session is a chat of its own: the bot's chat has none of its words but the two lines.
    expect(await notes(f)).toEqual(["Reflection started: reading the recent chats.", "Reflection ended: 1 proposal."]);
    const proposals = listProposals(f.store, { bot: "ada" });
    expect(proposals.map((proposal) => [proposal.chat, proposal.review, proposal.state])).toEqual([["bot-ada", true, "pending"]]);
    expect((await f.chats.pending("bot-ada")).map((question) => question.id)).toEqual([proposals[0]?.id ?? ""]);
  });

  test("its round is the server's, and in a new session each time", async () => {
    const f = await world();
    await talk(f, 1);
    for (let time = 0; time < 2; time += 1) {
      await say(f, `more ${time}`);
      await reviewSession(f, () => f.reviews.start("ada", "person"));
    }
    const prompts = (await f.chats.messages(reviewChatId("ada"))).filter((message) => message.role === "person");
    expect(prompts.map((message) => [message.sender?.type, message.newSession])).toEqual([
      ["server", true],
      ["server", true],
    ]);
  });

  test("its session has no tool that writes memory, and no other tool of the bot", async () => {
    const f = await world();
    // The review's chat is given a session of its own with the review's tools; the bot's chat keeps all of its own.
    const given = issueBotTools({ store: f.store, url: () => "http://127.0.0.1:1/mcp", directory: join(f.root, "credentials") }, "ada", "review:ada");
    expect(given?.operad.tools).toEqual(REVIEW_TOOL_NAMES);
    expect(listSessionTokens(f.store).map((one) => one.session)).toContain("review:ada");
    given?.end();
    const own = issueBotTools({ store: f.store, url: () => "http://127.0.0.1:1/mcp", directory: join(f.root, "credentials") }, "ada", "bot-ada");
    expect(own?.operad.tools).toContain("write_memory");
    own?.end();
    const grant = { session: "review:ada", projects: [], bot: "ada", createdAt: 0 };
    expect(toolsOffered(grant).map((tool) => tool.name).sort()).toEqual([...REVIEW_TOOL_NAMES].sort());
    const token = createSessionToken(f.store, { session: "review:ada", projects: [], bot: "ada" }).token;
    await expect(call(f, "write_memory", { path: "index.md", op: "add", text: "- x", version: "v", said: "remember x" }, token)).rejects.toThrow('unknown tool "write_memory"');
    await expect(call(f, "open_task", { title: "t", text: "t" }, token)).rejects.toThrow('unknown tool "open_task"');
    expect(await refused(f, "propose_memory_change", { files: [] }, token)).toContain("name at least one file");
  });

  test("reads only what came since the last review, and with nothing new it ends without the model", async () => {
    const f = await world();
    await say(f, "first thing");
    await reviewSession(f, () => f.reviews.start("ada", "person"));
    await say(f, "second thing");
    const prompt = await reviewSession(f, () => f.reviews.start("ada", "person"));
    expect(prompt).toContain("second thing");
    expect(prompt).not.toContain("first thing");
    const sessions = f.adapter.sessions.length;
    await f.reviews.start("ada", "person");
    expect(f.adapter.sessions.length).toBe(sessions);
    expect((await notes(f)).at(-1)).toBe("Reflection ended: nothing to propose.");
  });

  test("reads neither a Save memory message nor one the server sent", async () => {
    const f = await world();
    await say(f, "the person's own words");
    await f.chats.post("bot-ada", { text: "save the memory word", saveMemory: true });
    await f.chats.post("bot-ada", { text: "a task the server told of" }, { sender: { type: "server" } });
    const prompt = await reviewSession(f, () => f.reviews.start("ada", "person"));
    expect(prompt).toContain("the person's own words");
    expect(prompt).not.toContain("save the memory word");
    expect(prompt).not.toContain("a task the server told of");
  });

  test("a second start while one runs starts nothing", async () => {
    const f = await world();
    await say(f, "something");
    let second: unknown = "not tried";
    await reviewSession(f, () => {
      const run = f.reviews.start("ada", "person");
      second = f.reviews.start("ada", "person");
      return run;
    });
    expect(second).toBeUndefined();
    expect(f.reviews.running("ada")).toBe(false);
  });

  test("removes the lines whose day has passed first, with a backup, and tells the check after a round", async () => {
    const f = await world();
    const index = join(f.ada.ownFolder, "memory", "index.md");
    writeFileSync(index, "# Memory\n\n- in Berlin · until 2026-12-20\n- likes oolong\n");
    const outcome = await f.reviews.start("ada", "person");
    expect(outcome?.expired).toBe(1);
    expect(readFileSync(index, "utf8")).toBe("# Memory\n\n- likes oolong\n");
    expect(listMemoryBackups(f.homeDir, "ada", "index.md")).toHaveLength(1);
    expect(f.written).toEqual([["ada", ["index.md"]]]);
    // No message was new, so no session ran.
    expect(f.adapter.sessions).toHaveLength(0);
    expect((await notes(f)).at(-1)).toBe("Reflection ended: nothing to propose; 1 expired line removed.");
  });

  test("an agent that cannot take the tools fails with a line, and its messages are read again next time", async () => {
    const f = await world({ canPropose: false });
    await say(f, "something");
    const outcome = await f.reviews.start("ada", "person");
    expect(outcome?.failed).toContain("cannot take operad's tools");
    expect((await notes(f)).at(-1)).toBe("Reflection failed: fake cannot take operad's tools, so it cannot propose.");
    expect(readReviewState(f.store, "ada").marks).toEqual({});
  });
});

describe("an automatic review", () => {
  test("is off unless the bot turned it on", async () => {
    const f = await world();
    await talk(f, 5);
    f.time.now += REVIEW_PERSON_WAITS_MS;
    await f.reviews.check();
    expect(f.reviews.running("ada")).toBe(false);
  });

  test("starts at 10 new messages with 4 of the person's, not before, and not again for 6 hours", async () => {
    const f = await world({ autoReview: true });
    await talk(f, 4);
    await f.reviews.check();
    expect(f.reviews.running("ada")).toBe(false);
    await talk(f, 1);
    await reviewSession(f, () => f.reviews.check());
    await waitUntil(() => !f.reviews.running("ada"));
    expect(readReviewState(f.store, "ada").automatic).toEqual([NOON]);
    await talk(f, 5);
    f.time.now += REVIEW_EVERY_MS - 1;
    await f.reviews.check();
    expect(f.reviews.running("ada")).toBe(false);
    f.time.now += 1;
    await f.reviews.check();
    expect(f.reviews.running("ada")).toBe(true);
  });

  test("counts neither Save memory messages nor ones the server sent toward its 10", async () => {
    const f = await world({ autoReview: true });
    await talk(f, 4);
    for (const at of [1, 2]) {
      await f.chats.post("bot-ada", { text: `save ${at}`, saveMemory: true });
      await f.chats.post("bot-ada", { text: `server ${at}` }, { sender: { type: "server" } });
    }
    await f.reviews.check();
    expect(f.reviews.running("ada")).toBe(false);
    await talk(f, 1);
    await reviewSession(f, () => f.reviews.check());
  });

  test("starts when a message of the person has waited 3 days", async () => {
    const f = await world({ autoReview: true });
    await talk(f, 1);
    await f.reviews.check();
    expect(f.reviews.running("ada")).toBe(false);
    f.time.now += REVIEW_PERSON_WAITS_MS;
    await f.reviews.check();
    expect(f.reviews.running("ada")).toBe(true);
  });

  test("never while the bot's chat writes a reply", async () => {
    const f = await world({ autoReview: true });
    await talk(f, 5);
    await f.chats.post("bot-ada", { text: "one more" });
    const sessions = f.adapter.sessions.length;
    const running = f.chats.run("bot-ada");
    await waitUntil(() => f.adapter.sessions.length > sessions);
    await f.reviews.check();
    expect(f.reviews.running("ada")).toBe(false);
    f.adapter.lastSession?.end("done");
    await running;
    await f.reviews.check();
    expect(f.reviews.running("ada")).toBe(true);
  });
});

describe("what nobody asked for runs one at a time", () => {
  /** A second bot with `autoReview`, and both with a review due. */
  async function two(): Promise<World> {
    const f = await world({ autoReview: true });
    const bea: Bot = { ...saveBot({ store: f.store, home: f.homeDir }, { name: "bea", agent: "fake" }), autoReview: true };
    f.bots.push(bea);
    f.chats.open({ id: "bot-bea", agent: "fake", folder: bea.folder });
    await talk(f, 5);
    for (let at = 0; at < 5; at += 1) {
      const sessions = f.adapter.sessions.length;
      await f.chats.post("bot-bea", { text: `person ${at}` });
      const running = f.chats.run("bot-bea");
      await waitUntil(() => f.adapter.sessions.length > sessions);
      f.adapter.lastSession?.end("done");
      await running;
    }
    return f;
  }

  const started = async (f: World, bot: string): Promise<boolean> =>
    ((await f.chats.get(`bot-${bot}`))?.messages ?? []).some((message) => message.text === "Reflection started: reading the recent chats.");

  /** Ends the review session that runs and waits for that bot's review. */
  async function end(f: World, bot: string): Promise<void> {
    f.adapter.lastSession?.end("done");
    await waitUntil(() => !f.reviews.running(bot));
  }

  test("the second bot's automatic review starts when the first has ended", async () => {
    const f = await two();
    await f.reviews.check();
    await waitUntil(() => reviewStarts(f) === 1);
    expect([await started(f, "ada"), await started(f, "bea")]).toEqual([true, false]);
    expect(f.reviews.running("bea")).toBe(false);
    await end(f, "ada");
    await waitUntil(() => reviewStarts(f) === 2);
    await end(f, "bea");
  });

  test("a person's Dream now does not wait for a reflection that still waits for its turn", async () => {
    const f = await two();
    await f.reviews.check();
    await waitUntil(() => reviewStarts(f) === 1);
    const first = f.adapter.lastSession;
    const dreaming = openBotDreaming({
      store: f.store,
      chats: f.chats,
      home: f.homeDir,
      bots: () => f.bots,
      log: (line) => f.logged.push(line),
      clock: () => f.time.now,
      reviewing: (bot) => f.reviews.running(bot),
      canPropose: () => true,
    });
    const starts = f.adapter.sessions.length;
    expect(f.reviews.running("bea")).toBe(false);
    expect(dreaming.request("bea")).toBe(true);
    await waitUntil(() => f.adapter.sessions.length > starts);
    expect(f.adapter.lastSession?.request.prompt).toContain("This is Dreaming");
    f.adapter.lastSession?.end("done");
    await dreaming.running("bea");
    // The first still runs: Dream now started beside it, not after it.
    expect(first?.running).toBe(true);
    await f.reviews.stop();
    await waitUntil(() => !f.reviews.running("ada"));
  });

  test("the person's start does not wait, and the automatic one it stands for is not run", async () => {
    const f = await two();
    await f.reviews.check();
    await waitUntil(() => reviewStarts(f) === 1);
    const first = f.adapter.lastSession;
    const asked = f.reviews.start("bea", "person");
    expect(asked).toBeDefined();
    await waitUntil(() => reviewStarts(f) === 2);
    f.adapter.lastSession?.end("done");
    await asked;
    first?.end("done");
    await waitUntil(() => !f.reviews.running("ada"));
    // Behind the turn of the one that waited, so it has been taken by now: bea's chat tells of one reflection.
    await unaskedLine(f.chats)(() => Promise.resolve());
    const told = (await f.chats.messages("bot-bea")).filter((message) => message.text === "Reflection started: reading the recent chats.");
    expect([told.length, reviewStarts(f)]).toEqual([1, 2]);
  });

  test("an automatic reflection waits for Dreaming of its bot to end, and other bots' reflections go on", async () => {
    const f = await world({ autoReview: true, dreaming: true });
    const bea: Bot = { ...saveBot({ store: f.store, home: f.homeDir }, { name: "bea", agent: "fake" }), autoReview: true };
    const cy: Bot = { ...saveBot({ store: f.store, home: f.homeDir }, { name: "cy", agent: "fake" }), autoReview: true };
    f.bots.push(bea, cy);
    f.chats.open({ id: "bot-bea", agent: "fake", folder: bea.folder });
    f.chats.open({ id: "bot-cy", agent: "fake", folder: cy.folder });
    for (const bot of ["ada", "bea", "cy"]) {
      for (let at = 0; at < 5; at += 1) {
        const sessions = f.adapter.sessions.length;
        await f.chats.post(`bot-${bot}`, { text: `person ${at}` });
        const running = f.chats.run(`bot-${bot}`);
        await waitUntil(() => f.adapter.sessions.length > sessions);
        f.adapter.lastSession?.text(`bot ${at}`);
        f.adapter.lastSession?.end("done");
        await running;
      }
    }
    const before = f.adapter.sessions.length;
    await f.reviews.check();
    await waitUntil(() => reviewStarts(f) === 1);
    await waitUntil(() => f.adapter.sessions.length === before + 1);
    const adaReview = f.adapter.sessions[before];
    expect(adaReview?.request.prompt).toContain("You are reviewing");
    const dreaming = f.dreaming;
    if (dreaming === undefined) throw new Error("no Dreaming");
    expect(dreaming.request("bea")).toBe(true);
    await waitUntil(() => f.adapter.sessions.length === before + 2);
    const beaDreaming = f.adapter.sessions[before + 1];
    expect(beaDreaming?.request.prompt).toContain("This is Dreaming");

    // The first reflection ends: bea's automatic one waits for bea's Dreaming, so cy's reflection goes on.
    adaReview?.end("done");
    await waitUntil(() => reviewStarts(f) === 2);
    await waitUntil(() => f.adapter.sessions.length === before + 3);
    const cyReview = f.adapter.sessions[before + 2];
    expect(cyReview?.request.prompt).toContain("You are reviewing");
    expect([await started(f, "bea"), await started(f, "cy")]).toEqual([false, true]);
    expect(f.reviews.running("bea")).toBe(false);
    cyReview?.end("done");
    await waitUntil(() => !f.reviews.running("cy"));
    await unaskedLine(f.chats)(() => Promise.resolve());
    expect(await started(f, "bea")).toBe(false);
    expect(f.reviews.running("bea")).toBe(false);

    // When bea's Dreaming ends, its waiting reflection takes its turn.
    beaDreaming?.end("done");
    await dreaming.running("bea");
    await waitUntil(() => reviewStarts(f) === 3);
    await waitUntil(() => f.adapter.sessions.length === before + 4);
    const beaReview = f.adapter.sessions[before + 3];
    expect(beaReview?.request.prompt).toContain("You are reviewing");
    expect(await started(f, "bea")).toBe(true);
    beaReview?.end("done");
    await waitUntil(() => !f.reviews.running("bea"));
  });

  test("a server that stops ends the running one and starts no other", async () => {
    const f = await two();
    await f.reviews.check();
    await waitUntil(() => reviewStarts(f) === 1);
    await f.reviews.stop();
    await waitUntil(() => !f.reviews.running("ada") && !f.reviews.running("bea"));
    expect(reviewStarts(f)).toBe(1);
    expect(await started(f, "bea")).toBe(false);
    expect(f.reviews.start("bea", "person")).toBeUndefined();
  });
});
