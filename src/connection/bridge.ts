/**
 * The stdio bridge (ADR 0002 D11): stdio MCP forwarded to the HTTP endpoint,
 * with the server's channel messages written back, for an agent that cannot
 * reach MCP over HTTP. It never prints the token.
 */

import { isRecord, messageOf } from "../platform/support.ts";
import { RPC_ERRORS, rpcFailure } from "./mcp.ts";

export interface BridgeOptions {
  readonly url: string;
  readonly token: string;
  readonly input: AsyncIterable<Uint8Array | string>;
  readonly write: (line: string) => void;
  readonly error: (line: string) => void;
  /** Waits before the event stream is opened again; ends early when aborted. */
  readonly wait?: ((signal: AbortSignal) => Promise<void>) | undefined;
}

const RECONNECT_MS = 2000;

function pause(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, RECONNECT_MS);
    signal.addEventListener("abort", done);
    if (signal.aborted) done();
  });
}

async function* lines(input: AsyncIterable<Uint8Array | string>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of input) {
    buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
      const line = buffer.slice(0, at).replace(/\r$/, "");
      buffer = buffer.slice(at + 1);
      if (line.trim().length > 0) yield line;
    }
  }
  const last = `${buffer}${decoder.decode()}`.trim();
  if (last.length > 0) yield last;
}

/** Forwards until the input ends. */
export async function runBridge(options: BridgeOptions): Promise<void> {
  const authorization = `Bearer ${options.token}`;
  const wait = options.wait ?? pause;
  const stopped = new AbortController();
  const requests = new Set<Promise<void>>();
  let events: Promise<void> | undefined;

  const listen = async (): Promise<void> => {
    while (!stopped.signal.aborted) {
      try {
        const response = await fetch(options.url, {
          headers: { authorization, accept: "text/event-stream" },
          signal: stopped.signal,
        });
        if (response.status === 401) {
          options.error("operad mcp: the token was refused");
          return;
        }
        if (response.ok && response.body !== null) {
          for await (const line of lines(response.body)) {
            if (line.startsWith("data: ")) options.write(line.slice("data: ".length));
          }
        }
      } catch (error) {
        if (!stopped.signal.aborted) options.error(`operad mcp: the event stream broke: ${messageOf(error)}`);
      }
      if (!stopped.signal.aborted) await wait(stopped.signal);
    }
  };

  const forward = async (line: string): Promise<void> => {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      options.write(JSON.stringify(rpcFailure(null, RPC_ERRORS.parse, "the line is not JSON")));
      return;
    }
    const id = isRecord(message) && (typeof message.id === "string" || typeof message.id === "number")
      ? message.id
      : undefined;
    let problem: string;
    try {
      const response = await fetch(options.url, {
        method: "POST",
        headers: {
          authorization,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: line,
      });
      if (response.status === 200) {
        options.write(JSON.stringify(await response.json()));
      }
      if (response.status === 200 || response.status === 202) {
        // The client is ready for notifications once it said so.
        if (isRecord(message) && message.method === "notifications/initialized") events ??= listen();
        return;
      }
      problem = response.status === 401 ? "the token was refused" : `the server answered ${response.status}`;
    } catch (error) {
      problem = `the server cannot be reached: ${messageOf(error)}`;
    }
    options.error(`operad mcp: ${problem}`);
    if (id !== undefined) options.write(JSON.stringify(rpcFailure(id, RPC_ERRORS.internal, problem)));
  };

  for await (const line of lines(options.input)) {
    const request = forward(line);
    requests.add(request);
    void request.finally(() => requests.delete(request));
  }
  await Promise.all(requests);
  stopped.abort();
  await events;
}
