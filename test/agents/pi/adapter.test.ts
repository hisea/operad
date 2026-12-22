import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PiAdapter, type PiAdapterOptions } from "../../../src/agents/pi/index.ts";
import type { AccessProfile } from "../../../src/agents/access/index.ts";
import type { AgentEvent, AgentSession } from "../../../src/agents/index.ts";
import { waitForChange } from "../../../src/platform/index.ts";
import { FakeProvider, type FakeResponse } from "./fake-provider.ts";

const DEV_PI = fileURLToPath(new URL("../../../node_modules/.bin/pi", import.meta.url));

const temps: string[] = [];
const pendingRefreshes = new Set<Promise<unknown>>();

process.on("exit", () => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

afterEach(async () => {
  while (pendingRefreshes.size > 0) await Promise.allSettled([...pendingRefreshes]);
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "operad-pi-adapter-"));
  temps.push(dir);
  return dir;
}

interface Harness {
  readonly dir: string;
  readonly work: string;
  readonly provider: FakeProvider;
  readonly adapter: PiAdapter;
  readonly agentDir: string;
  readonly sessionDir: string;
  readonly contexts: string;
}

function setup(
  responses: readonly FakeResponse[],
  options: {
    readonly model?: string;
    readonly extraModels?: readonly string[];
    readonly access?: Record<string, unknown>;
    readonly env?: Record<string, string>;
    readonly adapter?: Partial<PiAdapterOptions>;
  } = {},
): Harness {
  const dir = tempDir();
  const work = join(dir, "work");
  mkdirSync(work, { recursive: true });
  const home = join(dir, "home");
  mkdirSync(home);
  const agentDir = join(dir, "agent");
  const sessionDir = join(dir, "sessions");
  const contexts = join(dir, "contexts.jsonl");
  const provider = new FakeProvider("fake", "fake-model", options.extraModels ?? []);
  for (const response of responses) provider.enqueue(response);
  provider.onStream = () => {
    const context = provider.contexts.at(-1);
    if (context !== undefined) {
      writeFileSync(contexts, `${JSON.stringify(context.messages)}\n`, { flag: "a" });
    }
  };
  const adapter = new PiAdapter({
    home,
    piCommand: DEV_PI,
    model: options.model ?? "fake/fake-model",
    authPath: join(agentDir, "auth.json"),
    modelsPath: join(agentDir, "models.json"),
    agentDir,
    sessionDir,
    registerProviders: async (runtime) => {
      const refresh = runtime.refresh.bind(runtime);
      const tracked = (...args: Parameters<ModelRuntime["refresh"]>): ReturnType<ModelRuntime["refresh"]> => {
        const running = refresh(...args);
        const pending = Promise.resolve(running).catch(() => undefined);
        pendingRefreshes.add(pending);
        void pending.finally(() => pendingRefreshes.delete(pending));
        return running;
      };
      Reflect.set(runtime, "refresh", tracked);
      provider.register(runtime);
      while (pendingRefreshes.size > 0) await Promise.allSettled([...pendingRefreshes]);
    },
    ...options.adapter,
  });
  return { dir, work, provider, adapter, agentDir, sessionDir, contexts };
}

type ModelRuntime = Parameters<NonNullable<PiAdapterOptions["registerProviders"]>>[0];

async function waitForFile(path: string): Promise<void> {
  while (!existsSync(path)) {
    await waitForChange(dirname(path), basename(path), 50);
  }
}

async function runSession(
  session: AgentSession,
  onEvent?: (event: AgentEvent) => void | Promise<void>,
): Promise<{ readonly events: AgentEvent[]; readonly end: Extract<AgentEvent, { type: "end" }> }> {
  const events: AgentEvent[] = [];
  let end: Extract<AgentEvent, { type: "end" }> | undefined;
  for await (const event of session.events) {
    events.push(event);
    await onEvent?.(event);
    if (event.type === "end") end = event;
  }
  if (end === undefined) throw new Error("the session ended without an end event");
  return { events, end };
}

function request(h: Harness, access: AccessProfile = {}) {
  return { cwd: h.work, prompt: "hello", access };
}

function contexts(h: Harness): string[] {
  return existsSync(h.contexts)
    ? readFileSync(h.contexts, "utf8")
        .split("\n")
        .filter((line) => line.length > 0)
    : [];
}

