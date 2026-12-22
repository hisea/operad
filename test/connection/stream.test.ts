import { afterAll, describe, expect, test } from "bun:test";
import { readEvents, type ChatEvent, type StreamEvent } from "../../desktop/src/api/operad-api.ts";
import { applyEvent, chatView, type ChatView } from "../../desktop/src/logic/chatstate.ts";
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
  limits: { heartbeatMs: number; streamLimitBytes?: number; streamHardLimitBytes?: number },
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

function readerOf(response: Response) {
  const body = response.body;
  if (body === null) throw new Error("no body");
  return body.getReader();
}

/** What is left of a stream the server has closed: its size in bytes and its text. */
async function rest(reader: ReturnType<typeof readerOf>): Promise<{ bytes: number; text: string }> {
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  for (;;) {
    const next = await reader.read();
    if (next.done === true) return { bytes, text };
    bytes += next.value.byteLength;
    text += decoder.decode(next.value, { stream: true });
  }
}

const SLICE = 64 * 1024;

/** A project's chat with a reply under way. */
async function replying(f: HttpFixture) {
  f.chats.open({ id: "project-alpha", agent: "fake", folder: f.alpha.projectPath });
  const round = f.chats.sendMessage("project-alpha", { text: "hello" });
  await f.adapter.session();
  const session = f.adapter.lastSession;
  if (session === undefined) throw new Error("no session");
  return { round, session };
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

  test("a client that never reads is closed two beats after it falls behind, and resumes from its last id", async () => {
    const f = await httpFixture();
    f.chats.open({ id: "project-alpha", agent: "fake", folder: f.root });
    const from = String(f.store.lastSeq());
    const stream = openStream(f, { heartbeatMs: 15_000, streamLimitBytes: 2_000 }, { lastEventId: from });
    for (let note = 0; note < 20; note += 1) f.chats.note("project-alpha", `note ${note} ${"x".repeat(200)}`);
    expect(f.beats.fireTimeoutsOf(15_000)).toBe(1);
    expect(stream.closed()).toBe(false);
    expect(f.beats.fireTimeoutsOf(15_000)).toBe(1);
    expect(stream.closed()).toBe(true);
    // Only what was already handed over is left.
    expect((await rest(readerOf(stream.response))).text).toBe(": open\n\n");
    const again = await follow(f, "project-alpha", from);
    for (let note = 0; note < 20; note += 1) {
      expect((await again.next())?.data).toMatchObject({ type: "message", message: { text: expect.stringMatching(new RegExp(`^note ${note} `)) } });
    }
    again.close();
    await f.stop();
  });

  test("a reader that took one piece and stopped is closed after two quiet beats, and its queue is dropped", async () => {
    const f = await httpFixture();
    const { round, session } = await replying(f);
    const parts = counted(f);
    const stream = openStream(f, { heartbeatMs: 15_000 }, parts);
    const reader = readerOf(stream.response);
    await reader.read();
    session.text("y".repeat(100_000));
    await outputReaches(f, "project-alpha", "y".repeat(100_000));
    const first = await reader.read();
    expect(first.done).toBe(false);
    session.text("z".repeat(2 * 1024 * 1024));
    await outputReaches(f, "project-alpha", "y".repeat(100_000) + "z".repeat(2 * 1024 * 1024));
    // The beat after the piece was taken, then one quiet beat.
    expect(f.beats.fireTimeoutsOf(15_000)).toBe(1);
    expect(f.beats.fireTimeoutsOf(15_000)).toBe(1);
    expect(stream.closed()).toBe(false);
    expect(f.beats.fireTimeoutsOf(15_000)).toBe(1);
    expect(stream.closed()).toBe(true);
    expect(parts.held).toEqual({ facts: 0, output: 0 });
    expect(f.beats.fireTimeoutsOf(15_000)).toBe(0);
    expect((await rest(reader)).bytes).toBeLessThanOrEqual(SLICE);
    session.end("done");
    await round;
    await f.stop();
  });

  test("a reader that keeps taking stays open above the limit, also inside one large event", async () => {
    const f = await httpFixture();
    f.chats.open({ id: "project-alpha", agent: "fake", folder: f.root });
    const stream = openStream(f, { heartbeatMs: 15_000, streamLimitBytes: 2_000 }, { lastEventId: String(f.store.lastSeq()) });
    const reader = readerOf(stream.response);
    await reader.read();
    f.chats.note("project-alpha", "x".repeat(10 * SLICE));
    let taken = 0;
    for (let beat = 0; beat < 9; beat += 1) {
      const next = await reader.read();
      if (next.done === true) throw new Error("the stream ended");
      expect(next.value.byteLength).toBeLessThanOrEqual(SLICE);
      taken += next.value.byteLength;
      expect(f.beats.fireTimeoutsOf(15_000)).toBe(1);
      expect(stream.closed()).toBe(false);
    }
    expect(taken).toBe(9 * SLICE);
    await reader.cancel();
    await f.stop();
  });

  test("a queue that would pass the hard limit closes at once, however well the reader reads", async () => {
    const f = await httpFixture();
    const { round, session } = await replying(f);
    const stream = openStream(f, { heartbeatMs: 15_000, streamHardLimitBytes: 300_000 });
    const reader = readerOf(stream.response);
    await reader.read();
    session.text("y".repeat(200_000));
    await outputReaches(f, "project-alpha", "y".repeat(200_000));
    await reader.read();
    expect(stream.closed()).toBe(false);
    session.text("z".repeat(200_000));
    await outputReaches(f, "project-alpha", "y".repeat(200_000) + "z".repeat(200_000));
    expect(stream.closed()).toBe(true);
    expect((await rest(reader)).bytes).toBeLessThanOrEqual(SLICE);
    session.end("done");
    await round;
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

  test("a replay over the hard limit sends a part, releases both watchers and resumes further on", async () => {
    const f = await httpFixture();
    f.chats.open({ id: "project-alpha", agent: "fake", folder: f.root });
    for (let note = 0; note < 30; note += 1) f.chats.note("project-alpha", `note ${note} ${"x".repeat(200)}`);
    const parts = counted(f);
    const limits = { heartbeatMs: 15_000, streamHardLimitBytes: 2_000 };
    const stream = openStream(f, limits, { ...parts, lastEventId: "0" });
    expect(parts.held).toEqual({ facts: 0, output: 0 });
    // A later fact reaches no stream: nothing is left registered.
    f.chats.note("project-alpha", "later");
    expect(parts.held).toEqual({ facts: 0, output: 0 });
    const { text } = await rest(readerOf(stream.response));
    await stream.ended;
    const last = [...text.matchAll(/^id: (\d+)$/gm)].map((match) => match[1]).at(-1);
    // A message's frame holds its text more than once.
    const sent = [...new Set([...text.matchAll(/"text":"note (\d+) /g)].map((match) => Number(match[1])))];
    expect(sent.length).toBeGreaterThan(1);
    expect(sent).toEqual([...sent.keys()]);
    const again = await follow(f, "project-alpha", last);
    expect((await again.next())?.data).toMatchObject({ type: "message", message: { text: expect.stringMatching(new RegExp(`^note ${sent.length} `)) } });
    again.close();
    // An open stream does hold both, so the count means something.
    const live = openStream(f, { heartbeatMs: 15_000 }, { ...parts, lastEventId: String(f.store.lastSeq()) });
    expect(parts.held).toEqual({ facts: 1, output: 1 });
    await live.response.body?.cancel();
    expect(parts.held).toEqual({ facts: 0, output: 0 });
    await f.stop();
  });

  test("a part of a replay that its reader does not take is dropped after two quiet beats", async () => {
    const f = await httpFixture();
    f.chats.open({ id: "project-alpha", agent: "fake", folder: f.root });
    for (let note = 0; note < 30; note += 1) f.chats.note("project-alpha", `note ${note} ${"x".repeat(200)}`);
    const stream = openStream(f, { heartbeatMs: 15_000, streamHardLimitBytes: 2_000 }, { lastEventId: "0" });
    expect(stream.closed()).toBe(false);
    expect(f.beats.fireTimeoutsOf(15_000)).toBe(1);
    expect(f.beats.fireTimeoutsOf(15_000)).toBe(1);
    expect(stream.closed()).toBe(true);
    expect((await rest(readerOf(stream.response))).text).toBe(": open\n\n");
    expect(f.beats.fireTimeoutsOf(15_000)).toBe(0);
    await f.stop();
  });

  test("a failed event closes the stream once what was queued is sent", async () => {
    const f = await httpFixture();
    f.chats.open({ id: "project-alpha", agent: "fake", folder: f.root });
    let fail = false;
    const stream = openStream(
      f,
      { heartbeatMs: 15_000 },
      {
        lastEventId: String(f.store.lastSeq()),
        authorised: () => {
          if (fail) throw new Error("no");
          return true;
        },
      },
    );
    f.chats.note("project-alpha", "queued");
    fail = true;
    renameClientToken(f.store, "desktop", "mac");
    f.chats.note("project-alpha", "after");
    const { text } = await rest(readerOf(stream.response));
    expect(text).toContain("queued");
    expect(text).not.toContain("after");
    expect(stream.closed()).toBe(true);
    await f.stop();
  });

  test("a client closed during a reply resumes it with nothing shown twice and nothing missing", async () => {
    const f = await httpFixture();
    const { round, session } = await replying(f);
    const read = chatView(await f.api.readChat("project-alpha"));
    let view: ChatView = read;
    const apply = (event: StreamEvent<ChatEvent>): void => {
      view = applyEvent(view, event);
    };
    const first = openStream(f, { heartbeatMs: 15_000, streamLimitBytes: 2_000 }, { lastEventId: read.lastEventId });
    const events = readEvents<ChatEvent>(first.response);
    const until = async (done: () => boolean, from: AsyncGenerator<StreamEvent<ChatEvent>>): Promise<void> => {
      while (!done()) {
        const next = await from.next();
        if (next.done === true) throw new Error("the stream ended");
        apply(next.value);
      }
    };
    f.chats.note("project-alpha", "one");
    session.emit({ type: "thinking", text: "first thought" });
    session.text("Hello ");
    await until(() => view.output === "Hello ", events);
    // The reader stops; more comes than the limit holds.
    const long = "w".repeat(500_000);
    session.text(long);
    await outputReaches(f, "project-alpha", "Hello " + long);
    // Both wait behind the output, so only the resume can bring them.
    f.chats.note("project-alpha", "two");
    session.emit({ type: "thinking", text: "second thought" });
    for (let beat = 0; beat < 3; beat += 1) f.beats.fireTimeoutsOf(15_000);
    expect(first.closed()).toBe(true);
    // What was on the way arrives; the event cut short is dropped by the client's reader.
    for await (const event of events) apply(event);
    session.text(" end");
    await outputReaches(f, "project-alpha", "Hello " + long + " end");

    const second = openStream(f, { heartbeatMs: 15_000 }, { lastEventId: view.lastEventId });
    const resumed = readEvents<ChatEvent>(second.response);
    await until(() => view.output.endsWith(" end") && view.steps.length === 2, resumed);
    expect(view.output).toBe("Hello " + long + " end");
    expect(view.steps.map((live) => live.step)).toMatchObject([{ text: "first thought" }, { text: "second thought" }]);
    const shown = () => view.messages.map((message) => message.text);
    expect(shown().filter((text) => text === "one")).toHaveLength(1);
    expect(shown().filter((text) => text === "two")).toHaveLength(1);
    session.end("done");
    await round;
    await until(() => view.messages.at(-1)?.from === "agent", resumed);
    expect(view.messages.map((message) => message.id)).toEqual((await f.api.readChat("project-alpha")).messages.map((message) => message.id));
    expect(view.output).toBe("");
    await resumed.return(undefined);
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

