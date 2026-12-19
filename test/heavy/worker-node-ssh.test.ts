/**
 * One real ssh run. Skipped unless OPERAD_WORKER_NODE names an ssh destination:
 *
 *   OPERAD_WORKER_NODE=user@host bun test --timeout 30000 test/heavy/worker-node-ssh.test.ts
 *
 * The destination uses the person's own keys. Nothing here asks for a password.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  nodePlacePaths,
  nodeProjectKey,
  sshNodeHost,
  SSH_OPTIONS,
} from "../../src/projects/node-session.ts";
import { shellQuote } from "../../src/projects/commands.ts";
import { cleanupTempRoots, tempRoot, waitUntil } from "../support.ts";

afterAll(cleanupTempRoots);

const destination = process.env.OPERAD_WORKER_NODE ?? "";
const enabled = destination.length > 0;

test.skipIf(!enabled)(
  "set OPERAD_WORKER_NODE to an ssh destination: a tiny repository is checked there and a long command leaves no process",
  async () => {
    const root = await tempRoot();
    const repo = join(root, "repo");
    mkdirSync(repo);
    const git = (args: readonly string[]): void => {
      const result = Bun.spawnSync({
        cmd: ["git", "-C", repo, ...args],
        stdout: "pipe",
        stderr: "pipe",
        env: { ...process.env },
      });
      if (result.exitCode !== 0) {
        throw new Error(result.stderr.toString());
      }
    };
    git(["init", "-q", "-b", "main"]);
    git(["config", "user.name", "test"]);
    git(["config", "user.email", "test@example.com"]);
    writeFileSync(join(repo, "README.md"), "hello\n");
    git(["add", "README.md"]);
    git(["commit", "-qm", "start"]);
    const commit = Bun.spawnSync({
      cmd: ["git", "-C", repo, "rev-parse", "HEAD"],
      stdout: "pipe",
      env: process.env,
    }).stdout.toString().trim();

    const folder = "/tmp/operad-worker-node-test";
    const setup = Bun.spawnSync({
      cmd: [
        "ssh",
        ...SSH_OPTIONS,
        destination,
        "bash",
        "-lc",
        shellQuote(`mkdir -p ${folder} && printf '%s\\n' '#!/bin/sh' 'exit 0' > ${folder}/bun && chmod +x ${folder}/bun`),
      ],
      stdout: "pipe",
      stderr: "pipe",
      env: process.env,
    });
    if (setup.exitCode !== 0) {
      throw new Error(setup.stderr.toString() || "ssh setup failed");
    }

    const node = {
      name: "linux",
      ssh: destination,
      folder,
      bun: `${folder}/bun`,
    };
    const session = sshNodeHost().open(node);
    const probe = await session.probe(new AbortController().signal);
    expect(probe).toEqual({ ok: true });
    const brought = await session.bring({
      projectKey: nodeProjectKey(repo),
      place: 0,
      repository: repo,
      commit,
      signal: new AbortController().signal,
    });
    expect(brought.ok).toBe(true);
    if (!brought.ok) return;
    let text = "";
    const checked = await session.run({
      tree: brought.tree,
      line: "echo checked && test -f README.md",
      signal: new AbortController().signal,
      onOutput: (chunk) => {
        text += chunk;
      },
    });
    expect(checked.exitCode).toBe(0);
    expect(text).toContain("checked");

    const token = `operad-node-stop-${process.pid}`;
    const stopping = new AbortController();
    const running = session.run({
      tree: brought.tree,
      line: `echo started; sleep 300 # ${token}`,
      signal: stopping.signal,
      onOutput: () => undefined,
    });
    const paths = nodePlacePaths(node, nodeProjectKey(repo), 0);
    await waitUntil(() => {
      const look = Bun.spawnSync({
        cmd: ["ssh", ...SSH_OPTIONS, destination, "bash", "-lc", shellQuote(`test -s ${paths.pgid}`)],
        env: process.env,
      });
      return look.exitCode === 0;
    }, 20_000);
    stopping.abort();
    await running;
    await waitUntil(() => {
      const look = Bun.spawnSync({
        cmd: [
          "ssh",
          ...SSH_OPTIONS,
          destination,
          "bash",
          "-lc",
          shellQuote(`if ps -ax -o command= | grep -F '${token}' | grep -v grep >/dev/null; then exit 1; else exit 0; fi`),
        ],
        env: process.env,
      });
      return look.exitCode === 0;
    }, 20_000);
  },
);