describe("the pi adapter session", () => {
  test("uses the home from its options for the agent and session folders", async () => {
    const h = setup([{ text: "ok" }], {
      adapter: { agentDir: undefined, sessionDir: undefined },
    });
    const session = await h.adapter.start(request(h));
    const { end } = await runSession(session);
    expect(end.reason).toBe("done");
    expect(existsSync(join(h.dir, "home", "harness", "pi", "sessions"))).toBe(true);
  });

  test("starts a session, streams text, reports a tool call, usage, cost and end", async () => {
    const h = setup([
      {
        text: "",
        cost: 0.000001,
        toolCall: { name: "read", arguments: { path: join(tempDir(), "note.txt") } },
      },
      { text: "finished", cost: 0.000002 },
    ]);
    const session = await h.adapter.start(request(h));
    const { events, end } = await runSession(session);

    const text = events
      .filter((event): event is Extract<AgentEvent, { type: "text" }> => event.type === "text")
      .map((event) => event.text)
      .join("");
    expect(text).toBe("finished");
    expect(events.find((event) => event.type === "tool-start")).toMatchObject({
      type: "tool-start",
      name: "read",
    });
    expect(events.find((event) => event.type === "tool-end")).toMatchObject({
      type: "tool-end",
      name: "read",
    });
    expect(events.some((event) => event.type === "usage")).toBe(true);
    expect(end).toMatchObject({
      type: "end",
      reason: "done",
      usage: {
        inputTokens: 24,
        outputTokens: 16,
        cacheReadTokens: 6,
        cacheWriteTokens: 4,
        costMicros: 3,
        contextUsed: 17,
        contextWindow: 128_000,
      },
    });
    expect(typeof end.sessionId).toBe("string");
    expect(existsSync(String(end.sessionId))).toBe(true);
  });

  test("two text blocks with a tool call between them are paragraphs, and streamed pieces of one block join", async () => {
    const note = join(tempDir(), "note.txt");
    writeFileSync(note, "x\n");
    const h = setup([
      { text: "First block.", toolCall: { name: "read", arguments: { path: note } } },
      { text: "Second block." },
    ]);
    const session = await h.adapter.start(request(h));
    const { events } = await runSession(session);
    expect(events.some((event) => event.type === "tool-start")).toBe(true);
    expect(
      events
        .filter((event): event is Extract<AgentEvent, { type: "text" }> => event.type === "text")
        .map((event) => event.text)
        .join(""),
    ).toBe("First block.\n\nSecond block.");
  });

  test("resume opens the earlier session file and sees the earlier answer in context", async () => {
    const h = setup([{ text: "FIRST_ANSWER" }, { text: "SECOND_ANSWER" }]);
    const first = await runSession(await h.adapter.start({ ...request(h), prompt: "FIRST_MARKER" }));
    const sessionId = first.end.sessionId;
    expect(typeof sessionId).toBe("string");

    const second = await h.adapter.resume({ ...request(h), prompt: "SECOND_MARKER", sessionId: String(sessionId) });
    const { end } = await runSession(second);
    expect(end).toMatchObject({ reason: "done", sessionId, usage: expect.anything() });

    const calls = contexts(h);
    expect(calls.length).toBe(2);
    expect(calls[0]).not.toContain("SECOND_MARKER");
    expect(calls[1]).toContain("FIRST_MARKER");
    expect(calls[1]).toContain("FIRST_ANSWER");
    expect(calls[1]).toContain("SECOND_MARKER");
    expect(readdirSync(h.sessionDir).length).toBe(1);
  });

  test("a denied bash call is blocked, the model gets the reason and the run ends done", async () => {
    const marker = join(tempDir(), "marker");
    const h = setup([
      { text: "", toolCall: { name: "bash", arguments: { command: `echo hi && touch ${marker}` } } },
      { text: "I was refused" },
    ]);
    const session = await h.adapter.start(request(h, { denyCommands: ["touch"] }));
    const { events, end } = await runSession(session);

    expect(existsSync(marker)).toBe(false);
    expect(events.find((event) => event.type === "tool-end")).toMatchObject({
      type: "tool-end",
      name: "bash",
      error: "refused by the access profile",
    });
    expect(end.reason).toBe("done");
    expect(contexts(h)[1]).toContain("refused by denyCommands rule");
  });

  test("a read of a denied path is blocked while an allowed read runs", async () => {
    const dir = tempDir();
    const secrets = join(dir, "secrets");
    mkdirSync(secrets);
    writeFileSync(join(secrets, "key"), "k\n");
    const note = join(dir, "note.txt");
    writeFileSync(note, "x\n");
    const h = setup(
      [
        { text: "", toolCall: { name: "read", arguments: { path: join(secrets, "key") } } },
        { text: "", toolCall: { name: "read", arguments: { path: note } } },
        { text: "finished" },
      ],
      { access: {} },
    );
    const session = await h.adapter.start(request(h, { denyPaths: [secrets] }));
    const { events, end } = await runSession(session);
    const ends = events.filter((event) => event.type === "tool-end");
    expect(ends).toMatchObject([
      { name: "read", error: "refused by the access profile" },
      { name: "read" },
    ]);
    expect(ends[1]?.type === "tool-end" ? ends[1].error : undefined).toBeUndefined();
    expect(end.reason).toBe("done");
  });

  test("an askCommands call emits a question; allowing it lets the command run", async () => {
    const marker = join(tempDir(), "created");
    const h = setup([
      { text: "", toolCall: { name: "bash", arguments: { command: `touch ${marker}` } } },
      { text: "done" },
    ]);
    const session = await h.adapter.start(request(h, { askCommands: ["touch"] }));
    let asked = false;
    const { end } = await runSession(session, async (event) => {
      if (event.type !== "question" || asked) return;
      asked = true;
      expect(event.question.prompt).toContain("touch");
      expect(await session.answerQuestion(event.question.id, { choices: ["allow_once"] })).toBe(true);
    });
    expect(asked).toBe(true);
    expect(end.reason).toBe("done");
    expect(existsSync(marker)).toBe(true);
  });

  test("a background askCommands call is refused without a question", async () => {
    const marker = join(tempDir(), "created");
    const h = setup([
      { text: "", toolCall: { name: "bash", arguments: { command: `touch ${marker}` } } },
      { text: "done" },
    ]);
    const session = await h.adapter.start(
      request(h, { askCommands: ["touch"], background: true }),
    );
    const asked: string[] = [];
    const { events, end } = await runSession(session, async (event) => {
      if (event.type !== "question") return;
      asked.push(event.question.prompt);
      expect(await session.answerQuestion(event.question.id, { choices: ["reject_once"] })).toBe(true);
    });
    expect(asked).toEqual([]);
    expect(existsSync(marker)).toBe(false);
    expect(events.find((event) => event.type === "tool-end")).toMatchObject({
      type: "tool-end",
      name: "bash",
      error: "refused by the access profile",
    });
    expect(end.reason).toBe("done");
  });

  test("a mid-run message steers the agent and reaches the next model call", async () => {
    const h = setup([]);
    const release = join(h.dir, "release");
    const gate = waitForFile(release);
    h.provider.enqueue({ text: "FIRST", before: gate });
    h.provider.enqueue({ text: "SECOND" });
    const session = await h.adapter.start(request(h));
    const running = runSession(session);
    await h.provider.started;
    // Answered once pi reads it, which is after this reply's first model call.
    const taken = session.sendMessage("WRAP_UP_MARKER");
    writeFileSync(release, "go");
    expect(await taken).toBe(true);
    const { end } = await running;
    expect(end.reason).toBe("done");
    const calls = contexts(h);
    expect(calls.length).toBe(2);
    expect(calls[0]).not.toContain("WRAP_UP_MARKER");
    expect(calls[1]).toContain("WRAP_UP_MARKER");
    expect(await session.sendMessage("too late")).toBe(false);
  });

  test("a message sent right after start waits for the initial prompt and does not break the run", async () => {
    const h = setup([{ text: "FIRST" }, { text: "SECOND" }]);
    const session = await h.adapter.start(request(h));
    expect(await session.sendMessage("EARLY_MARKER")).toBe(true);
    const { end } = await runSession(session);
    expect(end.reason).toBe("done");
    const calls = contexts(h);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls[0]).toContain("hello");
    expect(calls.join("\n")).toContain("EARLY_MARKER");
  });

  test("a message sent right after resume waits for the initial prompt and reaches the session", async () => {
    const h = setup([{ text: "A" }, { text: "B" }, { text: "C" }]);
    const first = await runSession(await h.adapter.start({ ...request(h), prompt: "word ".repeat(40_000) }));
    const sessionId = first.end.sessionId;
    expect(typeof sessionId).toBe("string");
    const resumed = await h.adapter.resume({ ...request(h), sessionId: String(sessionId) });
    expect(await resumed.sendMessage("RESUME_EARLY")).toBe(true);
    const second = await runSession(resumed);
    expect(second.end.reason).toBe("done");
    const calls = contexts(h);
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.slice(1).join("\n")).toContain("RESUME_EARLY");
  });

  test("an invalid access profile refuses the run before pi loads", async () => {
    const h = setup([]);
    const { end } = await runSession(
      await h.adapter.start(
        request(h, { denyPaths: ["/etc"], level: "x" } as unknown as AccessProfile),
      ),
    );
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("access.level");
    expect(contexts(h)).toEqual([]);
  });

  test("a grant is used once across sessions and the host callback is told", async () => {
    const used: string[] = [];
    const marker = join(tempDir(), "granted");
    const command = `touch ${marker}`;
    const h = setup(
      [
        { text: "", toolCall: { name: "bash", arguments: { command } } },
        { text: "done" },
        { text: "", toolCall: { name: "bash", arguments: { command } } },
        { text: "done" },
      ],
      {
        adapter: {
          useGrant: (waitId) => {
            used.push(waitId);
            return true;
          },
        },
      },
    );
    const profile: AccessProfile = {
      denyCommands: ["touch"],
      grants: [{ waitId: "w1", kind: "command", value: command }],
    };
    const first = await runSession(await h.adapter.start(request(h, profile)));
    expect(first.end.reason).toBe("done");
    expect(existsSync(marker)).toBe(true);
    unlinkSync(marker);
    const second = await runSession(await h.adapter.start(request(h, profile)));
    expect(second.end.reason).toBe("done");
    expect(existsSync(marker)).toBe(false);
    expect(used).toEqual(["w1"]);
  });

  test("the agent's bash shell does not read BASH_ENV or ENV", async () => {
    const root = tempDir();
    const marker = join(root, "sourced");
    const envFile = join(root, "env.sh");
    writeFileSync(envFile, `touch ${marker}\n`);
    const previousBashEnv = process.env["BASH_ENV"];
    const previousEnv = process.env["ENV"];
    process.env["BASH_ENV"] = envFile;
    process.env["ENV"] = envFile;
    try {
      const h = setup([
        { text: "", toolCall: { name: "bash", arguments: { command: "echo hi" } } },
        { text: "done" },
      ]);
      const { end } = await runSession(await h.adapter.start(request(h)));
      expect(end.reason).toBe("done");
      expect(existsSync(marker)).toBe(false);
    } finally {
      if (previousBashEnv === undefined) delete process.env["BASH_ENV"];
      else process.env["BASH_ENV"] = previousBashEnv;
      if (previousEnv === undefined) delete process.env["ENV"];
      else process.env["ENV"] = previousEnv;
    }
  });

  test("stop during a hung model ends the session once with cancelled and is idempotent", async () => {
    const h = setup([{ text: "never", before: new Promise<void>(() => undefined) }]);
    const session = await h.adapter.start(request(h));
    const seen: AgentEvent[] = [];
    const running = (async () => {
      for await (const event of session.events) seen.push(event);
    })();
    await h.provider.started;
    await session.stop();
    await session.stop();
    await running;
    expect(seen.at(-1)).toMatchObject({ type: "end", reason: "cancelled" });
    expect(seen.filter((event) => event.type === "end")).toHaveLength(1);
    expect(await session.sendMessage("too late")).toBe(false);
  });

  test("a task's model reaches pi's session over the adapter's own model", async () => {
    const h = setup([{ text: "ok" }], {
      extraModels: ["task-model"],
      adapter: { model: undefined },
    });
    const { end } = await runSession(
      await h.adapter.start({ ...request(h), model: "fake/task-model" }),
    );
    expect(end.reason).toBe("done");
    expect(h.provider.modelIds.at(-1)).toBe("fake/task-model");
  });

  test("a request's effort wins over the adapter's thinking level", async () => {
    const h = setup([{ text: "ok" }], { adapter: { thinkingLevel: "low" } });
    const { end } = await runSession(await h.adapter.start({ ...request(h), effort: "high" }));
    expect(end.reason).toBe("done");
    expect(h.provider.reasonings.at(-1)).toBe("high");
  });

  test("an effort pi does not know leaves the adapter's thinking level", async () => {
    const h = setup([{ text: "ok" }], { adapter: { thinkingLevel: "low" } });
    const { end } = await runSession(await h.adapter.start({ ...request(h), effort: "ludicrous" }));
    expect(end.reason).toBe("done");
    expect(h.provider.reasonings.at(-1)).toBe("low");
  });

  test("a request's skills win over the adapter's own", async () => {
    const folders = tempDir();
    const own = join(folders, "own");
    const given = join(folders, "given");
    for (const [folder, name] of [[own, "own-skill"], [given, "given-skill"]] as const) {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "SKILL.md"), `---\nname: ${name}\ndescription: Use for ${name}.\n---\n\nSay hi.\n`);
    }
    const h = setup([{ text: "ok" }], { adapter: { skills: [own] } });
    const { end } = await runSession(await h.adapter.start({ ...request(h), skills: [given] }));
    expect(end.reason).toBe("done");
    const context = h.provider.contexts.at(-1);
    const text = JSON.stringify(context);
    expect(text).toContain("given-skill");
    expect(text).not.toContain("own-skill");
  });

  test("a request's compaction runs its silent save turn first, then compacts, and the end says so", async () => {
    // The fake model's turn leaves 17 tokens in a window of 128,000: over a share of 0.0001.
    // A session that holds one turn already, so the compaction has something to cut.
    const h = setup([{ text: "EARLIER" }, { text: "THE ANSWER" }, { text: "SAVED" }, { text: "SUMMARY" }]);
    const first = await runSession(await h.adapter.start({ ...request(h), prompt: "word ".repeat(40_000) }));
    const sessionId = String(first.end.sessionId);
    const { events, end } = await runSession(
      await h.adapter.resume({ ...request(h), prompt: "word ".repeat(40_000), sessionId, compact: { at: 0.0001, flush: "SAVE WHAT YOU SHOULD KEEP" } }),
    );
    expect(end.reason).toBe("done");
    expect(end.compaction).toMatchObject({ reason: "threshold", flushed: true });
    expect(JSON.stringify(h.provider.contexts)).toContain("SAVE WHAT YOU SHOULD KEEP");
    const text = events.filter((event) => event.type === "text").map((event) => (event.type === "text" ? event.text : "")).join("");
    expect(text).toBe("THE ANSWER");
  });

  test("an unknown model or a missing resumed session fails with a clear message", async () => {
    const unknown = setup([], { model: "fake/other" });
    const badModel = await runSession(await unknown.adapter.start(request(unknown)));
    expect(badModel.end.reason).toBe("failed");
    expect(badModel.end.message).toContain("fake/other");

    const missing = setup([{ text: "unused" }]);
    const path = join(missing.dir, "sessions", "nope.jsonl");
    const badResume = await runSession(
      await missing.adapter.resume({ ...request(missing), sessionId: path }),
    );
    expect(badResume.end.reason).toBe("failed");
    expect(badResume.end.message).toContain(path);
  });

  test("a model error ends failed with its message", async () => {
    const h = setup([]);
    const { end } = await runSession(await h.adapter.start(request(h)));
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("No more fake responses");
    expect(end.retryable).toBeUndefined();
  });

  test("a passing network error is retryable and a usage limit is not", async () => {
    const network = setup([{ text: "", error: "ECONNRESET: The socket connection was closed unexpectedly" }]);
    const passed = await runSession(await network.adapter.start(request(network)));
    expect(passed.end.reason).toBe("failed");
    expect(passed.end.message).toContain("ECONNRESET");
    expect(passed.end.retryable).toBe(true);

    const limit = setup([{ text: "", error: "429 Too Many Requests: usage limit reached" }]);
    const stopped = await runSession(await limit.adapter.start(request(limit)));
    expect(stopped.end.reason).toBe("failed");
    expect(stopped.end.retryable).toBeUndefined();
  });

  test("the agent's own ask tool emits a question and its answer reaches the model", async () => {
    const h = setup([
      {
        text: "",
        toolCall: {
          name: "operad_ask",
          arguments: {
            questions: [
              { text: "Which branch?", choices: [{ label: "main" }, { label: "feature" }] },
            ],
          },
        },
      },
      { text: "on main" },
    ]);
    const session = await h.adapter.start(request(h));
    const { end } = await runSession(session, async (event) => {
      if (event.type !== "question") return;
      expect(event.question.prompt).toBe("Which branch?");
      expect(event.question.choices?.map((choice) => choice.label)).toEqual(["main", "feature"]);
      expect(
        await session.answerQuestion(event.question.id, { choices: ["main"], text: "because" }),
      ).toBe(true);
    });
    expect(end.reason).toBe("done");
    expect(contexts(h)[1]).toContain("main");
    expect(contexts(h)[1]).toContain("because");
  });

  test("a background agent's own ask tool is refused without a question", async () => {
    const h = setup([
      {
        text: "",
        toolCall: {
          name: "operad_ask",
          arguments: {
            questions: [
              { text: "Which branch?", choices: [{ label: "main" }, { label: "feature" }] },
            ],
          },
        },
      },
      { text: "went on" },
    ]);
    const session = await h.adapter.start(request(h, { background: true }));
    const questions: string[] = [];
    const { end } = await runSession(session, async (event) => {
      if (event.type !== "question") return;
      questions.push(event.question.prompt);
      expect(await session.answerQuestion(event.question.id, { choices: ["reject_once"] })).toBe(true);
    });
    expect(questions).toEqual([]);
    expect(end.reason).toBe("done");
    expect(contexts(h)[1]).toContain("a task does not ask a person");
  });
});

