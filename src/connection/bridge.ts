/**
 * The stdio bridge (ADR 0002 D11): stdio MCP forwarded to the HTTP endpoint,
 * with the server's channel messages written back, for an agent that cannot
 * reach MCP over HTTP. It never prints the token.
 */

import { systemClock, type Clock } from "../platform/process-group.ts";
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
  /** The clock for reconnect waits; defaults to the system clock. */
  readonly clock?: Clock | undefined;
}

const RECONNECT_MS = 2000;
const REQUEST_TIMEOUT_MS = 30_000;
const TOOLS_CHANGED = "notifications/tools/list_changed";
const TOOLS_LIST_ID = "operad-bridge-tools-list";

interface BoundedSignal {
  readonly signal: AbortSignal;
  close(): void;
}

function boundedSignal(stop: AbortSignal, clock: Clock): BoundedSignal {
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  if (stop.aborted) controller.abort();
  else stop.addEventListener("abort", abort, { once: true });
  const timer = controller.signal.aborted ? undefined : clock.setTimeout(abort, REQUEST_TIMEOUT_MS);
  let closed = false;
  return {
    signal: controller.signal,
    close() {
      if (closed) return;
      closed = true;
      if (timer !== undefined) clock.clearTimeout(timer);
      stop.removeEventListener("abort", abort);
    },
  };
}

function pause(signal: AbortSignal, clock: Clock): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    let handle: unknown;
    const done = (): void => {
      if (handle !== undefined) clock.clearTimeout(handle);
      signal.removeEventListener("abort", done);
      resolve();
    };
    handle = clock.setTimeout(done, RECONNECT_MS);
    signal.addEventListener("abort", done, { once: true });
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

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isRecord(value)) {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function listedTools(message: unknown): string | undefined {
  if (!isRecord(message) || !isRecord(message.result) || !Array.isArray(message.result.tools)) {
    return undefined;
  }
  return canonical(message.result.tools);
}

function isToolsChanged(payload: string): boolean {
  try {
    const message: unknown = JSON.parse(payload);
    return isRecord(message) && message.method === TOOLS_CHANGED;
  } catch {
    return false;
  }
}

/** Forwards until the input ends. */
export async function runBridge(options: BridgeOptions): Promise<void> {
  const authorization = `Bearer ${options.token}`;
  const clock = options.clock ?? systemClock;
  const wait = options.wait ?? ((signal: AbortSignal) => pause(signal, clock));
  const stopped = new AbortController();
  const requests = new Set<Promise<void>>();
  let events: Promise<void> | undefined;
  /** The list the client got last; undefined after a failed refresh, null before any list. */
  let knownTools: string | null | undefined = null;
  let refreshChain: Promise<void> = Promise.resolve();
  let opened = false;

  const refreshTools = (): Promise<void> => {
    refreshChain = refreshChain
      .then(async () => {
        const bound = boundedSignal(stopped.signal, clock);
        let answer: unknown;
        try {
          const response = await fetch(options.url, {
            method: "POST",
            headers: {
              authorization,
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: TOOLS_LIST_ID, method: "tools/list" }),
            signal: bound.signal,
          });
          if (!response.ok) {
            knownTools = undefined;
            return;
          }
          answer = await response.json();
        } catch {
          knownTools = undefined;
          return;
        } finally {
          bound.close();
        }
        const listed = listedTools(answer);
        if (listed === undefined) {
          knownTools = undefined;
          return;
        }
        if (knownTools === undefined || (knownTools !== null && listed !== knownTools)) {
          options.write(JSON.stringify({ jsonrpc: "2.0", method: TOOLS_CHANGED }));
        }
        knownTools = listed;
      })
      .catch(() => undefined);
    return refreshChain;
  };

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
          if (opened) await refreshTools();
          opened = true;
          for await (const line of lines(response.body)) {
            if (!line.startsWith("data: ")) continue;
            const payload = line.slice("data: ".length);
            if (isToolsChanged(payload)) await refreshTools();
            else options.write(payload);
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
    const method = isRecord(message) && typeof message.method === "string" ? message.method : undefined;
    let problem: string;
    const bound = boundedSignal(stopped.signal, clock);
    try {
      const response = await fetch(options.url, {
        method: "POST",
        headers: {
          authorization,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: line,
        signal: bound.signal,
      });
      if (response.status === 200) {
        const answer: unknown = await response.json();
        if (method === "tools/list") {
          const listed = listedTools(answer);
          if (listed !== undefined) knownTools = listed;
        }
        options.write(JSON.stringify(answer));
      }
      if (response.status === 200 || response.status === 202) {
        // The client is ready for notifications once it said so.
        if (isRecord(message) && message.method === "notifications/initialized") events ??= listen();
        return;
      }
      problem = response.status === 401 ? "the token was refused" : `the server answered ${response.status}`;
    } catch {
      problem = "the server is not answering";
    } finally {
      bound.close();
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
  await refreshChain;
}
