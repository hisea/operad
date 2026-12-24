import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  SOURCES,
  defaultAgentNames,
  forgetUsageReadings,
  parseAgyUsage,
  parseCodexRateLimits,
  parseGrokUsage,
  parseOpencodeGoUsage,
  providerOfAgent,
  readAgentUsage,
  USAGE_FRESH_MS,
  watchAgentUsage,
  sourceForProvider,
  usageEnv,
  type AgentsSettings,
  type Snapshot,
  type Source,
  type SourceEnv,
  type UsageProject,
  type UsageQueue,
  type UsageReadRequest,
} from "../../../src/agents/index.ts";
import { cleanupTempRoots, manualClock, tempRoot } from "../../support.ts";
import { fakeRunner, testEnv } from "./support.ts";

afterAll(cleanupTempRoots);
beforeEach(forgetUsageReadings);

/** Reads with these parts each time; the last known readings are the module's. */
function readerOf(parts: UsageReadRequest) {
  return { read: (request: UsageReadRequest) => readAgentUsage({ wait: true, ...parts, ...request }) };
}

function sourceOf(id: string): Source {
  const found = SOURCES.find((source) => source.id === id);
  if (found === undefined) throw new Error(`the usage sources have no ${id}`);
  return found;
}

function fakeSource(
  id: string,
  title: string,
  read: (env: SourceEnv) => Promise<Snapshot>,
  titleOf?: (snapshot: Snapshot) => string,
): Source {
  return {
    id,
    title,
    ...(titleOf === undefined ? {} : { titleOf }),
    available: () => Promise.resolve(true),
    read,
  };
}

function providerSource(id: string, title: string): Source {
  return fakeSource(id, title, () => Promise.resolve({ windows: [{ label: "7d", usedPercent: 10 }] }));
}

function projectWithQueues(queues: Readonly<Record<string, UsageQueue>>): UsageProject {
  return { settings: () => ({ queues }) };
}

/** Settings of a home that has these agents, each with its model when it names one. */
function homeWith(models: Readonly<Record<string, string | undefined>>): AgentsSettings {
  return {
    agents: Object.fromEntries(
      Object.entries(models).map(([agent, model]) => [
        agent,
        { wallTimeSecs: 3600, stallSecs: 600, ...(model === undefined ? {} : { model }) },
      ]),
    ),
  };
}

const HOME_AGENTS = homeWith({
  claude: undefined,
  codex: undefined,
  pi: "opencode-go/deepseek",
  grok: undefined,
  agy: undefined,
  radian: "opencode-go/deepseek",
});

describe("the providers the home's agents use have sources", () => {
  test("every provider of every home agent has a usage source", () => {
    const agents = [...defaultAgentNames(), ...defaultAgentNames(HOME_AGENTS)];
    const providers: string[] = [];
    for (const agent of agents) {
      const provider = providerOfAgent(agent, HOME_AGENTS.agents[agent]?.model);
      providers.push(provider);
      if (sourceForProvider(provider) === undefined) {
        throw new Error(`the agent ${agent} uses provider ${provider}, which has no usage source`);
      }
      expect(
        SOURCES.some((source) => source.id === provider),
        `the agent ${agent} uses provider ${provider}, which is not in SOURCES`,
      ).toBe(true);
    }
    expect(providers).toEqual([
      "claude",
      "opencode-go",
      "codex",
      "grok",
      "agy",
      "claude",
      "codex",
      "opencode-go",
      "grok",
      "agy",
      "opencode-go",
    ]);
  });

  test("readAgentUsage keeps a row for every provider in use, even when its source cannot answer", async () => {
    const rows = await readAgentUsage({
      wait: true,
      agents: ["claude", "codex", "pi", "grok", "agy"],
      env: testEnv({
        runner: fakeRunner({ missing: ["claude", "codex", "grok", "agy"] }),
        piAuthFile: join("/nonexistent", "auth.json"),
      }),
    });
    expect(rows.map((row) => row.id)).toEqual(["claude", "codex", "opencode-go", "grok", "agy"]);
    expect(rows.every((row) => row.stale && row.error !== undefined && row.windows.length === 0)).toBe(true);
    expect(rows.map((row) => row.error)).toEqual([
      "claude command is missing",
      "codex command is missing",
      "pi holds no OpenCode Go key",
      "grok command is missing",
      "agy command is missing",
    ]);
  });

  test("a model names another subscription for pi and radian, and an unknown agent keeps its own name", () => {
    expect(providerOfAgent("pi", "openai-codex/gpt-5")).toBe("codex");
    expect(providerOfAgent("pi", "xai/grok-4")).toBe("grok");
    expect(providerOfAgent("pi", "opencode-go/deepseek")).toBe("opencode-go");
    expect(providerOfAgent("pi")).toBe("opencode-go");
    expect(providerOfAgent("radian", "claude/sonnet")).toBe("claude");
    expect(providerOfAgent("mystery")).toBe("mystery");
    expect(providerOfAgent("mystery", "opencode-go/deepseek")).toBe("opencode-go");
  });
});

