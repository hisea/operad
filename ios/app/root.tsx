// The operad iPhone app on Native Shell: its root (App.tsx mounts it). Steps 1 to 3: the app, pairing, the
// Inbox, a task's page, Tasks, Projects, Bots and Settings. The pages know a connection (a client and a state, ./connection.ts),
// not how bytes travel (./ports.ts). Not paired: Pair. Paired: the five tabs
// on the system's tab bar; the pages of Tasks, Projects, Bots and Settings are step 3's.
import { computed, effect, lifecycle, network, signal, untracked, View, type Signal } from "nsh";
import type { JSX } from "nsh/types";
import type { Bot } from "../../desktop/src/api/operad-api";
import { TabBar, Icon as TabIcon } from "nsh/mobile";
import { iconSvg } from "../../desktop/src/logic/icons";
import { PHONE_TABS, tabBadge, tabTitle, type PhoneTab } from "../../desktop/src/logic/phonetabs";
import { Connection } from "./connection";
import { InboxPage, type Opened } from "./inbox";
import { BotsPage, ProjectsPage } from "./lists";
import { ProjectPage } from "./project";
import { BotNewPage } from "./botnew";
import { BotSettingsPage } from "./botsettings";
import { SettingsPage } from "./settings";
import { TasksPage } from "./tasks";
import { followSystemLanguage, loadLanguage } from "./language";
import { loadNode, observeNode, tailnetManager } from "./node";
import { isTailnetUrl } from "../../desktop/src/logic/tailnet";
import { PairPage } from "./pair";
import { BotPage } from "./botpage";
import { ClosedTopicsPage } from "./topics";
import { clearSavedPairing, sessionPorts } from "./ports";
import { ScheduledPage } from "./scheduled";
import { TaskPage } from "./task";
import { applyTheme, loadTheme } from "./theme";
import { applyScale, loadScale } from "./textscale";
import { WikiPage } from "./wiki";
import { knowPages } from "../../desktop/app/pagebook";
import { phoneTarget } from "./pagelinks";

const connection = new Connection({
  ...sessionPorts,
  forget: clearSavedPairing,
  node: {
    through: isTailnetUrl,
    running: () => tailnetManager.isRunning,
    onChange: (listener) => tailnetManager.subscribe(listener),
    stopForUnpair: () => void tailnetManager.stopForUnpair(),
    startForPairing: () => {
      if (tailnetManager.isEnabled) void tailnetManager.setEnabled(true);
    },
  },
});

knowPages((page) => phoneTarget(page, connection));

/** The system's tab bar: the Inbox's tab carries a dot while something waits. */
function Tabs(props: { readonly tab: Signal<PhoneTab>; readonly onChoose: (tab: PhoneTab) => void }) {
  const { tab } = props;
  return (
    <TabBar
      testID="tabs"
      selectedIndex={PHONE_TABS.findIndex((entry) => entry.tab === tab())}
      items={PHONE_TABS.map((entry) => {
        const badge = tabBadge(entry.tab, connection.inbox().items.length);
        // The bar draws the icon as a template and tints it, so this colour is never seen.
        return { title: tabTitle(entry.tab), icon: <TabIcon svg={iconSvg(entry.icon, "#000000")} />, ...(badge === undefined ? {} : { badge }) };
      })}
      onChange={({ index }) => {
        const chosen = PHONE_TABS[index];
        if (chosen !== undefined) props.onChoose(chosen.tab);
      }}
    />
  );
}

