/**
 * What the window and the shell say to each other. The window builds every
 * request with the generated client (`src/api/operad-api.ts`) and sends it
 * through `fetch` here; the shell adds the server's address and token, so the
 * token never reaches the window. This file names no Electrobun type: the
 * shell and the window wrap it in Electrobun's RPC schema.
 */

/** Which server the app uses: this computer's, or another one paired by its address. */
export type Choice = { readonly kind: "local" } | { readonly kind: "remote"; readonly address: string };

/** Where the app stands with its server. */
export type ServerState =
  | { readonly state: "running"; readonly kind: "local" | "remote"; readonly url: string }
  /** No token for the server, or the server refused it: pair again. */
  | { readonly state: "unpaired"; readonly address?: string; readonly message?: string }
  | { readonly state: "failed"; readonly message: string };

/** The app's own updates, as the old app showed them. */
export type UpdateState =
  | { readonly state: "idle"; readonly version: string; readonly dev?: true }
  | { readonly state: "up-to-date"; readonly version: string }
  | { readonly state: "ready"; readonly version: string; readonly next: string };

/** One request the generated client made, for the shell to send. */
export interface HostFetch {
  /** Names a stream so its chunks and its end can be matched. */
  readonly id: string;
  /** The path and query, starting with `/v1/`. */
  readonly path: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  /** True for a server-sent event stream: its body comes as `chunk` events. */
  readonly stream: boolean;
}

/** The answer's head, and its whole body unless it is a stream. Status 0: no answer. */
export interface HostAnswer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

/** A page the shell asks the window to show (from the tray). */
export type OpenTarget = { readonly page: "inbox" } | { readonly page: "chat"; readonly chat: string };

/** What the shell tells the window without being asked. */
export type HostEvent =
  | { readonly kind: "chunk"; readonly id: string; readonly text: string }
  | { readonly kind: "end"; readonly id: string; readonly error?: string }
  | { readonly kind: "update"; readonly state: UpdateState }
  | { readonly kind: "server"; readonly state: ServerState }
  | { readonly kind: "open"; readonly target: OpenTarget };

type Empty = Record<string, never>;

/** What a person gives to pair with another server. */
export interface PairInput {
  /** The pairing link `operad pair` shows (`operad://pair?url=…&token=…`). */
  readonly link?: string;
  readonly address?: string;
  readonly token?: string;
}

/** The shell's requests, in the shape Electrobun's RPC schema takes. */
export type ShellRequests = {
  /** Connects to the saved choice; for this computer, starts `operad serve` when none runs. */
  ensureServer: { params: Empty; response: ServerState };
  /** Pairs with another server from its pairing link, or its address and token. */
  pair: { params: PairInput; response: ServerState };
  /** Uses this computer's server again. */
  useLocal: { params: Empty; response: ServerState };
  choice: { params: Empty; response: Choice };
  fetch: { params: HostFetch; response: HostAnswer };
  /** Stops a stream the window no longer reads. */
  cancel: { params: { readonly id: string }; response: Empty };
  updateState: { params: Empty; response: UpdateState };
  checkForUpdates: { params: Empty; response: UpdateState };
  restartForUpdate: { params: Empty; response: Empty };
  /** Opens an http or https link in the browser (the inbox's login link). */
  openLink: { params: { readonly url: string }; response: Empty };
};

/** The calls the window makes, as plain functions; tests pass a fake. */
export interface Host {
  ensureServer(): Promise<ServerState>;
  pair(input: PairInput): Promise<ServerState>;
  useLocal(): Promise<ServerState>;
  choice(): Promise<Choice>;
  fetch(request: HostFetch): Promise<HostAnswer>;
  cancel(id: string): Promise<void>;
  updateState(): Promise<UpdateState>;
  checkForUpdates(): Promise<UpdateState>;
  restartForUpdate(): Promise<void>;
  openLink(url: string): Promise<void>;
  /** Listens to the shell's events; returns the way to stop. */
  listen(listener: (event: HostEvent) => void): () => void;
}

/** True for a link the app may open in the browser: http or https only. */
export function isWebLink(url: string): boolean {
  try {
    const protocol = new URL(url).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