describe("a reading gives share left, reset, last read, stale and tightest", () => {
  test("a plan and each window become share left, with the tightest window named", async () => {
    const reset = 2_000_000;
    const source = fakeSource(
      "claude",
      "Claude",
      () =>
        Promise.resolve({
          plan: "max",
          windows: [
            { label: "5h", usedPercent: 5, resetsAt: reset },
            { label: "7d", usedPercent: 57, resetsAt: reset },
            { label: "7d", group: "Sonnet", usedPercent: 90, resetsAt: reset },
          ],
        }),
      (snapshot) => (snapshot.plan === undefined ? "Claude" : `Claude ${snapshot.plan}`),
    );
    const reader = readerOf({
      sources: [source],
      env: testEnv(),
      now: () => 1_000,
    });
    const rows = await reader.read({ agents: ["claude"] });
    expect(rows).toEqual([
      {
        id: "claude",
        title: "Claude max",
        plan: "max",
        windows: [
          { label: "5h", leftPercent: 95, resetsAt: reset },
          { label: "7d", leftPercent: 43, resetsAt: reset },
          { label: "7d", group: "Sonnet", leftPercent: 10, resetsAt: reset },
        ],
        tightest: { label: "7d", group: "Sonnet", leftPercent: 10, resetsAt: reset },
        checkedAt: 1_000,
        stale: false,
      },
    ]);
    // The public shape has share left and no cost, token or past-window data.
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual(
      ["checkedAt", "id", "plan", "stale", "tightest", "title", "windows"].sort(),
    );
    expect(Object.keys(rows[0]?.windows[0] ?? {}).sort()).toEqual(["label", "leftPercent", "resetsAt"]);
  });

  test("an exhausted window has nothing left and wins the tightest place", async () => {
    const source = fakeSource("claude", "Claude", () =>
      Promise.resolve({
        windows: [
          { label: "5h", usedPercent: 10 },
          { label: "7d", usedPercent: 80, limited: true, resetsAt: 9_000 },
          { label: "30d", usedPercent: 70 },
        ],
      }),
    );
    const reader = readerOf({ sources: [source], env: testEnv(), now: () => 5 });
    const [row] = await reader.read({ agents: ["claude"] });
    expect(row?.windows).toEqual([
      { label: "5h", leftPercent: 90 },
      { label: "7d", leftPercent: 0, resetsAt: 9_000, limited: true },
      { label: "30d", leftPercent: 30 },
    ]);
    expect(row?.tightest).toEqual({ label: "7d", leftPercent: 0, resetsAt: 9_000, limited: true });
  });

  test("a failed refresh keeps the last known numbers marked stale and says why", async () => {
    let now = 1_000;
    let answer: Snapshot = { plan: "plus", windows: [{ label: "5h", usedPercent: 40, resetsAt: 50_000 }] };
    const source = fakeSource(
      "codex",
      "Codex",
      () => Promise.resolve(answer),
      (snapshot) => (snapshot.plan === undefined ? "Codex" : `Codex ${snapshot.plan}`),
    );
    const reader = readerOf({ sources: [source], env: testEnv(), now: () => now });
    const first = await reader.read({ agents: ["codex"] });
    expect(first[0]).toEqual({
      id: "codex",
      title: "Codex plus",
      plan: "plus",
      windows: [{ label: "5h", leftPercent: 60, resetsAt: 50_000 }],
      tightest: { label: "5h", leftPercent: 60, resetsAt: 50_000 },
      checkedAt: 1_000,
      stale: false,
    });

    now = 62_000;
    answer = { windows: [], error: "not signed in" };
    const stale = await reader.read({ agents: ["codex"] });
    expect(stale).toEqual([
      {
        id: "codex",
        title: "Codex plus",
        plan: "plus",
        windows: [{ label: "5h", leftPercent: 60, resetsAt: 50_000 }],
        tightest: { label: "5h", leftPercent: 60, resetsAt: 50_000 },
        checkedAt: 1_000,
        stale: true,
        error: "not signed in",
      },
    ]);

    now = 123_000;
    answer = { windows: [{ label: "7d", usedPercent: 20 }] };
    const fresh = await reader.read({ agents: ["codex"] });
    expect(fresh[0]).toEqual({
      id: "codex",
      title: "Codex",
      windows: [{ label: "7d", leftPercent: 80 }],
      tightest: { label: "7d", leftPercent: 80 },
      checkedAt: 123_000,
      stale: false,
    });
  });

  test("a first failure has no numbers and still gives its row and reason", async () => {
    const source = fakeSource("grok", "Grok", () =>
      Promise.resolve({ windows: [], error: "grok usage printed no limits; is grok signed in?" }),
    );
    const reader = readerOf({ sources: [source], env: testEnv(), now: () => 7 });
    const rows = await reader.read({ agents: ["grok"] });
    expect(rows).toEqual([
      {
        id: "grok",
        title: "Grok",
        windows: [],
        stale: true,
        error: "grok usage printed no limits; is grok signed in?",
      },
    ]);
    expect(rows[0]?.checkedAt).toBeUndefined();
    expect(rows[0]?.tightest).toBeUndefined();
  });

  test("a source that throws fails only its own row; the others still answer", async () => {
    const signedOut = fakeSource("claude", "Claude", () =>
      Promise.resolve({ windows: [], error: "not signed in" }),
    );
    const down = fakeSource("codex", "Codex", () => Promise.reject(new Error("the provider is down")));
    const good = fakeSource("grok", "Grok", () =>
      Promise.resolve({ windows: [{ label: "7d", usedPercent: 6 }] }),
    );
    const reader = readerOf({ sources: [signedOut, down, good], env: testEnv(), now: () => 0 });
    const rows = await reader.read({ agents: ["claude", "codex", "grok"] });
    expect(rows.map((row) => [row.id, row.stale, row.error])).toEqual([
      ["claude", true, "not signed in"],
      ["codex", true, "the provider is down"],
      ["grok", false, undefined],
    ]);
    expect(rows[2]?.windows).toEqual([{ label: "7d", leftPercent: 94 }]);
  });

  test("an agent with no source keeps its row with a reason", async () => {
    const reader = readerOf({ sources: SOURCES, env: testEnv(), now: () => 0 });
    const rows = await reader.read({ agents: ["mystery"] });
    expect(rows).toEqual([
      {
        id: "mystery",
        title: "mystery",
        windows: [],
        stale: true,
        error: "no usage source for mystery",
      },
    ]);
  });

  test("two reads started together share one reading of a provider", async () => {
    let reads = 0;
    let release: (snapshot: Snapshot) => void = () => undefined;
    const source = fakeSource("claude", "Claude", () => {
      reads += 1;
      return new Promise<Snapshot>((resolve) => {
        release = resolve;
      });
    });
    const reader = readerOf({ sources: [source], env: testEnv(), now: () => 0 });
    const first = reader.read({ agents: ["claude"] });
    const second = reader.read({ agents: ["claude"] });
    await new Promise((resolve) => setImmediate(resolve));
    expect(reads).toBe(1);
    release({ windows: [{ label: "5h", usedPercent: 10 }] });
    expect((await first)[0]?.windows).toEqual([{ label: "5h", leftPercent: 90 }]);
    expect((await second)[0]?.windows).toEqual([{ label: "5h", leftPercent: 90 }]);
    expect(reads).toBe(1);
  });

  test("the module's one function keeps the last known numbers until a test forgets them", async () => {
    let now = 100;
    let answer: Snapshot = { windows: [{ label: "5h", usedPercent: 20 }] };
    const source = fakeSource("claude", "Claude", () => Promise.resolve(answer));
    const request = {
      wait: true,
      agents: ["claude"],
      sources: [source],
      env: testEnv(),
      now: () => now,
    };
    expect((await readAgentUsage(request))[0]?.windows).toEqual([{ label: "5h", leftPercent: 80 }]);
    now = 100 + USAGE_FRESH_MS;
    answer = { windows: [], error: "command missing" };
    expect((await readAgentUsage(request))[0]).toMatchObject({
      windows: [{ label: "5h", leftPercent: 80 }],
      checkedAt: 100,
      stale: true,
      error: "command missing",
    });
    forgetUsageReadings();
    const after = await readAgentUsage(request);
    expect(after[0]?.windows).toEqual([]);
    expect(after[0]?.stale).toBe(true);
    expect(after[0]?.checkedAt).toBeUndefined();
  });

  test("the agents' settings choose the providers and duplicate providers have one row", async () => {
    const source = fakeSource("opencode-go", "OpenCode Go", () =>
      Promise.resolve({ windows: [{ label: "5h", usedPercent: 2 }] }),
    );
    const reader = readerOf({ sources: [source], env: testEnv(), now: () => 0 });
    const rows = await reader.read({
      agents: ["pi", "radian"],
      settings: homeWith({ claude: undefined, pi: "opencode-go/deepseek" }),
    });
    expect(rows.map((row) => row.id)).toEqual(["opencode-go"]);
  });
});

