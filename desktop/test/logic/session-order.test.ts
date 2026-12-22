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
  const ports: SessionPorts = {
    readChoice: () => Promise.resolve(choice),
    writeChoice: async (next) => {
      const name = next.kind === "remote" ? next.address : "local";
      const failure = failing.get(`choice ${name}`);
      if (failure !== undefined) throw new Error(failure);
      choice = next;
      writes.push(`choice ${name}`);
      await pass(`choice ${name}`);
    },
    keychain: {
      get: (server) => {
        const failure = failing.get(`get ${server}`);
        failing.delete(`get ${server}`);
        return failure === undefined ? Promise.resolve(items.get(server) ?? null) : Promise.reject(new Error(failure));
      },
      set: async (server, token) => {
        const failure = failing.get(server);
        if (failure !== undefined) throw new Error(failure);
        items.set(server, token);
        writes.push(`set ${server} ${token}`);
        await pass(`set ${server}`);
      },
      delete: async (server) => {
        const failure = failing.get(`delete ${server}`);
        if (failure !== undefined) throw new Error(failure);
        items.delete(server);
        writes.push(`delete ${server}`);
        await pass(`delete ${server}`);
      },
    },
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
  const saved = () => ({ choice, items: Object.fromEntries(items) });
  /** Fails the storing of a server's token; `choice <name>` the saving of a choice, `delete <server>` a removal, `get <server>` one reading. */
  const failSet = (server: string, message: string): void => void failing.set(server, message);
  return { session, hold, failSet, writes, requests, shown, saved };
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

  for (const [when, step] of [
    ["its choice", `choice ${A}`],
    ["the removal of the token before", `delete ${OLD}`],
  ] as const) {
    test(`B is refused after A wrote ${when}: what was saved before is what is saved`, async () => {
      const w = world();
      const written = w.hold(step);
      const a = pairOf(w.session, A);
      await written.reached;
      const b = pairOf(w.session, B, "bad");
      written.release();
      expect(await a).toBeUndefined();
      expect(await b).toMatchObject({ state: "unpaired", address: B });
      expect(w.saved()).toEqual({ choice: remote(OLD), items: { [OLD]: "good-old" } });
      expect(w.session.client()).toBeUndefined();
    });
  }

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

  for (const [when, step] of [
    ["the other token is removed", `delete ${OLD}`],
    ["the choice is written", "choice local"],
  ] as const) {
    test(`a pairing overtakes this computer while ${when}: the token made for this computer is taken away too`, async () => {
      const w = world();
      const written = w.hold(step);
      const local = w.session.useLocal();
      await written.reached;
      const b = pairOf(w.session, B, "bad");
      written.release();
      expect(await local).toBeUndefined();
      await b;
      expect(w.saved()).toEqual({ choice: remote(OLD), items: { [OLD]: "good-old" } });
    });
  }

  test("a token for this computer that cannot be stored is shown as a failure, and the choice stays", async () => {
    const w = world();
    w.failSet(LOCAL, "the keychain is locked");
    expect(await w.session.useLocal()).toEqual({ state: "failed", message: "the keychain is locked" });
    expect(w.saved()).toEqual({ choice: remote(OLD), items: { [OLD]: "good-old" } });
    expect(w.session.client()).toBeUndefined();
  });

  test("a pairing overtakes this computer while the other token is removed: it comes back before the pairing's writes", async () => {
    const w = world();
    const removed = w.hold(`delete ${OLD}`);
    const local = w.session.useLocal();
    await removed.reached;
    const b = pairOf(w.session, B, "bad");
    removed.release();
    expect(await local).toBeUndefined();
    await b;
    expect(w.saved().choice).toEqual(remote(OLD));
    expect(w.saved().items[OLD]).toBe("good-old");
  });
});

describe("a save that fails or stops part of the way", () => {
  type World = ReturnType<typeof world>;
  const before = { choice: remote(OLD), items: { [OLD]: "good-old" } };
  const useLocal = (w: World) => w.session.useLocal();
  const pairA = (w: World) => pairOf(w.session, A);

  for (const { name, run, choice, also, left } of [
    { name: "this computer", run: useLocal, choice: "choice local", also: undefined, left: before },
    { name: "a pairing", run: pairA, choice: `choice ${A}`, also: undefined, left: before },
    { name: "a new token for the saved address", run: (w: World) => pairOf(w.session, OLD), choice: `choice ${OLD}`, also: undefined, left: before },
    { name: "a new token for the saved address, whose earlier one could not be read", run: (w: World) => pairOf(w.session, OLD), choice: `choice ${OLD}`, also: `get ${OLD}`, left: { choice: remote(OLD), items: { [OLD]: "good-a" } } },
    { name: "this computer, and its token cannot be taken back", run: useLocal, choice: "choice local", also: `delete ${LOCAL}`, left: { choice: remote(OLD), items: { [OLD]: "good-old", [LOCAL]: "good-local" } } },
  ]) {
    test(`${name}: the choice cannot be saved, so the choice before stays with a token and that failure is the one shown`, async () => {
      const w = world();
      w.failSet(choice, "the disk is full");
      if (also !== undefined) w.failSet(also, "the keychain is locked");
      expect(await run(w)).toEqual({ state: "failed", message: "the disk is full" });
      expect(w.saved()).toEqual(left);
      // The app started again connects to the server it still has chosen.
      expect(await w.session.start(false)).toMatchObject({ state: "running", url: OLD });
    });
  }

  for (const { name, run, steps, url } of [
    { name: "this computer", run: useLocal, steps: [`set ${LOCAL}`, "choice local", `delete ${OLD}`], url: LOCAL },
    { name: "a pairing", run: pairA, steps: [`set ${A}`, `choice ${A}`, `delete ${OLD}`], url: A },
  ]) {
    test(`${name}: a stop after any step leaves a choice with its token`, async () => {
      for (const [place, step] of steps.entries()) {
        const w = world();
        const written = w.hold(step);
        const running = run(w);
        await written.reached;
        // What a stop here leaves on the disk: the chosen server's token is there.
        const { choice, items } = w.saved();
        expect(choice).toEqual(place === 0 ? remote(OLD) : url === LOCAL ? { kind: "local" } : remote(url));
        expect(items[place === 0 ? OLD : url]).toStartWith("good");
        written.release();
        await running;
      }
    });
  }

  test("an overruled pairing whose old token cannot be put back keeps the choice that has one", async () => {
    const w = world();
    const removed = w.hold(`delete ${OLD}`);
    const a = pairA(w);
    await removed.reached;
    w.failSet(OLD, "the keychain is locked");
    const b = pairOf(w.session, B, "bad");
    removed.release();
    await Promise.all([a, b]);
    expect(w.saved()).toEqual({ choice: remote(A), items: { [A]: "good-a" } });
  });
});
