// The operad desktop app on Native Shell: one window in the settled design
// (desktop/design): the sidebar and the list on the ground, the one sheet,
// the fixed pages and the Terminal page, and the menu bar item
// (./menubar.ts). The theme is the one desktop.json chooses for the
// system's appearance (./theme.ts). It never starts `operad serve`: on first
// open, when no server answers on this computer, it asks once and registers
// the server as the person's service (`src/logic/service.ts`).
import { mount, openUrl, signal, Text, token, View } from "nsh";
import { Window } from "nsh/desktop";
import type { Bot, OperadClient, Project } from "../src/api/operad-api";
import type { PairInput, ServerState } from "../src/logic/host";
import { LOGIN_ITEM, openInboxLink } from "../src/logic/links";
import { Session } from "../src/logic/session";
import { Terminals } from "../src/logic/terminals";
import { NEW_WORDS, WORDS } from "../src/logic/words";
import botIcon from "./icons/bot.svg";
import inboxIcon from "./icons/inbox.svg";
import projectIcon from "./icons/project.svg";
import tasksIcon from "./icons/tasks.svg";
import terminalIcon from "./icons/terminal.svg";
import { startMenuBar } from "./menubar";
import { ChatPage } from "./chat";
import { InboxPage, isNarrow, OwnerPage, TasksPage, type Route } from "./pages";
import { mayAsk, sessionPorts } from "./ports";
import { TerminalPage } from "./terminal";
import { applyTheme, loadTheme, themeProblem } from "./theme";
import { Button, FormField, GroupLabel, Problem, Sheet, SidebarItem } from "./ui";

const session = new Session(sessionPorts);
const server = signal<ServerState | undefined>(undefined);
const client = signal<OperadClient | undefined>(undefined);
const route = signal<Route>({ page: "inbox" });
/** How many things wait in the inbox, as the inbox page and the menu bar last read it. */
const waiting = signal(0);
/** The Terminal page's state for the server in use, and a count that moves when it changes. */
const terminals = signal<Terminals | undefined>(undefined);
const terminalsVersion = signal(0);
const projects = signal<readonly Project[]>([]);
const bots = signal<readonly Bot[]>([]);
const menuBar = startMenuBar({ client: () => client(), open: (target) => route.set(target) });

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
    <View class="flex-1 items-center justify-center bg-ground">
      <View testID="pair" class="w-[400px] gap-5 rounded-(--radius-14) border border-edge bg-sheet p-8">
        <Text role="header" class="text-[15px] font-semibold text-ink">
          operad
        </Text>
        <Text class="text-[13px] leading-[18px] text-mid">
          {`${NEW_WORDS.pairRun} `}
          <Text class="font-mono text-xs text-ink">{NEW_WORDS.pairCommand}</Text>
          {` ${NEW_WORDS.pairHint}`}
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

const iconColor = (on: boolean): string => token(on ? "ink" : "weak");

/** The sidebar on the ground: the pages, the projects, the bots, and the server in use. Icons only in a narrow window. */
function Sidebar() {
  const at = (page: Route["page"], id?: string): boolean => {
    const now = route();
    if (now.page !== page) return false;
    if (id === undefined) return true;
    return (now.page === "project" && now.project === id) || (now.page === "bot" && now.bot === id);
  };
  const narrow = isNarrow();
  return (
    <View testID="sidebar" class={`shrink-0 gap-px pr-1.5 pb-3 pl-3 ${narrow ? "w-(--size-sidebar-icon)" : "w-(--size-sidebar)"}`}>
      <View class="h-[52px]" />
      <SidebarItem label={WORDS.inbox} testID="nav:inbox" icon={inboxIcon} color={iconColor} narrow={narrow} on={at("inbox")} count={waiting()} onPress={() => route.set({ page: "inbox" })} />
      <SidebarItem label={WORDS.tasks} testID="nav:tasks" icon={tasksIcon} color={iconColor} narrow={narrow} on={at("tasks")} onPress={() => route.set({ page: "tasks" })} />
      <SidebarItem label={WORDS.terminal} testID="nav:terminal" icon={terminalIcon} color={iconColor} narrow={narrow} on={at("terminal")} onPress={() => route.set({ page: "terminal" })} />
      {narrow ? <View class="h-4" /> : <GroupLabel text={WORDS.projects} />}
      {projects().map((project) => (
        <SidebarItem
          label={project.name ?? project.id}
          testID={`nav:project:${project.id}`}
          icon={projectIcon}
          color={iconColor}
          narrow={narrow}
          on={at("project", project.id)}
          onPress={() => route.set({ page: "project", project: project.id, name: project.name ?? project.id, chat: project.chat })}
        />
      ))}
      {narrow ? <View class="h-4" /> : <GroupLabel text={WORDS.bots} />}
      {bots().map((bot) => (
        <SidebarItem
          label={bot.name}
          testID={`nav:bot:${bot.id}`}
          icon={botIcon}
          color={iconColor}
          narrow={narrow}
          on={at("bot", bot.id)}
          onPress={() => route.set({ page: "bot", bot: bot.id, name: bot.name, chat: bot.chat })}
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
      <View
        role="button"
        testID="nav:server"
        accessibilityLabel={WORDS.server}
        onPress={() => route.set({ page: "server" })}
        class={`h-(--size-control) flex-row items-center gap-2.5 rounded-(--radius-8) px-2.5 hover:bg-hov ${narrow ? "justify-center" : ""}`}
      >
        <View class="w-4 items-center">
          <View class="size-1.5 rounded-full bg-ok" />
        </View>
        {narrow ? null : (
          <Text class="flex-1 text-[13px] text-weak line-clamp-1">
            {(() => {
              const state = server();
              return state?.state === "running" && state.kind === "remote" ? state.url : WORDS.thisComputer;
            })()}
          </Text>
        )}
      </View>
    </View>
  );
}

function Page(props: { readonly client: OperadClient }) {
  const go = (next: Route): void => route.set(next);
  return (
    <View class="flex-1 flex-row">
      {() => {
        const now = route();
        const common = { client: props.client, go };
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
          // The chat page as task 261217-5fb8 made it, on the sheet; it is restyled in its own task.
          return (
            <Sheet>
              <View class="flex-1 p-4">
                <ChatPage client={props.client} chat={now.chat} go={go} />
              </View>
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
    <View class="flex-1 flex-row bg-ground font-sans text-[13px] leading-[18px] text-ink">
      {() => {
        const state = server();
        const now = client();
        if (state === undefined) return <View class="flex-1 bg-ground" />;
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
  <Window id="main" title="operad">
    {Main}
  </Window>
));