describe("project queues add the models their agents may run", () => {
  const PI_OPENCODE = homeWith({ pi: "opencode-go/deepseek-v4.1-flash" });
  const SOURCES_HERE = [
    providerSource("opencode-go", "OpenCode Go"),
    providerSource("codex", "Codex"),
    providerSource("grok", "Grok"),
    providerSource("claude", "Claude"),
  ];

  test.each([
    {
      name: "a home whose pi has the OpenCode Go model and a project whose queue allows an xai/ model gives both rows, once each",
      request: {
        settings: PI_OPENCODE,
        projects: [
          projectWithQueues({
            work: {
              agents: [{ agent: "pi", models: ["xai/grok-4.7", "xai/grok-4.6", "opencode-go/deepseek-v4.1-flash"] }],
            },
          }),
        ],
      },
      rows: [["opencode-go", "OpenCode Go"], ["grok", "Grok"]],
    },
    {
      name: "a queue model of an agent the home does not have adds none",
      request: {
        settings: PI_OPENCODE,
        projects: [
          projectWithQueues({
            work: {
              agents: [
                { agent: "claude", models: ["xai/grok-4.7"] },
                { agent: "grok", models: ["xai/grok-4.7"] },
                "pi",
              ],
            },
          }),
        ],
      },
      rows: [["opencode-go", "OpenCode Go"]],
    },
    {
      name: "two queues naming the same provider give one row, after today's rows in today's order",
      request: {
        settings: homeWith({ pi: "opencode-go/deepseek-v4.1-flash", codex: "openai-codex/gpt-5" }),
        queues: {
          first: { agents: [{ agent: "pi", models: ["xai/grok-4.7"] }] },
          second: { agents: [{ agent: "pi", models: ["grok/grok-4.6"] }] },
        },
      },
      rows: [["opencode-go", "OpenCode Go"], ["codex", "Codex"], ["grok", "Grok"]],
    },
  ])("$name", async ({ request, rows }) => {
    const reader = readerOf({ sources: SOURCES_HERE, env: testEnv(), now: () => 0 });
    const read = await reader.read(request);
    expect(read.map((row) => [row.id, row.title])).toEqual(rows);
  });

  test("removing the model from the queue removes the row at the next reading", async () => {
    let queues: Record<string, UsageQueue> = {
      work: { agents: [{ agent: "pi", models: ["xai/grok-4.7"] }] },
    };
    const project: UsageProject = { settings: () => ({ queues }) };
    const reader = readerOf({
      sources: [providerSource("opencode-go", "OpenCode Go"), providerSource("grok", "Grok")],
      env: testEnv(),
      now: () => 0,
    });
    const request = { settings: PI_OPENCODE, projects: [project] };
    expect((await reader.read(request)).map((row) => row.id)).toEqual(["opencode-go", "grok"]);
    queues = { work: { agents: [{ agent: "pi", models: ["opencode-go/deepseek-v4.1-flash"] }] } };
    expect((await reader.read(request)).map((row) => row.id)).toEqual(["opencode-go"]);
  });

  test("a project added or removed changes the rows at the next reading", async () => {
    const projects: UsageProject[] = [];
    const reader = readerOf({
      sources: [providerSource("opencode-go", "OpenCode Go"), providerSource("grok", "Grok")],
      env: testEnv(),
      now: () => 0,
    });
    const request = { settings: PI_OPENCODE, projects };
    expect((await reader.read(request)).map((row) => row.id)).toEqual(["opencode-go"]);
    projects.push(projectWithQueues({
      work: { agents: [{ agent: "pi", models: ["xai/grok-4.7"] }] },
    }));
    expect((await reader.read(request)).map((row) => row.id)).toEqual(["opencode-go", "grok"]);
    projects.length = 0;
    expect((await reader.read(request)).map((row) => row.id)).toEqual(["opencode-go"]);
  });
});

