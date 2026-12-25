// The operad desktop app on Native Shell: one window in the settled design
// (desktop/design, commit f7fe18f): the glass sidebar tinted with ground, the
// one sheet holding both list and open thing, the fixed pages and the Terminal
// page, and the menu bar item (./menubar.ts). The theme is the one
// desktop.json chooses for the system's appearance (./theme.ts). It never
// starts `operad serve`: on first open, when no server answers on this
// computer, it asks once and registers the server as the person's service
// (`src/logic/service.ts`).
import { computed, effect, lifecycle, linkedSignal, mount, network, openUrl, platform, keymap, Scroll, signal, Text, token, untracked, View } from "nsh";
import type { JSX } from "nsh/types";
import { FILL, popupPresence } from "./motion";
import { Button as BaseButton } from "nsh/base";
import { focusedWindow, Window } from "nsh/desktop";
import type { AgentSettingsList, Bot, Inbox, OperadClient, Owner, Project, Topic } from "../src/api/operad-api";
import type { OpenTarget, PairInput, ServerState } from "../src/logic/host";
import { LOGIN_ITEM, openInboxLink } from "../src/logic/links";
import { pairInputOf } from "../src/logic/pairing";
import { problemOf, Session } from "../src/logic/session";
import { projectInitial, sidebarClosed, sidebarToggleLabel, SidebarLoad, TITLE_BAR_HEIGHT, toggleSidebar, windowTitleBar, type SidebarState } from "../src/logic/sidebar";
import { GROUP_ORDER, INITIAL_GROUPS, loadedGroups, toggledGroup, type GroupKey } from "../src/logic/sidegroups";
import { questionItemKey, taskIsAsking } from "../src/logic/tasks";
import { HeldInbox, readInbox } from "../src/logic/heldinbox";
import { computerOf } from "../src/logic/tailnetpage";
import { AgentList, agentRows, endsSetup, missingGit, serverPlace, setupKnown, setupRows, setupServer, showsSetup, type AgentRow, type ServerPlace } from "../src/logic/setup";
import { Terminals } from "../src/logic/terminals";
import { WORDS } from "../src/logic/words";
import type { FollowState } from "../src/logic/chatstate";
import { Answers, CoalescedRead, touchesInbox, touchesProjects, touchesUsage } from "../src/logic/changes";
import { changes, readClock } from "./changes";
import { changedHeld, forgetEnded, forgetTasks, heldClient, openChats } from "./taskbook";
import { closeWindow, showWindow, startMenuBar } from "./menubar";
import { notificationsListed, startNotifications } from "./notifications";
import { startUpdates } from "./updates";
import { BotSettingsPage, NewBotPage } from "./botform";
import { ChatPage } from "./chat";
import { InboxPage, isNarrow, TasksPage, type Back, type ChatOrigin, type Route } from "./pages";
import type { AppPage } from "../src/logic/applinks";
import { knowPages, type PageTarget } from "./pagebook";
import { forgetSections, sectionLearner, serverSections } from "./sectionfacts";
import { sectionPresence } from "../src/logic/settingspage";
import { ScheduledTaskPage } from "./scheduled";
import { loadedListWidth } from "./listedge";
import { editorCalls, mayAsk, prepareBundledServer, readGroupsOpen, readListWidth, readSetupDone, readSidebarClosed, sessionPorts, writeGroupOpen, writeListWidth, writeSetupDone, writeSidebarClosed } from "./ports";
import { SettingsPage } from "./settings";
import { editorCallsWith, editorListed } from "./editor";
import { dropFirstBot, firstBot, followFirstBot } from "./firstbot";
import { SetupPage } from "./setup";
import { SidebarGroup, type GroupItem } from "./sidebargroup";
import { BotShell } from "./botshell";
import { waitingBots } from "../src/logic/botpage";
import { TerminalPage } from "./terminal";
import { WikiPage, type WikiAsk } from "./wiki";
import { CommandsPanel } from "./commands";
import { isAsking } from "./asking";
import type { CommandTarget } from "../src/logic/commands";
import { loadFonts } from "./fontchoice";
import { keepRunning, KeepRunningQuestion, keepRunningState } from "./keeprunning";
import { loadLanguage } from "./language";
import { applyTheme, loadTheme, themeProblem } from "./theme";
import { appIconListed, loadAppIcon } from "./appicon";
import { botPicture } from "./botavatar";
import { loadBotAvatar } from "./botavatarchoice";
import { loadPixelRooms } from "./pixelroomchoice";
import { pixelRooms } from "./pixelroom";
import { RoomPage } from "./roompage";
import { RoomsPage } from "./rooms";
import { loadTransparency, windowLook } from "./transparency";
import { codeStyle } from "./typeface";
import { Button, FormField, FRAME, Icon, Problem, Sheet, SidebarItem, Title, Mark, UpdateRow } from "./ui";

editorCallsWith(editorCalls);
const session = new Session(sessionPorts);
const server = signal<ServerState | undefined>(undefined);
const client = signal<OperadClient | undefined>(undefined);
const route = signal<Route>({ page: "inbox" });
/** Incremented when the user clicks the current sidebar item to return to that page's start. */
const pageReset = signal(0);
/** The list of commands, open over whatever page is shown. */
const commandsOpen = signal(false);
/** Whether the server in use has a wiki, as the list of commands last read it. */
const wikiThere = signal(false);
/** What the list of commands asks of the Wiki page. */
const wikiAsk = signal<WikiAsk | undefined>(undefined);
/** True while an active chat stream is reconnecting. */
const streamReconnecting = signal(false);
/** How many things wait in the inbox, as the inbox page and the menu bar last read it. */
const waiting = signal(0);
/** The inbox the app holds, whose questions name the tasks waiting on the person. */
const inboxView = signal<Inbox | undefined>(undefined);
/** The Terminal page's state for the server in use, and a count that moves when it changes. */
const terminals = signal<Terminals | undefined>(undefined);
const terminalsVersion = signal(0);
const projects = signal<readonly Project[]>([]);
const bots = signal<readonly Bot[]>([]);
/** How many projects and bots the server in use has, undefined until it has said. */
const projectCount = signal<number | undefined>(undefined);
const botCount = signal<number | undefined>(undefined);
/** Whether the first run's page has ended for the server in use, undefined until `desktop.json` was read. */
const setupDone = signal<boolean | undefined>(undefined);
/** The name `desktop.json` keeps the server in use under. */
let setupFor: string | undefined;
/** The agents of the server in use, read only on a first run. */
const agents = signal<AgentSettingsList | undefined>(undefined);
const agentList = signal<AgentList | undefined>(undefined);
/** The terminal a Log in started, which the Terminal page opens on. */
const loginTerminal = signal<string | undefined>(undefined);
/** Remembered wide-window sidebar choice from `desktop.json`; temporary open override resets whenever narrow changes. */
const savedSidebarClosed = signal(false);
const narrowSidebarOpen = linkedSignal(() => {
  isNarrow();
  return false;
});
const sidebarLoad = new SidebarLoad();

