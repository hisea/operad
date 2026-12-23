/** A bot adds a folder as a project, or takes one out of the list, by asking the person once in its chat. */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ADD_CHOICE,
  ADD_QUESTION,
  saveBot,
  createSessionToken,
  DONT_ADD_CHOICE,
  FakeAdapter,
  openChats,
  getProjectRequest,
  listProjectRequests,
  openStore,
  KEEP_CHOICE,
  openProjectQuestions,
  recoverProjectRequests,
  REMOVE_CHOICE,
  REMOVE_QUESTION,
  requestWorld,
  planRemove,
  SecretMask,
  type Bot,
  type ModelAnswer,
  type ModelCatalog,
  type ProjectQuestions,
  defaultAccess,
  withAccessLevel,
} from "../../src/index.ts";
import { commitFile, git } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { httpFixture } from "./http-support.ts";
import { call, fixture, ok, post, refused, type Fixture, chatTexts } from "./support.ts";

afterAll(cleanupTempRoots);

let open: Fixture | undefined;

afterEach(async () => {
  await open?.stop();
  open = undefined;
});

interface World extends Fixture {
  readonly ada: Bot;
  readonly token: string;
  readonly lead: string;
  readonly homeFolder: string;
  readonly questions: ProjectQuestions;
}

async function world(mask?: SecretMask, models?: ModelCatalog): Promise<World> {
  const f = await fixture({ ...(mask === undefined ? {} : { mask }), ...(models === undefined ? {} : { models }) });
  open = f;
  const home = join(f.root, "home");
  mkdirSync(home, { recursive: true });
  const ada = saveBot({ store: f.store, home }, { name: "ada", agent: "fake" });
  const questions = openProjectQuestions({
    store: f.store,
    chats: f.chats,
    served: () => f.served,
    home,
    agentNames: ["fake", "claude", "pi"],
    ...(models === undefined ? {} : { models }),
    log: (line) => f.logged.push(line),
  });
  f.chats.open({ id: "bot-ada", agent: "fake", folder: ada.folder });
  const token = createSessionToken(f.store, { session: "bot:ada", projects: [], bot: "ada" }).token;
  const lead = createSessionToken(f.store, { session: "lead", projects: ["alpha"] }).token;
  return Object.assign(f, { ada, token, lead, homeFolder: home, questions });
}

/** A git repository with one commit, in a folder of the test's root. */
function repository(f: Fixture, name: string, files: Record<string, string> = {}): string {
  const folder = join(f.root, name);
  mkdirSync(folder, { recursive: true });
  git(folder, ["init", "-q", "-b", "main"]);
  git(folder, ["config", "user.name", "test"]);
  git(folder, ["config", "user.email", "test@example.com"]);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(folder, file, ".."), { recursive: true });
    writeFileSync(join(folder, file), text);
  }
  commitFile(folder, "start.txt");
  return realpathSync(folder);
}

const CHILD = join(import.meta.dir, "..", "fixtures", "project-request-kill-child.ts");

// A git repository with one commit, in a folder of its own under `root`.
function repositoryIn(root: string, name: string): string {
  const folder = join(root, name);
  mkdirSync(folder, { recursive: true });
  git(folder, ["init", "-q", "-b", "main"]);
  git(folder, ["config", "user.name", "test"]);
  git(folder, ["config", "user.email", "test@example.com"]);
  commitFile(folder, "start.txt");
  return realpathSync(folder);
}

const OWN = { agent: "claude", model: "opus", test_command: "bun test" };

/** What the fake model catalog says of claude's opus. */
const OPUS_NAMED: ModelCatalog = {
  read: (agent: string): ModelAnswer =>
    agent === "claude" ? { kind: "listed", models: [{ value: "opus", displayName: "Opus 5.6" }] } : { kind: "waiting" },
};

async function asked(f: Fixture, chat = "bot-ada") {
  const question = ((await f.chats.get(chat))?.pending ?? [])[0];
  if (question === undefined) throw new Error("no question");
  return question;
}

function listed(f: World): Record<string, { path: string }> {
  const file = join(f.homeFolder, "projects.json");
  if (!existsSync(file)) return {};
  return (JSON.parse(readFileSync(file, "utf8")) as { projects?: Record<string, { path: string }> }).projects ?? {};
}

