/**
 * Dreaming: once a night a session of the bot apart from its chats looks at
 * the memory already written and proposes how to tidy it. It makes a missed
 * night up once, waits for a reply and a review, does nothing while an earlier
 * proposal waits, and calls no model when nothing changed.
 */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  answerProposalWith,
  saveBot,
  createSessionToken,
  DREAMING_WAITS_LINE,
  DreamingRefused,
  issueBotTools,
  listMemoryBackups,
  listProposals,
  openBotDreaming,
  openProposalQuestions,
  readDreamingState,
  REVIEW_TOOL_NAMES,
  toolsOffered,
  type Bot,
  type BotDreaming,
} from "../../src/index.ts";
import { unaskedLine } from "../../src/connection/bot-apart.ts";
import { cleanupTempRoots, waitUntil } from "../support.ts";
import { call, fixture, ok, refused, type Fixture } from "./support.ts";

afterAll(cleanupTempRoots);

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** The evening before the first night. */
const EVENING = new Date(2026, 11, 20, 22, 0, 0).getTime();
const NIGHT = new Date(2026, 11, 21, 3, 30, 0).getTime();

let open: Fixture | undefined;
afterEach(async () => {
  await open?.stop();
  open = undefined;
});

interface World extends Fixture {
  readonly ada: Bot;
  readonly dreaming: BotDreaming;
  readonly homeDir: string;
  readonly time: { now: number };
  readonly bots: Bot[];
  /** Whether a review of the bot runs. */
  readonly review: { runs: boolean };
  readonly index: string;
}

async function world(options: { readonly on?: boolean; readonly canPropose?: boolean } = {}): Promise<World> {
  const time = { now: EVENING };
  const f = await fixture({ clock: () => time.now, storeClock: () => time.now });
  open = f;
  openProposalQuestions({ store: f.store, chats: f.chats, log: (line) => f.logged.push(line), clock: () => time.now });
  const home = join(f.root, "home");
  const made = saveBot({ store: f.store, home }, { name: "ada", agent: "fake", model: "small" });
  const ada: Bot = options.on === false ? made : { ...made, dreaming: true };
  const bots = [ada];
  f.chats.open({ id: "bot-ada", agent: "fake", folder: ada.folder });
  const review = { runs: false };
  const dreaming = openBotDreaming({
    store: f.store,
    chats: f.chats,
    home,
    bots: () => bots,
    log: (line) => f.logged.push(line),
    clock: () => time.now,
    reviewing: () => review.runs,
    canPropose: () => options.canPropose ?? true,
  });
  const index = join(ada.ownFolder, "memory", "index.md");
  writeFileSync(index, "# Memory\n\n- likes oolong\n- likes oolong tea\n");
  return Object.assign(f, { ada, dreaming, homeDir: home, time, bots, review, index });
}

const starts = (f: World): number => f.adapter.starts.filter((start) => start.prompt.includes("This is Dreaming")).length;

const notes = async (f: World): Promise<string[]> =>
  (await f.chats.messages("bot-ada")).filter((message) => message.role === "note").map((message) => message.text);

/** The server's tick, and the end of whatever it started without a session. */
async function tick(f: World): Promise<void> {
  f.dreaming.check();
  const before = starts(f);
  const run = f.dreaming.running("ada");
  if (run === undefined) return;
  let ended = false;
  void run.then(() => (ended = true));
  await waitUntil(() => ended || starts(f) > before);
}

/** Lets a run that goes on act in its session, ends the session and waits for the run. */
async function sleep(f: World, act: () => Promise<void> = () => Promise.resolve(), end: "done" | "failed" = "done"): Promise<string> {
  const run = f.dreaming.running("ada");
  if (run === undefined) throw new Error("Dreaming does not run");
  const session = f.adapter.lastSession;
  await act();
  if (end === "done") session?.text("tidied");
  session?.end(end);
  await run;
  return session?.request.prompt ?? "";
}

const token = (f: World): string => createSessionToken(f.store, { session: "dreaming:ada", projects: [], bot: "ada" }).token;

async function propose(f: World, path: string, text: string): Promise<void> {
  await ok(f, "propose_memory_change", { files: [{ path, content: text }], reason: "the same thing twice" }, token(f));
}

