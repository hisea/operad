import { describe, expect, test } from "bun:test";
import { OperadApiError, type ChatSettings } from "../../src/api/operad-api";
import { chatRefusalLine, choicesOf, commandsFor, hasList, skillCommandText, modelGroups, modelRowLine, modelRowsOf, moved, providerOf, reasonFor, valueText, waitingLine } from "../../src/logic/botmenu";
import { markedRuns } from "../../src/logic/fuzzy";
import { applyEvent, chatView, followChat, withFresh, withMessage, withSettings, withWaiting } from "../../src/logic/chatstate";
import { chatRows } from "../../src/logic/chatpage";
import { chat, fakeClient, fakeStream, message } from "../fake";

const settings = (over: Partial<ChatSettings> = {}): ChatSettings => ({
  model: { value: "anthropic/opus", isDefault: true },
  effort: { isDefault: true },
  access: { value: "plan", isDefault: true },
  options: { models: ["anthropic/opus", "anthropic/sonnet"], typed: false, efforts: ["low", "high"], access: ["plan", "edits"] },
  ...over,
});

describe("the commands", () => {
  test("a slash at the start of the line lists /model, /effort, /new and /reflect, and not /review, /retry or /status", () => {
    expect(commandsFor("/", settings()).map((command) => command.name)).toEqual(["/model", "/effort", "/new", "/reflect"]);
    expect(commandsFor("/re", settings())).toEqual([{ name: "/reflect", line: "Read the recent chats and propose what to remember." }]);
    expect(commandsFor("/rev", settings())).toEqual([]);
    expect(commandsFor("/review", settings())).toEqual([]);
  });

  test("the text after the slash narrows the list; a name no command starts, a space or a line before it lists nothing", () => {
    expect(commandsFor("/ne", settings()).map((command) => command.name)).toEqual(["/new"]);
    expect(commandsFor("/E", settings()).map((command) => command.name)).toEqual(["/effort"]);
    expect(commandsFor("/zzz", settings())).toEqual([]);
    expect(commandsFor("", settings())).toEqual([]);
    expect(commandsFor("/new now", settings())).toEqual([]);
    expect(commandsFor("see /new", settings())).toEqual([]);
    expect(commandsFor("/new\n", settings())).toEqual([]);
  });

  test("a server without the menu offers none; an agent with no models or efforts is not offered them", () => {
    expect(commandsFor("/", undefined)).toEqual([]);
    const bare = settings({ options: { models: [], typed: false, efforts: [], access: ["full"] } });
    expect(commandsFor("/", bare).map((command) => command.name)).toEqual(["/new", "/reflect"]);
  });

  const skills = [{ name: "pdf", description: "Reads PDF files." }, { name: "new" }, { name: "effortless" }];

  test("the skills follow the commands, filtered by what is typed; one named like a command of the field is left out", () => {
    expect(commandsFor("/", settings(), skills).map((command) => command.name)).toEqual(["/model", "/effort", "/new", "/reflect", "/pdf", "/effortless"]);
    expect(commandsFor("/P", settings(), skills)).toEqual([{ name: "/pdf", line: "Reads PDF files.", skill: "pdf" }]);
    expect(commandsFor("/new", settings(), skills).map((command) => command.line)).toEqual(["New topic"]);
    // A server with no menu still says its skills.
    expect(commandsFor("/p", undefined, skills).map((command) => command.name)).toEqual(["/pdf"]);
    // The first line is what is typed; a space on it ends the list.
    expect(commandsFor("/p\nthe rest", settings(), skills).map((command) => command.name)).toEqual(["/pdf"]);
    expect(commandsFor("/pdf this", settings(), skills)).toEqual([]);
  });

  test("a chosen skill stands at the start with a space, and the rest of the text is kept", () => {
    expect(skillCommandText("/p", "pdf")).toBe("/pdf ");
    expect(skillCommandText("/", "pdf")).toBe("/pdf ");
    expect(skillCommandText("/p\nthe rest", "pdf")).toBe("/pdf \nthe rest");
    expect(skillCommandText("sum this up", "pdf")).toBe("/pdf sum this up");
  });

  test("the mark wraps at both ends", () => {
    expect(moved(0, 3, "up")).toBe(2);
    expect(moved(2, 3, "down")).toBe(0);
    expect(moved(1, 3, "down")).toBe(2);
    expect(moved(0, 0, "down")).toBe(0);
  });
});