function currentSidebarState(): SidebarState {
  return { savedClosed: savedSidebarClosed(), narrowOpen: narrowSidebarOpen() };
}

function isSidebarClosed(): boolean {
  return sidebarClosed(currentSidebarState(), isNarrow());
}

async function loadSidebar(): Promise<void> {
  const closed = await readSidebarClosed();
  const loaded = sidebarLoad.loaded(closed);
  if (loaded !== undefined) savedSidebarClosed.set(loaded);
}

/** Which of the Bots and Projects groups are open: both at first, then what `desktop.json` keeps, then the person's own toggles. */
const groups = signal(INITIAL_GROUPS);

async function loadGroups(): Promise<void> {
  const saved = await readGroupsOpen();
  groups.update((now) => loadedGroups(now, saved));
}

function onToggleGroup(group: GroupKey): void {
  const next = toggledGroup(groups(), group);
  groups.set(next);
  void writeGroupOpen(group, next.open[group]);
}

async function loadListWidth(): Promise<void> {
  loadedListWidth(await readListWidth());
}

function onToggleSidebar(): void {
  const next = toggleSidebar(currentSidebarState(), isNarrow());
  savedSidebarClosed.set(next.state.savedClosed);
  narrowSidebarOpen.set(next.state.narrowOpen);
  sidebarLoad.toggle(next);
  if (next.persist !== undefined) {
    void writeSidebarClosed(next.persist);
  }
}

/** Opens what the menu bar or a notification names; a chat's Back leads to the inbox. */
function openTarget(target: OpenTarget): void {
  openPage(target.page === "chat" ? { page: "chat", chat: target.chat, from: { page: "inbox" } } : target);
}

/** The Mac's notifications of what waits, and the Dock's count (undefined on other systems). It has its switch before the first inbox is read. */
const notifier = await startNotifications({
  view: () =>
    untracked(() => (focusedWindow()?.main === true && lifecycle() === "active" ? { inbox: route().page === "inbox", chats: openChats.chats } : undefined)),
  nameOf: (chat) =>
    untracked(() => (bots().find((bot) => chat === bot.chat || chat.startsWith(`${bot.chat}.`)) ?? projects().find((project) => project.chat === chat))?.name),
  open: (target) => {
    openTarget(target);
    showWindow();
  },
});

/** The one owner of the held inbox: whatever it accepts reaches the view, the sidebar's count, the menu bar and the notifications at once. */
const held = new HeldInbox((inbox, known) => {
  inboxView.set(inbox);
  waiting.set(inbox.items.length);
  menuBar.inboxRead(inbox);
  notifier?.inbox(inbox, known);
});

const menuBar = startMenuBar({
  client: () => client(),
  open: openTarget,
  readInbox: () =>
    held.read(() => {
      const now = client();
      return now === undefined ? undefined : readInbox(now);
    }),
  restartToUpdate,
});

/** A downloaded update waits for a restart: the sidebar's row and the menu bar's item are both set from here. */
const updateWaits = signal(false);

function offerRestart(): void {
  updateWaits.set(true);
  menuBar.setUpdateReady(true);
}

function restartToUpdate(): void {
  void updates.restart().catch((error: unknown) => console.log(`update: ${String(error)}`));
}

/** The app's own updates, from the server in use. */
const updates = startUpdates({
  server: () => {
    const state = server();
    return state?.state === "running" ? state.url : undefined;
  },
  ready: offerRestart,
});

/**
 * The inbox the app holds and the sidebar's count, read again after a change. The inbox page, when it is shown,
 * reads the inbox itself and tells the app (`onRead`), so this reads only for the other pages.
 */
const heldRead = new CoalescedRead(async () => {
  // The first run's page stands where the inbox page would read it.
  if (route().page === "inbox" && !setupShown()) return;
  const now = client();
  if (now === undefined) return;
  try {
    await held.read(() => readInbox(now));
  } catch {
    // A read that fails keeps what is shown.
  }
}, readClock);

// The order of the answers of the lists of the server in use: an answer is shown only when no newer one was, and
// never when it is of a server before (a new `connect` makes every read under way old).
const botAnswers = new Answers();
const projectAnswers = new Answers();

/** Ends the first run's page for the server in use, for good. */
function endSetup(): void {
  if (setupFor === undefined || untracked(setupDone) !== false) return;
  setupDone.set(true);
  void writeSetupDone(setupFor).catch(() => undefined);
}

/** A server with a bot or a project never shows the page again. */
function endSetupWhenUsed(): void {
  if (endsSetup({ bots: untracked(botCount), projects: untracked(projectCount) })) endSetup();
}

/** Whether nothing is in the way of the first run's page: nothing was made and it was not skipped. */
const firstRun = computed(() => setupDone() === false && botCount() === 0 && projectCount() === 0);

/** Where the server in use runs; with none, nowhere a Log in could. */
function placeOf(state: ServerState | undefined): ServerPlace {
  return state?.state === "running" ? serverPlace(state) : "elsewhere";
}

const setupAgentRows = computed((): readonly AgentRow[] | undefined => {
  const list = agents();
  const state = server();
  return list === undefined ? undefined : setupRows(agentRows(list, placeOf(state)));
});

