// Two actions of a session that overlap: the newest wins, whichever answers first. Every port call a case waits at
// is held by hand, so the order is the case's own.
import { describe, expect, test } from "bun:test";
import type { Choice } from "../../src/logic/host";
import { Session, type SessionPorts } from "../../src/logic/session";

const OLD = "http://10.0.0.1:8766";
const A = "http://10.0.0.2:8766";
const B = "http://10.0.0.3:8766";
const LOCAL = "http://127.0.0.1:8766";

interface Gate {
  /** The call is made and waits. */
  readonly reached: Promise<void>;
  readonly release: () => void;
}

function world(options: { readonly choice?: Choice; readonly kept?: [string, string][] } = {}) {
  let choice: Choice = options.choice ?? { kind: "remote", address: OLD };
  const items = new Map<string, string>(options.kept ?? [[OLD, "good-old"]]);
  const writes: string[] = [];
  const failing = new Map<string, string>();
  const requests: { readonly origin: string; readonly token: string | null; readonly signal: AbortSignal | null | undefined }[] = [];
  const held = new Map<string, { readonly arrive: () => void; readonly open: Promise<void> }>();
  /** Holds the next call named `name`; a write is held after it took effect. */
  const hold = (name: string): Gate => {
    const reached = Promise.withResolvers<void>();
    const open = Promise.withResolvers<void>();
    held.set(name, { arrive: () => reached.resolve(), open: open.promise });
    return { reached: reached.promise, release: () => open.resolve() };
  };
  const pass = async (name: string): Promise<void> => {
    const gate = held.get(name);
    if (gate === undefined) return;
    held.delete(name);
    gate.arrive();
    await gate.open;
  };
  const saved = () => ({ choice, items: Object.fromEntries(items) });
  /** What was saved after each write. */
  const states: ReturnType<typeof saved>[] = [];
  const logs: string[] = [];
  /** One call of the choice or the keychain: it takes effect unless told to fail, then waits where it is held. */
  const call = async (name: string, effect?: () => void): Promise<void> => {
    const failure = failing.get(name);
    if (failure === undefined && effect !== undefined) {
      effect();
      states.push(saved());
    }
    await pass(name);
    if (failure !== undefined) throw new Error(failure);
  };
  const ports: SessionPorts = {
    readChoice: () => Promise.resolve(choice),
    writeChoice: async (next) => {
      const name = next.kind === "remote" ? next.address : "local";
      await call(`choice ${name}`, () => {
        choice = next;
        writes.push(`choice ${name}`);
      });
    },
    keychain: {
      get: async (server) => {
        await call(`get ${server}`);
        return items.get(server) ?? null;
      },
      set: (server, token) =>
        call(`set ${server}`, () => {
          items.set(server, token);
          writes.push(`set ${server} ${token}`);
        }),
      delete: (server) =>
        call(`delete ${server}`, () => {
          items.delete(server);
          writes.push(`delete ${server}`);
        }),
    },
    log: (line) => void logs.push(line),
    local: async (_ask, keep) => {
      await pass("local");
      await keep(LOCAL, "good-local");
      return { state: "running", url: LOCAL, token: "good-local" };
    },
    // The port goes on after an abort: what an old request still answers must change nothing.
    fetch: async (url, init) => {
      const origin = new URL(url).origin;
      const token = new Headers(init.headers).get("authorization");
      requests.push({ origin, token, signal: init.signal });
      await pass(`fetch ${origin}`);
      if (token?.startsWith("Bearer good") !== true) return Response.json({ message: "the token is not known" }, { status: 401 });
      return Response.json({ projects: [] });
    },
  };
  const session = new Session(ports);
  /** The server and token the session's client asks with. */
  const shown = async (): Promise<string | undefined> => {
    const client = session.client();
    if (client === undefined) return undefined;
    await client.listProjects();
    const last = requests.at(-1);
    return `${last?.origin} ${last?.token?.slice("Bearer ".length)}`;
  };
  /** Fails every call named `name`: `get`, `set` or `delete` and a server, or `choice` and an address or `local`. */
  const fail = (name: string, message: string): void => void failing.set(name, message);
  return { session, hold, fail, writes, requests, shown, saved, states, logs };
}

const remote = (address: string): Choice => ({ kind: "remote", address });
const pairOf = (session: Session, address: string, token = "good-a") => session.pair({ address, token });

