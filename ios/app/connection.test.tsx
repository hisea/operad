// The connection on its own (`nsh test connection.test.tsx`): the ports are
// maps and a made-up fetch; the server is never reached.
import { expect, test } from "nsh/test";
import { READ_GAP_MS } from "../../desktop/src/logic/changes";
import { ATTEMPT_MS, Connection, LINE_AFTER_MS, RETRY_MS, type ConnectionPorts } from "./connection";
import { SERVER, TOKEN } from "./stand-in";

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("a pairing waits for the forget that a 401 started", async () => {
  const keychain = new Map<string, string>();
  let storage: string | undefined;
  let refuse = false;
  let reads = 0;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const connection = new Connection({
    readChoice: () => Promise.resolve(storage === undefined ? { kind: "local" } : { kind: "remote", address: storage }),
    writeChoice: (choice) => {
      storage = choice.kind === "remote" ? choice.address : undefined;
      return Promise.resolve();
    },
    keychain: {
      get: (server) => Promise.resolve(keychain.get(server) ?? null),
      set: (server, token) => Promise.resolve(void keychain.set(server, token)),
      delete: (server) => Promise.resolve(void keychain.delete(server)),
    },
    local: () => Promise.resolve({ state: "declined" }),
    fetch: (url) => {
      reads += 1;
      if (refuse || !String(url).startsWith(SERVER)) return Promise.resolve(json(401, { message: "the token is not known" }));
      if (String(url).endsWith("/v1/inbox")) return Promise.resolve(json(200, { items: [] }));
      if (String(url).endsWith("/v1/events")) return Promise.resolve(new Response("", { status: 200, headers: { "content-type": "text/event-stream" } }));
      if (String(url).endsWith("/v1/projects")) return Promise.resolve(json(200, { projects: [] }));
      return Promise.resolve(json(200, { bots: [] }));
    },
    forget: async () => {
      await gate;
      keychain.clear();
      storage = undefined;
    },
  });
  await connection.pair({ address: SERVER, token: TOKEN });
  expect(connection.state()?.state).toBe("running");
  refuse = true;
  await connection.client()?.readInbox().catch(() => undefined);
  expect(connection.state()?.state).toBe("unpaired");
  refuse = false;
  const before = reads;
  const pairing = connection.pair({ address: SERVER, token: TOKEN });
  await Promise.resolve();
  expect(reads).toBe(before);
  release();
  await pairing;
  expect(connection.state()?.state).toBe("running");
  expect(keychain.get(SERVER)).toBe(TOKEN);
});

test("a late 401 of a request from before a new pairing does not unpair the new one", async () => {
  const keychain = new Map<string, string>();
  let storage: string | undefined;
  let late: () => void = () => undefined;
  let holdNext = false;
  const connection = new Connection({
    readChoice: () => Promise.resolve(storage === undefined ? { kind: "local" } : { kind: "remote", address: storage }),
    writeChoice: (choice) => {
      storage = choice.kind === "remote" ? choice.address : undefined;
      return Promise.resolve();
    },
    keychain: {
      get: (server) => Promise.resolve(keychain.get(server) ?? null),
      set: (server, token) => Promise.resolve(void keychain.set(server, token)),
      delete: (server) => Promise.resolve(void keychain.delete(server)),
    },
    local: () => Promise.resolve({ state: "declined" }),
    fetch: (url) => {
      if (holdNext && String(url).endsWith("/v1/inbox")) {
        holdNext = false;
        return new Promise<Response>((resolve) => {
          late = () => resolve(json(401, { message: "the token is not known" }));
        });
      }
      if (String(url).endsWith("/v1/inbox")) return Promise.resolve(json(200, { items: [] }));
      if (String(url).endsWith("/v1/events")) return Promise.resolve(new Response("", { status: 200, headers: { "content-type": "text/event-stream" } }));
      if (String(url).endsWith("/v1/projects")) return Promise.resolve(json(200, { projects: [] }));
      return Promise.resolve(json(200, { bots: [] }));
    },
    forget: () => {
      keychain.clear();
      storage = undefined;
      return Promise.resolve();
    },
  });
  await connection.pair({ address: SERVER, token: TOKEN });
  holdNext = true;
  const old = connection.client()?.readInbox().catch(() => undefined);
  await connection.pair({ address: SERVER, token: TOKEN });
  expect(connection.state()?.state).toBe("running");
  late();
  await old;
  expect(connection.state()?.state).toBe("running");
  expect(keychain.get(SERVER)).toBe(TOKEN);
  expect(storage).toBe(SERVER);
});

// The app opened away from home: the saved address gives no answer at all. A clock moved by hand stands in for time.
const TAILNET = "https://operad-mac.example.ts.net:8766";

