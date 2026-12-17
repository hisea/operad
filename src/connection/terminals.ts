/**
 * The terminals of the Terminal page (owner, 2026-12-16): a command, or the
 * person's login shell, on a pseudo terminal in a project's folder or the
 * person's home, kept by the server while the app is closed. Narrower than the
 * old repository's terminal package: no groups and no headless screen; a client
 * that connects is sent the last `KEPT_CHARACTERS` of output, then what
 * follows. Only a request from this machine reaches a terminal (`isLocalRequest`).
 */

import { statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { spawnPty, systemClock, type Clock, type Exit } from "../platform/index.ts";
import { messageOf } from "../platform/support.ts";
import type { Store } from "../store/index.ts";
import { HttpRefusal } from "./resources.ts";
import { CLIENT_TOKEN_OBJECT_TYPE, CLIENT_TOKEN_RENAMED_CAUSE, CLIENT_TOKEN_REVOKED_CAUSE } from "./tokens.ts";

/** How much output a terminal keeps for a client that connects later. */
export const KEPT_CHARACTERS = 256 * 1024;

/** The largest width or height a terminal takes. */
export const MAX_SIZE = 1000;

/** The most terminals the server keeps at once, ended ones included. */
export const MAX_TERMINALS = 8;

/** The longest input one request types, in characters. */
export const MAX_INPUT = 64 * 1024;

/** The largest body a terminal request may send, in bytes: the longest input, escaped. */
export const TERMINAL_BODY_BYTES = 512 * 1024;

/** How long an ended terminal nobody read the end of stays on the list. */
export const ENDED_KEPT_MS = 60 * 60 * 1000;

/**
 * The variables a terminal's shell starts with; the login shell builds the
 * rest. Nothing else of the server's environment (its tokens, its settings)
 * reaches a terminal.
 */
export const TERMINAL_ENV_NAMES: readonly string[] = ["HOME", "PATH", "SHELL", "USER", "LOGNAME", "LANG", "TERM", "TMPDIR"];

/** The environment a terminal's shell starts with: the listed variables and every `LC_*`. */
export function terminalEnv(from: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(from)) {
    if (value !== undefined && (TERMINAL_ENV_NAMES.includes(name) || name.startsWith("LC_"))) env[name] = value;
  }
  return { ...env, TERM: "xterm-256color", COLORTERM: "truecolor" };
}

/** What a request from anywhere but this machine is told. */
export const REMOTE_REFUSAL = "terminals work only from the computer the server runs on";

/** A terminal as the list shows it. */
export interface TerminalInfo {
  readonly id: string;
  /** The project whose folder it started in; none for the person's home. */
  readonly project?: string;
  readonly folder: string;
  /** The command line; empty for the login shell itself. */
  readonly command: string;
  readonly cols: number;
  readonly rows: number;
  readonly state: "running" | "ended";
  /** The exit code of an ended terminal; 128 plus the number for a signal. */
  readonly exitCode?: number;
  readonly startedAt: number;
  readonly endedAt?: number;
}

/** What a terminal tells a client that follows it. */
export type TerminalEvent =
  | { readonly type: "output"; readonly data: string }
  | { readonly type: "exit"; readonly exitCode?: number };

/** The part of a pseudo terminal used here; the server passes `spawnPty`, a test a fake. */
export interface TerminalProcess {
  readonly exited: Promise<Exit>;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  /** Stops the command and everything it started. */
  hangUp(): Promise<void>;
}

export interface StartProcess {
  readonly argv: readonly [string, ...string[]];
  readonly cwd: string;
  readonly cols: number;
  readonly rows: number;
  /** The whole environment: nothing else is inherited. */
  readonly env: Readonly<Record<string, string>>;
  readonly onData: (bytes: Uint8Array) => void;
}

export interface TerminalsOptions {
  /** The folder of each project, by id. */
  readonly projectFolder: (project: string) => string | undefined;
  /** Where a terminal with no project starts; the person's home by default. */
  readonly home?: string | undefined;
  /** The login shell; `$SHELL` by default. */
  readonly shell?: string | undefined;
  readonly start?: ((input: StartProcess) => TerminalProcess) | undefined;
  /** The server's environment, which a terminal's is taken from (`terminalEnv`); `process.env` by default. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  /** Runs the hour after which an ended terminal is dropped; a test injects its own. */
  readonly clock?: Clock | undefined;
  readonly now?: (() => number) | undefined;
  readonly keep?: number | undefined;
  readonly log?: ((message: string) => void) | undefined;
}

