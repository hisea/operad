import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, type Store } from "../../src/store/index.ts";
import {
  BOT_TEXT_FILE,
  MAIN_MEMORY_FILE,
  MEMORY_BOT_TEXT_MAX,
  MEMORY_MAIN_MAX,
  MEMORY_PROFILE_MAX,
  PROFILE_FILE,
  TOPICS_DIR,
  botMemorySnapshot,
  createBot,
  ensureMemoryLayout,
  knowledgeBaseDirectory,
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
    expect(readFileSync(join(bot.ownFolder, "memory", PROFILE_FILE), "utf8")).toContain("Profile");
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
    expect(knowledgeBaseDirectory("/home/person/operad")).toBe("/home/person/operad/wiki");
    expect(knowledgeBaseDirectory("/home/person/operad", { wikiDir: "notes" })).toBe(
      "/home/person/operad/notes",
    );
    expect(knowledgeBaseDirectory("/home/person/operad", { wikiDir: "~/vault" }, "/home/person")).toBe(
      "/home/person/vault",
    );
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
    writeMemory(r.bot, `${TOPICS_DIR}/travel.md`, "# Travel\n\nBODY OF TRAVEL\n");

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

  test("each layer is cut at its cap and says so", () => {
    const r = rig();
    writeMemory(r.bot, PROFILE_FILE, "p".repeat(MEMORY_PROFILE_MAX + 100));
    writeMemory(r.bot, BOT_TEXT_FILE, "b".repeat(MEMORY_BOT_TEXT_MAX + 100));
    writeMemory(r.bot, MAIN_MEMORY_FILE, "m".repeat(MEMORY_MAIN_MAX + 100));
    const snapshot = botMemorySnapshot(r.bot);
    expect(snapshot.profile.cut).toBe(true);
    expect([...snapshot.profile.text].length).toBeLessThanOrEqual(MEMORY_PROFILE_MAX);
    expect(snapshot.profile.text).toContain(`was cut at ${MEMORY_PROFILE_MAX} characters.`);
    expect(snapshot.botText.text).toContain(`was cut at ${MEMORY_BOT_TEXT_MAX} characters.`);
    expect(snapshot.mainMemory.text).toContain(`was cut at ${MEMORY_MAIN_MAX} characters.`);
    expect(snapshot.profile.originalChars).toBe(MEMORY_PROFILE_MAX + 100);
    expect(snapshot.botText.cut).toBe(true);
    expect(snapshot.mainMemory.cut).toBe(true);
  });

  test("a cap can be given per layer, and a missing file is an empty layer", () => {
    const r = rig();
    writeMemory(r.bot, MAIN_MEMORY_FILE, "0123456789".repeat(20));
    rmSync(join(r.bot.ownFolder, "memory", PROFILE_FILE));
    const snapshot = loadMemorySnapshot(r.bot, { maxChars: { mainMemory: 50 } });
    expect(snapshot.mainMemory.cut).toBe(true);
    expect([...snapshot.mainMemory.text].length).toBeLessThanOrEqual(50);
    expect(snapshot.profile.text).toBe("");
    expect(snapshot.profile.cut).toBe(false);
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

describe("topic loading on demand", () => {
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
