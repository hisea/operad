/**
 * A node that is not settled yet (waiting for a login finished in a browser,
 * or starting) is read again on the injected timers until it runs, and then
 * serves the tailnet without anything a person does.
 */

import { afterAll, afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  FOLLOW_FAST_FOR_MS,
  FOLLOW_MS,
  FOLLOW_SLOW_MS,
  NODE_ID,
  NODE_TYPE,
  nodeDataOf,
  runtimeMarkerPath,
  startTailnet,
  tailnetUrlFor,
  type RunningTailnet,
  type TailscaleStatus,
} from "../../../src/connection/tailnet/index.ts";
import type { Store } from "../../../src/index.ts";
import { cleanupTempRoots, manualClock, tempRoot, waitUntil, type ManualClock } from "../../support.ts";
import { FakeBinding, testStore, type FakeNode } from "./support.ts";

const open: RunningTailnet[] = [];
afterEach(async () => {
  for (const tailnet of open.splice(0)) await tailnet.stop();
});
afterAll(cleanupTempRoots);

const LINK = "https://login.example.test/a";

const RUNNING: TailscaleStatus = {
  backend: "Running",
  tailnetName: "example.ts.net",
  dnsSuffix: "example.ts.net",
  selfName: "operad-test",
  selfDnsName: "operad-test.example.ts.net",
  selfAddresses: ["100.64.0.7"],
  selfUserId: 7,
  selfLogin: "owner@example.com",
};

interface World {
  readonly home: string;
  readonly store: Store;
  readonly node: FakeNode;
  readonly timers: ManualClock;
  readonly tailnet: RunningTailnet;
}

async function world(first: TailscaleStatus): Promise<World> {
  const home = await tempRoot();
  writeFileSync(join(home, "tailnet.json"), `${JSON.stringify({ enabled: true, hostname: "operad-test" })}\n`);
  const store = testStore();
  const binding = new FakeBinding();
  binding.node.currentStatus = first;
  const timers = manualClock();
  const tailnet = await startTailnet({
    home,
    store,
    logger: { write: async (text) => text },
    binding,
    platform: "darwin",
    clock: () => timers.now(),
    timers,
    target: async () => ({ target: { host: "127.0.0.1", port: 8765 } }),
  });
  open.push(tailnet);
  return { home, store, node: binding.node, timers, tailnet };
}

function stored(w: World) {
  return nodeDataOf(w.store.get(NODE_TYPE, NODE_ID)?.data);
}

function marker(w: World): unknown {
  return JSON.parse(readFileSync(runtimeMarkerPath(w.home), "utf8"));
}

/** The follow timers armed now, by their delay. */
function armed(w: World): number[] {
  return w.timers.timers.filter((timer) => timer.live).map((timer) => timer.ms);
}

/** Fires the armed follow read and waits until it has read the node once more. */
async function readAgain(w: World): Promise<void> {
  const reads = w.node.statuses.length;
  expect(w.timers.fireTimeouts()).toBe(1);
  await waitUntil(() => w.node.statuses.length > reads);
  // The read publishes and arms the next one in the same queued pass; the
  // next call into the runtime waits for that pass.
  await w.tailnet.status();
}

test("a login finished in the browser is followed: running, serve set once, the marker and the view say running", async () => {
  const w = await world({ backend: "NeedsLogin" });
  expect(w.node.loginCount).toBe(1);
  expect(stored(w)).toMatchObject({ state: "needs login", authUrl: LINK });
  expect(armed(w)).toEqual([FOLLOW_MS]);
  // Still waiting: nothing changes, and it is read again.
  await readAgain(w);
  expect(stored(w).state).toBe("needs login");
  expect(armed(w)).toEqual([FOLLOW_MS]);
  // The person logs in in the browser.
  w.node.currentStatus = RUNNING;
  await readAgain(w);
  expect(stored(w)).toMatchObject({
    state: "running",
    selfName: "operad-test.example.ts.net",
    selfAddress: "100.64.0.7",
    url: "http://operad-test.example.ts.net",
  });
  expect(stored(w).authUrl).toBeUndefined();
  expect(w.node.serveConfigs).toHaveLength(1);
  expect(marker(w)).toMatchObject({ state: "running", url: "http://operad-test.example.ts.net" });
  expect(tailnetUrlFor(w.home)).toBe("http://operad-test.example.ts.net");
  expect(await w.tailnet.status()).toMatchObject({
    enabled: true,
    state: "running",
    address: "100.64.0.7",
  });
  // A running node is settled: no more reads, and serve is not set again.
  expect(armed(w)).toEqual([]);
  await w.tailnet.runtime.login();
  expect(w.node.serveConfigs).toHaveLength(1);
});

