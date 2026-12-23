import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OperadApiError, readEvents, type ChangeEvent } from "../../desktop/src/api/operad-api.ts";
import {
  fingerprintOf,
  makeKeyPair,
  NODE_HEARTBEAT_MS,
  NODE_MISSED_HEARTBEATS,
  NODE_PATHS,
  NODE_SESSION_HEADER,
  nodeProofText,
  randomId,
  serverAddressProblem,
  signText,
  verifyText,
  type Challenge,
} from "../../src/connection/node-crypto.ts";
import { createJoinCode, JOIN_CODE_OBJECT_TYPE, JOIN_CODE_TTL_MS, loadServerKey, type ServerKey } from "../../src/connection/node-keys.ts";
import { openStore } from "../../src/store/index.ts";
import { CHALLENGE_TTL_MS, codeArchive, startNodeLink, type NodeLink } from "../../src/connection/node-link.ts";
import { NodeRefusal, openConnection, type Connection, type NodeConfig } from "../../src/cli/node-daemon.ts";
import { cleanupTempRoots, manualClock, tempRoot, type ManualClock } from "../support.ts";
import { httpFixture, raw, type HttpFixture } from "./http-support.ts";

afterAll(cleanupTempRoots);

/** A git repository with one commit, as the server's own source. */
async function versionRepo(): Promise<{ readonly root: string; readonly commit: string }> {
  const root = await tempRoot("operad-version-");
  const git = (...args: string[]): string => {
    const done = Bun.spawnSync({ cmd: ["git", "-C", root, ...args], stdout: "pipe", stderr: "pipe" });
    if (done.exitCode !== 0) throw new Error(done.stderr.toString());
    return done.stdout.toString().trim();
  };
  git("init", "-q");
  writeFileSync(join(root, "hello.txt"), "the server's code\n");
  git("add", "hello.txt");
  git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "one");
  return { root, commit: git("rev-parse", "HEAD") };
}

interface World {
  readonly f: HttpFixture;
  readonly link: NodeLink;
  readonly clock: ManualClock;
  readonly key: ServerKey;
  readonly commit: string;
  setNow(value: number): void;
  now(): number;
  readonly logged: string[];
}

async function world(): Promise<World> {
  const clock = manualClock();
  const version = await versionRepo();
  const keyHome = await tempRoot("operad-key-");
  const key = loadServerKey(keyHome);
  let now = 1_000_000;
  let link: NodeLink | undefined;
  const f = await httpFixture({}, [], undefined, (store, log) => {
    link = startNodeLink({ store, key, version, clock, now: () => now, log });
    return link;
  });
  if (link === undefined) throw new Error("no link");
  return {
    f,
    link,
    clock,
    key,
    commit: version.commit,
    setNow: (value) => {
      now = value;
    },
    now: () => now,
    logged: f.logged,
  };
}

