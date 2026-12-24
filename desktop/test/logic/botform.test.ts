import { describe, expect, test } from "bun:test";
import { OperadApiError, type Bot, type BotAccess, type BotOptions, type BotUpdate, type DreamingStarted, type NewBot, type ReviewStarted } from "../../src/api/operad-api";
import {
  accessChoices,
  addedSkill,
  afterAgent,
  BotSettingsForm,
  canCreate,
  carriesOnlyFull,
  changedKeys,
  countText,
  expandedPath,
  folderField,
  folderStart,
  folderTyped,
  hasEffort,
  newBotBody,
  NewBotForm,
  type NewBotStart,
  NO_PROBLEMS,
  problemsAfter,
  refusalLine,
  shownPath,
  skillGroups,
  startingDraft,
  takesTypedModel,
  toggledSkill,
  updateBody,
  type BotDraft,
  type FormField,
} from "../../src/logic/botform";
import { setWordsLanguage } from "../../src/logic/words";

const OPTIONS: BotOptions = {
  agents: [
    { name: "claude", access: ["plan", "edits", "full"], efforts: ["low", "high"], skills: true, models: ["opus", "sonnet"], typed: false },
    { name: "codex", access: ["full"], efforts: ["low", "high"], skills: true, models: ["gpt-5"], typed: false },
    { name: "pi", access: ["plan", "edits", "full"], efforts: [], skills: true, models: [], typed: true },
  ],
  folder: "/Users/p/.operad/bots",
  skills: [
    { name: "better-colors", description: "Colors", path: "/Users/p/.agents/skills/better-colors" },
    { name: "better-layout", description: "Layout", path: "/Users/p/.agents/skills/better-layout" },
    { name: "writing", description: "Words", path: "/Users/p/.agents/skills/writing" },
  ],
};

const BOT: Bot = { id: "research", name: "Research", agent: "claude", chat: "chat-research", folder: "/Users/p/.operad/bots/research", access: "edits", skillPaths: [] };

function refusal(message: string, field?: string): OperadApiError {
  return new OperadApiError(409, message, field);
}

/** A promise a test settles by hand. */
function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function first<T>(list: readonly T[]): T {
  const one = list[0];
  if (one === undefined) throw new Error("the list is empty");
  return one;
}

const draftOfClaude = (): BotDraft => {
  const draft = startingDraft(OPTIONS);
  if (draft === undefined) throw new Error("no draft");
  return draft;
};

describe("what the form holds", () => {
  test("a new bot starts on the first agent, on Default, with Edit its folder and no skill", () => {
    expect(draftOfClaude()).toEqual({ name: "", agent: "claude", model: undefined, effort: undefined, access: "edits", folder: undefined, skillPaths: [], autoReview: false, dreaming: false });
    expect(startingDraft({ ...OPTIONS, agents: [] })).toBeUndefined();
  });

  test("changing the agent sends a model, an effort and a level the new agent does not know back to Default", () => {
    const chosen = { ...draftOfClaude(), model: "opus", effort: "high", access: "plan" as const };
    expect(afterAgent(chosen, OPTIONS, "claude")).toBe(chosen);
    const codex = afterAgent(chosen, OPTIONS, "codex");
    expect(codex).toMatchObject({ agent: "codex", model: undefined, effort: "high", access: "full" });
    // A model the new agent lists stays.
    expect(afterAgent({ ...chosen, model: "gpt-5" }, OPTIONS, "codex").model).toBe("gpt-5");
    const pi = afterAgent(chosen, OPTIONS, "pi");
    expect(pi).toMatchObject({ agent: "pi", model: undefined, effort: undefined, access: "plan" });
  });

  test("an agent with no efforts has no Effort row, and one with no models takes a typed model", () => {
    const [claude, , pi] = OPTIONS.agents;
    expect(hasEffort(claude)).toBe(true);
    expect(hasEffort(pi)).toBe(false);
    expect(takesTypedModel(claude)).toBe(false);
    expect(takesTypedModel(pi)).toBe(true);
    // An agent that has models but could not list them for itself keeps the typed row as well.
    expect(takesTypedModel({ name: "claude", access: ["plan"], efforts: [], skills: true, models: ["opus"], typed: true })).toBe(true);
  });

  test("an agent that carries only full access leaves the other levels out and says why", () => {
    const [claude, codex] = OPTIONS.agents;
    expect(accessChoices(claude).every((choice) => choice.carried)).toBe(true);
    expect(accessChoices(codex)).toEqual([
      { level: "plan", carried: false },
      { level: "edits", carried: false },
      { level: "full", carried: true },
    ]);
    expect(carriesOnlyFull(codex)).toBe(true);
    expect(carriesOnlyFull(claude)).toBe(false);
  });

  test("Create needs a name, and sends only what was chosen", () => {
    const draft = draftOfClaude();
    expect(canCreate(draft)).toBe(false);
    expect(canCreate({ ...draft, name: "   " })).toBe(false);
    expect(canCreate({ ...draft, name: "Research" })).toBe(true);
    expect(newBotBody({ ...draft, name: " 研究 " })).toEqual({ name: "研究", agent: "claude", access: "edits", skillPaths: [] });
    expect(newBotBody({ ...draft, name: "R", model: "opus", effort: "low", folder: " /x/y ", skillPaths: ["/s/a"], access: "full" })).toEqual({
      name: "R",
      agent: "claude",
      model: "opus",
      effort: "low",
      access: "full",
      folder: "/x/y",
      skillPaths: ["/s/a"],
    });
    // A typed model of spaces is Default.
    expect(newBotBody({ ...draft, name: "R", model: "  " })).not.toHaveProperty("model");
  });

  test("a change sends only what changed, and a cleared model or effort as null", () => {
    const before = { ...draftOfClaude(), name: "Research", model: "opus", effort: "low" };
    const after = { ...before, model: undefined, effort: undefined, access: "full" as const };
    expect(changedKeys(before, after)).toEqual(["model", "effort", "access"]);
    expect(updateBody(after, changedKeys(before, after))).toEqual({ model: null, effort: null, access: "full" });
    expect(changedKeys(before, { ...before, name: "Research " })).toEqual([]);
    expect(updateBody({ ...before, skillPaths: ["/a"] }, ["skillPaths"])).toEqual({ skillPaths: ["/a"] });
  });
});

