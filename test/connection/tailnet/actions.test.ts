import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TailscaleSettings } from "../../../src/connection/tailnet/index.ts";
import {
  controlReplyPath,
  controlRequestPath,
  NODE_ID,
  NODE_TYPE,
  nodeDataOf,
  readTailnetSettings,
  startTailnet,
  tailnetSettingsPath,
  TailscaleRuntime,
  waitForControlReply,
  writeControlRequest,
} from "../../../src/connection/tailnet/index.ts";
import { cleanupTempRoots, tempRoot } from "../../support.ts";
import { FakeBinding, testStore } from "./support.ts";

afterAll(cleanupTempRoots);

function untilNodeState(
  store: ReturnType<typeof testStore>,
  state: string,
): Promise<void> {
  return new Promise((resolve) => {
    let stop: () => void = () => undefined;
    let done = false;
    const look = (): void => {
      const stored = store.get(NODE_TYPE, NODE_ID);
      if (done || stored === undefined || nodeDataOf(stored.data).state !== state) return;
      done = true;
      stop();
      resolve();
    };
    stop = store.watch(() => queueMicrotask(look));
    look();
    if (done) stop();
  });
}

function runtimeSettings(overrides: Partial<TailscaleSettings> = {}): TailscaleSettings {
  return {
    enabled: true,
    hostname: "operad-test",
    controlUrl: undefined,
    allowUsers: [],
    ...overrides,
  };
}

function runningRuntime(
  home: string,
  store: ReturnType<typeof testStore>,
  binding: FakeBinding,
  logs: string[] = [],
  clock: () => number = () => 1_000,
): TailscaleRuntime {
  return new TailscaleRuntime(
    {
      home,
      store,
      logger: { write: async (text) => (logs.push(text), text) },
      binding,
      clock,
      target: async () => ({ target: { host: "127.0.0.1", port: 8765 } }),
      readAuthKey: async () => undefined,
      onLog: (line) => logs.push(line),
    },
    runtimeSettings(),
  );
}

test("invalid tailnet.json is refused and the default is off", async () => {
  const root = await tempRoot();
  expect((await readTailnetSettings(root, "mac-mini")).settings.enabled).toBe(false);
  writeFileSync(tailnetSettingsPath(root), JSON.stringify({ enabled: "yes" }));
  const read = await readTailnetSettings(root, "mac-mini");
  expect(read.ok).toBe(false);
  await expect(
    startTailnet({
      home: root,
      store: testStore(),
      logger: { write: async () => undefined },
      target: async () => ({ target: { host: "127.0.0.1", port: 1 } }),
    }),
  ).rejects.toThrow("tailnet.json");
});

test("turning the node on and off in tailnet.json starts and closes it", async () => {
  const root = await tempRoot();
  const home = join(root, "home");
  mkdirSync(home);
  writeFileSync(
    tailnetSettingsPath(home),
    JSON.stringify({ enabled: false, hostname: "operad-test" }),
  );
  const binding = new FakeBinding();
  const logs: string[] = [];
  const store = testStore();
  const fires = new Map<string, ((filename: string | null) => void)[]>();
  const watchOptions = {
    watch: (watched: string, onChange: (filename: string | null) => void) => {
      const list = fires.get(watched) ?? [];
      list.push(onChange);
      fires.set(watched, list);
      return () => {
        const index = list.indexOf(onChange);
        if (index >= 0) list.splice(index, 1);
      };
    },
    repeat: () => () => undefined,
  };
  const fire = (): void => {
    for (const onChange of [...(fires.get(home) ?? [])]) onChange("tailnet.json");
  };
  const running = await startTailnet({
    home,
    store,
    logger: { write: async (text) => (logs.push(text), text) },
    binding,
    clock: () => 1_000,
    target: async () => ({ target: { host: "127.0.0.1", port: 8765 } }),
    watchOptions,
  });
  expect(nodeDataOf(running.runtime.data() as unknown as Record<string, unknown>).state).toBe("stopped");
  expect(binding.options).toHaveLength(0);

  writeFileSync(
    tailnetSettingsPath(home),
    JSON.stringify({ enabled: true, hostname: "operad-test" }),
  );
  fire();
  await untilNodeState(store, "running");
  expect(binding.node.closeCount).toBe(0);
  expect(binding.options).toHaveLength(1);
  expect(binding.options[0]?.hostname).toBe("operad-test");

  writeFileSync(
    tailnetSettingsPath(home),
    JSON.stringify({ enabled: false, hostname: "operad-test" }),
  );
  fire();
  await untilNodeState(store, "stopped");
  expect(binding.node.closeCount).toBe(1);
  await running.stop();
  expect(binding.node.closeCount).toBe(1);
});

