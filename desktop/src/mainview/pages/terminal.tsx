import { useEffect, useRef, useState, type ReactNode } from "react";
import { readEvents, type OperadClient, type Terminal, type TerminalEvent } from "../../api/operad-api";
import { messageOf } from "../../shared/host";
import { WORDS } from "../../shared/words";
import type { OpenScreen, TerminalScreen, TerminalSize } from "../terminalscreen";
import { LoadedView, PageHead, useLoad, type PageProps } from "../ui";

/** The size a terminal starts at before its box is drawn. */
const START_SIZE: TerminalSize = { cols: 80, rows: 24 };

/** The xterm.js screen, loaded only when the page opens a terminal. */
export const openXterm: OpenScreen = async (box) => (await import("../xtermscreen")).openXtermScreen(box);

/** A terminal's name in the list: its command, or the login shell, and where it runs. */
export function terminalName(terminal: Terminal): string {
  const what = terminal.command === "" ? WORDS.shell : terminal.command;
  const where = terminal.project ?? WORDS.home;
  const end = terminal.state === "ended" ? ` · ${WORDS.ended}${terminal.exitCode === undefined ? "" : ` (${WORDS.exitCode} ${terminal.exitCode})`}` : "";
  return `${what} · ${where}${end}`;
}

/**
 * One terminal on the screen: its output from the server's stream, what the
 * person types sent back in order, and its size following the box.
 */
function TerminalView(props: {
  readonly client: OperadClient;
  readonly terminal: Terminal;
  readonly openScreen: OpenScreen;
  readonly onExit: (exitCode: number | undefined) => void;
}): ReactNode {
  const { client, openScreen, onExit } = props;
  const id = props.terminal.id;
  const box = useRef<HTMLDivElement>(null);
  const [failure, setFailure] = useState<string | undefined>(undefined);

  useEffect(() => {
    const element = box.current;
    if (element === null) return;
    const stop = new AbortController();
    let screen: TerminalScreen | undefined;
    let size: TerminalSize = { cols: props.terminal.cols, rows: props.terminal.rows };
    // Input goes one request after another, so it arrives in the order typed.
    let sending: Promise<unknown> = Promise.resolve();
    const fail = (error: unknown): void => {
      if (!stop.signal.aborted) setFailure(messageOf(error));
    };
    const follow = async (opened: TerminalScreen): Promise<void> => {
      const response = await client.terminalEvents(id, stop.signal);
      for await (const event of readEvents<TerminalEvent>(response)) {
        if (event.data.type === "output") opened.write(event.data.data);
        else onExit(event.data.exitCode);
      }
    };
    void openScreen(element).then(
      (opened) => {
        if (stop.signal.aborted) {
          opened.dispose();
          return;
        }
        screen = opened;
        opened.resize(size);
        opened.onInput((data) => {
          sending = sending.then(() => client.terminalInput(id, { data })).catch(fail);
        });
        const refit = (): void => {
          const fitted = opened.fit();
          if (fitted === undefined || (fitted.cols === size.cols && fitted.rows === size.rows)) return;
          size = fitted;
          opened.resize(fitted);
          client.resizeTerminal(id, fitted).catch(fail);
        };
        opened.onBoxChange(refit);
        refit();
        opened.focus();
        follow(opened).catch(fail);
      },
      fail,
    );
    return () => {
      stop.abort();
      screen?.dispose();
    };
    // One screen per terminal; its size and state are read when it opens.
  }, [client, id, openScreen]);

  return (
    <div className="terminal-view">
      {failure === undefined ? null : (
        <p className="refusal" role="alert">
          {failure}
        </p>
      )}
      <div className="terminal-box" ref={box} data-terminal={id} />
    </div>
  );
}

/**
 * The Terminal page (kept by the owner, 2026-12-16): the terminals the server
 * keeps, a new one in a project's folder or the home folder, and the chosen
 * one on the screen. The server keeps them while the app is closed.
 */