describe("the menu's lists", () => {
  test("Default comes first and is marked while the bot's own is in force; the others are what the server lists", () => {
    const choices = choicesOf(settings(), "effort");
    expect(choices.map((choice) => [choice.value, choice.label, choice.chosen])).toEqual([
      [null, "Default", true],
      ["low", "low", false],
      ["high", "high", false],
    ]);
    const chosen = choicesOf(settings({ effort: { value: "high", isDefault: false } }), "effort");
    expect(chosen.map((choice) => choice.chosen)).toEqual([false, false, true]);
    expect(choicesOf(settings(), "model").map((choice) => choice.label)).toEqual(["Default", "opus", "sonnet"]);
  });

  test("a long list of models keeps the agent's order whichever is chosen; the chosen row is marked in its own place", () => {
    const models = Array.from({ length: 30 }, (_, at) => `p/model-${String(at).padStart(2, "0")}`);
    const long = settings({ model: { value: "p/model-20", isDefault: false }, options: { models, typed: false, efforts: [], access: ["plan"] } });
    const choices = choicesOf(long, "model");
    expect(choices.map((choice) => choice.value)).toEqual([null, ...models]);
    expect(choices.filter((choice) => choice.chosen).map((choice) => choice.value)).toEqual(["p/model-20"]);
    expect(choices.findIndex((choice) => choice.chosen)).toBe(21);
  });

  test("access has the three levels in the words of the bot's settings, and what the agent cannot carry is dimmed", () => {
    const choices = choicesOf(settings(), "access");
    expect(choices.map((choice) => [choice.value, choice.label, choice.dimmed])).toEqual([
      [null, "Default", false],
      ["plan", "Ask first", false],
      ["edits", "Edit its folder", false],
      ["full", "Full access", true],
    ]);
  });

  test("the row at the top says the value in force: the model's short name, Default for an agent's own effort, the level's words", () => {
    expect(valueText(settings(), "model", undefined)).toBe("opus");
    expect(valueText(settings({ model: { isDefault: true } }), "model", "anthropic/sonnet")).toBe("sonnet");
    expect(valueText(settings(), "effort", undefined)).toBe("Default");
    expect(valueText(settings({ effort: { value: "high", isDefault: false } }), "effort", undefined)).toBe("high");
    expect(valueText(settings(), "access", undefined)).toBe("Ask first");
  });

  test("an agent that carries only full access says so for each level it cannot carry", () => {
    const only = settings({ options: { models: [], typed: false, efforts: [], access: ["full"] } });
    const plan = choicesOf(only, "access").find((choice) => choice.value === "plan");
    expect(plan !== undefined && reasonFor(only, "codex", plan)).toBe("codex works only with full access.");
    const open = choicesOf(settings(), "access").find((choice) => choice.value === "plan");
    expect(open !== undefined && reasonFor(settings(), "codex", open)).toBeUndefined();
  });
});

