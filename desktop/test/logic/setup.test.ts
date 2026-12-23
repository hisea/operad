import { describe, expect, test } from "bun:test";
import type { AgentSetting, AgentSettingsList, AgentState } from "../../src/api/operad-api";
import { choiceOf, setupDoneOf, withSetupDone } from "../../src/logic/settings";
import { listedSections } from "../../src/logic/settingspage";
import {
  AgentList,
  agentRows,
  anyUsable,
  botCardKind,
  endsSetup,
  firstBotAgent,
  missingGit,
  readyAgent,
  serverPlace,
  setupRows,
  setupServer,
  shownCommand,
  showsSetup,
  type AgentRow,
  type SetupFacts,
} from "../../src/logic/setup";

const agent = (name: string, state?: AgentState): AgentSetting => ({
  name,
  sessions: 1,
  wallTimeSecs: 1,
  stallSecs: 1,
  usage: [],
  ...(state === undefined ? {} : { state, loginCommand: `${name} login`, installCommand: `install ${name}` }),
});

const rows = (...agents: AgentSetting[]): readonly AgentRow[] => agentRows({ agents }, "this-computer");

describe("a login command as it is shown", () => {
  test("pi's own program is shown as pi, however it is run", () => {
    const own = [
      "'/Applications Support/server/1.0.1/bun' --no-env-file --config=/dev/null '/Applications Support/server/1.0.1/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js' auth login anthropic",
      "/opt/node/bin/node /home/a/.operad/pi/node_modules/@earendil-works/pi-coding-agent/dist/cli.js auth login anthropic",
      '"C:\\Program Files\\bun.exe" "C:\\a b\\@earendil-works\\pi-coding-agent\\dist\\cli.js" auth login anthropic',
    ];
    expect(own.map(shownCommand)).toEqual(own.map(() => "pi auth login anthropic"));
  });

  test("every other command is shown as it is", () => {
    const others = ["pi auth login xai", "claude auth login", "echo auth login x", "/a/pi-coding-agent/dist/cli.js", "/a/other-agent/dist/cli.js auth login x"];
    expect(others.map(shownCommand)).toEqual(others);
  });
});