describe("the defaults name the programs, file and address", () => {
  test("usageEnv fills each default and takes each override", () => {
    const defaults = usageEnv({});
    expect({
      agyCommand: defaults.agyCommand,
      codexCommand: defaults.codexCommand,
      grokCommand: defaults.grokCommand,
      claudeCommand: defaults.claudeCommand,
      opencodeGoUrl: defaults.opencodeGoUrl,
      timeoutMs: defaults.timeoutMs,
    }).toEqual({
      agyCommand: "agy",
      codexCommand: "codex",
      grokCommand: "grok",
      claudeCommand: "claude",
      opencodeGoUrl: "https://opencode.ai/zen/go/v1/usage",
      timeoutMs: 20_000,
    });
    expect(defaults.piAuthFile).toBe(join(homedir(), ".pi/agent/auth.json"));
    expect(defaults.claudeSdkHome).toBeUndefined();
    expect(usageEnv({ home: "/home/person" }).claudeSdkHome).toBe("/home/person");
    const given = usageEnv({
      agyCommand: "/opt/agy",
      codexCommand: "/opt/codex",
      grokCommand: "/opt/grok",
      claudeCommand: "/opt/claude",
      piAuthFile: "~/keys/auth.json",
    });
    expect([given.agyCommand, given.codexCommand, given.grokCommand, given.claudeCommand, given.piAuthFile]).toEqual([
      "/opt/agy",
      "/opt/codex",
      "/opt/grok",
      "/opt/claude",
      join(homedir(), "keys/auth.json"),
    ]);
  });

});

