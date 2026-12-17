/**
 * Measures the serve process's resident memory (RSS) and CPU time with `ps`:
 *  - idle for 60 s on a home with one project and 50 stored tasks;
 *  - while two fake-agent tasks run through prepare, work, check and merge.
 * The task project's prepare and check commands each sleep 2 s so the pipeline
 * has a measured window. One untracked serve primes Bun's runtime transpiler
 * cache under the temporary user HOME and then both measurements use the warm
 * cache. Only the main serve pid is
 * sampled; agent workers and command children are not.
 *
 * Run: bun scripts/measure/load.ts
 */

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  callTool,
  isRecord,
  makeTempRoot,
  median,
  removePath,
  round,
  runMeasurement,
  sampleProcess,
  seedHome,
  sleep,
  startServe,
  stopServe,
  type ProcessSample,
} from "./lib.ts";

const MIB = 1024 * 1024;
const IDLE_MS = 60_000;

function mib(bytes: number): number {
  return round(bytes / MIB, 1);
}

interface IdleResult {
  readonly durationMs: number;
  readonly samples: number;
  readonly rssMedianMiB: number;
  readonly rssMinMiB: number;
  readonly rssMaxMiB: number;
  readonly rssEndMiB: number;
  readonly cpuSeconds: number;
  readonly cpuPercentOfOneCore: number;
}

async function measureIdle(root: string, userHome: string): Promise<IdleResult> {
  const home = join(root, "idle-home");
  seedHome(home, {
    tasks: 50,
    projectSettings: {
      queues: { default: { agents: ["fake"], places: 2 } },
      defaultQueue: "default",
      doneBy: "accept",
    },
    agents: { fake: { sessions: 2, wallTimeSecs: 600, stallSecs: 600 } },
    token: false,
  });
  const started = await startServe(home, userHome);
  try {
    const begin = performance.now();
    const baseline = sampleProcess(started.child.pid);
    const rss: number[] = [baseline.rssBytes];
    for (;;) {
      const elapsed = performance.now() - begin;
      if (elapsed >= IDLE_MS) break;
      await sleep(Math.min(500, IDLE_MS - elapsed));
      rss.push(sampleProcess(started.child.pid).rssBytes);
    }
    const finished = sampleProcess(started.child.pid);
    const elapsed = performance.now() - begin;
    const cpuSeconds = Math.max(0, finished.cpuSeconds - baseline.cpuSeconds);
    return {
      durationMs: round(elapsed, 1),
      samples: rss.length,
      rssMedianMiB: mib(median(rss)),
      rssMinMiB: mib(Math.min(...rss)),
      rssMaxMiB: mib(Math.max(...rss)),
      rssEndMiB: mib(finished.rssBytes),
      cpuSeconds: round(cpuSeconds, 2),
      cpuPercentOfOneCore: round((cpuSeconds / (elapsed / 1000)) * 100, 3),
    };
  } finally {
    await stopServe(started.child);
  }
}

