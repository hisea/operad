// What `serve` asks of the agents a home has only by default, with no `agents.json`: the states are the test's own, so
// nothing depends on what this machine has installed.
import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readEvents, operadClient, type ChangeEvent } from "../../desktop/src/api/operad-api.ts";
import type { AgentState, AgentStatusService, ModelCatalog } from "../../src/agents/index.ts";
import { startServe } from "../../src/cli/serve.ts";
import { storePath } from "../../src/cli/home.ts";
import { createClientToken, openStore } from "../../src/index.ts";
import { git, commitFile } from "../fixtures/runner-world.ts";
import { injectableListen } from "../injectable-listener.ts";
import { manualClock } from "../manual-clock.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

function statusOf(states: Record<string, AgentState>) {
  const listeners = new Set<() => void>();
  const service: AgentStatusService = {
    read: (agent) => {
      const state = states[agent] ?? "unknown";
      return { state, installed: state !== "not-installed" };
    },
    readGit: () => ({ installed: true }),
    watch: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    hold: () => () => undefined,
    close: () => undefined,
  };
  return {
    service,
    set(agent: string, state: AgentState): void {
      states[agent] = state;
      for (const listener of listeners) listener();
    },
  };
}

test("an agent there only by default that is not installed or not logged in is asked nothing and given no task, until it is", async () => {
  const root = await tempRoot();
  const home = join(root, "home");
  const folder = join(root, "harbor");
  mkdirSync(home);
  mkdirSync(folder);
  git(folder, ["init", "-q", "-b", "main"]);
  git(folder, ["config", "user.name", "test"]);
  git(folder, ["config", "user.email", "test@example.com"]);
  commitFile(folder, "start.txt");
  writeFileSync(join(home, "projects.json"), JSON.stringify({ projects: { harbor: { path: folder } } }));
  // The short PATH holds the shell and git alone, so that no agent of this machine is started.
  const shortPath = join(root, "short-path");
  mkdirSync(shortPath);
  symlinkSync("/bin/sh", join(shortPath, "sh"));
  const gitProgram = Bun.which("git");
  if (gitProgram === null) throw new Error("no git");
  symlinkSync(gitProgram, join(shortPath, "git"));
  const claude = join(shortPath, "claude");
  writeFileSync(claude, "#!/bin/sh\nexit 1\n");
  chmodSync(claude, 0o755);

  const status = statusOf({ claude: "not-installed", pi: "needs-login", codex: "not-installed", grok: "needs-login", agy: "not-installed" });
  const asked: string[] = [];
  const models: ModelCatalog = {
    read: (agent) => {
      asked.push(agent);
      return { kind: "listed", models: [{ value: `${agent}-model` }] };
    },
  };
  const before = process.env.PATH;
  process.env.PATH = shortPath;
  const clock = manualClock();
  const abort = new AbortController();
  let serve: Awaited<ReturnType<typeof startServe>> | undefined;
  try {
    serve = await startServe({ home, port: 0, log: () => undefined, clock, models, agentStatus: status.service, listen: injectableListen().listen });
    const store = openStore({ path: storePath(home) });
    const { token } = createClientToken(store, { client: "test" });
    store.close();
    const api = operadClient({ baseUrl: serve.url.replace(/\/mcp$/, ""), token });

    expect((await api.readAgentSettings()).agents.map((agent) => agent.name)).toEqual(["claude", "pi", "codex", "grok", "agy"]);
    const options = (await api.readBotOptions()).agents;
    expect(options.map((agent) => [agent.name, agent.models])).toEqual(["claude", "pi", "codex", "grok", "agy"].map((name) => [name, []]));
    expect(asked).toEqual([]);
    expect((await api.readAgentUsage()).usage).toEqual([]);

    const changes = readEvents<ChangeEvent>(await api.changeEvents(undefined, abort.signal));
    const opened = await api.openTask("harbor", { title: "do it", text: "do it" });
    let task = await api.readTask(opened.id);
    expect([task.state, task.reason]).toEqual(["queued", 'queue "default" has no agents']);

    // Installed and logged in, with no restart and no tick of the clock: the change of its state starts the task.
    status.set("claude", "logged-in");
    while (task.state === "queued") {
      await changes.next();
      task = await api.readTask(opened.id);
    }
    expect(task.agent).toBe("claude");
    expect((await api.readBotOptions()).agents[0]?.models).toEqual(["claude-model"]);
    expect(existsSync(join(home, "agents.json"))).toBe(false);
  } finally {
    abort.abort();
    await serve?.stop();
    process.env.PATH = before;
  }
});
