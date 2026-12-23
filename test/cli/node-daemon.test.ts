import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runDaemon } from "../../src/cli/node-daemon.ts";
import { makeKeyPair, NODE_HEARTBEAT_MS, NODE_MISSED_HEARTBEATS } from "../../src/connection/node-crypto.ts";
import { createJoinCode, loadServerKey, useJoinCode } from "../../src/connection/node-keys.ts";
import { startNodeLink } from "../../src/connection/node-link.ts";
import { COMMIT_FILE, sourceCommit, sourceCommitAsync } from "../../src/connection/node-version.ts";
import { openStore } from "../../src/store/index.ts";
import { cleanupTempRoots, manualClock, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const COMMIT = "c".repeat(40);
const SILENCE_MS = NODE_HEARTBEAT_MS * NODE_MISSED_HEARTBEATS;

describe("the daemon's own heartbeat and watch", () => {
  test("its heartbeats keep the node seen, a ping keeps it listening, and a silent server is left and dialled again", async () => {
    const root = await tempRoot("operad-server-");
    const store = openStore({ path: join(root, "store.sqlite") });
    const key = loadServerKey(root);
    const serverClock = manualClock();
    let now = 1_000_000;
    const link = startNodeLink({ store, key, version: { commit: COMMIT, root }, clock: serverClock, now: () => now, log: () => undefined });
    // As serve does: a quiet stream is not an idle connection.
    const listener: Bun.Server<undefined> = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 0, fetch: (request) => link.answer(request, () => listener.timeout(request, 0)) });
    const pair = makeKeyPair();
    useJoinCode(store, createJoinCode(store, "linux", now).code, pair.publicKey, now);

    const clock = manualClock();
    const lines: string[] = [];
    const stop = new AbortController();
    const ended = runDaemon({
      dir: await tempRoot(),
      config: { server: `http://127.0.0.1:${listener.port}`, node: "linux", serverKey: key.publicKey },
      privatePem: pair.privatePem,
      commit: COMMIT,
      clock,
      log: (line) => void lines.push(line),
      signal: stop.signal,
      agentVersions: () => Promise.resolve({}),
    });
    const live = (ms: number): number => clock.timers.filter((timer) => timer.live && timer.ms === ms).length;
    const online = (): boolean => link.nodes()[0]?.online === true;
    await clock.when(() => live(NODE_HEARTBEAT_MS) === 1 && live(SILENCE_MS) === 1);
    expect(online()).toBe(true);

    // A heartbeat on the daemon's clock reaches the server, which records when it saw the node.
    now += 20_000;
    clock.fireTimeoutsOf(NODE_HEARTBEAT_MS);
    await clock.when(() => live(NODE_HEARTBEAT_MS) === 1);
    expect(link.nodes()[0]).toMatchObject({ online: true, lastSeenAt: now });

    // A line from the server sets the daemon's watch again.
    const watchesBefore = clock.scheduled;
    serverClock.fireTimeoutsOf(NODE_HEARTBEAT_MS);
    await clock.when(() => clock.scheduled > watchesBefore && live(SILENCE_MS) === 1);

    // A server that says nothing for three heartbeats: the daemon leaves the connection and dials again after a second.
    clock.fireTimeoutsOf(SILENCE_MS);
    await clock.when(() => live(1_000) === 1);
    expect(lines).toContain("the server said nothing for too long");
    expect(lines).toContain("the connection to the server dropped");
    await serverClock.when(() => !online());
    clock.fireTimeoutsOf(1_000);
    await serverClock.when(online);

    stop.abort();
    expect(await ended).toEqual({ kind: "stopped" });
    link.stop();
    await listener.stop(true);
    store.close();
  });
});

describe("the version an unpacked copy runs", () => {
  test("is the commit written beside it, with no git folder", async () => {
    const root = await tempRoot("operad-copy-");
    writeFileSync(join(root, COMMIT_FILE), `${COMMIT}\n`);
    expect(sourceCommit(root)).toBe(COMMIT);
    expect(await sourceCommitAsync(root)).toBe(COMMIT);
  });

  test("is unknown when the file names no commit and there is no git folder", async () => {
    const root = await tempRoot("operad-copy-");
    writeFileSync(join(root, COMMIT_FILE), "not a commit\n");
    expect(sourceCommit(root)).toBeUndefined();
    const bare = await tempRoot("operad-copy-");
    mkdirSync(join(bare, "bin"));
    expect(sourceCommit(bare)).toBeUndefined();
    expect(await sourceCommitAsync(bare)).toBeUndefined();
  });

  test("is git's HEAD in a checkout", async () => {
    const root = await tempRoot("operad-checkout-");
    const git = (...args: string[]): string => {
      const done = Bun.spawnSync({ cmd: ["git", "-C", root, ...args], stdout: "pipe", stderr: "pipe" });
      if (done.exitCode !== 0) throw new Error(done.stderr.toString());
      return done.stdout.toString().trim();
    };
    git("init", "-q");
    writeFileSync(join(root, "a.txt"), "a\n");
    git("add", ".");
    git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "one");
    expect(sourceCommit(root)).toBe(git("rev-parse", "HEAD"));
    expect(await sourceCommitAsync(root)).toBe(git("rev-parse", "HEAD"));
    // An aborted read has no answer.
    expect(await sourceCommitAsync(root, AbortSignal.abort())).toBeUndefined();
  });
});
