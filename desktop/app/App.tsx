// The operad desktop app on Native Shell: one window with the fixed pages
// and a tray that shows how many things wait. It never starts `operad serve`:
// on first open, when no server answers on this computer, it asks once and
// registers the server as the person's service (`src/logic/service.ts`).
import { effect, mount, openUrl, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Tray, Window } from "nsh/desktop";
import type { OperadClient } from "../src/api/operad-api";
import type { PairInput, ServerState } from "../src/logic/host";
import { LOGIN_ITEM, openInboxLink } from "../src/logic/links";
import { Session } from "../src/logic/session";
import { barTitle, INBOX_READ_MS } from "../src/logic/tray";
import { WORDS } from "../src/logic/words";
import { ChatPage } from "./chat";
import { BotsPage, Button, InboxPage, ProjectsPage, TasksPage, Title, type Route } from "./pages";
import { mayAsk, sessionPorts } from "./ports";

const session = new Session(sessionPorts);
const server = signal<ServerState | undefined>(undefined);
const client = signal<OperadClient | undefined>(undefined);
const route = signal<Route>({ page: "inbox" });
const waiting = signal(0);

async function connect(start: () => Promise<ServerState>): Promise<void> {
  const state = await start();
  client.set(session.client());
  server.set(state);
  if (state.state === "running") await countWaiting();
}

/** Reads how many things wait in the inbox, for the tray. */
async function countWaiting(): Promise<void> {
  const now = client();
  if (now === undefined) return;
  try {
    waiting.set((await now.readInbox()).items.length);
  } catch {
    // The count stands until the next read.
  }
}

/** Opens the inbox's login link: only one the server lists now, and only https. */
function openLogin(): void {
  void openInboxLink(
    LOGIN_ITEM,
    () => client()?.readInbox(),
    (url) => void openUrl(url),
  );
}

function ServerPage() {
  const link = signal("");
  const address = signal("");
  const token = signal("");
  const pair = (input: PairInput): void => void connect(() => session.pair(input));
  return (
    <View class="gap-3">
      <Title text={WORDS.server} />
      {() => {
        const state = server();
        if (state === undefined || state.state === "running") return null;
        const line = state.state === "failed" ? state.message : state.message;
        return line === undefined ? null : <Text role="alert" class="text-sm text-destructive">{line}</Text>;
      }}
      <Input
        testID="link"
        placeholder={WORDS.pairingLink}
        value={link()}
        onChange={({ value }) => link.set(value)}
        class="rounded-md border border-border px-2 py-1 text-sm text-foreground"
      />
      <Button label={WORDS.pair} testID="pair-link" onPress={() => pair({ link: link() })} />
      <Input
        testID="address"
        placeholder={WORDS.address}
        value={address()}
        onChange={({ value }) => address.set(value)}
        class="rounded-md border border-border px-2 py-1 text-sm text-foreground"
      />
      <Input
        testID="token"
        placeholder={WORDS.token}
        value={token()}
        onChange={({ value }) => token.set(value)}
        class="rounded-md border border-border px-2 py-1 text-sm text-foreground"
      />
      <Button label={WORDS.pair} testID="pair-address" onPress={() => pair({ address: address(), token: token() })} />
      <Button label={WORDS.thisComputer} testID="this-computer" quiet onPress={() => void connect(() => session.useLocal())} />
    </View>
  );
}

const NAV: readonly { readonly route: Route; readonly label: string; readonly id: string }[] = [
  { route: { page: "inbox" }, label: WORDS.inbox, id: "nav:inbox" },
  { route: { page: "projects" }, label: WORDS.projects, id: "nav:projects" },
  { route: { page: "bots" }, label: WORDS.bots, id: "nav:bots" },
  { route: { page: "tasks" }, label: WORDS.tasks, id: "nav:tasks" },
  { route: { page: "server" }, label: WORDS.server, id: "nav:server" },
];

function Page(props: { readonly client: OperadClient }) {
  const go = (next: Route): void => route.set(next);
  return (
    <View class="flex-1">
      {() => {
        const now = route();
        const common = { client: props.client, go };
        if (now.page === "inbox") return <InboxPage {...common} onCount={(count) => waiting.set(count)} openLogin={openLogin} />;
        if (now.page === "projects") return <ProjectsPage {...common} />;
        if (now.page === "bots") return <BotsPage {...common} />;
        if (now.page === "tasks") {
          return (
            <TasksPage
              {...common}
              {...(now.project === undefined ? {} : { project: now.project })}
              {...(now.bot === undefined ? {} : { bot: now.bot })}
            />
          );
        }
        return <ServerPage />;
      }}
    </View>
  );
}

function Main() {
  void connect(async () => session.start(await mayAsk()));
  setInterval(() => void countWaiting(), INBOX_READ_MS);
  effect(() => {
    Tray.set({
      title: [{ text: barTitle(waiting(), []) }],
      tooltip: "operad",
      menu: [
        { label: WORDS.inbox, onSelect: () => route.set({ page: "inbox" }) },
        { type: "separator" },
        { label: WORDS.quit, role: "quit" },
      ],
    });
  });
  return (
    <View class="flex-1 flex-row bg-background">
      {() => {
        const state = server();
        const now = client();
        if (state === undefined) return <Text class="m-4 text-sm text-muted-foreground">…</Text>;
        if (state.state !== "running" || now === undefined) {
          return (
            <Scroll class="flex-1" contentClass="p-4">
              <ServerPage />
            </Scroll>
          );
        }
        return (
          <View class="flex-1 flex-row">
            <View class="w-44 gap-1 border-r border-border bg-muted p-2">
              {NAV.map((entry) => (
                <View role="button" testID={entry.id} onPress={() => route.set(entry.route)} class="rounded px-2 py-1.5">
                  <Text class="text-sm text-foreground">{entry.label}</Text>
                </View>
              ))}
            </View>
            {() => {
              const page = route();
              // The chat page scrolls its own list; the other pages scroll as a whole.
              if (page.page === "chat") return <ChatPage client={now} chat={page.chat} go={(next) => route.set(next)} />;
              return (
                <Scroll class="flex-1" contentClass="p-4">
                  <Page client={now} />
                </Scroll>
              );
            }}
          </View>
        );
      }}
    </View>
  );
}

mount(() => <Window id="main" title="operad">{Main}</Window>);