/** Whether the first run's page stands in place of the empty inbox. */
const setupShown = computed(
  () => showsSetup({ done: setupDone(), bots: botCount(), projects: projectCount(), rows: setupAgentRows() }) && (inboxView()?.items.length ?? 0) === 0,
);

let loggingIn = false;

/** Opens the Terminal page on a new terminal running the agent's own login command. */
async function logIn(command: string): Promise<void> {
  const page = terminals();
  if (page === undefined || loggingIn) return;
  loggingIn = true;
  try {
    const started = await page.start({ command });
    loginTerminal.set(started?.id);
    // A refused start is said on the Terminal page.
    openPage({ page: "terminal" });
  } finally {
    loggingIn = false;
  }
}

async function readBots(): Promise<void> {
  const now = client();
  if (now === undefined) return;
  const ticket = botAnswers.ticket();
  const list = await now.listBots();
  if (!botAnswers.accept(ticket)) return;
  bots.set(list.bots);
  botCount.set(list.bots.length);
  endSetupWhenUsed();
}

async function readProjects(): Promise<void> {
  const now = client();
  if (now === undefined) return;
  const ticket = projectAnswers.ticket();
  const list = await now.listProjects();
  if (!projectAnswers.accept(ticket)) return;
  projects.set(list.projects);
  projectCount.set(list.projects.length);
  endSetupWhenUsed();
}

const projectsRead = new CoalescedRead(async () => {
  try {
    await readProjects();
  } catch {
    // A read that fails keeps what is shown.
  }
}, readClock);

const botsRead = new CoalescedRead(async () => {
  try {
    await readBots();
  } catch {
    // A read that fails keeps what is shown.
  }
}, readClock);

/** The topics of the bot whose page is open, as last read; another bot's page reads its own. */
const topicsRead = signal<{ readonly bot: string; readonly topics: readonly Topic[] } | undefined>(undefined);
const topicAnswers = new Answers();

/** The page the sidebar marks: a bot's settings are its page, and a chat opened from a page is that page's. */
function effectiveRoute(): Route {
  const now = route();
  if (now.page === "botsettings") return { page: "bot", bot: now.bot, name: now.name, chat: now.chat };
  let page = now.page === "chat" && now.from !== undefined ? originPage(now.from) : now;
  // A room page is marked as where it was opened from: the page Projects or its project.
  while (page.page === "room") page = originPage(page.from);
  return page;
}

/** The bot a route stands on: its own chat, a topic, All topics, a scheduled task of its, or a chat opened from one of those. */
function botOfRoute(now: Route): string | undefined {
  const at = now.page === "chat" && now.from !== undefined ? originPage(now.from) : now;
  if (at.page === "bot" || at.page === "topic" || at.page === "topics") return at.bot;
  return at.page === "scheduled" && at.project === undefined ? at.bot : undefined;
}

/** The bot whose topic or All topics page is open: they read its topics, open and closed. */
function openBot(): string | undefined {
  const now = route();
  return now.page === "topic" || now.page === "topics" ? now.bot : undefined;
}

async function readTopics(): Promise<void> {
  const now = client();
  const bot = openBot();
  if (now === undefined || bot === undefined) return;
  const ticket = topicAnswers.ticket();
  const list = await now.listTopics(bot);
  if (topicAnswers.accept(ticket)) topicsRead.set({ bot, topics: list.topics });
}

const topicsReader = new CoalescedRead(async () => {
  try {
    await readTopics();
  } catch {
    // A read that fails keeps what is shown; a server without topics shows none.
  }
}, readClock);

/** A bot's topics as last read; undefined before its first read. */
function topicsOf(bot: string): readonly Topic[] | undefined {
  const now = topicsRead();
  return now?.bot === bot ? now.topics : undefined;
}


// The tasks the chips of a chat show follow the server while a chat shows any: the ones a change names are read again.
const heldTasksChanged = new Set<string>();
const heldTasksRead = new CoalescedRead(async () => {
  const now = client();
  const ids = [...heldTasksChanged];
  heldTasksChanged.clear();
  if (now === undefined) return;
  await Promise.all(ids.map((id) => now.readTask(id).catch(() => undefined)));
}, readClock);

changes.subscribe((change) => {
  if (change.reconnected) forgetEnded();
  if (openChats.count > 0) {
    for (const id of changedHeld(change)) heldTasksChanged.add(id);
    if (heldTasksChanged.size > 0) heldTasksRead.request();
  }
  if (touchesInbox(change)) heldRead.request();
  if (touchesUsage(change)) void menuBar.usageMoved();
  if (change.reconnected || change.events.some((event) => event.type === "bot")) botsRead.request();
  if (change.reconnected || change.events.some((event) => event.type === "topics" && event.bot === openBot())) topicsReader.request();
  if (touchesProjects(change)) projectsRead.request();
});
changes.onLive = (live) => menuBar.setLive(live);

/** Where a link in a message leads: a project or a bot that is there, and a page this computer's app has. */
function targetOfPage(page: AppPage): PageTarget | undefined {
  if (page.page === "project") {
    const found = projects().find((item) => item.id === page.project);
    return found === undefined ? undefined : { page: "project", project: found.id, name: found.name ?? found.id, chat: found.chat };
  }
  if (page.page === "bot") {
    const found = bots().find((item) => item.id === page.bot);
    return found === undefined ? undefined : { page: "bot", bot: found.id, name: found.name, chat: found.chat };
  }
  if (page.page === "settings" && page.section !== undefined && sectionPresence(page.section, serverSections(), { notifications: notificationsListed, appIcon: appIconListed, editor: editorListed }) === "absent") return undefined;
  return page;
}

knowPages(targetOfPage);

/** The way back of a page that a link in a message opened; a chat has its own, from its `from`. */
function backOf(now: Route, go: (route: Route) => void): Back | undefined {
  if (now.page !== "inbox" && now.page !== "project" && now.page !== "bot" && now.page !== "wiki" && now.page !== "settings" && now.page !== "room") return undefined;
  const from = now.from;
  return from === undefined ? undefined : { label: originLabel(from), onPress: () => go(originRoute(from)) };
}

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
  if (origin.page === "projects") return WORDS.projects;
  if (origin.page === "task") return origin.title;
  return origin.name;
}