describe("the waiting messages", () => {
  const person = (id: string, text: string) => message({ id, from: "person", text });

  test("the read brings them in order and the events add, change and end them; an older server's chat has none and keeps none", () => {
    let view = chatView(chat({ kind: "bot", waiting: [person("w1", "one")] }));
    view = applyEvent(view, { data: { type: "waiting", message: person("w2", "two") } });
    view = applyEvent(view, { data: { type: "waiting", message: person("w2", "two") } });
    expect(view.waiting?.map((one) => one.id)).toEqual(["w1", "w2"]);
    view = applyEvent(view, { data: { type: "waiting-edit", message: "w2", text: "second" } });
    expect(view.waiting?.map((one) => one.text)).toEqual(["one", "second"]);
    view = applyEvent(view, { data: { type: "waiting-end", message: "w1", reason: "withdrawn" } });
    expect(view.waiting?.map((one) => one.id)).toEqual(["w2"]);
    // Sent: the message event puts it among the messages, and it waits no more.
    view = applyEvent(view, { data: { type: "message", message: person("w2", "second") } });
    expect(view.waiting).toEqual([]);
    expect(view.messages.map((one) => one.id)).toEqual(["m1", "w2"]);

    const old = applyEvent(chatView(chat({ kind: "bot" })), { data: { type: "waiting", message: person("w1", "one") } });
    expect(old.waiting).toBeUndefined();
  });

  test("a line shows the text, or the names of the files when there is none", () => {
    expect(waitingLine(message({ text: "hello" }))).toBe("hello");
    expect(waitingLine(message({ text: " ", attachments: [{ name: "a.png", type: "image/png", size: 1 }, { name: "b.log", type: "text/plain", size: 2 }] }))).toBe("a.png, b.log");
  });

  test("the stream is asked for them only when asked to", async () => {
    const fake = fakeClient({});
    const stream = fakeStream();
    const calls: unknown[][] = [];
    const client = { ...fake.client, chatEvents: async (...args: unknown[]) => (calls.push(args), stream.response) };
    const stop = new AbortController();
    void followChat({ client: client as typeof fake.client, chat: "c1", from: "5", include: "waiting", onEvent: () => undefined, signal: stop.signal });
    void followChat({ client: client as typeof fake.client, chat: "c2", from: "5", onEvent: () => undefined, signal: stop.signal });
    await Promise.resolve();
    stop.abort();
    expect(calls.map((call) => call.slice(0, 3))).toEqual([
      ["c1", "5", { include: "waiting" }],
      ["c2", "5", undefined],
    ]);
  });
});

describe("where a new session begins", () => {
  const person = (id: string) => message({ id, from: "person", text: id });

  test("the line stands after the last message while the next one starts it, and stays between the old and the new once it is sent", () => {
    let view = chatView(chat({ kind: "bot", messages: [person("m1"), message({ id: "m2" })] }));
    expect(chatRows(view).some((row) => row.kind === "begin")).toBe(false);
    view = withFresh(view);
    // The rows are newest first.
    expect(chatRows(view).map((row) => row.key)).toEqual(["begin:m2", "message:m2", "message:m1"]);
    view = withMessage(view, person("m3"));
    expect(view.fresh).toBeUndefined();
    expect(chatRows(view).map((row) => row.key)).toEqual(["message:m3", "begin:m2", "message:m2", "message:m1"]);
    // An agent's reply does not take the line away, and the next /new is another line.
    view = withMessage(view, message({ id: "m4" }));
    view = withMessage(withFresh(view), person("m5"));
    expect(chatRows(view).map((row) => row.key)).toEqual(["message:m5", "begin:m4", "message:m4", "message:m3", "begin:m2", "message:m2", "message:m1"]);
  });

  test("a chat the server says begins a new session on the next message shows the line from the start", () => {
    const view = chatView(chat({ kind: "bot", newSession: true }));
    expect(chatRows(view).map((row) => row.key)).toEqual(["begin:m1", "message:m1"]);
  });

  test("the line stays after the chat is opened again: the stored message says it began a session", () => {
    const view = chatView(chat({ kind: "bot", messages: [person("m1"), message({ id: "m2" }), message({ id: "m3", from: "person", text: "m3", newSession: true }), message({ id: "m4" })] }));
    expect(chatRows(view).map((row) => row.key)).toEqual(["message:m4", "message:m3", "begin:m2", "message:m2", "message:m1"]);
    // A first message that began one has the line above it.
    const first = chatView(chat({ kind: "bot", messages: [message({ id: "m1", from: "person", text: "m1", newSession: true })] }));
    expect(chatRows(first).map((row) => row.key)).toEqual(["message:m1", "begin:"]);
  });

  test("a message that arrives saying it began a session draws the line, with no guess from the request", () => {
    const view = withMessage(chatView(chat({ kind: "bot", messages: [person("m1")] })), message({ id: "m2", from: "person", text: "m2", newSession: true }));
    expect(chatRows(view).map((row) => row.key)).toEqual(["message:m2", "begin:m1", "message:m1"]);
  });

  test("a waiting message that took the request has the line once it is sent, and none when it is withdrawn", () => {
    const waiting = message({ id: "w1", from: "person", text: "w1", newSession: true });
    const asked = withWaiting(withFresh(chatView(chat({ kind: "bot", waiting: [] }))), waiting);
    // The request is taken: no line at the end while it waits.
    expect(asked.fresh).toBeUndefined();
    expect(chatRows(asked).some((row) => row.kind === "begin")).toBe(false);
    // Sent: the line stands before it.
    const sent = withMessage(asked, waiting);
    expect(chatRows(sent).map((row) => row.key)).toEqual(["message:w1", "begin:m1", "message:m1"]);
    // Withdrawn, here or by another client: the next message begins nothing.
    const withdrawn = applyEvent(asked, { data: { type: "waiting-end", message: "w1", reason: "withdrawn" } });
    const next = withMessage(withdrawn, person("m5"));
    expect(chatRows(next).some((row) => row.kind === "begin")).toBe(false);
  });

  test("an agent's reply while the next message waits does not end the line", () => {
    const view = applyEvent(withFresh(chatView(chat({ kind: "bot" }))), { data: { type: "message", message: message({ id: "m2" }) } });
    expect(view.fresh).toBe(true);
    expect(chatRows(view).map((row) => row.key)).toEqual(["begin:m2", "message:m2", "message:m1"]);
  });
});