class HandClock {
  now = 0;
  private next = 1;
  private readonly timers = new Map<number, { at: number; tick: () => void }>();
  setTimeout(tick: () => void, ms: number): unknown {
    const id = this.next++;
    this.timers.set(id, { at: this.now + ms, tick });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.timers.delete(Number(handle));
  }
  // Moves the clock, running each timer in its order.
  async advance(ms: number): Promise<void> {
    const end = this.now + ms;
    for (;;) {
      const due = [...this.timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (due === undefined) break;
      this.timers.delete(due[0]);
      this.now = due[1].at;
      due[1].tick();
      await settle();
    }
    this.now = end;
    await settle();
  }
}

const settle = async (): Promise<void> => {
  for (let at = 0; at < 20; at += 1) await Promise.resolve();
};

interface Hung {
  readonly connection: Connection;
  readonly clock: HandClock;
  readonly requests: { url: string; ended: boolean }[];
  readonly forgotten: (string | undefined)[];
  setAnswer(answer: ((url: string) => Response) | undefined): void;
  setNode(running: boolean): void;
}

// A connection paired with `address` whose requests never end (until `setAnswer`), and end with an abort when their signal does.
function hung(address: string, options: { paired?: boolean; node?: boolean } = {}): Hung {
  const clock = new HandClock();
  const requests: { url: string; ended: boolean }[] = [];
  const forgotten: (string | undefined)[] = [];
  let answer: ((url: string) => Response) | undefined;
  let nodeRuns = false;
  const listeners = new Set<() => void>();
  let storage: string | undefined = options.paired === false ? undefined : address;
  const ports: ConnectionPorts = {
    readChoice: () => Promise.resolve(storage === undefined ? { kind: "local" } : { kind: "remote", address: storage }),
    writeChoice: () => Promise.resolve(),
    keychain: {
      get: () => Promise.resolve(storage === undefined ? null : TOKEN),
      set: () => Promise.resolve(),
      delete: () => Promise.resolve(),
    },
    local: () => Promise.resolve({ state: "declined" }),
    fetch: (url, init) => {
      const request = { url: String(url), ended: false };
      requests.push(request);
      if (answer !== undefined) {
        request.ended = true;
        return Promise.resolve(answer(request.url));
      }
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          request.ended = true;
          reject(new Error("aborted"));
        });
      });
    },
    forget: (gone) => {
      forgotten.push(gone);
      storage = undefined;
      return Promise.resolve();
    },
    ...(options.node === true
      ? {
          node: {
            through: (where: string) => where.includes(".ts.net"),
            running: () => nodeRuns,
            onChange: (listener: () => void) => {
              listeners.add(listener);
              return () => void listeners.delete(listener);
            },
          },
        }
      : {}),
  };
  const connection = new Connection(ports, clock);
  return {
    connection,
    clock,
    requests,
    forgotten,
    setAnswer: (next) => {
      answer = next;
    },
    setNode: (running) => {
      nodeRuns = running;
      for (const listener of [...listeners]) listener();
    },
  };
}

const okAnswer = (url: string): Response => {
  if (url.endsWith("/v1/inbox")) return json(200, { items: [] });
  if (url.endsWith("/v1/events")) return new Response("", { status: 200, headers: { "content-type": "text/event-stream" } });
  if (url.endsWith("/v1/projects")) return json(200, { projects: [] });
  return json(200, { bots: [] });
};

test("opened with a saved address that gives no answer: the pages show at once, the line comes after a moment, the attempt ends at its limit and the retries follow", async () => {
  const h = hung(SERVER);
  void h.connection.start();
  await settle();
  expect(h.connection.opening()).toBe(true);
  expect(h.connection.waiting()).toBe(false);
  expect(h.connection.address()).toBe(SERVER);
  expect(h.requests).toHaveLength(1);
  await h.clock.advance(LINE_AFTER_MS - 1);
  expect(h.connection.waiting()).toBe(false);
  await h.clock.advance(1);
  expect(h.connection.waiting()).toBe(true);
  await h.clock.advance(ATTEMPT_MS - LINE_AFTER_MS - 1);
  expect(h.requests[0]?.ended).toBe(false);
  await h.clock.advance(1);
  expect(h.requests[0]?.ended).toBe(true);
  expect(h.connection.opening()).toBe(false);
  expect(h.connection.state()?.state).toBe("failed");
  expect(h.requests).toHaveLength(1);
  await h.clock.advance(RETRY_MS[0] ?? 0);
  expect(h.requests).toHaveLength(2);
  await h.clock.advance(ATTEMPT_MS);
  expect(h.requests[1]?.ended).toBe(true);
  await h.clock.advance(RETRY_MS[1] ?? 0);
  expect(h.requests).toHaveLength(3);
});