describe("where a refusal goes", () => {
  const shown = (field: FormField): boolean => field !== "effort";

  test("under the field the server names, and above the buttons when it names none or the row is not there", () => {
    const named = problemsAfter(NO_PROBLEMS, refusal("a name is 1 to 60 characters on one line", "name"), shown, "claude");
    expect(named).toEqual({ fields: { name: "a name is 1 to 60 characters on one line" }, form: undefined });
    expect(problemsAfter(NO_PROBLEMS, refusal("the folder cannot be made", "folder"), shown, "claude").fields.folder).toBe("the folder cannot be made");
    expect(problemsAfter(NO_PROBLEMS, refusal("\"/s\" has no SKILL.md", "skillPaths"), shown, "claude").fields.skills).toBe("\"/s\" has no SKILL.md");
    expect(problemsAfter(NO_PROBLEMS, refusal("bot \"x\" has a task that has not ended, so it stays"), shown, "claude")).toEqual({
      fields: {},
      form: "bot \"x\" has a task that has not ended, so it stays",
    });
    expect(problemsAfter(NO_PROBLEMS, refusal("pi has no effort levels", "effort"), shown, "pi")).toEqual({ fields: {}, form: "pi has no effort levels" });
    // A failure that is no refusal has no field: it stands above the buttons.
    expect(problemsAfter(NO_PROBLEMS, new Error("fetch failed"), shown, "claude").form).toBe("fetch failed");
    // A field the form does not know is above the buttons too.
    expect(problemsAfter(NO_PROBLEMS, refusal("odd", "mcp"), shown, "claude").form).toBe("odd");
  });

  test("the three refusals the owner worded are said in those words, any other in the server's", () => {
    setWordsLanguage("en");
    expect(refusalLine("name", 'there is already a bot named "Research"', "claude")).toBe("A bot with this name exists.");
    expect(refusalLine("folder", 'bot "Scout" uses this folder', "claude")).toBe("Another bot uses this folder.");
    expect(refusalLine("folder", 'this folder is inside the folder of bot "Scout"', "claude")).toBe("Another bot uses this folder.");
    expect(refusalLine("agent", 'this server does not run an agent named "pi"', "pi")).toBe("pi is not installed on this computer.");
    expect(refusalLine("name", "a name is 1 to 60 characters on one line", "claude")).toBe("a name is 1 to 60 characters on one line");
    // The words belong to their own field.
    expect(refusalLine("model", 'there is already a bot named "x"', "claude")).toBe('there is already a bot named "x"');
    setWordsLanguage("zh-Hans");
    expect(refusalLine("name", 'there is already a bot named "Research"', "claude")).toBe("已有同名的 Bot。");
    expect(refusalLine("agent", 'this server does not run an agent named "pi"', "pi")).toBe("这台电脑没有安装 pi。");
    setWordsLanguage("en");
  });
});

