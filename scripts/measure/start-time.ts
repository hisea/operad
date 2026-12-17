/**
 * Measures `bun bin/operad.ts serve` from spawn until the port answers HTTP
 * (401 from /mcp without a token), median of 10, cold and warm, on an empty
 * home and on a home with one project and 50 stored tasks.
 *
 * Cold is a fresh operad home AND a fresh user HOME per run, so Bun's
 * transpiler cache under $HOME/Library/Caches/bun is empty too. Warm uses the
 * same operad home already served once and a user HOME primed by one earlier
 * serve, so both the home and Bun's cache are warm. Both run a new Bun process;
 * OS page cache is left as the machine has it.
 *
 * Run: bun scripts/measure/start-time.ts
 */

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  copyHome,
  freePort,
  makeTempRoot,
  median,
  removePath,
  round,
  seedHome,
  spawnServe,
  stopServe,
  waitForServe,
} from "./lib.ts";

const RUNS = 10;

async function measureOne(home: string, userHome: string): Promise<number> {
  const port = await freePort();
  const started = performance.now();
  const child = spawnServe(home, port, userHome);
  try {
    await waitForServe(child, port);
    return performance.now() - started;
  } finally {
    await stopServe(child);
  }
}

interface ScenarioResult {
  readonly scenario: string;
  readonly kind: "cold" | "warm";
  readonly runsMs: readonly number[];
  readonly medianMs: number;
  readonly minMs: number;
  readonly maxMs: number;
}

function summarize(scenario: string, kind: "cold" | "warm", runsMs: readonly number[]): ScenarioResult {
  return {
    scenario,
    kind,
    runsMs: runsMs.map((value) => round(value)),
    medianMs: round(median(runsMs)),
    minMs: round(Math.min(...runsMs)),
    maxMs: round(Math.max(...runsMs)),
  };
}

async function main(): Promise<void> {
  const root = makeTempRoot("operad-measure-start-");
  const userHome = join(root, "user-home");
  mkdirSync(userHome, { recursive: true });
  try {
    const projectSettings = {
      queues: { default: { agents: ["fake"], places: 2 } },
      defaultQueue: "default",
      doneBy: "accept",
    };
    const agents = { fake: { sessions: 2, wallTimeSecs: 600, stallSecs: 600 } };

    const populatedTemplate = join(root, "populated-template");
    seedHome(populatedTemplate, { tasks: 50, projectSettings, agents, token: false });

    const results: ScenarioResult[] = [];

    const coldEmpty: number[] = [];
    for (let index = 0; index < RUNS; index += 1) {
      const home = join(root, `cold-empty-${index}`);
      const coldUserHome = join(root, `cold-empty-user-${index}`);
      mkdirSync(home, { recursive: true });
      mkdirSync(coldUserHome, { recursive: true });
      try {
        coldEmpty.push(await measureOne(home, coldUserHome));
      } finally {
        removePath(home);
        removePath(coldUserHome);
      }
    }
    results.push(summarize("empty home", "cold", coldEmpty));

    const warmEmpty = join(root, "warm-empty");
    mkdirSync(warmEmpty, { recursive: true });
    const warmEmptyUser = join(root, "warm-empty-user");
    mkdirSync(warmEmptyUser, { recursive: true });
    await measureOne(warmEmpty, warmEmptyUser);
    const warmEmptyRuns: number[] = [];
    for (let index = 0; index < RUNS; index += 1) {
      warmEmptyRuns.push(await measureOne(warmEmpty, warmEmptyUser));
    }
    results.push(summarize("empty home", "warm", warmEmptyRuns));

    const coldPopulated: number[] = [];
    for (let index = 0; index < RUNS; index += 1) {
      const home = join(root, `cold-populated-${index}`);
      const coldUserHome = join(root, `cold-populated-user-${index}`);
      copyHome(populatedTemplate, home);
      mkdirSync(coldUserHome, { recursive: true });
      try {
        coldPopulated.push(await measureOne(home, coldUserHome));
      } finally {
        removePath(home);
        removePath(coldUserHome);
      }
    }
    results.push(summarize("1 project + 50 stored tasks", "cold", coldPopulated));

    const warmPopulated = join(root, "warm-populated");
    copyHome(populatedTemplate, warmPopulated);
    const warmPopulatedUser = join(root, "warm-populated-user");
    mkdirSync(warmPopulatedUser, { recursive: true });
    await measureOne(warmPopulated, warmPopulatedUser);
    const warmPopulatedRuns: number[] = [];
    for (let index = 0; index < RUNS; index += 1) {
      warmPopulatedRuns.push(await measureOne(warmPopulated, warmPopulatedUser));
    }
    results.push(summarize("1 project + 50 stored tasks", "warm", warmPopulatedRuns));

    process.stdout.write(
      `${JSON.stringify({ runs: RUNS, bun: process.versions.bun, results }, undefined, 2)}\n`,
    );
    for (const result of results) {
      process.stdout.write(
        `${result.scenario} (${result.kind}): median ${result.medianMs} ms, range ${result.minMs}-${result.maxMs} ms\n`,
      );
    }
  } finally {
    removePath(root);
  }
}

await main();
