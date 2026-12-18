// The operad desktop app on Native Shell: one window in the settled design
// (desktop/design, commit f7fe18f): the glass sidebar tinted with ground, the
// one sheet holding both list and open thing, the fixed pages and the Terminal
// page, and the menu bar item (./menubar.ts). The theme is the one
// desktop.json chooses for the system's appearance (./theme.ts). It never
// starts `operad serve`: on first open, when no server answers on this
// computer, it asks once and registers the server as the person's service
// (`src/logic/service.ts`).
import { mount, network, openUrl, signal, Text, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { Window } from "nsh/desktop";
import type { Bot, OperadClient, Owner, Project } from "../src/api/operad-api";
import type { PairInput, ServerState } from "../src/logic/host";
import { LOGIN_ITEM, openInboxLink } from "../src/logic/links";
import { Session } from "../src/logic/session";
import { Terminals } from "../src/logic/terminals";
import { WORDS } from "../src/logic/words";
import { startMenuBar } from "./menubar";
import { ChatPage } from "./chat";
import { InboxPage, isNarrow, OwnerPage, TasksPage, type ChatOrigin, type Route } from "./pages";
import { mayAsk, sessionPorts } from "./ports";
import { TerminalPage } from "./terminal";
import { applyTheme, loadTheme, themeProblem } from "./theme";
import { Button, FormField, FRAME, GroupLabel, Problem, Sheet, SidebarItem } from "./ui";

const session = new Session(sessionPorts);
const server = signal<ServerState | undefined>(undefined);
const client = signal<OperadClient | undefined>(undefined);
const route = signal<Route>({ page: "inbox" });
/** Incremented when the user clicks the current sidebar item to return to that page's start. */
const pageReset = signal(0);
/** True while an active chat stream is reconnecting. */
const streamReconnecting = signal(false);
/** How many things wait in the inbox, as the inbox page and the menu bar last read it. */
const waiting = signal(0);
/** The Terminal page's state for the server in use, and a count that moves when it changes. */
const terminals = signal<Terminals | undefined>(undefined);
const terminalsVersion = signal(0);
const projects = signal<readonly Project[]>([]);
const bots = signal<readonly Bot[]>([]);
const menuBar = startMenuBar({
  client: () => client(),
  open: (target) => openPage(target.page === "chat" ? { page: "chat", chat: target.chat, from: { page: "inbox" } } : target),
});

function ownerName(owner: Owner): string {
  if (owner.type === "project") {
    const found = projects().find((item) => item.id === owner.id);
    return found?.name ?? owner.id;
  }
  const found = bots().find((item) => item.id === owner.id);
  return found?.name ?? owner.id;
}

function originLabel(origin: ChatOrigin): string {
  if (origin.page === "inbox") return WORDS.inbox;
  if (origin.page === "tasks") return WORDS.tasks;
  return origin.name;
}

function isConnected(): boolean {
  const state = server();
  return state?.state === "running" && network().online && !streamReconnecting();
}

async function connect(start: () => Promise<ServerState>): Promise<void> {
  const state = await start();
  const now = session.client();
  terminals()?.dispose();
  terminals.set(now === undefined ? undefined : new Terminals(now, () => terminalsVersion.update((count) => count + 1)));
  client.set(now);
  server.set(state);
  if (state.state !== "running" || now === undefined) return;
  void now.listProjects().then(
    (list) => projects.set(list.projects),
    () => undefined,
  );
  void now.listBots().then(
    (list) => bots.set(list.bots),
    () => undefined,
  );
  void now.readInbox().then(
    (inbox) => waiting.set(inbox.items.length),
    () => undefined,
  );
  await menuBar.refresh();
}

/** Opens the inbox's login link: only one the server lists now, and only https. */
function openLogin(): void {
  void openInboxLink(
    LOGIN_ITEM,
    () => client()?.readInbox(),
    (url) => void openUrl(url),
  );
}

/** Pairing (the Pair board): a pasted link, or an address and a token; or this computer's server. */
function ServerPage() {
  const link = signal("");
  const address = signal("");
  const token_ = signal("");
  const pair = (input: PairInput): void => void connect(() => session.pair(input));
  const problem = (): string | undefined => {
    const state = server();
    return state === undefined || state.state === "running" ? undefined : state.message;
  };
  return (
    <View class={`flex-1 items-center justify-center ${FRAME.glass}`}>
      <View testID="pair" class="w-[400px] gap-5 rounded-(--radius-14) border border-edge bg-sheet p-8">
        <Text role="header" class="text-[15px] font-semibold text-ink">
          operad
        </Text>
        <Text class="text-[13px] leading-[18px] text-mid">
          {`${WORDS.pairRun} `}
          <Text class="font-mono text-xs text-ink">{WORDS.pairCommand}</Text>
          {` ${WORDS.pairHint}`}
        </Text>
        <FormField label={WORDS.pairingLink} testID="link" value={link} onChange={(value) => link.set(value)} placeholder="operad://pair?url=…" />
        <View class="flex-row justify-end">
          <Button label={WORDS.pair} testID="pair-link" kind="pri" onPress={() => pair({ link: link() })} />
        </View>
        <FormField label={WORDS.address} testID="address" value={address} onChange={(value) => address.set(value)} />
        <FormField label={WORDS.token} testID="token" value={token_} onChange={(value) => token_.set(value)} problem={problem() !== undefined} />
        {() => {
          const line = problem();
          return line === undefined ? null : <Problem text={line} />;
        }}
        <View class="flex-row justify-between">
          <Button label={WORDS.thisComputer} testID="this-computer" kind="gho" onPress={() => void connect(() => session.useLocal())} />
          <Button label={WORDS.pair} testID="pair-address" onPress={() => pair({ address: address(), token: token_() })} />
        </View>
      </View>
    </View>
  );
}

function sameOrigin(a: ChatOrigin | undefined, b: ChatOrigin | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return sameRoute(a, b);
}

function sameRoute(a: Route, b: Route): boolean {
  if (a.page !== b.page) return false;
  if (a.page === "project" && b.page === "project") return a.project === b.project;
  if (a.page === "bot" && b.page === "bot") return a.bot === b.bot;
  if (a.page === "tasks" && b.page === "tasks") return a.project === b.project && a.bot === b.bot;
  if (a.page === "chat" && b.page === "chat") return a.chat === b.chat && sameOrigin(a.from, b.from) && a.risk === b.risk;
  return true;
}

/** Navigate to a top-level page; clicking the current page returns to its start (closing any open task or narrow sheet). */
function openPage(target: Route): void {
  streamReconnecting.set(false);
  if (sameRoute(route(), target)) {
    pageReset.update((count) => count + 1);
    return;
  }
  route.set(target);
}

/** The sidebar on the glass ground: the pages, the projects, the bots, and the server connection dot. */
function Sidebar() {
  const effective = (): Route => {
    const now = route();
    return now.page === "chat" && now.from !== undefined ? now.from : now;
  };
  const at = (page: Route["page"], id?: string): boolean => {
    const now = effective();
    if (now.page !== page) return false;
    if (id === undefined) return true;
    return (now.page === "project" && now.project === id) || (now.page === "bot" && now.bot === id);
  };
  const narrow = isNarrow();
  return (
    <View
      testID="sidebar"
      macos={{ backdrop: { material: "sidebar", blending: "behindWindow" } }}
      class={`shrink-0 gap-px pr-1.5 pb-3 pl-3 ${FRAME.sidebarWidth(narrow)}`}
    >
      <View class="h-[52px]" />
      <SidebarItem label={WORDS.inbox} testID="nav:inbox" icon="inbox" narrow={narrow} on={at("inbox")} count={waiting()} onPress={() => openPage({ page: "inbox" })} />
      <SidebarItem label={WORDS.tasks} testID="nav:tasks" icon="tasks" narrow={narrow} on={at("tasks")} onPress={() => openPage({ page: "tasks" })} />
      <SidebarItem label={WORDS.terminal} testID="nav:terminal" icon="term" narrow={narrow} on={at("terminal")} onPress={() => openPage({ page: "terminal" })} />
      {narrow ? <View class="h-4" /> : <GroupLabel text={WORDS.projects} />}
      {projects().map((project) => (
        <SidebarItem
          label={project.name ?? project.id}
          testID={`nav:project:${project.id}`}
          icon="folder"
          narrow={narrow}
          on={at("project", project.id)}
          onPress={() => openPage({ page: "project", project: project.id, name: project.name ?? project.id, chat: project.chat })}
        />
      ))}
      {narrow ? <View class="h-4" /> : <GroupLabel text={WORDS.bots} />}
      {bots().map((bot) => (
        <SidebarItem
          label={bot.name}
          testID={`nav:bot:${bot.id}`}
          icon="bot"
          narrow={narrow}
          on={at("bot", bot.id)}
          onPress={() => openPage({ page: "bot", bot: bot.id, name: bot.name, chat: bot.chat })}
        />
      ))}
      <View class="flex-1" />
      {() => {
        const line = themeProblem();
        return line === undefined || narrow ? null : (
          <View testID="theme-problem" class="px-2.5 pb-2">
            <Text class="text-xs text-err">{line}</Text>
          </View>
        );
      }}
      <BaseButton
        testID="nav:server"
        accessibilityLabel={isConnected() ? WORDS.server : WORDS.reconnecting}
        onPress={() => openPage({ page: "server" })}
        class={`h-(--size-control) flex-row items-center gap-2.5 rounded-(--radius-8) px-2.5 hover:bg-hov focus-visible:ring-2 focus-visible:ring-now ${narrow ? "justify-center" : ""}`}
      >
        <View class="w-4 items-center">
          <View
            testID="conn-dot"
            class={
              isConnected()
                ? "size-[7px] rounded-full bg-ok"
                : "size-[7px] rounded-full border-[1.5px] border-weak"
            }
          />
        </View>
        {narrow ? null : (
          <Text testID="conn-label" class="flex-1 text-[13px] text-weak line-clamp-1">
            {(() => {
              if (!isConnected()) return WORDS.reconnecting;
              const state = server();
              return state?.state === "running" && state.kind === "remote" ? state.url : WORDS.thisComputer;
            })()}
          </Text>
        )}
      </BaseButton>
    </View>
  );
}

function Page(props: { readonly client: OperadClient }) {
  const go = (next: Route): void => {
    if (next.page !== "chat") streamReconnecting.set(false);
    route.set(next);
  };
  return (
    <View class="flex-1 flex-row">
      {() => {
        const now = route();
        const common = { client: props.client, go, ownerName, reset: pageReset };
        if (now.page === "inbox") {
          return (
            <InboxPage
              {...common}
              onRead={(inbox) => {
                waiting.set(inbox.items.length);
                menuBar.inboxRead(inbox);
              }}
              openLogin={openLogin}
            />
          );
        }
        if (now.page === "project") return <OwnerPage {...common} kind="project" id={now.project} name={now.name} chat={now.chat} />;
        if (now.page === "bot") return <OwnerPage {...common} kind="bot" id={now.bot} name={now.name} chat={now.chat} />;
        if (now.page === "tasks" || now.page === "projects" || now.page === "bots") {
          const scope: { readonly project?: string; readonly bot?: string } = now.page === "tasks" ? now : {};
          return (
            <TasksPage {...common} {...(scope.project === undefined ? {} : { project: scope.project })} {...(scope.bot === undefined ? {} : { bot: scope.bot })} />
          );
        }
        if (now.page === "chat") {
          const origin = now.from;
          const onBack = origin === undefined ? undefined : () => go(origin);
          return (
            <Sheet>
              <ChatPage
                client={props.client}
                chat={now.chat}
                go={go}
                ownerName={ownerName}
                onConnectionChange={(state) => streamReconnecting.set(state === "reconnecting")}
                {...(origin === undefined ? {} : { origin, backLabel: originLabel(origin) })}
                {...(onBack === undefined ? {} : { onBack })}
                {...(now.risk === undefined ? {} : { initialRisk: now.risk })}
              />
            </Sheet>
          );
        }
        const page = terminals();
        if (now.page === "terminal" && page !== undefined) {
          return (
            <Sheet>
              <TerminalPage terminals={() => page} version={terminalsVersion} client={props.client} />
            </Sheet>
          );
        }
        return <ServerPage />;
      }}
    </View>
  );
}

function Main() {
  void loadTheme();
  applyTheme();
  void connect(async () => session.start(await mayAsk()));
  return (
    <View testID="root" class={`flex-1 flex-row ${FRAME.glass} font-sans text-[13px] leading-[18px] text-ink`}>
      {() => {
        const state = server();
        const now = client();
        if (state === undefined) return <View class={`flex-1 ${FRAME.glass}`} />;
        if (state.state !== "running" || now === undefined) return <ServerPage />;
        return (
          <View class="flex-1 flex-row">
            <Sidebar />
            <Page client={now} />
          </View>
        );
      }}
    </View>
  );
}

mount(() => (
  <Window id="main" title="operad" titleBar={{ style: "hidden", height: 52 }} backdrop="sidebar">
    {Main}
  </Window>
));