describe("the skills", () => {
  const home = "/Users/p/.agents/skills";

  test("one group for the skills folder, with the count of its skills, and the ticked ones counted", () => {
    const none = skillGroups(OPTIONS.skills, [], "");
    expect(none).toHaveLength(1);
    expect(none[0]).toMatchObject({ folder: home, total: 3, ticked: 0 });
    expect(none[0]?.rows.every((row) => !row.ticked)).toBe(true);
    expect(countText(first(none))).toBe("3");
    const some = skillGroups(OPTIONS.skills, [`${home}/writing`], "");
    expect(some[0]?.rows.map((row) => row.ticked)).toEqual([false, false, true]);
    expect(countText(first(some))).toBe("1 / 3");
  });

  test("the filter keeps the skills whose name has what was typed, keeps the counts of the whole folder, and hides an empty folder", () => {
    const found = skillGroups(OPTIONS.skills, [`${home}/writing`], "BETTER");
    expect(found[0]?.rows.map((row) => row.name)).toEqual(["better-colors", "better-layout"]);
    expect(found[0]).toMatchObject({ total: 3, ticked: 1 });
    expect(countText(first(found))).toBe("1 / 3");
    expect(skillGroups(OPTIONS.skills, [], "nothing like it")).toEqual([]);
    expect(skillGroups(OPTIONS.skills, [], "  ")).toHaveLength(1);
  });

  test("a folder the person added stands in a group of its own, ticked, named by its last part", () => {
    const groups = skillGroups(OPTIONS.skills, ["/Users/p/Code/skills/design/"], "");
    expect(groups.map((group) => group.folder)).toEqual([home, "/Users/p/Code/skills"]);
    expect(groups[1]?.rows).toEqual([{ path: "/Users/p/Code/skills/design", name: "design", description: "", ticked: true }]);
    expect(countText(first(groups.slice(1)))).toBe("1 / 1");
  });

  test("a skill is ticked and unticked, and an added folder is kept once", () => {
    expect(toggledSkill([], `${home}/writing`)).toEqual([`${home}/writing`]);
    expect(toggledSkill([`${home}/writing`], `${home}/writing`)).toEqual([]);
    expect(addedSkill(["/a"], " /b/ ")).toEqual(["/a", "/b"]);
    expect(addedSkill(["/a"], "/a/")).toEqual(["/a"]);
    expect(addedSkill(["/a"], "  ")).toEqual(["/a"]);
  });

  test("the home folder is written as ~", () => {
    expect(shownPath("/Users/p/.agents/skills")).toBe("~/.agents/skills");
    expect(shownPath("/home/p")).toBe("~");
    expect(shownPath("/Users/pat")).toBe("~");
    expect(shownPath("/srv/bots")).toBe("/srv/bots");
  });
});

