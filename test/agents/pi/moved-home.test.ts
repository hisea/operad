import * as pi from "@earendil-works/pi-coding-agent";
import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PiAdapter, type PiAdapterOptions } from "../../../src/agents/pi/index.ts";
import { openChats, openStore } from "../../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../../support.ts";
import { FakeProvider, type FakeResponse } from "./fake-provider.ts";

const DEV_PI = fileURLToPath(new URL("../../../node_modules/.bin/pi", import.meta.url));

afterAll(cleanupTempRoots);

type ModelRuntime = Parameters<NonNullable<PiAdapterOptions["registerProviders"]>>[0];

/** A server's chats on one home, with the real pi adapter and a fake model. */
function openHome(home: string, ...responses: readonly FakeResponse[]) {
  const provider = new FakeProvider("fake", "fake-model", []);
  for (const response of responses) provider.enqueue(response);
  const sent: string[] = [];
  provider.onStream = () => void sent.push(JSON.stringify(provider.contexts.at(-1)?.messages));
  const refreshes: Promise<unknown>[] = [];
  // The folder pi's session record says it works in, as each run is given it.
  const recorded: (string | undefined)[] = [];
  const adapter = new PiAdapter({
    home,
    piCommand: DEV_PI,
    model: "fake/fake-model",
    authPath: join(home, "harness", "pi", "auth.json"),
    modelsPath: join(home, "harness", "pi", "models.json"),
    pi: {
      ...pi,
      createAgentSession: (options) => {
        recorded.push(options?.sessionManager?.getCwd());
        return pi.createAgentSession(options);
      },
    },
    registerProviders: async (runtime: ModelRuntime) => {
      const refresh = runtime.refresh.bind(runtime);
      Reflect.set(runtime, "refresh", (...args: Parameters<ModelRuntime["refresh"]>) => {
        const running = refresh(...args);
        refreshes.push(Promise.resolve(running).catch(() => undefined));
        return running;
      });
      provider.register(runtime);
      await Promise.all(refreshes);
    },
  });
  const store = openStore({ path: join(home, "store.sqlite") });
  const chats = openChats({ store, adapters: [adapter] });
  return {
    chats,
    sent,
    recorded,
    async close() {
      await Promise.all(refreshes);
      store.close();
    },
  };
}

/** Every stored row as it lies in the file. */
function rows(home: string): string {
  const database = new Database(join(home, "store.sqlite"), { readonly: true });
  try {
    return JSON.stringify([
      database.query("SELECT data FROM objects").all(),
      database.query("SELECT payload FROM facts").all(),
    ]);
  } finally {
    database.close();
  }
}

/** Turns the stored rows back into what a server wrote before paths were relative. */
function writeAbsolute(home: string): void {
  const database = new Database(join(home, "store.sqlite"));
  try {
    database.run("UPDATE objects SET data = replace(data, '$OPERAD_HOME', ?)", [home]);
    database.run("UPDATE facts SET payload = replace(payload, '$OPERAD_HOME', ?)", [home]);
  } finally {
    database.close();
  }
}

describe("a moved home", () => {
  for (const age of ["relative", "absolute"] as const) {
    test(`resumes a stored pi session from ${age} rows`, async () => {
      const root = await tempRoot();
      const before = join(root, "before", ".operad-next");
      const after = join(root, "after", ".operad");
      const folder = join(before, "bots");
      mkdirSync(folder, { recursive: true });

      const first = openHome(before, { text: "FIRST_ANSWER" });
      const chat = first.chats.open({ agent: "pi", folder, access: {} });
      await first.chats.sendMessage(chat.id, { text: "FIRST_MARKER" });
      const sessionId = (await first.chats.get(chat.id))?.sessionId ?? "";
      expect(sessionId.startsWith(join(before, "harness", "pi", "sessions"))).toBe(true);
      await first.close();
      expect(rows(before)).toContain("$OPERAD_HOME/harness/pi/sessions/");
      expect(rows(before)).not.toContain(before);
      if (age === "absolute") writeAbsolute(before);

      mkdirSync(dirname(after), { recursive: true });
      renameSync(before, after);

      const second = openHome(after, { text: "", toolCall: { name: "bash", arguments: { command: "pwd" } } }, { text: "SECOND_ANSWER" });
      const moved = await second.chats.get(chat.id);
      expect(moved?.folder).toBe(join(after, "bots"));
      expect(moved?.sessionId).toBe(sessionId.replace(before, after));
      await second.chats.sendMessage(chat.id, { text: "SECOND_MARKER" });
      const answered = (await second.chats.get(chat.id))?.messages.at(-1);
      expect(answered?.text).toBe("SECOND_ANSWER");
      expect(second.sent.at(-1)).toContain("FIRST_ANSWER");
      // Both pi's record of the folder and its bash tool are in the moved home.
      expect(second.recorded).toEqual([join(after, "bots")]);
      expect(second.sent.at(-1)).toContain(join(after, "bots"));
      await second.close();
    });
  }
});