describe("proposing a project", () => {
  test("asks once with the folder, the command and the agent as they will be written, and writes nothing", async () => {
    const f = await world();
    const folder = repository(f, "harbor");
    const receipt = await ok(f, "add_project", { folder, ...OWN }, f.token);
    expect(receipt).toMatchObject({ asked: true, waits_for: "person", project: "harbor", folder, settings_file: "new" });
    expect(String(receipt.note)).toContain("nothing is committed");
    const question = await asked(f);
    expect(question.id).toBe(receipt.question as string);
    expect(question.prompt.split("\n")[0]).toBe(ADD_QUESTION);
    expect(question.details?.slice(0, 3)).toEqual([
      { label: "Folder", value: folder },
      { label: "Test command", value: "bun test" },
      { label: "Agent", value: "claude · opus" },
    ]);
    const file = question.details?.[3];
    expect(file?.label).toBe(".operad/project.json");
    expect(question.prompt).toContain(`Folder: ${folder}`);
    expect(question.choices?.map((choice) => choice.label)).toEqual([ADD_CHOICE, DONT_ADD_CHOICE]);
    expect(question.freeText).toBe(true);
    expect(existsSync(join(f.homeFolder, "projects.json"))).toBe(false);
    expect(existsSync(join(folder, ".operad", "project.json"))).toBe(false);
  });

  test("the Agent detail shows the display name the agent gives, while the settings file keeps the raw value", async () => {
    const f = await world(undefined, OPUS_NAMED);
    const folder = repository(f, "lantern");
    await ok(f, "add_project", { folder, ...OWN }, f.token);
    const question = await asked(f);
    expect(question.details?.find((detail) => detail.label === "Agent")).toEqual({ label: "Agent", value: "claude · Opus 5.6" });
    const file = question.details?.find((detail) => detail.label === ".operad/project.json")?.value ?? "";
    expect(JSON.parse(file)).toEqual({ checks: ["bun test"], queues: { default: { agents: [{ agent: "claude", models: ["opus"] }], places: 1 } } });
    await f.chats.answerQuestion("bot-ada", question.id, { choices: [ADD_CHOICE] });
    expect(JSON.parse(readFileSync(join(folder, ".operad", "project.json"), "utf8"))).toMatchObject({
      queues: { default: { agents: [{ agent: "claude", models: ["opus"] }] } },
    });
  });

  test("a bot that has only a topic chat is asked in that chat", async () => {
    const f = await world();
    const topic = "bot-ada.telegram-555-7";
    f.chats.open({ id: topic, agent: "fake", folder: f.ada.folder });
    const token = createSessionToken(f.store, { session: "bot:ada.telegram-555-7", projects: [], bot: "ada" }).token;
    const folder = repository(f, "harbor");
    const receipt = await ok(f, "add_project", { folder, ...OWN }, token);
    expect(receipt).toMatchObject({ asked: true, waits_for: "person" });
    expect((await asked(f, topic)).id).toBe(receipt.question as string);
    expect((await f.chats.get("bot-ada"))?.pending).toHaveLength(0);
    await f.chats.answerQuestion(topic, receipt.question as string, { choices: [DONT_ADD_CHOICE] });
    expect((await chatTexts(f, topic, 1))[0]).toBe("Not added: " + folder + ".");
    expect((await f.chats.get("bot-ada"))?.messages).toHaveLength(0);
  });

  test("Add writes the list and the settings file as shown, leaves the repository uncommitted, and tells the bot", async () => {
    const f = await world();
    const folder = repository(f, "harbor");
    const before = git(folder, ["rev-parse", "HEAD"]);
    await ok(f, "add_project", { folder, ...OWN }, f.token);
    const question = await asked(f);
    const shown = question.details?.[3]?.value ?? "";
    expect(await f.chats.answerQuestion("bot-ada", question.id, { choices: [ADD_CHOICE] })).toBe(true);
    const messages = await chatTexts(f, "bot-ada", 1);
    expect(messages[0]).toContain("Added: project harbor");
    expect(messages[0]).toContain("is a new file in that repository and nothing is committed there");
    expect(listed(f)).toEqual({ harbor: { path: folder } });
    expect(readFileSync(join(folder, ".operad", "project.json"), "utf8").trimEnd()).toBe(shown);
    expect(JSON.parse(shown)).toEqual({
      checks: ["bun test"],
      queues: { default: { agents: [{ agent: "claude", models: ["opus"] }], places: 1 } },
    });
    expect(git(folder, ["rev-parse", "HEAD"])).toBe(before);
    expect(git(folder, ["status", "--porcelain"])).toContain(".operad/");
    expect(getProjectRequest(f.store, question.id)?.state).toBe("applied");
  });

  test("a secret of any running session is masked in the request, the question and the line the bot is told", async () => {
    const mask = new SecretMask();
    const secret = "s3cret-value-9f2c";
    mask.begin("a session of some bot", [secret]);
    const f = await world(mask);
    const folder = repository(f, "harbor");
    await ok(f, "add_project", { folder, name: "harbor", agent: "claude", model: "opus", test_command: `bun test --key ${secret}` }, f.token);
    const question = await asked(f);
    expect(question.details?.[1]).toEqual({ label: "Test command", value: "bun test --key ***" });
    expect(question.prompt).not.toContain(secret);
    expect(await f.chats.answerQuestion("bot-ada", question.id, { choices: [ADD_CHOICE] })).toBe(true);
    const messages = await chatTexts(f, "bot-ada", 1);
    expect(messages[0]).toContain("Added: project harbor");
    expect(JSON.stringify(f.store.readSync({}))).not.toContain(secret);
    expect(JSON.stringify(await f.chats.get("bot-ada"))).not.toContain(secret);
    expect(readFileSync(join(folder, ".operad", "project.json"), "utf8")).toContain("bun test --key ***");
  });

  test("a secret in the person's answer is masked in the fact that ends the question", async () => {
    const mask = new SecretMask();
    const secret = "s3cret-value-9f2c";
    mask.begin("a session of some bot", [secret]);
    const f = await world(mask);
    const folder = repository(f, "harbor");
    await ok(f, "add_project", { folder, ...OWN }, f.token);
    const question = await asked(f);
    expect(await f.chats.answerQuestion("bot-ada", question.id, { choices: [ADD_CHOICE], text: `with ${secret}` })).toBe(true);
    expect(getProjectRequest(f.store, question.id)?.state).toBe("applied");
    expect(JSON.stringify(f.store.readSync({}))).not.toContain(secret);
    expect(JSON.stringify(await f.chats.get("bot-ada"))).not.toContain(secret);
  });

  test("Don't add writes nothing, and the bot is told", async () => {
    const f = await world();
    const folder = repository(f, "harbor");
    await ok(f, "add_project", { folder, ...OWN }, f.token);
    const question = await asked(f);
    await f.chats.answerQuestion("bot-ada", question.id, { choices: [DONT_ADD_CHOICE] });
    expect((await chatTexts(f, "bot-ada", 1))[0]).toBe(`Not added: ${folder}.`);
    expect(existsSync(join(f.homeFolder, "projects.json"))).toBe(false);
    expect(existsSync(join(folder, ".operad"))).toBe(false);
    expect(getProjectRequest(f.store, question.id)?.state).toBe("declined");
  });

  test("a main branch that is not main is written into the new file", async () => {
    const f = await world();
    const folder = repository(f, "old");
    git(folder, ["branch", "-m", "master"]);
    await ok(f, "add_project", { folder, ...OWN }, f.token);
    expect(JSON.parse((await asked(f)).details?.[3]?.value ?? "{}")).toMatchObject({ mainBranch: "master" });
  });

  test("a folder with its own settings file keeps it, shows it, and ignores the proposed agent", async () => {
    const f = await world();
    const own = `${JSON.stringify({ checks: ["make test"], queues: { default: { agents: ["pi"], places: 2 } } }, null, 2)}\n`;
    const folder = repository(f, "kept", { ".operad/project.json": own });
    const receipt = await ok(f, "add_project", { folder, ...OWN }, f.token);
    expect(receipt.settings_file).toBe("kept");
    const question = await asked(f);
    expect(question.details).toEqual([
      { label: "Folder", value: folder },
      { label: "Test command", value: "make test" },
      { label: "Agent", value: "pi" },
      { label: ".operad/project.json", value: own.trimEnd() },
    ]);
    await f.chats.answerQuestion("bot-ada", question.id, { choices: [ADD_CHOICE] });
    expect((await chatTexts(f, "bot-ada", 1))[0]).toContain("Its own .operad/project.json was kept as it was.");
    expect(readFileSync(join(folder, ".operad", "project.json"), "utf8")).toBe(own);
    expect(listed(f)).toEqual({ kept: { path: folder } });
  });

  test("a project with no settings file is shown with the agent the home's default agents would take first", async () => {
    const f = await world();
    const folder = repository(f, "plain");
    writeFileSync(join(f.homeFolder, "projects.json"), JSON.stringify({ projects: { plain: { path: folder } } }));
    const asked = requestWorld(f.homeFolder, () => [], ["claude", "codex"], undefined, () => "codex");
    expect(planRemove("plain", asked).agent).toBe("codex");
  });

  test("a folder whose settings file is empty or only white space is refused before anything is asked", async () => {
    const f = await world();
    for (const [name, text] of [["empty-kept", ""], ["blank-kept", " \n\t"]] as const) {
      const folder = repository(f, name, { ".operad/project.json": text });
      const said = await refused(f, "add_project", { folder, ...OWN }, f.token);
      expect(said).toContain(".operad/project.json in the folder is not valid JSON:");
      expect((await f.chats.get("bot-ada"))?.pending).toEqual([]);
      expect(existsSync(join(f.homeFolder, "projects.json"))).toBe(false);
      expect(readFileSync(join(folder, ".operad", "project.json"), "utf8")).toBe(text);
    }
  });

  test("a link is resolved and the person sees the real path", async () => {
    const f = await world();
    const folder = repository(f, "real");
    const link = join(f.root, "link");
    symlinkSync(folder, link);
    const receipt = await ok(f, "add_project", { folder: link, name: "linked", ...OWN }, f.token);
    expect(receipt.folder).toBe(folder);
    expect((await asked(f)).details?.[0]).toEqual({ label: "Folder", value: folder });
  });
});