describe("the New bot form", () => {
  function newForm(overrides: { readBotOptions?: () => Promise<BotOptions>; makeBot?: (body: NewBot) => Promise<Bot>; start?: NewBotStart } = {}) {
    const made: NewBot[] = [];
    const createdBots: Bot[] = [];
    let changes = 0;
    const form = new NewBotForm(
      {
        readBotOptions: overrides.readBotOptions ?? (() => Promise.resolve(OPTIONS)),
        makeBot:
          overrides.makeBot ??
          ((body) => {
            made.push(body);
            return Promise.resolve({ ...BOT, name: body.name });
          }),
      },
      () => {
        changes += 1;
      },
      (bot) => createdBots.push(bot),
      overrides.start,
    );
    return { form, made, createdBots, changes: () => changes };
  }

  test("the first run's form starts with its name and agent and sends what the New bot page sends", async () => {
    const start: NewBotStart = { name: "助手", agent: "codex", fields: ["name", "agent"] };
    const first = newForm({ start });
    await first.form.load();
    await first.form.create();
    const page = newForm();
    await page.form.load();
    page.form.type("name", "助手");
    page.form.chooseAgent("codex");
    await page.form.create();
    expect(first.made).toEqual(page.made);
    expect(first.made[0]).toMatchObject({ name: "助手", agent: "codex" });
    // An agent the server does not list: its first.
    const other = newForm({ start: { ...start, agent: "nobody" } });
    await other.form.load();
    expect(other.form.draft?.agent).toBe(OPTIONS.agents[0]?.name);
  });

  test("the first run's form moves to the agent it is given, on that agent's defaults, and the typed name stays", async () => {
    const { form } = newForm({ start: { name: "Assistant", agent: "codex", fields: ["name", "agent"] } });
    // Before the options came: the draft is made on the agent given last.
    form.follow(() => "claude");
    await form.load();
    expect(form.draft?.agent).toBe("claude");
    form.choose({ name: "Scout", model: "opus" });
    form.follow(() => "codex");
    expect(form.draft).toMatchObject({ name: "Scout", agent: "codex", model: undefined, effort: undefined });
    // The person's choice is told to the rule; one that gives way is forgotten.
    const told: (string | undefined)[] = [];
    form.chooseAgent("claude");
    for (const given of ["claude", "codex", "codex"]) {
      form.follow((chosen) => {
        told.push(chosen);
        return given;
      });
    }
    expect(told).toEqual(["claude", "claude", undefined]);
    // No agent given: the form stays.
    form.follow(() => undefined);
    expect(form.draft?.agent).toBe("codex");
  });

  test("another agent takes its own access unless the person chose one, which stays where the agent offers it", async () => {
    const cases: readonly (readonly [string, NewBotStart | undefined, (form: NewBotForm) => void, string, BotAccess])[] = [
      ["forced full then another agent", undefined, (form) => { form.chooseAgent("codex"); form.chooseAgent("claude"); }, "claude", "edits"],
      ["chosen full then another agent", undefined, (form) => { form.choose({ access: "full" }); form.chooseAgent("codex"); form.chooseAgent("claude"); }, "claude", "full"],
      ["the card following a login", { name: "Assistant", agent: "codex", fields: ["name", "agent"] }, (form) => form.follow(() => "claude"), "claude", "edits"],
      ["chosen full then the card following a login", { name: "Assistant", agent: "claude", fields: ["name", "agent"] }, (form) => { form.choose({ access: "full" }); form.follow(() => "pi"); }, "pi", "full"],
    ];
    for (const [name, start, act, agent, access] of cases) {
      const { form } = newForm(start === undefined ? {} : { start });
      await form.load();
      act(form);
      expect([name, form.draft?.agent, form.draft?.access]).toEqual([name, agent, access]);
    }
  });

  test("a refusal of a row the first run's card does not have stands above the buttons", async () => {
    const refusal = new OperadApiError(400, "no such folder", "folder");
    const { form } = newForm({ start: { name: "Assistant", agent: "claude", fields: ["name", "agent"] }, makeBot: () => Promise.reject(refusal) });
    await form.load();
    await form.create();
    expect(form.problems).toEqual({ fields: {}, form: "no such folder" });
  });

  test("the skills the server marks for a new bot are ticked, go with Create, and unticked stay off when the options are read again", async () => {
    const marked = { name: "start-project", description: "Start", path: "/srv/skills/start-project", newBots: true };
    const options = { ...OPTIONS, skills: [marked, ...OPTIONS.skills] };
    const { form, made } = newForm({ readBotOptions: () => Promise.resolve(options) });
    await form.load();
    expect(form.draft?.skillPaths).toEqual([marked.path]);
    form.choose({ name: "Scout" });
    expect(newBotBody(form.draft ?? draftOfClaude()).skillPaths).toEqual([marked.path]);
    form.choose({ skillPaths: toggledSkill(form.draft?.skillPaths ?? [], marked.path) });
    await form.load();
    await form.create();
    expect(made[0]?.skillPaths).toEqual([]);
  });

  test("what is typed stays when the options are read again", async () => {
    const { form } = newForm();
    await form.load();
    form.choose({ name: "Research", model: "opus" });
    form.chooseAgent("codex");
    form.choose({ name: "Research 2" });
    await form.load();
    expect(form.draft?.name).toBe("Research 2");
    expect(form.draft?.agent).toBe("codex");
  });

  test("an agent's list that arrives while the form is open is offered, what was typed stays, and a failed read changes nothing", async () => {
    let read: () => Promise<BotOptions> = () => Promise.resolve({ ...OPTIONS, agents: [{ name: "claude", access: ["edits"], efforts: [], skills: true, models: [], typed: true }] });
    const { form } = newForm({ readBotOptions: () => read() });
    await form.load();
    form.type("name", "Research");
    expect(form.typesModel()).toBe(true);
    const agents = { events: [{ type: "agents" as const }], reconnected: false };
    read = () => Promise.reject(new Error("away"));
    form.changed(agents);
    await Promise.resolve();
    expect(form.loadFailed).toBeUndefined();
    expect(form.agent()?.models).toEqual([]);
    read = () => Promise.resolve(OPTIONS);
    // Another event asks nothing.
    form.changed({ events: [{ type: "projects" }], reconnected: false });
    await Promise.resolve();
    expect(form.agent()?.models).toEqual([]);
    form.changed(agents);
    await Promise.resolve();
    expect(form.agent()?.models).toEqual(["opus", "sonnet"]);
    expect(form.draft?.name).toBe("Research");
    // Nothing was typed in the Model row: it is a list now.
    expect(form.typesModel()).toBe(false);
  });

  test("a model typed before the list arrived stays in its field, until the agent is changed", async () => {
    let read: () => Promise<BotOptions> = () => Promise.resolve({ ...OPTIONS, agents: [{ name: "claude", access: ["edits"], efforts: [], skills: true, models: [], typed: true }] });
    const { form } = newForm({ readBotOptions: () => read() });
    await form.load();
    form.type("model", "my-model");
    read = () => Promise.resolve(OPTIONS);
    form.changed({ events: [], reconnected: true });
    await Promise.resolve();
    expect(form.draft?.model).toBe("my-model");
    expect(form.typesModel()).toBe(true);
    form.chooseAgent("codex");
    expect(form.typesModel()).toBe(false);
  });

  test("a read that fails says so and a second read makes the draft", async () => {
    let reads = 0;
    const { form } = newForm({
      readBotOptions: () => {
        reads += 1;
        return reads === 1 ? Promise.reject(new Error("the server did not answer")) : Promise.resolve(OPTIONS);
      },
    });
    await form.load();
    expect(form.loadFailed).toBe("the server did not answer");
    expect(form.draft).toBeUndefined();
    await form.load();
    expect(form.loadFailed).toBeUndefined();
    expect(form.draft?.agent).toBe("claude");
  });

  test("an answer that comes after the page was left, or after a newer read, is dropped", async () => {
    const first = deferred<BotOptions>();
    const second = deferred<BotOptions>();
    const answers = [first, second];
    const { form } = newForm({ readBotOptions: () => (answers.shift() ?? first).promise });
    const early = form.load();
    const late = form.load();
    second.resolve({ ...OPTIONS, folder: "/second" });
    await late;
    first.resolve({ ...OPTIONS, folder: "/first" });
    await early;
    expect(form.options?.folder).toBe("/second");

    const slow = deferred<BotOptions>();
    const left = newForm({ readBotOptions: () => slow.promise });
    const pending = left.form.load();
    left.form.dispose();
    slow.resolve(OPTIONS);
    await pending;
    expect(left.form.options).toBeUndefined();
    expect(left.form.draft).toBeUndefined();
    expect(left.changes()).toBe(0);
  });

  test("Create sends the draft and tells the page the bot made; with no name it sends nothing", async () => {
    const { form, made, createdBots } = newForm();
    await form.load();
    await form.create();
    expect(made).toEqual([]);
    form.choose({ name: "Research" });
    await form.create();
    expect(made).toEqual([{ name: "Research", agent: "claude", access: "edits", skillPaths: [] }]);
    expect(createdBots.map((bot) => bot.name)).toEqual(["Research"]);
  });

  test("Create is asked of the server once while it waits", async () => {
    const answer = deferred<Bot>();
    let asked = 0;
    const { form, createdBots } = newForm({
      makeBot: () => {
        asked += 1;
        return answer.promise;
      },
    });
    await form.load();
    form.choose({ name: "Research" });
    const first = form.create();
    void form.create();
    expect(asked).toBe(1);
    answer.resolve(BOT);
    await first;
    expect(createdBots).toHaveLength(1);
  });

  test("a refusal stands under its field, the draft is kept, and the line goes when the field is changed", async () => {
    const { form, createdBots } = newForm({ makeBot: () => Promise.reject(refusal('there is already a bot named "Research"', "name")) });
    await form.load();
    form.choose({ name: "Research", model: "opus" });
    await form.create();
    expect(createdBots).toEqual([]);
    expect(form.busy).toBe(false);
    expect(form.problems.fields.name).toBe("A bot with this name exists.");
    expect(form.draft).toMatchObject({ name: "Research", model: "opus" });
    form.choose({ model: "sonnet" });
    expect(form.problems.fields.name).toBe("A bot with this name exists.");
    form.choose({ name: "Research 2" });
    expect(form.problems.fields.name).toBeUndefined();
  });

  test("a refusal with no field stands above the buttons and goes at the next try", async () => {
    let refuse = true;
    const { form, createdBots } = newForm({
      makeBot: () => (refuse ? Promise.reject(refusal("the home is read only")) : Promise.resolve(BOT)),
    });
    await form.load();
    form.choose({ name: "R" });
    await form.create();
    expect(form.problems).toEqual({ fields: {}, form: "the home is read only" });
    refuse = false;
    await form.create();
    expect(form.problems).toEqual(NO_PROBLEMS);
    expect(createdBots).toHaveLength(1);
  });

  test("a refusal of the Effort row, for an agent that has none, stands above the buttons as in Settings, and one of a row that is shown stands under it", async () => {
    const { form } = newForm({ makeBot: () => Promise.reject(refusal("effort is not for this agent", "effort")) });
    await form.load();
    form.chooseAgent("pi");
    form.choose({ name: "R" });
    await form.create();
    expect(form.problems).toEqual({ fields: {}, form: "effort is not for this agent" });
    form.chooseAgent("claude");
    await form.create();
    expect(form.problems).toEqual({ fields: { effort: "effort is not for this agent" }, form: undefined });
  });

  test("an answer to Create that comes after the page was left changes nothing", async () => {
    const answer = deferred<Bot>();
    const { form, createdBots, changes } = newForm({ makeBot: () => answer.promise });
    await form.load();
    form.choose({ name: "R" });
    const pending = form.create();
    form.dispose();
    const seen = changes();
    answer.resolve(BOT);
    await pending;
    expect(createdBots).toEqual([]);
    expect(changes()).toBe(seen);
  });
});