// The tab and the pages opened over the tabs belong to the shell: when the connection is unpaired (a 401 while a
// page is open, or Unpair) the shell goes and the next pairing opens on the Inbox. A page opened from a list goes
// above what was open; the way back takes it off. The tabs' pages are made when first shown and kept, so each
// comes back as it was left.
function Shell(props: { readonly onChoose?: ((choose: (tab: PhoneTab) => void) => void) | undefined }) {
  const tab = signal<PhoneTab>("inbox");
  const visited = signal<ReadonlySet<PhoneTab>>(new Set<PhoneTab>(["inbox"]));
  /**
   * The pages opened over the tabs, the last one in view. Each page stays made while another is above it, so the way back
   * returns to it as it was left (a task at the step that was shown, its chat where it was read).
   */
  const stack = signal<readonly { readonly id: number; readonly opened: Opened; readonly tabs: Signal<boolean> }[]>([]);
  let made = 0;
  // A bot's list and its closed topics keep the tab bar (boards PhoneBotList, BotTopicsClosed), and so do the wiki's first page and
  // its folders (Wiki, WikiFolder, WikiSearch); a bot's page says which it is.
  const listed = (opened: Opened): boolean => opened.closedTopics === true || opened.wiki?.at === "home" || opened.wiki?.at === "folder";
  const entry = (opened: Opened) => ({ id: (made += 1), opened, tabs: signal(listed(opened)) });
  const top = computed(() => stack().at(-1));
  const covered = computed(() => top() !== undefined);
  const tabsShown = computed(() => top()?.tabs() ?? true);
  const push = (next: Opened): void => stack.update((now) => [...now, entry(next)]);
  const replace = (next: Opened): void => stack.update((now) => [...now.slice(0, -1), entry(next)]);
  const back = (): void => stack.update((now) => now.slice(0, -1));
  const choose = (next: PhoneTab): void => {
    // A tab chosen under a list of topics leaves it for the tab's own page.
    if (untracked(covered) && untracked(tabsShown)) stack.set([]);
    visited.update((now) => (now.has(next) ? now : new Set([...now, next])));
    tab.set(next);
  };
  props.onChoose?.(choose);
  /** A tab's page: made when the tab is first chosen, in view only while it is the tab and nothing is open over it. */
  const page = (id: Exclude<PhoneTab, "inbox">, make: () => JSX.Element): JSX.Element => {
    const made = computed(() => visited().has(id));
    return (
      <View class={!covered() && tab() === id ? "flex-1" : "hidden"}>
        {() => (made() ? untracked(make) : null)}
      </View>
    );
  };
  return (
    <View testID="shell" class="flex-1 bg-sheet">
      <View class="flex-1">
        <View class={!covered() && tab() === "inbox" ? "flex-1" : "hidden"}>
          <InboxPage connection={connection} onOpen={push} />
        </View>
        {page("tasks", () => (
          <TasksPage connection={connection} active={() => !covered() && tab() === "tasks"} from={tabTitle("tasks")} onOpen={push} />
        ))}
        {page("projects", () => (
          <ProjectsPage connection={connection} onOpen={push} />
        ))}
        {page("bots", () => (
          <BotsPage connection={connection} onOpen={push} />
        ))}
        {page("settings", () => (
          <SettingsPage connection={connection} />
        ))}
        <Each of={stack()} key={(page) => page.id}>
          {(page) => (
            <View class={top()?.id === page().id ? "flex-1" : "hidden"}>
              {untracked(() => {
                const now = page().opened;
                if (now.wiki !== undefined) {
                  const { id } = page();
                  return <WikiPage connection={connection} opened={now} active={() => top()?.id === id} onBack={back} onOpen={push} />;
                }
                if (now.botNew === true) {
                  // The bot that was made takes the page's place: its own page, with the same way back.
                  const created = (bot: Bot): void => {
                    connection.bots.reload();
                    replace({ chat: bot.chat, title: bot.name, owner: { type: "bot", id: bot.id }, from: now.from ?? tabTitle("bots"), botPage: true });
                  };
                  return <BotNewPage connection={connection} onBack={back} created={created} />;
                }
                if (now.appPage !== undefined) {
                  const way = { label: now.from ?? tabTitle("inbox"), onPress: back };
                  return now.appPage === "settings" ? <SettingsPage connection={connection} back={way} {...(now.section === undefined ? {} : { section: now.section })} /> : <InboxPage connection={connection} onOpen={push} back={way} />;
                }
                if (now.scheduled === true) return <ScheduledPage connection={connection} opened={now} onBack={back} onOpen={push} />;
                if (now.closedTopics === true && now.owner !== undefined) return <ClosedTopicsPage connection={connection} bot={now.owner.id} from={now.from ?? tabTitle("bots")} onBack={back} />;
                if (now.botSettings === true && now.owner !== undefined) return <BotSettingsPage connection={connection} bot={now.owner.id} from={now.from ?? tabTitle("bots")} onBack={back} />;
                if (now.botPage === true && now.owner !== undefined) {
                  const { id, tabs } = page();
                  return (
                    <BotPage
                      connection={connection}
                      opened={now}
                      bot={now.owner.id}
                      active={() => top()?.id === id}
                      showTabs={(shown) => tabs.set(shown)}
                      onBack={back}
                      onOpen={push}
                      chat={() => <TaskPage connection={connection} opened={now} onBack={back} onOpen={replace} onOpenAbove={push} active={() => top()?.id === id} newTopic />}
                    />
                  );
                }
                const { id } = page();
                const active = (): boolean => top()?.id === id;
                if (now.projectPage === true) return <ProjectPage connection={connection} opened={now} onBack={back} onOpenAbove={push} active={active} />;
                return <TaskPage connection={connection} opened={now} onBack={back} onOpen={replace} onOpenAbove={push} active={active} />;
              })}
            </View>
          )}
        </Each>
      </View>
      {/* A headless run draws no system tab bar; the marker beside it says when there is one. */}
      {() =>
        tabsShown() ? (
          <>
            <View testID="tab-bar" class="absolute h-px w-px" />
            <Tabs tab={tab} onChoose={choose} />
          </>
        ) : null
      }
    </View>
  );
}