/** The route that goes back to an origin; a review returned to the task it came from. */
function originRoute(origin: ChatOrigin): Route {
  if (origin.page === "task") {
    return { page: "chat", chat: origin.chat, ...(origin.from === undefined ? {} : { from: origin.from }) };
  }
  return origin;
}

/** The page an origin belongs to, following review-to-task links back to it. */
function originPage(origin: ChatOrigin): Route {
  let page = origin;
  while (page.page === "task") {
    if (page.from === undefined) return { page: "chat", chat: page.chat };
    page = page.from;
  }
  return page;
}

function isConnected(): boolean {
  const state = server();
  return state?.state === "running" && network().online && !streamReconnecting();
}

/** The address of the server the held inbox is of. */
let heldFor: string | undefined;

/** Stops following the change stream of the server before this one. */
let stopChanges: (() => void) | undefined;

async function connect(start: () => Promise<ServerState | undefined>): Promise<void> {
  let state: ServerState | undefined;
  try {
    state = await start();
  } catch (error) {
    keepRunning.connected(false);
    throw error;
  }
  // The person chose again meanwhile: the newer choice is the one shown.
  if (state === undefined) return;
  const now = session.client();
  terminals()?.dispose();
  terminals.set(now === undefined ? undefined : new Terminals(now, () => terminalsVersion.update((count) => count + 1)));
  client.set(now === undefined ? undefined : heldClient(now));
  server.set(state);
  keepRunning.connected(state.state === "running");
  void updates.connected();
  stopChanges?.();
  stopChanges = undefined;
  menuBar.setLive(false);
  // Another server: what the app held of the one before goes at once, and no answer of its reads is taken. The same
  // server again keeps what is held.
  const url = state.state === "running" ? state.url : undefined;
  const sameServer = url !== undefined && url === heldFor;
  if (sameServer) held.restart();
  else held.reset();
  heldFor = url;
  // No answer of a list read for the server before is shown, and its names go with it.
  botAnswers.clear();
  projectAnswers.clear();
  topicAnswers.clear();
  // Nothing the list of commands showed or asked stays for another server.
  commandsOpen.set(false);
  wikiAsk.set(undefined);
  if (!sameServer) {
    wikiThere.set(false);
    bots.set([]);
    projects.set([]);
    topicsRead.set(undefined);
    botCount.set(undefined);
    projectCount.set(undefined);
    setupDone.set(undefined);
    setupFor = undefined;
    dropFirstBot();
    agents.set(undefined);
    forgetSections();
    loginTerminal.set(undefined);
    forgetTasks();
  }
  untracked(agentList)?.drop();
  if (now === undefined) agentList.set(undefined);
  else {
    const learn = sectionLearner();
    const list = new AgentList(now, (read) => {
      agents.set(read);
      followFirstBot(untracked(setupAgentRows) ?? []);
      learn("agents", read.agents.some((agent) => agent.state !== undefined));
    });
    list.missing = () => learn("agents", false);
    agentList.set(list);
  }
  if (state.state !== "running" || now === undefined) return;
  stopChanges = changes.follow(now);
  const key = setupServer(state);
  setupFor = key;
  void readSetupDone(key).then((done) => {
    // Another server since, or a page ended here meanwhile: that stands.
    if (setupFor !== key || untracked(setupDone) === true) return;
    setupDone.set(done);
    endSetupWhenUsed();
  });
  readProjects().catch(() => undefined);
  readBots().catch(() => undefined);
  // The menu bar's first read is the inbox's first read: it goes through the held inbox and shows everywhere.
  await menuBar.refresh();
}

/** A question of an opened chat was answered or ended: the held inbox, the count and the menu bar lose it at once. */
function questionClosed(chat: string, question: string): void {
  held.without(questionItemKey(chat, question));
}

/** Opens the inbox's login link: only one the server lists now, and only https. */
function openLogin(): void {
  void openInboxLink(
    LOGIN_ITEM,
    () => client()?.readInbox(),
    (url) => void openUrl(url),
  );
}

/** The dot of the connection: hollow while there is none. */
function ConnectionDot(props: { readonly on: () => boolean }) {
  return <View testID="conn-dot" class={props.on() ? "size-[7px] rounded-full bg-ok" : "size-[7px] rounded-full border-[1.5px] border-weak"} />;
}

/** Pairing (the Pair board): a pasted link, or an address and a token; or this computer's server. */
function ServerPage(props: { readonly alone?: boolean }) {
  const link = signal("");
  const address = signal("");
  const token_ = signal("");
  // The one Pair button, and Return in any field: the link when it has text, else the address and the token.
  const input = (): PairInput | undefined => pairInputOf({ link: link(), address: address(), token: token_() });
  const pair = (): void => {
    const now = input();
    if (now !== undefined) void connect(() => session.pair(now));
  };
  const problem = (): string | undefined => problemOf(server());
  return (
    <View testID="server-page" class="flex-1">
      {/* The one sheet; with no sidebar beside it (not paired yet) it is 8 from the window's left edge too. */}
      <View testID="sheet" class={`${FRAME.sheet} items-center justify-center ${props.alone === true ? "ml-2" : ""}`}>
        <View testID="pair" class="w-[360px] gap-[calc(var(--u)*20)]">
          <View>
            <View class="ml-[calc(var(--u)*-4)]">
              <Mark />
            </View>
            <View class="mt-[calc(var(--u)*16)]">
              <Title text="operad" />
            </View>
            <Text testID="pair-line" class="mt-[calc(var(--u)*6)] text-(length:--fs-ui-15) leading-6 text-mid">
              {() =>
                WORDS.pairLine.split("`").map((part, at) => (at % 2 === 1 ? <Text style={codeStyle()} class="font-mono text-(length:--fs-code-13) text-ink">{part}</Text> : part))
              }
            </Text>
          </View>
          <FormField label={WORDS.pairingLink} testID="link" value={link} onChange={(value) => link.set(value)} onSubmit={pair} placeholder="operad://pair?url=…" />
          <View class="h-1" />
          <FormField label={WORDS.address} testID="address" value={address} onChange={(value) => address.set(value)} onSubmit={pair} />
          <FormField label={WORDS.token} testID="token" value={token_} onChange={(value) => token_.set(value)} onSubmit={pair} problem={problem() !== undefined} />
          {() => {
            const line = problem();
            return line === undefined ? null : <Problem text={line} />;
          }}
          <View class="flex-row justify-between">
            <Button label={WORDS.thisComputer} testID="this-computer" kind="fill" onPress={() => void connect(() => session.useLocal())} />
            {() => <Button label={WORDS.pair} testID="pair-button" kind="pri" disabled={input() === undefined} onPress={pair} />}
          </View>
        </View>
      </View>
    </View>
  );
}

