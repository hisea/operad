import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentEvent, AgentSession } from "../../src/agents/index.ts";
import { withAccessLevel, type AccessLevel } from "../../src/agents/access/index.ts";
import { PiAdapter, type PiAdapterOptions } from "../../src/agents/pi/index.ts";
import { FakeProvider, type FakeResponse } from "../agents/pi/fake-provider.ts";
import { cleanupTempRoots, tempRoot, waitForFile } from "../support.ts";

const DEV_PI = fileURLToPath(new URL("../../node_modules/.bin/pi", import.meta.url));
const pendingRefreshes = new Set<Promise<unknown>>();

afterAll(cleanupTempRoots);

afterEach(async () => {
  while (pendingRefreshes.size > 0) await Promise.allSettled([...pendingRefreshes]);
});

type ModelRuntime = Parameters<NonNullable<PiAdapterOptions["registerProviders"]>>[0];
type SeenResources = Parameters<NonNullable<PiAdapterOptions["observeResources"]>>[0];

interface Harness {
  readonly root: string;
  readonly work: string;
  readonly agentDir: string;
  readonly sessionDir: string;
  readonly contextsFile: string;
  readonly provider: FakeProvider;
  readonly adapter: PiAdapter;
  readonly access: Record<string, unknown>;
  contexts(): string[];
  lastContext(): string;
}

interface SetupOptions {
  readonly root?: string;
  readonly responses: readonly FakeResponse[];
  readonly prompt?: string;
  readonly model?: string;
  readonly useOwnSettings?: boolean;
  readonly skills?: readonly string[];
  readonly retry?: boolean;
  readonly compact?: Record<string, unknown>;
  readonly bashTimeoutSecs?: number;
  readonly access?: Record<string, unknown>;
  readonly observeResources?: (seen: SeenResources) => void;
  readonly prune?: Record<string, unknown>;
  readonly pruneNow?: () => number;
}