describe("what is refused before anyone is asked", () => {
  async function refusedWith(f: World, args: Record<string, unknown>): Promise<string> {
    const text = await refused(f, "add_project", args, f.token);
    expect((await f.chats.get("bot-ada"))?.pending).toEqual([]);
    expect(existsSync(join(f.homeFolder, "projects.json"))).toBe(false);
    return text;
  }

  test("a folder that is not there", async () => {
    const f = await world();
    expect(await refusedWith(f, { folder: join(f.root, "nowhere"), ...OWN })).toContain("does not exist");
  });

  test("a folder that is not a git repository", async () => {
    const f = await world();
    const folder = join(f.root, "plain");
    mkdirSync(folder);
    expect(await refusedWith(f, { folder, ...OWN })).toContain("is not a git repository");
  });

  test("a repository with no commit", async () => {
    const f = await world();
    const folder = join(f.root, "empty");
    mkdirSync(folder);
    git(folder, ["init", "-q", "-b", "main"]);
    expect(await refusedWith(f, { folder, ...OWN })).toContain("has no commit yet");
  });

  test("a folder inside a repository is not the repository", async () => {
    const f = await world();
    const folder = repository(f, "outer");
    mkdirSync(join(folder, "inner"));
    expect(await refusedWith(f, { folder: join(folder, "inner"), ...OWN })).toContain("not a git repository");
  });

  test("a folder that is a project already, by its folder or its name", async () => {
    const f = await world();
    expect(await refusedWith(f, { folder: realpathSync(join(f.root, "alpha")), name: "zzz", ...OWN })).toContain(
      'is a project already, named "alpha"',
    );
    const folder = repository(f, "fresh");
    expect(await refusedWith(f, { folder, name: "alpha", ...OWN })).toContain('a project named "alpha"');
    writeFileSync(join(f.homeFolder, "projects.json"), JSON.stringify({ projects: { listed: { path: folder } } }));
    expect(await refused(f, "add_project", { folder, ...OWN }, f.token)).toContain('is a project already, named "listed"');
    expect(await refused(f, "add_project", { folder: repository(f, "other"), name: "listed", ...OWN }, f.token)).toContain(
      'a project named "listed"',
    );
  });

  test("a folder inside operad's own folder", async () => {
    const f = await world();
    const folder = join(f.homeFolder, "inside");
    mkdirSync(folder);
    git(folder, ["init", "-q", "-b", "main"]);
    git(folder, ["config", "user.name", "test"]);
    git(folder, ["config", "user.email", "test@example.com"]);
    commitFile(folder, "start.txt");
    expect(await refused(f, "add_project", { folder, ...OWN }, f.token)).toContain("inside operad's own folder");
  });

  test("a folder inside another project's worktrees", async () => {
    const f = await world();
    const folder = join(f.root, "alpha", ".operad-worktrees", "t1");
    mkdirSync(folder, { recursive: true });
    git(folder, ["init", "-q", "-b", "main"]);
    git(folder, ["config", "user.name", "test"]);
    git(folder, ["config", "user.email", "test@example.com"]);
    commitFile(folder, "start.txt");
    expect(await refused(f, "add_project", { folder, ...OWN }, f.token)).toContain('inside the worktrees of project "alpha"');
  });

  test("a linked worktree of a repository", async () => {
    const f = await world();
    const main = repository(f, "main-repo");
    const tree = join(f.root, "linked-tree");
    git(main, ["worktree", "add", "-q", "-b", "other", tree]);
    expect(await refused(f, "add_project", { folder: tree, ...OWN }, f.token)).toContain("linked worktree");
  });

  test("settings that break the schema or name an agent the server lacks, and a file of the folder that is refused", async () => {
    const f = await world();
    const folder = repository(f, "harbor");
    expect(await refusedWith(f, { folder, ...OWN, agent: "nobody" })).toContain("the agent is one of: fake, claude, pi");
    expect(await refusedWith(f, { folder, agent: "claude" })).toContain("name the agent and the model");
    const broken = repository(f, "broken", { ".operad/project.json": "{ nope" });
    expect(await refusedWith(f, { folder: broken, ...OWN })).toContain("is not valid JSON");
    const odd = repository(f, "odd", { ".operad/project.json": JSON.stringify({ queues: { default: { agents: ["pi"], places: 0 } } }) });
    expect(await refusedWith(f, { folder: odd, ...OWN })).toContain("breaks project.schema.json");
    expect(await refusedWith(f, { folder: "relative/path", ...OWN })).toContain("name the folder whole");
    expect(await refusedWith(f, { folder: repository(f, "bad name"), name: "bad name", ...OWN })).toContain("is not a project name");
  });

  test("a kept file that only the schema refuses is refused before anything is asked, with the schema's own lines", async () => {
    const f = await world();
    const own = JSON.stringify({ checks: ["make test"], surprise: true, queues: { default: { agents: ["pi"], places: 1 } } });
    const folder = repository(f, "kept", { ".operad/project.json": own });
    const text = await refusedWith(f, { folder, ...OWN });
    expect(text).toContain(".operad/project.json in the folder breaks project.schema.json");
    expect(text).toContain("surprise");
    expect(listProjectRequests(f.store, "pending")).toEqual([]);
    expect(existsSync(join(f.homeFolder, "projects.json"))).toBe(false);
  });

  test("only a bot's own session may call it", async () => {
    const f = await world();
    const folder = repository(f, "harbor");
    await expect(call(f, "add_project", { folder, ...OWN }, f.lead)).rejects.toThrow('unknown tool "add_project"');
    await expect(call(f, "remove_project", { project: "alpha" }, f.lead)).rejects.toThrow('unknown tool "remove_project"');
    expect((await f.chats.get("bot-ada"))?.pending).toEqual([]);
  });
});