describe("agy usage", () => {
  test("becomes one window per line, as what is used", async () => {
    const runner = fakeRunner({
      run: () =>
        Promise.resolve({
          ok: true,
          stdout: [
            "Gemini Models\tWeekly Limit Remaining\t99%\t2026-12-20T00:52:28Z",
            "Gemini Models\tFive Hour Limit Remaining\t97%\t2026-12-13T05:52:28Z",
            "Claude and GPT models\tWeekly Limit Remaining\t100%\t",
            "Claude and GPT models\tFive Hour Limit Remaining\t0%\t",
          ].join("\n"),
        }),
    });
    const clock = manualClock();
    const snapshot = await sourceOf("agy").read(testEnv({ runner, clock }));
    expect(snapshot.error).toBeUndefined();
    expect(snapshot.windows).toEqual([
      { label: "7d", group: "Gemini Models", usedPercent: 1, resetsAt: Date.parse("2026-12-20T00:52:28Z") },
      { label: "5h", group: "Gemini Models", usedPercent: 3, resetsAt: Date.parse("2026-12-13T05:52:28Z") },
      { label: "7d", group: "Claude and GPT models", usedPercent: 0 },
      { label: "5h", group: "Claude and GPT models", usedPercent: 100 },
    ]);
    expect(runner.runCalls).toEqual([{ argv: ["agy", "usage"], timeoutMs: 10_000, clock }]);
  });

  test("a line that is not a limit is left out", () => {
    expect(parseAgyUsage("hello\nA\tB\tsoon\t\n")).toEqual([]);
  });

  test("a failed command gives its first error line and no numbers", async () => {
    const runner = fakeRunner({
      run: () => Promise.resolve({ ok: false, reason: "not signed in; run agy login" }),
    });
    expect(await sourceOf("agy").read(testEnv({ runner }))).toEqual({
      windows: [],
      error: "agy usage: not signed in; run agy login",
    });
  });

  test("no printed limit says agy may be signed out", async () => {
    const runner = fakeRunner({ run: () => Promise.resolve({ ok: true, stdout: "hello\n" }) });
    expect(await sourceOf("agy").read(testEnv({ runner }))).toEqual({
      windows: [],
      error: "agy usage printed no limits; is agy signed in?",
    });
  });

});

describe("a command that is not on the machine", () => {
  test.each(["agy", "claude", "codex", "grok"])("%s: it is missing, not a subscription", async (id) => {
    const env = testEnv({ runner: fakeRunner({ missing: [id] }) });
    expect(await sourceOf(id).available(env)).toBe(false);
    expect(await sourceOf(id).available(testEnv())).toBe(true);
    expect(await sourceOf(id).read(env)).toEqual({ windows: [], error: `${id} command is missing` });
  });
});

describe("codex app-server", () => {
  /** A runner whose app-server answers each request of `method` with `reply[method]`. */
  function appServer(reply: Readonly<Record<string, Record<string, unknown>>>) {
    return fakeRunner({
      start: (options) => ({
        writeLine: (line) => {
          const message = JSON.parse(line) as { id?: number; method?: string };
          const answer = reply[message.method ?? ""];
          if (answer !== undefined) options.onLine(JSON.stringify({ id: message.id, ...answer }));
        },
      }),
    });
  }

  test("answers the initialize and rate-limits requests and stops the app-server", async () => {
    const runner = fakeRunner({
      start: (options) => ({
        writeLine: (line) => {
          const message = JSON.parse(line) as { id?: number; method?: string };
          if (message.method === "initialize") {
            options.onLine("not json, a warning");
            options.onLine(JSON.stringify({ id: message.id, result: { userAgent: "fake" } }));
          }
          if (message.method === "account/rateLimits/read") {
            options.onLine(
              JSON.stringify({
                id: message.id,
                result: {
                  rateLimits: {
                    primary: { usedPercent: 0, windowDurationMins: 300, resetsAt: 1797152609 },
                    secondary: { usedPercent: 33, windowDurationMins: 10080, resetsAt: 1797655112 },
                    planType: "plus",
                    rateLimitReachedType: null,
                  },
                },
              }),
            );
          }
        },
      }),
    });
    const clock = manualClock();
    const snapshot = await sourceOf("codex").read(testEnv({ runner, clock }));
    expect(snapshot).toEqual({
      plan: "plus",
      windows: [
        { label: "5h", usedPercent: 0, resetsAt: 1797152609000 },
        { label: "7d", usedPercent: 33, resetsAt: 1797655112000 },
      ],
    });
    expect(runner.startCalls).toEqual([
      { argv: ["codex", "app-server"], cwd: process.cwd(), clock },
    ]);
    expect(runner.lines.map((line) => JSON.parse(line) as { id?: number; method?: string; params?: unknown })).toEqual([
      {
        id: 1,
        method: "initialize",
        params: { clientInfo: { name: "operad-usage", title: "operad usage", version: "0" } },
      },
      { method: "initialized" },
      { id: 2, method: "account/rateLimits/read" },
    ]);
    await new Promise((resolve) => setImmediate(resolve));
    expect(runner.stops).toBe(1);
  });

  test("a window is limited only when codex says the limit is reached", () => {
    const full = { usedPercent: 100, windowDurationMins: 300, resetsAt: 1 };
    expect(
      parseCodexRateLimits({ rateLimits: { primary: full, rateLimitReachedType: "primary" } }).windows[0]?.limited,
    ).toBe(true);
    expect(
      parseCodexRateLimits({ rateLimits: { primary: full, rateLimitReachedType: null } }).windows[0]?.limited,
    ).toBeUndefined();
    expect(parseCodexRateLimits({}).error).toBe("codex gave no rate limits");
    expect(parseCodexRateLimits({ rateLimits: {} }).error).toBe("codex gave no rate limit windows");
  });

  test.each([
    {
      what: "session",
      reply: { initialize: { error: { message: "no" } } },
      error: "codex app-server refused to start a session",
    },
    {
      what: "request",
      reply: { initialize: { result: {} }, "account/rateLimits/read": { error: { message: "not signed in" } } },
      error: "codex: not signed in",
    },
  ])("a refused $what says why", async ({ reply, error }) => {
    const runner = appServer(reply);
    expect(await sourceOf("codex").read(testEnv({ runner }))).toEqual({ windows: [], error });
  });

  test.each([
    {
      how: "ends without an answer",
      close: { code: 0, signal: null },
      error: "codex app-server ended without an answer",
    },
    {
      how: "cannot start",
      close: { code: null, signal: null, error: "no program" },
      error: "codex app-server could not be started",
    },
  ])("an app-server that $how says so", async ({ close, error }) => {
    const runner = fakeRunner({
      start: (options) => {
        queueMicrotask(() => options.onClose(close));
        return {};
      },
    });
    expect(await sourceOf("codex").read(testEnv({ runner }))).toEqual({ windows: [], error });
  });

  test("an app-server that never answers times out on the injected clock and is stopped", async () => {
    const clock = manualClock();
    const runner = fakeRunner({ start: () => ({}) });
    const reading = sourceOf("codex").read(testEnv({ runner, clock }));
    expect(clock.pending).toBe(1);
    clock.fireTimeouts();
    expect(await reading).toEqual({ windows: [], error: "codex app-server took too long" });
    expect(runner.stops).toBe(1);
  });

});