/** The switch is noted in the evening; then it is that night. */
async function firstNight(f: World): Promise<void> {
  await tick(f);
  f.time.now = NIGHT;
  await tick(f);
}

describe("the night", () => {
  test("at 03:30 it reads the memory and the chats, proposes in the bot's chat, and the chat says so; not a minute before, and once", async () => {
    const f = await world();
    await f.chats.post("bot-ada", { text: "I moved to Lisbon" });
    await tick(f);
    f.time.now = NIGHT - 60_000;
    await tick(f);
    expect(starts(f)).toBe(0);
    f.time.now = NIGHT;
    await tick(f);
    expect(starts(f)).toBe(1);
    const prompt = await sleep(f, () => propose(f, "index.md", "# Memory\n\n- likes oolong tea\n"));
    expect(prompt).toContain("- likes oolong tea");
    expect(prompt).toContain("I moved to Lisbon");
    expect(f.adapter.lastSession?.request.model).toBe("small");
    expect(await notes(f)).toEqual(["Dreaming ended: 1 proposal."]);
    // It never writes: the file is as it was, and the person is asked in the bot's chat.
    expect(readFileSync(f.index, "utf8")).toBe("# Memory\n\n- likes oolong\n- likes oolong tea\n");
    const [proposal] = listProposals(f.store, { bot: "ada" });
    expect([proposal?.chat, proposal?.dreaming, proposal?.review, proposal?.state]).toEqual(["bot-ada", true, undefined, "pending"]);
    expect((await f.chats.pending("bot-ada")).map((question) => question.id)).toEqual([proposal?.id ?? ""]);
    await tick(f);
    expect(starts(f)).toBe(1);
  });

  test("nights missed while the server was stopped are made up once", async () => {
    const f = await world();
    await tick(f);
    f.time.now = NIGHT + 3 * DAY + 6 * HOUR;
    await tick(f);
    await sleep(f);
    expect(starts(f)).toBe(1);
    writeFileSync(f.index, "# Memory\n\n- changed since\n");
    await tick(f);
    expect(starts(f)).toBe(1);
    f.time.now = NIGHT + 4 * DAY;
    await tick(f);
    expect(starts(f)).toBe(2);
    await sleep(f);
  });

  test("is off unless the bot's switch is on, and turning it on makes up no night before", async () => {
    const f = await world({ on: false });
    await firstNight(f);
    f.time.now = NIGHT + 3 * DAY;
    await tick(f);
    expect(starts(f)).toBe(0);
    f.bots[0] = { ...f.ada, dreaming: true };
    f.time.now += HOUR;
    await tick(f);
    expect(starts(f)).toBe(0);
    f.time.now = NIGHT + 4 * DAY;
    await tick(f);
    expect(starts(f)).toBe(1);
    await sleep(f);
  });

  test("a quiet night says nothing, and a failed one says why once and reads the same again the next night", async () => {
    const f = await world();
    await firstNight(f);
    await sleep(f, undefined, "failed");
    const said = await notes(f);
    expect(said).toHaveLength(1);
    expect(said[0]).toStartWith("Dreaming failed: ");
    expect(readDreamingState(f.store, "ada").memory).toBeUndefined();
    await tick(f);
    expect(starts(f)).toBe(1);
    f.time.now = NIGHT + DAY;
    await tick(f);
    await sleep(f);
    expect(starts(f)).toBe(2);
    expect(await notes(f)).toHaveLength(1);
  });

  test("an agent that cannot take the tools fails with a line", async () => {
    const f = await world({ canPropose: false });
    await firstNight(f);
    expect(await notes(f)).toEqual(["Dreaming failed: fake cannot take operad's tools, so it cannot propose."]);
  });
});

