import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanupTempRoots, tempRoot } from "../../support.ts";
import type { WorkerInput } from "../../../src/agents/pi/protocol.ts";
import { runWorker } from "../../../src/agents/pi/worker.ts";
import { FakeProvider, type FakeResponse } from "./fake-provider.ts";

afterAll(cleanupTempRoots);

const DEV_PI = fileURLToPath(new URL("../../../node_modules/.bin/pi", import.meta.url));
const LONG = "word ".repeat(40_000);

interface Folders {
  readonly cwd: string;
  readonly agentDir: string;
  readonly sessionDir: string;
}

async function folders(): Promise<Folders> {
  const root = await tempRoot();
  const made = { cwd: join(root, "work"), agentDir: join(root, "agent"), sessionDir: join(root, "sessions") };
  mkdirSync(made.cwd);
  mkdirSync(made.agentDir);
  return made;
}

// One worker run against queued fake answers; its result line.
async function run(
  where: Folders,
  responses: readonly FakeResponse[],
  resumeSession?: string,
  compact?: WorkerInput["compact"],
  seen: unknown[] = [],
  steering: {
    readonly onMessage?: (handler: (text: string) => Promise<boolean>) => void;
    // Called as the model is asked, with which request of this run it is.
    readonly onStream?: (call: number) => void;
  } = {},
): Promise<Record<string, unknown>> {
  const provider = new FakeProvider();
  provider.onStream = () => steering.onStream?.(provider.startCount);
  for (const response of responses) provider.enqueue(response);
  const lines: Record<string, unknown>[] = [];
  const input: WorkerInput = {
    prompt: LONG,
    piCommand: DEV_PI,
    cwd: where.cwd,
    authPath: join(where.agentDir, "auth.json"),
    modelsPath: join(where.agentDir, "models.json"),
    agentDir: where.agentDir,
    sessionDir: where.sessionDir,
    ...(resumeSession === undefined ? {} : { resumeSession }),
    ...(compact === undefined ? {} : { compact }),
  };
  await runWorker(
    input,
    {
      line: (line) => {
        lines.push(line as unknown as Record<string, unknown>);
      },
      log: () => undefined,
      ...(steering.onMessage === undefined ? {} : { onMessage: steering.onMessage }),
    },
    new AbortController().signal,
    {
      async registerProviders(runtime) {
        const refreshes: Promise<unknown>[] = [];
        const refresh = Reflect.get(runtime, "refresh") as (options: unknown) => Promise<unknown>;
        Reflect.set(runtime, "refresh", (options: unknown) => {
          const started = refresh.call(runtime, options);
          refreshes.push(started.catch(() => undefined));
          return started;
        });
        provider.register(runtime);
        await Promise.all(refreshes);
      },
    },
  );
  seen.push(...provider.contexts);
  const result = lines.filter((line) => line["type"] === "result").at(-1);
  if (result === undefined) throw new Error(`the worker wrote no result: ${JSON.stringify(lines.at(-1))}`);
  return result;
}

// A session that already holds one turn, so that a compaction has something to cut.
async function earlier(): Promise<{ where: Folders; session: string }> {
  const where = await folders();
  const first = await run(where, [{ text: "EARLIER" }]);
  const session = first["sessionId"];
  if (typeof session !== "string") throw new Error("the first run left no session");
  return { where, session };
}

describe("a message that stopped for lack of room", () => {
  test("the reply after the compaction reports the context of its own last message", async () => {
    const { where, session } = await earlier();
    const result = await run(where, [{ text: "", length: true }, { text: "SUMMARY" }, { text: "CONTINUED" }], session);
    expect(result["result"]).toBe("done");
    expect(result["finalMessage"]).toBe("CONTINUED");
    // The fake model reports 12 input, 3 cache read and 2 cache write tokens.
    expect(result["context"]).toMatchObject({ used: 17 });
  });

  test("a bot's chat gets its save turn before this compaction too, and its words are not the reply's", async () => {
    const { where, session } = await earlier();
    const seen: unknown[] = [];
    const result = await run(
      where,
      [{ text: "", length: true }, { text: "SAVED" }, { text: "SUMMARY" }, { text: "CONTINUED" }],
      session,
      { at: 0.99, flush: "SAVE WHAT YOU SHOULD KEEP" },
      seen,
    );
    expect(result["result"]).toBe("done");
    expect(result["finalMessage"]).toBe("CONTINUED");
    expect(result["compaction"]).toMatchObject({ reason: "threshold", flushed: true });
    expect(JSON.stringify(seen)).toContain("SAVE WHAT YOU SHOULD KEEP");
  });

  test("a save turn before a compaction that then fails leaves the turn failed with its own last text", async () => {
    const { where, session } = await earlier();
    // No answer is left for the summary, so the compaction fails after the save turn.
    const result = await run(where, [{ text: "PART", length: true }, { text: "SAVED" }], session, { at: 0.99, flush: "SAVE" });
    expect(result["result"]).toBe("failed");
    expect(result["finalMessage"]).toBe("PART");
  });

  test("a continuation after the compaction that ends with a model error still carries the compaction and the context", async () => {
    const { where, session } = await earlier();
    const result = await run(where, [{ text: "", length: true }, { text: "SUMMARY" }, { text: "", error: "the provider broke" }], session);
    expect(result["result"]).toBe("failed");
    expect(String(result["message"])).toContain("the provider broke");
    expect(result["compaction"]).toMatchObject({ reason: "threshold" });
    expect(result["context"]).toMatchObject({ used: expect.any(Number) });
  });

  test("a turn that fails for lack of room still gives the last text it said", async () => {
    const { where, session } = await earlier();
    const result = await run(
      where,
      [{ text: "PART", length: true }, { text: "SUMMARY" }, { text: "PART2", length: true }],
      session,
    );
    expect(result["result"]).toBe("failed");
    expect(result["finalMessage"]).toBe("PART2");
  });

  test("a turn that fails for lack of room having said nothing has no final text", async () => {
    const { where, session } = await earlier();
    const result = await run(
      where,
      [{ text: "", length: true }, { text: "SUMMARY" }, { text: "", length: true }],
      session,
    );
    expect(result["result"]).toBe("failed");
    expect(result["finalMessage"]).toBeNull();
  });
});

describe("a message sent while a bot saves before a compaction", () => {
  test("is not taken: that turn shows nothing", async () => {
    const { where, session } = await earlier();
    let give: ((text: string) => Promise<boolean>) | undefined;
    let answered: Promise<boolean> | undefined;
    const seen: unknown[] = [];
    const result = await run(
      where,
      [{ text: "", length: true }, { text: "SAVED" }, { text: "SUMMARY" }, { text: "CONTINUED" }],
      session,
      { at: 0.99, flush: "SAVE" },
      seen,
      {
        onMessage: (handler) => {
          give = handler;
        },
        onStream: (call) => {
          if (call === 2) answered = give?.("WRAP_UP_MARKER");
        },
      },
    );
    expect(result["result"]).toBe("done");
    expect(await answered).toBe(false);
    expect(JSON.stringify(seen)).not.toContain("WRAP_UP_MARKER");
  });
});
