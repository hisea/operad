/**
 * The Terminal page's state, free of any view (owner, 2026-12-16): the
 * terminals the server keeps (`/v1/terminals`, served only to a request from
 * the server's own computer), each one's output from its stream, what the
 * person types sent back in order, and its size. The server drops an ended
 * terminal once a stream read its end; this keeps that terminal's tab and
 * output until the person closes it. The app holds one `Terminals` per
 * server, so switching tabs or pages neither loses output nor reconnects.
 */
import { OperadStreamTooLargeError, readEvents, type OperadClient, type StartTerminal, type Terminal, type TerminalEvent } from "../api/operad-api";
import { messageOf } from "./host";
import { shownCommand } from "./setup";
import { WORDS } from "./words";

/** The size a terminal starts at before its view is laid out. */
export const START_SIZE = { cols: 80, rows: 24 } as const;

/** The most output kept for a terminal's screen: as much as the server keeps. */
export const KEPT_OUTPUT = 256 * 1024;

export interface TerminalSize {
  readonly cols: number;
  readonly rows: number;
}

/** What draws a terminal: nsh's `Terminal` in the app, a fake in a test. */
export interface TerminalScreen {
  /** Clears everything shown. */
  reset(): void;
  write(data: string): void;
}

/** A terminal's name in the list: its command, or the login shell, and where it runs. */
export function terminalName(terminal: Terminal): string {
  const what = terminal.command === "" ? WORDS.shell : shownCommand(terminal.command);
  const where = terminal.project ?? WORDS.home;
  const end =
    terminal.state === "ended" ? ` · ${WORDS.endedLine(terminal.exitCode)}` : "";
  return `${what} · ${where}${end}`;
}

/** The terminal on the screen: the chosen one while it is listed, else the first. */
export function shownOf(list: readonly Terminal[], chosen: string | undefined): Terminal | undefined {
  return list.find((terminal) => terminal.id === chosen) ?? list[0];
}

export type TerminalsLoad =
  | { readonly state: "loading" }
  | { readonly state: "loaded" }
  | { readonly state: "failed"; readonly message: string };

interface Session {
  terminal: Terminal;
  output: string;
  screen: TerminalScreen | undefined;
  following: boolean;
  /** Its end was read here: the server has dropped it. */
  endRead: boolean;
  readonly stop: AbortController;
  sending: Promise<void>;
  size: TerminalSize;
  failure: unknown;
}

export class Terminals {
  private served: readonly Terminal[] = [];
  private readonly sessions = new Map<string, Session>();
  private loadState: TerminalsLoad = { state: "loading" };
  private refusal: string | undefined;

  /** `changed` is called after anything the page shows changed. */
  constructor(
    private readonly client: OperadClient,
    private readonly changed: () => void,
  ) {}

  load(): TerminalsLoad {
    return this.loadState;
  }

  /** The last refusal of a start or close, until the next one is tried. */
  refused(): string | undefined {
    return this.refusal;
  }

  /** Reads the list again from the server. */
  async reload(): Promise<void> {
    try {
      this.served = (await this.client.listTerminals()).terminals;
      this.loadState = { state: "loaded" };
    } catch (error) {
      this.loadState = { state: "failed", message: messageOf(error) };
    }
    this.changed();
  }

  /** The terminals to show: those the server lists, and those that ended here until they are closed, oldest first. */
  list(): Terminal[] {
    const ended = [...this.sessions.values()].filter((session) => session.endRead).map((session) => session.terminal);
    const listed = this.served.filter((terminal) => !ended.some((item) => item.id === terminal.id));
    return [...listed, ...ended].sort((left, right) => left.startedAt - right.startedAt || left.id.localeCompare(right.id));
  }

  /** Why a terminal's stream or input failed, if it did. */
  failureOf(id: string): string | undefined {
    const failure = this.sessions.get(id)?.failure;
    if (failure === undefined) return undefined;
    // The client's own error is said in the language in use; any other line is shown as it came.
    return failure instanceof OperadStreamTooLargeError ? WORDS.streamTooLarge : messageOf(failure);
  }