describe("OpenCode Go", () => {
  /** pi's auth file holding `entries`. */
  async function authFile(entries: Record<string, unknown>): Promise<string> {
    const path = join(await tempRoot("operad-usage-opencode-"), "auth.json");
    writeFileSync(path, JSON.stringify(entries));
    return path;
  }

  const fetching = (answer: (url: string, init?: RequestInit) => unknown): typeof fetch =>
    ((url: string, init?: RequestInit) => Promise.resolve(answer(url, init))) as unknown as typeof fetch;

  test("is asked with pi's key and answers three windows", async () => {
    const key = "sk-test-do-not-leak";
    const piAuthFile = await authFile({ "opencode-go": { type: "api_key", key } });
    const requests: { url: string; authorization: string | null }[] = [];
    const body = {
      usage: {
        rolling: { status: "ok", percent: 2, resetsAt: "2026-12-13T05:00:00Z" },
        weekly: { status: "rate-limited", percent: 100, resetsAt: "2026-12-20T00:00:00Z" },
        monthly: { status: "ok", percent: 0, resetsAt: "2027-01-10T00:00:00Z" },
      },
    };
    const snapshot = await sourceOf("opencode-go").read(
      testEnv({
        piAuthFile,
        fetch: fetching((url, init) => {
          requests.push({ url, authorization: new Headers(init?.headers).get("authorization") });
          return new Response(JSON.stringify(body), { status: 200 });
        }),
      }),
    );
    expect(requests).toEqual([{ url: "https://example.invalid/usage", authorization: `Bearer ${key}` }]);
    expect(snapshot.windows).toEqual([
      { label: "5h", usedPercent: 2, resetsAt: Date.parse("2026-12-13T05:00:00Z") },
      { label: "7d", usedPercent: 100, resetsAt: Date.parse("2026-12-20T00:00:00Z"), limited: true },
      { label: "30d", usedPercent: 0, resetsAt: Date.parse("2027-01-10T00:00:00Z") },
    ]);
  });

  test("a refusal says which one, and no error ever holds the key", async () => {
    const key = "sk-test-do-not-leak";
    const piAuthFile = await authFile({ "opencode-go": { key } });
    const errorWith = async (fetch: typeof globalThis.fetch) =>
      (await sourceOf("opencode-go").read(testEnv({ piAuthFile, fetch }))).error;
    const answering = (status: number) => fetching(() => new Response("{}", { status }));
    const errors = [
      await errorWith(answering(401)),
      await errorWith(answering(403)),
      await errorWith(answering(500)),
      await errorWith((() => Promise.reject(new Error(`boom ${key}`))) as unknown as typeof fetch),
      parseOpencodeGoUsage({ nothing: true }).error,
    ];
    expect(errors).toEqual([
      "OpenCode Go refused the key pi holds",
      "this OpenCode key has no Go plan",
      "OpenCode Go answered 500",
      "OpenCode Go could not be reached",
      "OpenCode Go answered in a shape this plugin does not know",
    ]);
    expect(errors.join("\n")).not.toContain(key);
  });

  test("a body that is not JSON gives its own reason", async () => {
    const piAuthFile = await authFile({ "opencode-go": { key: "sk-secret" } });
    const fetch = fetching(() => ({ status: 200, ok: true, json: () => Promise.reject(new Error("not json")) }));
    expect(await sourceOf("opencode-go").read(testEnv({ piAuthFile, fetch }))).toEqual({
      windows: [],
      error: "OpenCode Go answered something that is not JSON",
    });
  });

  test("without a key in pi's file there is no OpenCode Go subscription", async () => {
    const root = await tempRoot("operad-usage-opencode-");
    const empty = join(root, "empty.json");
    writeFileSync(empty, JSON.stringify({ openai: { type: "oauth" } }));
    expect(await sourceOf("opencode-go").available(testEnv({ piAuthFile: empty }))).toBe(false);
    expect(await sourceOf("opencode-go").available(testEnv({ piAuthFile: join(root, "none.json") }))).toBe(false);
    expect(await sourceOf("opencode-go").available(testEnv({ piAuthFile: join(root, "auth.json") }))).toBe(false);
    const auth = join(root, "auth.json");
    writeFileSync(auth, JSON.stringify({ "opencode-go": { key: "k" } }));
    expect(await sourceOf("opencode-go").available(testEnv({ piAuthFile: auth }))).toBe(true);
    expect(await sourceOf("opencode-go").read(testEnv({ piAuthFile: empty }))).toEqual({
      windows: [],
      error: "pi holds no OpenCode Go key",
    });
  });
});

