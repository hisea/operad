import { describe, expect, test } from "bun:test";
import { MAX_EVENT_BYTES, OperadStreamTooLargeError, readEvents, type StreamEvent } from "../../src/api/operad-api";
import { followStream } from "../../src/logic/chatstate";

/** A response that gives `chunks` in order, one per read, then ends; it says whether it was cancelled first. */
function streamOf(chunks: readonly string[]) {
  const encoder = new TextEncoder();
  let next = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[next];
      next += 1;
      if (chunk !== undefined) controller.enqueue(encoder.encode(chunk));
      else controller.close();
    },
    cancel() {
      cancelled = true;
    },
  });
  return { response: new Response(body), cancelled: () => cancelled };
}

async function read(response: Response): Promise<StreamEvent<unknown>[]> {
  const events: StreamEvent<unknown>[] = [];
  for await (const event of readEvents<unknown>(response)) events.push(event);
  return events;
}

/** More of the stream, so that its end has not come when the reader gives up on it. A reader that does not give up gets to the end. */
const MORE = ["a", "a", "a"];

/** A JSON string whose `data:` value is exactly `bytes` long. */
const valueOf = (bytes: number): string => `"${"a".repeat(bytes - 2)}"`;

describe("a stream's events", () => {
  test("are read across chunks, with any line ending, comments left out", async () => {
    const stream = streamOf([": open\n\nid: 1\nda", 'ta: {"n":1}\r', "\n\r", '\nid: 2\r', '\ndata:{"n":\rdata: 2}\r\r', 'data: "cut']);
    expect(await read(stream.response)).toEqual([
      { id: "1", data: { n: 1 } },
      { id: "2", data: { n: 2 } },
    ]);
  });

  test("may be as large as the limit", async () => {
    // One line: `data: ` and its value are the limit together.
    const value = valueOf(MAX_EVENT_BYTES - 6);
    const [event] = await read(streamOf([`data: ${value}\n\n`]).response);
    expect(String(event?.data).length).toBe(MAX_EVENT_BYTES - 8);
  });

  test("a line over the limit ends the stream with an error, without waiting for its end", async () => {
    const half = "a".repeat(MAX_EVENT_BYTES / 2);
    const stream = streamOf(["data: ", half, half, ...MORE]);
    await expect(read(stream.response)).rejects.toBeInstanceOf(OperadStreamTooLargeError);
    expect(stream.cancelled()).toBe(true);
  });

  test("the limit counts bytes, not characters", async () => {
    const stream = streamOf([`: ${"é".repeat(MAX_EVENT_BYTES / 2)}\n\n`]);
    await expect(read(stream.response)).rejects.toBeInstanceOf(OperadStreamTooLargeError);
  });

  test("an event of many lines over the limit ends the stream with an error", async () => {
    const line = `data: ${"a".repeat(MAX_EVENT_BYTES / 4)}\n`;
    const stream = streamOf([line, line, line, line, ...MORE]);
    await expect(read(stream.response)).rejects.toBeInstanceOf(OperadStreamTooLargeError);
    expect(stream.cancelled()).toBe(true);
  });

  test("an event too large is asked for again with growing waits, though events come before it", async () => {
    const stop = new AbortController();
    const waits: number[] = [];
    const asked: (string | undefined)[] = [];
    const large = "a".repeat(MAX_EVENT_BYTES + 1);
    await followStream<unknown>({
      from: "1",
      signal: stop.signal,
      open: (last) => {
        asked.push(last);
        // An event with no id, as a reply's output has none, then the large one.
        return Promise.resolve(streamOf(['data: {"type":"output"}\n\n', `data: ${large}\n\n`]).response);
      },
      onEvent: () => undefined,
      wait: (ms) => {
        waits.push(ms);
        if (waits.length === 4) stop.abort();
        return Promise.resolve();
      },
    });
    expect(waits).toEqual([500, 1000, 2000, 4000]);
    expect(asked).toEqual(["1", "1", "1", "1"]);
  });
});
