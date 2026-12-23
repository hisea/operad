import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseAgyModels } from "../../src/agents/agy/models.ts";
import { askClaudeModels, parseClaudeModels } from "../../src/agents/claude/models.ts";
import { askCodexModels, parseCodexModels } from "../../src/agents/codex/models.ts";
import { parseGrokModels } from "../../src/agents/grok/models.ts";
import { AskFailed, printedList, talk, type AskEnv, type AskModels } from "../../src/agents/model-ask.ts";
import { agentProgramFound, createModelCatalog } from "../../src/agents/models.ts";
import { askPiModels, parsePiModels, parsePiRpcModels } from "../../src/agents/pi/models.ts";
import type { CommandResult, CommandRunner, StartCommandOptions, StartedCommand } from "../../src/agents/usage/model.ts";
import { platformCommandRunner } from "../../src/agents/usage/runner.ts";
import { holdLine } from "../fixtures/wait-line.ts";
import { manualClock } from "../manual-clock.ts";
import { cleanupTempRoots, killGroupsNaming, tempRoot, waitForFile, waitForGone, waitForPid } from "../support.ts";

// What each program printed on this computer (claude 2.1.355, codex-cli 0.177.4, pi 1.10.0, agy 1.6.1, grok 2.0.25),
// cut to a few entries and with the account left out. One model of codex's is marked hidden by hand.

const CLAUDE_INITIALIZE = {
  commands: [{ name: "init", description: "Set up a project", argumentHint: "", source: "builtin" }],
  models: [
    { value: "default", resolvedModel: "claude-opus-5-6", displayName: "Default (recommended)", description: "Opus 5.6", supportsEffort: true },
    { value: "opus", resolvedModel: "claude-opus-5-6", displayName: "Opus 5.6", description: "Opus 5.6", supportsEffort: true },
    { value: "fable", resolvedModel: "claude-fable-5-2", displayName: "Fable 5.2", description: "Fable 5.2", supportsEffort: true },
    { value: "sonnet", resolvedModel: "claude-sonnet-5-5", displayName: "Sonnet 5.5", description: "Sonnet 5.5", supportsEffort: true },
    { value: "haiku", resolvedModel: "claude-haiku-5-5", displayName: "Haiku 5.5", description: "Haiku 5.5", supportsEffort: true },
  ],
  pid: 4242,
};

const CODEX_LIST = {
  data: [
    { id: "gpt-6.3-astra", model: "gpt-6.3-astra", displayName: "GPT-6.3-Astra", hidden: false, isDefault: true },
    { id: "gpt-6.2-sol", model: "gpt-6.2-sol", displayName: "GPT-6.2-Sol", hidden: false, isDefault: false },
    { id: "gpt-old", model: "gpt-old", displayName: "Old", hidden: true, isDefault: false },
    { id: "gpt-6-luna", model: "gpt-6-luna", displayName: "GPT-6-Luna", hidden: false, isDefault: false },
  ],
  nextCursor: null,
};

const PI_TABLE = [
  "provider      model                               context  max-out  thinking  images",
  "google        gemini-2.5-flash                    1.0M     65.5K    yes       yes   ",
  "google        gemini-2.5-pro                      1.0M     65.5K    yes       yes   ",
  "lmstudio      qwen/qwen3.6-27b                    128K     8.2K     yes       no    ",
  "opencode-go   claude-haiku-5-5                    1M       128K     yes       yes   ",
  "opencode-go   claude-haiku-5-5                    1M       128K     yes       yes   ",
  "",
].join("\n");

