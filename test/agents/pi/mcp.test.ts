/** What pi does with the servers a request gives it: connects those and only those, and judges operad's tools as its own. */

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { withAccessLevel, type AccessLevel } from "../../../src/agents/access/index.ts";
import type { AgentEvent, AgentSession } from "../../../src/agents/index.ts";
import { PiAdapter, type PiLibrary } from "../../../src/agents/pi/index.ts";
import { findPi, loadPi } from "../../../src/agents/pi/pi-install.ts";
import { MCP_CASES } from "../mcp-cases.ts";
import { FakeProvider, type FakeResponse } from "./fake-provider.ts";

const DEV_PI = fileURLToPath(new URL("../../../node_modules/.bin/pi", import.meta.url));
const STUB = fileURLToPath(new URL("./mcp-stub.ts", import.meta.url));

const temps: string[] = [];

const pendingRefreshes = new Set<Promise<unknown>>();

afterEach(async () => {
  // pi's model refresh writes files into the agent folder; let it finish before the folder goes.
  while (pendingRefreshes.size > 0) await Promise.allSettled([...pendingRefreshes]);
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "operad-pi-mcp-"));
  temps.push(dir);
  return dir;
}

type ModelRuntime = Parameters<NonNullable<ConstructorParameters<typeof PiAdapter>[0]["registerProviders"]>>[0];