describe("the question cannot be skipped or relayed", () => {
  test("a bot with full access is asked all the same, and a relayed or skipped answer writes nothing", async () => {
    const f = await world();
    const folder = repository(f, "harbor");
    f.chats.configure("bot-ada", { agent: "fake", folder: f.ada.folder, access: withAccessLevel(defaultAccess(), "full") });
    expect((await f.chats.get("bot-ada"))?.access.level).toBe("full");
    await ok(f, "add_project", { folder, ...OWN }, f.token);
    const question = await asked(f);
    expect(await f.chats.answerQuestion("bot-ada", question.id, { choices: [ADD_CHOICE] }, { relayedBy: "session" })).toBe(false);
    expect(existsSync(join(f.homeFolder, "projects.json"))).toBe(false);
    expect((await f.chats.get("bot-ada"))?.pending).toHaveLength(1);
    // Any answer that is not Add is a refusal.
    await f.chats.answerQuestion("bot-ada", question.id, { skipped: true });
    expect(existsSync(join(f.homeFolder, "projects.json"))).toBe(false);
    expect(getProjectRequest(f.store, question.id)?.state).toBe("declined");
  });

  test("a bot is not offered answer_question", async () => {
    const f = await world();
    await expect(call(f, "answer_question", { task: "x", question: "y", allow: true }, f.token)).rejects.toThrow(
      'unknown tool "answer_question"',
    );
  });
});

describe("what the person writes in the answer field", () => {
  test("adds nothing, whatever it says, and goes to the bot as their answer; the bot may ask again with a changed request", async () => {
    const f = await world();
    const folder = repository(f, "harbor");
    let count = 0;
    for (const written of ["yes", "Add", "add this project", "Add\n"]) {
      await ok(f, "add_project", { folder, ...OWN }, f.token);
      const question = await asked(f);
      expect(await f.chats.answerQuestion("bot-ada", question.id, { text: written })).toBe(true);
      count += 1;
      const told = (await chatTexts(f, "bot-ada", count))[count - 1] ?? "";
      expect(told).toBe(`Not added: ${folder}. The person wrote: ${JSON.stringify(written.trim())}`);
      expect(existsSync(join(f.homeFolder, "projects.json"))).toBe(false);
      expect(existsSync(join(folder, ".operad"))).toBe(false);
      expect(getProjectRequest(f.store, question.id)?.state).toBe("declined");
      expect((await f.chats.get("bot-ada"))?.pending).toEqual([]);
    }
    // The bot asks again with the change the person asked for, and the person's Add writes it.
    await ok(f, "add_project", { folder, ...OWN, test_command: "make test" }, f.token);
    const again = await asked(f);
    expect(again.details?.[1]).toEqual({ label: "Test command", value: "make test" });
    await f.chats.answerQuestion("bot-ada", again.id, { choices: [ADD_CHOICE] });
    expect((await chatTexts(f, "bot-ada", count + 1))[count]).toContain("Added: project harbor");
    expect(JSON.parse(readFileSync(join(folder, ".operad", "project.json"), "utf8"))).toMatchObject({ checks: ["make test"] });
  });

  test("removes nothing either, also when it says Remove", async () => {
    const f = await world();
    writeFileSync(join(f.homeFolder, "projects.json"), JSON.stringify({ projects: { alpha: { path: join(f.root, "alpha") } } }));
    await ok(f, "remove_project", { project: "alpha" }, f.token);
    const question = await asked(f);
    expect(question.freeText).toBe(true);
    await f.chats.answerQuestion("bot-ada", question.id, { text: "Remove" });
    expect((await chatTexts(f, "bot-ada", 1))[0]).toBe('Not removed: alpha. The person wrote: "Remove"');
    expect(listed(f)).toHaveProperty("alpha");
  });

  test("an Add that comes with a note adds, and the note goes to the bot", async () => {
    const f = await world();
    const folder = repository(f, "harbor");
    await ok(f, "add_project", { folder, ...OWN }, f.token);
    await f.chats.answerQuestion("bot-ada", (await asked(f)).id, { choices: [ADD_CHOICE], text: "good" });
    const told = (await chatTexts(f, "bot-ada", 1))[0] ?? "";
    expect(told).toContain("Added: project harbor");
    expect(told).toContain('The person wrote: "good"');
  });
});

