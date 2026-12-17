import { OperadApiError, operadClient, type OperadClient } from "../api/operad-api";
import {
  messageOf,
  type Choice,
  type HostAnswer,
  type HostEvent,
  type HostFetch,
  type PairInput,
  type ServerState,
} from "../shared/host";
import type { FetchLike, LocalResult } from "./local";
import { readPairing } from "./pairing";
import type { SecretStore } from "./secrets";
import type { SettingsStore } from "./settings";

/** Where the shell sends the window's requests. */
export interface Target {
  readonly url: string;
  readonly token: string;
}

export interface ConnectionOptions {
  readonly settings: SettingsStore;
  readonly secrets: SecretStore;
  /** This computer's server with the app's token, started when none runs. */
  readonly local: () => Promise<LocalResult>;
  /** Sends an event to the window. */
  readonly emit: (event: HostEvent) => void;
  readonly fetch?: FetchLike;
}

function headersOf(response: Response): Record<string, string> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  return headers;
}

/**
 * Where a request of the window goes: `path` on the server's origin, and only
 * under `/v1/`. A path that could name another host or leave `/v1/` (`//`,
 * `@` or a backslash before the query) is refused, so the token never goes
 * anywhere else.
 */
export function serverAddress(base: string, path: string): string | undefined {
  const beforeQuery = path.split("?")[0] ?? "";
  if (!beforeQuery.startsWith("/v1/") || beforeQuery.includes("//") || beforeQuery.includes("@") || beforeQuery.includes("\\")) {
    return undefined;
  }
  let url: URL;
  let origin: string;
  try {
    url = new URL(path, base);
    origin = new URL(base).origin;
  } catch {
    return undefined;
  }
  if (url.origin !== origin || !url.pathname.startsWith("/v1/")) return undefined;
  return url.href;
}

/**
 * The shell's connection to one server: the saved choice, pairing, and the
 * requests the window's generated client makes, sent with the token.
 */
export class Connection {
  private readonly fetchImpl: FetchLike;
  private target: Target | undefined;
  private kind: "local" | "remote" = "local";
  private readonly streams = new Map<string, AbortController>();
  private readonly changeListeners = new Set<() => void>();

  constructor(private readonly options: ConnectionOptions) {
    this.fetchImpl = options.fetch ?? ((url, init) => fetch(url, init));
  }

  choice(): Choice {
    return this.options.settings.read();
  }

  /** The generated client for the server in use, for the shell's own reads (the tray). */
  client(): OperadClient | undefined {
    const target = this.target;
    return target === undefined ? undefined : operadClient({ baseUrl: target.url, token: target.token, fetch: this.fetchImpl });
  }

  /** Called each time the server in use changes. */
  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  /** Connects to the saved choice. */
  async start(): Promise<ServerState> {
    const choice = this.choice();
    if (choice.kind === "local") return this.connectLocal();
    const token = await this.options.secrets.get(choice.address).catch(() => undefined);
    if (token === undefined) {
      this.use(undefined, "remote");
      return { state: "unpaired", address: choice.address };
    }
    const checked = await this.check({ url: choice.address, token });
    if (checked.state !== "running") {
      this.use(undefined, "remote");
      return checked;
    }
    this.use({ url: choice.address, token }, "remote");
    return checked;
  }

  /** Uses this computer's server, and forgets the token of another one paired before. */
  async useLocal(): Promise<ServerState> {
    const previous = this.choice();
    const state = await this.connectLocal();
    if (state.state === "running") {
      if (previous.kind === "remote") await this.options.secrets.delete(previous.address).catch(() => undefined);
      this.options.settings.write({ kind: "local" });
    }
    return state;
  }

  /** Checks the pairing against the server, and keeps it only if the server takes the token. */
  async pair(input: PairInput): Promise<ServerState> {
    let pairing: Target;
    try {
      pairing = readPairing(input);
    } catch (error) {
      return { state: "failed", message: messageOf(error) };
    }
    const checked = await this.check(pairing);
    if (checked.state !== "running") return checked;
    try {
      await this.options.secrets.set(pairing.url, pairing.token);
    } catch (error) {
      return { state: "failed", message: messageOf(error) };
    }
    const previous = this.choice();
    this.options.settings.write({ kind: "remote", address: pairing.url });
    if (previous.kind === "remote" && previous.address !== pairing.url) {
      await this.options.secrets.delete(previous.address).catch(() => undefined);
    }
    this.use(pairing, "remote");
    return checked;
  }

  /** Sends one request of the window's generated client with the token. */
  async request(request: HostFetch): Promise<HostAnswer> {
    const target = this.target;
    if (target === undefined) return { status: 0, headers: {}, body: "not connected to a server" };
    const address = serverAddress(target.url, request.path);
    if (address === undefined) {
      return { status: 400, headers: {}, body: JSON.stringify({ message: "the app refused a request outside the server's /v1/" }) };
    }
    const stop = new AbortController();
    if (request.stream) this.streams.set(request.id, stop);
    let response: Response;
    try {
      response = await this.fetchImpl(address, {
        method: request.method,
        // The window's own authorization is replaced: only the shell has the token.
        headers: { ...request.headers, authorization: `Bearer ${target.token}` },
        ...(request.body === undefined ? {} : { body: request.body }),
        signal: stop.signal,
      });
    } catch (error) {
      this.streams.delete(request.id);
      return { status: 0, headers: {}, body: messageOf(error) };
    }
    if (response.status === 401) {
      this.options.emit({
        kind: "server",
        state: { state: "unpaired", ...(this.kind === "remote" ? { address: target.url } : {}) },
      });
    }
    if (!request.stream || !response.ok || response.body === null) {
      this.streams.delete(request.id);
      return { status: response.status, headers: headersOf(response), body: await response.text() };
    }
    void this.pump(request.id, response.body, stop.signal);
    return { status: response.status, headers: headersOf(response), body: "" };
  }

  /** Stops a stream the window no longer reads. */
  cancel(id: string): void {
    this.streams.get(id)?.abort();
    this.streams.delete(id);
  }

  private async pump(id: string, body: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        const text = decoder.decode(chunk.value, { stream: true });
        if (text !== "") this.options.emit({ kind: "chunk", id, text });
      }
      this.options.emit({ kind: "end", id });
    } catch (error) {
      this.options.emit(signal.aborted ? { kind: "end", id } : { kind: "end", id, error: messageOf(error) });
    } finally {
      this.streams.delete(id);
    }
  }

  private async check(target: Target): Promise<ServerState> {
    try {
      await operadClient({ baseUrl: target.url, token: target.token, fetch: this.fetchImpl }).listProjects();
      return { state: "running", kind: "remote", url: target.url };
    } catch (error) {
      if (error instanceof OperadApiError && error.status === 401) {
        return { state: "unpaired", address: target.url, message: error.message };
      }
      return { state: "failed", message: `${target.url} does not answer: ${messageOf(error)}` };
    }
  }

  private async connectLocal(): Promise<ServerState> {
    const local = await this.options.local();
    if (local.state !== "running") {
      this.use(undefined, "local");
      return local;
    }
    this.use({ url: local.url, token: local.token }, "local");
    return { state: "running", kind: "local", url: local.url };
  }

  private use(target: Target | undefined, kind: "local" | "remote"): void {
    for (const id of [...this.streams.keys()]) this.cancel(id);
    this.target = target;
    this.kind = kind;
    for (const listener of this.changeListeners) listener();
  }
}