export interface StartTerminal {
  readonly project?: string | undefined;
  readonly command?: string | undefined;
  readonly cols: number;
  readonly rows: number;
}

/** The app whose token started a terminal: revoking that token closes it. */
export interface TerminalStarter {
  readonly client: string;
  /** True while the token that started it still works. */
  readonly authorised: () => boolean;
}

/** The person's login shell, or the system's usual one when the environment names none. */
export function loginShell(
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const shell = env.SHELL;
  if (shell !== undefined && shell !== "") return shell;
  return platform === "darwin" ? "/bin/zsh" : "/bin/sh";
}

function checkSize(cols: number, rows: number): void {
  for (const [name, value] of [
    ["cols", cols],
    ["rows", rows],
  ] as const) {
    if (!Number.isInteger(value) || value < 1 || value > MAX_SIZE) {
      throw new HttpRefusal(400, `${name} must be a whole number from 1 to ${MAX_SIZE}`);
    }
  }
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

const defaultStart = (input: StartProcess): TerminalProcess =>
  spawnPty({
    argv: input.argv,
    cwd: input.cwd,
    cols: input.cols,
    rows: input.rows,
    baseEnv: input.env,
    onData: input.onData,
  });

class Terminal {
  private kept = "";
  private readonly decoder = new TextDecoder();
  private readonly followers = new Set<(event: TerminalEvent) => void>();
  private cols: number;
  private rows: number;
  private end: { exitCode?: number; at: number } | undefined;
  readonly process: TerminalProcess;

  constructor(
    readonly id: string,
    private readonly input: StartTerminal & { readonly folder: string; readonly command: string },
    private readonly options: Settings,
    private readonly startedAt: number,
    readonly starter: TerminalStarter | undefined,
    private readonly onEnd: () => void,
  ) {
    this.cols = input.cols;
    this.rows = input.rows;
    this.process = options.start({
      argv: input.command === "" ? [options.shell, "-il"] : [options.shell, "-ilc", input.command],
      cwd: input.folder,
      cols: input.cols,
      rows: input.rows,
      env: terminalEnv(options.env),
      onData: (bytes) => this.output(this.decoder.decode(bytes, { stream: true })),
    });
    void this.process.exited.then(
      (exit) => this.finish(exit),
      () => this.finish({ code: null, signal: null }),
    );
  }

  info(): TerminalInfo {
    return {
      id: this.id,
      ...(this.input.project === undefined ? {} : { project: this.input.project }),
      folder: this.input.folder,
      command: this.input.command,
      cols: this.cols,
      rows: this.rows,
      state: this.end === undefined ? "running" : "ended",
      ...(this.end?.exitCode === undefined ? {} : { exitCode: this.end.exitCode }),
      startedAt: this.startedAt,
      ...(this.end === undefined ? {} : { endedAt: this.end.at }),
    };
  }

  write(data: string): void {
    if (this.end !== undefined) throw new HttpRefusal(409, "the terminal has ended");
    this.process.write(data);
  }

  resize(cols: number, rows: number): void {
    checkSize(cols, rows);
    this.cols = cols;
    this.rows = rows;
    if (this.end === undefined) this.process.resize(cols, rows);
  }

  /** Sends the kept output, then what follows, until the function returned is called. */
  follow(send: (event: TerminalEvent) => void): () => void {
    if (this.kept !== "") send({ type: "output", data: this.kept });
    if (this.end !== undefined) {
      send({ type: "exit", ...(this.end.exitCode === undefined ? {} : { exitCode: this.end.exitCode }) });
      return () => undefined;
    }
    this.followers.add(send);
    return () => this.followers.delete(send);
  }

  private output(text: string): void {
    if (text === "") return;
    this.kept = (this.kept + text).slice(-this.options.keep);
    for (const send of [...this.followers]) send({ type: "output", data: text });
  }

  private finish(exit: Exit): void {
    this.output(this.decoder.decode());
    this.end = { ...(exit.code === null ? {} : { exitCode: exit.code }), at: this.options.now() };
    const event: TerminalEvent = { type: "exit", ...(exit.code === null ? {} : { exitCode: exit.code }) };
    const followers = [...this.followers];
    this.followers.clear();
    for (const send of followers) send(event);
    this.onEnd();
  }
}

interface Settings {
  readonly shell: string;
  readonly start: (input: StartProcess) => TerminalProcess;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly now: () => number;
  readonly keep: number;
}

/** The terminals one server keeps. */
export class Terminals {
  private readonly terminals = new Map<string, Terminal>();
  private count = 0;
  /** The timers that drop ended terminals, by id. */
  private readonly drops = new Map<string, unknown>();
  private readonly settings: Settings;
  private readonly clock: Clock;

  constructor(private readonly options: TerminalsOptions) {
    this.settings = {
      shell: options.shell ?? loginShell(),
      start: options.start ?? defaultStart,
      env: options.env ?? process.env,
      now: options.now ?? Date.now,
      keep: options.keep ?? KEPT_CHARACTERS,
    };
    this.clock = options.clock ?? systemClock;
  }

  list(): readonly TerminalInfo[] {
    return [...this.terminals.values()].map((terminal) => terminal.info());
  }

  start(input: StartTerminal, starter?: TerminalStarter): TerminalInfo {
    checkSize(input.cols, input.rows);
    if (this.terminals.size >= MAX_TERMINALS) {
      throw new HttpRefusal(409, `at most ${MAX_TERMINALS} terminals are kept at once: close one first`);
    }
    let folder: string;
    if (input.project !== undefined) {
      const found = this.options.projectFolder(input.project);
      if (found === undefined) throw new HttpRefusal(404, `there is no project "${input.project}"`);
      folder = found;
    } else {
      folder = this.options.home ?? homedir();
    }
    if (!isAbsolute(folder) || !isFolder(folder)) throw new HttpRefusal(409, `the folder ${folder} is not there`);
    this.count += 1;
    const id = `terminal-${this.count}`;
    let terminal: Terminal;
    try {
      terminal = new Terminal(
        id,
        { ...input, folder, command: (input.command ?? "").trim() },
        this.settings,
        this.settings.now(),
        starter,
        () => this.ended(id),
      );
    } catch (error) {
      throw new HttpRefusal(409, `the terminal did not start: ${messageOf(error)}`);
    }
    this.terminals.set(id, terminal);
    return terminal.info();
  }

  input(id: string, data: string): TerminalInfo {
    if (data.length > MAX_INPUT) throw new HttpRefusal(413, `one input may have at most ${MAX_INPUT} characters`);
    const terminal = this.named(id);
    terminal.write(data);
    return terminal.info();
  }

  resize(id: string, cols: number, rows: number): TerminalInfo {
    const terminal = this.named(id);
    terminal.resize(cols, rows);
    return terminal.info();
  }

  /** Stops the terminal's command and everything it started, and takes it off the list. */
  async close(id: string): Promise<TerminalInfo> {
    const terminal = this.named(id);
    this.drop(id);
    try {
      await terminal.process.hangUp();
    } catch (error) {
      this.options.log?.(`terminal ${id}: ${messageOf(error)}`);
    }
    return terminal.info();
  }

  /** Sends a terminal's output; once the end is sent, the terminal leaves the list. */
  follow(id: string, send: (event: TerminalEvent) => void): () => void {
    return this.named(id).follow((event) => {
      send(event);
      if (event.type === "exit") this.drop(id);
    });
  }

  /** Closes every terminal whose starting app's token no longer works. */
  async closeRevoked(): Promise<void> {
    const revoked = [...this.terminals.values()].filter((terminal) => terminal.starter?.authorised() === false);
    await Promise.all(revoked.map((terminal) => this.close(terminal.id)));
  }

  /** Stops every terminal; the server is stopping. */
  async stop(): Promise<void> {
    await Promise.all([...this.terminals.keys()].map((id) => this.close(id)));
  }

  /** An ended terminal nobody read the end of is dropped after `ENDED_KEPT_MS`. */
  private ended(id: string): void {
    if (!this.terminals.has(id)) return;
    this.drops.set(
      id,
      this.clock.setTimeout(() => {
        this.drops.delete(id);
        this.terminals.delete(id);
      }, ENDED_KEPT_MS),
    );
  }

  private drop(id: string): void {
    this.terminals.delete(id);
    const timer = this.drops.get(id);
    if (timer !== undefined) this.clock.clearTimeout(timer);
    this.drops.delete(id);
  }

  private named(id: string): Terminal {
    const found = this.terminals.get(id);
    if (found === undefined) throw new HttpRefusal(404, `there is no terminal "${id}"`);
    return found;
  }
}

const LOOPBACK = /^(127\.\d{1,3}\.\d{1,3}\.\d{1,3}|::1|::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\])$/;