describe("what was shown is what is written", () => {
  test("a settings file that changed after the question writes nothing, and the bot is told to ask again", async () => {
    const f = await world();
    const folder = repository(f, "harbor");
    await ok(f, "add_project", { folder, ...OWN }, f.token);
    mkdirSync(join(folder, ".operad"));
    writeFileSync(join(folder, ".operad", "project.json"), "{}\n");
    const question = await asked(f);
    await f.chats.answerQuestion("bot-ada", question.id, { choices: [ADD_CHOICE] });
    const told = (await chatTexts(f, "bot-ada", 1))[0] ?? "";
    expect(told).toContain("Not added:");
    expect(told).toContain("changed after it was shown");
    expect(told).toContain("Ask again");
    expect(readFileSync(join(folder, ".operad", "project.json"), "utf8")).toBe("{}\n");
    expect(existsSync(join(f.homeFolder, "projects.json"))).toBe(false);
    expect(getProjectRequest(f.store, question.id)?.state).toBe("out-of-date");
  });

  test("projects.json broken after the question writes nothing, and the bot is told why", async () => {
    const f = await world();
    const folder = repository(f, "harbor");
    await ok(f, "add_project", { folder, ...OWN }, f.token);
    const question = await asked(f);
    writeFileSync(join(f.homeFolder, "projects.json"), "{ broken");
    await f.chats.answerQuestion("bot-ada", question.id, { choices: [ADD_CHOICE] });
    const told = (await chatTexts(f, "bot-ada", 1))[0] ?? "";
    expect(told).toContain("Not added:");
    expect(told).toContain("projects.json is not valid JSON");
    expect(readFileSync(join(f.homeFolder, "projects.json"), "utf8")).toBe("{ broken");
    expect(existsSync(join(folder, ".operad"))).toBe(false);
    expect(getProjectRequest(f.store, question.id)?.state).toBe("out-of-date");
  });

  test("a kept file that changed after the question writes nothing", async () => {
    const f = await world();
    const own = JSON.stringify({ queues: { default: { agents: ["pi"], places: 1 } } });
    const folder = repository(f, "kept", { ".operad/project.json": own });
    await ok(f, "add_project", { folder }, f.token);
    writeFileSync(join(folder, ".operad", "project.json"), `${own}\n`);
    await f.chats.answerQuestion("bot-ada", (await asked(f)).id, { choices: [ADD_CHOICE] });
    expect((await chatTexts(f, "bot-ada", 1))[0]).toContain("changed after it was shown");
    expect(existsSync(join(f.homeFolder, "projects.json"))).toBe(false);
  });

  test("the same id and path listed by hand after the question writes nothing, and the bot is told to ask again", async () => {
    const f = await world();
    const folder = repository(f, "harbor");
    await ok(f, "add_project", { folder, ...OWN }, f.token);
    const question = await asked(f);
    const byHand = JSON.stringify({ projects: { harbor: { path: folder } } });
    writeFileSync(join(f.homeFolder, "projects.json"), byHand);
    await f.chats.answerQuestion("bot-ada", question.id, { choices: [ADD_CHOICE] });
    const told = (await chatTexts(f, "bot-ada", 1))[0] ?? "";
    expect(told).toContain('a project named "harbor" already');
    expect(told).toContain("Ask again");
    expect(readFileSync(join(f.homeFolder, "projects.json"), "utf8")).toBe(byHand);
    expect(existsSync(join(folder, ".operad"))).toBe(false);
    expect(getProjectRequest(f.store, question.id)?.state).toBe("out-of-date");
  });

  test("a folder that became a project meanwhile writes nothing", async () => {
    const f = await world();
    const folder = repository(f, "harbor");
    await ok(f, "add_project", { folder, ...OWN }, f.token);
    writeFileSync(join(f.homeFolder, "projects.json"), JSON.stringify({ projects: { other: { path: folder } } }));
    await f.chats.answerQuestion("bot-ada", (await asked(f)).id, { choices: [ADD_CHOICE] });
    expect((await chatTexts(f, "bot-ada", 1))[0]).toContain("is a project already");
    expect(existsSync(join(folder, ".operad", "project.json"))).toBe(false);
  });

  test("another repository put at the same path writes nothing, and the bot is told to ask again", async () => {
    const f = await world();
    const folder = repository(f, "harbor");
    await ok(f, "add_project", { folder, ...OWN }, f.token);
    // The first repository is kept where it was, so the new one cannot take its inode.
    renameSync(folder, `${folder}-old`);
    repository(f, "harbor");
    expect(existsSync(join(folder, ".operad"))).toBe(false);
    await f.chats.answerQuestion("bot-ada", (await asked(f)).id, { choices: [ADD_CHOICE] });
    const told = (await chatTexts(f, "bot-ada", 1))[0] ?? "";
    expect(told).toContain("is not the folder that was shown");
    expect(told).toContain("Ask again");
    expect(existsSync(join(f.homeFolder, "projects.json"))).toBe(false);
    expect(existsSync(join(folder, ".operad"))).toBe(false);
    expect(existsSync(join(`${folder}-old`, ".operad"))).toBe(false);
  });

  test("a folder that is gone writes nothing", async () => {
    const f = await world();
    const folder = repository(f, "harbor");
    await ok(f, "add_project", { folder, ...OWN }, f.token);
    await Bun.$`rm -rf ${folder}`.quiet();
    await f.chats.answerQuestion("bot-ada", (await asked(f)).id, { choices: [ADD_CHOICE] });
    expect((await chatTexts(f, "bot-ada", 1))[0]).toContain("is gone");
    expect(existsSync(join(f.homeFolder, "projects.json"))).toBe(false);
  });

  test("the other entries of projects.json stay", async () => {
    const f = await world();
    writeFileSync(join(f.homeFolder, "projects.json"), JSON.stringify({ projects: { old: { path: join(f.root, "alpha") } } }));
    const folder = repository(f, "harbor");
    await ok(f, "add_project", { folder, ...OWN }, f.token);
    await f.chats.answerQuestion("bot-ada", (await asked(f)).id, { choices: [ADD_CHOICE] });
    await chatTexts(f, "bot-ada", 1);
    expect(listed(f)).toEqual({ old: { path: join(f.root, "alpha") }, harbor: { path: folder } });
  });
});

