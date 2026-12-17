import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startServe, type RunningServe } from "../../../src/cli/serve.ts";
import { writeTelegramToken, type TelegramUpdate } from "../../../src/connection/telegram/index.ts";
import { cleanupTempRoots, tempRoot, waitUntil } from "../../support.ts";
import { FakeApi, update } from "./support.ts";

afterAll(cleanupTempRoots);

const running: RunningServe[] = [];

afterEach(async () => {
  for (const serve of running.splice(0)) await serve.stop();
});

const instant = async (): Promise<void> => undefined;

/** A fake Bot API whose long poll waits for the next delivered update. */
class QueuedApi extends FakeApi {
  private readonly queue: TelegramUpdate[] = [];
  private readonly wake: (() => void)[] = [];

  deliver(...updates: TelegramUpdate[]): void {
    this.queue.push(...updates);
    for (const finish of this.wake.splice(0)) finish();
  }

  override async getUpdates(request: Parameters<FakeApi["getUpdates"]>[0]): Promise<readonly TelegramUpdate[]> {
    this.calls.push(request);
    for (;;) {
      const fresh = this.queue.filter((item) => item.update_id >= request.offset);
      if (fresh.length > 0) return fresh;
      if (request.signal?.aborted === true) return [];
      await new Promise<void>((resolve) => {
        this.wake.push(resolve);
        request.signal?.addEventListener("abort", () => resolve(), { once: true });
      });
    }
  }
}

describe("Telegram in serve", () => {
  test("a message in an allowed chat reaches its bot, whose reply is sent back", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const folder = join(root, "helper");
    mkdirSync(home, { recursive: true });
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(home, "agents.json"),
      JSON.stringify({ agents: { fake: { sessions: 2, wallTimeSecs: 600, stallSecs: 60 } } }),
    );
    writeFileSync(
      join(home, "bots.json"),
      JSON.stringify({ bots: { helper: { folder, agent: "fake" } } }),
    );
    writeFileSync(join(home, "telegram.json"), JSON.stringify({ users: [42], bot: "helper" }));
    await writeTelegramToken(home, "test-token");
    const api = new QueuedApi();
    const serve = await startServe({
      home,
      port: 0,
      log: () => undefined,
      clock: () => 1_700_000_000_000,
      telegram: { api, clock: () => 1_700_000_000_000, wait: instant },
    });
    running.push(serve);
    expect(serve.telegram.on).toBe(true);
    api.deliver(update(100, 42, 42, "hello"));
    await waitUntil(() => api.sent.length === 1);
    expect(api.sent[0]).toMatchObject({ chatId: 42, text: "Written." });
    const chat = await serve.chats.get("bot-helper");
    expect(chat?.messages.map((message) => [message.role, message.text])).toEqual([
      ["person", "hello"],
      ["agent", "Written."],
    ]);
  });

  test("serve stays off when no token is set", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    writeFileSync(
      join(home, "agents.json"),
      JSON.stringify({ agents: { fake: { sessions: 2, wallTimeSecs: 600, stallSecs: 60 } } }),
    );
    writeFileSync(join(home, "telegram.json"), JSON.stringify({ users: [42], bot: "helper" }));
    const api = new QueuedApi();
    const serve = await startServe({
      home,
      port: 0,
      log: () => undefined,
      telegram: { api, clock: () => 1_700_000_000_000, wait: instant },
    });
    running.push(serve);
    expect(serve.telegram.on).toBe(false);
    expect(api.calls).toHaveLength(0);
  });
});
