// The operad iPhone app on Native Shell (step 1: the app, pairing and the
// Inbox). The pages know a connection (a client and a state, ./connection.ts),
// not how bytes travel (./ports.ts). Not paired: Pair. Paired: the five tabs
// on the system's tab bar; a tab whose page comes in a later step shows its
// title only.
import { computed, effect, lifecycle, mount, network, signal, untracked, View, type Signal } from "nsh";
import { TabBar, Icon as TabIcon } from "nsh/mobile";
import { iconSvg } from "../../desktop/src/logic/icons";
import { PHONE_TABS, tabBadge, tabTitle, type PhoneTab } from "../../desktop/src/logic/phonetabs";
import { Connection } from "./connection";
import { InboxPage, type Opened } from "./inbox";
import { followSystemLanguage } from "./language";
import { PairPage } from "./pair";
import { clearSavedPairing, sessionPorts } from "./ports";
import { TaskPage } from "./task";
import { applyTheme, loadTheme } from "./theme";
import { PageHeader } from "./ui";

const connection = new Connection({ ...sessionPorts, forget: clearSavedPairing });

/** The system's tab bar: the Inbox's tab carries a dot while something waits. */
function Tabs(props: { readonly tab: Signal<PhoneTab>; readonly opened: Signal<Opened | undefined> }) {
  const { tab, opened } = props;
  return (
    <TabBar
      testID="tabs"
      hidden={opened() !== undefined}
      selectedIndex={PHONE_TABS.findIndex((entry) => entry.tab === tab())}
      items={PHONE_TABS.map((entry) => {
        const badge = tabBadge(entry.tab, connection.inbox().items.length);
        // The bar draws the icon as a template and tints it, so this colour is never seen.
        return { title: tabTitle(entry.tab), icon: <TabIcon svg={iconSvg(entry.icon, "#000000")} />, ...(badge === undefined ? {} : { badge }) };
      })}
      onChange={({ index }) => {
        const chosen = PHONE_TABS[index];
        if (chosen !== undefined) tab.set(chosen.tab);
      }}
    />
  );
}

// The tab and the opened page belong to the shell: when the connection is
// unpaired (a 401 while a page is open) the shell goes and the next pairing
// opens on the Inbox.
function Shell() {
  const tab = signal<PhoneTab>("inbox");
  /** The task or chat page opened over the tabs. */
  const opened = signal<Opened | undefined>(undefined);
  return (
    <View testID="shell" class="flex-1 bg-sheet">
      <View class="flex-1">
        <View class={opened() === undefined && tab() === "inbox" ? "flex-1" : "hidden"}>
          <InboxPage connection={connection} onOpen={(next) => opened.set(next)} />
        </View>
        {() => {
          const now = opened();
          if (now !== undefined) return <TaskPage connection={connection} opened={now} onBack={() => opened.set(undefined)} onOpen={(next) => opened.set(next)} />;
          const here = tab();
          if (here === "inbox") return null;
          return (
            <View testID={`page:${here}`} class="flex-1 bg-sheet">
              <PageHeader title={tabTitle(here)} />
            </View>
          );
        }}
      </View>
      {() => (opened() === undefined ? <Tabs tab={tab} opened={opened} /> : null)}
    </View>
  );
}

function Main() {
  followSystemLanguage();
  applyTheme();
  void loadTheme();
  void connection.start();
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
  let wasOnline = network().online;
  effect(() => {
    const online = network().online;
    untracked(() => {
      if (online && !wasOnline) connection.resume();
      wasOnline = online;
    });
  });
  const shown = computed((): "blank" | "shell" | "pair" => {
    const state = connection.state();
    if (state === undefined) return "blank";
    return state.state === "running" || connection.waiting() ? "shell" : "pair";
  });
  return (
    <View testID="root" class="flex-1 bg-sheet font-sans text-base text-ink">
      {() => {
        const now = shown();
        if (now === "shell") return <Shell />;
        if (now === "pair") return <PairPage connection={connection} />;
        return null;
      }}
    </View>
  );
}

mount(Main);