test("a node turned off and on that is starting keeps its last state and is followed until it runs", async () => {
  const w = await world(RUNNING);
  expect(stored(w).state).toBe("running");
  expect(await w.tailnet.setEnabled(false)).toMatchObject({ enabled: false, state: "stopped" });
  w.node.currentStatus = { backend: "Starting" };
  expect(await w.tailnet.setEnabled(true)).toMatchObject({ enabled: true, state: "stopped" });
  // Starting is not a state a person reads: the last one shown stays.
  expect(stored(w)).toMatchObject({ enabled: true, state: "stopped" });
  expect(armed(w)).toEqual([FOLLOW_MS]);
  w.node.currentStatus = { backend: "NoState" };
  await readAgain(w);
  expect(stored(w).state).toBe("stopped");
  w.node.currentStatus = RUNNING;
  await readAgain(w);
  expect(stored(w)).toMatchObject({ enabled: true, state: "running", selfAddress: "100.64.0.7" });
  expect(marker(w)).toMatchObject({ state: "running" });
  expect(w.node.serveConfigs.filter((config) => Object.keys(config).length > 0)).toHaveLength(2);
  expect(armed(w)).toEqual([]);
});

test("a node starting after a login in the browser still shows the login, not stopped", async () => {
  const w = await world({ backend: "NeedsLogin", authUrl: LINK });
  expect(stored(w).state).toBe("needs login");
  w.node.currentStatus = { backend: "Starting" };
  await readAgain(w);
  expect(stored(w).state).toBe("needs login");
  w.node.currentStatus = RUNNING;
  await readAgain(w);
  expect(stored(w).state).toBe("running");
});

test("the reads slow down after a few minutes of waiting", async () => {
  const w = await world({ backend: "NeedsLogin", authUrl: LINK });
  expect(armed(w)).toEqual([FOLLOW_MS]);
  w.timers.advance(FOLLOW_FAST_FOR_MS - FOLLOW_MS);
  await w.tailnet.status();
  w.timers.advance(FOLLOW_MS);
  await waitUntil(() => armed(w).length === 1);
  await w.tailnet.status();
  expect(armed(w)).toEqual([FOLLOW_SLOW_MS]);
});

test("closing the runtime stops the reads", async () => {
  const w = await world({ backend: "NeedsLogin", authUrl: LINK });
  expect(armed(w)).toEqual([FOLLOW_MS]);
  const reads = w.node.statuses.length;
  await w.tailnet.stop();
  expect(armed(w)).toEqual([]);
  expect(w.timers.fireTimeouts()).toBe(0);
  expect(w.node.statuses.length).toBe(reads);
});

test("turning the node off stops the reads", async () => {
  const w = await world({ backend: "NeedsLogin", authUrl: LINK });
  expect(armed(w)).toEqual([FOLLOW_MS]);
  await w.tailnet.setEnabled(false);
  expect(armed(w)).toEqual([]);
});

test("a login asked for by a person configures serve when the node already runs", async () => {
  const w = await world({ backend: "NeedsLogin", authUrl: LINK });
  w.node.currentStatus = RUNNING;
  expect(await w.tailnet.runtime.login()).toBe("Tailscale is running.");
  expect(w.node.serveConfigs).toHaveLength(1);
  expect(stored(w).state).toBe("running");
  expect(marker(w)).toMatchObject({ state: "running" });
  expect(armed(w)).toEqual([]);
});