const PI_RPC = {
  id: "1",
  type: "response",
  command: "get_available_models",
  success: true,
  data: {
    models: [
      { provider: "google", id: "gemini-2.5-flash", name: "Gemini 2.5 Flash" },
      { provider: "google", id: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
      { provider: "lmstudio", id: "qwen/qwen3.6-27b", name: "QWen 3.6 27B" },
      { provider: "opencode-go", id: "claude-haiku-5-5", name: "Claude Haiku 5.5" },
    ],
  },
};

const PI_RPC_MODELS = [
  { value: "google/gemini-2.5-flash", displayName: "Gemini 2.5 Flash" },
  { value: "google/gemini-2.5-pro", displayName: "Gemini 2.5 Pro" },
  { value: "lmstudio/qwen/qwen3.6-27b", displayName: "QWen 3.6 27B" },
  { value: "opencode-go/claude-haiku-5-5", displayName: "Claude Haiku 5.5" },
];

const AGY_LIST = [
  "gemini-4-neon-high\tGemini Neon (High)",
  "gemini-4-neon-low\tGemini Neon (Low)",
  "claude-opus-5-5-low\tClaude Opus 5.5 (Low)",
  "",
].join("\n");

const GROK_LIST = [
  "You are logged in with example.com.",
  "",
  "Default model: grok-4.7",
  "",
  "Available models:",
  "  - default",
  "  * grok-4.7 (default)",
  "  - grok-4.6",
  "  - composer-2.5",
  "  - gpt-6.2-sol",
  "",
].join("\n");

describe("what each agent's own program says", () => {
  test("claude: the values and display names of its initialize answer, `default` left out and no other field read", () => {
    expect(parseClaudeModels(CLAUDE_INITIALIZE)).toEqual([
      { value: "opus", displayName: "Opus 5.6" },
      { value: "fable", displayName: "Fable 5.2" },
      { value: "sonnet", displayName: "Sonnet 5.5" },
      { value: "haiku", displayName: "Haiku 5.5" },
    ]);
    expect(parseClaudeModels({ models: "none" })).toEqual([]);
    expect(parseClaudeModels(null)).toEqual([]);
  });

  test("claude: a display name is one trimmed line of limited length and an empty one counts as none", () => {
    expect(
      parseClaudeModels({
        models: [
          { value: " opus ", displayName: "  Opus\n 5.6  " },
          { value: "sonnet", displayName: "   " },
          { value: "haiku", displayName: 7 },
          { value: "long", displayName: "x".repeat(200) },
        ],
      }),
    ).toEqual([
      { value: "opus", displayName: "Opus 5.6" },
      { value: "sonnet" },
      { value: "haiku" },
      { value: "long", displayName: "x".repeat(80) },
    ]);
  });

  test("codex: the values and display names of its model list in its order, a hidden one left out, and the next page's cursor", () => {
    expect(parseCodexModels(CODEX_LIST)).toEqual({
      models: [
        { value: "gpt-6.3-astra", displayName: "GPT-6.3-Astra" },
        { value: "gpt-6.2-sol", displayName: "GPT-6.2-Sol" },
        { value: "gpt-6-luna", displayName: "GPT-6-Luna" },
      ],
    });
    expect(parseCodexModels({ data: [], nextCursor: "page-2" })).toEqual({ models: [], next: "page-2" });
    expect(parseCodexModels("nothing")).toEqual({ models: [] });
  });

  test("pi: provider/model of each row of its table, the header left out and a model that repeats named once; a slash in the model stays", () => {
    expect(parsePiModels(PI_TABLE)).toEqual([
      { value: "google/gemini-2.5-flash" },
      { value: "google/gemini-2.5-pro" },
      { value: "lmstudio/qwen/qwen3.6-27b" },
      { value: "opencode-go/claude-haiku-5-5" },
    ]);
    expect(parsePiModels("")).toEqual([]);
  });

  test("pi: only the rows after its header and of its shape are models; a notice before or after is none, and with no header there are none", () => {
    const notice = "Update available: pi 1.11.0 is out";
    expect(parsePiModels(`${notice}\ngoogle gemini-x 1M 1K yes yes\n${PI_TABLE}${notice}\ngoogle  wrong shape here\n`)).toEqual([
      { value: "google/gemini-2.5-flash" },
      { value: "google/gemini-2.5-pro" },
      { value: "lmstudio/qwen/qwen3.6-27b" },
      { value: "opencode-go/claude-haiku-5-5" },
    ]);
    expect(parsePiModels("google        gemini-2.5-flash                    1.0M     65.5K    yes       yes\n")).toEqual([]);
  });

  test("pi: provider/id with the name from its RPC answer; a missing or empty name is no name and another shape is no model", () => {
    expect(parsePiRpcModels(PI_RPC.data)).toEqual(PI_RPC_MODELS);
    expect(
      parsePiRpcModels({
        models: [
          { provider: "google", id: "gemini-x", name: "  Gemini\n X  " },
          { provider: "google", id: "gemini-y", name: "" },
          { provider: "google", id: "gemini-z" },
          { provider: "google", id: "gemini-w", name: 7 },
          { provider: "", id: "x", name: "X" },
          { provider: "google" },
          { id: "x" },
          "wrong",
          null,
        ],
      }),
    ).toEqual([
      { value: "google/gemini-x", displayName: "Gemini X" },
      { value: "google/gemini-y" },
      { value: "google/gemini-z" },
      { value: "google/gemini-w" },
    ]);
    expect(parsePiRpcModels({ models: "none" })).toEqual([]);
    expect(parsePiRpcModels(null)).toEqual([]);
  });

  test("agy: the name before the tab as value and the title after it as display name; a line without a tab is not a model", () => {
    expect(parseAgyModels(`Fetching available models...\nLoading\n${AGY_LIST}`)).toEqual([
      { value: "gemini-4-neon-high", displayName: "Gemini Neon (High)" },
      { value: "gemini-4-neon-low", displayName: "Gemini Neon (Low)" },
      { value: "claude-opus-5-5-low", displayName: "Claude Opus 5.5 (Low)" },
    ]);
  });

  test("grok: the names under Available models, with the star and the mark taken off, and `default` left out", () => {
    expect(parseGrokModels(GROK_LIST)).toEqual([
      { value: "grok-4.7" },
      { value: "grok-4.6" },
      { value: "composer-2.5" },
      { value: "gpt-6.2-sol" },
    ]);
    expect(parseGrokModels("You are logged in.\n")).toEqual([]);
  });
});

/** A runner that starts nothing real: a command prints what the script says, a talk answers each line by the script. */
interface Script {
  /** What `run` answers by the program's words. */
  readonly printed?: Readonly<Record<string, CommandResult>>;
  /** What a started program prints for each line written to it; a return of undefined prints nothing. */
  readonly answer?: (line: Record<string, unknown>, print: (message: unknown) => void, close: () => void) => void;
  /** The started program never says anything. */
  readonly silent?: boolean;
  /** The status a started program ends with at once, by its first word. */
  readonly ends?: Readonly<Record<string, number>>;
}

function fakeRunner(script: Script) {
  const started: { argv: readonly string[]; written: Record<string, unknown>[]; stopped: boolean }[] = [];
  const ran: string[][] = [];
  const folders: (string | undefined)[] = [];
  const runner: CommandRunner = {
    exists: () => true,
    run: (argv, _timeoutMs, _clock, cwd) => {
      ran.push([...argv]);
      folders.push(cwd);
      return Promise.resolve(script.printed?.[argv.join(" ")] ?? { ok: false, reason: "the command could not be started" });
    },
    start: (options: StartCommandOptions): StartedCommand => {
      folders.push(options.cwd);
      const entry = { argv: options.argv, written: [] as Record<string, unknown>[], stopped: false };
      started.push(entry);
      const code = script.ends?.[options.argv[0] ?? ""];
      if (code !== undefined) queueMicrotask(() => options.onClose({ code, signal: null }));
      const print = (message: unknown): void => options.onLine(JSON.stringify(message));
      return {
        writeLine: (line) => {
          const message: unknown = JSON.parse(line);
          if (typeof message !== "object" || message === null) return;
          const record: Record<string, unknown> = { ...message };
          entry.written.push(record);
          if (script.silent !== true) script.answer?.(record, print, () => options.onClose({ code: 1, signal: null }));
        },
        stop: () => {
          entry.stopped = true;
          return Promise.resolve();
        },
      };
    },
  };
  return { runner, started, ran, folders };
}

function envOf(runner: CommandRunner, clock = manualClock()): AskEnv & { clock: ReturnType<typeof manualClock> } {
  return { runner, clock, timeoutMs: 1000, cwd: "/neutral" };
}

describe("the talks with claude, codex and pi", () => {
  test("claude: the initialize request is written once and the program is stopped when the answer is read", async () => {
    const { runner, started } = fakeRunner({
      answer: (line, print) => {
        const request = line.request as { subtype?: string } | undefined;
        if (line.type === "control_request" && request?.subtype === "initialize") {
          print({ type: "system", subtype: "hook_started" });
          print({ type: "control_response", response: { subtype: "success", request_id: line.request_id, response: CLAUDE_INITIALIZE } });
        }
      },
    });
    expect(await askClaudeModels(envOf(runner), "claude")).toEqual([
      { value: "opus", displayName: "Opus 5.6" },
      { value: "fable", displayName: "Fable 5.2" },
      { value: "sonnet", displayName: "Sonnet 5.5" },
      { value: "haiku", displayName: "Haiku 5.5" },
    ]);
    expect(started).toHaveLength(1);
    expect(started[0]?.argv).toEqual(["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"]);
    expect(started[0]?.written).toHaveLength(1);
    expect(started[0]?.stopped).toBe(true);
  });

  test("claude: an answer that names no model, or one that refuses, is a failure", async () => {
    const none = fakeRunner({
      answer: (line, print) => print({ type: "control_response", response: { subtype: "success", request_id: line.request_id, response: { models: [] } } }),
    });
    await expect(askClaudeModels(envOf(none.runner))).rejects.toThrow("it named no model");
    const refused = fakeRunner({
      answer: (line, print) => print({ type: "control_response", response: { subtype: "error", request_id: line.request_id, error: "no" } }),
    });
    await expect(askClaudeModels(envOf(refused.runner))).rejects.toThrow("it refused the question");
  });

  test("codex: initialize, then initialized and the list; every page is read and the program is stopped", async () => {
    const { runner, started } = fakeRunner({
      answer: (line, print) => {
        if (line.method === "initialize") print({ id: line.id, result: { userAgent: "x" } });
        if (line.method === "model/list") {
          const cursor = (line.params as { cursor?: string }).cursor;
          if (cursor === undefined) print({ id: line.id, result: { data: CODEX_LIST.data, nextCursor: "page-2" } });
          else print({ id: line.id, result: { data: [{ model: "gpt-7", hidden: false }, { model: "gpt-6-luna", hidden: false }], nextCursor: null } });
        }
      },
    });
    expect(await askCodexModels(envOf(runner), "codex")).toEqual([
      { value: "gpt-6.3-astra", displayName: "GPT-6.3-Astra" },
      { value: "gpt-6.2-sol", displayName: "GPT-6.2-Sol" },
      { value: "gpt-6-luna", displayName: "GPT-6-Luna" },
      { value: "gpt-7" },
    ]);
    expect(started[0]?.argv).toEqual(["codex", "app-server"]);
    expect(started[0]?.written.map((line) => line.method)).toEqual(["initialize", "initialized", "model/list", "model/list"]);
    expect(started[0]?.stopped).toBe(true);
  });

  test("codex: a refused start, a program that ends without an answer and a silent one are three failures; the silent one is cut at the limit on the injected clock", async () => {
    const refused = fakeRunner({ answer: (line, print) => print({ id: line.id, error: { message: "no" } }) });
    await expect(askCodexModels(envOf(refused.runner))).rejects.toThrow("it refused to start");
    const ended = fakeRunner({ answer: (_line, _print, close) => close() });
    await expect(askCodexModels(envOf(ended.runner))).rejects.toThrow("it ended with status 1");
    const silent = fakeRunner({ silent: true });
    const env = envOf(silent.runner);
    const asked = askCodexModels(env);
    const failure = asked.then(
      () => "answered",
      (error: unknown) => (error instanceof AskFailed ? error.message : "other"),
    );
    expect(env.clock.pending).toBe(1);
    env.clock.fireTimeouts();
    expect(await failure).toBe("it took too long");
    expect(silent.started[0]?.stopped).toBe(true);
  });

  test("pi: get_available_models in RPC mode gives the names; no session or extension is loaded, and the table adds a model RPC lacks", async () => {
    const { runner, started, ran } = fakeRunner({
      answer: (line, print) => {
        if (line.type === "get_available_models") print(PI_RPC);
      },
      printed: { "/h/bun /h/pi.js --list-models": { ok: true, stdout: `${PI_TABLE}opencode-go   extra-one                         1.0M     1K       yes       no    \n` } },
    });
    expect(await askPiModels(envOf(runner), { command: "/h/bun", args: ["/h/pi.js"] })).toEqual([...PI_RPC_MODELS, { value: "opencode-go/extra-one" }]);
    expect(started).toHaveLength(1);
    expect(started[0]?.argv).toEqual(["/h/bun", "/h/pi.js", "--mode", "rpc", "--no-session", "--no-extensions"]);
    expect(started[0]?.written).toEqual([{ id: "1", type: "get_available_models" }]);
    expect(started[0]?.stopped).toBe(true);
    expect(ran).toEqual([["/h/bun", "/h/pi.js", "--list-models"]]);
  });

  test("pi: lines before the RPC answer are passed over", async () => {
    const { runner } = fakeRunner({
      answer: (line, print) => {
        if (line.type !== "get_available_models") return;
        print("a notice, not JSON");
        print({ type: "extension_ui_request", id: "x", method: "notify", message: "loaded" });
        print({ id: "2", type: "response", command: "other", success: true });
        print(PI_RPC);
      },
    });
    expect(await askPiModels(envOf(runner), { command: "pi", args: [] })).toEqual(PI_RPC_MODELS);
  });

  test("pi: a refused, failed or silent RPC falls back to the table without names", async () => {
    const printed = { "pi --list-models": { ok: true, stdout: PI_TABLE } } as const;
    const refused = fakeRunner({
      answer: (line, print) => {
        if (line.type === "get_available_models") {
          print({ id: line.id, type: "response", command: "get_available_models", success: false, error: "no" });
        }
      },
      printed,
    });
    expect(await askPiModels(envOf(refused.runner), { command: "pi", args: [] })).toEqual(parsePiModels(PI_TABLE));
    expect(refused.started[0]?.stopped).toBe(true);
    const failed = fakeRunner({ answer: (_line, _print, close) => close(), printed });
    expect(await askPiModels(envOf(failed.runner), { command: "pi", args: [] })).toEqual(parsePiModels(PI_TABLE));
    const silent = fakeRunner({ silent: true, printed });
    const env = envOf(silent.runner);
    const asked = askPiModels(env, { command: "pi", args: [] });
    expect(env.clock.pending).toBe(1);
    env.clock.fireTimeouts();
    expect(await asked).toEqual(parsePiModels(PI_TABLE));
    expect(silent.started[0]?.stopped).toBe(true);
  });

  test("pi: a successful RPC answer that names no model falls back to the table without names", async () => {
    const printed = { "pi --list-models": { ok: true, stdout: PI_TABLE } } as const;
    const empty = fakeRunner({
      answer: (line, print) => {
        if (line.type === "get_available_models") {
          print({ id: line.id, type: "response", command: "get_available_models", success: true, data: { models: [] } });
        }
      },
      printed,
    });
    expect(await askPiModels(envOf(empty.runner), { command: "pi", args: [] })).toEqual(parsePiModels(PI_TABLE));
    expect(empty.started[0]?.stopped).toBe(true);
    const malformed = fakeRunner({
      answer: (line, print) => {
        if (line.type === "get_available_models") {
          print({
            id: line.id,
            type: "response",
            command: "get_available_models",
            success: true,
            data: { models: [{ provider: "google" }, { id: "x" }, "wrong", null] },
          });
        }
      },
      printed,
    });
    expect(await askPiModels(envOf(malformed.runner), { command: "pi", args: [] })).toEqual(parsePiModels(PI_TABLE));
    expect(malformed.started[0]?.stopped).toBe(true);
  });
});

/** A catalog over a runner and a clock that tests drive, with the program of each agent a name a test can change. */
function catalogOf(
  script: Script,
  programs: Record<string, string | undefined> = { claude: "claude:1", codex: "codex:1", pi: "pi:1", agy: "agy:1", grok: "grok:1", radian: "radian:1" },
  times: { readonly refreshMs?: number } = { refreshMs: 10_000 },
) {
  const fake = fakeRunner(script);
  const clock = manualClock();
  const logged: string[] = [];
  let now = 0;
  const catalog = createModelCatalog({
    log: (line) => void logged.push(line),
    clock,
    now: () => now,
    timeoutMs: 1000,
    ...times,
    runner: fake.runner,
    cwd: "/neutral",
    findPi: () => ({ command: "/h/bun", args: ["/h/pi.js"], entry: "/h/pi.js" }),
    program: (agent) => programs[agent],
  });
  return {
    catalog,
    clock,
    logged,
    programs,
    ...fake,
    later(ms: number): void {
      now += ms;
    },
  };
}

const PRINTED = { "/h/bun /h/pi.js --list-models": { ok: true, stdout: PI_TABLE } } as const;

const piAnswer = (line: Record<string, unknown>, print: (message: unknown) => void): void => {
  if (line.type === "get_available_models") print(PI_RPC);
};

/** Lets the question that is running end. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
}

describe("the catalog of the agents' models", () => {
  // Also after a test that timed out, which never reaches its own end.
  const folders: string[] = [];
  afterEach(async () => {
    for (const folder of folders.splice(0)) await killGroupsNaming(folder);
  });
  afterAll(cleanupTempRoots);

  test("until the answer is there the agent is waiting, and nothing waits for it; then its list stands", async () => {
    let answer: (message: unknown) => void = () => undefined;
    const f = catalogOf({
      printed: PRINTED,
      answer: (line, print) => {
        if (line.type === "get_available_models") answer = print;
      },
    });
    let told = 0;
    const stop = f.catalog.watch?.(() => (told += 1));
    expect(f.catalog.read("pi")).toEqual({ kind: "waiting" });
    expect(f.catalog.read("pi")).toEqual({ kind: "waiting" });
    expect(told).toBe(0);
    answer(PI_RPC);
    await settle();
    expect(told).toBe(1);
    expect(f.catalog.read("pi")).toEqual({ kind: "listed", models: PI_RPC_MODELS });
    // The same list read again tells nobody.
    f.later(10_000);
    f.catalog.read("pi");
    await settle();
    answer(PI_RPC);
    await settle();
    expect(told).toBe(1);
    stop?.();
  });

  test("one question at a time: reads while it runs ask nothing more, and a list is kept in memory until the time is up", async () => {
    const f = catalogOf({ printed: PRINTED, answer: piAnswer });
    f.catalog.read("pi");
    f.catalog.read("pi");
    f.catalog.read("pi");
    await settle();
    expect(f.ran).toHaveLength(1);
    f.catalog.read("pi");
    f.later(9_999);
    f.catalog.read("pi");
    await settle();
    expect(f.ran).toHaveLength(1);
  });

  test("asked again after the refresh time, the old list standing meanwhile", async () => {
    const f = catalogOf({ printed: PRINTED, answer: piAnswer });
    f.catalog.read("pi");
    await settle();
    f.later(10_000);
    expect(f.catalog.read("pi").kind).toBe("listed");
    await settle();
    expect(f.ran).toHaveLength(2);
  });

  test("asked again when the agent's program is another file, and the list of the old one is not the new one's", async () => {
    const f = catalogOf({ printed: PRINTED, answer: piAnswer });
    f.catalog.read("pi");
    await settle();
    expect(f.catalog.read("pi").kind).toBe("listed");
    f.programs["pi"] = "pi:2";
    expect(f.catalog.read("pi")).toEqual({ kind: "waiting" });
    await settle();
    expect(f.ran).toHaveLength(2);
    expect(f.catalog.read("pi").kind).toBe("listed");
  });

  test("a failure is one line in the log and the agent has no list of its own; it is asked again at the first read after 60 seconds", async () => {
    const f = catalogOf({ answer: (_line, _print, close) => close(), printed: { "/h/bun /h/pi.js --list-models": { ok: false, reason: "pi is not signed in" } } }, undefined, {});
    expect(f.catalog.read("pi")).toEqual({ kind: "waiting" });
    await settle();
    expect(f.catalog.read("pi")).toEqual({ kind: "none" });
    expect(f.logged).toEqual(["the models of pi could not be read: its list could not be read"]);
    f.later(59_999);
    f.catalog.read("pi");
    await settle();
    expect(f.ran).toHaveLength(1);
    f.later(1);
    f.catalog.read("pi");
    await settle();
    expect(f.ran).toHaveLength(2);
    expect(f.logged).toHaveLength(2);
  });

  test("a program that does not answer in time is a failure on the injected clock, one line in the log", async () => {
    const f = catalogOf({ silent: true });
    expect(f.catalog.read("codex")).toEqual({ kind: "waiting" });
    expect(f.clock.pending).toBe(1);
    f.clock.fireTimeouts();
    await settle();
    expect(f.catalog.read("codex")).toEqual({ kind: "none" });
    expect(f.logged).toEqual(["the models of codex could not be read: it took too long"]);
  });

  test("an answer with no model is a failure; a list that was had stays when a later question fails", async () => {
    const empty = catalogOf({ answer: (_line, _print, close) => close(), printed: { "/h/bun /h/pi.js --list-models": { ok: true, stdout: "provider model\n" } } });
    empty.catalog.read("pi");
    await settle();
    expect(empty.catalog.read("pi")).toEqual({ kind: "none" });
    expect(empty.logged).toEqual(["the models of pi could not be read: it named no model"]);
    const printed: Record<string, CommandResult> = { "/h/bun /h/pi.js --list-models": { ok: true, stdout: PI_TABLE } };
    const f = catalogOf({ printed, answer: (_line, _print, close) => close() }, undefined, {});
    f.catalog.read("pi");
    await settle();
    printed["/h/bun /h/pi.js --list-models"] = { ok: false, reason: "gone" };
    f.later(3_600_000);
    expect(f.catalog.read("pi").kind).toBe("listed");
    await settle();
    expect(f.catalog.read("pi")).toEqual({ kind: "listed", models: parsePiModels(PI_TABLE) });
    expect(f.logged).toEqual(["the models of pi could not be read: its list could not be read"]);
    // The later failure is asked again after 60 seconds too, the list standing.
    f.later(60_000);
    expect(f.catalog.read("pi")).toEqual({ kind: "listed", models: parsePiModels(PI_TABLE) });
    await settle();
    expect(f.logged).toHaveLength(2);
  });

  test.each([126, 127])("a pi that ends %i did not run: operad's own pi is asked in its place", async (code) => {
    const own = { command: "/own/bun", args: ["/own/pi.js"], entry: "/own/pi.js" };
    // Its own pi ends without naming its models over RPC, and prints its table.
    const fake = fakeRunner({ ends: { "/h/bun": code, "/own/bun": 0 }, printed: { "/own/bun /own/pi.js --list-models": { ok: true, stdout: PI_TABLE } } });
    const logged: string[] = [];
    const catalog = createModelCatalog({
      log: (line) => void logged.push(line),
      clock: manualClock(),
      runner: fake.runner,
      program: () => "pi:1",
      findPi: () => ({ command: "/h/bun", args: ["/h/pi.js"], entry: "/h/pi.js" }),
      findOwnPi: () => own,
    });
    const listed = new Promise<void>((resolve) => catalog.watch?.(resolve));
    catalog.read("pi");
    await listed;
    expect(catalog.read("pi")).toEqual({ kind: "listed", models: parsePiModels(PI_TABLE) });
    expect(fake.started.map((one) => one.argv[0])).toEqual(["/h/bun", "/own/bun"]);
    expect(logged).toEqual([]);
  });

  test("a pi that runs and fails is not passed over for operad's own", async () => {
    const fake = fakeRunner({ ends: { "/h/bun": 1 } });
    const catalog = createModelCatalog({
      log: () => undefined,
      clock: manualClock(),
      runner: fake.runner,
      program: () => "pi:1",
      findPi: () => ({ command: "/h/bun", args: ["/h/pi.js"], entry: "/h/pi.js" }),
      findOwnPi: () => ({ command: "/own/bun", args: [], entry: "/own/pi.js" }),
    });
    catalog.read("pi");
    await settle();
    expect(catalog.read("pi")).toEqual({ kind: "none" });
    expect(fake.started.map((one) => one.argv[0])).toEqual(["/h/bun"]);
  });

  test.skipIf(process.platform === "win32")("closed, it kills at once programs that stay on TERM and waits out no grace", async () => {
    const folder = await tempRoot();
    folders.push(folder);
    // Each writes its pid and stays; on TERM it only notes that it was asked.
    const program = async (name: string, says: string): Promise<string> => {
      const path = join(folder, name);
      await writeFile(path, `#!/bin/sh\ntrap ': > "${path}.termed"' TERM\necho $$ > '${path}.pid'\n${says}\n${holdLine(folder)}\n`);
      await chmod(path, 0o755);
      return path;
    };
    const silent = await program("silent", "");
    const printing = await program("printing", "");
    const answered = await program("answered", "echo '{}'");
    const talked = (path: string, answers: boolean): AskModels => (env) =>
      talk(env, [path], { opening: [], on: () => (answers ? { done: [{ value: "m", displayName: "M" }] } : undefined) });
    const logged: string[] = [];
    // No grace of this clock ever ends: a close that waited one out would never settle.
    const catalog = createModelCatalog({
      log: (line) => void logged.push(line),
      clock: { ...manualClock(), sleep: () => new Promise<void>(() => {}) },
      runner: platformCommandRunner,
      cwd: folder,
      program: () => "1",
      asks: {
        silent: talked(silent, false),
        answered: talked(answered, true),
        printing: async (env) => {
          await printedList(env, [printing]);
          return [];
        },
      },
    });
    for (const agent of ["silent", "answered", "printing"]) catalog.read(agent);
    const pids = await Promise.all([silent, printing, answered].map((path) => waitForPid(`${path}.pid`)));
    // The answered talk is now in its stop: asked to end, and waiting.
    await waitForFile(`${answered}.termed`);
    await catalog.close?.();
    for (const pid of pids) await waitForGone(pid);
    expect(logged).toEqual([]);
  });

  test("closed, it stops the program of a question that runs, logs nothing and asks nothing after", async () => {
    const f = catalogOf({ silent: true });
    f.catalog.read("codex");
    await f.catalog.close?.();
    expect(f.started.map((one) => one.stopped)).toEqual([true]);
    expect(f.clock.pending).toBe(0);
    f.later(3_600_000);
    f.catalog.read("codex");
    await settle();
    expect(f.started).toHaveLength(1);
    expect(f.logged).toEqual([]);
  });

  test("an agent with no way to say, an unknown agent and one whose program is not there have no list, and nothing is started for them", async () => {
    const f = catalogOf({ printed: PRINTED }, { pi: undefined, radian: "radian:1" });
    expect(f.catalog.read("radian")).toEqual({ kind: "none" });
    expect(f.catalog.read("nobody")).toEqual({ kind: "none" });
    expect(f.catalog.read("pi")).toEqual({ kind: "none" });
    await settle();
    expect(f.ran).toEqual([]);
    expect(f.started).toEqual([]);
  });

  test("each agent is asked its own way: claude, codex and pi by talk, agy and grok by command", async () => {
    const f = catalogOf({
      printed: {
        "/h/bun /h/pi.js --list-models": { ok: true, stdout: PI_TABLE },
        "agy models": { ok: true, stdout: AGY_LIST },
        "grok models": { ok: true, stdout: GROK_LIST },
      },
      answer: (line, print) => {
        if (line.type === "get_available_models") print(PI_RPC);
        if (line.method === "initialize") print({ id: line.id, result: {} });
        if (line.method === "model/list") print({ id: line.id, result: CODEX_LIST });
        if (line.type === "control_request") print({ type: "control_response", response: { subtype: "success", request_id: line.request_id, response: CLAUDE_INITIALIZE } });
      },
    });
    for (const agent of ["claude", "codex", "pi", "agy", "grok"]) f.catalog.read(agent);
    await settle();
    expect(f.catalog.read("claude")).toEqual({
      kind: "listed",
      models: [
        { value: "opus", displayName: "Opus 5.6" },
        { value: "fable", displayName: "Fable 5.2" },
        { value: "sonnet", displayName: "Sonnet 5.5" },
        { value: "haiku", displayName: "Haiku 5.5" },
      ],
    });
    expect(f.catalog.read("codex")).toEqual({
      kind: "listed",
      models: [
        { value: "gpt-6.3-astra", displayName: "GPT-6.3-Astra" },
        { value: "gpt-6.2-sol", displayName: "GPT-6.2-Sol" },
        { value: "gpt-6-luna", displayName: "GPT-6-Luna" },
      ],
    });
    expect(f.catalog.read("pi")).toEqual({ kind: "listed", models: PI_RPC_MODELS });
    expect(f.catalog.read("agy")).toEqual({
      kind: "listed",
      models: [
        { value: "gemini-4-neon-high", displayName: "Gemini Neon (High)" },
        { value: "gemini-4-neon-low", displayName: "Gemini Neon (Low)" },
        { value: "claude-opus-5-5-low", displayName: "Claude Opus 5.5 (Low)" },
      ],
    });
    expect(f.catalog.read("grok")).toEqual({
      kind: "listed",
      models: [
        { value: "grok-4.7" },
        { value: "grok-4.6" },
        { value: "composer-2.5" },
        { value: "gpt-6.2-sol" },
      ],
    });
    expect(f.ran.map((argv) => argv.join(" ")).sort()).toEqual(["/h/bun /h/pi.js --list-models", "agy models", "grok models"]);
  });

  test("the log holds a fixed reason only: nothing a program printed, an account in its error line included", async () => {
    const f = catalogOf({ answer: (_line, _print, close) => close(), printed: { "/h/bun /h/pi.js --list-models": { ok: false, reason: "not signed in as person@example.com" } } });
    f.catalog.read("pi");
    await settle();
    expect(f.logged).toEqual(["the models of pi could not be read: its list could not be read"]);
    const status = catalogOf({ printed: { "agy models": { ok: false, reason: "the command ended with code 3" } } });
    status.catalog.read("agy");
    await settle();
    expect(status.logged).toEqual(["the models of agy could not be read: it ended with status 3"]);
    const talked = catalogOf({ answer: (_line, _print, close) => close() });
    talked.catalog.read("codex");
    await settle();
    expect(talked.logged).toEqual(["the models of codex could not be read: it ended with status 1"]);
    expect(f.logged.join(" ")).not.toContain("example.com");
  });

  test("every question runs in the neutral folder, the printed lists as the talks", async () => {
    const f = catalogOf({
      printed: { "/h/bun /h/pi.js --list-models": { ok: true, stdout: PI_TABLE }, "agy models": { ok: true, stdout: AGY_LIST }, "grok models": { ok: true, stdout: GROK_LIST } },
      silent: true,
    });
    for (const agent of ["claude", "codex", "pi", "agy", "grok"]) f.catalog.read(agent);
    await settle();
    expect(f.folders).toHaveLength(5);
    expect(f.folders.every((folder) => folder === "/neutral")).toBe(true);
  });

  test("pi is the one its adapter would start, with its own words; none found is a failure and no list", async () => {
    const f = catalogOf({ printed: PRINTED, answer: piAnswer });
    f.catalog.read("pi");
    await settle();
    expect(f.ran).toEqual([["/h/bun", "/h/pi.js", "--list-models"]]);
    const fake = fakeRunner({ printed: PRINTED });
    const logged: string[] = [];
    const lost = createModelCatalog({ log: (line) => void logged.push(line), clock: manualClock(), runner: fake.runner, findPi: () => undefined });
    expect(lost.read("pi")).toEqual({ kind: "none" });
    expect(fake.ran).toEqual([]);
  });

  test("an unexpected error of a question is logged as the fixed line, not its text", async () => {
    const logged: string[] = [];
    const catalog = createModelCatalog({
      log: (line) => void logged.push(line),
      clock: manualClock(),
      program: () => "pi:1",
      asks: { pi: () => Promise.reject(new Error("token abc123 for person@example.com")) },
    });
    catalog.read("pi");
    await settle();
    expect(logged).toEqual(["the models of pi could not be read: its list could not be read"]);
  });
});

test("an agent whose program is not on this computer is not found; the scripted agent of the tests has no program", () => {
  expect(agentProgramFound("operad-no-such-agent", undefined)).toBe(false);
  expect(agentProgramFound("fake", undefined)).toBe(true);
});