describe("a bot's settings", () => {
  function settings(overrides: { readBot?: () => Promise<Bot>; readBotOptions?: () => Promise<BotOptions>; changeBot?: (body: BotUpdate) => Promise<Bot>; deleteBot?: () => Promise<Bot>; startReview?: () => Promise<ReviewStarted>; startDreaming?: () => Promise<DreamingStarted>; bot?: Bot } = {}) {
    const reviewed: string[] = [];
    const dreamt: string[] = [];
    const sent: BotUpdate[] = [];
    const gone: string[] = [];
    let held = overrides.bot ?? BOT;
    const form = new BotSettingsForm(
      {
        readBot: () => overrides.readBot?.() ?? Promise.resolve(held),
        readBotOptions: overrides.readBotOptions ?? (() => Promise.resolve(OPTIONS)),
        changeBot: (_id, body) => {
          sent.push(body);
          if (overrides.changeBot !== undefined) return overrides.changeBot(body);
          const { model, effort, ...rest } = body;
          // null clears a model or an effort; the key is then left out, as the server leaves it out.
          const { model: oldModel, effort: oldEffort, ...core } = { ...held, ...rest };
          const nextModel = model === undefined ? oldModel : (model ?? undefined);
          const nextEffort = effort === undefined ? oldEffort : (effort ?? undefined);
          held = { ...core, ...(nextModel === undefined ? {} : { model: nextModel }), ...(nextEffort === undefined ? {} : { effort: nextEffort }) };
          return Promise.resolve(held);
        },
        deleteBot: overrides.deleteBot ?? (() => Promise.resolve(BOT)),
        startDreaming: (id) => {
          dreamt.push(id);
          return overrides.startDreaming?.() ?? Promise.resolve({ started: true });
        },
        startReview: (id) => {
          reviewed.push(id);
          return overrides.startReview?.() ?? Promise.resolve({ started: true });
        },
      },
      "research",
      () => undefined,
      () => gone.push("research"),
    );
    return { form, sent, gone, reviewed, dreamt };
  }

  /** The changes go one after another: wait until each has been answered. */
  const settled = (form: BotSettingsForm): Promise<void> => form.idle();

  test("an agent's list that arrives while the page is open is offered, and a model being typed stays", async () => {
    let read: () => Promise<BotOptions> = () => Promise.resolve({ ...OPTIONS, agents: [{ name: "claude", access: ["edits"], efforts: [], skills: true, models: [], typed: true }] });
    const { form, sent } = settings({ readBotOptions: () => read() });
    await form.load();
    form.type("model", "my-mod");
    read = () => Promise.resolve(OPTIONS);
    form.changed({ events: [{ type: "agents" }], reconnected: false });
    await Promise.resolve();
    expect(form.agent()?.models).toEqual(["opus", "sonnet"]);
    expect(form.draft?.model).toBe("my-mod");
    expect(form.typesModel()).toBe(true);
    expect(sent).toEqual([]);
  });

  test("a failure of the first load is shown after a background read of the choices succeeds", async () => {
    const bot = deferred<Bot>();
    let reads = 0;
    const { form } = settings({
      readBot: () => bot.promise,
      readBotOptions: () => {
        reads += 1;
        return Promise.resolve({ ...OPTIONS, folder: `/read-${reads}` });
      },
    });
    const loaded = form.load();
    form.changed({ events: [{ type: "agents" }], reconnected: false });
    await Promise.resolve();
    expect(form.options?.folder).toBe("/read-2");
    bot.reject(new Error("the bot is gone"));
    await loaded;
    expect(form.loadFailed).toBe("the bot is gone");
  });

  test("a choice is sent at once, alone", async () => {
    const { form, sent } = settings();
    await form.load();
    form.choose({ access: "full" });
    form.choose({ effort: "high" });
    await settled(form);
    expect(sent).toEqual([{ access: "full" }, { effort: "high" }]);
    expect(form.bot?.access).toBe("full");
  });

  test("Reflect automatically is off unless the bot says so, and the switch sends it at once, alone", async () => {
    const { form, sent } = settings();
    await form.load();
    expect(form.draft?.autoReview).toBe(false);
    form.choose({ autoReview: true });
    await settled(form);
    expect(sent).toEqual([{ autoReview: true }]);
    expect(form.bot?.autoReview).toBe(true);
    form.choose({ autoReview: false });
    await settled(form);
    expect(sent).toEqual([{ autoReview: true }, { autoReview: false }]);
    const on = settings({ bot: { ...BOT, autoReview: true } });
    await on.form.load();
    expect(on.form.draft?.autoReview).toBe(true);
  });

  test("Reflect now starts reflecting on the bot; a refusal shows under Memory and the next press clears it", async () => {
    let refuse = true;
    const { form, reviewed } = settings({ startReview: () => (refuse ? Promise.reject(refusal("Bots cannot reflect on this server.")) : Promise.resolve({ started: true })) });
    await form.load();
    await form.reviewNow();
    expect(reviewed).toEqual(["research"]);
    expect(form.problems.fields.memory).toBe("Bots cannot reflect on this server.");
    refuse = false;
    await form.reviewNow();
    expect(form.problems.fields.memory).toBeUndefined();
    expect(reviewed).toEqual(["research", "research"]);
  });

  test("Dreaming is off unless the bot says so; the switch sends it at once, alone, and Dream now starts it, a refusal under Dreaming", async () => {
    let refuse = true;
    const { form, sent, dreamt, reviewed } = settings({ startDreaming: () => (refuse ? Promise.reject(refusal("this server has no Dreaming")) : Promise.resolve({ started: true })) });
    await form.load();
    expect(form.draft?.dreaming).toBe(false);
    form.choose({ dreaming: true });
    await settled(form);
    expect(sent).toEqual([{ dreaming: true }]);
    expect(form.draft?.dreaming).toBe(true);
    await form.dreamNow();
    expect(form.problems.fields).toEqual({ dreaming: "this server has no Dreaming" });
    refuse = false;
    await form.dreamNow();
    expect(form.problems.fields).toEqual({});
    expect([dreamt, reviewed]).toEqual([["research", "research"], []]);
  });

  test("a change of agent sends the new agent with what it does not know cleared, in one change", async () => {
    const { form, sent } = settings({ bot: { ...BOT, model: "opus", effort: "high", access: "plan" } });
    await form.load();
    form.chooseAgent("codex");
    await settled(form);
    expect(sent).toEqual([{ agent: "codex", model: null, access: "full" }]);
    expect(form.draft).toMatchObject({ agent: "codex", model: undefined, effort: "high", access: "full" });
  });

  test("the name goes when the field is left, not while it is typed, and not twice", async () => {
    const { form, sent } = settings();
    await form.load();
    form.type("name", "Res");
    form.type("name", "Research lab");
    expect(sent).toEqual([]);
    form.leave("name");
    form.leave("name");
    await settled(form);
    expect(sent).toEqual([{ name: "Research lab" }]);
    // Left again with nothing changed: nothing is sent.
    form.leave("name");
    await settled(form);
    expect(sent).toHaveLength(1);
  });

  test("a typed model is sent when the field is left, and an empty one clears it", async () => {
    const { form, sent } = settings({ bot: { ...BOT, agent: "pi", model: "m1" } });
    await form.load();
    form.type("model", "deepseek");
    form.leave("model");
    await settled(form);
    form.type("model", "");
    form.leave("model");
    await settled(form);
    expect(sent).toEqual([{ model: "deepseek" }, { model: null }]);
  });

  test("a refused change puts the old value back and shows the reason under its field", async () => {
    const { form, sent } = settings({ changeBot: () => Promise.reject(refusal('there is already a bot named "Scout"', "name")) });
    await form.load();
    form.type("name", "Scout");
    form.leave("name");
    await settled(form);
    expect(sent).toEqual([{ name: "Scout" }]);
    expect(form.draft?.name).toBe("Research");
    expect(form.problems.fields.name).toBe("A bot with this name exists.");
    // The reason goes when the person changes the field again.
    form.type("name", "Scout 2");
    form.leave("name");
    expect(form.problems.fields.name).toBeUndefined();
  });

  test("a refused change takes the changes waiting behind it back too, and the next goes on", async () => {
    const first = deferred<Bot>();
    let asked = 0;
    const { form, sent } = settings({
      changeBot: () => {
        asked += 1;
        return asked === 1 ? first.promise : Promise.resolve({ ...BOT, access: "full" });
      },
    });
    await form.load();
    form.chooseAgent("codex");
    form.choose({ effort: "low" });
    expect(sent).toHaveLength(1);
    first.reject(refusal("codex is out of reach", "agent"));
    await settled(form);
    expect(form.draft).toMatchObject({ agent: "claude", effort: undefined });
    expect(form.problems.fields.agent).toBe("codex is out of reach");
    expect(sent).toHaveLength(1);
  });

  test("an answer that comes after the page was left changes nothing", async () => {
    const answer = deferred<Bot>();
    const { form } = settings({ changeBot: () => answer.promise });
    await form.load();
    form.choose({ access: "full" });
    form.dispose();
    answer.resolve({ ...BOT, access: "full" });
    await settled(form);
    expect(form.bot?.access).toBe("edits");
  });

  test("a skill is ticked at once with the whole list, and a folder with no SKILL.md is refused under Skills", async () => {
    const { form, sent } = settings({ changeBot: () => Promise.reject(refusal('"/x" has no SKILL.md', "skillPaths")) });
    await form.load();
    form.choose({ skillPaths: ["/x"] });
    await settled(form);
    expect(sent).toEqual([{ skillPaths: ["/x"] }]);
    expect(form.draft?.skillPaths).toEqual([]);
    expect(form.problems.fields.skills).toBe('"/x" has no SKILL.md');
  });

  test("Remove asks first, then removes, and the page is told once", async () => {
    const { form, gone } = settings();
    await form.load();
    await form.remove();
    expect(gone).toEqual([]);
    form.askRemove();
    expect(form.removing).toBe(true);
    form.cancelRemove();
    expect(form.removing).toBe(false);
    form.askRemove();
    await form.remove();
    expect(gone).toEqual(["research"]);
  });

  test("a bot that cannot be removed says why in its row, and asks again", async () => {
    const { form, gone } = settings({ deleteBot: () => Promise.reject(refusal('bot "research" has a task that has not ended, so it stays')) });
    await form.load();
    form.askRemove();
    await form.remove();
    expect(gone).toEqual([]);
    expect(form.removing).toBe(true);
    expect(form.problems.form).toBe('bot "research" has a task that has not ended, so it stays');
    form.cancelRemove();
    expect(form.problems.form).toBeUndefined();
  });
});