test("a logout request in another process waits for the running source and reports success", async () => {
  const home = join(await tempRoot(), "home");
  mkdirSync(home);
  const store = testStore();
  const binding = new FakeBinding();
  const logs: string[] = [];
  const runtime = runningRuntime(home, store, binding, logs);
  await runtime.start();
  mkdirSync(join(home, "tailnet"), { recursive: true });
  writeFileSync(join(home, "tailnet", "tailscaled.state"), "node");
  writeControlRequest(home, "logout");
  const answer = waitForControlReply(home, "logout", { timeoutMs: 2_000 });
  await runtime.sync(runtimeSettings({ enabled: false }));
  expect((await answer)?.message).toBe("Tailscale forgot this node.");
  expect(binding.node.logoutCount).toBe(1);
  expect(existsSync(controlRequestPath(home))).toBe(false);
  expect(existsSync(controlReplyPath(home))).toBe(true);
  expect(nodeDataOf(store.get(NODE_TYPE, NODE_ID)?.data).state).toBe("stopped");
  await runtime.stop();
});

test("a logout failure reaches the waiting caller and is tried again on a later pass", async () => {
  const home = join(await tempRoot(), "home");
  mkdirSync(home);
  const store = testStore();
  const binding = new FakeBinding();
  binding.node.logoutFailures = 1;
  const logs: string[] = [];
  const now = { value: 1_000 };
  const runtime = runningRuntime(home, store, binding, logs, () => now.value);
  await runtime.start();
  mkdirSync(join(home, "tailnet"), { recursive: true });
  writeFileSync(join(home, "tailnet", "tailscaled.state"), "node");
  writeControlRequest(home, "logout");
  const answer = waitForControlReply(home, "logout", { timeoutMs: 2_000 });
  await runtime.sync(runtimeSettings({ enabled: false }));
  const reply = await answer;
  expect(reply?.ok).toBe(false);
  expect(reply?.message).toContain("state was kept");
  expect(binding.node.logoutCount).toBe(1);
  expect(existsSync(controlRequestPath(home))).toBe(true);
  expect(existsSync(join(home, "tailnet", "tailscaled.state"))).toBe(true);
  const kept = nodeDataOf(store.get(NODE_TYPE, NODE_ID)?.data);
  expect(kept.state).toBe("stopped");
  expect(kept.note).toContain("the control server is unreachable");

  await runtime.sync(runtimeSettings({ enabled: false }));
  expect(binding.node.logoutCount).toBe(1);
  now.value += 1_000;
  await runtime.sync(runtimeSettings({ enabled: false }));
  expect(binding.node.logoutCount).toBe(2);
  expect(existsSync(controlRequestPath(home))).toBe(false);
  await runtime.stop();
});

test("a logout that gets no answer says the request is still pending", async () => {
  const home = await tempRoot();
  writeFileSync(join(home, "tailnet-runtime.json"), `${JSON.stringify({ pid: process.pid })}\n`);
  let now = 0;
  const reply = await waitForControlReply(home, "logout", {
    timeoutMs: 5,
    clock: () => (now += 10),
    wait: async () => undefined,
  });
  expect(reply).toBeUndefined();
});
