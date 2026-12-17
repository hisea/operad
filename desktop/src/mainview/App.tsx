import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { OperadClient } from "../api/operad-api";
import type { Host, ServerState, UpdateState } from "../logic/host";
import { WORDS } from "../logic/words";
import type { FollowOptions } from "../logic/chatstate";
import { shellClient } from "./client";
import { ChatPage } from "./pages/chat";
import { BotsPage, InboxPage, ProjectsPage, TasksPage } from "./pages/lists";
import { ServerPage, serverLine } from "./pages/server";
import { TerminalPage } from "./pages/terminal";
import type { OpenScreen } from "./terminalscreen";
import type { Route } from "./ui";

/** The sidebar's pages. */
const NAV: readonly { readonly route: Route; readonly label: string }[] = [
  { route: { page: "inbox" }, label: WORDS.inbox },
  { route: { page: "projects" }, label: WORDS.projects },
  { route: { page: "bots" }, label: WORDS.bots },
  { route: { page: "tasks" }, label: WORDS.tasks },
  { route: { page: "terminal" }, label: WORDS.terminal },
];

export function App(props: {
  readonly host: Host;
  /** The generated client; by default it talks through the shell. */
  readonly client?: OperadClient;
  readonly wait?: FollowOptions["wait"];
  /** Draws a terminal; xterm.js by default, a fake in a test. */
  readonly openScreen?: OpenScreen;
}): ReactNode {
  const { host } = props;
  const client = useMemo(() => props.client ?? shellClient(host), [props.client, host]);
  const [server, setServer] = useState<ServerState | undefined>(undefined);
  const [route, setRoute] = useState<Route>({ page: "inbox" });
  const [update, setUpdate] = useState<UpdateState | undefined>(undefined);
  const [inboxCount, setInboxCount] = useState<number | undefined>(undefined);

  useEffect(() => {
    let live = true;
    const stop = host.listen((event) => {
      if (event.kind === "server") setServer(event.state);
      else if (event.kind === "update") setUpdate(event.state);
      else if (event.kind === "open") setRoute(event.target.page === "chat" ? { page: "chat", chat: event.target.chat } : { page: "inbox" });
    });
    void host.ensureServer().then((state) => {
      if (live) setServer(state);
    });
    void host.updateState().then((state) => {
      if (live) setUpdate(state);
    });
    return () => {
      live = false;
      stop();
    };
  }, [host]);

  const running = server?.state === "running";
  useEffect(() => {
    if (!running) return;
    const stop = new AbortController();
    client.readInbox(stop.signal).then(
      (inbox) => setInboxCount(inbox.items.length),
      () => undefined,
    );
    return () => stop.abort();
  }, [client, running, route]);

  if (server === undefined) return <div className="app connecting muted">…</div>;

  const page = (): ReactNode => {
    if (!running || route.page === "server") {
      return <ServerPage host={host} state={server} onState={(state) => {
        setServer(state);
        if (state.state === "running") setRoute({ page: "inbox" });
      }} />;
    }
    const common = { client, go: setRoute };
    switch (route.page) {
      case "inbox":
        return <InboxPage {...common} onCount={setInboxCount} openInboxLink={(item) => void host.openInboxLink(item)} />;
      case "projects":
        return <ProjectsPage {...common} />;
      case "bots":
        return <BotsPage {...common} />;
      case "tasks":
        return (
          <TasksPage
            key={`${route.project ?? ""}:${route.bot ?? ""}`}
            {...common}
            {...(route.project === undefined ? {} : { project: route.project })}
            {...(route.bot === undefined ? {} : { bot: route.bot })}
          />
        );
      case "terminal":
        return <TerminalPage {...common} {...(props.openScreen === undefined ? {} : { openScreen: props.openScreen })} />;
      case "chat":
        return <ChatPage key={route.chat} {...common} chat={route.chat} {...(props.wait === undefined ? {} : { wait: props.wait })} />;
    }
  };

  return (
    <div className="app">
      <nav className="sidebar" aria-label="operad">
        {NAV.map((entry) => (
          <button
            key={entry.route.page}
            type="button"
            className={route.page === entry.route.page ? "chosen" : ""}
            disabled={!running}
            onClick={() => setRoute(entry.route)}
          >
            {entry.label}
            {entry.route.page === "inbox" && inboxCount !== undefined && inboxCount > 0 ? <span className="count">{inboxCount}</span> : null}
          </button>
        ))}
        <div className="sidebar-foot">
          {update?.state === "ready" ? (
            <button type="button" className="update" onClick={() => void host.restartForUpdate()}>
              {WORDS.restartToUpdate} {update.next}
            </button>
          ) : null}
          <button type="button" className={`server-line${route.page === "server" ? " chosen" : ""}`} onClick={() => setRoute({ page: "server" })}>
            {serverLine(server)}
          </button>
          {update === undefined ? null : <span className="muted version">{update.version}</span>}
        </div>
      </nav>
      <main className="content">{page()}</main>
    </div>
  );
}