test("the node coming up ends a hanging attempt and begins a new one at once", async () => {
  const h = hung(SERVER);
  void h.connection.start();
  await settle();
  await h.clock.advance(500);
  h.connection.nodeRunning();
  await settle();
  expect(h.requests[0]?.ended).toBe(true);
  expect(h.requests).toHaveLength(2);
  expect(h.requests[1]?.ended).toBe(false);
});

test("a change of network or a return to the foreground ends a hanging attempt and begins a new one at once", async () => {
  const h = hung(SERVER);
  void h.connection.start();
  await settle();
  await h.clock.advance(500);
  h.connection.resume();
  await settle();
  expect(h.requests[0]?.ended).toBe(true);
  expect(h.requests).toHaveLength(2);
  // And while it waits for a retry, the same.
  await h.clock.advance(ATTEMPT_MS);
  expect(h.requests[1]?.ended).toBe(true);
  h.connection.resume();
  await settle();
  expect(h.requests).toHaveLength(3);
});

test("an address that answers quickly never shows the line", async () => {
  const h = hung(SERVER);
  h.setAnswer(okAnswer);
  const seen: boolean[] = [];
  void h.connection.start();
  await settle();
  seen.push(h.connection.waiting());
  await h.clock.advance(LINE_AFTER_MS * 3);
  seen.push(h.connection.waiting());
  expect(seen).toEqual([false, false]);
  expect(h.connection.opening()).toBe(false);
  expect(h.connection.state()?.state).toBe("running");
});

test("a token the server refuses leads to Pair with its message", async () => {
  const h = hung(SERVER);
  h.setAnswer(() => json(401, { message: "the token is not known" }));
  await h.connection.start();
  expect(h.connection.opening()).toBe(false);
  expect(h.connection.waiting()).toBe(false);
  const state = h.connection.state();
  expect(state?.state).toBe("unpaired");
  expect(state?.state === "unpaired" ? state.message : undefined).toBe("the token is not known");
  expect(h.forgotten).toEqual([SERVER]);
});

test("with no pairing the app shows Pair without opening", async () => {
  const h = hung(SERVER, { paired: false });
  await h.connection.start();
  expect(h.connection.opening()).toBe(false);
  expect(h.connection.state()?.state).toBe("unpaired");
  expect(h.requests).toHaveLength(0);
});

test("Unpair works while the first attempt hangs", async () => {
  const h = hung(SERVER);
  void h.connection.start();
  await settle();
  await h.clock.advance(LINE_AFTER_MS - 500);
  await h.connection.unpair();
  await settle();
  expect(h.requests[0]?.ended).toBe(true);
  expect(h.connection.opening()).toBe(false);
  expect(h.connection.waiting()).toBe(false);
  expect(h.connection.state()?.state).toBe("unpaired");
  expect(h.forgotten).toEqual([SERVER]);
  await h.clock.advance(60_000);
  expect(h.requests).toHaveLength(1);
});

test("a request through the node counts its limit from when the node runs", async () => {
  const h = hung(TAILNET, { node: true });
  void h.connection.start();
  await settle();
  await h.clock.advance(60_000);
  expect(h.requests[0]?.ended).toBe(false);
  h.setNode(true);
  await h.clock.advance(ATTEMPT_MS - 1);
  expect(h.requests[0]?.ended).toBe(false);
  await h.clock.advance(1);
  expect(h.requests[0]?.ended).toBe(true);
});

test("a wiki list read asked for before the client is there reads once the client is", async () => {
  const clock = new HandClock();
  let wikiReads = 0;
  const connection = new Connection(
    {
      readChoice: () => Promise.resolve({ kind: "remote", address: SERVER }),
      writeChoice: () => Promise.resolve(),
      keychain: {
        get: () => Promise.resolve(TOKEN),
        set: () => Promise.resolve(),
        delete: () => Promise.resolve(),
      },
      local: () => Promise.resolve({ state: "declined" }),
      fetch: (url) => {
        if (String(url).endsWith("/v1/events")) return new Promise<Response>(() => undefined);
        if (String(url).endsWith("/v1/wiki")) {
          wikiReads += 1;
          return Promise.resolve(json(200, { notes: [{ path: "a.md", name: "a" }] }));
        }
        return Promise.resolve(okAnswer(String(url)));
      },
      forget: () => Promise.resolve(),
    },
    clock,
  );
  const release = connection.holdWikiView();
  connection.wikiNotes.reload();
  await settle();
  expect(wikiReads).toBe(0);
  expect(connection.wikiNotes.value()).toBeUndefined();
  await connection.start();
  await settle();
  await clock.advance(READ_GAP_MS);
  await settle();
  expect(wikiReads).toBe(1);
  expect(connection.wikiNotes.value()?.notes).toHaveLength(1);
  release();
  connection.wikiNotes.dispose();
});