describe("which state gives which row", () => {
  const cases: readonly [string, AgentState, "this-computer" | "elsewhere", Partial<AgentRow>][] = [
    ["logged in: nothing to do", "logged-in", "this-computer", {}],
    ["needs login here: Log in runs the login command", "needs-login", "this-computer", { logIn: "codex login" }],
    ["needs login elsewhere: the command is copied, no Log in", "needs-login", "elsewhere", { run: "codex login" }],
    ["not installed: the install command, never a button", "not-installed", "this-computer", { run: "install codex" }],
    ["not installed elsewhere: the same", "not-installed", "elsewhere", { run: "install codex" }],
    ["checking: nothing to do", "checking", "this-computer", {}],
    ["cannot be told here: Log in too", "unknown", "this-computer", { logIn: "codex login" }],
    ["cannot be told elsewhere: the command is copied", "unknown", "elsewhere", { run: "codex login" }],
  ];
  for (const [name, state, place, extra] of cases) {
    test(name, () => {
      expect(agentRows({ agents: [agent("codex", state)] }, place)).toEqual([{ agent: "codex", title: "Codex", state, comesWithOperad: false, ...extra }]);
    });
  }

  test("the rows stand in the boards' order under their makers' names, pi says it comes with operad, and others come last", () => {
    const found = rows(agent("radian", "unknown"), agent("agy", "checking"), agent("pi", "logged-in"), agent("claude", "logged-in"), agent("grok", "logged-in"), agent("codex", "logged-in"));
    expect(found.map((row) => row.title)).toEqual(["Claude", "Codex", "pi", "Grok", "Antigravity", "radian"]);
    expect(found.filter((row) => row.comesWithOperad).map((row) => row.agent)).toEqual(["pi"]);
    expect(setupRows(found).map((row) => row.agent)).toEqual(["claude", "codex", "pi", "grok", "agy"]);
  });

  test("an older server, which tells no state, gives no row", () => {
    expect(rows(agent("claude"), agent("pi"))).toEqual([]);
  });

  test("a bot can be made once an agent is logged in or its state cannot be told", () => {
    const usable: Readonly<Record<AgentState, boolean>> = { "logged-in": true, unknown: true, "needs-login": false, "not-installed": false, checking: false };
    for (const [state, expected] of Object.entries(usable) as [AgentState, boolean][]) expect([state, anyUsable(rows(agent("claude", state)))]).toEqual([state, expected]);
  });

  test("the first bot's card has Create on the first agent that is logged in, else the New bot button", () => {
    const cases: readonly (readonly [string, readonly AgentRow[], string, string | undefined])[] = [
      ["the first logged in of the boards' order", rows(agent("codex", "logged-in"), agent("claude", "needs-login"), agent("pi", "logged-in")), "create", "codex"],
      ["a state that cannot be told is not logged in", rows(agent("claude", "unknown")), "new-bot", undefined],
      ["none ready", rows(agent("claude", "not-installed"), agent("pi", "needs-login")), "blocked", undefined],
    ];
    for (const [name, found, kind, ready] of cases) expect([name, botCardKind(found), readyAgent(found)]).toEqual([name, kind, ready]);
  });

  test("the first bot's agent follows the logins, and the person's choice while it is logged in", () => {
    const two = rows(agent("claude", "logged-in"), agent("codex", "logged-in"));
    const lower = rows(agent("claude", "needs-login"), agent("codex", "logged-in"));
    const cases: readonly (readonly [string, readonly AgentRow[], string | undefined, string | undefined])[] = [
      ["nothing chosen: the first logged in, also one that logged in above", two, undefined, "claude"],
      ["a choice that is logged in stays", two, "codex", "codex"],
      ["a choice that is logged out gives way to the first logged in", lower, "claude", "codex"],
      ["a choice whose state cannot be told is not logged in", rows(agent("claude", "unknown"), agent("codex", "logged-in")), "claude", "codex"],
      ["none logged in any more", rows(agent("claude", "needs-login"), agent("codex", "checking")), "codex", undefined],
    ];
    for (const [name, found, chosen, on] of cases) expect([name, firstBotAgent(found, chosen)]).toEqual([name, on]);
  });

  test("git's line is there only when the server says git is missing", () => {
    expect(missingGit({ agents: [] })).toBeUndefined();
    expect(missingGit({ agents: [], git: { installed: true, installCommand: "x" } })).toBeUndefined();
    expect(missingGit({ agents: [], git: { installed: false } })).toEqual({});
    expect(missingGit({ agents: [], git: { installed: false, installCommand: "xcode-select --install" } })).toEqual({ command: "xcode-select --install" });
  });
});

