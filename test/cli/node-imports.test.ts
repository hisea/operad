import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");

/** Every file `entry` loads at run time, and every package it names. */
function graph(entry: string): { readonly files: readonly string[]; readonly packages: readonly string[] } {
  const transpiler = new Bun.Transpiler({ loader: "ts" });
  const files = new Set<string>();
  const packages = new Set<string>();
  const visit = (file: string): void => {
    if (files.has(file)) return;
    files.add(file);
    for (const item of transpiler.scanImports(readFileSync(file, "utf8"))) {
      if (item.path.startsWith(".")) visit(resolve(dirname(file), item.path));
      else packages.add(item.path);
    }
  };
  visit(entry);
  return { files: [...files].map((file) => file.slice(ROOT.length + 1)).sort(), packages: [...packages].sort() };
}

describe("the worker node's command", () => {
  test("loads nothing but Bun's own modules and a few files of this repository, so a node needs no packages", () => {
    const { files, packages } = graph(resolve(ROOT, "src/cli/node.ts"));
    expect(packages.every((name) => name.startsWith("node:") || name.startsWith("bun:"))).toBe(true);
    expect(files).toEqual([
      // What an agent's program gets of the environment: the same choice as on the server's machine.
      "src/agents/adapter.ts",
      "src/agents/pi/pi-install.ts",
      "src/agents/worker/environment.ts",
      "src/cli/earlier-names.ts",
      "src/cli/node-agents.ts",
      "src/cli/node-daemon.ts",
      "src/cli/node-move.ts",
      "src/cli/node-runs.ts",
      "src/cli/node.ts",
      "src/cli/service.ts",
      "src/connection/node-crypto.ts",
      "src/connection/node-version.ts",
      // Process groups, the sweep of what a run left and the lock that keeps a second daemon out: the server uses the same.
      "src/platform/atomic-write.ts",
      "src/platform/command-program.ts",
      "src/platform/detached.ts",
      "src/platform/file-lock.ts",
      "src/platform/folder-holds.ts",
      "src/platform/git-program.ts",
      "src/platform/index.ts",
      "src/platform/job-object.ts",
      "src/platform/load.ts",
      // Whether this folder is a server the desktop app carries: the search for pi asks it, to find the pi shipped with one.
      "src/platform/packaged.ts",
      "src/platform/path-program.ts",
      "src/platform/process-group.ts",
      "src/platform/process-tree.ts",
      "src/platform/process-watch.ts",
      "src/platform/pty-start-gate.ts",
      "src/platform/pty.ts",
      "src/platform/serve-presence.ts",
      "src/platform/service.ts",
      "src/platform/sqlite-open.ts",
      "src/platform/start-program.ts",
      "src/platform/step-reap.ts",
      "src/platform/support.ts",
      // The state of a work tree as a commit: the server puts the same one in the task's tree.
      "src/platform/tree-state.ts",
      "src/platform/watch.ts",
      "src/platform/windows-run.ts",
    ]);
  });

  test("the program that runs pi there needs no packages either: pi itself is the node's own", () => {
    const { packages } = graph(resolve(ROOT, "src/agents/pi/child.ts"));
    expect(packages.filter((name) => !name.startsWith("node:") && !name.startsWith("bun:"))).toEqual([]);
  });

  test("nor does the program that runs claude there: its SDK is fetched when first needed", () => {
    const { packages } = graph(resolve(ROOT, "src/agents/claude/child.ts"));
    expect(packages.filter((name) => !name.startsWith("node:") && !name.startsWith("bun:"))).toEqual([]);
  });

  test("bin/operad.ts loads it without the server's code", () => {
    const text = readFileSync(resolve(ROOT, "bin/operad.ts"), "utf8").replace(/^#!.*\n/, "");
    const transpiler = new Bun.Transpiler({ loader: "ts" });
    // Both are loaded only when asked for, so `node` never reads the server's files.
    expect(transpiler.scanImports(text).map((item) => [item.path, item.kind])).toEqual([
      ["../src/cli/node.ts", "dynamic-import"],
      ["../src/cli/main.ts", "dynamic-import"],
    ]);
  });
});
