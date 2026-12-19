/** A settings file with broken kinds is refused as a whole and the last good settings stay. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  FakeAdapter,
  openRunner,
  openStore,
  projectSettingsPath,
  type AgentsSettings,
} from "../../src/index.ts";
import { hookTaskSaves, makeProject } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const FAKE_AGENTS: AgentsSettings = {
  agents: { fake: { sessions: 2, wallTimeSecs: 600, stallSecs: 600 } },
};

function collector() {
  const lines: string[] = [];
  const waiters: { predicate: (line: string) => boolean; resolve: (line: string) => void }[] = [];
  const log = (line: string): void => {
    lines.push(line);
    for (let index = waiters.length - 1; index >= 0; index -= 1) {
      const waiter = waiters[index];
      if (waiter === undefined || !waiter.predicate(line)) continue;
      waiters.splice(index, 1);
      waiter.resolve(line);
    }
  };
  const next = (predicate: (line: string) => boolean): Promise<string> => {
    const found = lines.find(predicate);
    if (found !== undefined) return Promise.resolve(found);
    return new Promise((resolve) => {
      waiters.push({ predicate, resolve });
    });
  };
  return { lines, log, next };
}

describe("a settings file with kinds", () => {
  test("reloads a good change and refuses broken kinds, keeping the last good settings", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    makeProject(folder, {
      remote: null,
      defaultQueue: "pi",
      defaultKind: "code",
      queues: {
        pi: { agents: ["fake"], places: 1 },
        checks: { places: 1 },
      },
      kinds: {
        code: { queue: "pi", brief: "work.md", then: "check" },
        check: { run: ["true"], queue: "checks" },
      },
    });
    mkdirSync(join(folder, ".operad", "brief"), { recursive: true });
    writeFileSync(join(folder, ".operad", "brief", "work.md"), "work\n");
    const path = projectSettingsPath(folder);
    const directory = join(folder, ".operad");
    const fires = new Map<string, (filename: string | null) => void>();
    const collected = collector();
    const store = openStore({ path: join(root, "store.sqlite") });
    hookTaskSaves(store);
    const runner = openRunner({
      store,
      adapters: [new FakeAdapter("fake")],
      agents: FAKE_AGENTS,
      projects: [{ id: "p", path: folder }],
      home,
      watchOptions: {
        watch: (watched, onChange) => {
          fires.set(watched, onChange);
          return () => fires.delete(watched);
        },
        pollMs: 25,
      },
      log: collected.log,
    });
    try {
      const project = runner.served.find((item) => item.id === "p")?.projects;
      if (project === undefined) throw new Error("project p was not served");
      expect(project.settings().defaultKind).toBe("code");

      writeFileSync(
        path,
        JSON.stringify({
          remote: null,
          defaultQueue: "pi",
          defaultKind: "code",
          queues: {
            pi: { agents: ["fake"], places: 1 },
            checks: { places: 1 },
          },
          kinds: {
            code: { queue: "pi", brief: "work.md", then: "nowhere" },
          },
        }),
      );
      fires.get(directory)?.("project.json");
      const refused = await collected.next(
        (line) => line.includes(path) && line.includes("not a kind"),
      );
      expect(refused).toContain(path);
      expect(refused).toContain("nowhere");
      expect(project.settings().defaultKind).toBe("code");
      expect(project.settings().kinds?.["code"]?.then).toBe("check");
      expect(project.settings().kinds?.["check"]).toBeDefined();

      writeFileSync(
        path,
        JSON.stringify({
          remote: null,
          defaultQueue: "pi",
          defaultKind: "check",
          queues: {
            pi: { agents: ["fake"], places: 1 },
            checks: { places: 1 },
          },
          kinds: {
            code: { queue: "pi", brief: "work.md", then: "check" },
            check: { run: ["true"], queue: "checks" },
          },
        }),
      );
      fires.get(directory)?.("project.json");
      await collected.next(
        (line) => line.includes(path) && line.includes("settings changed"),
      );
      expect(project.settings().defaultKind).toBe("check");
    } finally {
      await runner.stop();
      store.close();
    }
  });
});
