import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  ClaudeAdapter,
  PiAdapter,
  defaultAccess,
  match,
  nodeSessionId,
  readNodeSessionId,
  sessionIsOn,
  withHomeFilesProtected,
  type AgentEvent,
  type AgentNode,
  type AgentNodeEnd,
  type AgentNodeRequest,
  type AgentSession,
} from "../../src/index.ts";
import type { AgentNodeFailure } from "../../src/agents/adapter.ts";
import { accessForNode } from "../../src/agents/worker/node-session.ts";

/** A worker node a test plays: it writes the program's lines and ends the run. */
class PlayedNode implements AgentNode {
  readonly name = "linux";
  request: AgentNodeRequest | undefined;
  readonly sent: unknown[] = [];
  /** Set for an agent that may write: how its work comes back. */
  bringBack?: (signal: AbortSignal | undefined) => Promise<AgentNodeFailure | undefined>;
  private over: (end: AgentNodeEnd) => void = () => undefined;

  run(request: AgentNodeRequest) {
    this.request = request;
    return {
      send: (line: string): void => void this.sent.push(JSON.parse(line)),
      ended: new Promise<AgentNodeEnd>((resolve) => {
        this.over = resolve;
      }),
    };
  }

  write(line: Readonly<Record<string, unknown>>): void {
    this.request?.onOutput(`${JSON.stringify(line)}\n`);
  }

  end(end: Partial<AgentNodeEnd> = {}): void {
    this.over({ exitCode: 0, lost: false, ...end });
  }
}

/** The agents a node runs, each as the server sets it up. */
const ADAPTERS = {
  pi: new PiAdapter({ home: "/server/home", piCommand: "/server/bin/pi", secretValues: ["hush"] }),
  claude: new ClaudeAdapter({ command: "/server/bin/claude", home: "/server/home", secretValues: ["hush"] }),
};
const AGENTS: ("pi" | "claude")[] = ["pi", "claude"];

async function eventsOf(session: AgentSession): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const event of session.events) events.push(event);
  return events;
}

/** How the session ends. */
async function lastOf(session: AgentSession): Promise<AgentEvent | undefined> {
  return (await eventsOf(session)).at(-1);
}

const RESULT = { type: "result", result: "done", sessionId: "/there/s.jsonl", usage: {}, cost: null, finalMessage: "ok" };

describe("the place of a session", () => {
  test("a session of a worker node is known by its stored id, and goes on only there", () => {
    const id = nodeSessionId("linux", "/there/a:b.jsonl");
    expect(readNodeSessionId(id)).toEqual({ node: "linux", id: "/there/a:b.jsonl" });
    expect(sessionIsOn(id, "linux")).toBe(true);
    expect(sessionIsOn(id, "other")).toBe(false);
    expect(sessionIsOn(id, undefined)).toBe(false);
    expect(sessionIsOn("/here/s.jsonl", undefined)).toBe(true);
    expect(sessionIsOn("/here/s.jsonl", "linux")).toBe(false);
  });
});

