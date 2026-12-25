// The files of the home no session may change reach the profile of a project's task and of its review,
// by the one function that names them.

import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { botsSettingsPath, match, mcpSecretsPath, protectedHomeFiles, type AccessProfile } from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { commitFile, makeProject, openWorld } from "../fixtures/runner-world.ts";

afterAll(cleanupTempRoots);

function verdict(profile: AccessProfile, tool: string, input: Record<string, unknown>, cwd: string): string {
  const found = match(profile, { tool, input, cwd });
  return found.allow ? "allow" : found.ask === true ? "ask" : "deny";
}

function checkHomeFiles(profile: AccessProfile, home: string, cwd: string): void {
  const bots = botsSettingsPath(home);
  const secrets = mcpSecretsPath(home);
  const archived = join(home, "archive", "store", "one.jsonl.zst");
  for (const path of [bots, secrets, archived]) {
    expect(verdict(profile, "write", { path, content: "x" }, cwd), `write ${path}`).toBe("deny");
    expect(verdict(profile, "edit", { path }, cwd), `edit ${path}`).toBe("deny");
    expect(verdict(profile, "bash", { command: `echo {} > ${path}` }, cwd), `redirect ${path}`).toBe("deny");
  }
  expect(verdict(profile, "read", { path: secrets }, cwd)).toBe("deny");
  expect(verdict(profile, "read", { path: archived }, cwd)).toBe("deny");
  expect(verdict(profile, "bash", { command: `cat ${secrets}` }, cwd)).toBe("deny");
  expect(verdict(profile, "read", { path: bots }, cwd)).toBe("allow");
  expect(profile.denyPaths).toContain("~/.ssh");
}

test("the profile of a task's agent and of a review's holds the files of the home", async () => {
  const root = await tempRoot();
  makeProject(join(root, "p"), {
    checks: ["true"], checksQueue: "checks", defaultQueue: "code",
    queues: { code: { agents: ["fake"], places: 1 }, checks: { agents: [], places: 1 }, review: { agents: ["fake"], places: 1 } },
    review: { queue: "review", rounds: 1, acceptWhenClean: true },
    kinds: {
      code: { queue: "code", brief: "code.md", then: "check" },
      check: { run: ["true"], queue: "checks", then: "review" },
      review: { queue: "review", brief: "review.md", reviews: true },
    }, defaultKind: "code",
  });
  mkdirSync(join(root, "p", ".operad", "brief"), { recursive: true });
  for (const name of ["code.md", "review.md"]) writeFileSync(join(root, "p", ".operad", "brief", name), "Carefully.");
  const w = openWorld({ root });
  const home = join(root, "home");
  try {
    const task = w.open("one");
    const work = await w.adapter.session();
    checkHomeFiles(work.request.access, home, work.request.cwd);
    commitFile(work.request.cwd, "feature.txt");
    work.text("Done.");
    work.end("done");
    const review = await w.adapter.session();
    expect(review.request.access.background).toBe(true);
    checkHomeFiles(review.request.access, home, review.request.cwd);
    review.text("```findings\n[]\n```");
    review.end("done");
    await w.reach(task.id, (found) => found.state === "done");
  } finally {
    await w.runner.stop();
    w.store.close();
  }
});

test("one function names the protected files: the list of bots can be read by a session that is not a bot's, the secrets and the archive by none", () => {
  const files = protectedHomeFiles("/h");
  expect(files.deny).toEqual(["/h/bots.json", "/h/mcp-secrets.json", "/h/archive"]);
  expect(files.readable).toEqual(["/h/bots.json"]);
});