function sameOrigin(a: ChatOrigin | undefined, b: ChatOrigin | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a.page === "task" || b.page === "task") {
    if (a.page !== "task" || b.page !== "task") return false;
    return a.chat === b.chat && a.title === b.title && sameOrigin(a.from, b.from);
  }
  return sameRoute(a, b);
}

function sameRoute(a: Route, b: Route): boolean {
  if (a.page !== b.page) return false;
  if ((a.page === "project" && b.page === "project") || (a.page === "room" && b.page === "room")) return a.project === b.project;
  if (a.page === "bot" && b.page === "bot") return a.bot === b.bot;
  if (a.page === "botsettings" && b.page === "botsettings") return a.bot === b.bot;
  if (a.page === "topic" && b.page === "topic") return a.chat === b.chat && a.rename === b.rename;
  if (a.page === "topics" && b.page === "topics") return a.bot === b.bot;
  if (a.page === "tasks" && b.page === "tasks") return a.project === b.project && a.bot === b.bot;
  if (a.page === "scheduled" && b.page === "scheduled") return a.task === b.task;
  if (a.page === "chat" && b.page === "chat") return a.chat === b.chat && sameOrigin(a.from, b.from) && a.risk === b.risk;
  return true;
}

/** Navigate to a top-level page; clicking the current page returns to its start (closing any open task or narrow sheet). */
function openPage(target: Route): void {
  streamReconnecting.set(false);
  // Rename from a menu opens the title's field also on the topic that is already open.
  // A page a link opened, chosen in the sidebar, is that page without the way back.
  const linked = backOf(route(), openPage) !== undefined;
  if (!linked && sameRoute(route(), target) && !(target.page === "topic" && target.rename === true)) {
    pageReset.update((count) => count + 1);
    return;
  }
  route.set(target);
}

/** The plus of the Bots group: the New bot page on the sheet, with the page the person is on to go back to. */
function openNewBot(): void {
  const here = route();
  openPage({ page: "botnew", back: here.page === "botnew" ? here.back : here });
}

/** The first run's bot is made: its chat opens, unless the person went elsewhere while it was made. */
function openFirstBot(bot: Bot): void {
  void readBots().catch(() => undefined);
  if (untracked(route).page === "inbox") openPage({ page: "bot", bot: bot.id, name: bot.name, chat: bot.chat });
}

/** Shift+Command+P and Control+Shift+P: the list comes, or goes. It does not come over a dialog that waits for an answer. */
function toggleCommands(): void {
  if (untracked(commandsOpen)) commandsOpen.set(false);
  else if (!isAsking() && untracked(keepRunningState) === "closed") commandsOpen.set(true);
}

function openWikiAsk(ask: WikiAsk): void {
  if (untracked(route).page !== "wiki") openPage({ page: "wiki" });
  wikiAsk.set(ask);
}

/** A row of the list of commands leads where the sidebar and the links lead. */
function goCommand(target: CommandTarget): void {
  commandsOpen.set(false);
  if (target.kind === "page") openPage({ page: target.page });
  else if (target.kind === "new-bot") openNewBot();
  else if (target.kind === "find-note") openWikiAsk({ kind: "find" });
  else if (target.kind === "project") openPage({ page: "project", project: target.project, name: target.name });
  else if (target.kind === "bot") openPage({ page: "bot", bot: target.bot, name: target.name, chat: target.chat });
  else if (target.kind === "topic") openPage({ page: "topic", bot: target.bot, name: target.name, chat: target.chat });
  // As from Tasks: its Back leads there.
  else if (target.kind === "task") openPage({ page: "chat", chat: target.chat, from: { page: "tasks" } });
}