describe("the model list", () => {
  const models = (ids: string[], chosen?: string): ChatSettings =>
    settings({
      model: chosen === undefined ? { isDefault: true } : { value: chosen, isDefault: false },
      options: { models: ids, typed: false, efforts: [], access: ["full"] },
    });
  const labels = (groups: ReturnType<typeof modelGroups>): string[] => groups.map((group) => `${group.provider ?? "-"}: ${group.rows.map((row) => row.label).join(",")}`);

  test("the provider is the part of the id before the slash; a bare id has none", () => {
    expect(providerOf("anthropic/opus")).toBe("anthropic");
    expect(providerOf("bare")).toBeUndefined();
    expect(providerOf("/odd")).toBeUndefined();
  });

  test("model rows: no name, a name, and two models with one name", () => {
    const rowsOf = (ids: string[], modelOptions?: readonly { readonly value: string; readonly displayName?: string }[]) =>
      modelRowsOf(
        modelGroups(
          settings({ options: { models: ids, ...(modelOptions === undefined ? {} : { modelOptions }), typed: false, efforts: [], access: ["full"] } }),
          "",
        ),
      ).filter((row) => row.value !== null);
    const cases = [
      {
        what: "no name",
        rows: rowsOf(["xai/grok-4.7"], [{ value: "xai/grok-4.7" }]),
        expect: [{ label: "grok-4.7", detail: undefined, displayName: undefined, line: undefined }],
      },
      {
        what: "a name",
        rows: rowsOf(["anthropic/claude-opus-5"], [{ value: "anthropic/claude-opus-5", displayName: "Opus 5.6" }]),
        expect: [{ label: "Opus 5.6", detail: undefined, displayName: "Opus 5.6", line: "anthropic/claude-opus-5" }],
      },
      {
        what: "two models with one name",
        rows: rowsOf(
          ["a/one", "b/two"],
          [
            { value: "a/one", displayName: "Opus" },
            { value: "b/two", displayName: "Opus" },
          ],
        ),
        expect: [
          { label: "Opus", detail: "a/one", displayName: "Opus", line: "a/one" },
          { label: "Opus", detail: "b/two", displayName: "Opus", line: "b/two" },
        ],
      },
    ];
    for (const one of cases) {
      expect([
        one.what,
        one.rows.map((row) => ({ label: row.label, detail: row.detail, displayName: row.displayName, line: modelRowLine(row) })),
      ]).toEqual([one.what, one.expect]);
    }
  });

  test("Default first, then the models grouped by provider in the order each first appears", () => {
    const groups = modelGroups(models(["a/x", "b/y", "a/z", "bare"]), "");
    expect(labels(groups)).toEqual(["-: Default", "a: x,z", "b: y", "-: bare"]);
  });

  test("the chosen model stands first in its group, with its mark; Default is marked when the bot's own is in force", () => {
    const chosen = modelGroups(models(["a/x", "a/y", "a/z"], "a/z"), "");
    expect(labels(chosen)).toEqual(["-: Default", "a: z,x,y"]);
    expect(modelRowsOf(chosen).filter((row) => row.chosen).map((row) => row.label)).toEqual(["z"]);
    const own = modelGroups(models(["a/x", "a/y"]), "");
    expect(modelRowsOf(own).filter((row) => row.chosen).map((row) => row.label)).toEqual(["Default"]);
    expect(modelRowsOf(own)[0]?.value).toBeNull();
  });

  test("a search lists the matches only, the best first, and the groups follow the matches; Default is not offered", () => {
    const groups = modelGroups(models(["acme/xgpt", "zed/gpt-4", "acme/other"]), "gpt");
    expect(labels(groups)).toEqual(["zed: gpt-4", "acme: xgpt"]);
    expect(modelRowsOf(groups).map((row) => row.value)).toEqual(["zed/gpt-4", "acme/xgpt"]);
  });

  test("dsf finds deepseek-v4.1-flash; the name, the id and the provider are searched", () => {
    const list = models(["deepseek/deepseek-v4.1-pro", "deepseek/deepseek-v4.1-flash", "openai/gpt-5"]);
    expect(modelRowsOf(modelGroups(list, "dsf"))[0]?.id).toBe("deepseek/deepseek-v4.1-flash");
    expect(modelRowsOf(modelGroups(list, "openai")).map((row) => row.label)).toEqual(["gpt-5"]);
    expect(modelRowsOf(modelGroups(list, "ai/g")).map((row) => row.label)).toEqual(["gpt-5"]);
    expect(modelGroups(list, "ZZZ")).toEqual([]);
  });

  test("a search that is only spaces is no search; the chosen model is not moved up while searching", () => {
    const list = models(["a/x", "a/y"], "a/y");
    expect(labels(modelGroups(list, "  "))).toEqual(["-: Default", "a: y,x"]);
    expect(labels(modelGroups(list, "a"))[0]).toBe("a: x,y");
  });

  test("the matched positions of the label are given with a search, none without", () => {
    const list = models(["deepseek/deepseek-v4.1-flash"]);
    expect(modelRowsOf(modelGroups(list, "dsf"))[0]?.marked).toEqual([0, 4, 14]);
    expect(modelRowsOf(modelGroups(list, ""))[1]?.marked).toEqual([]);
  });

  test("a label is cut into runs, the marked ones apart", () => {
    expect(markedRuns("deepseek-v4.1-flash", [0, 4, 14])).toEqual([
      { text: "d", marked: true },
      { text: "eep", marked: false },
      { text: "s", marked: true },
      { text: "eek-v4.1-", marked: false },
      { text: "f", marked: true },
      { text: "lash", marked: false },
    ]);
    expect(markedRuns("abc", [])).toEqual([{ text: "abc", marked: false }]);
    expect(markedRuns("abc", [0, 1])).toEqual([{ text: "ab", marked: true }, { text: "c", marked: false }]);
    expect(markedRuns("", [])).toEqual([]);
  });
});