async function readEnded(
  body: ReadableStream<Uint8Array>,
  wanted: ReadonlySet<string>,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const ended = new Set<string>();
  try {
    while (ended.size < wanted.size) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error("the channel stream closed before the tasks ended");
      buffer += decoder.decode(chunk.value, { stream: true });
      for (;;) {
        const at = buffer.indexOf("\n\n");
        if (at < 0) break;
        const block = buffer.slice(0, at);
        buffer = buffer.slice(at + 2);
        if (!block.startsWith("data: ")) continue;
        const parsed: unknown = JSON.parse(block.slice(6));
        if (!isRecord(parsed) || !isRecord(parsed["params"])) continue;
        const meta = parsed["params"]["meta"];
        if (!isRecord(meta)) continue;
        const id = meta["id"];
        if (
          typeof id === "string" &&
          wanted.has(id) &&
          meta["reason"] === "ended" &&
          meta["state"] === "done"
        ) {
          ended.add(id);
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

interface TaskFlowResult {
  readonly wallMs: number;
  readonly samples: number;
  readonly rssBeforeMiB: number;
  readonly rssMedianMiB: number;
  readonly rssPeakMiB: number;
  readonly rssEndMiB: number;
  readonly cpuSeconds: number;
  readonly cpuPercentOfOneCore: number;
  readonly mergedFiles: readonly string[];
}

async function measureTaskFlow(root: string, userHome: string): Promise<TaskFlowResult> {
  const home = join(root, "flow-home");
  const seeded = seedHome(home, {
    tasks: 0,
    projectSettings: {
      prepare: ["sleep 2"],
      checks: ["sleep 2"],
      queues: { default: { agents: ["fake"], places: 2 } },
      defaultQueue: "default",
      doneBy: "checks",
      commandTimeoutSecs: 30,
      stallSecs: 60,
    },
    agents: { fake: { sessions: 2, wallTimeSecs: 300, stallSecs: 300 } },
    token: true,
  });
  if (seeded.token === undefined) throw new Error("the flow home has no token");
  const token = seeded.token;
  const started = await startServe(home, userHome);
  try {
    const baseline = sampleProcess(started.child.pid);
    const samples: ProcessSample[] = [];
    let finished = false;
    const monitor = (async (): Promise<void> => {
      while (!finished) {
        samples.push(sampleProcess(started.child.pid));
        await sleep(50);
      }
    })();

    let receipts: Record<string, unknown>[] = [];
    let wallMs = 0;
    let final = baseline;
    try {
      const begin = performance.now();
      receipts = await Promise.all([
        callTool(started.port, token, 1, "open_task", {
          project: "p",
          title: "flow one",
          text: "do flow one",
        }),
        callTool(started.port, token, 2, "open_task", {
          project: "p",
          title: "flow two",
          text: "do flow two",
        }),
      ]);
      const ids = receipts.map((receipt) => {
        const id = receipt["task"];
        if (typeof id !== "string") throw new Error("open_task gave no task id");
        return id;
      });
      const wanted = new Set(ids);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30_000);
      try {
        const response = await fetch(`http://127.0.0.1:${started.port}/mcp`, {
          method: "GET",
          headers: {
            authorization: `Bearer ${token}`,
            accept: "text/event-stream",
          },
          signal: controller.signal,
        });
        if (response.status !== 200 || response.body === null) {
          throw new Error(`the channel stream answered ${response.status}`);
        }
        await readEnded(response.body, wanted);
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
      wallMs = performance.now() - begin;
      final = sampleProcess(started.child.pid);
    } finally {
      finished = true;
      await monitor;
    }

    const allRss = [baseline.rssBytes, ...samples.map((sample) => sample.rssBytes), final.rssBytes];
    const cpuSeconds = Math.max(0, final.cpuSeconds - baseline.cpuSeconds);
    const states: string[] = [];
    for (const [index, receipt] of receipts.entries()) {
      const id = receipt["task"];
      if (typeof id !== "string") throw new Error("open_task gave no task id");
      const read = await callTool(started.port, token, 10 + index, "read_task", { task: id });
      const state = read["state"];
      if (typeof state !== "string") throw new Error(`task ${id} has no state`);
      states.push(state);
    }
    if (states.some((state) => state !== "done")) {
      throw new Error(`tasks did not all reach done: ${states.join(", ")}`);
    }
    const mainFiles = Bun.spawnSync({
      cmd: ["git", "-C", seeded.repo, "ls-tree", "-r", "--name-only", "main"],
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env },
    });
    if (mainFiles.exitCode !== 0) {
      throw new Error(`git ls-tree failed: ${mainFiles.stderr.toString()}`);
    }
    const mergedFiles = mainFiles.stdout
      .toString()
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("fake-") && line.endsWith(".md"));
    if (mergedFiles.length !== receipts.length) {
      throw new Error(`expected ${receipts.length} merged fake files, found ${mergedFiles.length}`);
    }
    return {
      wallMs: round(wallMs, 1),
      samples: allRss.length,
      rssBeforeMiB: mib(baseline.rssBytes),
      rssMedianMiB: mib(median(allRss)),
      rssPeakMiB: mib(Math.max(...allRss)),
      rssEndMiB: mib(final.rssBytes),
      cpuSeconds: round(cpuSeconds, 2),
      cpuPercentOfOneCore: round((cpuSeconds / (wallMs / 1000)) * 100, 3),
      mergedFiles,
    };
  } finally {
    await stopServe(started.child);
  }
}

async function main(): Promise<void> {
  const root = makeTempRoot("operad-measure-load-");
  const userHome = join(root, "user-home");
  mkdirSync(userHome, { recursive: true });
  try {
    const primeHome = join(root, "prime-home");
    mkdirSync(primeHome, { recursive: true });
    const prime = await startServe(primeHome, userHome);
    await stopServe(prime.child);
    const idle = await measureIdle(root, userHome);
    const tasks = await measureTaskFlow(root, userHome);
    process.stdout.write(
      `${JSON.stringify({ bun: process.versions.bun, idle, tasks }, undefined, 2)}\n`,
    );
  } finally {
    removePath(root);
  }
}

await runMeasurement("load", main);