describe("when the first run's page shows", () => {
  const first: SetupFacts = { done: false, bots: 0, projects: 0, rows: rows(agent("claude", "needs-login")) };
  const cases: readonly [string, Partial<SetupFacts>, boolean][] = [
    ["a first run", {}, true],
    ["the settings file not read yet", { done: undefined }, false],
    ["skipped", { done: true }, false],
    ["the bots not read, or no network", { bots: undefined }, false],
    ["the projects not read", { projects: undefined }, false],
    ["a bot", { bots: 1 }, false],
    ["a project", { projects: 1 }, false],
    ["the agents not read: a server that does not answer", { rows: undefined }, false],
    ["no agent the page can list: an older server", { rows: [] }, false],
  ];
  for (const [name, change, shows] of cases) {
    test(name, () => expect(showsSetup({ ...first, ...change })).toBe(shows));
  }

  test("a bot or a project ends it", () => {
    expect(endsSetup({ bots: 0, projects: 0 })).toBe(false);
    expect(endsSetup({ bots: undefined, projects: undefined })).toBe(false);
    expect(endsSetup({ bots: 1, projects: undefined })).toBe(true);
    expect(endsSetup({ bots: undefined, projects: 1 })).toBe(true);
  });

  test("it ends for one server at a time, and the settings file keeps every other key", () => {
    const remote = { kind: "remote", url: "http://10.0.0.5:8766" } as const;
    expect(setupServer({ kind: "local", url: "http://127.0.0.1:9999" })).toBe("local");
    expect(setupServer(remote)).toBe(remote.url);
    expect(serverPlace(remote)).toBe("elsewhere");
    expect(serverPlace({ kind: "local" })).toBe("this-computer");
    const text = withSetupDone(withSetupDone(JSON.stringify({ address: remote.url, setupDone: 3 }), "local"), "local");
    expect(JSON.parse(text)).toEqual({ address: remote.url, setupDone: ["local"] });
    expect(setupDoneOf(text, "local")).toBe(true);
    expect(setupDoneOf(text, remote.url)).toBe(false);
    expect(setupDoneOf(withSetupDone(text, remote.url), "local")).toBe(true);
    expect(choiceOf(text)).toEqual({ kind: "remote", address: remote.url });
  });

  test("Settings lists Agents only when the server tells their states", () => {
    expect(listedSections(true, true, false, false, true)).toEqual(["language", "theme", "fonts", "tailnet", "agents", "nodes"]);
    expect(listedSections(true, true)).not.toContain("agents");
  });
});

describe("reading and watching the agents", () => {
  const watch = () => {
    const asked = { reads: 0, watches: 0 };
    let answer: () => Promise<AgentSettingsList> = async () => ({ agents: [agent("claude", "needs-login")] });
    const shown: AgentSettingsList[] = [];
    let opened: () => void = () => undefined;
    const open = new Promise<void>((done) => {
      opened = done;
    });
    let push: (event: unknown) => void = () => undefined;
    const list = new AgentList(
      {
        readAgentSettings: async () => {
          asked.reads += 1;
          return await answer();
        },
        watchAgentStatus: async () => {
          asked.watches += 1;
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              push = (event) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
            },
          });
          opened();
          return new Response(body);
        },
      },
      (next) => shown.push(next),
    );
    return { list, asked, shown, open, push: (event: unknown) => push(event), answers: (next: typeof answer) => (answer = next) };
  };
  /** Lets every answer already given be taken. */
  const settled = () => new Promise<void>((done) => setImmediate(done));

  test("following reads, watches, and reads again at each change; the same answer is told once", async () => {
    const made = watch();
    const stop = made.list.follow();
    await made.open;
    await settled();
    expect(made.shown).toHaveLength(1);
    made.answers(async () => ({ agents: [agent("claude", "logged-in")] }));
    made.push({ type: "agents" });
    await settled();
    expect(made.shown.map((next) => next.agents[0]?.state)).toEqual(["needs-login", "logged-in"]);
    stop();
  });

  test("an answer still on its way when the list is dropped, as at a switch of servers, is not told", async () => {
    const made = watch();
    const late = Promise.withResolvers<AgentSettingsList>();
    made.answers(() => late.promise);
    made.list.follow();
    made.list.drop();
    late.resolve({ agents: [agent("claude", "logged-in")] });
    await settled();
    expect(made.shown).toEqual([]);
    expect(made.asked.watches).toBe(0);
  });

  test("a server that tells no state is not watched", async () => {
    const made = watch();
    made.answers(async () => ({ agents: [agent("claude")] }));
    made.list.follow();
    await settled();
    expect(made.asked).toEqual({ reads: 1, watches: 0 });
  });

  test("a read that fails tells nothing and is not watched", async () => {
    const made = watch();
    made.answers(async () => {
      throw new Error("no network");
    });
    made.list.follow();
    await settled();
    expect(made.shown).toEqual([]);
    expect(made.asked.watches).toBe(0);
  });
});