  /** Starts a terminal in a project's folder, or the home folder, running a command or the login shell. */
  async start(input: { readonly project?: string; readonly command?: string }): Promise<Terminal | undefined> {
    this.refusal = undefined;
    const command = input.command?.trim() ?? "";
    const body: StartTerminal = {
      ...START_SIZE,
      ...(input.project === undefined || input.project === "" ? {} : { project: input.project }),
      ...(command === "" ? {} : { command }),
    };
    try {
      const started = await this.client.startTerminal(body);
      this.served = [...this.served.filter((terminal) => terminal.id !== started.id), started];
      this.changed();
      return started;
    } catch (error) {
      this.refusal = messageOf(error);
      this.changed();
      return undefined;
    }
  }

  /**
   * Shows a terminal on `screen`: the output kept so far, then what follows.
   * Its stream opens on the first attach and stays open while the terminal
   * runs, shown or not. Returns the detach.
   */
  attach(terminal: Terminal, screen: TerminalScreen): () => void {
    const session = this.session(terminal);
    session.screen = screen;
    screen.reset();
    if (session.output !== "") screen.write(session.output);
    this.follow(session);
    return () => {
      if (session.screen === screen) session.screen = undefined;
    };
  }

  /** What the person types or pastes, sent in the order typed. Nothing goes to an ended terminal. */
  type(id: string, data: string): void {
    const session = this.sessions.get(id);
    if (session === undefined || session.terminal.state === "ended") return;
    session.sending = session.sending
      .then(() => this.client.terminalInput(id, { data }))
      .then(
        () => undefined,
        (error: unknown) => this.fail(session, error),
      );
  }

  /** The view's size in cells changed: tell the server, once per new size. */
  resize(id: string, size: TerminalSize): void {
    const session = this.sessions.get(id);
    if (session === undefined || session.terminal.state === "ended") return;
    if (size.cols < 1 || size.rows < 1) return;
    if (size.cols === session.size.cols && size.rows === session.size.rows) return;
    session.size = { cols: size.cols, rows: size.rows };
    this.client.resizeTerminal(id, session.size).catch((error: unknown) => this.fail(session, error));
  }

  /** Closes a terminal: the server stops it, or, once it ended here, only its tab goes. */
  async close(id: string): Promise<void> {
    this.refusal = undefined;
    const session = this.sessions.get(id);
    if (session?.endRead !== true) {
      try {
        await this.client.closeTerminal(id);
      } catch (error) {
        this.refusal = messageOf(error);
        this.changed();
        return;
      }
    }
    session?.stop.abort();
    this.sessions.delete(id);
    this.served = this.served.filter((terminal) => terminal.id !== id);
    this.changed();
    await this.reload();
  }

  /** Stops every stream: the server in use changed. */
  dispose(): void {
    for (const session of this.sessions.values()) session.stop.abort();
    this.sessions.clear();
  }

  private session(terminal: Terminal): Session {
    const known = this.sessions.get(terminal.id);
    if (known !== undefined) return known;
    const made: Session = {
      terminal,
      output: "",
      screen: undefined,
      following: false,
      endRead: false,
      stop: new AbortController(),
      sending: Promise.resolve(),
      size: { cols: terminal.cols, rows: terminal.rows },
      failure: undefined,
    };
    this.sessions.set(terminal.id, made);
    return made;
  }

  /**
   * Follows a running terminal's stream. The server's events have no id: a
   * stream opened again starts with the output it kept, so the screen is
   * cleared first.
   */
  private follow(session: Session): void {
    if (session.following || session.endRead) return;
    session.following = true;
    session.failure = undefined;
    session.output = "";
    session.screen?.reset();
    const id = session.terminal.id;
    const run = async (): Promise<void> => {
      const response = await this.client.terminalEvents(id, session.stop.signal);
      for await (const event of readEvents<TerminalEvent>(response)) {
        if (event.data.type === "output") this.output(session, event.data.data);
        else {
          const { exitCode } = event.data;
          session.terminal = { ...session.terminal, state: "ended", ...(exitCode === undefined ? {} : { exitCode }) };
          session.endRead = true;
          this.changed();
        }
      }
    };
    void run().then(
      () => {
        session.following = false;
        this.changed();
      },
      (error: unknown) => {
        session.following = false;
        if (!session.stop.signal.aborted) this.fail(session, error);
      },
    );
  }

  private output(session: Session, data: string): void {
    const kept = session.output + data;
    session.output = kept.length > KEPT_OUTPUT ? kept.slice(kept.length - KEPT_OUTPUT) : kept;
    session.screen?.write(data);
  }

  private fail(session: Session, error: unknown): void {
    session.failure = error;
    this.changed();
  }
}