describe("nothing to do", () => {
  test("no model is called when no memory file changed since the last one", async () => {
    const f = await world();
    await firstNight(f);
    await sleep(f);
    // New chats alone are the review's to read.
    await f.chats.post("bot-ada", { text: "more talk" });
    f.time.now = NIGHT + DAY;
    await tick(f);
    expect(starts(f)).toBe(1);
    writeFileSync(f.index, "# Memory\n\n- likes sencha\n");
    f.time.now = NIGHT + 2 * DAY;
    await tick(f);
    expect(starts(f)).toBe(2);
    await sleep(f);
  });

  test("a file near its cap is looked at though nothing changed", async () => {
    const f = await world();
    writeFileSync(f.index, `# Memory\n\n${"- a line of memory\n".repeat(3_000)}`);
    await firstNight(f);
    await sleep(f);
    f.time.now = NIGHT + DAY;
    await tick(f);
    expect(starts(f)).toBe(2);
    expect(await sleep(f)).toContain("[Files near their cap]\n- index.md: ");
  });

  test("the lines whose day has passed go first, with a backup and without the model", async () => {
    const f = await world();
    writeFileSync(f.index, "# Memory\n\n- likes oolong\n- in Berlin · until 2026-12-21\n");
    await firstNight(f);
    await sleep(f);
    f.time.now = NIGHT + DAY;
    await tick(f);
    expect(readFileSync(f.index, "utf8")).toBe("# Memory\n\n- likes oolong\n");
    expect(listMemoryBackups(f.homeDir, "ada", "index.md")).toHaveLength(1);
    // Their removal is not a change for the model, tonight or the night after.
    f.time.now = NIGHT + 2 * DAY;
    await tick(f);
    expect(starts(f)).toBe(1);
  });
});

describe("it waits", () => {
  test("while a chat of the bot writes a reply, then starts", async () => {
    const f = await world();
    await tick(f);
    await f.chats.post("bot-ada", { text: "hello" });
    const reply = f.chats.run("bot-ada");
    await waitUntil(() => f.adapter.sessions.length === 1);
    f.time.now = NIGHT;
    await tick(f);
    expect(starts(f)).toBe(0);
    f.adapter.lastSession?.end("done");
    await reply;
    await tick(f);
    expect(starts(f)).toBe(1);
    await sleep(f);
  });

  test("while a review of the bot runs, then starts", async () => {
    const f = await world();
    f.review.runs = true;
    await firstNight(f);
    expect(starts(f)).toBe(0);
    f.review.runs = false;
    await tick(f);
    expect(starts(f)).toBe(1);
    await sleep(f);
  });

  test("while a proposal of an earlier Dreaming is open the night is left out, and the person's start is refused", async () => {
    const f = await world();
    await firstNight(f);
    await sleep(f, () => propose(f, "index.md", "# Memory\n\n- likes oolong tea\n"));
    writeFileSync(f.index, "# Memory\n\n- changed since\n");
    f.time.now = NIGHT + DAY;
    await tick(f);
    expect(starts(f)).toBe(1);
    expect(() => f.dreaming.request("ada")).toThrow(new DreamingRefused(DREAMING_WAITS_LINE));
    const [proposal] = listProposals(f.store, { bot: "ada" });
    if (proposal === undefined) throw new Error("no proposal");
    answerProposalWith(f.store, proposal, false, [], () => f.time.now);
    f.time.now = NIGHT + 2 * DAY;
    await tick(f);
    expect(starts(f)).toBe(2);
    await sleep(f);
  });
});

describe("a night's waits for what else nobody asked for", () => {
  /** Holds the one-at-a-time line, as an automatic review of another bot does. */
  function hold(f: World): () => Promise<void> {
    let free = (): void => undefined;
    const gate = new Promise<void>((done) => (free = done));
    const held = unaskedLine(f.chats)(() => gate);
    return async () => {
      free();
      await held;
    };
  }

  test("it starts when the one before it has ended", async () => {
    const f = await world();
    await tick(f);
    const release = hold(f);
    f.time.now = NIGHT;
    f.dreaming.check();
    expect(f.dreaming.running("ada")).toBeDefined();
    expect(starts(f)).toBe(0);
    await release();
    await waitUntil(() => starts(f) === 1);
    await sleep(f);
  });

  test("the person's start does not wait, and the night's is not run beside it", async () => {
    const f = await world();
    await tick(f);
    const release = hold(f);
    f.time.now = NIGHT;
    f.dreaming.check();
    expect(f.dreaming.request("ada")).toBe(true);
    await waitUntil(() => starts(f) === 1);
    await release();
    expect(f.dreaming.running("ada")).toBeDefined();
    await sleep(f);
    // Behind the night's turn, so it has been taken by now.
    await unaskedLine(f.chats)(() => Promise.resolve());
    expect([starts(f), await notes(f), f.logged]).toEqual([1, [], []]);
  });
});