/** The sidebar on the glass ground: the pages, the projects, the bots, a waiting update, Settings and the server connection dot. */
function Sidebar() {
  const at = (page: Route["page"], id?: string): boolean => {
    const now = effectiveRoute();
    if (page === "bot" && id !== undefined) return botOfRoute(now) === id;
    // One scheduled task is a page of the Tasks, unless it is a bot's.
    // One of a project's is that project's page.
    if (page === "tasks" && now.page === "scheduled") return botOfRoute(now) === undefined && now.project === undefined;
    if (page === "project" && now.page === "scheduled") return botOfRoute(now) === undefined && now.project === id;
    if (now.page !== page) return false;
    return id === undefined || (now.page === "project" && now.project === id);
  };
  const waits = computed(() => waitingBots(inboxView()));
  return (
    <View
      testID="sidebar"
      class={`shrink-0 pb-3 ${FRAME.sidebarWidth(isSidebarClosed())} ${isSidebarClosed() ? "items-center" : "pr-1.5 pl-3"}`}
    >
      {() => {
        const rail = isSidebarClosed();
        const toggleButton = (
          <BaseButton
            testID="sidebar-toggle"
            accessibilityLabel={sidebarToggleLabel(rail)}
            onPress={onToggleSidebar}
            style={FILL} class="size-(--size-control) shrink-0 items-center justify-center rounded-full hover:bg-hov focus-visible:ring-2 focus-visible:ring-now"
          >
            <Icon name="side" color={token("weak")} />
          </BaseButton>
        );
        return (
          <View class={`w-full flex-1 ${rail ? "items-center gap-[3px]" : "gap-px"}`}>
            {rail ? (
              <View class="h-[52px]" style={{ height: TITLE_BAR_HEIGHT }} />
            ) : (
              <View class="h-[52px] flex-row items-center pl-1.5" style={{ height: TITLE_BAR_HEIGHT }}>
                <View class="flex-1" />
                {toggleButton}
              </View>
            )}
            {rail ? toggleButton : null}
            {rail ? <View class="h-1.5" /> : null}
            <SidebarItem label={WORDS.inbox} testID="nav:inbox" icon="inbox" rail={rail} on={at("inbox")} count={waiting()} onPress={() => openPage({ page: "inbox" })} />
            <SidebarItem label={WORDS.tasks} testID="nav:tasks" icon="tasks" rail={rail} on={at("tasks")} onPress={() => openPage({ page: "tasks" })} />
            <SidebarItem label={WORDS.terminal} testID="nav:terminal" icon="term" rail={rail} on={at("terminal")} onPress={() => openPage({ page: "terminal" })} />
            <SidebarItem label={WORDS.wiki} testID="nav:wiki" icon="book" rail={rail} on={at("wiki")} onPress={() => openPage({ page: "wiki" })} />
            {rail ? <View class="h-4" /> : null}
            {/* The groups are what scrolls: the pages above and Settings and the server below stay in view, and each item brings its piece of the branch line along. */}
            <Scroll testID="sidebar-scroll" class="min-h-0 w-full flex-1" contentClass={`w-full ${rail ? "items-center gap-[3px]" : "gap-px"}`}>
            {GROUP_ORDER.map((group) => {
              const bot = group === "bots";
              const items = (): readonly GroupItem[] =>
                bot
                  ? bots().map((one) => ({
                      testID: `nav:bot:${one.id}`,
                      label: one.name,
                      on: at("bot", one.id),
                      dot: waits().has(one.id),
                      picture: () => botPicture(one.id, "head"),
                      onPress: () => openPage({ page: "bot", bot: one.id, name: one.name, chat: one.chat }),
                    }))
                  : projects().map((project) => {
                      const label = project.name ?? project.id;
                      return {
                        testID: `nav:project:${project.id}`,
                        label,
                        on: at("project", project.id),
                        onPress: () => openPage({ page: "project", project: project.id, name: label }),
                      };
                    });
              // The 72px sidebar has no groups, no lines and no closing: every item is shown, as an icon or the project's initial.
              if (rail) {
                const rows = items().map((item) => (
                  <SidebarItem
                    label={item.label}
                    testID={item.testID}
                    icon={bot ? "bot" : "stack"}
                    rail
                    {...(bot ? {} : { initial: projectInitial(item.label) })}
                    {...(item.picture === undefined ? {} : { picture: item.picture })}
                    on={item.on}
                    dot={item.dot === true}
                    onPress={item.onPress}
                  />
                ));
                // The plus has its place in the 72px sidebar too: the first of the bots, there with none.
                return bot
                  ? [<SidebarItem label={WORDS.newBot} testID="new-bot" icon="plus" rail lit on={at("botnew")} onPress={openNewBot} />, ...rows]
                  : rows;
              }
              return (
                <SidebarGroup
                  group={group}
                  label={bot ? WORDS.bots : WORDS.projects}
                  icon={bot ? "bot" : "stack"}
                  open={() => groups().open[group]}
                  onToggle={() => onToggleGroup(group)}
                  items={items}
                  {...(bot
                    ? { add: { testID: "new-bot", label: WORDS.newBot, onPress: openNewBot } }
                    : { page: () => (pixelRooms() ? { on: at("projects"), onPress: () => openPage({ page: "projects" }) } : undefined) })}
                />
              );
            })}
            </Scroll>
            {() =>
              updateWaits() ? (
                <UpdateRow label={WORDS.restartToUpdate} testID="nav:update" rail={rail} hint onPress={restartToUpdate} />
              ) : null
            }
            {() => {
              const line = themeProblem();
              return line === undefined || rail ? null : (
                <View testID="theme-problem" class="px-[calc(var(--u)*10)] pb-[calc(var(--u)*8)]">
                  <Text class="text-xs text-err">{line}</Text>
                </View>
              );
            }}
            <SidebarItem label={WORDS.settings} testID="nav:settings" icon="gear" rail={rail} on={at("settings")} onPress={() => openPage({ page: "settings" })} />
            <BaseButton
              testID="nav:server"
              accessibilityLabel={isConnected() ? WORDS.server : WORDS.reconnecting}
              onPress={() => openPage({ page: "server" })}
              style={FILL}
              class={
                rail
                  ? "h-[34px] w-10 items-center justify-center rounded-(--radius-8) hover:bg-hov focus-visible:ring-2 focus-visible:ring-now"
                  : "h-(--size-control) flex-row items-center gap-[calc(var(--u)*10)] rounded-(--radius-8) px-[calc(var(--u)*10)] hover:bg-hov focus-visible:ring-2 focus-visible:ring-now"
              }
            >
              <View class="w-4 items-center">
                <ConnectionDot on={isConnected} />
              </View>
              {rail ? null : (
                <Text testID="conn-label" class="flex-1 text-(length:--fs-ui-13) text-weak line-clamp-1">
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
      }}
    </View>
  );
}

/** A bot's name from the present list of bots; the route's own is the one it was opened with. A change of the list moves the page only when the name is another. */
function presentName(id: string, opened: string): string {
  return computed(() => bots().find((bot) => bot.id === id)?.name ?? opened)();
}

/** The id of a bot's own chat, from the present list of bots. */
function botChatOf(id: string): string {
  return bots().find((bot) => bot.id === id)?.chat ?? `bot-${id}`;
}

/** The bots a project's page can ask; undefined until this server's list is read. */
function askedBots(): readonly Bot[] | undefined {
  return botCount() === undefined ? undefined : bots();
}

function Page(props: { readonly client: OperadClient }) {
  // The topics for a topic's page and All topics: read when another bot's opens, and again on each change of them.
  effect(() => {
    const bot = openBot();
    if (bot === undefined) return;
    untracked(() => topicsReader.request());
  });
  // The agents are read and watched only while the first run's page can be seen: the server asks them again then.
  effect(() => {
    const list = agentList();
    if (list === undefined || !firstRun() || route().page !== "inbox" || lifecycle() === "background") return undefined;
    return untracked(() => list.follow());
  });
  // The pages with rooms are there only while the switch is on: without it, the rooms of all projects lead to the
  // Inbox and a project's room to the project's page.
  effect(() => {
    const now = route();
    if (pixelRooms()) return;
    if (now.page === "projects") untracked(() => route.set({ page: "inbox" }));
    if (now.page === "room") untracked(() => route.set({ page: "project", project: now.project, name: now.name }));
  });
  // The route whose rename was ended: a later draw of the same page does not open the field again.
  const go = (next: Route): void => {
    if (next.page !== "chat") streamReconnecting.set(false);
    // The Tasks of a project are that project's page, however the way there names them.
    if (next.page === "tasks" && next.project !== undefined && next.bot === undefined) {
      route.set({ page: "project", project: next.project, name: ownerName({ type: "project", id: next.project }) });
      return;
    }
    // Between a project's page and its room page, a press that leads to the one just left goes back to it, so that
    // the ways back do not pile up.
    if ((next.page === "room" || next.page === "project") && (next.from?.page === "room" || next.from?.page === "project")) {
      const before = next.from.from;
      if (before !== undefined && before.page === next.page && before.project === next.project) {
        route.set(originRoute(before));
        return;
      }
    }
    // A topic's message field names its own chat; a bot's settings go back to the bot's.
    route.set(next.page === "botsettings" ? { ...next, chat: botChatOf(next.bot) } : next);
  };
  // The bot's sheet is made once for a bot, so its column stays while what is beside it changes.
  const shown = computed(() => botOfRoute(route()));
  const common = {
    client: props.client,
    go,
    ownerName,
    inbox: () => inboxView(),
    reset: pageReset,
    sidebarClosed: isSidebarClosed,
    saveListWidth: (width: number) => void writeListWidth(width),
    onConnectionChange: (state: FollowState) => streamReconnecting.set(state === "reconnecting"),
    onQuestionClosed: questionClosed,
  };
  const botSheet = (bot: string): JSX.Element => {
    const opened = untracked(route);
    const given = "name" in opened ? opened.name : bot;
    return (
      <BotShell
        {...common}
        bot={bot}
        name={() => presentName(bot, given)}
        botChat={() => botChatOf(bot)}
        route={route}
        ofThisBot={(next) => botOfRoute(next) === bot}
        backOf={(now) => backOf(now, go)}
        topics={() => topicsOf(bot)}
        reloadTopics={() => topicsReader.request()}
        reset={pageReset}
        chatProps={(now) => ({
          ownerName,
          onConnectionChange: common.onConnectionChange,
          onQuestionClosed: questionClosed,
          isAsking: (task) => taskIsAsking(task, { inbox: inboxView() }),
          reset: pageReset,
          ...(now.from === undefined ? {} : { origin: now.from, backLabel: originLabel(now.from), onBack: () => go(originRoute(now.from ?? { page: "inbox" })) }),
          ...(now.risk === undefined ? {} : { initialRisk: now.risk }),
        })}
      />
    );
  };
  return (
    <View class="flex-1 flex-row">
      {() => {
        const bot = shown();
        if (bot !== undefined) return untracked(() => botSheet(bot));
        return <View class="flex-1 flex-row">{() => other()}</View>;
      }}
    </View>
  );

  function other(): JSX.Element {
        const now = route();
        if (botOfRoute(now) !== undefined) return <View />;
        const back = backOf(now, go);
        const linkBack = back === undefined ? {} : { back };
        if (now.page === "inbox" && setupShown()) {
          return (
            <SetupPage
              rows={() => setupAgentRows() ?? []}
              git={() => {
                const list = agents();
                return list === undefined ? undefined : missingGit(list);
              }}
              onLogIn={(command) => void logIn(command)}
              onSkip={endSetup}
              onNewBot={openNewBot}
              firstBot={(agent) => firstBot(props.client, agent, openFirstBot)}
            />
          );
        }
        if (now.page === "inbox") {
          return (
            <InboxPage
              {...common}
              {...linkBack}
              onRead={(inbox) => held.give(inbox)}
              tickets={held}
              openLogin={openLogin}
            />
          );
        }
        if (now.page === "project") return <TasksPage {...common} {...linkBack} pixelRooms={() => pixelRooms()} {...(now.from === undefined ? {} : { backTo: now.from })} project={now.project} bots={askedBots} onNewBot={openNewBot} />;
        if (now.page === "room") {
          const opened = now;
          return (
            <RoomPage
              client={props.client}
              go={go}
              project={opened.project}
              name={() => projects().find((one) => one.id === opened.project)?.name ?? opened.name}
              from={opened.from}
              back={back}
              inbox={() => inboxView()}
            />
          );
        }
        if (now.page === "projects") {
          return (
            <RoomsPage
              client={props.client}
              go={go}
              projects={() => (projectCount() === undefined ? undefined : projects())}
              inbox={() => inboxView()}
              reset={pageReset}
            />
          );
        }
        if (now.page === "tasks" || now.page === "bots") {
          const scope: { readonly project?: string; readonly bot?: string } = now.page === "tasks" ? now : {};
          return (
            <TasksPage {...common} pixelRooms={() => pixelRooms()} {...(scope.project === undefined ? {} : { project: scope.project })} {...(scope.bot === undefined ? {} : { bot: scope.bot })} />
          );
        }
        if (now.page === "scheduled") {
          return <ScheduledTaskPage client={props.client} id={now.task} scope={{ project: now.project, bot: now.bot }} go={go} />;
        }
        if (now.page === "chat") {
          const origin = now.from;
          const onBack = origin === undefined ? undefined : () => go(originRoute(origin));
          return (
            <Sheet>
              <ChatPage
                client={props.client}
                chat={now.chat}
                go={go}
                ownerName={ownerName}
                onConnectionChange={(state) => streamReconnecting.set(state === "reconnecting")}
                onQuestionClosed={questionClosed}
                isAsking={(task) => taskIsAsking(task, { inbox: inboxView() })}
                reset={pageReset}
                {...(origin === undefined ? {} : { origin, backLabel: originLabel(origin) })}
                {...(onBack === undefined ? {} : { onBack })}
                {...(now.risk === undefined ? {} : { initialRisk: now.risk })}
              />
            </Sheet>
          );
        }
        if (now.page === "botnew") {
          const back = now.back;
          return (
            <NewBotPage
              client={props.client}
              back={() => go(back)}
              created={(bot) => {
                void readBots().catch(() => undefined);
                const page = { page: "bot", bot: bot.id, name: bot.name, chat: bot.chat } as const;
                go(page);
              }}
            />
          );
        }
        if (now.page === "botsettings") {
          const bot = now;
          return (
            <BotSettingsPage
              client={{
                readBot: (id) => props.client.readBot(id),
                readBotOptions: () => props.client.readBotOptions(),
                deleteBot: (id) => props.client.deleteBot(id),
                startReview: (id) => props.client.startReview(id),
                startDreaming: (id) => props.client.startDreaming(id),
                changeBot: async (id, body) => {
                  const changed = await props.client.changeBot(id, body);
                  void readBots().catch(() => undefined);
                  return changed;
                },
              }}
              bot={{ id: bot.bot, name: presentName(bot.bot, bot.name) }}
              {...(bot.section === undefined ? {} : { section: bot.section })}
              back={() => {
                const page = { page: "bot", bot: bot.bot, name: bots().find((one) => one.id === bot.bot)?.name ?? bot.name, chat: bot.chat } as const;
                go(page);
              }}
              removed={() => {
                void readBots().catch(() => undefined);
                go({ page: "inbox" });
              }}
            />
          );
        }
        if (now.page === "wiki") {
          return (
            <WikiPage
              {...linkBack}
              client={props.client}
              reset={pageReset}
              sidebarClosed={isSidebarClosed}
              saveListWidth={common.saveListWidth}
              ask={wikiAsk}
              onAsked={() => wikiAsk.set(undefined)}
              covered={commandsOpen}
            />
          );
        }
        if (now.page === "settings") return (
          <SettingsPage
            {...linkBack}
            client={props.client}
            computer={() => computerOf(server())}
            connected={isConnected}
            place={() => placeOf(server())}
            onLogIn={(command) => void logIn(command)}
            reset={pageReset}
            {...(now.section === undefined ? {} : { section: now.section })}
          />
        );
        const page = terminals();
        if (now.page === "terminal" && page !== undefined) {
          return (
            <Sheet>
              <TerminalPage terminals={() => page} version={terminalsVersion} client={props.client} open={untracked(loginTerminal)} />
            </Sheet>
          );
        }
        return <ServerPage />;
  }
}


/** Whether a yes to the question about this computer's server still waits for what came of it. */
const starting = computed(() => keepRunningState() === "busy");

function Main() {
  void loadTheme();
  void loadLanguage();
  void loadFonts();
  void loadAppIcon();
  void loadBotAvatar();
  void loadPixelRooms();
  applyTheme();
  void loadSidebar();
  void loadGroups();
  void loadListWidth();
  void prepareBundledServer();
  void connect(async () => session.start(await mayAsk()));
  // The keys that take a chat back take back a page a link opened too.
  effect(() => {
    const back = backOf(route(), (next) => route.set(next));
    if (back === undefined) return undefined;
    const unbindEsc = keymap.bind("escape", back.onPress);
    const unbindCmdBracket = keymap.bind("mod+[", back.onPress);
    return () => {
      unbindEsc();
      unbindCmdBracket();
    };
  });
  // Before the page's own keys and the terminal's: a shell does not get this combination.
  keymap.bind({ "cmd+shift+p": toggleCommands, "ctrl+shift+p": toggleCommands }, { when: "always" });
  const commands = popupPresence(commandsOpen);
  // After a yes the dialog stays until it is decided what stands where the inbox would.
  effect(() => {
    if (!starting() || server()?.state !== "running") return;
    if (setupKnown({ done: setupDone(), bots: botCount(), projects: projectCount(), rows: setupAgentRows() })) untracked(() => keepRunning.pageKnown());
  });
  return (
    <View
      testID="root"
      macos={{ backdrop: windowLook().backdrop }}
      style={windowLook().style}
      class={`flex-1 flex-row ${windowLook().groundClass} font-sans text-(length:--fs-ui-13) leading-[18px] text-ink`}
    >
      <KeepRunningQuestion />
      {() => {
        const state = server();
        const now = client();
        if (state === undefined) return <View class="flex-1" />;
        if (state.state !== "running" || now === undefined) {
          // After a yes the pairing page is not shown while the server starts: only the empty sheet behind the dialog.
          if (starting()) {
            return (
              <View class="flex-1">
                <View testID="sheet" class={`${FRAME.sheet} ml-2`} />
              </View>
            );
          }
          return <ServerPage alone />;
        }
        return (
          <View class="flex-1 flex-row">
            <Sidebar />
            <Page client={now} />
          </View>
        );
      }}
      {() =>
        commands.present() ? (
          <CommandsPanel
            client={client()}
            presence={commands}
            connected={isConnected}
            pages={() => server()?.state === "running" && client() !== undefined}
            wiki={wikiThere}
            onWiki={(from, there) => {
              if (untracked(client) === from) wikiThere.set(there);
            }}
            projects={projects}
            bots={bots}
            asking={(task) => taskIsAsking(task, { inbox: inboxView() })}
            onClose={() => commandsOpen.set(false)}
            onGo={goCommand}
            onNote={(path) => {
              commandsOpen.set(false);
              openWikiAsk({ kind: "note", path });
            }}
          />
        ) : null
      }
    </View>
  );
}

// The sidebar's transparency is read before the window opens, so its first draw is the chosen look.
await loadTransparency();

// On a Mac a closed window is only hidden: the app goes on in the menu bar, and a notification brings the window back.
const closing = platform.os === "macos" ? { closeOnPress: false, onClosePress: closeWindow } : {};

mount(() => (
  <Window id="main" title="operad" {...closing} titleBar={windowTitleBar(platform.os, isSidebarClosed())} backdrop={windowLook().windowBackdrop} transparent={windowLook().transparent}>
    {Main}
  </Window>
));
