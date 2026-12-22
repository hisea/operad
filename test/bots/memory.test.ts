import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, type Store } from "../../src/store/index.ts";
import {
  BOT_TEXT_FILE,
  MAIN_MEMORY_FILE,
  DEFAULT_MEMORY_CAPS,
  DORMANT_DIR,
  PROFILE_FILE,
  PROFILE_TEMPLATE,
  TOPIC_INDEX_MOST,
  botAccessProfile,
  cutLayerText,
  earlierProfiles,
  ensureSharedProfile,
  saveBot,
  memoryAfterCompaction,
  memoryCapsOfSettings,
  readMemoryCaps,
  sharedProfilePath,
  TOPICS_DIR,
  botMemorySnapshot,
  createBot,
  ensureMemoryLayout,
  knowledgeBaseOfSettings,
  listTopics,
  loadMemorySnapshot,
  readTopic,
  sessionMemoryFor,
  sessionMemoryPrompt,
  topicNamedInText,
  topicsNamedInMessage,
  type Bot,
} from "../../src/bots/index.ts";

const roots: string[] = [];
const stores: Store[] = [];

afterAll(() => {
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface Rig {
  readonly root: string;
  readonly home: string;
  readonly store: Store;
  readonly bot: Bot;
}

function rig(): Rig {
  const root = mkdtempSync(join(tmpdir(), "bots-memory-"));
  roots.push(root);
  const home = join(root, "home");
  const store = openStore({ path: join(root, "store.sqlite") });
  stores.push(store);
  const bot = createBot({ store, home }, { name: "default", agent: "pi" });
  return { root, home, store, bot };
}

function writeMemory(bot: Bot, file: string, text: string): string {
  const path = join(bot.ownFolder, "memory", file);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  return path;
}

describe("a bot on the store", () => {
  test("is created with its own folder, memory layout and the shared knowledge base", () => {
    const root = mkdtempSync(join(tmpdir(), "bots-create-"));
    roots.push(root);
    const home = join(root, "home");
    const store = openStore({ path: join(root, "store.sqlite") });
    stores.push(store);
    const bot = createBot(
      { store, home, clock: () => 1000 },
      { name: "reader", agent: "pi", model: "m1" },
    );
    expect(bot).toMatchObject({
      id: "reader",
      name: "reader",
      folder: join(home, "bots"),
      ownFolder: join(home, "bots", "reader"),
      agent: "pi",
      model: "m1",
      createdAt: 1000,
      updatedAt: 1000,
    });
    // The person's profile is shared: it is in the home, not in the bot's memory.
    expect(readFileSync(sharedProfilePath(home), "utf8")).toBe(PROFILE_TEMPLATE);
    expect(existsSync(join(bot.ownFolder, "memory", PROFILE_FILE))).toBe(false);
    expect(readFileSync(join(bot.ownFolder, "memory", BOT_TEXT_FILE), "utf8")).toContain("Instructions");
    expect(readFileSync(join(bot.ownFolder, "memory", MAIN_MEMORY_FILE), "utf8")).toContain("Memory index");
    const stored = store.get("bot", "reader");
    expect(stored?.data["folder"]).toBe(bot.folder);
    expect(stored?.data["ownFolder"]).toBe(bot.ownFolder);
    expect(() => createBot({ store, home }, { name: "reader", agent: "pi" })).toThrow(
      "already a bot",
    );
    expect(() => createBot({ store, home }, { name: "Bad Name", agent: "pi" })).toThrow();
    expect(() => createBot({ store, home }, { name: "noagent", agent: "  " })).toThrow();
  });

  test("its folder defaults under the home and can be outside it", () => {
    const r = rig();
    const outside = join(r.root, "elsewhere", "notes");
    const second = createBot(
      { store: r.store, home: r.home },
      { name: "second", agent: "claude", folder: outside },
    );
    expect(second.folder).toBe(outside);
    expect(readFileSync(join(outside, "memory", MAIN_MEMORY_FILE), "utf8")).toContain("Memory index");
  });

  test("the knowledge base defaults to wiki in the home and follows a setting", () => {
    const at = (knowledgeBase: unknown) => knowledgeBaseOfSettings("/home/person/operad", { knowledgeBase }, "/home/person");
    expect(knowledgeBaseOfSettings("/home/person/operad", {})).toEqual({ directory: "/home/person/operad/wiki", inbox: "Inbox", writable: [] });
    expect(at({ directory: "notes" }).directory).toBe("/home/person/operad/notes");
    // The home's earlier name is read as the home, as a bot's folder is.
    const earlier = ["/home/person/.operad", "next/wiki"].join("-");
    expect(knowledgeBaseOfSettings("/home/person/.operad", { knowledgeBase: { directory: earlier } }).directory).toBe(
      "/home/person/.operad/wiki",
    );
    expect(at({ directory: "~/vault", inbox: "new/bots/" })).toEqual({ directory: "/home/person/vault", inbox: "new/bots", writable: [] });
    for (const inbox of ["..", "../out", "/abs", ".git/x", "a/../b", ""]) {
      expect(() => at({ inbox })).toThrow("knowledgeBase.inbox");
    }
    expect(() => at({ folder: "x" })).toThrow("knowledgeBase.folder");
  });
});

describe("the memory snapshot at the start of a session", () => {
  test("has the three capped layers and one index line per topic, but no topic body", () => {
    const r = rig();
    writeMemory(r.bot, PROFILE_FILE, "THE PERSON'S PROFILE\n");
    writeMemory(r.bot, BOT_TEXT_FILE, "THE BOT'S OWN TEXT\n");
    writeMemory(r.bot, MAIN_MEMORY_FILE, "THE MAIN MEMORY\n");
    writeMemory(
      r.bot,
      `${TOPICS_DIR}/tea.md`,
      "---\ndescription: How the person brews tea.\n---\n# Tea\n\nBODY THAT MUST NOT BE IN THE SNAPSHOT\n",
    );
    utimesSync(writeMemory(r.bot, `${TOPICS_DIR}/travel.md`, "# Travel\n\nBODY OF TRAVEL\n"), 1_000, 1_000);

    const snapshot = loadMemorySnapshot(r.bot, { clock: () => 4242 });
    expect(snapshot.bot).toBe("default");
    expect(snapshot.takenAt).toBe(4242);
    expect(snapshot.profile.text).toBe("THE PERSON'S PROFILE\n");
    expect(snapshot.botText.text).toBe("THE BOT'S OWN TEXT\n");
    expect(snapshot.mainMemory.text).toBe("THE MAIN MEMORY\n");
    expect(snapshot.layers.map((layer) => layer.id)).toEqual(["profile", "botText", "mainMemory"]);
    expect(snapshot.topics.map((topic) => topic.name)).toEqual(["tea", "travel"]);
    expect(snapshot.topicIndex.split("\n")).toEqual([
      `- [Tea](topics/tea.md) — How the person brews tea.`,
      `- [Travel](topics/travel.md) — Travel`,
    ]);
    expect(snapshot.prompt).toContain("THE PERSON'S PROFILE");
    expect(snapshot.prompt).toContain("THE BOT'S OWN TEXT");
    expect(snapshot.prompt).toContain("THE MAIN MEMORY");
    expect(snapshot.prompt).toContain("How the person brews tea.");
    expect(snapshot.prompt).not.toContain("BODY THAT MUST NOT BE IN THE SNAPSHOT");
    expect(snapshot.prompt).not.toContain("BODY OF TRAVEL");
  });

  test("each layer is cut at its cap in bytes, Wanda's sizes by default, and says so in one line", () => {
    const r = rig();
    expect(DEFAULT_MEMORY_CAPS).toEqual({ profile: 8192, botText: 32768, mainMemory: 16384, topicIndex: 2048, topic: 16384 });
    writeFileSync(sharedProfilePath(r.home), "p".repeat(DEFAULT_MEMORY_CAPS.profile + 100));
    writeMemory(r.bot, BOT_TEXT_FILE, "b".repeat(DEFAULT_MEMORY_CAPS.botText + 100));
    writeMemory(r.bot, MAIN_MEMORY_FILE, "m".repeat(DEFAULT_MEMORY_CAPS.mainMemory + 100));
    const snapshot = botMemorySnapshot(r.bot, { home: r.home });
    for (const layer of snapshot.layers) {
      expect(layer.cut).toBe(true);
      expect(Buffer.byteLength(layer.text)).toBeLessThanOrEqual(layer.maxBytes);
      expect(layer.originalBytes).toBe(layer.maxBytes + 100);
    }
    expect(snapshot.profile.text.endsWith(`\n[profile.md was cut at 8192 bytes.]\n`)).toBe(true);
    expect(snapshot.botText.text).toContain("[memory/instructions.md was cut at 32768 bytes.]");
    expect(snapshot.mainMemory.text).toContain("[memory/index.md was cut at 16384 bytes.]");
    // Just under a cap nothing is cut.
    writeMemory(r.bot, MAIN_MEMORY_FILE, "m".repeat(DEFAULT_MEMORY_CAPS.mainMemory));
    expect(loadMemorySnapshot(r.bot).mainMemory.cut).toBe(false);
  });

  test("a cap can be given per layer, a cut never splits a character, and a missing file is an empty layer", () => {
    const r = rig();
    writeMemory(r.bot, MAIN_MEMORY_FILE, "记忆".repeat(200));
    const snapshot = loadMemorySnapshot(r.bot, { caps: { mainMemory: 300 } });
    expect(snapshot.mainMemory.cut).toBe(true);
    expect(Buffer.byteLength(snapshot.mainMemory.text)).toBeLessThanOrEqual(300);
    expect(snapshot.mainMemory.text).not.toContain("\uFFFD");
    expect(snapshot.mainMemory.text.startsWith("记忆记忆")).toBe(true);
    expect(snapshot.profile.text).toBe("");
    expect(snapshot.profile.cut).toBe(false);
  });

  test("the person's profile is the home's, shared by every bot; without one the bot's own from before is read", () => {
    const r = rig();
    const other = createBot({ store: r.store, home: r.home }, { name: "other", agent: "pi" });
    writeFileSync(sharedProfilePath(r.home), "SHARED PROFILE\n");
    writeMemory(r.bot, PROFILE_FILE, "OLD OWN PROFILE\n");
    expect(loadMemorySnapshot(r.bot, { home: r.home }).profile.text).toBe("SHARED PROFILE\n");
    expect(loadMemorySnapshot(other, { home: r.home }).profile.text).toBe("SHARED PROFILE\n");
    expect(loadMemorySnapshot(r.bot, { home: r.home }).prompt).toContain("## Person's profile (profile.md, shared by every bot, read-only)");
    rmSync(sharedProfilePath(r.home));
    expect(loadMemorySnapshot(r.bot, { home: r.home }).profile.text).toBe("OLD OWN PROFILE\n");
  });

  test("a home from before gets the shared profile from a bot's own, copied once and never overwritten", () => {
    const r = rig();
    rmSync(sharedProfilePath(r.home));
    const old = writeMemory(r.bot, PROFILE_FILE, "THE PERSON LIKES TEA\n");
    ensureSharedProfile(r.home, [old]);
    expect(readFileSync(sharedProfilePath(r.home), "utf8")).toBe("THE PERSON LIKES TEA\n");
    expect(readFileSync(old, "utf8")).toBe("THE PERSON LIKES TEA\n");
    writeFileSync(old, "CHANGED\n");
    ensureSharedProfile(r.home, [old]);
    expect(readFileSync(sharedProfilePath(r.home), "utf8")).toBe("THE PERSON LIKES TEA\n");
  });

  test("an old home's profile is found in any bot, whichever bot is saved first", () => {
    const root = mkdtempSync(join(tmpdir(), "bots-profile-"));
    roots.push(root);
    const home = join(root, "home");
    // As before the profile was shared: ada's profile is still the template, bob's holds the person.
    mkdirSync(join(home, "bots", "ada", "memory"), { recursive: true });
    writeFileSync(join(home, "bots", "ada", "memory", PROFILE_FILE), PROFILE_TEMPLATE);
    mkdirSync(join(home, "bots", "bob", "memory"), { recursive: true });
    writeFileSync(join(home, "bots", "bob", "memory", PROFILE_FILE), "BOB KNOWS THE PERSON\n");
    const store = openStore({ path: join(root, "store.sqlite") });
    stores.push(store);
    saveBot({ store, home }, { id: "ada", name: "ada", agent: "pi" });
    expect(readFileSync(sharedProfilePath(home), "utf8")).toBe("BOB KNOWS THE PERSON\n");
    saveBot({ store, home }, { id: "bob", name: "bob", agent: "pi" });
    expect(readFileSync(sharedProfilePath(home), "utf8")).toBe("BOB KNOWS THE PERSON\n");
  });

  test("a shared profile still the template is replaced by a bot's own from before, found later; one the person wrote is not", () => {
    const r = rig();
    expect(readFileSync(sharedProfilePath(r.home), "utf8")).toBe(PROFILE_TEMPLATE);
    const old = writeMemory(r.bot, PROFILE_FILE, "LATER FOUND\n");
    ensureSharedProfile(r.home, [old]);
    expect(readFileSync(sharedProfilePath(r.home), "utf8")).toBe("LATER FOUND\n");
    writeFileSync(sharedProfilePath(r.home), "THE PERSON WROTE THIS\n");
    ensureSharedProfile(r.home, [old]);
    expect(readFileSync(sharedProfilePath(r.home), "utf8")).toBe("THE PERSON WROTE THIS\n");
  });

  test("the earlier single-bot layout's profile, <home>/bot/memory/profile.md, is a profile from before too", () => {
    const root = mkdtempSync(join(tmpdir(), "bots-profile-"));
    roots.push(root);
    const home = join(root, "home");
    mkdirSync(join(home, "bot", "memory"), { recursive: true });
    writeFileSync(join(home, "bot", "memory", PROFILE_FILE), "THE SINGLE BOT KNEW THE PERSON\n");
    expect(earlierProfiles(home)).toEqual([join(home, "bot", "memory", PROFILE_FILE)]);
    const store = openStore({ path: join(root, "store.sqlite") });
    stores.push(store);
    createBot({ store, home }, { name: "ada", agent: "pi" });
    expect(readFileSync(sharedProfilePath(home), "utf8")).toBe("THE SINGLE BOT KNEW THE PERSON\n");
  });

  test("a cut always ends with a cut line within the cap: a long name at the smallest cap gets the short line", () => {
    const label = `memory/topics/${"a-very-long-topic-name/".repeat(20)}note.md`;
    const cut = cutLayerText("x".repeat(1_000), 256, label);
    expect(Buffer.byteLength(cut.text)).toBeLessThanOrEqual(256);
    expect(cut.text.endsWith("\n[cut at 256 bytes.]\n")).toBe(true);
    // A short name keeps the line that names the file.
    expect(cutLayerText("x".repeat(1_000), 256, "memory/index.md").text.endsWith("\n[memory/index.md was cut at 256 bytes.]\n")).toBe(true);
    // A cap with no room even for the short line is refused, never cut silently.
    expect(() => cutLayerText("x".repeat(100), 10, label)).toThrow("leaves no room");
  });

  test("a bot reads the shared profile and cannot write it", () => {
    const r = rig();
    const profile = botAccessProfile(r.bot, false, r.home);
    expect(profile.readPaths).toContain(sharedProfilePath(r.home));
    expect(profile.denyPaths).toContain(sharedProfilePath(r.home));
    const background = botAccessProfile(r.bot, true, r.home);
    expect(background.readPaths).toContain(sharedProfilePath(r.home));
    expect(background.denyPaths).toContain(sharedProfilePath(r.home));
  });

  test("the caps come from memoryCaps in the bots settings, over the defaults; a broken value is refused", () => {
    const r = rig();
    expect(memoryCapsOfSettings({ bots: {} })).toEqual(DEFAULT_MEMORY_CAPS);
    expect(memoryCapsOfSettings({ memoryCaps: { topicIndex: 4096 } })).toEqual({ ...DEFAULT_MEMORY_CAPS, topicIndex: 4096 });
    expect(() => memoryCapsOfSettings({ memoryCaps: { topicIndex: 10 } })).toThrow("memoryCaps.topicIndex");
    expect(() => memoryCapsOfSettings({ memoryCaps: { pages: 4096 } })).toThrow("memoryCaps.pages: is not a memory cap");
    expect(readMemoryCaps(r.home)).toEqual(DEFAULT_MEMORY_CAPS);
    writeFileSync(join(r.home, "bots.json"), JSON.stringify({ memoryCaps: { mainMemory: 512 }, bots: {} }));
    expect(readMemoryCaps(r.home)).toEqual({ ...DEFAULT_MEMORY_CAPS, mainMemory: 512 });
    writeFileSync(join(r.home, "bots.json"), "{ not json");
    expect(readMemoryCaps(r.home)).toEqual(DEFAULT_MEMORY_CAPS);
  });

  test("after a compaction the session is given L0 and L1 again, read now, and no topic's text", () => {
    const r = rig();
    writeMemory(r.bot, MAIN_MEMORY_FILE, "MAIN NOW\n");
    writeMemory(r.bot, `${TOPICS_DIR}/tea.md`, "# Tea\n\nTEA BODY\n");
    const again = memoryAfterCompaction(r.bot);
    expect(again.split("\n")[0]).toBe("[The context was compacted; this is your memory again.]");
    expect(again).toContain("MAIN NOW");
    expect(again).toContain("(topics/tea.md)");
    expect(again).not.toContain("TEA BODY");
  });

  test("the snapshot is taken at the start: a later change does not change it", () => {
    const r = rig();
    writeMemory(r.bot, MAIN_MEMORY_FILE, "BEFORE\n");
    const snapshot = loadMemorySnapshot(r.bot);
    writeMemory(r.bot, MAIN_MEMORY_FILE, "AFTER\n");
    expect(snapshot.mainMemory.text).toBe("BEFORE\n");
    expect(loadMemorySnapshot(r.bot).mainMemory.text).toBe("AFTER\n");
  });

  test("gives the agents module the prompt and snapshot for a new session", () => {
    const r = rig();
    writeMemory(r.bot, PROFILE_FILE, "PROFILE TEXT\n");
    const memory = sessionMemoryFor(r.bot, { clock: () => 10 });
    expect(memory.bot).toBe("default");
    expect(memory.folder).toBe(r.bot.ownFolder);
    expect(memory.prompt).toBe(memory.snapshot.prompt);
    expect(memory.prompt).toContain("PROFILE TEXT");
  });

  test("ensureMemoryLayout makes the folders and files without overwriting them", () => {
    const root = mkdtempSync(join(tmpdir(), "bots-layout-"));
    roots.push(root);
    const memory = join(root, "memory");
    mkdirSync(memory, { recursive: true });
    writeFileSync(join(memory, MAIN_MEMORY_FILE), "mine\n");
    ensureMemoryLayout(memory);
    expect(readFileSync(join(memory, MAIN_MEMORY_FILE), "utf8")).toBe("mine\n");
    expect(listTopics(root)).toEqual([]);
  });
});

describe("the topic index (L1)", () => {
  function topicAt(r: Rig, name: string, seconds: number, summary = `about ${name}`): void {
    const path = writeMemory(r.bot, `${TOPICS_DIR}/${name}.md`, `---\ndescription: ${summary}\n---\n# ${name}\n`);
    utimesSync(path, seconds, seconds);
  }

  test("lists the most recently changed topic first, by the file's time, then by path", () => {
    const r = rig();
    topicAt(r, "old", 1_000);
    topicAt(r, "new", 3_000);
    topicAt(r, "b-mid", 2_000);
    topicAt(r, "a-mid", 2_000);
    expect(loadMemorySnapshot(r.bot).topics.map((topic) => topic.name)).toEqual(["new", "a-mid", "b-mid", "old"]);
    expect(listTopics(r.bot).map((topic) => topic.name)).toEqual(["new", "a-mid", "b-mid", "old"]);
  });

  test("lists at most 32 topics and says in one line how many more there are", () => {
    const r = rig();
    for (let index = 0; index < TOPIC_INDEX_MOST + 3; index += 1) topicAt(r, `t${String(index).padStart(2, "0")}`, 1_000 + index, "x");
    const snapshot = loadMemorySnapshot(r.bot, { caps: { topicIndex: 100_000 } });
    expect(snapshot.topics).toHaveLength(TOPIC_INDEX_MOST);
    expect(snapshot.topics[0]?.name).toBe("t34");
    expect(snapshot.topicsLeftOut).toBe(3);
    expect(snapshot.topicIndex.split("\n").at(-1)).toBe("[The topic index was cut: 3 more topics are not listed.]");
  });

  test("is cut at its cap in whole lines, the cut line within the cap", () => {
    const r = rig();
    for (let index = 0; index < 10; index += 1) topicAt(r, `topic${index}`, 1_000 + index, "y".repeat(60));
    const snapshot = loadMemorySnapshot(r.bot, { caps: { topicIndex: 400 } });
    expect(Buffer.byteLength(snapshot.topicIndex)).toBeLessThanOrEqual(400);
    const lines = snapshot.topicIndex.split("\n");
    expect(lines.at(-1)).toBe(`[The topic index was cut: ${snapshot.topicsLeftOut} more topics are not listed.]`);
    expect(lines.slice(0, -1)).toEqual(snapshot.topics.map((topic) => topic.line));
    expect(snapshot.topics.length + snapshot.topicsLeftOut).toBe(10);
    expect(snapshot.topics.length).toBeGreaterThan(0);
    // With room for all, no cut line.
    expect(loadMemorySnapshot(r.bot, { caps: { topicIndex: 100_000 } }).topicIndex).not.toContain("was cut");
  });

  test("a dormant topic is not in the index, never loads by itself and is not read as a topic", () => {
    const r = rig();
    topicAt(r, "awake", 1_000);
    writeMemory(r.bot, `${DORMANT_DIR}/sleepy.md`, "# Sleepy\n\nSLEEPING BODY\n");
    const snapshot = loadMemorySnapshot(r.bot);
    expect(snapshot.topics.map((topic) => topic.name)).toEqual(["awake"]);
    expect(snapshot.prompt).not.toContain("Sleepy");
    expect(topicsNamedInMessage(r.bot, "tell me about sleepy")).toEqual([]);
    expect(() => readTopic(r.bot, "sleepy")).toThrow("no topic");
  });
});

describe("topic loading on demand", () => {
  test("a topic's whole text is cut at the topic cap and says so", () => {
    const r = rig();
    writeMemory(r.bot, `${TOPICS_DIR}/long.md`, `# Long\n\n${"z".repeat(DEFAULT_MEMORY_CAPS.topic + 50)}\n`);
    const topic = readTopic(r.bot, "long");
    expect(topic.cut).toBe(true);
    expect(Buffer.byteLength(topic.text)).toBeLessThanOrEqual(DEFAULT_MEMORY_CAPS.topic);
    expect(topic.text).toContain("[memory/topics/long.md was cut at 16384 bytes.]");
    const small = readTopic(r.bot, "long", { topic: 300 });
    expect(Buffer.byteLength(small.text)).toBeLessThanOrEqual(300);
    expect(topicsNamedInMessage(r.bot, "the long one", { topic: 300 })[0]?.text).toBe(small.text);
  });

  test("a topic's whole text loads only when the message names it", () => {
    const r = rig();
    writeMemory(r.bot, `${TOPICS_DIR}/tea.md`, "# Tea\n\nGreen tea brews at 80 degrees.\n");
    writeMemory(r.bot, `${TOPICS_DIR}/travel.md`, "# Travel\n\nLisbon in May.\n");

    expect(topicsNamedInMessage(r.bot, "no topic here")).toEqual([]);
    expect(topicsNamedInMessage(r.bot, "the weather is nice")).toEqual([]);
    const named = topicsNamedInMessage(r.bot, "what do you know about tea?");
    expect(named.map((topic) => topic.name)).toEqual(["tea"]);
    expect(named[0]?.text).toContain("Green tea brews at 80 degrees.");
    expect(named[0]?.text).not.toContain("Lisbon in May.");

    const prompt = sessionMemoryPrompt(r.bot, "tell me about my tea");
    expect(prompt).toContain("[memory/topics/tea.md]");
    expect(prompt).toContain("Green tea brews at 80 degrees.");
    expect(prompt).not.toContain("Lisbon in May.");
    const plain = sessionMemoryPrompt(r.bot, "just say hello");
    expect(plain).not.toContain("Green tea brews at 80 degrees.");
    expect(plain).toContain("just say hello");
  });

  test("the agent can ask for a topic by name, title or path and unsafe names are refused", () => {
    const r = rig();
    writeMemory(r.bot, `${TOPICS_DIR}/tea.md`, "---\ntitle: Tea Time\n---\n# Tea\n\nBrewing notes.\n");
    expect(readTopic(r.bot, "tea").text).toContain("Brewing notes.");
    expect(readTopic(r.bot, "Tea Time").name).toBe("tea");
    expect(readTopic(r.bot, "topics/tea.md").name).toBe("tea");
    expect(() => readTopic(r.bot, "missing")).toThrow("no topic");
    expect(() => readTopic(r.bot, "../profile.md")).toThrow("not a topic name");
    expect(() => readTopic(r.bot, "/etc/passwd")).toThrow("not a topic name");
  });

  test("a topic name cannot reach outside the bot's memory by traversal, an absolute path or a symlink", () => {
    const r = rig();
    writeMemory(r.bot, `${TOPICS_DIR}/inside.md`, "# Inside\n\nSafe text.\n");
    expect(() => readTopic(r.bot, "../x")).toThrow("not a topic name");
    expect(() => readTopic(r.bot, "/tmp/x")).toThrow("not a topic name");
    const outside = join(r.root, "outside.md");
    writeFileSync(outside, "OUTSIDE_SECRET\n");
    symlinkSync(outside, join(r.bot.ownFolder, "memory", TOPICS_DIR, "escaped.md"));
    expect(listTopics(r.bot).map((topic) => topic.name)).toEqual(["inside"]);
    expect(() => readTopic(r.bot, "escaped")).toThrow("no topic");
    expect(JSON.stringify(listTopics(r.bot))).not.toContain("OUTSIDE_SECRET");
  });

  test("a symlinked topics folder is skipped", () => {
    const r = rig();
    const outside = join(r.root, "outside-topics");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "secret.md"), "OUTSIDE_FOLDER_SECRET\n");
    const topics = join(r.bot.ownFolder, "memory", TOPICS_DIR);
    rmSync(topics, { recursive: true, force: true });
    symlinkSync(outside, topics);
    expect(listTopics(r.bot)).toEqual([]);
    expect(topicsNamedInMessage(r.bot, "secret")).toEqual([]);
    expect(() => readTopic(r.bot, "secret")).toThrow("no topic");
    const snapshot = loadMemorySnapshot(r.bot);
    expect(snapshot.topics).toEqual([]);
    expect(snapshot.prompt).not.toContain("OUTSIDE_FOLDER_SECRET");
  });

  test("a Latin topic name matches as a word, not inside another word", () => {
    const r = rig();
    writeMemory(r.bot, `${TOPICS_DIR}/tea.md`, "# Tea\n\nnotes\n");
    expect(topicsNamedInMessage(r.bot, "tea")).toHaveLength(1);
    expect(topicsNamedInMessage(r.bot, "steam")).toEqual([]);
    expect(topicsNamedInMessage(r.bot, "teas")).toEqual([]);
  });

  test("Chinese topic names match inside Chinese text", () => {
    const r = rig();
    writeMemory(r.bot, `${TOPICS_DIR}/记忆.md`, "---\ntitle: 记忆方法\n---\n\n记下来。\n");
    expect(topicsNamedInMessage(r.bot, "说说你的记忆方法")).toHaveLength(1);
  });

  test("a Latin topic name written directly against Chinese text is recognised", () => {
    const r = rig();
    writeMemory(r.bot, `${TOPICS_DIR}/operad.md`, "---\ntitle: Operad\n---\n\nThe project notes.\n");
    const topic = listTopics(r.bot)[0];
    expect(topic).toBeDefined();
    if (topic === undefined) return;
    expect(topicNamedInText(topic, "看下operad的进度")).toBe(true);
    expect(topicsNamedInMessage(r.bot, "看下operad的进度").map((topic) => topic.name)).toEqual([
      "operad",
    ]);
    expect(topicsNamedInMessage(r.bot, "look at _operad_ now").map((topic) => topic.name)).toEqual([
      "operad",
    ]);
    expect(topicsNamedInMessage(r.bot, "operadx")).toEqual([]);
  });
});