describe("the newest action wins", () => {
  test("A answers after B: A changes nothing and is not shown, and its request was aborted when B started", async () => {
    const w = world();
    const slow = w.hold(`fetch ${A}`);
    const a = pairOf(w.session, A);
    await slow.reached;
    expect(w.requests[0]?.signal?.aborted).toBe(false);
    const b = pairOf(w.session, B, "good-b");
    expect(w.requests[0]?.signal?.aborted).toBe(true);
    expect(await b).toEqual({ state: "running", kind: "remote", url: B });
    slow.release();
    expect(await a).toBeUndefined();
    expect(w.saved()).toEqual({ choice: remote(B), items: { [B]: "good-b" } });
    expect(await w.shown()).toBe(`${B} good-b`);
  });

  test("A fails after B: the refusal is not shown", async () => {
    const w = world();
    const slow = w.hold(`fetch ${A}`);
    const a = pairOf(w.session, A, "bad");
    await slow.reached;
    await pairOf(w.session, B, "good-b");
    slow.release();
    expect(await a).toBeUndefined();
    expect(await w.shown()).toBe(`${B} good-b`);
  });

  test("a slow start that a pairing overtakes leaves the pairing in use", async () => {
    const w = world({ kept: [[OLD, "bad"]] });
    const slow = w.hold(`fetch ${OLD}`);
    const starting = w.session.start(false);
    await slow.reached;
    await pairOf(w.session, B, "good-b");
    slow.release();
    expect(await starting).toBeUndefined();
    expect(await w.shown()).toBe(`${B} good-b`);
  });

  test("both the same address: the newer token stays", async () => {
    const w = world();
    const slow = w.hold(`fetch ${A}`);
    const a = pairOf(w.session, A);
    await slow.reached;
    await pairOf(w.session, A, "good-b");
    slow.release();
    expect(await a).toBeUndefined();
    expect(w.saved()).toEqual({ choice: remote(A), items: { [A]: "good-b" } });
    expect(await w.shown()).toBe(`${A} good-b`);
  });

  test("A had stored its token: it is taken away, and B's writes come only after", async () => {
    const w = world();
    const stored = w.hold(`set ${A}`);
    const a = pairOf(w.session, A);
    await stored.reached;
    const answered = w.hold(`fetch ${B}`);
    const b = pairOf(w.session, B, "good-b");
    await answered.reached;
    answered.release();
    // B's answer is in; a turn of the event loop lets it go as far as it can.
    await new Promise<void>((done) => setImmediate(done));
    expect(w.writes).toEqual([`set ${A} good-a`]);
    stored.release();
    expect(await a).toBeUndefined();
    expect(await b).toEqual({ state: "running", kind: "remote", url: B });
    expect(w.writes).toEqual([`set ${A} good-a`, `delete ${A}`, `set ${B} good-b`, `choice ${B}`, `delete ${OLD}`]);
    expect(w.saved()).toEqual({ choice: remote(B), items: { [B]: "good-b" } });
  });

  test("A had stored its token and B has the same address: B's token is the one kept", async () => {
    const w = world();
    const stored = w.hold(`set ${A}`);
    const a = pairOf(w.session, A);
    await stored.reached;
    const b = pairOf(w.session, A, "good-b");
    stored.release();
    expect(await a).toBeUndefined();
    await b;
    expect(w.saved()).toEqual({ choice: remote(A), items: { [A]: "good-b" } });
  });

  test("a new token for the saved address that is overtaken gives way to the one before", async () => {
    const w = world();
    const stored = w.hold(`set ${OLD}`);
    const a = pairOf(w.session, OLD);
    await stored.reached;
    const b = pairOf(w.session, B, "bad");
    stored.release();
    await Promise.all([a, b]);
    expect(w.saved()).toEqual({ choice: remote(OLD), items: { [OLD]: "good-old" } });
  });
});