const BIG_OUTPUT = "head -c 30000 /dev/zero | tr '\\0' x";
const FOUR_BIG_TURNS: FakeResponse[] = [
  ...[1, 2, 3, 4].map(() => ({
    text: "",
    toolCall: { name: "bash", arguments: { command: BIG_OUTPUT } },
  })),
  { text: "done" },
];

function resultTexts(h: Harness): string[] {
  const lines = contexts(h);
  const messages = JSON.parse(lines.at(-1) ?? "[]") as Array<{ role: string; content: unknown }>;
  return messages
    .filter((message) => message.role === "toolResult")
    .map((message) => JSON.stringify(message.content));
}

describe("pi prune wiring", () => {
  test("after the cache lifetime old tool results reach the model as placeholders", async () => {
    let clock = 1_700_000_000_000;
    const h = setup(FOUR_BIG_TURNS, {
      adapter: {
        pruneNow: () => {
          const value = clock;
          clock += 400_000;
          return value;
        },
      },
    });
    const { end } = await runSession(await h.adapter.start(request(h)));
    expect(end.reason).toBe("done");
    const results = resultTexts(h);
    expect(results).toHaveLength(4);
    expect(results[0]).toContain("[bash result removed from the context");
    expect(results[0]).not.toContain("xxxxxxxxxx");
    for (const kept of results.slice(1)) expect(kept).toContain("xxxxxxxxxx");
  });

  test("before the cache lifetime nothing is pruned", async () => {
    let clock = 1_700_000_000_000;
    const h = setup(FOUR_BIG_TURNS, {
      adapter: {
        pruneNow: () => {
          const value = clock;
          clock += 1_000;
          return value;
        },
      },
    });
    const { end } = await runSession(await h.adapter.start(request(h)));
    expect(end.reason).toBe("done");
    for (const text of resultTexts(h)) expect(text).toContain("xxxxxxxxxx");
  });

  test("prune.cacheSecs and minChars override the defaults", async () => {
    let clock = 1_700_000_000_000;
    const early = setup(FOUR_BIG_TURNS, {
      adapter: {
        prune: { cacheSecs: 100_000 },
        pruneNow: () => {
          const value = clock;
          clock += 400_000;
          return value;
        },
      },
    });
    expect((await runSession(await early.adapter.start(request(early)))).end.reason).toBe("done");
    for (const text of resultTexts(early)) expect(text).toContain("xxxxxxxxxx");

    let lateClock = 1_700_000_000_000;
    const large = setup(FOUR_BIG_TURNS, {
      adapter: {
        prune: { minChars: 40_000 },
        pruneNow: () => {
          const value = lateClock;
          lateClock += 400_000;
          return value;
        },
      },
    });
    expect((await runSession(await large.adapter.start(request(large)))).end.reason).toBe("done");
    for (const text of resultTexts(large)) expect(text).toContain("xxxxxxxxxx");
  });
});

