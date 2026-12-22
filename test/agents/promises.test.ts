/**
 * What every agent operad serves promises alike, whatever way it is reached:
 * one table of cases over all of them, each with the stand-in its own tests
 * use. What one agent does beyond this is tested beside its adapter.
 */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
import { SESSION, assistant, fakeSpawn, result, systemInit, type FakeStep } from "./claude/fake-claude.ts";
import { FakeProvider } from "./pi/fake-provider.ts";
import { fakeRadian } from "./radian/support.ts";
import {
  cleanupTempRoots,
  endEnvCarriers,
  runSession,
  tempRoot,
  waitForGone,
  waitForPid,
  waitForRelease,
} from "./support.ts";

/**
 * What the stand-in does with its prompt: it answers; it works until it is
 * stopped; it asks whether a call may run; it refuses the message it is sent,
 * and answers once it is released; or it works in a process a test may kill.
 */
type Play = "answers" | "hangs" | "asks" | "refuses" | "killable";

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
}

const restores: Array<() => void> = [];
const roots: string[] = [];

afterAll(cleanupTempRoots);
afterEach(async () => {
  for (const root of roots.splice(0)) await endEnvCarriers("OPERAD_TEST_ROOT", root);
  while (restores.length > 0) restores.pop()?.();
});

function setEnv(name: string, value: string): void {
  const previous = process.env[name];
  process.env[name] = value;
  restores.push(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
}

function program(path: string): readonly [string, string] {
  return [process.execPath, fileURLToPath(new URL(path, import.meta.url))];
}

/** The lines a stand-in recorded, one JSON value each. */
function recorded(root: string): readonly Record<string, unknown>[] {
  const path = join(root, "record");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** The parameters of the last request `method` a stand-in was sent. */
function paramsOf(root: string, method: string): Record<string, unknown> | undefined {
  return recorded(root).findLast((line) => line["method"] === method)?.["params"] as Record<string, unknown> | undefined;
}

function told(root: string, method: string): boolean {
  return recorded(root).some((line) => line["method"] === method);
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
  };
  fakeEnv(agent, root, modes[play]);
  return {
    adapter,
    asks: asks.access,
    running: () => waitForPid(join(root, "marker")),
    resumed: () => textOf(paramsOf(root, "session/load")?.["sessionId"]),
    askedToStop: () => told(root, "session/cancel"),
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
  };
  setEnv("PATH", `${await fakeRadian(root)}${delimiter}${process.env.PATH ?? ""}`);
  setEnv("FAKE_RADIAN_STEER_TAKEN", "false");
  fakeEnv("RADIAN", root, modes[play]);
  return {
    adapter: new RadianAdapter({}),
    asks: { askCommands: ["make test"] },
    running: () => waitForPid(join(root, "marker")),
    resumed: () => textOf(recorded(root)[0]?.["loadedSession"]),
    askedToStop: () => recorded(root)[0]?.["cancelled"] === true,
  };
}

function openCodex(play: Play, root: string): Opened {
  const modes: Record<Play, string> = {
    answers: "done",
    hangs: "cancel",
    asks: "permission",
    refuses: "steer",
    killable: "cancel",
  };
  fakeEnv("CODEX", root, modes[play]);
  setEnv("FAKE_CODEX_STEER_ERROR", "no turn to steer");
  return {
    adapter: new CodexAdapter({ command: program("./codex/fake-codex-app-server.ts") }),
    asks: { askCommands: ["rm -rf"] },
    running: () => waitForPid(join(root, "marker")),
    resumed: () => textOf(paramsOf(root, "thread/resume")?.["threadId"]),
    askedToStop: () => told(root, "turn/interrupt"),
  };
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
      while (!recorded(root).some((line) => "user" in line)) await waitForChange(root, "record", 100);
    },
    resumed: () => {
      const spawn = recorded(root).findLast((line) => "spawn" in line)?.["spawn"] as { args: string[] } | undefined;
      return spawn?.args.find((arg) => arg.startsWith("--resume="))?.slice("--resume=".length);
    },
    askedToStop: () => undefined,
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
  const provider = new FakeProvider();
  const agentDir = join(root, "agent");
  if (play === "hangs") provider.enqueue({ text: "never", before: new Promise<void>(() => undefined) });
  if (play === "refuses") provider.enqueue({ text: "the answer", before: waitForRelease(join(root, "release")) });
  if (play === "asks") provider.enqueue({ text: "", toolCall: { name: "bash", arguments: { command: "echo asked" } } });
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
  };
}

interface Served {
  readonly name: string;
  readonly open: (play: Play, root: string) => Opened | Promise<Opened>;
  /** What `resumed` says of the session `sessionId`; the session itself when unset. */
  readonly resumedAs?: string;
}

const SERVED: readonly Served[] = [
  { name: "claude", open: openClaude },
  { name: "codex", open: openCodex },
  { name: "grok", open: openGrok },
  { name: "agy", open: openAgy },
  { name: "radian", open: openRadian },
  { name: "pi", open: openPi, resumedAs: "seen" },
];

interface Case extends Opened {
  readonly root: string;
  start(access?: AccessProfile): Promise<AgentSession>;
}

async function open(served: Served, play: Play): Promise<Case> {
  const root = await tempRoot();
  roots.push(root);
  setEnv("OPERAD_TEST_ROOT", root);
  mkdirSync(join(root, "home"));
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
    const { end } = await runSession(
      await run.adapter.resume({ cwd: run.root, prompt: "go on", access: {}, sessionId }),
    );
    expect(end).toMatchObject({ reason: "done", sessionId });
    expect(run.resumed()).toBe(served.resumedAs ?? sessionId);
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
