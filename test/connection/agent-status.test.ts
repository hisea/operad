import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_STATUS_REFRESH_MS } from "../../src/agents/index.ts";
import { API, schemaProblem } from "../../src/connection/api.ts";
import { readEvents, type ChangeEvent, type StreamEvent } from "../../desktop/src/api/operad-api.ts";
import { agentWatchStream } from "../../src/connection/stream.ts";
import { createClientToken, markClientTokenUsed, revokeClientToken, verifyClientToken } from "../../src/index.ts";
import { cleanupTempRoots } from "../support.ts";
import { httpFixture } from "./http-support.ts";

afterAll(cleanupTempRoots);

async function followChanges(f: Awaited<ReturnType<typeof httpFixture>>) {
  const abort = new AbortController();
  const response = await f.api.changeEvents(undefined, abort.signal);
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  const events = readEvents<ChangeEvent>(response);
  return {
    async next(): Promise<StreamEvent<ChangeEvent>> {
      const result = await events.next();
      if (result.done === true) throw new Error("the stream ended");
      expect(schemaProblem(API, { $ref: "#/components/schemas/ChangeEvent" }, result.value.data, "the event")).toBeUndefined();
      return result.value;
    },
    close: () => abort.abort(),
  };
}

function writeProgram(bin: string, name: string, script: string): void {
  const path = join(bin, name);
  writeFileSync(path, script);
  chmodSync(path, 0o755);
}

describe("the agents' status over HTTP", () => {
  test("a program installed while the server runs is seen without a restart or a press, and the change stream says so", async () => {
    const f = await httpFixture({ agentNames: ["claude"] });
    const stream = await followChanges(f);
    const before = await f.api.readAgentSettings();
    expect(before.agents[0]).toMatchObject({
      name: "claude",
      state: "not-installed",
      installed: false,
      loginCommand: "claude auth login",
      loginCheck: "claude auth status",
      installCommand: "curl -fsSL https://claude.ai/install.sh | bash",
      installUrl: "https://code.claude.com/docs/en/setup",
    });
    writeProgram(join(f.root, "status-bin"), "claude", "#!/bin/sh\nexit 0\n");
    // The app-wide change stream alone does not poll: nobody is looking at the agents page yet.
    expect(f.beats.timers.filter((timer) => timer.ms === AGENT_STATUS_REFRESH_MS)).toHaveLength(0);
    const watchAbort = new AbortController();
    const watching = await f.api.watchAgentStatus(watchAbort.signal);
    expect(watching.headers.get("content-type")).toContain("text/event-stream");
    expect(f.beats.timers.filter((timer) => timer.ms === AGENT_STATUS_REFRESH_MS)).toHaveLength(1);
    expect(f.beats.fireTimeoutsOf(AGENT_STATUS_REFRESH_MS)).toBe(1);
    const changed = await stream.next();
    expect(changed.data).toEqual({ type: "agents" });
    expect(changed.id).toBeDefined();
    const after = await f.api.readAgentSettings();
    expect(after.agents[0]).toMatchObject({ name: "claude", state: "logged-in", installed: true });
    watchAbort.abort();
    stream.close();
    await f.stop();
  });

  test("the agents page's stream says agents once when it opens, for a check that ended before it", async () => {
    const f = await httpFixture({ agentNames: ["claude"] });
    const abort = new AbortController();
    const events = readEvents<ChangeEvent>(await f.api.watchAgentStatus(abort.signal));
    const first = await events.next();
    expect(first.value?.data).toEqual({ type: "agents" });
    expect(first.value?.id).toBe(String(f.store.lastSeq()));
    abort.abort();
    await f.stop();
  });

  test("the agents page's stream ends when its token is revoked, and the checks stop", async () => {
    const f = await httpFixture({ agentNames: ["claude"] });
    await f.api.readAgentSettings();
    const mac = createClientToken(f.store, { client: "mac" }).token;
    const ended = Promise.withResolvers<void>();
    const response = agentWatchStream(f.resources, {
      lastEventId: null,
      authorised: () => verifyClientToken(f.store, mac) !== undefined,
      track: () => () => ended.resolve(),
    });
    const refreshes = (): number => f.beats.timers.filter((timer) => timer.live && timer.ms === AGENT_STATUS_REFRESH_MS).length;
    expect(refreshes()).toBe(1);
    markClientTokenUsed(f.store, "mac", f.now);
    expect(refreshes()).toBe(1);
    revokeClientToken(f.store, "mac");
    await ended.promise;
    expect(refreshes()).toBe(0);
    expect(await response.text()).toStartWith(": open");
    await f.stop();
  });

  test("a status command that prints a secret puts nothing of it in the answer", async () => {
    const f = await httpFixture({ agentNames: ["claude"] });
    const secret = "made-secret-261222-t46s";
    writeProgram(join(f.root, "status-bin"), "claude", `#!/bin/sh\necho '${secret}'\nexit 0\n`);
    const stream = await followChanges(f);
    const first = await f.api.readAgentSettings();
    expect(first.agents[0]?.state).toBe("checking");
    let after = await f.api.readAgentSettings();
    while (after.agents[0]?.state !== "logged-in") {
      await stream.next();
      after = await f.api.readAgentSettings();
    }
    expect(after.agents[0]?.state).toBe("logged-in");
    expect(JSON.stringify(after)).not.toContain(secret);
    expect(f.logged.join("\n")).not.toContain(secret);
    stream.close();
    await f.stop();
  });
});