describe("after a restart", () => {
  test("a server killed after the answer and before the write finishes it, and drops the question nobody answered", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    const done = repositoryIn(root, "answered-folder");
    const dropped = repositoryIn(root, "dropped-folder");
    const storePath = join(root, "store.sqlite");
    const child = Bun.spawn(["bun", CHILD, storePath, home, done, dropped], { stdout: "ignore", stderr: "pipe" });
    await child.exited;
    expect(child.signalCode).toBe("SIGKILL");
    expect(existsSync(join(home, "projects.json"))).toBe(false);
    expect(existsSync(join(done, ".operad", "project.json"))).toBe(false);
    const store = openStore({ path: storePath });
    try {
      const world_ = requestWorld(home, () => [], ["fake"]);
      const recovered = recoverProjectRequests({ store, world: world_ });
      expect(recovered.finished.map((item) => item.result.outcome)).toEqual(["applied"]);
      expect(recovered.expired.map((item) => item.path)).toEqual([dropped]);
      const file = JSON.parse(readFileSync(join(home, "projects.json"), "utf8")) as { projects: Record<string, { path: string }> };
      expect(file.projects).toEqual({ "answered-folder": { path: done } });
      expect(JSON.parse(readFileSync(join(done, ".operad", "project.json"), "utf8"))).toMatchObject({ checks: ["true"] });
      expect(existsSync(join(dropped, ".operad"))).toBe(false);
      expect(recoverProjectRequests({ store, world: world_ })).toEqual({ finished: [], expired: [] });
    } finally {
      store.close();
    }
  });

  test("a server killed between the settings file and projects.json leaves only the settings file, and finishes the list at the restart", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    const done = repositoryIn(root, "answered-folder");
    const dropped = repositoryIn(root, "dropped-folder");
    const storePath = join(root, "store.sqlite");
    const child = Bun.spawn(["bun", CHILD, storePath, home, done, dropped, "between"], { stdout: "ignore", stderr: "pipe" });
    await child.exited;
    expect(child.signalCode).toBe("SIGKILL");
    // The file nobody serves is there; no project is listed without it.
    expect(JSON.parse(readFileSync(join(done, ".operad", "project.json"), "utf8"))).toMatchObject({ checks: ["true"] });
    expect(existsSync(join(home, "projects.json"))).toBe(false);
    const store = openStore({ path: storePath });
    try {
      const recovered = recoverProjectRequests({ store, world: requestWorld(home, () => [], ["fake"]) });
      expect(recovered.finished.map((item) => item.result)).toEqual([{ outcome: "applied", wroteSettings: true }]);
      const file = JSON.parse(readFileSync(join(home, "projects.json"), "utf8")) as { projects: Record<string, { path: string }> };
      expect(file.projects).toEqual({ "answered-folder": { path: done } });
    } finally {
      store.close();
    }
  });

  test("one broken request at the restart does not stop the others", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    const done = repositoryIn(root, "answered-folder");
    const dropped = repositoryIn(root, "dropped-folder");
    const storePath = join(root, "store.sqlite");
    const child = Bun.spawn(["bun", CHILD, storePath, home, done, dropped], { stdout: "ignore", stderr: "pipe" });
    await child.exited;
    expect(child.signalCode).toBe("SIGKILL");
    // The list is broken while the server is down: the answered request cannot be finished, the unanswered one still ends.
    writeFileSync(join(home, "projects.json"), "{ broken");
    const store = openStore({ path: storePath });
    try {
      const recovered = recoverProjectRequests({ store, world: requestWorld(home, () => [], ["fake"]) });
      expect(recovered.finished.map((item) => item.result.outcome)).toEqual(["out-of-date"]);
      expect(recovered.expired.map((item) => item.path)).toEqual([dropped]);
      expect(existsSync(join(done, ".operad"))).toBe(false);
      expect(listProjectRequests(store, "approved")).toEqual([]);
    } finally {
      store.close();
    }
  });

  // Starts the child, which kills itself at `killAt`, and gives what it left.
  async function killed(killAt: string, kind: "add" | "remove"): Promise<{ root: string; home: string; done: string; storePath: string }> {
    const root = await tempRoot();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    const done = repositoryIn(root, "answered-folder");
    const dropped = repositoryIn(root, "dropped-folder");
    if (kind === "remove") writeFileSync(join(home, "projects.json"), JSON.stringify({ projects: { "answered-folder": { path: done } } }));
    const storePath = join(root, "store.sqlite");
    const child = Bun.spawn(["bun", CHILD, storePath, home, done, dropped, killAt, kind], { stdout: "ignore", stderr: "pipe" });
    await child.exited;
    expect(child.signalCode).toBe("SIGKILL");
    return { root, home, done, storePath };
  }

  // The server starting again: what the bot's chat says after the requests are finished.
  async function restarted(storePath: string, home: string): Promise<{ lines: string[]; state: (id: string) => string | undefined }> {
    const store = openStore({ path: storePath });
    const chats = openChats({ store, adapters: [new FakeAdapter("fake")] });
    try {
      await openProjectQuestions({ store, chats, served: () => [], home, agentNames: ["fake"], log: () => {} }).recover();
      const lines = ((await chats.get("bot-ada"))?.messages ?? []).map((message) => message.text);
      const states = new Map(
        (["approved", "writing", "applied", "out-of-date"] as const).flatMap((state) =>
          listProjectRequests(store, state).map((record) => [record.project, state] as const),
        ),
      );
      return { lines, state: (id) => states.get(id) };
    } finally {
      store.close();
    }
  }

  const projectsOf = (home: string): unknown => JSON.parse(readFileSync(join(home, "projects.json"), "utf8"));

  test("adding killed after projects.json was written and before applied: applied, nothing written twice", async () => {
    const { home, done, storePath } = await killed("written", "add");
    const settings = readFileSync(join(done, ".operad", "project.json"), "utf8");
    const listedBefore = readFileSync(join(home, "projects.json"), "utf8");
    expect(projectsOf(home)).toEqual({ projects: { "answered-folder": { path: done } } });
    const store = openStore({ path: storePath });
    try {
      expect(listProjectRequests(store, "writing").map((record) => record.project)).toEqual(["answered-folder"]);
      const recovered = recoverProjectRequests({ store, world: requestWorld(home, () => [], ["fake"]) });
      expect(recovered.finished.map((item) => item.result)).toEqual([{ outcome: "applied", wroteSettings: true }]);
      expect(listProjectRequests(store, "applied").map((record) => record.project)).toEqual(["answered-folder"]);
    } finally {
      store.close();
    }
    expect(readFileSync(join(home, "projects.json"), "utf8")).toBe(listedBefore);
    expect(readFileSync(join(done, ".operad", "project.json"), "utf8")).toBe(settings);
  });

  test("the bot is told Added when the restart finds the project written already", async () => {
    const { home, done, storePath } = await killed("written", "add");
    const after = await restarted(storePath, home);
    expect(after.lines.filter((line) => line.startsWith("Added: project answered-folder"))).toHaveLength(1);
    expect(after.state("answered-folder")).toBe("applied");
    expect(projectsOf(home)).toEqual({ projects: { "answered-folder": { path: done } } });
  });

  test("a request only answered (killed before writing is stored) is checked as at first and finished", async () => {
    const { home, done, storePath } = await killed("answered", "add");
    expect(existsSync(join(home, "projects.json"))).toBe(false);
    expect(existsSync(join(done, ".operad"))).toBe(false);
    const store = openStore({ path: storePath });
    try {
      expect(listProjectRequests(store, "approved").map((record) => record.project)).toEqual(["answered-folder"]);
    } finally {
      store.close();
    }
    const after = await restarted(storePath, home);
    expect(after.lines.filter((line) => line.startsWith("Added: project answered-folder"))).toHaveLength(1);
    expect(after.state("answered-folder")).toBe("applied");
    expect(projectsOf(home)).toEqual({ projects: { "answered-folder": { path: done } } });
  });

  test("a request only answered, with the same id and path listed by hand meanwhile, writes nothing and the bot is told to ask again", async () => {
    const { home, done, storePath } = await killed("answered", "add");
    const byHand = JSON.stringify({ projects: { "answered-folder": { path: done } } });
    writeFileSync(join(home, "projects.json"), byHand);
    const after = await restarted(storePath, home);
    const line = after.lines.find((text) => text.startsWith("Not added:") && text.includes("Ask again")) ?? "";
    expect(line).toContain('a project named "answered-folder" already');
    expect(after.state("answered-folder")).toBe("out-of-date");
    expect(readFileSync(join(home, "projects.json"), "utf8")).toBe(byHand);
    expect(existsSync(join(done, ".operad"))).toBe(false);
  });

  test("removing killed after the answer: checked as at first and finished", async () => {
    const { home, storePath } = await killed("answered", "remove");
    const after = await restarted(storePath, home);
    expect(after.lines.filter((line) => line.startsWith("Removed: project answered-folder"))).toHaveLength(1);
    expect(projectsOf(home)).toEqual({ projects: {} });
  });

  test("removing killed after writing was stored: finished", async () => {
    const { home, storePath } = await killed("writing", "remove");
    expect(projectsOf(home)).toEqual({ projects: { "answered-folder": expect.anything() } });
    const after = await restarted(storePath, home);
    expect(after.lines.filter((line) => line.startsWith("Removed: project answered-folder"))).toHaveLength(1);
    expect(projectsOf(home)).toEqual({ projects: {} });
  });

  test("a server killed after the removal was written and before applied counts the removal as done", async () => {
    const { home, done, storePath } = await killed("written", "remove");
    expect(projectsOf(home)).toEqual({ projects: {} });
    const store = openStore({ path: storePath });
    try {
      expect(listProjectRequests(store, "writing").map((item) => item.project)).toEqual(["answered-folder"]);
      const recovered = recoverProjectRequests({ store, world: requestWorld(home, () => [], ["fake"]) });
      expect(recovered.finished.map((item) => item.result.outcome)).toEqual(["applied"]);
      expect(listProjectRequests(store, "applied").map((item) => item.project)).toEqual(["answered-folder"]);
      expect(existsSync(done)).toBe(true);
    } finally {
      store.close();
    }
  });

  test("starting the answering tells the bot what came of each", async () => {
    const f = await world();
    const folder = repository(f, "harbor");
    await ok(f, "add_project", { folder, ...OWN }, f.token);
    await f.questions.recover();
    expect((await chatTexts(f, "bot-ada", 1))[0]).toBe("Not done: the server started again before an answer.");
  });
});