// A is held in the middle of its save, after its token and before its choice: what comes of it by what B chooses.
describe("an action that has begun to save", () => {
  type World = ReturnType<typeof world>;
  const pairing = { a: (w: World) => pairOf(w.session, A), token: `set ${A}` };
  const thisComputer = { a: (w: World) => w.session.useLocal(), token: `set ${LOCAL}` };
  const savedA = { choice: remote(A), items: { [A]: "good-a" } };
  const savedLocal = { choice: { kind: "local" as const }, items: { [LOCAL]: "good-local" } };
  const savedBefore = { choice: remote(OLD), items: { [OLD]: "good-old" } };

  interface Row {
    readonly name: string;
    readonly a: (w: World) => Promise<unknown>;
    /** The write A is held in: its token, made and not yet followed by its choice. */
    readonly token: string;
    readonly b: (w: World) => Promise<unknown>;
    /** B is this computer, and its server answers only when the case lets it. */
    readonly bWaits?: true;
    readonly saved: { readonly choice: Choice; readonly items: Record<string, string> };
    readonly gives: Record<string, unknown>;
    readonly shown?: string;
  }
  const rows: readonly Row[] = [
    { name: "B pairs with the same address and is refused: A's token and choice are saved", ...pairing, b: (w: World) => pairOf(w.session, A, "bad"), saved: savedA, gives: { state: "unpaired", address: A } },
    { name: "B is a start: A's token and choice are saved and B connects to them", ...pairing, b: (w: World) => w.session.start(false), saved: savedA, gives: { state: "running", url: A }, shown: `${A} good-a` },
    { name: "B's link cannot be read: A's token and choice are saved", ...pairing, b: (w: World) => w.session.pair({ link: "ftp://x" }), saved: savedA, gives: { state: "failed" } },
    { name: "B pairs with another address and is refused: A's token and choice are taken back", ...pairing, b: (w: World) => pairOf(w.session, B, "bad"), saved: savedBefore, gives: { state: "unpaired", address: B } },
    // B's own server answers only after A has ended, so what is saved then is what A left.
    { name: "B is this computer: A is taken back", ...pairing, b: (w: World) => w.session.useLocal(), bWaits: true, saved: savedBefore, gives: { state: "running", url: LOCAL } },
    { name: "A and B are both this computer: A is saved", ...thisComputer, b: (w: World) => w.session.useLocal(), bWaits: true, saved: savedLocal, gives: { state: "running", url: LOCAL }, shown: `${LOCAL} good-local` },
  ];

  for (const row of rows) {
    test(row.name, async () => {
      const w = world();
      const stored = w.hold(row.token);
      const a = row.a(w);
      await stored.reached;
      const local = row.bWaits === true ? w.hold("local") : undefined;
      const b = row.b(w);
      stored.release();
      expect(await a).toBeUndefined();
      expect(w.saved()).toEqual(row.saved);
      local?.release();
      expect(await b).toMatchObject(row.gives);
      if (row.shown !== undefined) expect(await w.shown()).toBe(row.shown);
    });
  }
});

describe("this computer and a pairing", () => {
  test("this computer chosen while a pairing is asked: the pairing changes nothing", async () => {
    const w = world();
    const slow = w.hold(`fetch ${A}`);
    const a = pairOf(w.session, A);
    await slow.reached;
    expect(await w.session.useLocal()).toEqual({ state: "running", kind: "local", url: LOCAL });
    slow.release();
    expect(await a).toBeUndefined();
    expect(w.saved()).toEqual({ choice: { kind: "local" }, items: { [LOCAL]: "good-local" } });
    expect(await w.shown()).toBe(`${LOCAL} good-local`);
  });

  test("a pairing overtakes this computer: no token is made for it, and the choice stays the pairing", async () => {
    const w = world();
    const slow = w.hold("local");
    const local = w.session.useLocal();
    await slow.reached;
    await pairOf(w.session, B, "good-b");
    slow.release();
    expect(await local).toBeUndefined();
    expect(w.saved()).toEqual({ choice: remote(B), items: { [B]: "good-b" } });
    expect(await w.shown()).toBe(`${B} good-b`);
  });

  test("a pairing overtakes this computer while its token is stored: the token is taken away", async () => {
    const w = world();
    const stored = w.hold(`set ${LOCAL}`);
    const local = w.session.useLocal();
    await stored.reached;
    const b = pairOf(w.session, B, "good-b");
    stored.release();
    expect(await local).toBeUndefined();
    await b;
    expect(w.saved()).toEqual({ choice: remote(B), items: { [B]: "good-b" } });
  });

});


