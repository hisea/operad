/** A server killed in the middle of a bot's Dreaming: the next one runs that night again, once, and the real server's own tick is what starts it. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startServe } from "../../src/cli/serve.ts";
import { FakeAdapter, openBotDreaming, openBots, openChats, openStore, readDreamingState } from "../../src/index.ts";
import { cleanupTempRoots, manualClock, tempRoot, waitUntil } from "../support.ts";

afterAll(cleanupTempRoots);

const CHILD = join(import.meta.dir, "..", "fixtures", "dreaming-kill-child.ts");
const EVENING = new Date(2026, 11, 20, 22, 0, 0).getTime();
const NIGHT = new Date(2026, 11, 21, 3, 30, 0).getTime();
const MORNING = new Date(2026, 11, 21, 9, 0, 0).getTime();

async function killed() {
  const root = await tempRoot();
  const home = join(root, "home");
  const folder = join(root, "helper");
  mkdirSync(home, { recursive: true });
  mkdirSync(join(folder, "memory"), { recursive: true });
  writeFileSync(join(folder, "memory", "index.md"), "# Memory\n\n- likes oolong\n- likes oolong tea\n");
  writeFileSync(join(home, "agents.json"), JSON.stringify({ agents: { fake: { sessions: 2 } } }));
  writeFileSync(join(home, "bots.json"), JSON.stringify({ bots: { helper: { folder, agent: "fake", dreaming: true } } }));
  // `bun test` keeps its own time zone, so the child is given the same one: the night is in it.
  const env = { ...process.env, TZ: Intl.DateTimeFormat().resolvedOptions().timeZone };
  const child = Bun.spawn({ cmd: ["bun", CHILD, home, folder, String(EVENING), String(NIGHT)], env, stdout: "ignore", stderr: "pipe" });
  await child.exited;
  expect(child.signalCode, await new Response(child.stderr).text()).toBe("SIGKILL");
  return { home };
}

describe("a server started after a crash in the middle of Dreaming", () => {
  test("runs the night again in a session of its own, with one prompt, and only once", async () => {
    const { home } = await killed();
    const store = openStore({ path: join(home, "store.sqlite"), clock: () => MORNING });
    try {
      expect((readDreamingState(store, "helper").night ?? NIGHT) < NIGHT).toBe(true);
      const bots = openBots({ store, home });
      const adapter = new FakeAdapter("fake");
      const chats = openChats({ store, adapters: [adapter] });
      const dreaming = openBotDreaming({
        store,
        chats,
        home,
        bots: () => bots.list(),
        log: () => undefined,
        clock: () => MORNING,
        reviewing: () => false,
        canPropose: () => true,
      });
      dreaming.check();
      await waitUntil(() => adapter.starts.length === 1);
      expect(adapter.starts[0]?.prompt.split("This is Dreaming")).toHaveLength(2);
      adapter.lastSession?.end("done");
      await dreaming.running("helper");
      expect(readDreamingState(store, "helper").night).toBe(NIGHT);
      dreaming.check();
      expect(dreaming.running("helper")).toBeUndefined();
      expect(adapter.starts).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  test("the real server's tick makes the night up", async () => {
    const { home } = await killed();
    const timers = manualClock();
    const clock = { ...timers, now: () => MORNING };
    const serve = await startServe({ home, port: 0, log: () => undefined, clock });
    const said = async (): Promise<string[]> => ((await serve.chats.get("bot-helper"))?.messages ?? []).filter((message) => message.role === "note").map((message) => message.text);
    try {
      expect(await said()).toEqual([]);
      timers.fireTimeoutsOf(60_000);
      let lines: string[] = [];
      while (lines.length === 0) {
        await Bun.sleep(0);
        lines = await said();
      }
      // The stand-in agent of a real server takes no tools, which is what the line says.
      expect(lines).toEqual(["Dreaming failed: fake cannot take operad's tools, so it cannot propose."]);
    } finally {
      await serve.stop();
    }
  });
});