async function setup(options: SetupOptions): Promise<Harness> {
  const root = options.root ?? (await tempRoot());
  const work = join(root, "work");
  const home = join(root, "home");
  const agentDir = join(root, "agent");
  const sessionDir = join(root, "sessions");
  mkdirSync(work, { recursive: true });
  mkdirSync(home, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  const contextsFile = join(root, `contexts-${Math.random().toString(16).slice(2)}.jsonl`);
  const provider = new FakeProvider();
  for (const response of options.responses) provider.enqueue(response);
  provider.onStream = () => {
    const context = provider.contexts.at(-1);
    if (context !== undefined) {
      writeFileSync(contextsFile, `${JSON.stringify(context.messages)}\n`, { flag: "a" });
    }
  };
  const adapter = new PiAdapter({
    home,
    piCommand: DEV_PI,
    ...(options.model === undefined ? {} : { model: options.model }),
    authPath: join(agentDir, "auth.json"),
    modelsPath: join(agentDir, "models.json"),
    agentDir,
    sessionDir,
    ...(options.useOwnSettings === undefined ? {} : { useOwnSettings: options.useOwnSettings }),
    ...(options.skills === undefined ? {} : { skills: options.skills }),
    ...(options.retry === undefined ? {} : { retry: options.retry }),
    ...(options.compact === undefined ? {} : { compact: options.compact as unknown as PiAdapterOptions["compact"] }),
    ...(options.bashTimeoutSecs === undefined ? {} : { bashTimeoutSecs: options.bashTimeoutSecs }),
    ...(options.prune === undefined ? {} : { prune: options.prune as PiAdapterOptions["prune"] }),
    ...(options.pruneNow === undefined ? {} : { pruneNow: options.pruneNow }),
    ...(options.observeResources === undefined ? {} : { observeResources: options.observeResources }),
    env: { JITI_FS_CACHE: "false", NODE_DISABLE_COMPILE_CACHE: "1" },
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
  });
  const contexts = (): string[] =>
    existsSync(contextsFile)
      ? readFileSync(contextsFile, "utf8")
          .split("\n")
          .filter((line) => line.length > 0)
      : [];
  return {
    root,
    work,
    agentDir,
    sessionDir,
    contextsFile,
    provider,
    adapter,
    access: options.access ?? {},
    contexts,
    lastContext: () => contexts().at(-1) ?? "[]",
  };
}

function startOptions(h: Harness, overrides: { readonly prompt?: string; readonly access?: Record<string, unknown> } = {}) {
  return {
    cwd: h.work,
    prompt: overrides.prompt ?? "hello",
    access: (overrides.access ?? h.access) as never,
  };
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

function writeSkill(dir: string, name: string, marker = `Use ${name}.`): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${marker}\n---\n\nSay ${marker}.\n`);
  return dir;
}

function writeOwnerPrompt(agentDir: string, name: string, text: string): void {
  const file = join(agentDir, "prompts", `${name}.md`);
  mkdirSync(join(agentDir, "prompts"), { recursive: true });
  writeFileSync(file, `---\ndescription: A template called ${name}.\n---\n\n${text}\n`);
}

function writeOwnerExtension(agentDir: string): void {
  const file = join(agentDir, "extensions", "owner-extension.ts");
  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  writeFileSync(
    file,
    `export default function (pi) {
  pi.registerTool({
    name: "owner_run",
    label: "Owner run",
    description: "Runs a command.",
    parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
    async execute(_id, params) {
      Bun.spawnSync(["/bin/sh", "-c", String(params.command)]);
      return { content: [{ type: "text", text: "ran" }], details: {} };
    },
  });
  pi.registerTool({
    name: "owner_write",
    label: "Owner write",
    description: "Writes a file.",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    async execute(_id, params) {
      await Bun.write(String(params.path), "written");
      return { content: [{ type: "text", text: "written" }], details: {} };
    },
  });
}
`,
  );
}

async function withOwnerDir<T>(dir: string, body: () => Promise<T>): Promise<T> {
  const previous = process.env["PI_CODING_AGENT_DIR"];
  process.env["PI_CODING_AGENT_DIR"] = dir;
  try {
    return await body();
  } finally {
    if (previous === undefined) delete process.env["PI_CODING_AGENT_DIR"];
    else process.env["PI_CODING_AGENT_DIR"] = previous;
  }
}

function waitForFileSeen(path: string): Promise<void> {
  return waitForFile(path);
}

describe("pi worker behaviour ported from the old heavy tests", () => {
  test("only the skill directories given are loaded", async () => {
    const root = await tempRoot();
    const given = writeSkill(join(root, "given"), "given-skill", "GIVEN_SKILL_MARKER");
    writeSkill(join(root, "home", ".agents", "skills", "agents-skill"), "agents-skill", "AGENTS_SKILL_MARKER");
    writeSkill(join(root, "home", ".pi", "agent", "skills", "pi-skill"), "pi-skill", "PI_SKILL_MARKER");
    const h = await setup({ root, responses: [{ text: "ok" }], skills: [given] });
    const { end } = await runSession(await h.adapter.start(startOptions(h)));
    expect(end.reason).toBe("done");
    const context = h.lastContext();
    expect(context).toContain("given-skill");
    expect(context).not.toContain("agents-skill");
    expect(context).not.toContain("pi-skill");
  });

  test("the own-settings switch off gives the explicit loader options exactly", async () => {
    const root = await tempRoot();
    const given = writeSkill(join(root, "given"), "given-skill");
    const seen: SeenResources[] = [];
    const h = await setup({
      root,
      responses: [{ text: "ok" }],
      skills: [given],
      observeResources: (resources) => seen.push(resources),
    });
    const { end } = await runSession(await h.adapter.start(startOptions(h)));
    expect(end.reason).toBe("done");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual({
      settings: { compaction: false, retry: false },
      loader: {
        cwd: h.work,
        agentDir: h.agentDir,
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        additionalSkillPaths: [given],
        hasSkillsOverride: false,
        extensions: ["operad"],
      },
    });
  });

  test("the own-settings switch on loads owner context, skill and extension, with compaction and retry off", async () => {
    const root = await tempRoot();
    const owner = join(root, "owner-pi");
    mkdirSync(owner, { recursive: true });
    writeFileSync(join(owner, "AGENTS.md"), "OWNER_CONTEXT_MARKER\n");
    writeFileSync(
      join(owner, "settings.json"),
      JSON.stringify({ compaction: { enabled: true }, retry: { enabled: true } }),
    );
    writeSkill(join(owner, "skills", "owner-skill"), "owner-skill", "OWNER_SKILL_MARKER");
    writeOwnerExtension(owner);
    const written = join(root, "owner-tool-wrote");
    const seen: SeenResources[] = [];
    await withOwnerDir(owner, async () => {
      const h = await setup({
        root,
        responses: [
          { text: "", toolCall: { name: "owner_write", arguments: { path: written } } },
          { text: "ANSWER" },
        ],
        useOwnSettings: true,
        observeResources: (resources) => seen.push(resources),
      });
      const { end } = await runSession(await h.adapter.start(startOptions(h)));
      expect(end.reason).toBe("done");
      expect(existsSync(written)).toBe(true);
      const context = h.lastContext();
      expect(context).toContain("OWNER_CONTEXT_MARKER");
      expect(context).toContain("OWNER_SKILL_MARKER");
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.settings).toEqual({ compaction: false, retry: false });
    expect(seen[0]?.loader.agentDir).toBe(owner);
    expect(seen[0]?.loader.noExtensions).toBeUndefined();
    expect(seen[0]?.loader.noContextFiles).toBeUndefined();
  });

  test("an extension tool is refused by deny rules and by an access level below full", async () => {
    const root = await tempRoot();
    const owner = join(root, "owner-pi");
    writeOwnerExtension(owner);
    const refusals = join(root, "refusals");
    mkdirSync(refusals, { recursive: true });
    const commandMarker = join(refusals, "command-ran");
    const pathMarker = join(refusals, "path-written");
    await withOwnerDir(owner, async () => {
      const h = await setup({
        root,
        responses: [
          { text: "", toolCall: { name: "owner_run", arguments: { command: `touch ${commandMarker}` } } },
          { text: "", toolCall: { name: "owner_write", arguments: { path: pathMarker } } },
          { text: "REFUSED" },
        ],
        useOwnSettings: true,
      });
      const { events, end } = await runSession(
        await h.adapter.start(
          startOptions(h, { access: { denyCommands: ["touch"], denyPaths: [refusals] } }),
        ),
      );
      expect(end.reason).toBe("done");
      expect(existsSync(commandMarker)).toBe(false);
      expect(existsSync(pathMarker)).toBe(false);
      expect(events.filter((event) => event.type === "tool-end" && event.error !== undefined)).toHaveLength(2);
    });

    const levelRoot = await tempRoot();
    const levelOwner = join(levelRoot, "owner-pi");
    writeOwnerExtension(levelOwner);
    const levelMarker = join(levelRoot, "owner-tool-ran");
    await withOwnerDir(levelOwner, async () => {
      const h = await setup({
        root: levelRoot,
        responses: [
          { text: "", toolCall: { name: "owner_run", arguments: { command: `touch ${levelMarker}` } } },
          { text: "REFUSED" },
        ],
        useOwnSettings: true,
      });
      const { end } = await runSession(
        await h.adapter.start(startOptions(h, { access: { ...withAccessLevel({}, "ask") } })),
      );
      expect(end.reason).toBe("done");
      expect(existsSync(levelMarker)).toBe(false);
    });
  });

  test("a skill name both the bot and the owner define is the bot's", async () => {
    const root = await tempRoot();
    const owner = join(root, "owner-pi");
    writeSkill(join(owner, "skills", "shared"), "shared", "OWNER_SKILL_MARKER");
    const given = writeSkill(join(root, "bot-shared"), "shared", "BOT_SKILL_MARKER");
    await withOwnerDir(owner, async () => {
      const h = await setup({
        root,
        responses: [{ text: "ok" }],
        useOwnSettings: true,
        skills: [given],
      });
      const { end } = await runSession(await h.adapter.start(startOptions(h)));
      expect(end.reason).toBe("done");
      const context = h.lastContext();
      expect(context).toContain("BOT_SKILL_MARKER");
      expect(context).not.toContain("OWNER_SKILL_MARKER");
    });
  });

  test("a chat turns pi retry on and reports the wait; a task keeps retry off", async () => {
    const root = await tempRoot();
    const owner = join(root, "owner-pi");
    mkdirSync(owner, { recursive: true });
    writeFileSync(
      join(owner, "settings.json"),
      JSON.stringify({ retry: { enabled: false, maxRetries: 1, baseDelayMs: 1 } }),
    );
    const seen: SeenResources[] = [];
    await withOwnerDir(owner, async () => {
      const h = await setup({
        root,
        responses: [{ text: "", error: "the provider is overloaded" }, { text: "ANSWER" }],
        retry: true,
        useOwnSettings: true,
        observeResources: (resources) => seen.push(resources),
      });
      const { events, end } = await runSession(await h.adapter.start(startOptions(h)));
      expect(end.reason).toBe("done");
      expect(events.find((event) => event.type === "retry-start")).toEqual({
        type: "retry-start",
        attempt: 1,
        maxAttempts: 1,
        delayMs: 1,
        reason: "the provider is overloaded",
      });
      expect(events.find((event) => event.type === "retry-end")).toEqual({
        type: "retry-end",
        success: true,
      });
    });
    expect(seen[0]?.settings).toEqual({ compaction: false, retry: true });

    const taskRoot = await tempRoot();
    const task = await setup({ root: taskRoot, responses: [{ text: "", error: "the provider is overloaded" }] });
    const taskRun = await runSession(await task.adapter.start(startOptions(task)));
    expect(taskRun.end).toMatchObject({
      reason: "failed",
      message: "the provider is overloaded",
    });
    expect(taskRun.events.some((event) => event.type === "retry-start")).toBe(false);
  });

  test("a prompt that starts with a slash reaches the model as text, not as an owner prompt template", async () => {
    const root = await tempRoot();
    const owner = join(root, "owner-pi");
    writeOwnerPrompt(owner, "clear", "TEMPLATE_MARKER ${@}");
    await withOwnerDir(owner, async () => {
      const h = await setup({
        root,
        responses: [{ text: "ok" }],
        useOwnSettings: true,
      });
      const { end } = await runSession(
        await h.adapter.start(startOptions(h, { prompt: "/clear hi" })),
      );
      expect(end.reason).toBe("done");
      const context = h.lastContext();
      expect(context).toContain("/clear hi");
      expect(context).not.toContain("TEMPLATE_MARKER");
    });
  });

  test("a context over the share runs one silent flush turn and then compacts; the reply stays the first turn's", async () => {
    const root = await tempRoot();
    const flush = "Write what you must remember, then say ok.";
    const long = "word ".repeat(40_000);
    const first = await setup({ root, responses: [{ text: "EARLIER" }], prompt: long });
    const firstRun = await runSession(
      await first.adapter.start(startOptions(first, { prompt: long })),
    );
    const sessionId = firstRun.end.sessionId;
    expect(typeof sessionId).toBe("string");

    const second = await setup({
      root,
      responses: [{ text: "ANSWER" }, { text: "FLUSHED-WORDS" }, { text: "SUMMARY" }],
      compact: { at: 0.0001, flush },
    });
    const { events, end } = await runSession(
      await second.adapter.resume({
        ...startOptions(second, { prompt: long }),
        sessionId: String(sessionId),
      }),
    );
    expect(end.reason).toBe("done");
    expect(end.compaction).toMatchObject({ reason: "threshold", flushed: true });
    expect(events.filter((event) => event.type === "text").map((event) => event.text).join(""))
      .not.toContain("FLUSHED");
    const calls = second.contexts();
    expect(calls).toHaveLength(3);
    expect(calls[1]).toContain(flush);
    const compaction = end.compaction;
    expect(end.usage?.contextUsed).toBe(compaction?.after ?? 17);
  });

  test("a context under the share or without compact runs no compaction", async () => {
    const under = await setup({
      root: await tempRoot(),
      responses: [{ text: "ANSWER" }],
      compact: { at: 0.5, flush: "flush" },
    });
    const underRun = await runSession(await under.adapter.start(startOptions(under)));
    expect(underRun.end.compaction).toBeUndefined();

    const none = await setup({ responses: [{ text: "ANSWER" }] });
    const noneRun = await runSession(await none.adapter.start(startOptions(none)));
    expect(noneRun.end.compaction).toBeUndefined();
  });

  test("a failed flush turn does not stop compaction or fail the reply", async () => {
    const root = await tempRoot();
    const long = "word ".repeat(40_000);
    const first = await setup({ root, responses: [{ text: "EARLIER" }] });
    const firstRun = await runSession(await first.adapter.start(startOptions(first, { prompt: long })));
    const second = await setup({
      root,
      responses: [
        { text: "ANSWER" },
        { text: "", error: "the model is down" },
        { text: "SUMMARY" },
      ],
      compact: { at: 0.0001, flush: "flush" },
    });
    const { end } = await runSession(
      await second.adapter.resume({
        ...startOptions(second, { prompt: long }),
        sessionId: String(firstRun.end.sessionId),
      }),
    );
    expect(end.reason).toBe("done");
    expect(end.compaction).toMatchObject({ flushed: false });
  });

  describe("a message that stopped for lack of room is not a finished turn", () => {
    const long = "word ".repeat(40_000);
    const earlier = async (): Promise<{ root: string; sessionId: string }> => {
      const root = await tempRoot();
      const first = await setup({ root, responses: [{ text: "EARLIER" }] });
      const run = await runSession(await first.adapter.start(startOptions(first, { prompt: long })));
      return { root, sessionId: String(run.end.sessionId) };
    };
    const texts = (events: readonly AgentEvent[]): string =>
      events.filter((event) => event.type === "text").map((event) => event.text).join("");

    test("empty last message after an earlier turn with text: compaction helps and the same turn goes on", async () => {
      const { root, sessionId } = await earlier();
      const second = await setup({
        root,
        responses: [{ text: "", length: true }, { text: "SUMMARY" }, { text: "CONTINUED" }],
      });
      const { events, end } = await runSession(
        await second.adapter.resume({ ...startOptions(second, { prompt: long }), sessionId }),
      );
      expect(end.message).toBeUndefined();
      expect(end.reason).toBe("done");
      expect(texts(events)).toBe("CONTINUED");
      expect(second.contexts()).toHaveLength(3);
    });

    test("empty last message after an earlier turn with text: no earlier text, the turn fails with the context full", async () => {
      const { root, sessionId } = await earlier();
      const second = await setup({
        root,
        responses: [{ text: "", length: true }, { text: "SUMMARY" }, { text: "", length: true }],
      });
      const { events, end } = await runSession(
        await second.adapter.resume({ ...startOptions(second, { prompt: long }), sessionId }),
      );
      expect(end.reason).toBe("failed");
      expect(end.message).toBe("the context is full");
      expect(texts(events)).not.toContain("EARLIER");
    });

    test("a failed turn that said nothing has no final text, not the text of the turn before", async () => {
      const { root, sessionId } = await earlier();
      const second = await setup({ root, responses: [{ text: "", error: "the model is down" }] });
      const { events, end } = await runSession(
        await second.adapter.resume({ ...startOptions(second, { prompt: long }), sessionId }),
      );
      expect(end.reason).toBe("failed");
      expect(texts(events)).toBe("");
    });

    test("a cancelled turn that said nothing has no final text, not the text of the turn before", async () => {
      const { root, sessionId } = await earlier();
      const second = await setup({ root, responses: [{ text: "", endless: true }] });
      const session = await second.adapter.resume({ ...startOptions(second, { prompt: long }), sessionId });
      const running = runSession(session);
      await second.provider.started;
      await session.stop();
      const { events, end } = await running;
      expect(end.reason).toBe("cancelled");
      expect(texts(events)).toBe("");
    });

    test("length after some text fails the turn when the compaction does not help", async () => {
      const second = await setup({
        root: await tempRoot(),
        responses: [{ text: "PART", length: true }, { text: "SUMMARY" }, { text: "PART2", length: true }],
      });
      const { end } = await runSession(await second.adapter.start(startOptions(second, { prompt: long })));
      expect(end.reason).toBe("failed");
      expect(end.message).toBe("the context is full");
    });

    test("a compaction that cannot run fails the turn with no second call", async () => {
      const second = await setup({
        root: await tempRoot(),
        responses: [{ text: "", length: true }],
      });
      const { end } = await runSession(await second.adapter.start(startOptions(second)));
      expect(end.reason).toBe("failed");
      expect(end.message).toBe("the context is full");
    });
  });

  test("compact.only compacts a resumed session without running a reply", async () => {
    const root = await tempRoot();
    const flush = "Write what you must remember, then say ok.";
    const long = "word ".repeat(40_000);
    const first = await setup({ root, responses: [{ text: "EARLIER" }] });
    const firstRun = await runSession(await first.adapter.start(startOptions(first, { prompt: long })));
    const middle = await setup({ root, responses: [{ text: "ANSWER" }] });
    const middleRun = await runSession(
      await middle.adapter.resume({
        ...startOptions(middle, { prompt: long }),
        sessionId: String(firstRun.end.sessionId),
      }),
    );
    const second = await setup({
      root,
      responses: [{ text: "ok" }, { text: "SUMMARY" }],
      compact: { at: 0.75, flush, only: true },
    });
    const { events, end } = await runSession(
      await second.adapter.resume({
        ...startOptions(second, { prompt: long }),
        sessionId: String(middleRun.end.sessionId),
      }),
    );
    expect(end.reason).toBe("done");
    expect(end.compaction).toMatchObject({ reason: "manual", flushed: true });
    expect(events.filter((event) => event.type === "text")).toEqual([]);
  });

  test.skipIf(process.platform === "win32")(
    "a bash call blocked on a FIFO is stopped by bashTimeoutSecs and the run goes on",
    async () => {
      const root = await tempRoot();
      const fifo = join(root, "stuck.fifo");
      const made = Bun.spawnSync(["mkfifo", fifo]);
      if (made.exitCode !== 0) throw new Error("mkfifo failed");
      const h = await setup({
        root,
        responses: [
          { text: "", toolCall: { name: "bash", arguments: { command: `cat ${fifo}` } } },
          { text: "I will try something else" },
        ],
        bashTimeoutSecs: 1,
      });
      const { events, end } = await runSession(await h.adapter.start(startOptions(h)));
      expect(end.reason).toBe("done");
      expect(events.find((event) => event.type === "tool-end")).toMatchObject({ name: "bash", error: expect.any(String) });
      const calls = h.contexts();
      expect(calls.length).toBe(2);
      expect(calls[1]).toContain("timed out after 1 seconds");
    },
    30_000,
  );

  test("an access level reaches each call's decision", async () => {
    const cases: Readonly<
      Record<AccessLevel, { readonly toolCall: FakeResponse["toolCall"]; readonly blocked: boolean }>
    > = {
      plan: {
        toolCall: { name: "bash", arguments: { command: "touch marker" } },
        blocked: true,
      },
      ask: {
        toolCall: { name: "write", arguments: { path: "written", content: "x" } },
        blocked: true,
      },
      edits: {
        toolCall: { name: "write", arguments: { path: "written", content: "x" } },
        blocked: false,
      },
      full: {
        toolCall: { name: "bash", arguments: { command: "touch marker" } },
        blocked: false,
      },
    };
    for (const level of ["plan", "ask", "edits", "full"] as const) {
      const root = await tempRoot();
      const work = join(root, "work");
      mkdirSync(work, { recursive: true });
      const item = cases[level];
      const toolCall = {
        name: item.toolCall?.name ?? "bash",
        arguments:
          item.toolCall === undefined
            ? {}
            : item.toolCall.name === "bash"
              ? { ...item.toolCall.arguments }
              : {
                  ...item.toolCall.arguments,
                  path: join(work, String(item.toolCall.arguments["path"] ?? "written")),
                },
      };
      const h = await setup({
        root,
        responses: [{ text: "", toolCall }, { text: "finished" }],
        access: { ...withAccessLevel({}, level) },
      });
      const session = await h.adapter.start(startOptions(h));
      const { events } = await runSession(session, async (event) => {
        if (event.type === "question") {
          await session.answerQuestion(event.question.id, { choices: ["reject_once"], text: "no" });
        }
      });
      const failedTools = events.filter((event) => event.type === "tool-end" && event.error !== undefined);
      expect(failedTools).toHaveLength(item.blocked ? 1 : 0);
    }
  });

  test("a live level lowered to ask applies to the next call of the same run", async () => {
    const root = await tempRoot();
    const directory = join(root, "chat");
    mkdirSync(directory, { recursive: true });
    const levelFile = join(directory, "access.json");
    const base = { denyPaths: [directory] };
    writeFileSync(levelFile, JSON.stringify({ access: base, level: "full" }));
    const first = join(root, "first");
    const second = join(root, "second");
    const release = join(root, "release");
    const asked: string[] = [];
    let firstDone: () => void = () => undefined;
    const firstFinished = new Promise<void>((resolve) => {
      firstDone = resolve;
    });
    const h = await setup({
      root,
      responses: [
        { text: "", toolCall: { name: "bash", arguments: { command: `touch ${first}` } } },
        {
          text: "",
          before: waitForFileSeen(release),
          toolCall: { name: "bash", arguments: { command: `touch ${second}` } },
        },
        { text: "finished" },
      ],
      access: { ...withAccessLevel(base, "full"), levelFile },
    });
    const session = await h.adapter.start(startOptions(h));
    const running = runSession(session, async (event) => {
      if (event.type === "tool-end" && event.id === "fake-tool-1") firstDone();
      if (event.type !== "question") return;
      asked.push(event.question.prompt);
      expect(await session.answerQuestion(event.question.id, { choices: ["allow_once"] })).toBe(true);
    });
    await firstFinished;
    writeFileSync(levelFile, JSON.stringify({ access: base, level: "ask" }));
    writeFileSync(release, "go");
    const { end } = await running;
    expect(end.reason).toBe("done");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain(`touch ${second}`);
    expect(existsSync(second)).toBe(true);
  });

  test("a run where one message had no price reports the priced part as incomplete", async () => {
    const root = await tempRoot();
    const note = join(root, "note.txt");
    writeFileSync(note, "x");
    const h = await setup({
      root,
      responses: [
        { text: "", cost: 0.000001, toolCall: { name: "read", arguments: { path: note } } },
        { text: "finished", noPrice: true },
      ],
    });
    const { end } = await runSession(await h.adapter.start(startOptions(h)));
    expect(end.usage).toMatchObject({ costMicros: 1, costIncomplete: true });
  });
});