describe("the agent of the chat", () => {
  const agents = settings({
    agent: { value: "claude", isDefault: true },
    options: {
      agents: [
        { name: "claude", access: ["plan", "edits", "full"], choosable: true },
        { name: "codex", access: ["full"], choosable: false },
        { name: "agy", access: ["plan", "full"], choosable: false },
      ],
      models: [],
      typed: true,
      efforts: [],
      access: ["plan", "edits", "full"],
    },
  });

  test("Default comes first, then the installed agents; one that cannot carry the bot's access is dimmed, and says why when it carries only full", () => {
    const choices = choicesOf(agents, "agent");
    expect(choices.map((choice) => [choice.value, choice.label, choice.chosen, choice.dimmed])).toEqual([
      [null, "Default", true, false],
      ["claude", "claude", false, false],
      ["codex", "codex", false, true],
      ["agy", "agy", false, true],
    ]);
    expect(choices.map((choice) => reasonFor(agents, "claude", choice))).toEqual([undefined, undefined, "codex works only with full access.", undefined]);
    const chosen = choicesOf({ ...agents, agent: { value: "codex", isDefault: false } }, "agent");
    expect(chosen.filter((choice) => choice.chosen).map((choice) => choice.value)).toEqual(["codex"]);
  });

  test("the row says the agent in force, and a server that names no agents has no such list", () => {
    expect(valueText(agents, "agent", undefined)).toBe("claude");
    expect(hasList(agents, "agent")).toBe(true);
    expect(hasList(settings(), "agent")).toBe(false);
  });

  test("another agent is what the chat shows at once, without the earlier agent's model", () => {
    const view = chatView(chat({ agent: "claude", model: "anthropic/opus" }));
    const same = withSettings(view, agents);
    expect([same.agent, same.model]).toEqual(["claude", "anthropic/opus"]);
    const other = withSettings(view, { ...agents, agent: { value: "codex", isDefault: false } });
    expect([other.agent, other.model]).toEqual(["codex", undefined]);
  });

  test("a refusal for an agent this computer does not have is said in the app's words; another keeps the server's", () => {
    const missing = new OperadApiError(409, 'this server does not run an agent named "codex"', "agent");
    expect(chatRefusalLine(missing)).toBe("codex is not installed on this computer.");
    expect(chatRefusalLine(new OperadApiError(409, 'codex cannot carry the access "edits": it carries full', "agent"))).toContain("cannot carry");
    expect(chatRefusalLine(new Error("no network"))).toBe("no network");
  });
});

