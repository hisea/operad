/**
 * Measures what would ship: the Bun binary, a `bun build --compile` of
 * bin/operad.ts, the src tree and the agents module's TypeScript footprint.
 * Also records the installed agent library directories used by the report.
 *
 * Run: bun scripts/measure/size.ts
 */

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  BUN,
  REPO_ROOT,
  makeTempRoot,
  removePath,
  round,
  runMeasurement,
} from "./lib.ts";

const MIB = 1024 * 1024;
const KIB = 1024;

interface TreeSize {
  readonly files: number;
  readonly bytes: number;
  readonly tsFiles: number;
  readonly tsBytes: number;
  readonly tsLines: number;
}

function countLines(text: string): number {
  if (text.length === 0) return 0;
  let lines = 1;
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) lines += 1;
  }
  return text.endsWith("\n") ? lines - 1 : lines;
}

function treeSize(root: string, withTsLines = true): TreeSize {
  let files = 0;
  let bytes = 0;
  let tsFiles = 0;
  let tsBytes = 0;
  let tsLines = 0;
  const visit = (path: string): void => {
    if (!existsSync(path)) return;
    let entries;
    try {
      entries = readdirSync(path, { withFileTypes: true, encoding: "utf8" });
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) {
        visit(child);
        continue;
      }
      if (!entry.isFile()) continue;
      let size: number;
      try {
        size = statSync(child).size;
      } catch {
        continue;
      }
      files += 1;
      bytes += size;
      if (entry.name.endsWith(".ts")) {
        tsFiles += 1;
        tsBytes += size;
        if (withTsLines) tsLines += countLines(readFileSync(child, "utf8"));
      }
    }
  };
  visit(root);
  return { files, bytes, tsFiles, tsBytes, tsLines };
}

function subdirectories(root: string): string[] {
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

interface CompileResult {
  readonly ok: boolean;
  readonly timeMs: number;
  readonly bytes?: number;
  readonly stdout: string;
  readonly stderr: string;
}

function measureCompile(): CompileResult {
  const outputRoot = makeTempRoot("operad-measure-build-");
  const output = join(outputRoot, "operad");
  try {
    const started = performance.now();
    const result = Bun.spawnSync({
      cmd: [BUN, "build", "--compile", "bin/operad.ts", "--outfile", output],
      cwd: REPO_ROOT,
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env },
    });
    const timeMs = performance.now() - started;
    const ok = result.exitCode === 0 && existsSync(output);
    return {
      ok,
      timeMs: round(timeMs, 1),
      ...(ok ? { bytes: statSync(output).size } : {}),
      stdout: result.stdout.toString().trim(),
      stderr: result.stderr.toString().trim(),
    };
  } finally {
    removePath(outputRoot);
  }
}

function main(): void {
  const bunPath = realpathSync(process.execPath);
  const bunBytes = statSync(bunPath).size;
  const revision = Bun.spawnSync({
    cmd: [BUN, "--revision"],
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env },
  }).stdout.toString().trim();

  const srcRoot = resolve(REPO_ROOT, "src");
  const src = treeSize(srcRoot);
  const modules: Record<string, TreeSize> = {};
  for (const name of subdirectories(srcRoot)) {
    modules[name] = treeSize(join(srcRoot, name));
  }

  const agentsRoot = join(srcRoot, "agents");
  const agents = treeSize(agentsRoot);
  const agentGroups: Record<string, TreeSize> = {};
  for (const name of subdirectories(agentsRoot)) {
    agentGroups[name] = treeSize(join(agentsRoot, name));
  }
  const rootFiles = readdirSync(agentsRoot, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => entry.name)
    .sort();
  let agentRootLines = 0;
  for (const name of rootFiles) {
    agentRootLines += countLines(readFileSync(join(agentsRoot, name), "utf8"));
  }

  const packageSizes: Record<string, number | undefined> = {
    "@anthropic-ai/claude-agent-sdk": treeSize(
      join(REPO_ROOT, "node_modules/@anthropic-ai/claude-agent-sdk"),
      false,
    ).bytes,
    "@earendil-works/pi-coding-agent": treeSize(
      join(REPO_ROOT, "node_modules/@earendil-works/pi-coding-agent"),
      false,
    ).bytes,
  };
  const piScope = join(REPO_ROOT, "node_modules/@earendil-works");
  let piScopeBytes = 0;
  for (const name of subdirectories(piScope)) {
    piScopeBytes += treeSize(join(piScope, name), false).bytes;
  }

  const compile = measureCompile();
  const report = {
    bun: {
      version: process.versions.bun,
      revision,
      binaryBytes: bunBytes,
      binaryMiB: round(bunBytes / MIB, 1),
    },
    compiled: {
      ...compile,
      ...(compile.bytes === undefined
        ? {}
        : { mib: round(compile.bytes / MIB, 1), kib: round(compile.bytes / KIB, 0) }),
    },
    src: {
      ...src,
      mib: round(src.bytes / MIB, 2),
      modules,
    },
    agents: {
      ...agents,
      kib: round(agents.bytes / KIB, 0),
      rootTsFiles: rootFiles,
      rootTsLines: agentRootLines,
      groups: agentGroups,
      packageBytes: packageSizes,
      piScopeBytes,
      piScopeMiB: round(piScopeBytes / MIB, 1),
    },
  };
  process.stdout.write(`${JSON.stringify(report, undefined, 2)}\n`);
}

await runMeasurement("size", async () => {
  main();
});