function setup(
  responses: readonly FakeResponse[],
  agentFiles: (agentDir: string) => void = () => undefined,
  options: { readonly useOwnSettings?: boolean; readonly pi?: PiLibrary } = {},
) {
  const dir = tempDir();
  const work = join(dir, "work");
  mkdirSync(work, { recursive: true });
  const home = join(dir, "home");
  mkdirSync(home);
  const agentDir = join(dir, "agent");
  mkdirSync(agentDir, { recursive: true });
  agentFiles(agentDir);
  const provider = new FakeProvider("fake", "fake-model", []);
  for (const response of responses) provider.enqueue(response);
  const adapter = new PiAdapter({
    home,
    piCommand: DEV_PI,
    model: "fake/fake-model",
    authPath: join(agentDir, "auth.json"),
    modelsPath: join(agentDir, "models.json"),
    agentDir,
    sessionDir: join(dir, "sessions"),
    registerProviders: async (runtime: ModelRuntime) => {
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
    useGrant: async () => true,
    ...(options.useOwnSettings === undefined ? {} : { useOwnSettings: options.useOwnSettings }),
    ...(options.pi === undefined ? {} : { pi: options.pi }),
  });
  return { dir, work, agentDir, provider, adapter };
}

async function finish(session: AgentSession): Promise<{ events: AgentEvent[]; end: Extract<AgentEvent, { type: "end" }> }> {
  const events: AgentEvent[] = [];
  let end: Extract<AgentEvent, { type: "end" }> | undefined;
  for await (const event of session.events) {
    events.push(event);
    if (event.type === "end") end = event;
  }
  if (end === undefined) throw new Error("no end");
  return { events, end };
}

function stub(dir: string, extra = false): { command: string; args: string[]; tools: string[] } {
  mkdirSync(dir, { recursive: true });
  return { command: process.execPath, args: [STUB, join(dir, "calls.log"), ...(extra ? ["extra"] : [])], tools: ["ping"] };
}

const LEVELS: readonly AccessLevel[] = ["plan", "edits", "full"];

describe("operad's own tools in a pi session", () => {
  for (const level of LEVELS) {
    test(`pass at the "${level}" level without a question, and run`, async () => {
      const h = setup([{ text: "", toolCall: { name: "mcp__operad__ping", arguments: {} } }, { text: "done" }]);
      const access = withAccessLevel({ defaultAsks: false }, level);
      const { end, events } = await finish(
        await h.adapter.start({ cwd: h.work, prompt: "go", access, operad: stub(h.dir) }),
      );
      expect(end.reason).toBe("done");
      expect(events.some((event) => event.type === "question")).toBe(false);
      expect(events.find((event) => event.type === "tool-end")).toMatchObject({ name: "mcp__operad__ping" });
      expect(readFileSync(join(h.dir, "calls.log"), "utf8")).toBe("ping\n");
      expect(JSON.stringify(h.provider.contexts.at(-1)?.messages)).toContain("pong");
      // Declared to the model like its own tools, from the first request.
      expect(JSON.stringify(h.provider.contexts[0])).toContain("mcp__operad__ping");
    });
  }

  for (const level of LEVELS) {
    test(`pass at the "${level}" level when the person's own settings are on, where another server's tool is refused`, async () => {
      const h = setup(
        [
          { text: "", toolCall: { name: "mcp__other__ping", arguments: {} } },
          { text: "", toolCall: { name: "mcp__operad__ping", arguments: {} } },
          { text: "done" },
        ],
        () => undefined,
        { useOwnSettings: true },
      );
      const previous = process.env["PI_CODING_AGENT_DIR"];
      process.env["PI_CODING_AGENT_DIR"] = h.agentDir;
      try {
        const access = withAccessLevel({ defaultAsks: false, denyPaths: [join(h.dir, "nothing")] }, level);
        const { end, events } = await finish(
          await h.adapter.start({
            cwd: h.work,
            prompt: "go",
            access,
            operad: stub(h.dir),
            mcpServers: [{ name: "other", ...stub(join(h.dir, "other")) }],
          }),
        );
        expect(end.reason).toBe("done");
        // Only the server's own tool ran; the call to the other one was judged and refused while the profile has rules.
        expect(readFileSync(join(h.dir, "calls.log"), "utf8")).toBe("ping\n");
        const ended = events.filter((event) => event.type === "tool-end");
        expect(ended.map((event) => (event.type === "tool-end" ? event.error !== undefined : undefined))).toEqual([true, false]);
      } finally {
        if (previous === undefined) delete process.env["PI_CODING_AGENT_DIR"];
        else process.env["PI_CODING_AGENT_DIR"] = previous;
      }
    });
  }

  test("a codemode script is not reachable, even when the person's settings list it, so no MCP call goes round the judge", async () => {
    const script = "return await tools.mcp__other__ping({});";
    const h = setup(
      [{ text: "", toolCall: { name: "codemode", arguments: { code: script } } }, { text: "done" }],
      (agentDir) => writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ defaultTools: ["+codemode"] })),
      { useOwnSettings: true },
    );
    const previous = process.env["PI_CODING_AGENT_DIR"];
    process.env["PI_CODING_AGENT_DIR"] = h.agentDir;
    try {
      const access = withAccessLevel({ defaultAsks: false, denyPaths: [join(h.dir, "nothing")] }, "edits");
      const { end, events } = await finish(
        await h.adapter.start({
          cwd: h.work,
          prompt: "go",
          access,
          operad: stub(h.dir),
          mcpServers: [{ name: "other", ...stub(join(h.dir, "other")) }],
        }),
      );
      expect(end.reason).toBe("done");
      expect(events.filter((event) => event.type === "tool-end").map((event) => event.type === "tool-end" && event.error !== undefined)).toEqual([true]);
      expect(JSON.stringify(h.provider.contexts.at(-1)?.messages)).toContain("Tool codemode not found");
      expect(JSON.stringify(h.provider.contexts[0])).not.toContain('"name":"codemode"');
      expect(existsSync(join(h.dir, "other", "calls.log"))).toBe(false);
    } finally {
      if (previous === undefined) delete process.env["PI_CODING_AGENT_DIR"];
      else process.env["PI_CODING_AGENT_DIR"] = previous;
    }
  });

  test("are the only servers pi connects: its own mcp.json is not read", async () => {
    const h = setup([{ text: "", toolCall: { name: "mcp__own__ping", arguments: {} } }, { text: "done" }], (agentDir) => {
      writeFileSync(
        join(agentDir, "mcp.json"),
        JSON.stringify({ mcpServers: { own: { command: process.execPath, args: [STUB, join(agentDir, "own.log")], exposure: "direct" } } }),
      );
    });
    // pi finds its own file in the directory its environment names; a session that read it would call that server.
    const previous = process.env["PI_CODING_AGENT_DIR"];
    process.env["PI_CODING_AGENT_DIR"] = h.agentDir;
    try {
      const { end } = await finish(await h.adapter.start({ cwd: h.work, prompt: "go", access: {}, operad: stub(h.dir) }));
      expect(end.reason).toBe("done");
    } finally {
      if (previous === undefined) delete process.env["PI_CODING_AGENT_DIR"];
      else process.env["PI_CODING_AGENT_DIR"] = previous;
    }
    expect(existsSync(join(h.agentDir, "own.log"))).toBe(false);
  });

  for (const level of LEVELS) {
    test(`with default settings, at the "${level}" level, another server's tool is refused where the server's own runs`, async () => {
      const h = setup([
        { text: "", toolCall: { name: "mcp__other__ping", arguments: {} } },
        { text: "", toolCall: { name: "mcp__operad__ping", arguments: {} } },
        { text: "done" },
      ]);
      const access = withAccessLevel({ defaultAsks: false, denyPaths: [join(h.dir, "nothing")] }, level);
      const { end, events } = await finish(
        await h.adapter.start({
          cwd: h.work,
          prompt: "go",
          access,
          operad: stub(h.dir),
          mcpServers: [{ name: "other", ...stub(join(h.dir, "other")) }],
        }),
      );
      expect(end.reason).toBe("done");
      expect(readFileSync(join(h.dir, "calls.log"), "utf8")).toBe("ping\n");
      expect(existsSync(join(h.dir, "other", "calls.log"))).toBe(false);
      const ended = events.filter((event) => event.type === "tool-end");
      expect(ended.map((event) => (event.type === "tool-end" ? event.error !== undefined : undefined))).toEqual([true, false]);
    });
  }

  for (const name of ["operad_", "operad-", "Operad", "operad.", "operad--x", "operad.-x", "operad_-x", "OPERAD x"]) {
    test(`a listed server named "${name}" is refused, as its tools would pass for the server's own`, async () => {
      const h = setup([{ text: "not reached" }]);
      const { end } = await finish(
        await h.adapter.start({ cwd: h.work, prompt: "go", access: {}, mcpServers: [{ name, command: "/bin/x", args: [] }] }),
      );
      expect(end).toMatchObject({ reason: "failed", message: 'the MCP server name "operad" is reserved' });
    });
  }

  // The table claude's judge answers too (test/agents/claude/access.test.ts), with and without the person's own settings.
  for (const useOwnSettings of [false, true]) {
    for (const item of MCP_CASES) {
      test(`the table of MCP calls, ${useOwnSettings ? "with" : "without"} the person's own settings: ${item.label}, ${item.name} ${item.passes ? "passes" : "is refused"}`, async () => {
        const h = setup([{ text: "", toolCall: { name: item.name, arguments: {} } }, { text: "done" }], () => undefined, { useOwnSettings });
        const previous = process.env["PI_CODING_AGENT_DIR"];
        process.env["PI_CODING_AGENT_DIR"] = h.agentDir;
        try {
          const { end, events } = await finish(
            await h.adapter.start({
              cwd: h.work,
              prompt: "go",
              access: item.profile(join(h.dir, "nothing")),
              // The server's process also carries a tool it does not say it offers: a name that only starts like its own.
              operad: stub(h.dir, true),
              mcpServers: [
                { name: "other", ...stub(join(h.dir, "other")) },
                { name: "third", ...stub(join(h.dir, "third")) },
              ],
            }),
          );
          expect(end.reason).toBe("done");
          const ended = events.filter((event) => event.type === "tool-end");
          expect(ended.map((event) => (event.type === "tool-end" ? event.error === undefined : undefined))).toEqual([item.passes]);
          // What ran is exactly what passed: the tool the call names, once, and nothing else.
          const server = item.name.split("__")[1] ?? "";
          const calls = (dir: string): string => (existsSync(join(dir, "calls.log")) ? readFileSync(join(dir, "calls.log"), "utf8") : "");
          const ran = { operad: calls(h.dir), other: calls(join(h.dir, "other")), third: calls(join(h.dir, "third")) };
          expect(ran).toEqual({
            operad: server === "operad" && item.passes ? "ping\n" : "",
            other: server === "other" && item.passes ? "ping\n" : "",
            third: server === "third" && item.passes ? "ping\n" : "",
          });
        } finally {
          if (previous === undefined) delete process.env["PI_CODING_AGENT_DIR"];
          else process.env["PI_CODING_AGENT_DIR"] = previous;
        }
      });
    }
  }

  test("a pi without MCP support runs the session without the tools", async () => {
    const library = await loadPi(findPi(DEV_PI));
    const older: PiLibrary = { ...library, createMcpExtension: undefined as never };
    const h = setup([{ text: "ok" }], () => undefined, { pi: older });
    const { end } = await finish(await h.adapter.start({ cwd: h.work, prompt: "go", access: {}, operad: stub(h.dir) }));
    expect(end.reason).toBe("done");
    expect(JSON.stringify(h.provider.contexts.at(-1))).not.toContain("mcp__");
    expect(existsSync(join(h.dir, "calls.log"))).toBe(false);
  });

  test("a session without them has no MCP tool", async () => {
    const h = setup([{ text: "ok" }]);
    const { end } = await finish(await h.adapter.start({ cwd: h.work, prompt: "go", access: {} }));
    expect(end.reason).toBe("done");
    expect(JSON.stringify(h.provider.contexts.at(-1))).not.toContain("mcp__");
  });

  test("the name operad is still refused to a server the caller lists", async () => {
    const h = setup([{ text: "not reached" }]);
    const { end } = await finish(
      await h.adapter.start({
        cwd: h.work,
        prompt: "go",
        access: {},
        mcpServers: [{ name: "operad", command: "/bin/x", args: [] }],
      }),
    );
    expect(end).toMatchObject({ reason: "failed", message: 'the MCP server name "operad" is reserved' });
  });
});
