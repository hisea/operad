/** What grok and agy, reached over ACP alike, both do with their settings and their failures. */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AgyAdapter } from "../../../src/agents/agy/index.ts";
import { GrokAdapter, type GrokAdapterOptions } from "../../../src/agents/grok/index.ts";
import type { AgentAdapter } from "../../../src/agents/index.ts";
import { cleanStandInRoots, standIn } from "../stand-in-root.ts";
import { cleanupTempRoots, runSession } from "../support.ts";

afterAll(cleanupTempRoots);
afterEach(cleanStandInRoots);

type Options = Pick<GrokAdapterOptions, "command" | "effort">;

function program(path: string): readonly [string, string] {
  return [process.execPath, fileURLToPath(new URL(path, import.meta.url))];
}

const AGENTS = [
  {
    name: "grok",
    effortOption: "reasoning_effort",
    command: program("../grok/fake-grok-acp-server.ts"),
    adapter: (_root: string, options: Options): AgentAdapter => new GrokAdapter(options),
  },
  {
    name: "agy",
    effortOption: "thought_level",
    command: program("../agy/fake-agy-acp-server.ts"),
    adapter: (root: string, options: Options): AgentAdapter => new AgyAdapter({ ...options, geminiDir: join(root, "gemini-home") }),
  },
] as const;

describe.each([...AGENTS])("$name over ACP", ({ name, effortOption, command, adapter }) => {
  const prefix = `FAKE_${name.toUpperCase()}`;

  async function play(mode: string, options: Partial<Options> = {}, vars: Readonly<Record<string, string>> = {}) {
    const env = await standIn(prefix, mode, vars);
    return { env, adapter: adapter(env.root, { command, ...options }) };
  }

  const request = (cwd: string) => ({ cwd, prompt: "hello", access: {} });

  test("a request's effort wins over the adapter's own", async () => {
    const run = await play("done", { effort: "low" });
    await runSession(await run.adapter.start({ ...request(run.env.root), effort: "xhigh" }));
    expect(run.env.paramsOf("session/set_config_option")).toEqual([
      { sessionId: `fake-${name}-session`, configId: effortOption, value: "xhigh" },
    ]);
  });

  test("named MCP servers are sent in session/new", async () => {
    const run = await play("done");
    const mcpServers = { notes: { command: "/bin/guard", args: ["--bot", "default"] } };
    const { end } = await runSession(await run.adapter.start({ ...request(run.env.root), mcpServers }));
    expect(end.reason).toBe("done");
    expect(run.env.paramsOf("session/new")[0]?.["mcpServers"]).toEqual([
      { name: "notes", command: "/bin/guard", args: ["--bot", "default"] },
    ]);
  });

  test("a config the agent refuses ends failed naming the setting", async () => {
    const run = await play("done", { effort: "xhigh" }, { [`${prefix}_CONFIG_ERROR`]: "not offered" });
    const { end } = await runSession(await run.adapter.start(request(run.env.root)));
    expect(end.reason).toBe("failed");
    expect(end.message).toContain(effortOption);
  });

  test("a signed-out session error is failed with the agent's sign-in command", async () => {
    const run = await play("signed-out");
    const { end } = await runSession(await run.adapter.start(request(run.env.root)));
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("Authentication required");
    expect(end.signInCommand).toBe(`${name} login`);
    expect(end.retryable).toBeUndefined();
  });

  test("a program that is not on PATH fails with a clear reason", async () => {
    const run = await play("done");
    const missing = adapter(run.env.root, { command: [join(run.env.root, `no-${name}`)] });
    const { end } = await runSession(await missing.start(request(run.env.root)));
    expect(end.reason).toBe("failed");
    expect(end.message).toMatch(/not found on PATH/);
  });
});
