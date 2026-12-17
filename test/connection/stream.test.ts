import { afterAll, describe, expect, test } from "bun:test";
import { chatEventStream } from "../../src/connection/stream.ts";
import { cleanupTempRoots } from "../support.ts";
import { follow, httpFixture, type HttpFixture } from "./http-support.ts";

afterAll(cleanupTempRoots);

/** A project's chat stream on the fixture's parts; `ended` resolves when the server closes it. */
function openStream(f: HttpFixture, limits: { heartbeatMs: number; streamLimitBytes?: number }) {
  const ended = Promise.withResolvers<void>();
  let closed = false;
  const response = chatEventStream(
    { ...f.resources, ...limits },
    {
      chat: "project-alpha",
      lastEventId: null,
      authorised: () => true,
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
    // Closing keeps what was queued: every note up to the one past the limit, then the end.
    const text = await stream.response.text();
    expect(text).toContain(`note ${notes - 1} `);
    const last = [...text.matchAll(/^id: (\d+)$/gm)].map((match) => match[1]).at(-1);
    expect(last).toBeDefined();
    // The client resumes from its last id and gets what came after.
    const again = await follow(f, "project-alpha", last);
    f.chats.note("project-alpha", "after the reconnect");
    expect((await again.next())?.data).toMatchObject({ type: "message", message: { text: "after the reconnect" } });
    again.close();
    await f.stop();
  });

  test("a quiet stream whose reader is gone is closed by its own heartbeats", async () => {
    const f = await httpFixture();
    const stream = openStream(f, { heartbeatMs: 15_000, streamLimitBytes: 40 });
    // ": open" is 8 bytes and each ": ping" 8 more; nothing reads them.
    let beats = 0;
    while (!stream.closed() && beats < 10) {
      expect(f.beats.fireTimeoutsOf(15_000)).toBe(1);
      beats += 1;
    }
    expect(beats).toBe(5);
    expect(f.beats.fireTimeoutsOf(15_000)).toBe(0);
    await f.stop();
  });
});