describe("why a dimmed agent or level cannot be chosen", () => {
  const all = ["plan", "edits", "full"] as const;
  const of = (access: readonly ("plan" | "edits" | "full")[], botAccess: "plan" | "edits" | "full"): ChatSettings =>
    settings({
      options: {
        models: [],
        typed: true,
        efforts: [],
        access: [...access],
        botAccess,
        agents: [
          { name: "claude", access: [...all], choosable: true },
          { name: "codex", access: ["full"], choosable: false },
          { name: "agy", access: ["plan", "full"], choosable: false },
        ],
      },
    });
  const reasons = (given: ChatSettings, list: "agent" | "access", agent: string): readonly (string | undefined)[] =>
    choicesOf(given, list).map((choice) => reasonFor(given, agent, choice));

  test("an agent that carries only full access says so", () => {
    expect(reasons(of(all, "edits"), "agent", "claude")[2]).toBe("codex works only with full access.");
  });

  test("any other dimmed agent names the bot's level", () => {
    expect(reasons(of(all, "edits"), "agent", "claude")[3]).toBe('agy does not support this bot\'s access, "Edit its folder".');
  });

  test("a dimmed level of an agent that carries only full access says so", () => {
    expect(reasons(of(["full"], "full"), "access", "codex")).toEqual([undefined, "codex works only with full access.", "codex works only with full access.", undefined]);
  });

  test("a dimmed level of an agent that carries more than one names that level", () => {
    expect(reasons(of(["plan", "full"], "full"), "access", "agy")).toEqual([undefined, undefined, 'agy does not support "Edit its folder".', undefined]);
  });
});
