import { operadClient, type OperadClient } from "../api/operad-api";
import type { Host, HostEvent } from "../shared/host";

/** The origin the window's client names; the shell sends each request to the real server. */
export const SHELL_ORIGIN = "http://operad.shell";

let streamCount = 0;

function headerRecord(init: RequestInit): Record<string, string> {
  const headers: Record<string, string> = {};
  new Headers(init.headers).forEach((value, key) => {
    headers[key] = value;
  });
  // The shell sets the token; the window has none to send.
  delete headers["authorization"];
  return headers;
}

/**
 * A `fetch` that hands each request of the generated client to the shell.
 * A server-sent event stream comes back as the shell's `chunk` events, read
 * into the response's body until its `end`.
 */
export function shellFetch(host: Host): (url: string, init: RequestInit) => Promise<Response> {
  return async (url, init) => {
    const address = new URL(url);
    const headers = headerRecord(init);
    const stream = headers["accept"] === "text/event-stream";
    streamCount += 1;
    const id = `stream-${streamCount}`;
    const method = init.method ?? "GET";
    const sent = typeof init.body === "string" ? init.body : undefined;
    const request = { id, path: `${address.pathname}${address.search}`, method, headers, stream, ...(sent === undefined ? {} : { body: sent }) };
    if (!stream) {
      const answer = await host.fetch(request);
      if (answer.status === 0) throw new TypeError(answer.body === "" ? "the server does not answer" : answer.body);
      return new Response(answer.body === "" ? null : answer.body, { status: answer.status, headers: answer.headers });
    }
    // Listen before asking: the first chunks may come before the answer's head.
    const encoder = new TextEncoder();
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    const early: HostEvent[] = [];
    let closed = false;
    const finish = (error?: string): void => {
      if (closed) return;
      closed = true;
      stop();
      if (error === undefined) controller?.close();
      else controller?.error(new Error(error));
    };
    const deliver = (event: HostEvent): void => {
      if (closed) return;
      if (event.kind === "chunk" && event.id === id) controller?.enqueue(encoder.encode(event.text));
      else if (event.kind === "end" && event.id === id) finish(event.error);
    };
    const stop = host.listen((event) => {
      if (controller === undefined) early.push(event);
      else deliver(event);
    });
    const signal = init.signal ?? undefined;
    const onAbort = (): void => {
      void host.cancel(id);
      finish();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    let answer;
    try {
      answer = await host.fetch(request);
    } catch (error) {
      stop();
      throw error;
    }
    if (answer.status === 0) {
      stop();
      throw new TypeError(answer.body === "" ? "the server does not answer" : answer.body);
    }
    if (answer.status < 200 || answer.status >= 300) {
      stop();
      return new Response(answer.body, { status: answer.status, headers: answer.headers });
    }
    const body = new ReadableStream<Uint8Array>({
      start(started) {
        controller = started;
        for (const event of early.splice(0)) deliver(event);
        if (signal?.aborted === true) onAbort();
      },
      cancel() {
        void host.cancel(id);
        finish();
      },
    });
    return new Response(body, { status: answer.status, headers: answer.headers });
  };
}

/** The generated client, talking to the server through the shell. */
export function shellClient(host: Host): OperadClient {
  return operadClient({ baseUrl: SHELL_ORIGIN, token: "", fetch: shellFetch(host) });
}