/** Headers a proxy adds: a request with one did not come straight from this machine. */
const FORWARDING = ["forwarded", "x-forwarded-for", "x-forwarded-host", "x-real-ip", "tailscale-user-login"];

/**
 * Whether a request came straight from this machine: its peer is a loopback
 * address, it names a loopback host, and no proxy forwarded it (the tailnet
 * proxy always adds `X-Forwarded-For`).
 */
export function isLocalRequest(peer: string | undefined, request: Request): boolean {
  if (peer === undefined || !LOOPBACK.test(peer)) return false;
  if (FORWARDING.some((name) => request.headers.has(name))) return false;
  let host: string;
  try {
    host = new URL(request.url).hostname;
  } catch {
    return false;
  }
  return host === "localhost" || LOOPBACK.test(host);
}

// --- the event stream ------------------------------------------------------

/** How often a quiet stream is written to. */
export const TERMINAL_HEARTBEAT_MS = 15_000;

/** How much a client may leave unread before its stream is closed. */
export const TERMINAL_STREAM_LIMIT_BYTES = 1024 * 1024;

export interface TerminalStreamInput {
  readonly terminals: Terminals;
  readonly id: string;
  readonly clock?: Clock | undefined;
  readonly heartbeatMs?: number | undefined;
  readonly limitBytes?: number | undefined;
  readonly store: Store;
  /** True while the client's token still works. */
  readonly authorised: () => boolean;
  /** Called with the stream's close once it is open, and its forget when it ends. */
  readonly track: (stream: { close(): void }) => () => void;
}