// `onChoose` is given the way the person chooses a tab: a test has no system tab bar to press.
export function Root(props: { readonly onChoose?: (choose: (tab: PhoneTab) => void) => void }) {
  followSystemLanguage();
  applyTheme();
  void loadLanguage();
  void loadTheme();
  applyScale();
  // The node first (when the person turned it on), so that a saved tailnet address finds it starting.
  observeNode();
  void Promise.all([loadNode(), loadScale()]).then(() => connection.start());
  // The app comes back from the background, or the network does: read again and open the stream again.
  let wasAway = false;
  effect(() => {
    const phase = lifecycle();
    untracked(() => {
      if (phase === "background") wasAway = true;
      else if (phase === "active" && wasAway) {
        wasAway = false;
        connection.resume();
      }
    });
  });
  // A network that came back, or another one (Wi-Fi to cellular): the stream of the old path is dead.
  let wasOnline = network().online;
  let wasKind = network().kind;
  effect(() => {
    const { online, kind } = network();
    untracked(() => {
      if (online && (!wasOnline || kind !== wasKind)) connection.resume();
      wasOnline = online;
      wasKind = kind;
    });
  });
  // The node came up (running): a hanging attempt ends and a new one begins at once.
  let nodeWasRunning = tailnetManager.isRunning;
  tailnetManager.subscribe(() => {
    const running = tailnetManager.isRunning;
    if (running && !nodeWasRunning) connection.nodeRunning();
    nodeWasRunning = running;
  });
  const shown = computed((): "blank" | "shell" | "pair" => {
    const state = connection.state();
    if (state === undefined) return connection.opening() ? "shell" : "blank";
    return state.state === "running" || connection.waiting() || connection.opening() ? "shell" : "pair";
  });
  return (
    <View testID="root" class="flex-1 bg-sheet font-sans text-base text-ink">
      {() => {
        const now = shown();
        if (now === "shell") return <Shell onChoose={props.onChoose} />;
        if (now === "pair") return <PairPage connection={connection} />;
        return null;
      }}
    </View>
  );
}