test("a running node whose login expired is followed until it runs again, and serves again", async () => {
  const w = await world(RUNNING);
  expect(w.node.serveConfigs).toHaveLength(1);
  expect(armed(w)).toEqual([]);
  w.node.currentStatus = { ...RUNNING, backend: "NeedsLogin", authUrl: LINK };
  expect(await w.tailnet.runtime.login()).toBe(`Log in to Tailscale: ${LINK}`);
  expect(stored(w).state).toBe("needs login");
  expect(marker(w)).toMatchObject({ state: "needs login" });
  expect(armed(w)).toEqual([FOLLOW_MS]);
  w.node.currentStatus = RUNNING;
  await readAgain(w);
  expect(stored(w).state).toBe("running");
  expect(w.node.serveConfigs).toHaveLength(2);
  expect(armed(w)).toEqual([]);
});

test("a node that was starting and settles on a login with no link asks for one", async () => {
  const w = await world({ backend: "Starting" });
  expect(w.node.loginCount).toBe(0);
  w.node.currentStatus = { backend: "NeedsLogin" };
  await readAgain(w);
  await waitUntil(() => stored(w).authUrl === LINK);
  expect(w.node.loginCount).toBe(1);
  expect(stored(w).state).toBe("needs login");
});

test("a login link is asked for once while the node waits, not on every read", async () => {
  const w = await world({ backend: "Starting" });
  // A control server slow to give the link: the node still needs a login with none.
  w.node.loginInteractive = async () => {
    w.node.loginCount += 1;
  };
  w.node.currentStatus = { backend: "NeedsLogin" };
  await readAgain(w);
  await waitUntil(() => w.node.loginCount === 1);
  await w.tailnet.status();
  await readAgain(w);
  await readAgain(w);
  expect(w.node.loginCount).toBe(1);
});

test("a login that expires again after running asks for a new link", async () => {
  const w = await world(RUNNING);
  const on = { enabled: true, hostname: "operad-test", controlUrl: undefined, allowUsers: [] };
  w.node.loginInteractive = async () => {
    w.node.loginCount += 1;
    w.node.currentStatus = { backend: "NeedsLogin", authUrl: LINK };
  };
  for (const count of [1, 2]) {
    w.node.currentStatus = { backend: "NeedsLogin" };
    await w.tailnet.runtime.sync(on);
    await readAgain(w);
    await waitUntil(() => w.node.loginCount === count && stored(w).authUrl === LINK);
    w.node.currentStatus = RUNNING;
    await readAgain(w);
    expect(stored(w).state).toBe("running");
  }
});

test("a node that becomes stopped while it is followed is not read again", async () => {
  const w = await world({ backend: "NeedsLogin", authUrl: LINK });
  expect(armed(w)).toEqual([FOLLOW_MS]);
  w.node.currentStatus = { backend: "Stopped" };
  await readAgain(w);
  expect(armed(w)).toEqual([]);
});

test("a follow read that fails is followed by another", async () => {
  const w = await world({ backend: "NeedsLogin", authUrl: LINK });
  const status = w.node.status.bind(w.node);
  let failed = 0;
  w.node.status = async () => {
    failed += 1;
    throw new Error("the node is not answering");
  };
  expect(w.timers.fireTimeouts()).toBe(1);
  await waitUntil(() => failed === 1);
  await w.tailnet.status();
  expect(armed(w)).toEqual([FOLLOW_MS]);
  w.node.status = status;
  w.node.currentStatus = RUNNING;
  await readAgain(w);
  expect(armed(w)).toEqual([]);
});

test("a login a person asked for is not asked for again by the follow read, and a failed ask keeps reading", async () => {
  const w = await world(RUNNING);
  expect(armed(w)).toEqual([]);
  w.node.currentStatus = { backend: "NeedsLogin" };
  w.node.loginInteractive = async () => {
    w.node.loginCount += 1;
    throw new Error("the control server is unreachable");
  };
  expect(await w.tailnet.runtime.login()).toStartWith("Tailscale could not show a login link");
  expect(w.node.loginCount).toBe(1);
  expect(armed(w)).toEqual([FOLLOW_MS]);
  await readAgain(w);
  expect(w.node.loginCount).toBe(1);
});