/**
 * A terminal's output as server-sent events (`terminalEvents` in `api.json`):
 * the kept output first, then each piece as it comes, and `exit` when the
 * command ends, after which the stream ends. A client further behind than the
 * limit is closed and connects again, getting the kept output anew. The
 * stream closes when its client's token is revoked or renamed away, as a
 * chat's stream does.
 */
export function terminalEventStream(input: TerminalStreamInput): Response {
  const clock = input.clock ?? systemClock;
  const heartbeatMs = input.heartbeatMs ?? TERMINAL_HEARTBEAT_MS;
  const limit = input.limitBytes ?? TERMINAL_STREAM_LIMIT_BYTES;
  // Refused before the stream opens when there is no such terminal.
  const events: TerminalEvent[] = [];
  let deliver: (event: TerminalEvent) => void = (event) => void events.push(event);
  const stopFollow = input.terminals.follow(input.id, (event) => deliver(event));
  const encoder = new TextEncoder();
  let open = true;
  let beat: unknown;
  let forget: (() => void) | undefined;
  let stopTokens: (() => void) | undefined;
  const end = (): void => {
    if (!open) return;
    open = false;
    if (beat !== undefined) clock.clearTimeout(beat);
    stopFollow();
    stopTokens?.();
    forget?.();
  };
  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        const close = (): void => {
          if (!open) return;
          end();
          controller.close();
        };
        const write = (text: string): void => {
          if (!open) return;
          if ((controller.desiredSize ?? 0) < 0) {
            close();
            return;
          }
          controller.enqueue(encoder.encode(text));
        };
        const send = (event: TerminalEvent): void => {
          write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
          if (event.type === "exit") close();
        };
        const heartbeat = (): void => {
          beat = undefined;
          write(": ping\n\n");
          if (open) beat = clock.setTimeout(heartbeat, heartbeatMs);
        };
        forget = input.track({ close });
        const stopTokensNow = input.store.watch((fact) => {
          if (fact.object?.type !== CLIENT_TOKEN_OBJECT_TYPE) return;
          if (fact.cause !== CLIENT_TOKEN_REVOKED_CAUSE && fact.cause !== CLIENT_TOKEN_RENAMED_CAUSE) return;
          if (!input.authorised()) close();
        });
        if (open) stopTokens = stopTokensNow;
        else stopTokensNow();
        write(": open\n\n");
        beat = clock.setTimeout(heartbeat, heartbeatMs);
        deliver = send;
        for (const event of events.splice(0)) send(event);
      },
      cancel() {
        end();
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: limit }),
  );
  return new Response(body, {
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" },
  });
}
