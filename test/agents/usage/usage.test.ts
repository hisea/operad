import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  SOURCES,
  USAGE_PROVIDERS,
  createUsageReader,
  defaultAgentNames,
  envOf,
  forgetUsageReadings,
  parseAgyUsage,
  parseCodexRateLimits,
  parseGrokUsage,
  parseOpencodeGoUsage,
  providerOfAgent,
  readAgentUsage,
  sourceForProvider,
  untilText,
  usageBlock,
  usageEnv,
  usageMarkdown,
  type AgentsSettings,
  type Snapshot,
  type Source,
  type SourceEnv,
  type UsageProject,
  type UsageQueue,
} from "../../../src/agents/index.ts";
import { cleanupTempRoots, manualClock, tempRoot } from "../../support.ts";
import { fakeRunner, testEnv } from "./support.ts";

afterAll(cleanupTempRoots);
beforeEach(forgetUsageReadings);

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

const ANSWER_SETTINGS: AgentsSettings = {
  agents: {
    claude: { sessions: 1, wallTimeSecs: 3600, stallSecs: 600 },
    pi: { sessions: 1, wallTimeSecs: 3600, stallSecs: 600, model: "opencode-go/deepseek" },
  },
};

const HOME_AGENTS: AgentsSettings = {
  agents: {
    claude: { sessions: 1, wallTimeSecs: 3600, stallSecs: 600 },
    codex: { sessions: 1, wallTimeSecs: 3600, stallSecs: 600 },
    pi: { sessions: 1, wallTimeSecs: 3600, stallSecs: 600, model: "opencode-go/deepseek" },
    grok: { sessions: 1, wallTimeSecs: 3600, stallSecs: 600 },
    agy: { sessions: 1, wallTimeSecs: 3600, stallSecs: 600 },
    radian: { sessions: 1, wallTimeSecs: 3600, stallSecs: 600, model: "opencode-go/deepseek" },
  },
};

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
      "claude",
      "codex",
      "opencode-go",
      "grok",
      "agy",
      "opencode-go",
    ]);
    expect(USAGE_PROVIDERS.every((provider) => sourceForProvider(provider) !== undefined)).toBe(true);
  });

  test("the default home agents and a settings home map to sources", () => {
    for (const agent of [...defaultAgentNames(), ...defaultAgentNames(HOME_AGENTS)]) {
      const model = HOME_AGENTS.agents[agent]?.model;
      const provider = providerOfAgent(agent, model);
      if (sourceForProvider(provider, SOURCES) === undefined) {
        throw new Error(`the agent ${agent} uses provider ${provider}, which has no usage source`);
      }
    }
  });

  test("readAgentUsage keeps a row for every provider in use, even when its source cannot answer", async () => {
    const rows = await readAgentUsage({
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
    const reader = createUsageReader({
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
    const reader = createUsageReader({ sources: [source], env: testEnv(), now: () => 5 });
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
    const reader = createUsageReader({ sources: [source], env: testEnv(), now: () => now });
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

    now = 2_000;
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

    now = 3_000;
    answer = { windows: [{ label: "7d", usedPercent: 20 }] };
    const fresh = await reader.read({ agents: ["codex"] });
    expect(fresh[0]).toEqual({
      id: "codex",
      title: "Codex",
      windows: [{ label: "7d", leftPercent: 80 }],
      tightest: { label: "7d", leftPercent: 80 },
      checkedAt: 3_000,
      stale: false,
    });
  });

  test("a first failure has no numbers and still gives its row and reason", async () => {
    const source = fakeSource("grok", "Grok", () =>
      Promise.resolve({ windows: [], error: "grok usage printed no limits; is grok signed in?" }),
    );
    const reader = createUsageReader({ sources: [source], env: testEnv(), now: () => 7 });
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
    const reader = createUsageReader({ sources: [signedOut, down, good], env: testEnv(), now: () => 0 });
    const rows = await reader.read({ agents: ["claude", "codex", "grok"] });
    expect(rows.map((row) => [row.id, row.stale, row.error])).toEqual([
      ["claude", true, "not signed in"],
      ["codex", true, "the provider is down"],
      ["grok", false, undefined],
    ]);
    expect(rows[2]?.windows).toEqual([{ label: "7d", leftPercent: 94 }]);
  });

  test("an agent with no source keeps its row with a reason", async () => {
    const reader = createUsageReader({ sources: SOURCES, env: testEnv(), now: () => 0 });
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
    const reader = createUsageReader({ sources: [source], env: testEnv(), now: () => 0 });
    const first = reader.read({ agents: ["claude"] });
    const second = reader.read({ agents: ["claude"] });
    await new Promise((resolve) => setImmediate(resolve));
    expect(reads).toBe(1);
    release({ windows: [{ label: "5h", usedPercent: 10 }] });
    expect((await first)[0]?.windows).toEqual([{ label: "5h", leftPercent: 90 }]);
    expect((await second)[0]?.windows).toEqual([{ label: "5h", leftPercent: 90 }]);
    expect(reads).toBe(1);
  });

  test("forgetting a reader drops its last known numbers", async () => {
    let answer: Snapshot = { windows: [{ label: "5h", usedPercent: 10 }] };
    const source = fakeSource("claude", "Claude", () => Promise.resolve(answer));
    const reader = createUsageReader({ sources: [source], env: testEnv(), now: () => 1_000 });
    await reader.read({ agents: ["claude"] });
    answer = { windows: [], error: "request failed" };
    expect((await reader.read({ agents: ["claude"] }))[0]?.stale).toBe(true);
    reader.forget();
    const row = (await reader.read({ agents: ["claude"] }))[0];
    expect(row).toEqual({
      id: "claude",
      title: "Claude",
      windows: [],
      stale: true,
      error: "request failed",
    });
  });

  test("the module's one function keeps the last known numbers until a test forgets them", async () => {
    let now = 100;
    let answer: Snapshot = { windows: [{ label: "5h", usedPercent: 20 }] };
    const source = fakeSource("claude", "Claude", () => Promise.resolve(answer));
    const request = {
      agents: ["claude"],
      sources: [source],
      env: testEnv(),
      now: () => now,
    };
    expect((await readAgentUsage(request))[0]?.windows).toEqual([{ label: "5h", leftPercent: 80 }]);
    now = 200;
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
    const reader = createUsageReader({ sources: [source], env: testEnv(), now: () => 0 });
    const rows = await reader.read({
      agents: ["pi", "radian"],
      settings: ANSWER_SETTINGS,
    });
    expect(rows.map((row) => row.id)).toEqual(["opencode-go"]);
  });
});

describe("project queues add the models their agents may run", () => {
  const PI_OPENCODE: AgentsSettings = {
    agents: {
      pi: {
        sessions: 1,
        wallTimeSecs: 3600,
        stallSecs: 600,
        model: "opencode-go/deepseek-v4.1-flash",
      },
    },
  };

  test("a home whose pi has the OpenCode Go model and a project whose queue allows an xai/ model gives both rows, once each", async () => {
    const reader = createUsageReader({
      sources: [providerSource("opencode-go", "OpenCode Go"), providerSource("grok", "Grok")],
      env: testEnv(),
      now: () => 0,
    });
    const rows = await reader.read({
      settings: PI_OPENCODE,
      projects: [
        projectWithQueues({
          work: {
            agents: [
              {
                agent: "pi",
                models: [
                  "xai/grok-4.7",
                  "xai/grok-4.6",
                  "opencode-go/deepseek-v4.1-flash",
                ],
              },
            ],
          },
        }),
      ],
    });
    expect(rows.map((row) => row.id)).toEqual(["opencode-go", "grok"]);
    expect(rows.map((row) => row.title)).toEqual(["OpenCode Go", "Grok"]);
  });

  test("a queue model of an agent the home does not have adds none", async () => {
    const reader = createUsageReader({
      sources: [
        providerSource("opencode-go", "OpenCode Go"),
        providerSource("grok", "Grok"),
        providerSource("claude", "Claude"),
      ],
      env: testEnv(),
      now: () => 0,
    });
    const rows = await reader.read({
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
    });
    expect(rows.map((row) => row.id)).toEqual(["opencode-go"]);
  });

  test("two queues naming the same provider give one row, after today's rows in today's order", async () => {
    const settings: AgentsSettings = {
      agents: {
        pi: {
          sessions: 1,
          wallTimeSecs: 3600,
          stallSecs: 600,
          model: "opencode-go/deepseek-v4.1-flash",
        },
        codex: { sessions: 1, wallTimeSecs: 3600, stallSecs: 600, model: "openai-codex/gpt-5" },
      },
    };
    const reader = createUsageReader({
      sources: [
        providerSource("opencode-go", "OpenCode Go"),
        providerSource("codex", "Codex"),
        providerSource("grok", "Grok"),
      ],
      env: testEnv(),
      now: () => 0,
    });
    const rows = await reader.read({
      settings,
      queues: {
        first: { agents: [{ agent: "pi", models: ["xai/grok-4.7"] }] },
        second: { agents: [{ agent: "pi", models: ["grok/grok-4.6"] }] },
      },
    });
    expect(rows.map((row) => row.id)).toEqual(["opencode-go", "codex", "grok"]);
  });

  test("removing the model from the queue removes the row at the next reading", async () => {
    let queues: Record<string, UsageQueue> = {
      work: { agents: [{ agent: "pi", models: ["xai/grok-4.7"] }] },
    };
    const project: UsageProject = { settings: () => ({ queues }) };
    const reader = createUsageReader({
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
    const reader = createUsageReader({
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

describe("the defaults and older settings name the programs, file and address", () => {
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

  test("envOf reads the older settings names", () => {
    const env = envOf(
      {
        agyCommand: "/opt/agy",
        codexCommand: "/opt/codex",
        grokCommand: "/opt/grok",
        claudeCommand: "/opt/claude",
        piAuthFile: "~/other.json",
      },
      "/home/person",
    );
    expect(env).toMatchObject({
      agyCommand: "/opt/agy",
      codexCommand: "/opt/codex",
      grokCommand: "/opt/grok",
      claudeCommand: "/opt/claude",
      claudeSdkHome: "/home/person",
      piAuthFile: join(homedir(), "other.json"),
    });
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

  test("a command that is not on the machine is missing, not a subscription", async () => {
    const missing = fakeRunner({ missing: ["agy"] });
    expect(await sourceOf("agy").available(testEnv({ runner: missing }))).toBe(false);
    expect(await sourceOf("agy").available(testEnv())).toBe(true);
    expect(await sourceOf("agy").read(testEnv({ runner: missing }))).toEqual({
      windows: [],
      error: "agy command is missing",
    });
  });
});

describe("codex app-server", () => {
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

  test("a refused session and a refused request say why and stop the process", async () => {
    const refused = (error: Record<string, unknown>) =>
      fakeRunner({
        start: (options) => ({
          writeLine: (line) => {
            const message = JSON.parse(line) as { id?: number };
            if (message.id === 1) options.onLine(JSON.stringify({ id: 1, error }));
          },
        }),
      });
    expect(await sourceOf("codex").read(testEnv({ runner: refused({ message: "no" }) }))).toEqual({
      windows: [],
      error: "codex app-server refused to start a session",
    });
    const requestRefused = fakeRunner({
      start: (options) => ({
        writeLine: (line) => {
          const message = JSON.parse(line) as { id?: number; method?: string };
          if (message.method === "initialize") options.onLine(JSON.stringify({ id: 1, result: {} }));
          if (message.method === "account/rateLimits/read") {
            options.onLine(JSON.stringify({ id: 2, error: { message: "not signed in" } }));
          }
        },
      }),
    });
    expect(await sourceOf("codex").read(testEnv({ runner: requestRefused }))).toEqual({
      windows: [],
      error: "codex: not signed in",
    });
  });

  test("an app-server that ends without an answer or cannot start says so", async () => {
    const ended = fakeRunner({
      start: (options) => {
        queueMicrotask(() => options.onClose({ code: 0, signal: null }));
        return {};
      },
    });
    expect(await sourceOf("codex").read(testEnv({ runner: ended }))).toEqual({
      windows: [],
      error: "codex app-server ended without an answer",
    });
    const failed = fakeRunner({
      start: (options) => {
        queueMicrotask(() => options.onClose({ code: null, signal: null, error: "no program" }));
        return {};
      },
    });
    expect(await sourceOf("codex").read(testEnv({ runner: failed }))).toEqual({
      windows: [],
      error: "codex app-server could not be started",
    });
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

  test("a missing codex command is reported as missing", async () => {
    const runner = fakeRunner({ missing: ["codex"] });
    expect(await sourceOf("codex").available(testEnv({ runner }))).toBe(false);
    expect(await sourceOf("codex").read(testEnv({ runner }))).toEqual({
      windows: [],
      error: "codex command is missing",
    });
  });
});

describe("OpenCode Go", () => {
  test("is asked with pi's key and answers three windows", async () => {
    const root = await tempRoot("operad-usage-opencode-");
    const authFile = join(root, "auth.json");
    const key = "sk-test-do-not-leak";
    writeFileSync(authFile, JSON.stringify({ "opencode-go": { type: "api_key", key } }));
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
        piAuthFile: authFile,
        fetch: ((url: string, init?: RequestInit) => {
          requests.push({ url, authorization: new Headers(init?.headers).get("authorization") });
          return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
        }) as unknown as typeof fetch,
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
    const root = await tempRoot("operad-usage-opencode-");
    const authFile = join(root, "auth.json");
    const key = "sk-test-do-not-leak";
    writeFileSync(authFile, JSON.stringify({ "opencode-go": { key } }));
    const answering = (status: number) =>
      ((() => Promise.resolve(new Response("{}", { status }))) as unknown as typeof fetch);
    const errors = [
      (await sourceOf("opencode-go").read(testEnv({ piAuthFile: authFile, fetch: answering(401) }))).error,
      (await sourceOf("opencode-go").read(testEnv({ piAuthFile: authFile, fetch: answering(403) }))).error,
      (await sourceOf("opencode-go").read(testEnv({ piAuthFile: authFile, fetch: answering(500) }))).error,
      (
        await sourceOf("opencode-go").read(
          testEnv({
            piAuthFile: authFile,
            fetch: (() => Promise.reject(new Error(`boom ${key}`))) as unknown as typeof fetch,
          }),
        )
      ).error,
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
    const root = await tempRoot("operad-usage-opencode-");
    const authFile = join(root, "auth.json");
    writeFileSync(authFile, JSON.stringify({ "opencode-go": { key: "sk-secret" } }));
    const snapshot = await sourceOf("opencode-go").read(
      testEnv({
        piAuthFile: authFile,
        fetch: (() =>
          Promise.resolve({
            status: 200,
            ok: true,
            json: () => Promise.reject(new Error("not json")),
          } as unknown as Response)) as unknown as typeof fetch,
      }),
    );
    expect(snapshot).toEqual({ windows: [], error: "OpenCode Go answered something that is not JSON" });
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

  test("a period becomes the reply's label, and an unknown one keeps its own words", () => {
    const one = (period: string): Snapshot =>
      parseGrokUsage(`{"status":"ok","plan":"Premium","period":"${period}","usedPercent":1}`);
    expect(one("weekly").windows[0]?.label).toBe("7d");
    expect(one("daily").windows[0]?.label).toBe("1d");
    expect(one("monthly").windows[0]?.label).toBe("30d");
    expect(one("five-hour").windows[0]?.label).toBe("5h");
    expect(one("per release").windows[0]?.label).toBe("per release");
  });

  test("an answer without a reset keeps its window and leaves the reset out", () => {
    expect(parseGrokUsage(`{"status":"ok","period":"weekly","usedPercent":20,"resetsAt":null}`)).toEqual({
      windows: [{ label: "7d", usedPercent: 20 }],
    });
  });

  test("text that is not an allowance, and a status other than ok, give no numbers", () => {
    const failures = [
      parseGrokUsage("not json at all"),
      parseGrokUsage("[]"),
      parseGrokUsage(`{"status":"error","plan":"Premium","period":"weekly","usedPercent":3}`),
      parseGrokUsage(`{"status":"ok","plan":"Premium","period":"weekly"}`),
      parseGrokUsage(`{"status":"ok","plan":"Premium","period":"","usedPercent":3}`),
    ];
    expect(failures.map((snapshot) => snapshot.error)).toEqual([
      "grok usage printed no limits; is grok signed in?",
      "grok usage printed no limits; is grok signed in?",
      "grok usage printed no limits; is grok signed in?",
      "grok gave usage in a shape this plugin does not know",
      "grok gave usage in a shape this plugin does not know",
    ]);
    expect(failures.every((snapshot) => snapshot.windows.length === 0)).toBe(true);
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

  test("a reading runs grok usage --json, gives its error line, and reports a missing command", async () => {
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

    const missing = fakeRunner({ missing: ["grok"] });
    expect(await sourceOf("grok").available(testEnv({ runner: missing }))).toBe(false);
    expect(await sourceOf("grok").read(testEnv({ runner: missing }))).toEqual({
      windows: [],
      error: "grok command is missing",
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

describe("the old reply formatting helpers", () => {
  test("the table names the plan, the reset and how long until it", () => {
    const snapshot: Snapshot = {
      plan: "plus",
      windows: [{ label: "7d", group: "Gemini Models", usedPercent: 1, resetsAt: Date.parse("2026-12-20T00:52:00Z") }],
    };
    expect(usageMarkdown("Antigravity", snapshot, Date.parse("2026-12-16T20:52:00Z"))).toBe(
      [
        "Plan: plus",
        "",
        "| Window | Used | Left | Resets |",
        "|---|---|---|---|",
        "| Gemini Models 7d | 1% | 99% | 2026-12-20 00:52 UTC (in 3d 4h) |",
      ].join("\n"),
    );
    expect(usageMarkdown("Antigravity", undefined, 0)).toBe("No reading of Antigravity yet.");
    expect(untilText(9 * 60_000, 0)).toBe("9m");
    expect(untilText(0, 5)).toBe("");
  });

  test("one block puts a group's windows on one line, shortest first, and a low window says when it resets", () => {
    const now = Date.parse("2026-12-16T20:52:00Z");
    const reset = now + (2 * 60 + 10) * 60_000;
    const snapshot: Snapshot = {
      windows: [
        { label: "7d", group: "Gemini Models", usedPercent: 14 },
        { label: "30d", group: "Gemini Models", usedPercent: 20 },
        { label: "5h", group: "Gemini Models", usedPercent: 4 },
        { label: "7d", group: "Claude and GPT", usedPercent: 90, resetsAt: reset },
        { label: "5h", group: "Claude and GPT", usedPercent: 100, limited: true, resetsAt: reset },
        { label: "30d", usedPercent: 5 },
      ],
    };
    expect(usageBlock("Antigravity", snapshot, now)).toBe(
      [
        "**Antigravity**",
        "Gemini Models · 5h 96% · 7d 86% · 30d 80%",
        "Claude and GPT · 5h 0% (resets in 2h 10m) · 7d 10% (resets in 2h 10m)",
        "30d 95%",
      ].join("\n"),
    );
    expect(usageBlock("Claude", undefined, 0)).toBe("**Claude**\nNo reading yet.");
    expect(usageBlock("Claude", { windows: [], error: "not signed in" }, 0)).toBe("**Claude**\nnot signed in");
  });
});
