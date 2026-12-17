import { describe, expect, test } from "bun:test";
import { readEvents, type ChatEvent } from "../../src/api/operad-api";
import { shellClient } from "../../src/mainview/client";
import type { Host, HostAnswer, HostEvent, HostFetch } from "../../src/shared/host";

/** A shell that answers each request with `answer` and lets the test send events. */
function fakeHost(answer: (request: HostFetch) => HostAnswer): {
  readonly host: Host;
  readonly requests: HostFetch[];
  readonly cancelled: string[];
  send(event: HostEvent): void;
} {
  const listeners = new Set<(event: HostEvent) => void>();
  const requests: HostFetch[] = [];
  const cancelled: string[] = [];
  const unused = async (): Promise<never> => Promise.reject(new Error("not used"));
  const host: Host = {
    ensureServer: unused,
    pair: unused,
    useLocal: unused,
    choice: unused,
    updateState: unused,
    checkForUpdates: unused,
    restartForUpdate: unused,
    openInboxLink: unused,
    fetch: async (request) => {
      requests.push(request);
      return answer(request);
    },
    cancel: async (id) => {
      cancelled.push(id);
    },
    listen: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { host, requests, cancelled, send: (event) => [...listeners].forEach((listener) => listener(event)) };
}

describe("the window's client", () => {
  test("hands each request of the generated client to the shell, without a token", async () => {
    const shell = fakeHost(() => ({ status: 200, headers: { "content-type": "application/json" }, body: '{"chat":"c1","question":"q1"}' }));
    const receipt = await shellClient(shell.host).answerQuestion("c1", "q1", { choice: "SQLite" });
    expect(receipt).toEqual({ chat: "c1", question: "q1" });
    const sent = shell.requests[0];
    expect(sent?.method).toBe("POST");
    expect(sent?.path).toBe("/v1/chats/c1/questions/q1/answer");
    expect(sent?.body).toBe('{"choice":"SQLite"}');
    expect(sent?.stream).toBe(false);
    expect(sent?.headers["authorization"]).toBeUndefined();
  });

  test("a refusal becomes the server's line; no answer is an error", async () => {
    const refused = fakeHost(() => ({ status: 409, headers: {}, body: '{"message":"task \\"t1\\" is done"}' }));
    await expect(shellClient(refused.host).closeTask("t1")).rejects.toThrow('task "t1" is done');
    const silent = fakeHost(() => ({ status: 0, headers: {}, body: "connection refused" }));
    await expect(shellClient(silent.host).listBots()).rejects.toThrow("connection refused");
  });

  test("a stream's chunks, even those before the answer, are read as its events until its end", async () => {
    let shell: ReturnType<typeof fakeHost> | undefined;
    shell = fakeHost((request) => {
      // The first chunk comes before the answer's head.
      shell?.send({ kind: "chunk", id: request.id, text: 'id: 6\ndata: {"type":"output","from":0,' });
      return { status: 200, headers: { "content-type": "text/event-stream" }, body: "" };
    });
    const response = await shellClient(shell.host).chatEvents("c1", "5");
    const sent = shell.requests[0];
    expect(sent?.stream).toBe(true);
    expect(sent?.headers["last-event-id"]).toBe("5");
    const id = sent?.id ?? "";
    shell.send({ kind: "chunk", id: "another", text: "data: {}\n\n" });
    shell.send({ kind: "chunk", id, text: '"text":"Hi"}\n\n' });
    shell.send({ kind: "end", id });
    const events = [];
    for await (const event of readEvents<ChatEvent>(response)) events.push(event);
    expect(events).toEqual([{ id: "6", data: { type: "output", from: 0, text: "Hi" } }]);
  });

  test("stopping a stream tells the shell", async () => {
    const shell = fakeHost(() => ({ status: 200, headers: {}, body: "" }));
    const stop = new AbortController();
    await shellClient(shell.host).chatEvents("c1", undefined, stop.signal);
    stop.abort();
    expect(shell.cancelled).toEqual([shell.requests[0]?.id ?? "?"]);
  });
});