describe("the person's start", () => {
  test("runs with the switch off and nothing changed; a second one while it runs starts nothing", async () => {
    const f = await world({ on: false });
    expect(f.dreaming.request("ada")).toBe(true);
    expect(f.dreaming.request("ada")).toBe(false);
    await waitUntil(() => starts(f) === 1);
    await sleep(f);
    // Nothing to propose: the chat says nothing.
    expect(await notes(f)).toEqual([]);
    expect(f.dreaming.request("ada")).toBe(true);
    await waitUntil(() => starts(f) === 2);
    await sleep(f);
    expect(f.dreaming.request("nobody")).toBe(false);
  });

  test("waits for a reply, and the tick starts it after", async () => {
    const f = await world({ on: false });
    f.review.runs = true;
    expect(f.dreaming.request("ada")).toBe(true);
    await tick(f);
    expect(starts(f)).toBe(0);
    expect(f.dreaming.request("ada")).toBe(false);
    f.review.runs = false;
    await tick(f);
    expect(starts(f)).toBe(1);
    await sleep(f);
    await tick(f);
    expect(starts(f)).toBe(1);
  });
});

describe("its session", () => {
  test("has the tools that search, read and propose, and no other", async () => {
    const f = await world();
    const given = issueBotTools({ store: f.store, url: () => "http://127.0.0.1:1/mcp", directory: join(f.root, "credentials") }, "ada", "dreaming:ada");
    expect(given?.operad.tools).toEqual(REVIEW_TOOL_NAMES);
    given?.end();
    const grant = { session: "dreaming:ada", projects: [], bot: "ada", createdAt: 0 };
    expect(toolsOffered(grant).map((tool) => tool.name).sort()).toEqual(["propose_memory_change", "read_memory_result", "search_memory"]);
    for (const tool of ["write_memory", "open_task", "propose_skill_change"]) {
      await expect(call(f, tool, {}, token(f))).rejects.toThrow(`unknown tool "${tool}"`);
    }
  });

  test("proposes at most 5 changes, each with a one-line reason, and never the bot's instructions", async () => {
    const f = await world();
    await firstNight(f);
    await sleep(f, async () => {
      const file = { path: "index.md", content: "- x\n" };
      expect(await refused(f, "propose_memory_change", { files: [file] }, token(f))).toContain("reason");
      expect(await refused(f, "propose_memory_change", { files: [{ ...file, path: "instructions.md" }], reason: "tidy" }, token(f))).toContain("not yours to tidy");
      for (const name of ["a", "b", "c", "d", "e"]) await propose(f, `topics/${name}.md`, "- x\n");
      expect(await refused(f, "propose_memory_change", { files: [file], reason: "one more" }, token(f))).toContain("the most for one night");
    });
    expect(await notes(f)).toEqual(["Dreaming ended: 5 proposals."]);
  });

  test("a server that stops in the middle runs the night again at the next start, with one prompt", async () => {
    const f = await world();
    await firstNight(f);
    expect(starts(f)).toBe(1);
    const run = f.dreaming.running("ada");
    await f.dreaming.stop();
    await run;
    expect(await notes(f)).toEqual([]);
    expect((readDreamingState(f.store, "ada").night ?? NIGHT) < NIGHT).toBe(true);
    const next = openBotDreaming({
      store: f.store,
      chats: f.chats,
      home: f.homeDir,
      bots: () => f.bots,
      log: (line) => f.logged.push(line),
      clock: () => f.time.now,
      reviewing: () => false,
      canPropose: () => true,
    });
    next.check();
    await waitUntil(() => starts(f) === 2);
    const session = f.adapter.lastSession;
    expect(session?.request.prompt.split("This is Dreaming").length).toBe(2);
    session?.end("done");
    await next.running("ada");
    expect(readDreamingState(f.store, "ada").night).toBe(NIGHT);
  });
});
