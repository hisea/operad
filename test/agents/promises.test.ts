/**
 * What every agent operad serves promises alike, whatever way it is reached:
 * one table of cases over all of them, each with the stand-in its own tests
 * use. What one agent does beyond this is tested beside its adapter.
 */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AgyAdapter } from "../../src/agents/agy/index.ts";
import { ClaudeAdapter } from "../../src/agents/claude/index.ts";
import { CodexAdapter } from "../../src/agents/codex/index.ts";
import { GrokAdapter } from "../../src/agents/grok/index.ts";
import type { AccessProfile, AgentAdapter, AgentEvent, AgentSession } from "../../src/agents/index.ts";
import { PiAdapter, type PiAdapterOptions } from "../../src/agents/pi/index.ts";
import { RadianAdapter } from "../../src/agents/radian/index.ts";
import { waitForChange } from "../../src/platform/index.ts";
import type { WorkerProcessProgram } from "../../src/agents/worker/process-session.ts";
import { assistant, fakeSpawn, result, streamBlock, systemInit, type FakeStep } from "./claude/fake-claude.ts";
import { FakeProvider } from "./pi/fake-provider.ts";
import { fakeRadian } from "./radian/support.ts";
import { cleanStandInRoots, methodsIn, paramsIn, recordedIn, standInRoot } from "./stand-in-root.ts";
import { cleanupTempRoots, runSession, setEnv, waitForGone, waitForPid, waitForRelease } from "./support.ts";

/**
 * What the stand-in does with its prompt: it answers; it works until it is
 * stopped; it asks whether a call may run; it refuses the message it is sent,
 * and answers once it is released; it works in a process a test may kill; it
 * says one block, calls a tool and says another; or its connection fails.
 */
type Play = "answers" | "hangs" | "asks" | "refuses" | "killable" | "blocks" | "offline";

const NETWORK_ERROR = "ECONNRESET: The socket connection was closed unexpectedly";

interface Opened {
  readonly adapter: AgentAdapter;
  /** The access under which the call of the play `asks` is asked about. */
  readonly asks: AccessProfile;
  /** Resolves once the prompt is being worked on. */
  running(): Promise<unknown>;
  /** The session the stand-in was last told to go on in. */
  resumed(): string | undefined;
  /** Whether the agent was asked to stop its turn; undefined for an agent whose program is only ended. */
  askedToStop(): boolean | undefined;
  /** The model named wherever the agent was told one. */
  models(): readonly unknown[];
  /** The requests the agent was sent, by method; none for one that is not asked by method. */
  asked(): readonly unknown[];
  /** How much reached the agent: nothing when it was never started. */
  heard(): number;
}

afterAll(cleanupTempRoots);
afterEach(cleanStandInRoots);

function program(path: string): readonly [string, string] {
  return [process.execPath, fileURLToPath(new URL(path, import.meta.url))];
}

function paramsOf(root: string, method: string): Record<string, unknown> | undefined {
  return paramsIn(root, method).at(-1);
}