/** A node that joined with a join code: its settings and its private key. */
async function joined(w: World, node = "linux"): Promise<{ readonly config: NodeConfig; readonly privatePem: string }> {
  const { code } = createJoinCode(w.f.store, node, w.now());
  const keys = makeKeyPair();
  const response = await fetch(`${w.f.server.origin}${NODE_PATHS.join}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, publicKey: keys.publicKey }),
  });
  expect(response.status).toBe(200);
  const answer = (await response.json()) as Record<string, unknown>;
  // The node gets the server's public key and its name: no token of any kind.
  expect(Object.keys(answer).sort()).toEqual(["node", "serverKey"]);
  expect(answer.serverKey).toBe(w.key.publicKey);
  return { config: { server: w.f.server.origin, node, serverKey: w.key.publicKey }, privatePem: keys.privatePem };
}

async function challengeFor(w: World, node: string): Promise<Challenge> {
  const response = await fetch(`${w.f.server.origin}${NODE_PATHS.challenge}`, {
    method: "POST",
    body: JSON.stringify({ node, nonce: randomId() }),
  });
  return ((await response.json()) as { challenge: Challenge }).challenge;
}

function connectWith(w: World, body: Record<string, unknown>): Promise<Response> {
  return fetch(`${w.f.server.origin}${NODE_PATHS.connect}`, { method: "POST", body: JSON.stringify(body) });
}

function heartbeat(w: World, connection: Connection): Promise<Response> {
  return fetch(`${w.f.server.origin}${NODE_PATHS.heartbeat}`, { method: "POST", headers: { [NODE_SESSION_HEADER]: connection.session } });
}

async function refusedStatus(promise: Promise<unknown>): Promise<number> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof OperadApiError) return error.status;
    throw error;
  }
  throw new Error("not refused");
}

describe("a worker node's key", () => {
  test("signs a challenge that only its public key verifies, and a fingerprint reads as ssh's", () => {
    const pair = makeKeyPair();
    const other = makeKeyPair();
    const challenge: Challenge = { nonce: randomId(), server: "SHA256:x", time: 5 };
    const signature = signText(pair.privatePem, nodeProofText("linux", challenge));
    expect(verifyText(pair.publicKey, nodeProofText("linux", challenge), signature)).toBe(true);
    expect(verifyText(other.publicKey, nodeProofText("linux", challenge), signature)).toBe(false);
    expect(verifyText(pair.publicKey, nodeProofText("mac", challenge), signature)).toBe(false);
    expect(fingerprintOf(pair.publicKey)).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
  });

  test("plain http is refused unless it is this machine's loopback", () => {
    expect(serverAddressProblem("https://mac.example.ts.net")).toBeUndefined();
    expect(serverAddressProblem("http://127.0.0.1:8766")).toBeUndefined();
    expect(serverAddressProblem("http://192.168.1.20:8766")).toContain("plain http is refused");
    expect(serverAddressProblem("http://mac.example.ts.net")).toContain("plain http is refused");
  });
});

describe("the worker node endpoint", () => {
  test("a joined node connects, is online with its version and ready, and the apps list it", async () => {
    const w = await world();
    const node = await joined(w);
    expect((await w.f.api.listWorkerNodes()).nodes).toEqual([
      { name: "linux", fingerprint: expect.stringMatching(/^SHA256:/), joinedAt: w.now(), online: false, ready: false },
    ]);
    const connection = await openConnection(node.config, node.privatePem, w.commit);
    expect(connection.commit).toBe(w.commit);
    expect(connection.heartbeatMs).toBe(NODE_HEARTBEAT_MS);
    const listed = (await w.f.api.listWorkerNodes()).nodes[0];
    expect(listed).toMatchObject({ name: "linux", online: true, ready: true, version: w.commit, lastSeenAt: w.now() });
    connection.close();
    await w.f.stop();
  });

  test("a node on another version is connected but not ready for work", async () => {
    const w = await world();
    const node = await joined(w);
    const connection = await openConnection(node.config, node.privatePem, "0".repeat(40));
    expect(connection.commit).toBe(w.commit);
    expect(w.link.nodes()[0]).toMatchObject({ online: true, ready: false, version: "0".repeat(40) });
    connection.close();
    await w.f.stop();
  });

  test("a challenge works once: a replay is refused", async () => {
    const w = await world();
    const node = await joined(w);
    const challenge = await challengeFor(w, "linux");
    const body = { node: "linux", nonce: challenge.nonce, signature: signText(node.privatePem, nodeProofText("linux", challenge)), commit: w.commit };
    const first = await connectWith(w, body);
    expect(first.status).toBe(200);
    const again = await connectWith(w, body);
    expect(again.status).toBe(401);
    expect(await again.json()).toEqual({ message: "the challenge is not known or was used already" });
    await first.body?.cancel();
    await w.f.stop();
  });

  test("an old challenge is refused on the injected clock", async () => {
    const w = await world();
    const node = await joined(w);
    const challenge = await challengeFor(w, "linux");
    w.setNow(w.now() + CHALLENGE_TTL_MS + 1);
    const response = await connectWith(w, { node: "linux", nonce: challenge.nonce, signature: signText(node.privatePem, nodeProofText("linux", challenge)), commit: w.commit });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ message: "the challenge is too old" });
    await w.f.stop();
  });

  test("another key, or a challenge asked for another node, is refused", async () => {
    const w = await world();
    await joined(w);
    const stranger = makeKeyPair();
    const challenge = await challengeFor(w, "linux");
    const forged = await connectWith(w, { node: "linux", nonce: challenge.nonce, signature: signText(stranger.privatePem, nodeProofText("linux", challenge)), commit: w.commit });
    expect(forged.status).toBe(401);
    const other = await challengeFor(w, "mac");
    const swapped = await connectWith(w, { node: "linux", nonce: other.nonce, signature: signText(stranger.privatePem, nodeProofText("linux", other)), commit: w.commit });
    expect(swapped.status).toBe(401);
    expect(w.link.nodes()[0]?.online).toBe(false);
    await w.f.stop();
  });

  test("the node refuses a server whose key is not the one it pinned", async () => {
    const w = await world();
    const node = await joined(w);
    const impostor = makeKeyPair();
    const pinnedElsewhere = { ...node.config, serverKey: impostor.publicKey };
    let refused: unknown;
    try {
      await openConnection(pinnedElsewhere, node.privatePem, w.commit);
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(NodeRefusal);
    expect(String(refused)).toContain("is not the server this node joined");
    expect(w.link.nodes()[0]?.online).toBe(false);
    await w.f.stop();
  });

  test("a node is offline once its heartbeats stop, on the injected clock", async () => {
    const w = await world();
    const node = await joined(w);
    const connection = await openConnection(node.config, node.privatePem, w.commit);
    w.setNow(w.now() + 5_000);
    expect((await heartbeat(w, connection)).status).toBe(204);
    expect(w.link.nodes()[0]).toMatchObject({ online: true, lastSeenAt: w.now() });
    expect(w.clock.fireTimeoutsOf(NODE_HEARTBEAT_MS * NODE_MISSED_HEARTBEATS)).toBe(1);
    expect(w.link.nodes()[0]).toMatchObject({ online: false, ready: false, lastSeenAt: w.now() });
    expect(w.logged).toContain("worker node linux: offline (no heartbeat)");
    // The stream ends and a heartbeat of the old session is refused.
    expect((await connection.lines.next()).done).toBe(true);
    expect((await heartbeat(w, connection)).status).toBe(404);
    await w.f.stop();
  });

  test("the server writes to a quiet stream at each heartbeat", async () => {
    const w = await world();
    const node = await joined(w);
    const connection = await openConnection(node.config, node.privatePem, w.commit);
    expect(w.clock.fireTimeoutsOf(NODE_HEARTBEAT_MS)).toBe(1);
    expect((await connection.lines.next()).value).toEqual({ type: "ping" });
    connection.close();
    await w.f.stop();
  });

  test("removing a node in the apps deletes its key and drops its connection at once", async () => {
    const w = await world();
    const node = await joined(w);
    const connection = await openConnection(node.config, node.privatePem, w.commit);
    const removed = await w.f.api.removeWorkerNode("linux");
    expect(removed).toMatchObject({ name: "linux", online: false });
    expect((await connection.lines.next()).done).toBe(true);
    expect((await heartbeat(w, connection)).status).toBe(404);
    expect((await w.f.api.listWorkerNodes()).nodes).toEqual([]);
    let refused: unknown;
    try {
      await openConnection(node.config, node.privatePem, w.commit);
    } catch (error) {
      refused = error;
    }
    expect(String(refused)).toContain("the node is not known or its signature does not hold");
    expect(await refusedStatus(w.f.api.removeWorkerNode("linux"))).toBe(404);
    await w.f.stop();
  });

  test("the change stream is told to read the queues when a node connects, is seen, goes away or is removed", async () => {
    const w = await world();
    const node = await joined(w);
    const abort = new AbortController();
    const response = await w.f.api.changeEvents(undefined, abort.signal);
    const events = readEvents<ChangeEvent>(response);
    const nextQueues = async (): Promise<void> => {
      for (;;) {
        const result = await events.next();
        if (result.done === true) throw new Error("the change stream ended");
        if (result.value.data.type === "queues") {
          expect(result.value.data).toEqual({ type: "queues" });
          return;
        }
      }
    };
    try {
      const connection = await openConnection(node.config, node.privatePem, w.commit);
      await nextQueues();
      // Within the store's write interval only the node link's own watcher sees this sight.
      w.setNow(w.now() + 5_000);
      expect((await heartbeat(w, connection)).status).toBe(204);
      await nextQueues();
      connection.close();
      await nextQueues();
      const again = await openConnection(node.config, node.privatePem, w.commit);
      await nextQueues();
      expect(await w.f.api.removeWorkerNode("linux")).toMatchObject({ name: "linux", online: false });
      await nextQueues();
      again.close();
    } finally {
      abort.abort();
      await w.f.stop();
    }
  });

  test("a node reaches neither MCP nor the apps' resources", async () => {
    const w = await world();
    const node = await joined(w);
    const connection = await openConnection(node.config, node.privatePem, w.commit);
    // The only secret a connected node holds besides its key is its session; neither opens anything else.
    for (const secret of [connection.session, node.privatePem.replace(/\s+/g, "")]) {
      const mcp = await raw(w.f, "POST", "/mcp", secret, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
      expect(mcp.status).toBe(401);
      const tasks = await raw(w.f, "GET", "/v1/worker-nodes", secret);
      expect(tasks.status).toBe(401);
    }
    connection.close();
    await w.f.stop();
  });

  test("a connected node takes only the server's own version", async () => {
    const w = await world();
    const node = await joined(w);
    const connection = await openConnection(node.config, node.privatePem, "0".repeat(40));
    const at = (commit: string, session?: string): Promise<Response> =>
      fetch(`${w.f.server.origin}${NODE_PATHS.source}?commit=${commit}`, { headers: session === undefined ? {} : { [NODE_SESSION_HEADER]: session } });
    const tar = await at(w.commit, connection.session);
    expect(tar.status).toBe(200);
    expect(new TextDecoder().decode(await tar.arrayBuffer())).toContain("the server's code");
    expect((await at("1".repeat(40), connection.session)).status).toBe(404);
    expect((await at(w.commit)).status).toBe(404);
    connection.close();
    await w.f.stop();
  });
});

describe("join codes in the running server", () => {
  test("an expired code goes when the server starts and once per code lifetime after, on the injected clock", async () => {
    const root = await tempRoot("operad-codes-");
    const store = openStore({ path: join(root, "store.sqlite") });
    const clock = manualClock();
    let now = 1_000_000;
    const codes = (): number => store.list(JOIN_CODE_OBJECT_TYPE, { limit: 100 }).objects.length;
    createJoinCode(store, "old", now);
    now += JOIN_CODE_TTL_MS + 1;
    const link = startNodeLink({ store, key: loadServerKey(root), version: undefined, clock, now: () => now, log: () => undefined });
    try {
      expect(codes()).toBe(0);
      createJoinCode(store, "linux", now);
      clock.fireTimeoutsOf(JOIN_CODE_TTL_MS);
      expect(codes()).toBe(1);
      now += JOIN_CODE_TTL_MS + 1;
      clock.fireTimeoutsOf(JOIN_CODE_TTL_MS);
      expect(codes()).toBe(0);
    } finally {
      link.stop();
      store.close();
    }
  });
});

describe("the code a node takes", () => {
  test("from a server the desktop app carries is its folder, without its Bun, packages and library", async () => {
    const root = await tempRoot("operad-carried-");
    for (const folder of ["src/connection/tailnet/native", "node_modules/pi", "bin"]) mkdirSync(join(root, folder), { recursive: true });
    for (const file of ["server.json", "bun", "bin/operad.ts", "node_modules/pi/index.js", "src/connection/tailnet/native/lib.dylib"]) {
      writeFileSync(join(root, file), file === "server.json" ? JSON.stringify({ version: "1.0.0" }) : file);
    }
    const listing = Bun.spawn({ cmd: ["tar", "-tf", "-"], stdin: codeArchive({ commit: "0".repeat(40), root }), stdout: "pipe" });
    const names = (await new Response(listing.stdout).text()).split("\n").map((name) => name.replace(/^\.\//, ""));
    expect(await listing.exited).toBe(0);
    expect(names).toContain("bin/operad.ts");
    expect(names).toContain("server.json");
    expect(names.filter((name) => name === "bun" || name.startsWith("node_modules") || name.startsWith("src/connection/tailnet/native"))).toEqual([]);
  });
});