describe("Grok", () => {
  test("usage becomes the plan and one weekly window, without pay-as-you-go", () => {
    const text = JSON.stringify({
      status: "ok",
      plan: "Premium",
      period: "weekly",
      usedPercent: 5.605316382548397,
      resetsAt: "2026-12-17T04:24:25Z",
      payAsYouGo: { mode: "unlimited", usedCents: 0 },
      partialFailure: null,
    });
    expect(parseGrokUsage(text)).toEqual({
      plan: "Premium",
      windows: [{ label: "7d", usedPercent: 6, resetsAt: Date.parse("2026-12-17T04:24:25Z") }],
    });
  });

  test.each([
    ["weekly", "7d"],
    ["daily", "1d"],
    ["monthly", "30d"],
    ["five-hour", "5h"],
    ["per release", "per release"],
  ])("the period %p is the window labelled %p", (period, label) => {
    const read = parseGrokUsage(`{"status":"ok","plan":"Premium","period":"${period}","usedPercent":1}`);
    expect(read.windows[0]?.label).toBe(label);
  });

  test("an answer without a reset keeps its window and leaves the reset out", () => {
    expect(parseGrokUsage(`{"status":"ok","period":"weekly","usedPercent":20,"resetsAt":null}`)).toEqual({
      windows: [{ label: "7d", usedPercent: 20 }],
    });
  });

  const NO_LIMITS = "grok usage printed no limits; is grok signed in?";
  const UNKNOWN_SHAPE = "grok gave usage in a shape this plugin does not know";

  test.each([
    ["not json at all", NO_LIMITS],
    ["[]", NO_LIMITS],
    [`{"status":"error","plan":"Premium","period":"weekly","usedPercent":3}`, NO_LIMITS],
    [`{"status":"ok","plan":"Premium","period":"weekly"}`, UNKNOWN_SHAPE],
    [`{"status":"ok","plan":"Premium","period":"","usedPercent":3}`, UNKNOWN_SHAPE],
  ])("the answer %p gives no numbers", (text, error) => {
    const read = parseGrokUsage(text);
    expect(read.error).toBe(error);
    expect(read.windows).toEqual([]);
  });

  test("a reply that read only part of the plan gives its reason and no numbers", () => {
    const partial = (failure: string): Snapshot =>
      parseGrokUsage(
        `{"status":"ok","plan":"Premium","period":"weekly","usedPercent":3,"partialFailure":${failure}}`,
      );
    const reason = "grok gave only part of the plan's usage";
    expect(partial(`"the plan read timed out"`)).toEqual({ windows: [], error: reason });
    expect(partial(`{"why":"no answer"}`)).toEqual({ windows: [], error: reason });
    expect(partial("null").windows).toHaveLength(1);
  });

  test("a reading runs grok usage --json and gives its error line", async () => {
    const runner = fakeRunner({
      run: () =>
        Promise.resolve({
          ok: true,
          stdout: `{"status":"ok","plan":"Premium","period":"weekly","usedPercent":6,"resetsAt":"2026-12-17T04:24:25Z"}`,
        }),
    });
    const clock = manualClock();
    expect(await sourceOf("grok").read(testEnv({ runner, clock }))).toEqual({
      plan: "Premium",
      windows: [{ label: "7d", usedPercent: 6, resetsAt: Date.parse("2026-12-17T04:24:25Z") }],
    });
    expect(runner.runCalls).toEqual([{ argv: ["grok", "usage", "--json"], timeoutMs: 10_000, clock }]);

    const signedOut = fakeRunner({
      run: () => Promise.resolve({ ok: false, reason: "not signed in; run grok login" }),
    });
    expect(await sourceOf("grok").read(testEnv({ runner: signedOut }))).toEqual({
      windows: [],
      error: "grok usage: not signed in; run grok login",
    });

  });

  test("Grok never reads a credential file", () => {
    const text = readFileSync(new URL("../../../src/agents/usage/sources/grok.ts", import.meta.url), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    expect(text).not.toContain("~/.grok");
    expect(text).not.toMatch(/\.grok[/\\]/);
    expect(text).not.toContain("auth.json");
    expect(text).not.toContain("readFile");
    expect(text).not.toContain("node:fs");
  });

  test("Claude sources never read a credential file", () => {
    for (const name of ["claude.ts", "claude-sdk.ts"]) {
      const text = readFileSync(new URL(`../../../src/agents/usage/sources/${name}`, import.meta.url), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");
      expect(text).not.toContain(".credentials");
      expect(text).not.toContain("~/.claude");
      expect(text).not.toMatch(/\.claude[/\\]/);
      expect(text).not.toContain("Keychain");
    }
  });
});

describe("answered from the last readings", () => {
  /** A source whose readings the test ends, and a clock it moves. */
  function world(...ids: readonly string[]) {
    let now = 1_000;
    const reads = new Map<string, ((snapshot: Snapshot) => void)[]>(ids.map((id) => [id, []]));
    const sources = ids.map((id) =>
      fakeSource(id, id, () => new Promise<Snapshot>((resolve) => reads.get(id)?.push(resolve))),
    );
    let told = 0;
    watchAgentUsage(() => (told += 1));
    const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
    return {
      read: () => readAgentUsage({ agents: ids, sources, env: testEnv(), now: () => now }),
      started: (id: string) => reads.get(id)?.length ?? 0,
      told: () => told,
      at: (time: number) => void (now = time),
      turn,
      async end(id: string, at: number, snapshot: Snapshot): Promise<void> {
        const resolve = reads.get(id)?.[at];
        if (resolve === undefined) throw new Error(`no reading ${at} of ${id}`);
        resolve(snapshot);
        await turn();
      },
    };
  }
  const used = (percent: number): Snapshot => ({ windows: [{ label: "5h", usedPercent: percent }] });
  const left = async (w: ReturnType<typeof world>) => (await w.read()).map((row) => row.windows[0]?.leftPercent);

  test("a provider not read yet has a row with no numbers, no time and nothing failed", async () => {
    const w = world("claude");
    expect(await w.read()).toEqual([{ id: "claude", title: "claude", windows: [], stale: false }]);
  });

  test("a slow provider does not hold up the others", async () => {
    const w = world("claude", "agy");
    expect(await left(w)).toEqual([undefined, undefined]);
    await w.turn();
    await w.end("claude", 0, used(10));
    expect(await left(w)).toEqual([90, undefined]);
    expect(w.told()).toBe(1);
    await w.end("agy", 0, used(30));
    expect(await left(w)).toEqual([90, 70]);
    expect(w.told()).toBe(2);
  });

  test("two requests start one reading, and a read that finds it fresh starts none", async () => {
    const w = world("claude");
    await w.read();
    await w.read();
    await w.turn();
    expect(w.started("claude")).toBe(1);
    await w.end("claude", 0, used(10));
    // What a client asks when it is told: the numbers, and no further reading to be told of.
    expect(await left(w)).toEqual([90]);
    await w.turn();
    expect([w.started("claude"), w.told()]).toEqual([1, 1]);
  });

  test("a reading older than the limit, counted from its end, is answered while the next one runs", async () => {
    const w = world("claude");
    await w.read();
    await w.turn();
    w.at(20_000);
    await w.end("claude", 0, used(10));
    w.at(20_000 + USAGE_FRESH_MS - 1);
    await w.read();
    await w.turn();
    expect(w.started("claude")).toBe(1);
    w.at(20_000 + USAGE_FRESH_MS);
    const rows = await w.read();
    expect(rows[0]).toMatchObject({ windows: [{ leftPercent: 90 }], checkedAt: 1_000, stale: false });
    await w.turn();
    expect(w.started("claude")).toBe(2);
    await w.end("claude", 1, used(40));
    expect((await w.read())[0]).toMatchObject({ windows: [{ leftPercent: 60 }], checkedAt: 20_000 + USAGE_FRESH_MS });
  });

  test("a failed reading keeps the old numbers, marked stale, and is not tried again within the limit", async () => {
    const w = world("claude");
    await w.read();
    await w.turn();
    await w.end("claude", 0, used(10));
    w.at(1_000 + USAGE_FRESH_MS);
    await w.read();
    await w.turn();
    await w.end("claude", 1, { windows: [], error: "not signed in" });
    expect((await w.read())[0]).toMatchObject({ windows: [{ leftPercent: 90 }], checkedAt: 1_000, stale: true, error: "not signed in" });
    await w.turn();
    expect(w.started("claude")).toBe(2);
  });

  test("a caller that waits gets the reading it asked for, not the last one", async () => {
    let now = 0;
    let percent = 10;
    const source = fakeSource("claude", "Claude", () => Promise.resolve(used(percent)));
    const reader = readerOf({ sources: [source], env: testEnv(), now: () => now });
    await reader.read({ agents: ["claude"] });
    now = USAGE_FRESH_MS;
    percent = 40;
    expect((await reader.read({ agents: ["claude"] }))[0]?.windows[0]?.leftPercent).toBe(60);
  });
});