function told(root: string, method: string): boolean {
  return methodsIn(root).includes(method);
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** Tells a stand-in program its play and its files, by the environment it reads. */
function fakeEnv(agent: string, root: string, mode: string): void {
  setEnv(`FAKE_${agent}_MODE`, mode);
  setEnv(`FAKE_${agent}_RECORD`, join(root, "record"));
  setEnv(`FAKE_${agent}_MARKER`, join(root, "marker"));
  setEnv(`FAKE_${agent}_RELEASE`, join(root, "release"));
}

/** The worker program of claude and of pi that works until it is killed. */
function hangingWorker(root: string): WorkerProcessProgram {
  const [command, path] = program("../fixtures/agent-worker-fake.ts");
  return { command, args: [path, "hang", join(root, "marker")] };
}

function openAcp(
  agent: "AGY" | "GROK",
  play: Play,
  root: string,
  adapter: AgentAdapter,
  asks: { readonly mode: string; readonly access: AccessProfile },
): Opened {
  const modes: Record<Play, string> = {
    answers: "done",
    hangs: "cancel",
    asks: asks.mode,
    refuses: "gated",
    killable: "cancel",
    blocks: "text-blocks",
    offline: "network-error",
  };
  fakeEnv(agent, root, modes[play]);
  return {
    adapter,
    asks: asks.access,
    running: () => waitForPid(join(root, "marker")),
    resumed: () => textOf(paramsOf(root, "session/load")?.["sessionId"]),
    askedToStop: () => told(root, "session/cancel"),
    models: () =>
      paramsIn(root, "session/set_config_option").flatMap((params) =>
        params["configId"] === "model" && params["sessionId"] === `fake-${agent.toLowerCase()}-session` ? [params["value"]] : [],
      ),
    asked: () => methodsIn(root),
    heard: () => recordedIn(root).length,
  };
}

function openGrok(play: Play, root: string): Opened {
  const adapter = new GrokAdapter({ command: program("./grok/fake-grok-acp-server.ts") });
  return openAcp("GROK", play, root, adapter, { mode: "mcp-permission", access: { allowMcp: [] } });
}

function openAgy(play: Play, root: string): Opened {
  const adapter = new AgyAdapter({
    command: program("./agy/fake-agy-acp-server.ts"),
    geminiDir: join(root, "gemini-home"),
  });
  return openAcp("AGY", play, root, adapter, { mode: "permission", access: { askCommands: ["make test"] } });
}

async function openRadian(play: Play, root: string): Promise<Opened> {
  const modes: Record<Play, string> = {
    answers: "done",
    hangs: "cancel",
    asks: "permission",
    refuses: "gated",
    killable: "cancel",
    blocks: "text-blocks",
    offline: "network-error",
  };
  setEnv("PATH", `${await fakeRadian(root)}${delimiter}${process.env.PATH ?? ""}`);
  setEnv("FAKE_RADIAN_STEER_TAKEN", "false");
  fakeEnv("RADIAN", root, modes[play]);
  return {
    adapter: new RadianAdapter({}),
    asks: { askCommands: ["make test"] },
    running: () => waitForPid(join(root, "marker")),
    resumed: () => textOf(recordedIn(root)[0]?.["loadedSession"]),
    askedToStop: () => recordedIn(root)[0]?.["cancelled"] === true,
    models: () => {
      const argv = (recordedIn(root)[0]?.["argv"] ?? []) as string[];
      return argv.flatMap((word, at) => (argv[at - 1] === "--model" ? [word] : word.startsWith("--model=") ? [word] : []));
    },
    asked: () => (recordedIn(root)[0]?.["methods"] ?? []) as string[],
    heard: () => recordedIn(root).length,
  };
}

function openCodex(play: Play, root: string): Opened {
  const modes: Record<Play, string> = {
    answers: "done",
    hangs: "cancel",
    asks: "permission",
    refuses: "steer",
    killable: "cancel",
    blocks: "text-blocks",
    offline: "done",
  };
  fakeEnv("CODEX", root, modes[play]);
  setEnv("FAKE_CODEX_STEER_ERROR", "no turn to steer");
  if (play === "offline") setEnv("FAKE_CODEX_TURN_START_ERROR", NETWORK_ERROR);
  return {
    adapter: new CodexAdapter({ command: program("./codex/fake-codex-app-server.ts") }),
    asks: { askCommands: ["rm -rf"] },
    running: () => waitForPid(join(root, "marker")),
    resumed: () => textOf(paramsOf(root, "thread/resume")?.["threadId"]),
    askedToStop: () => told(root, "turn/interrupt"),
    models: () => ["thread/start", "turn/start"].map((method) => paramsOf(root, method)?.["model"]),
    asked: () => methodsIn(root),
    heard: () => recordedIn(root).length,
  };
}

/** The arguments claude was last started with. */
function spawnedArgs(root: string): readonly string[] {
  const spawn = recordedIn(root).findLast((line) => "spawn" in line)?.["spawn"] as { args: string[] } | undefined;
  return spawn?.args ?? [];
}

function openClaude(play: Play, root: string): Opened {
  const call = { toolName: "Bash", toolUseId: "tool-1", input: { command: "make test" } };
  const answer: readonly FakeStep[] = [{ say: assistant("m1", "the answer") }, { say: result() }];
  const steps: Record<Play, readonly FakeStep[]> = {
    answers: answer,
    hangs: [{ hang: true }],
    asks: [{ ask: call }, ...answer],
    refuses: [{ wait: join(root, "release") }, ...answer],
    killable: [],
    blocks: [
      ...streamBlock("text", "First block."),
      { say: assistant("m1", "First block.") },
      { hook: "PreToolUse", toolName: "Bash", toolUseId: "tool-1", input: { command: "ls" } },
      { hook: "PostToolUse", toolName: "Bash", toolUseId: "tool-1", output: "ok" },
      ...streamBlock("text", "Second block."),
      { say: assistant("m2", "Second block.") },
      { say: result() },
    ],
    offline: [{ say: result({ is_error: true, result: NETWORK_ERROR }) }],
  };
  const spawned = fakeSpawn(
    { steps: [{ say: systemInit() }, ...steps[play]], message: "cancel" },
    join(root, "record"),
    () => undefined,
  );
  return {
    adapter: new ClaudeAdapter({
      env: { ...process.env },
      ...(play === "killable" ? { workerProgram: hangingWorker(root) } : { spawnClaudeCodeProcess: spawned }),
    }),
    asks: { askCommands: ["make test"] },
    running: async () => {
      if (play === "killable") return await waitForPid(join(root, "marker"));
      // The prompt is the last thing claude is given before it works.
      while (!recordedIn(root).some((line) => "user" in line)) await waitForChange(root, "record", 100);
    },
    resumed: () => spawnedArgs(root).find((arg) => arg.startsWith("--resume="))?.slice("--resume=".length),
    askedToStop: () => undefined,
    models: () => {
      const args = spawnedArgs(root);
      return args.flatMap((arg, at) => (args[at - 1] === "--model" ? [arg] : arg.startsWith("--model=") ? [arg.slice("--model=".length)] : []));
    },
    asked: () => [],
    heard: () => recordedIn(root).length,
  };
}

/** pi's own library, with a `prompt` that refuses to steer. */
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

async function openPi(play: Play, root: string): Promise<Opened> {
  const provider = new FakeProvider("fake", "fake-model", ["task-model"]);
  const agentDir = join(root, "agent");
  if (play === "hangs") provider.enqueue({ text: "never", before: new Promise<void>(() => undefined) });
  if (play === "refuses") provider.enqueue({ text: "the answer", before: waitForRelease(join(root, "release")) });
  if (play === "asks") provider.enqueue({ text: "", toolCall: { name: "bash", arguments: { command: "echo asked" } } });
  if (play === "offline") provider.enqueue({ text: "", error: NETWORK_ERROR });
  if (play === "blocks") {
    const note = join(root, "note.txt");
    writeFileSync(note, "x\n");
    provider.enqueue({ text: "First block.", toolCall: { name: "read", arguments: { path: note } } });
    provider.enqueue({ text: "Second block." });
  }
  provider.enqueue({ text: "FIRST_ANSWER" });
  provider.enqueue({ text: "the next answer" });
  let given = "";
  // Read as pi asks: pi adds the answer to the same list afterwards.
  provider.onStream = () => {
    given = JSON.stringify(provider.contexts.at(-1)?.messages ?? []);
  };
  const adapter = new PiAdapter({
    home: join(root, "home"),
    piCommand: fileURLToPath(new URL("../../node_modules/.bin/pi", import.meta.url)),
    model: "fake/fake-model",
    authPath: join(agentDir, "auth.json"),
    modelsPath: join(agentDir, "models.json"),
    agentDir,
    sessionDir: join(root, "sessions"),
    ...(play === "refuses" ? { pi: await refusingPi() } : {}),
    ...(play === "killable"
      ? { workerProgram: hangingWorker(root) }
      : { registerProviders: (runtime) => provider.register(runtime) }),
  });
  return {
    adapter,
    asks: { askCommands: ["echo asked"] },
    running: () => (play === "killable" ? waitForPid(join(root, "marker")) : provider.started),
    // pi names no session to its model; the first answer among what it gives shows which one it is in.
    resumed: () => (given.includes("FIRST_ANSWER") ? "seen" : undefined),
    askedToStop: () => undefined,
    models: () => provider.modelIds.slice(-1),
    asked: () => [],
    heard: () => provider.contexts.length,
  };
}

interface Served {
  readonly name: string;
  readonly open: (play: Play, root: string) => Opened | Promise<Opened>;
  /** What `resumed` says of the session `sessionId`; the session itself when unset. */
  readonly resumedAs?: string;
  /** A task's model as this agent is given it, and each place it is then named. */
  readonly model: string;
  readonly named: number;
}

const SERVED: readonly Served[] = [
  { name: "claude", open: openClaude, model: "task-model", named: 1 },
  { name: "codex", open: openCodex, model: "task-model", named: 2 },
  { name: "grok", open: openGrok, model: "task-model", named: 1 },
  { name: "agy", open: openAgy, model: "task-model", named: 1 },
  { name: "radian", open: openRadian, model: "task-model", named: 1 },
  { name: "pi", open: openPi, model: "fake/task-model", named: 1, resumedAs: "seen" },
];

interface Case extends Opened {
  readonly root: string;
  start(access?: AccessProfile): Promise<AgentSession>;
}

async function open(served: Served, play: Play): Promise<Case> {
  const root = await standInRoot();
  const opened = await served.open(play, root);
  return {
    ...opened,
    root,
    start: (access = {}) => opened.adapter.start({ cwd: root, prompt: "hello", access }),
  };
}

function ends(events: readonly AgentEvent[]): readonly AgentEvent[] {
  return events.filter((event) => event.type === "end");
}

describe.each([...SERVED])("$name", (served) => {
  test("starts: the prompt is answered with text, and the run ends done in a session", async () => {
    const run = await open(served, "answers");
    const { events, end } = await runSession(await run.start());
    expect(events.some((event) => event.type === "text" && event.text.length > 0)).toBe(true);
    expect(end.reason).toBe("done");
    expect(end.sessionId).toBeString();
  });

  test("ends once: the end is the last event, a stop after it adds none and a message after it is not taken", async () => {
    const run = await open(served, "answers");
    const session = await run.start();
    const { events } = await runSession(session);
    await session.stop();
    expect(await session.sendMessage("too late")).toBe(false);
    expect(ends(events)).toHaveLength(1);
    expect(events.at(-1)?.type).toBe("end");
    for await (const event of session.events) throw new Error(`an event after the end: ${event.type}`);
  });

  test("stop twice: the run ends cancelled once, and a later message is not taken", async () => {
    const run = await open(served, "hangs");
    const session = await run.start();
    const running = runSession(session);
    const pid = await run.running();
    await Promise.all([session.stop(), session.stop()]);
    await session.stop();
    const { events, end } = await running;
    expect(end.reason).toBe("cancelled");
    expect(ends(events)).toHaveLength(1);
    expect(run.askedToStop()).not.toBe(false);
    expect(await session.sendMessage("too late")).toBe(false);
    if (typeof pid === "number") await waitForGone(pid);
  });

  test("resumes: the agent is told the session to go on in, and the run ends in it", async () => {
    const run = await open(served, "answers");
    const first = await runSession(await run.start());
    const sessionId = String(first.end.sessionId);
    expect(run.resumed()).toBeUndefined();
    // Only what the second run records is left.
    rmSync(join(run.root, "record"), { force: true });
    const { end } = await runSession(
      await run.adapter.resume({ cwd: run.root, prompt: "go on", access: {}, sessionId }),
    );
    expect(end).toMatchObject({ reason: "done", sessionId });
    expect(run.resumed()).toBe(served.resumedAs ?? sessionId);
    expect(run.asked()).not.toContain("session/new");
    expect(run.asked()).not.toContain("thread/start");
  });

  test("two text blocks with a tool call between them are paragraphs, and streamed pieces of one block join", async () => {
    const run = await open(served, "blocks");
    const { events } = await runSession(await run.start());
    expect(events.some((event) => event.type === "tool-start")).toBe(true);
    expect(events.flatMap((event) => (event.type === "text" ? [event.text] : [])).join("")).toBe(
      "First block.\n\nSecond block.",
    );
  });

  test("a task's model is the one the agent is told, over the adapter's own", async () => {
    const run = await open(served, "answers");
    const request = { cwd: run.root, prompt: "hello", access: {}, model: served.model };
    const { end } = await runSession(await run.adapter.start(request));
    expect(end.reason).toBe("done");
    expect(run.models()).toEqual(Array<string>(served.named).fill(served.model));
  });

  test("a passing network error ends the run failed and retryable", async () => {
    const run = await open(served, "offline");
    const { end } = await runSession(await run.start());
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("ECONNRESET");
    expect(end.retryable).toBe(true);
  });

  test("a server named operad is refused in map and list form, and the agent is not started", async () => {
    const run = await open(served, "answers");
    const refused = { type: "end", reason: "failed", message: 'the MCP server name "operad" is reserved' } as const;
    const request = { cwd: run.root, prompt: "hello", access: {} };
    const inMap = { operad: { command: "/bin/operad", args: [] } };
    expect((await runSession(await run.adapter.start({ ...request, mcpServers: inMap }))).end).toMatchObject(refused);
    const inList = [{ name: "operad", command: "/bin/operad", args: [] }];
    const resumed = await run.adapter.resume({ ...request, mcpServers: inList, sessionId: "session-7" });
    expect((await runSession(resumed)).end).toMatchObject({ ...refused, sessionId: "session-7" });
    expect(run.heard()).toBe(0);
  });

  test("an invalid access profile is refused before the agent starts", async () => {
    const run = await open(served, "answers");
    const session = await run.start({ denyPaths: ["/etc"], level: "x" } as unknown as AccessProfile);
    const { end } = await runSession(session);
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("access.level");
    expect(run.heard()).toBe(0);
  });

  test("a message not taken: it is said while the run goes on, and the run ends done", async () => {
    const run = await open(served, "refuses");
    const session = await run.start();
    let ended = false;
    const running = runSession(session, (event) => {
      if (event.type === "end") ended = true;
    });
    await run.running();
    expect(await session.sendMessage("do not commit yet")).toBe(false);
    expect(ended).toBe(false);
    writeFileSync(join(run.root, "release"), "go");
    expect((await running).end.reason).toBe("done");
  });

  test("a question answered after its end: the answer is not taken", async () => {
    const run = await open(served, "asks");
    const session = await run.start(run.asks);
    let asked = "";
    let stopping: Promise<void> | undefined;
    const { events, end } = await runSession(session, async (event) => {
      if (event.type === "question") {
        asked = event.question.id;
        stopping = session.stop();
      }
      if (event.type === "question-end") {
        expect(await session.answerQuestion(asked, { choices: ["allow_once"] })).toBe(false);
      }
    });
    await stopping;
    expect(events.filter((event) => event.type === "question-end")).toEqual([{ type: "question-end", id: asked }]);
    expect(end.reason).toBe("cancelled");
    expect(await session.answerQuestion(asked, { choices: ["allow_once"] })).toBe(false);
  });

  test("the process killed: the run ends failed, once, and says so", async () => {
    const run = await open(served, "killable");
    const session = await run.start();
    const running = runSession(session);
    const pid = Number(await run.running());
    process.kill(pid, "SIGKILL");
    const { events, end } = await running;
    expect(end.reason).toBe("failed");
    expect(end.message).toMatch(/ended without a result|was killed by SIGKILL/);
    expect(ends(events)).toHaveLength(1);
    await waitForGone(pid);
  });
});

// The agents that answer a load themselves, so they can answer with another session.
describe.each([
  { name: "codex", open: openCodex, answersWith: "FAKE_CODEX_RESUME_THREAD", asked: ["initialize", "initialized", "thread/resume"] },
  { name: "grok", open: openGrok, answersWith: "FAKE_GROK_LOAD_SESSION", asked: ["initialize", "session/load"] },
  { name: "agy", open: openAgy, answersWith: "FAKE_AGY_LOAD_SESSION", asked: ["initialize", "session/load"] },
  { name: "radian", open: openRadian, answersWith: "FAKE_RADIAN_LOAD_SESSION", asked: ["initialize", "session/load"] },
])("$name", ({ name, open: opener, answersWith, asked }) => {
  test("a resume answered with another session fails before the model or the prompt is sent", async () => {
    const root = await standInRoot();
    const run = await opener("answers", root);
    setEnv(answersWith, "fresh-session");
    const request = { cwd: root, prompt: "go on", access: {}, model: "task-model", sessionId: "session-7" };
    const { end } = await runSession(await run.adapter.resume(request));
    expect(end).toMatchObject({
      reason: "failed",
      sessionId: "session-7",
      message: `${name} did not continue the session session-7; it answered with fresh-session`,
    });
    expect(run.asked()).toEqual(asked);
  });
});