describe("taking a project out of the list", () => {
  async function listedAlpha(f: World): Promise<void> {
    writeFileSync(join(f.homeFolder, "projects.json"), JSON.stringify({ projects: { alpha: { path: join(f.root, "alpha") } } }));
  }

  test("asks, and Remove takes it from the list and leaves the folder", async () => {
    const f = await world();
    await listedAlpha(f);
    const receipt = await ok(f, "remove_project", { project: "alpha" }, f.token);
    expect(receipt).toMatchObject({ asked: true, project: "alpha" });
    const question = await asked(f);
    expect(question.prompt.split("\n")[0]).toBe(REMOVE_QUESTION);
    expect(question.details?.map((detail) => detail.label)).toEqual(["Folder", "Test command", "Agent", ".operad/project.json"]);
    expect(question.details?.[0]?.value).toBe(realpathSync(join(f.root, "alpha")));
    expect(question.details?.[1]?.value).toBe("true");
    expect(question.details?.[3]?.value).toContain('"checks"');
    expect(question.choices?.map((choice) => choice.label)).toEqual([REMOVE_CHOICE, KEEP_CHOICE]);
    expect(listed(f)).toHaveProperty("alpha");
    await f.chats.answerQuestion("bot-ada", question.id, { choices: [REMOVE_CHOICE] });
    expect((await chatTexts(f, "bot-ada", 1))[0]).toContain("Removed: project alpha.");
    expect(listed(f)).toEqual({});
    expect(existsSync(join(f.root, "alpha", ".operad", "project.json"))).toBe(true);
  });

  test("the Agent detail of a removal shows the display name, and the settings file keeps the raw value", async () => {
    const f = await world(undefined, OPUS_NAMED);
    const folder = repository(f, "named", {
      ".operad/project.json": JSON.stringify({ queues: { default: { agents: [{ agent: "claude", models: ["opus"] }], places: 1 } } }),
    });
    writeFileSync(join(f.homeFolder, "projects.json"), JSON.stringify({ projects: { named: { path: folder } } }));
    await ok(f, "remove_project", { project: "named" }, f.token);
    const question = await asked(f);
    expect(question.details?.find((detail) => detail.label === "Agent")).toEqual({ label: "Agent", value: "claude · Opus 5.6" });
    const shown = question.details?.find((detail) => detail.label === ".operad/project.json")?.value ?? "";
    expect(JSON.parse(shown)).toEqual({ queues: { default: { agents: [{ agent: "claude", models: ["opus"] }], places: 1 } } });
    await f.chats.answerQuestion("bot-ada", question.id, { choices: [REMOVE_CHOICE] });
    expect(listed(f)).toEqual({});
  });

  test("a project whose settings file is empty or broken still can be removed, with its text in the row", async () => {
    for (const [name, text] of [["empty-remove", ""], ["broken-remove", "{ nope"]] as const) {
      const f = await world();
      const folder = repository(f, name, { ".operad/project.json": text });
      writeFileSync(join(f.homeFolder, "projects.json"), JSON.stringify({ projects: { [name]: { path: folder } } }));
      await ok(f, "remove_project", { project: name }, f.token);
      const question = await asked(f);
      const rows = question.details?.filter((detail) => detail.label === ".operad/project.json") ?? [];
      expect(rows).toEqual([{ label: ".operad/project.json", value: text }]);
      await f.chats.answerQuestion("bot-ada", question.id, { choices: [REMOVE_CHOICE] });
      expect((await chatTexts(f, "bot-ada", 1))[0]).toContain(`Removed: project ${name}.`);
      expect(readFileSync(join(folder, ".operad", "project.json"), "utf8")).toBe(text);
      await f.stop();
      open = undefined;
    }
  });

  test("Cancel leaves the list as it is", async () => {
    const f = await world();
    await listedAlpha(f);
    await ok(f, "remove_project", { project: "alpha" }, f.token);
    await f.chats.answerQuestion("bot-ada", (await asked(f)).id, { choices: [KEEP_CHOICE] });
    expect((await chatTexts(f, "bot-ada", 1))[0]).toBe("Not removed: alpha.");
    expect(listed(f)).toHaveProperty("alpha");
  });

  test("is refused while a task of the project has not ended, and when asked it is checked again", async () => {
    const f = await world();
    await listedAlpha(f);
    const opened = await ok(f, "open_task", { project: "alpha", title: "t", text: "work" });
    expect(await refused(f, "remove_project", { project: "alpha" }, f.token)).toContain("has a task that has not ended");
    expect((await f.chats.get("bot-ada"))?.pending).toEqual([]);
    expect(opened.task).toBeDefined();
  });

  test("a task opened after the question stops the removal", async () => {
    const f = await world();
    await listedAlpha(f);
    await ok(f, "remove_project", { project: "alpha" }, f.token);
    await ok(f, "open_task", { project: "alpha", title: "t", text: "work" });
    await f.chats.answerQuestion("bot-ada", (await asked(f)).id, { choices: [REMOVE_CHOICE] });
    expect((await chatTexts(f, "bot-ada", 1))[0]).toContain("has a task that has not ended");
    expect(listed(f)).toHaveProperty("alpha");
  });

  test("a project that is not in the list is refused", async () => {
    const f = await world();
    expect(await refused(f, "remove_project", { project: "alpha" }, f.token)).toContain("no project");
  });
});