describe("the MCP servers of a request to pi", () => {
  test("may be an empty list", async () => {
    const h = setup([{ text: "hi" }]);
    const { end } = await runSession(await h.adapter.start({ ...request(h), mcpServers: [] }));
    expect(end.reason).toBe("done");
  });
});

describe("a message pi is given mid-run", () => {
  // pi's own library, with a `prompt` that refuses to steer.
  async function refusingPi(): Promise<NonNullable<PiAdapterOptions["pi"]>> {
    const pi = await import("@earendil-works/pi-coding-agent");
    return {
      ...pi,
      createAgentSession: async (options) => {
        const made = await pi.createAgentSession(options);
        const prompt = made.session.prompt.bind(made.session);
        made.session.prompt = (text, given) =>
          given?.streamingBehavior === "steer" ? Promise.reject(new Error("pi takes no more input")) : prompt(text, given);
        return made;
      },
    };
  }

  test("is not taken when pi refuses it, early or while the model answers", async () => {
    const h = setup([], { adapter: { pi: await refusingPi() } });
    const release = join(h.dir, "release");
    h.provider.enqueue({ text: "FIRST", before: waitForFile(release) });
    const session = await h.adapter.start(request(h));
    const early = session.sendMessage("EARLY_MARKER");
    const running = runSession(session);
    expect(await early).toBe(false);
    await h.provider.started;
    expect(await session.sendMessage("LATER_MARKER")).toBe(false);
    writeFileSync(release, "go");
    expect((await running).end.reason).toBe("done");
    expect(contexts(h)).toHaveLength(1);
  });

  test("is not taken when the run ends with it still in pi's queue, before anything that follows the run", async () => {
    // pi's own library, with a steering `prompt` that queues what the run never reads.
    const pi = await import("@earendil-works/pi-coding-agent");
    const holding: NonNullable<PiAdapterOptions["pi"]> = {
      ...pi,
      createAgentSession: async (options) => {
        const made = await pi.createAgentSession(options);
        const prompt = made.session.prompt.bind(made.session);
        made.session.prompt = (said, given) => (given?.streamingBehavior === "steer" ? Promise.resolve() : prompt(said, given));
        return made;
      },
    };
    const h = setup([], { adapter: { pi: holding, compact: { at: 0, flush: "SAVE" } } });
    const release = join(h.dir, "release");
    const later = join(h.dir, "later");
    h.provider.enqueue({ text: "FIRST", before: waitForFile(release) });
    h.provider.enqueue({ text: "SAVED", before: waitForFile(later) });
    const session = await h.adapter.start(request(h));
    const running = runSession(session);
    await h.provider.started;
    const taken = session.sendMessage("WRAP_UP_MARKER");
    writeFileSync(release, "go");
    // Answered while the memory save that follows the run still waits for its model.
    expect(await taken).toBe(false);
    writeFileSync(later, "go");
    await running;
  });

  test("is not taken when pi does not queue it, and a run pi starts for it is aborted", async () => {
    for (const disposition of ["handled", "started"] as const) {
      // pi's own library, with a steering `prompt` that reports something other than "queued".
      const pi = await import("@earendil-works/pi-coding-agent");
      let aborts = 0;
      const other: NonNullable<PiAdapterOptions["pi"]> = {
        ...pi,
        createAgentSession: async (options) => {
          const made = await pi.createAgentSession(options);
          const prompt = made.session.prompt.bind(made.session);
          made.session.prompt = (said, given) => {
            if (given?.streamingBehavior !== "steer") return prompt(said, given);
            given.preflightResult?.(disposition);
            return Promise.resolve();
          };
          made.session.abort = () => {
            aborts += 1;
            return Promise.resolve();
          };
          return made;
        },
      };
      const h = setup([], { adapter: { pi: other } });
      const release = join(h.dir, "release");
      h.provider.enqueue({ text: "FIRST", before: waitForFile(release) });
      const session = await h.adapter.start(request(h));
      const running = runSession(session);
      await h.provider.started;
      // Answered while the run still waits for its model.
      expect(await session.sendMessage("WRAP_UP_MARKER")).toBe(false);
      expect(aborts).toBe(disposition === "started" ? 1 : 0);
      writeFileSync(release, "go");
      await running;
    }
  });

  test("is not taken when the run is stopped before pi reads it", async () => {
    const h = setup([]);
    h.provider.enqueue({ text: "FIRST", before: new Promise<void>(() => undefined) });
    const session = await h.adapter.start(request(h));
    const running = runSession(session);
    await h.provider.started;
    const taken = session.sendMessage("WRAP_UP_MARKER");
    await session.stop();
    expect(await taken).toBe(false);
    await running;
  });
});
