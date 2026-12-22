import { describe, expect, test } from "bun:test";
import { ChildChannel } from "../../../src/agents/worker/child.ts";
import { createLocalSession } from "../../../src/agents/worker/local.ts";
import { SessionRuntime } from "../../../src/agents/runtime/session.ts";
import type { AgentSession } from "../../../src/agents/index.ts";

async function drain(session: AgentSession): Promise<void> {
  for await (const _event of session.events) {
    // to the end
  }
}

/** A worker run that ends when `finish` is called; `answer` is its message handler. */
function worker(answer: ((text: string) => Promise<boolean>) | undefined) {
  let finish: () => void = () => undefined;
  const session = createLocalSession({
    run: async (io) => {
      if (answer !== undefined) io.onMessage?.(answer);
      await new Promise<void>((resolve) => {
        finish = () => {
          io.line({ type: "result", result: "done" });
          resolve();
        };
      });
      return 0;
    },
  });
  return { session, finish: () => finish() };
}

const never = (): Promise<boolean> => new Promise<boolean>(() => undefined);

describe("a message to a worker", () => {
  test("is not taken when the run ends before the worker answers, or before it takes any", async () => {
    for (const handler of [never, undefined]) {
      const { session, finish } = worker(handler);
      const taken = session.sendMessage("do not commit yet");
      finish();
      expect(await taken).toBe(false);
      await drain(session);
    }
  });

  test("is not taken when the run is stopped before the worker answers", async () => {
    const session = createLocalSession({
      run: async (io) => {
        io.onMessage?.(never);
        return await new Promise<number>(() => undefined);
      },
      onStop: () => new Promise<void>(() => undefined),
    });
    const taken = session.sendMessage("do not commit yet");
    void session.stop();
    expect(await taken).toBe(false);
  });

  test("stays taken when the worker's answer comes together with the run's end", async () => {
    let take: (taken: boolean) => void = () => undefined;
    const { session, finish } = worker(
      () =>
        new Promise<boolean>((resolve) => {
          take = resolve;
        }),
    );
    const taken = session.sendMessage("do not commit yet");
    take(true);
    finish();
    expect(await taken).toBe(true);
    await drain(session);
  });
});

describe("a worker in a process of its own", () => {
  test("answers each message by its id, the one that came before the worker could take it too", async () => {
    let feed: ReadableStreamDefaultController<Uint8Array> | undefined;
    const input = new ReadableStream<Uint8Array>({
      start: (controller) => {
        feed = controller;
      },
    });
    const written: string[] = [];
    let both: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => {
      both = resolve;
    });
    let read: () => void = () => undefined;
    const stopRead = new Promise<void>((resolve) => {
      read = resolve;
    });
    const channel = new ChildChannel(
      input,
      (text) => {
        written.push(text);
        if (written.length === 2) both();
      },
      () => undefined,
      undefined,
      () => read(),
    );
    channel.start();
    const line = (value: string): void => feed?.enqueue(new TextEncoder().encode(`${value}\n`));
    line(JSON.stringify({ type: "message", id: 1, text: "early" }));
    line("stop");
    await stopRead;
    channel.io.onMessage?.((text) => Promise.resolve(text === "early"));
    line(JSON.stringify({ type: "message", id: 2, text: "later" }));
    await answered;
    expect(written.map((one) => JSON.parse(one) as unknown)).toEqual([
      { type: "message_ack", id: 1, taken: true },
      { type: "message_ack", id: 2, taken: false },
    ]);
    feed?.close();
  });
});

describe("a message to an agent's session", () => {
  test("is not taken when the run ends before the agent answers", async () => {
    const session = new SessionRuntime({ supportsMessages: true });
    session.setMessageHandler(never);
    const taken = session.sendMessage("do not commit yet");
    session.end("done");
    expect(await taken).toBe(false);
  });

  test("is not taken when the session is stopped before the agent answers", async () => {
    const session = new SessionRuntime({ supportsMessages: true });
    session.setMessageHandler(never);
    session.setStopHandler(() => new Promise<void>(() => undefined));
    const taken = session.sendMessage("do not commit yet");
    void session.stop();
    expect(await taken).toBe(false);
  });
});