describe("the question in the inbox", () => {
  test("is an item with its rows and choices, and a person's client answers it", async () => {
    const f = await httpFixture();
    try {
      openProjectQuestions({
        store: f.store,
        chats: f.chats,
        served: () => [{ id: "alpha", projects: f.alpha }],
        home: f.root,
        agentNames: ["fake", "pi"],
        log: () => undefined,
      });
      const bot = f.bots.find("helper");
      if (bot === undefined) throw new Error("no bot");
      f.chats.open({ id: "bot-helper", agent: "fake", folder: bot.folder });
      const token = createSessionToken(f.store, { session: "bot:helper", projects: [], bot: "helper" }).token;
      // The home is the fixture's root: the repository is somewhere else.
      const folder = join(await tempRoot(), "harbor");
      mkdirSync(folder);
      git(folder, ["init", "-q", "-b", "main"]);
      git(folder, ["config", "user.name", "test"]);
      git(folder, ["config", "user.email", "test@example.com"]);
      commitFile(folder, "start.txt");
      const response = await post(f.server.url, token, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "add_project", arguments: { folder, agent: "pi", model: "small", test_command: "bun test" } },
      });
      expect(response.status).toBe(200);
      const item = (await f.api.readInbox()).items.find((entry) => entry.kind === "question" && entry.chat === "bot-helper");
      if (item?.kind !== "question") throw new Error("no question in the inbox");
      expect(item.question.text.split("\n")[0]).toBe(ADD_QUESTION);
      expect(item.question.details?.map((detail) => detail.label)).toEqual(["Folder", "Test command", "Agent", ".operad/project.json"]);
      expect(item.question.choices?.map((choice) => choice.label)).toEqual([ADD_CHOICE, DONT_ADD_CHOICE]);
      await f.api.answerQuestion("bot-helper", item.question.id, { choice: ADD_CHOICE });
      expect((await f.api.readInbox()).items.filter((entry) => entry.kind === "question")).toEqual([]);
      expect(JSON.parse(readFileSync(join(f.root, "projects.json"), "utf8"))).toEqual({ projects: { harbor: { path: realpathSync(folder) } } });
    } finally {
      await f.stop();
    }
  });
});
