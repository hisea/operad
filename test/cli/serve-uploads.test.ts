import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createClientToken, openStore } from "../../src/index.ts";
import { UPLOAD_TTL_MS } from "../../src/chats/index.ts";
import { startServe, type RunningServe } from "../../src/cli/serve.ts";
import { cleanupTempRoots, manualClock, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const running: RunningServe[] = [];

afterEach(async () => {
  for (const serve of running.splice(0)) await serve.stop();
});

describe("a file uploaded to a bot's chat on a served home", () => {
  test("an upload no message takes is deleted when the served clock passes its time", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "agents.json"), JSON.stringify({ agents: { fake: { sessions: 2 } } }));
    writeFileSync(join(home, "bots.json"), JSON.stringify({ bots: { helper: { folder: join(root, "helper"), agent: "fake" } } }));
    const store = openStore({ path: join(home, "store.sqlite") });
    const token = createClientToken(store, { client: "desktop" }).token;
    store.close();
    const clock = manualClock();
    const serve = await startServe({ home, port: 0, log: () => undefined, clock });
    running.push(serve);
    const origin = serve.url.replace(/\/mcp$/, "");
    const response = await fetch(`${origin}/v1/chats/bot-helper/uploads?name=notes.txt`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: "hello",
    });
    expect(response.status).toBe(201);
    const folder = join(home, "attachments", ".uploads");
    expect(readdirSync(folder)).toHaveLength(1);
    clock.advance(UPLOAD_TTL_MS - 1);
    expect(readdirSync(folder)).toHaveLength(1);
    clock.advance(1);
    expect(existsSync(folder) ? readdirSync(folder) : []).toEqual([]);
  });
});
