import { afterAll, describe, expect, test } from "bun:test";
import { chatEventStream } from "../../src/connection/stream.ts";
import {
  markClientTokenUsed,
  renameClientToken,
  revokeClientToken,
  verifyClientToken,
  type Chats,
  type Store,
} from "../../src/index.ts";
import { cleanupTempRoots } from "../support.ts";
import { follow, httpFixture, outputReaches, type HttpFixture } from "./http-support.ts";

afterAll(cleanupTempRoots);

/** The fixture's store and chats, counting the watchers a stream holds. */
function counted(f: HttpFixture) {
  const held = { facts: 0, output: 0 };
  const store = new Proxy<Store>(f.store, {
    get(target, key) {
      if (key === "watch") {
        return (...args: Parameters<Store["watch"]>) => {
          held.facts += 1;
          const stop = target.watch(...args);
          return () => {
            held.facts -= 1;
            stop();
          };
        };
      }
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const chats = new Proxy<Chats>(f.chats, {
    get(target, key) {
      if (key === "watchOutput") {
        return (...args: Parameters<Chats["watchOutput"]>) => {
          held.output += 1;
          const stop = target.watchOutput(...args);
          return () => {
            held.output -= 1;
            stop();
          };
        };
      }
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { held, store, chats };
}

/** A project's chat stream on the fixture's parts; `ended` resolves when the server closes it. */
function openStream(
  f: HttpFixture,
  limits: { heartbeatMs: number; streamLimitBytes?: number },
  parts: {
    store?: Store;
    chats?: Chats;
    lastEventId?: string;
    authorised?: () => boolean;
  } = {},
) {
  const ended = Promise.withResolvers<void>();
  let closed = false;
  const response = chatEventStream(
    { ...f.resources, ...limits, ...(parts.store === undefined ? {} : { store: parts.store }), ...(parts.chats === undefined ? {} : { chats: parts.chats }) },
    {
      chat: "project-alpha",
      lastEventId: parts.lastEventId ?? null,
      authorised: parts.authorised ?? (() => true),
      track: () => () => {
        closed = true;
        ended.resolve();
      },
    },
  );
  return { response, ended: ended.promise, closed: () => closed };
}

describe("a chat's stream", () => {
  test("writes a comment line on each heartbeat of the injected clock", async () => {
    const f = await httpFixture();
    const stream = openStream(f, { heartbeatMs: 15_000 });
    const body = stream.response.body;
    if (body === null) throw new Error("no body");
    const reader = body.getReader();
    const decoder = new TextDecoder();
    expect(decoder.decode((await reader.read()).value)).toBe(": open\n\n");
    expect(f.beats.fireTimeoutsOf(15_000)).toBe(1);
    expect(decoder.decode((await reader.read()).value)).toBe(": ping\n\n");
    expect(f.beats.fireTimeoutsOf(15_000)).toBe(1);
    expect(decoder.decode((await reader.read()).value)).toBe(": ping\n\n");
    await reader.cancel();
    // A cancelled stream beats no more.
    expect(f.beats.fireTimeoutsOf(15_000)).toBe(0);
    expect(stream.closed()).toBe(true);
    await f.stop();
  });

  test("a client that never reads is closed once it falls behind the limit, and resumes from its last id", async () => {
    const f = await httpFixture();
    f.chats.open({ id: "project-alpha", agent: "fake", folder: f.root });
    const stream = openStream(f, { heartbeatMs: 15_000, streamLimitBytes: 2_000 });
    // Nothing reads the body.
    let notes = 0;
    while (!stream.closed() && notes < 100) {
      f.chats.note("project-alpha", `note ${notes} ${"x".repeat(200)}`);
      notes += 1;
    }
    await stream.ended;
    expect(notes).toBeGreaterThan(1);
    expect(notes).toBeLessThan(100);
    // Closing keeps what was queued; the note that found the backlog past the limit was not sent.
    const text = await stream.response.text();
    expect(text).toContain(`note ${notes - 2} `);
    expect(text).not.toContain(`note ${notes - 1} `);
    const last = [...text.matchAll(/^id: (\d+)$/gm)].map((match) => match[1]).at(-1);
    expect(last).toBeDefined();
    // The client resumes from its last id and gets what it missed, then what comes after.
    const again = await follow(f, "project-alpha", last);
    expect((await again.next())?.data).toMatchObject({ type: "message", message: { text: expect.stringMatching(new RegExp(`^note ${notes - 1} `)) } });
    f.chats.note("project-alpha", "after the reconnect");
    expect((await again.next())?.data).toMatchObject({ type: "message", message: { text: "after the reconnect" } });
    again.close();
    await f.stop();
  });

  test("a quiet stream whose reader is gone is closed by its own heartbeats", async () => {
    const f = await httpFixture();
    const stream = openStream(f, { heartbeatMs: 15_000, streamLimitBytes: 40 });
    // ": open" is 8 bytes and each ": ping" 8 more; nothing reads them. The fifth
    // ping fills the 40 bytes; the sixth finds nothing read and closes.
    let beats = 0;
    while (!stream.closed() && beats < 10) {
      expect(f.beats.fireTimeoutsOf(15_000)).toBe(1);
      beats += 1;
    }
    expect(beats).toBe(6);
    expect(f.beats.fireTimeoutsOf(15_000)).toBe(0);
    await f.stop();
  });

  test("a resume whose backlog is over the limit closes during the replay and releases both watchers", async () => {
    const f = await httpFixture();
    f.chats.open({ id: "project-alpha", agent: "fake", folder: f.root });
    for (let note = 0; note < 30; note += 1) f.chats.note("project-alpha", `note ${note} ${"x".repeat(200)}`);
    const parts = counted(f);
    const stream = openStream(f, { heartbeatMs: 15_000, streamLimitBytes: 2_000 }, { ...parts, lastEventId: "0" });
    await stream.ended;
    expect(stream.closed()).toBe(true);
    expect(parts.held).toEqual({ facts: 0, output: 0 });
    // A later fact reaches no stream: nothing is left registered.
    f.chats.note("project-alpha", "later");
    expect(parts.held).toEqual({ facts: 0, output: 0 });
    // An open stream does hold both, so the count means something.
    const live = openStream(f, { heartbeatMs: 15_000 }, { ...parts, lastEventId: String(f.store.lastSeq()) });
    expect(parts.held).toEqual({ facts: 1, output: 1 });
    await live.response.body?.cancel();
    expect(parts.held).toEqual({ facts: 0, output: 0 });
    await f.stop();
  });

  test("reacts to revoke and rename facts, not to last-use facts", async () => {
    const f = await httpFixture();
    let checks = 0;
    const stream = openStream(
      f,
      { heartbeatMs: 15_000 },
      {
        lastEventId: String(f.store.lastSeq()),
        authorised: () => {
          checks += 1;
          return verifyClientToken(f.store, f.token) !== undefined;
        },
      },
    );
    markClientTokenUsed(f.store, "desktop", f.now);
    expect(checks).toBe(0);
    expect(stream.closed()).toBe(false);
    renameClientToken(f.store, "desktop", "mac");
    expect(checks).toBeGreaterThan(0);
    expect(stream.closed()).toBe(false);
    revokeClientToken(f.store, "mac");
    expect(stream.closed()).toBe(true);
    await stream.ended;
    await f.stop();
  });

  test("a client that reads drains a few hundred heartbeats and stays open", async () => {
    const f = await httpFixture();
    const stream = openStream(f, { heartbeatMs: 15_000, streamLimitBytes: 40 });
    const body = stream.response.body;
    if (body === null) throw new Error("no body");
    const reader = body.getReader();
    const decoder = new TextDecoder();
    expect(decoder.decode((await reader.read()).value)).toBe(": open\n\n");
    for (let beat = 0; beat < 300; beat += 1) {
      expect(f.beats.fireTimeoutsOf(15_000)).toBe(1);
      expect(decoder.decode((await reader.read()).value)).toBe(": ping\n\n");
    }
    expect(stream.closed()).toBe(false);
    await reader.cancel();
    await f.stop();
  });

  test("a large reply stays open for a slower reader across a heartbeat", async () => {
    const f = await httpFixture();
    f.chats.open({ id: "project-alpha", agent: "fake", folder: f.alpha.projectPath });
    const stream = openStream(f, { heartbeatMs: 15_000, streamLimitBytes: 2_000 });
    const body = stream.response.body;
    if (body === null) throw new Error("no body");
    const reader = body.getReader();
    const decoder = new TextDecoder();
    expect(decoder.decode((await reader.read()).value)).toBe(": open\n\n");
    const round = f.chats.sendMessage("project-alpha", { text: "hello" });
    await f.adapter.session();
    f.adapter.lastSession?.text("y".repeat(10_000));
    let sofar = "";
    while (!sofar.includes('"type":"output"')) {
      const first = await reader.read();
      if (first.done === true) throw new Error("the stream ended");
      sofar += decoder.decode(first.value);
    }
    expect(stream.closed()).toBe(false);
    // Reading one piece is enough: the next heartbeat must not close the stream
    // while the rest of the reply is still in flight.
    expect(f.beats.fireTimeoutsOf(15_000)).toBe(1);
    expect(stream.closed()).toBe(false);
    f.adapter.lastSession?.end("done");
    await round;
    while (!sofar.includes('"from":"agent"')) {
      const next = await reader.read();
      if (next.done === true) throw new Error("the stream ended before the reply message");
      sofar += decoder.decode(next.value);
    }
    expect(sofar).toContain('"type":"message"');
    expect(stream.closed()).toBe(false);
    await reader.cancel();
    await f.stop();
  });

  test("a slow reader is not closed for a replay above 1 MiB at the item limit", async () => {
    const f = await httpFixture();
    f.chats.open({ id: "project-alpha", agent: "fake", folder: f.alpha.projectPath });
    const round = f.chats.sendMessage("project-alpha", { text: "hello" });
    await f.adapter.session();
    const session = f.adapter.lastSession;
    if (session === undefined) throw new Error("no session");
    const longThought = "€".repeat(4_000);
    for (let index = 0; index < 250; index += 1) {
      session.emit({ type: "thinking", text: longThought });
      session.text(".");
    }
    await outputReaches(f, "project-alpha", ".".repeat(250));
    const stream = openStream(f, { heartbeatMs: 15_000 });
    expect(stream.closed()).toBe(false);
    const body = stream.response.body;
    if (body === null) throw new Error("no body");
    const reader = body.getReader();
    const decoder = new TextDecoder();
    expect(decoder.decode((await reader.read()).value)).toBe(": open\n\n");
    let text = "";
    while (!text.includes("event: item")) {
      const next = await reader.read();
      if (next.done === true) throw new Error("the stream ended during the replay");
      text += decoder.decode(next.value);
    }
    // One item read, with several MiB of replay still unread: a heartbeat must not close it.
    expect(f.beats.fireTimeoutsOf(15_000)).toBe(1);
    expect(stream.closed()).toBe(false);
    let items = (text.match(/event: item/g) ?? []).length;
    while (items < 250) {
      const next = await reader.read();
      if (next.done === true) throw new Error("the stream ended during the replay");
      text += decoder.decode(next.value);
      items = (text.match(/event: item/g) ?? []).length;
    }
    expect(items).toBe(250);
    expect(text).toContain('"index":249');
    expect(stream.closed()).toBe(false);
    await reader.cancel();
    session.end("done");
    await round;
    await f.stop();
  });

  test("a reply over the limit reaches a client that reads, in pieces", async () => {
    const f = await httpFixture();
    const reply = "y".repeat(1_500_000);
    await f.api.sendMessage("bot-helper", { text: "write a lot" });
    const events = await follow(f, "bot-helper");
    expect((await events.next())?.data).toMatchObject({ type: "message" });
    await f.adapter.session();
    const written = outputReaches(f, "bot-helper", reply);
    f.adapter.lastSession?.text(reply);
    await written;
    let sofar = "";
    let pieces = 0;
    while (sofar.length < reply.length) {
      const event = await events.next();
      if (event === undefined) throw new Error("the stream ended");
      if (event.data.type !== "output") continue;
      sofar = sofar.slice(0, event.data.from) + event.data.text;
      pieces += 1;
    }
    expect(sofar).toBe(reply);
    expect(pieces).toBeGreaterThan(1);
    f.adapter.lastSession?.end();
    expect((await events.until((event) => event.type === "message")).data).toMatchObject({
      type: "message",
      message: { from: "agent", text: reply },
    });
    events.close();
    await f.stop();
  });
});