export function TerminalPage(props: PageProps & { readonly openScreen?: OpenScreen }): ReactNode {
  const { client } = props;
  const openScreen = props.openScreen ?? openXterm;
  const terminals = useLoad((signal) => client.listTerminals(signal), "terminals");
  const projects = useLoad((signal) => client.listProjects(signal), "terminal-projects");
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const [project, setProject] = useState("");
  const [command, setCommand] = useState("");
  const [refusal, setRefusal] = useState<string | undefined>(undefined);
  // The server drops a terminal once its end was read: the page keeps it, with its screen, until it is closed.
  const [ended, setEnded] = useState<readonly Terminal[]>([]);

  const served = terminals.loaded.state === "loaded" ? terminals.loaded.value.terminals : [];
  const list = [...served.filter((terminal) => !ended.some((item) => item.id === terminal.id)), ...ended].sort(
    (left, right) => left.startedAt - right.startedAt || left.id.localeCompare(right.id),
  );
  const shown = list.find((terminal) => terminal.id === chosen) ?? list[0];

  const start = async (): Promise<void> => {
    setRefusal(undefined);
    try {
      const started = await client.startTerminal({
        ...START_SIZE,
        ...(project === "" ? {} : { project }),
        ...(command.trim() === "" ? {} : { command: command.trim() }),
      });
      setCommand("");
      terminals.set({ terminals: [...served, started] });
      setChosen(started.id);
    } catch (error) {
      setRefusal(messageOf(error));
    }
  };

  const exited = (terminal: Terminal, exitCode: number | undefined): void => {
    const done: Terminal = { ...terminal, state: "ended", ...(exitCode === undefined ? {} : { exitCode }) };
    setEnded((now) => [...now.filter((item) => item.id !== terminal.id), done]);
  };

  const close = async (id: string): Promise<void> => {
    setRefusal(undefined);
    if (ended.some((item) => item.id === id)) {
      // The server already dropped it.
      setEnded((now) => now.filter((item) => item.id !== id));
      terminals.reload();
      return;
    }
    try {
      await client.closeTerminal(id);
      terminals.reload();
    } catch (error) {
      setRefusal(messageOf(error));
    }
  };

  return (
    <div className="page terminal-page">
      <PageHead title={WORDS.terminal} />
      <form
        className="terminal-new"
        aria-label={WORDS.newTerminal}
        onSubmit={(event) => {
          event.preventDefault();
          void start();
        }}
      >
        <select aria-label={WORDS.project} value={project} onChange={(event) => setProject(event.target.value)}>
          <option value="">{WORDS.home}</option>
          {projects.loaded.state === "loaded"
            ? projects.loaded.value.projects.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name ?? item.id}
                </option>
              ))
            : null}
        </select>
        <input
          aria-label={WORDS.command}
          placeholder={WORDS.shell}
          value={command}
          onChange={(event) => setCommand(event.target.value)}
        />
        <button type="submit">{WORDS.newTerminal}</button>
      </form>
      {refusal === undefined ? null : (
        <p className="refusal" role="alert">
          {refusal}
        </p>
      )}
      <LoadedView loaded={terminals.loaded}>
        {() =>
          shown === undefined ? (
            <p className="muted">{WORDS.empty}</p>
          ) : (
            <>
              <div className="terminal-tabs" role="tablist">
                {list.map((terminal) => (
                  <span key={terminal.id} className="terminal-tab">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={terminal.id === shown.id}
                      className={terminal.id === shown.id ? "chosen" : ""}
                      onClick={() => setChosen(terminal.id)}
                    >
                      {terminalName(terminal)}
                    </button>
                    <button type="button" aria-label={`${WORDS.closeTerminal} ${terminalName(terminal)}`} onClick={() => void close(terminal.id)}>
                      ×
                    </button>
                  </span>
                ))}
              </div>
              <TerminalView key={shown.id} client={client} terminal={shown} openScreen={openScreen} onExit={(exitCode) => exited(shown, exitCode)} />
            </>
          )
        }
      </LoadedView>
    </div>
  );
}