describe("the Folder field's text", () => {
  const HOME_DIR = "/Users/p";
  const BASE = `${HOME_DIR}/.operad/bots`;

  test("a new bot starts with the default folder and its slash, written with ~; the folder already chosen without one", () => {
    expect(folderStart("new", undefined, BASE)).toBe("~/.operad/bots/");
    expect(folderStart("new", `${HOME_DIR}/Work/notes`, BASE)).toBe("~/Work/notes");
    expect(folderStart("new", undefined, undefined)).toBe("");
  });

  test("a bot's settings start with its present folder", () => {
    expect(folderStart("settings", `${BASE}/research`, BASE)).toBe("~/.operad/bots/research");
    expect(folderStart("settings", undefined, BASE)).toBe("");
  });

  test("a leading ~ is written out with the home folder of the same machine, and only a leading one", () => {
    expect(expandedPath("~/Work", BASE)).toBe(`${HOME_DIR}/Work`);
    expect(expandedPath("~", BASE)).toBe(HOME_DIR);
    expect(expandedPath("~x/Work", BASE)).toBe("~x/Work");
    expect(expandedPath("/a/~/b", BASE)).toBe("/a/~/b");
    expect(expandedPath("~/Work", undefined)).toBe("~/Work");
  });

  test("new bot: the default folder unchanged, with or without its slash, or an emptied field, chooses nothing", () => {
    expect(folderTyped("new", "~/.operad/bots/", BASE, undefined)).toBeUndefined();
    expect(folderTyped("new", "~/.operad/bots", BASE, undefined)).toBeUndefined();
    expect(folderTyped("new", `${BASE}/`, BASE, undefined)).toBeUndefined();
    expect(folderTyped("new", "  ", BASE, undefined)).toBeUndefined();
  });

  test("new bot: anything longer is the folder as typed, with ~ written out", () => {
    expect(folderTyped("new", "~/.operad/bots/scout", BASE, undefined)).toBe(`${BASE}/scout`);
    expect(folderTyped("new", "/srv/work", BASE, undefined)).toBe("/srv/work");
    expect(folderTyped("new", "~/Work/notes/", BASE, undefined)).toBe(`${HOME_DIR}/Work/notes/`);
  });

  test("settings: the folder as typed with ~ written out, the same as the one written out; an emptied field is no change", () => {
    const present = `${BASE}/research`;
    expect(folderTyped("settings", "~/.operad/bots/research", BASE, present)).toBe(present);
    expect(folderTyped("settings", BASE, BASE, present)).toBe(BASE);
    expect(folderTyped("settings", "", BASE, present)).toBeUndefined();
  });

  test("~ stands for the home of the folder shown, not of a default folder with another home or none", () => {
    for (const base of ["/srv/operad/bots", "/home/other/.operad/bots"]) {
      expect(folderTyped("settings", "~/work", base, "/home/me/work")).toBe("/home/me/work");
      expect(folderTyped("new", "~/work", base, "/home/me/work")).toBe("/home/me/work");
    }
    // A present folder outside any home shows no `~`: a typed one is the default folder's home.
    expect(folderTyped("settings", "~/work", "/home/me/.operad/bots", "/srv/work")).toBe("/home/me/work");
  });

  test("options that come while the field is open and nothing is typed fill it with the default, caret at the end; what was typed stays", () => {
    expect(folderField(undefined, "new", undefined, undefined)).toEqual({ text: "", caret: 0 });
    expect(folderField(undefined, "new", undefined, BASE)).toEqual({ text: "~/.operad/bots/", caret: 15 });
    expect(folderField("~/Wo", "new", undefined, undefined)).toEqual({ text: "~/Wo", caret: undefined });
    expect(folderField("~/Wo", "new", undefined, BASE)).toEqual({ text: "~/Wo", caret: undefined });
    expect(folderField("", "new", undefined, BASE)).toEqual({ text: "", caret: undefined });
  });
});