// Every step of a save (the new server's token, the choice, the old server's token) and what goes wrong at it. The rule
// checked after each write and at the end: the stored choice has its token, and at most one token more is left.
describe("a stored choice always has its token", () => {
  type World = ReturnType<typeof world>;
  type Saved = ReturnType<World["saved"]>;
  const holds = ({ choice, items }: Saved): boolean => {
    const chosen = choice.kind === "remote" ? choice.address : LOCAL;
    return items[chosen]?.startsWith("good") === true && Object.keys(items).length <= 2;
  };

  interface Row {
    readonly name: string;
    /** The calls that fail, each with a message of its own. */
    readonly fails?: readonly string[];
    /** The call during which a newer action chooses another server. */
    readonly overruledAt?: string;
    readonly left: Saved;
    /** The call whose failure is the one shown; the action succeeds without it. */
    readonly shows?: string;
    /** Whether a token too many is told to the log. */
    readonly logs?: true;
  }

  const both = (server: string, token: string, run: (w: World) => Promise<unknown>) => {
    const name = server === LOCAL ? "local" : server;
    const choice: Choice = server === LOCAL ? { kind: "local" } : remote(server);
    const before = { choice: remote(OLD), items: { [OLD]: "good-old" } };
    const after = { choice, items: { [server]: token } };
    const spareNew = { choice: remote(OLD), items: { [OLD]: "good-old", [server]: token } };
    const spareOld = { choice, items: { [OLD]: "good-old", [server]: token } };
    const step = { read: `get ${server}`, write: `set ${server}`, unwrite: `delete ${server}`, choice: `choice ${name}`, unchoice: `choice ${OLD}`, readOld: `get ${OLD}`, forget: `delete ${OLD}`, unforget: `set ${OLD}` };
    const rows: readonly Row[] = [
      { name: "nothing fails", left: after },
      { name: "new token: the read fails", fails: [step.read], left: after },
      { name: "new token: the write fails", fails: [step.write], left: before, shows: step.write },
      { name: "new token: overruled during the read", overruledAt: step.read, left: before },
      { name: "new token: overruled during the write", overruledAt: step.write, left: before },
      { name: "new token: overruled during the write, and the undo fails", overruledAt: step.write, fails: [step.unwrite], left: spareNew },
      { name: "choice: the write fails", fails: [step.choice], left: before, shows: step.choice },
      { name: "choice: the write fails, and the new token's undo", fails: [step.choice, step.unwrite], left: spareNew, shows: step.choice },
      { name: "choice: the write fails after the new token's read did", fails: [step.read, step.choice], left: spareNew, shows: step.choice },
      { name: "choice: overruled during the write", overruledAt: step.choice, left: before },
      { name: "choice: overruled during a write that fails", overruledAt: step.choice, fails: [step.choice], left: before },
      { name: "choice: overruled during the write, and the undo fails", overruledAt: step.choice, fails: [step.unchoice], left: spareOld },
      { name: "old token: the read fails", fails: [step.readOld], left: spareOld, logs: true },
      { name: "old token: the delete fails", fails: [step.forget], left: spareOld, logs: true },
      { name: "old token: overruled during the read", overruledAt: step.readOld, left: before },
      { name: "old token: overruled during a read that fails", overruledAt: step.readOld, fails: [step.readOld], left: before, logs: true },
      { name: "old token: overruled during the delete", overruledAt: step.forget, left: before },
      { name: "old token: overruled during a delete that fails", overruledAt: step.forget, fails: [step.forget], left: before, logs: true },
      { name: "old token: overruled during the delete, and its undo fails", overruledAt: step.forget, fails: [step.unforget], left: after },
      { name: "old token: overruled during the delete, and the choice's undo fails", overruledAt: step.forget, fails: [step.unchoice], left: spareOld },
      { name: "old token: overruled during the delete, and the new token's undo fails", overruledAt: step.forget, fails: [step.unwrite], left: spareNew },
    ];
    return { run, rows };
  };

  const again = { choice: remote(OLD), items: { [OLD]: "good-a" } };
  const kept = { choice: remote(OLD), items: { [OLD]: "good-old" } };
  const sameAddress: readonly Row[] = [
    { name: "nothing fails", left: again },
    { name: "the token's write fails", fails: [`set ${OLD}`], left: kept, shows: `set ${OLD}` },
    { name: "the choice's write fails", fails: [`choice ${OLD}`], left: kept, shows: `choice ${OLD}` },
    { name: "the choice's write fails after the token's read did", fails: [`get ${OLD}`, `choice ${OLD}`], left: again, shows: `choice ${OLD}` },
    { name: "overruled during the token's write", overruledAt: `set ${OLD}`, left: kept },
    { name: "overruled during the choice's write", overruledAt: `choice ${OLD}`, left: kept },
  ];

  for (const [action, { run, rows }] of [
    ["this computer", both(LOCAL, "good-local", (w) => w.session.useLocal())],
    ["a pairing", both(A, "good-a", (w) => pairOf(w.session, A))],
    ["a pairing with the saved address", { run: (w: World) => pairOf(w.session, OLD), rows: sameAddress }],
  ] as const) {
    for (const row of rows) {
      test(`${action}: ${row.name}`, async () => {
        const w = world();
        for (const call of row.fails ?? []) w.fail(call, `failed: ${call}`);
        const gate = row.overruledAt === undefined ? undefined : w.hold(row.overruledAt);
        const running = run(w);
        if (gate === undefined) {
          expect(await running).toMatchObject(row.shows === undefined ? { state: "running" } : { state: "failed", message: `failed: ${row.shows}` });
        } else {
          await gate.reached;
          const newer = pairOf(w.session, B, "bad");
          gate.release();
          expect(await running).toBeUndefined();
          await newer;
        }
        expect(w.saved()).toEqual(row.left);
        // What a stop after any of the writes would have left, and what is left now.
        expect([...w.states, w.saved()].filter((state) => !holds(state))).toEqual([]);
        expect(w.logs.map((line) => line.includes(OLD) && !line.includes("good"))).toEqual(row.logs === true ? [true] : []);
      });
    }
  }
});