describe.each(AGENTS)("a session of %s on a worker node", (agent) => {
  const adapter = ADAPTERS[agent];
  const start = (node: AgentNode): Promise<AgentSession> => adapter.start({ cwd: "/server/tree", prompt: "go", access: {}, model: "fake/m", node });

  test("is given no path, no command and no secret of this machine", async () => {
    const node = new PlayedNode();
    const session = await start(node);
    expect(node.request?.agent).toBe(agent);
    const input = node.request?.input ?? {};
    expect(Object.keys(input).sort()).toEqual(["access", "model", "prompt"]);
    expect(JSON.stringify(input)).not.toContain("/server");
    expect(JSON.stringify(input)).not.toContain("hush");
    node.write(RESULT);
    node.end();
    await eventsOf(session);
  });

  test("a variable of the profile reaches it", async () => {
    const node = new PlayedNode();
    const env = { BUILD: "1", ANTHROPIC_API_KEY: "k", CLAUDE_CODE_OAUTH_TOKEN: "t", VERTEX_REGION_CLAUDE_X: "r" };
    const session = await adapter.start({ cwd: "/server/tree", prompt: "go", access: { env }, node });
    // claude signs in by the node's own sign-in and nothing else; pi takes keys as it always did.
    expect(node.request?.input["access"]).toEqual({ env: agent === "claude" ? { BUILD: "1" } : env });
    node.write(RESULT);
    node.end();
    await eventsOf(session);
  });

  test("a rule on a path of this machine's home folder holds in the node's; the live level file stays here", () => {
    const home = homedir();
    const access = accessForNode({ denyPaths: [join(home, "secret"), "/etc/x", `${home}er/x`], readPaths: [home], levelFile: "/server/level" });
    expect(access).toEqual({ denyPaths: ["~/secret", "/etc/x", `${home}er/x`], readPaths: ["~"] });
  });

  // The server's home may be under its user's home folder, where a rule's path is translated, or anywhere else.
  test.each([
    ["under the home folder", join(homedir(), ".operad"), "/node/home/.operad"],
    ["outside it", "/srv/operad", "/srv/operad"],
  ])("the server's archive stays denied in the node's translated access, its home %s", (_where, serverHome, there) => {
    const access = accessForNode(withHomeFilesProtected(defaultAccess(), serverHome));
    const file = `${there}/archive/store/one.jsonl.zst`;
    for (const tool of ["read", "write"]) {
      const verdict = match(access, { tool, input: { path: file }, cwd: "/node/tree" }, { home: "/node/home" });
      expect(verdict).toMatchObject({ allow: false });
      expect(verdict).not.toHaveProperty("ask", true);
    }
  });

  test("its result waits until the node says every process ended, and its session's id names the node", async () => {
    const node = new PlayedNode();
    const session = await start(node);
    const seen: AgentEvent[] = [];
    const reading = (async () => {
      for await (const event of session.events) seen.push(event);
    })();
    node.write(RESULT);
    node.write({ type: "text_delta", text: "words" });
    // The node still runs, so the message goes to it; the run ends before it answers.
    const taken = session.sendMessage("still there?");
    node.end();
    expect(await taken).toBe(false);
    await reading;
    expect(seen.at(-1)).toMatchObject({ type: "end", reason: "done", sessionId: "worker-node:linux:/there/s.jsonl" });
  });

  test("a message sent after the node's run ended, while its work comes back, is not taken at once", async () => {
    const node = new PlayedNode();
    const back = Promise.withResolvers<undefined>();
    const bringing = Promise.withResolvers<void>();
    node.bringBack = () => {
      bringing.resolve();
      return back.promise;
    };
    const session = await start(node);
    const reading = eventsOf(session);
    node.write(RESULT);
    node.end();
    await bringing.promise;
    const soon = new Promise<string>((resolve) => setImmediate(() => resolve("no answer")));
    expect(await Promise.race([session.sendMessage("still there?"), soon])).toBe(false);
    back.resolve(undefined);
    await reading;
  });

  test("a message and the answer to a question go to it as lines", async () => {
    const node = new PlayedNode();
    const session = await start(node);
    const events = session.events[Symbol.asyncIterator]();
    const taken = session.sendMessage("look here");
    const refused = session.sendMessage("and this");
    node.write({ type: "message_ack", id: 1, taken: true });
    node.write({ type: "message_ack", id: 2, taken: false });
    expect(await taken).toBe(true);
    expect(await refused).toBe(false);
    node.write({ type: "ask_call", id: 7, kind: "command", value: "touch x" });
    const asked = await events.next();
    if (asked.done === true || asked.value.type !== "question") throw new Error("no question came");
    await session.answerQuestion(asked.value.question.id, { choices: ["allow_once"] });
    node.write(RESULT);
    node.end();
    while ((await events.next()).done !== true);
    expect(node.sent[0]).toEqual({ type: "message", id: 1, text: "look here" });
    expect(node.sent[2]).toMatchObject({ type: "ask_ack", id: 7, decision: "allow" });
  });

  test("a run the node lost failed in passing, so it is tried again; one that ended without a result did not", async () => {
    const lost = new PlayedNode();
    const first = await start(lost);
    lost.end({ exitCode: null, lost: true, problem: "it does not answer" });
    expect(await lastOf(first)).toMatchObject({ reason: "failed", message: "it does not answer", retryable: true });

    const broken = new PlayedNode();
    const second = await start(broken);
    broken.end({ exitCode: 1, problem: "no pi command was found on PATH" });
    const end = await lastOf(second);
    expect(end).toMatchObject({
      reason: "failed",
      message: 'the agent process on worker node "linux" ended without a result (exit code 1): no pi command was found on PATH',
    });
    expect(end).not.toHaveProperty("retryable");
  });

  test("it ends once its work is back; work that is not back fails it, and may be tried again when the node still has it", async () => {
    for (const failure of [undefined, { message: "not back", retryable: true }, { message: "it changed here", retryable: false }]) {
      const node = new PlayedNode();
      const order: string[] = [];
      node.bringBack = (signal) => {
        order.push(signal === undefined ? "back, once" : "back");
        return Promise.resolve(failure);
      };
      const session = await start(node);
      node.write(RESULT);
      node.end();
      const end = await lastOf(session);
      order.push("end");
      expect(order).toEqual(["back", "end"]);
      if (failure === undefined) expect(end).toMatchObject({ reason: "done" });
      else expect(end).toMatchObject({ reason: "failed", message: failure.message });
      expect(end !== undefined && "retryable" in end).toBe(failure?.retryable === true);
    }
  });

  test("a run the node lost after its result is done only once its work is back; one that only reads is done", async () => {
    const away = { message: "it does not answer", retryable: true };
    for (const failure of [undefined, away]) {
      const node = new PlayedNode();
      let asked = 0;
      node.bringBack = () => {
        asked += 1;
        return Promise.resolve(failure);
      };
      const session = await start(node);
      node.write(RESULT);
      node.end({ exitCode: null, lost: true, problem: "it does not answer" });
      const end = await lastOf(session);
      expect(asked).toBe(1);
      expect(end).toMatchObject(failure === undefined ? { reason: "done" } : { reason: "failed", ...away });
    }
    const reader = new PlayedNode();
    const session = await start(reader);
    reader.write(RESULT);
    reader.end({ exitCode: null, lost: true });
    expect(await lastOf(session)).toMatchObject({ reason: "done" });
  });

  test("a run the node lost after it failed or was cancelled brings its work back too, and keeps its own end", async () => {
    for (const [result, reason] of [["failed", "failed"], ["cancelled", "cancelled"]] as const) {
      for (const failure of [undefined, { message: "it does not answer", retryable: true }]) {
        const node = new PlayedNode();
        const order: string[] = [];
        node.bringBack = async () => {
          await Promise.resolve();
          order.push("back");
          return failure;
        };
        const session = await start(node);
        node.write({ ...RESULT, result, message: "its own words" });
        node.end({ exitCode: null, lost: true, problem: "it does not answer" });
        const end = await lastOf(session);
        order.push("end");
        expect(order).toEqual(["back", "end"]);
        expect(end).toMatchObject({ reason, message: "its own words" });
      }
    }
  });

  test("a stopped agent's work comes back before its stop is over, without waiting for a node that is away", async () => {
    const node = new PlayedNode();
    const order: string[] = [];
    node.bringBack = async (signal) => {
      await Promise.resolve();
      order.push(signal === undefined ? "back, once" : "back");
      return undefined;
    };
    const session = await start(node);
    node.request?.signal.addEventListener("abort", () => node.end({ exitCode: null }));
    await session.stop();
    order.push("stopped");
    expect(order).toEqual(["back, once", "stopped"]);
    expect(await lastOf(session)).toMatchObject({ reason: "cancelled" });
  });

  test("a missing sign-in says to sign in on the node, and offers no command for this machine", async () => {
    const node = new PlayedNode();
    const session = await start(node);
    node.write({ ...RESULT, result: "failed", message: "No API key found", signInCommand: `${agent} login` });
    node.end({ exitCode: 1 });
    const end = await lastOf(session);
    expect(end).toMatchObject({ reason: "failed", message: `No API key found (on worker node "linux", run: ${agent} login)` });
    expect(end).not.toHaveProperty("signInCommand");
  });

  const AT = { cwd: "/server/tree", prompt: "go", access: {} };
  const NO_EXTRAS = 'an agent on worker node "linux" takes no skills and no tool servers';
  const REFUSED: readonly (readonly [string, (node: AgentNode) => Promise<AgentSession>, string])[] = [
    ["a session of another machine", (node) => adapter.resume({ ...AT, node, sessionId: "/here/s.jsonl" }), 'the session is not on worker node "linux"'],
    ["tool servers", (node) => adapter.start({ ...AT, node, mcpServers: [{ name: "x", command: "x", args: [] }] }), NO_EXTRAS],
    ["skills", (node) => adapter.start({ ...AT, node, skills: ["x"] }), NO_EXTRAS],
  ];
  test.each([...REFUSED])("is refused, and nothing runs on the node: %s", async (_name, open, message) => {
    const node = new PlayedNode();
    expect(await lastOf(await open(node))).toMatchObject({ reason: "failed", message });
    expect(node.request).toBeUndefined();
  });
});
