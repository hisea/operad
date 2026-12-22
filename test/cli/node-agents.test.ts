/** Where a worker node finds claude, and what it says it has when it says hello. */

import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { claudePath, findNodeClaude, nodeAgentVersions } from "../../src/cli/node-agents.ts";
import { agentsSaid } from "../../src/connection/node-link.ts";
import { installScriptedClaude } from "../fixtures/scripted-claude-install.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const PI = resolve(import.meta.dir, "../../node_modules/.bin/pi");
const PI_VERSION = (JSON.parse(readFileSync(resolve(import.meta.dir, "../../node_modules/@earendil-works/pi-coding-agent/package.json"), "utf8")) as { version: string }).version;

/** A `claude` whose version cannot be read. */
function installMuteClaude(bin: string): void {
  writeFileSync(join(bin, "claude"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(bin, "claude"), 0o755);
}

const HELLOS = [
  { node: "only claude", claude: installScriptedClaude, pi: false, said: ", with claude 2.1.355" },
  { node: "only pi", claude: undefined, pi: true, said: `, with pi ${PI_VERSION}` },
  { node: "a pi only in the folder of its bun", claude: undefined, pi: false, bunPi: true, said: `, with pi ${PI_VERSION}` },
  { node: "neither agent", claude: undefined, pi: false, said: ", with no agent" },
  { node: "a claude whose version cannot be read", claude: installMuteClaude, pi: false, said: ", with claude unknown" },
];

describe("the hello of a worker node", () => {
  test.each(HELLOS)("says what a node with $node has", async ({ claude, pi, bunPi, said }) => {
    const root = await tempRoot("operad-hello-");
    const bin = join(root, "bin");
    mkdirSync(bin);
    claude?.(bin);
    if (pi) symlinkSync(PI, join(bin, "pi"));
    const bun = join(root, "bun");
    mkdirSync(bun);
    if (bunPi === true) symlinkSync(PI, join(bun, "pi"));
    // Only folders of this test are looked in: the machine's own agents are not found.
    const machine = { path: bin, home: root, exists: (folder: string) => folder.startsWith(root), bun };
    const versions = await nodeAgentVersions(join(root, "node"), new AbortController().signal, machine);
    expect(agentsSaid(versions)).toBe(said);
  });
});

describe("claude on a worker node", () => {
  test("is looked for on the daemon's PATH and then in the usual folders of the person's home, which a service's has none of", () => {
    const there = new Set(["/home/n/.local/bin", "/home/n/.bun/bin"]);
    const path = claudePath("/usr/bin:/bin", "/home/n", "linux", (folder) => there.has(folder));
    expect(path).toBe("/usr/bin:/bin:/home/n/.local/bin:/home/n/.bun/bin");
  });

  test("is the real file behind what is found, and none when no folder has one", async () => {
    const root = await tempRoot("operad-claude-");
    installScriptedClaude(join(root, "versions"));
    installScriptedClaude(join(root, "empty-bin-made-below"));
    symlinkSync(join(root, "versions", "claude"), join(root, "claude"));
    expect(findNodeClaude(root)).toBe(realpathSync(join(root, "versions", "claude")));
    expect(findNodeClaude(join(root, "nothing"))).toBeUndefined();
  });
});
