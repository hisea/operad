/** A project a person adds or removes by answering a bot's question is served, or not, without a restart. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  ADD_CHOICE,
  createBot,
  homeProjectsPath,
  openProjectQuestions,
  openRunner,
  openStore,
  PROJECT_TOOLS,
  REMOVE_CHOICE,
} from "../../src/index.ts";
import { AwaitedAdapter, commitFile, git, hookTaskSaves } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

/** Log lines as they come, and a wait for the next one that fits. */
function logCollector() {
  const lines: string[] = [];
  const waiters: { fits: (line: string) => boolean; resolve: () => void }[] = [];
  return {
    log: (line: string): void => {
      lines.push(line);
      for (const waiter of waiters.filter((item) => item.fits(line))) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve();
      }
    },
    next: (fits: (line: string) => boolean): Promise<void> =>
      lines.some(fits) ? Promise.resolve() : new Promise((resolve) => waiters.push({ fits, resolve })),
  };
}

function toolNamed(name: string) {
  const found = PROJECT_TOOLS.find((tool) => tool.name === name);
  if (found === undefined) throw new Error(`no tool ${name}`);
  return found;
}

function watching() {
  const fires = new Map<string, ((filename: string | null) => void)[]>();
  return {
    options: {
      watch: (watched: string, onChange: (filename: string | null) => void) => {
        fires.set(watched, [...(fires.get(watched) ?? []), onChange]);
        return () => undefined;
      },
      repeat: () => () => undefined,
    },
    fire: (path: string): void => {
      for (const onChange of fires.get(dirname(path)) ?? []) onChange(basename(path));
    },
  };
}

describe("a project added or removed through a bot's chat", () => {
  test("is served at once after Add and is gone after Remove, with no restart", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    const folder = join(root, "harbor");
    mkdirSync(folder);
    git(folder, ["init", "-q", "-b", "main"]);
    git(folder, ["config", "user.name", "test"]);
    git(folder, ["config", "user.email", "test@example.com"]);
    commitFile(folder, "start.txt");
    const store = openStore({ path: join(root, "store.sqlite") });
    hookTaskSaves(store);
    const watch = watching();
    const collector = logCollector();
    const runner = openRunner({
      store,
      adapters: [new AwaitedAdapter("fake")],
      agents: { agents: { fake: { sessions: 2, wallTimeSecs: 600, stallSecs: 600 } } },
      projects: [],
      home,
      watchOptions: watch.options,
      log: collector.log,
    });
    try {
      const bot = createBot({ store, home }, { name: "ada", agent: "fake" });
      runner.chats.open({ id: "bot-ada", agent: "fake", folder: bot.folder });
      openProjectQuestions({ store, chats: runner.chats, served: () => runner.served, home, agentNames: ["fake"], log: () => undefined });
      const grant = { session: "bot:ada", projects: [], createdAt: 0, bot: "ada" };
      const context = { store, chats: runner.chats, served: runner.served, grant, home, agentNames: ["fake"], log: () => undefined };
      expect(runner.served).toEqual([]);
      const told = (): number => store.readSync({ kinds: ["projects:served-changed"] }).length;
      expect(told()).toBe(0);

      await toolNamed("add_project").run({ folder, agent: "fake", model: "m", test_command: "true" }, context);
      const question = ((await runner.chats.get("bot-ada"))?.pending ?? [])[0];
      if (question === undefined) throw new Error("no question");
      await runner.chats.answerQuestion("bot-ada", question.id, { choices: [ADD_CHOICE] });
      watch.fire(homeProjectsPath(home));
      await collector.next((line) => line.includes(homeProjectsPath(home)) && runner.served.some((item) => item.id === "harbor"));
      expect(runner.served.find((item) => item.id === "harbor")?.projects.projectPath).toBe(realpathSync(folder));
      expect(runner.served.find((item) => item.id === "harbor")?.projects.settings().checks).toEqual(["true"]);
      // The apps are told once.
      expect(told()).toBe(1);
      // A change by hand is told as well.
      const byHand = join(root, "by-hand");
      mkdirSync(byHand);
      const listed = JSON.parse(readFileSync(homeProjectsPath(home), "utf8")) as { projects: Record<string, { path: string }> };
      writeFileSync(homeProjectsPath(home), JSON.stringify({ projects: { ...listed.projects, hand: { path: byHand } } }));
      watch.fire(homeProjectsPath(home));
      await collector.next((line) => line.includes(homeProjectsPath(home)) && runner.served.some((item) => item.id === "hand"));
      expect(told()).toBe(2);

      await toolNamed("remove_project").run({ project: "harbor" }, context);
      const asked = ((await runner.chats.get("bot-ada"))?.pending ?? [])[0];
      if (asked === undefined) throw new Error("no question");
      await runner.chats.answerQuestion("bot-ada", asked.id, { choices: [REMOVE_CHOICE] });
      watch.fire(homeProjectsPath(home));
      await collector.next((line) => line.includes(homeProjectsPath(home)) && runner.served.every((item) => item.id !== "harbor"));
      expect(told()).toBe(3);
    } finally {
      await runner.stop();
      store.close();
    }
  });
});
