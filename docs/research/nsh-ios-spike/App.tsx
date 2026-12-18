// The spike: operad's phone app on Native Shell. Pairing by a typed address
// and token, the Inbox, the tasks, and one chat page, against a real server.
//
// Phone-specific here: the navigation (the system's stack and tab bar), the
// pairing page and the list rows. Shared as they are, copied without a change
// from operad's desktop app: desktop/src/logic (the connection, pairing, the
// chat's state, the words), desktop/src/api (the generated client),
// desktop/app/chat.tsx (the chat page) and the task actions and the question
// card of desktop/app/pages.tsx.
import { mount, Scroll, signal, Text, View } from "nsh";
import { createNavStack, Input, NavPage, NavStack } from "nsh/base";
import { TabBar } from "nsh/mobile";
import type { JSX } from "nsh/types";
import { ChatPage } from "./desktop/app/chat";
import { QuestionCard, TaskActions, type Route } from "./desktop/app/pages";
import type { Inbox, InboxItem, OperadClient, TaskSummary } from "./desktop/src/api/operad-api";
import { messageOf, type ServerState } from "./desktop/src/logic/host";
import { Session } from "./desktop/src/logic/session";
import { taskNote } from "./desktop/src/logic/tasks";
import { STATE_WORDS, WORDS } from "./desktop/src/logic/words";
import { sessionPorts } from "./ports";

type PhoneRoute = { readonly name: "home" } | { readonly name: "chat"; readonly chat: string };

const session = new Session(sessionPorts);
const server = signal<ServerState | undefined>(undefined);
const client = signal<OperadClient | undefined>(undefined);
const nav = createNavStack<PhoneRoute>([{ name: "home" }]);

async function connect(start: () => Promise<ServerState>): Promise<void> {
  const state = await start();
  client.set(session.client());
  server.set(state);
}

/** Where a shared page wants to go: only a chat is a page of its own here. */
function go(route: Route): void {
  if (route.page === "chat") nav.push({ name: "chat", chat: route.chat });
}

const FIELD = "h-11 rounded-(--radius) border border-edge bg-sheet px-3 text-base text-ink";

// What the person typed stays while a refused pairing shows its line.
const address = signal("");
const token = signal("");
const pairing = signal(false);

function PairingPage() {
  const pair = async (): Promise<void> => {
    if (pairing()) return;
    pairing.set(true);
    try {
      const state = await session.pair({ address: address(), token: token() });
      // Emptied before the page goes: iOS offers to save what a masked field holds when it leaves the screen.
      if (state.state === "running") token.set("");
      await connect(() => Promise.resolve(state));
    } finally {
      pairing.set(false);
    }
  };
  return (
    <Scroll class="flex-1 bg-ground" contentClass="gap-3 p-4 pt-[calc(env(safe-area-inset-top)+16px)]" keyboardShouldPersistTaps="handled">
      <Text class="text-2xl font-semibold text-ink">{WORDS.server}</Text>
      {() => {
        const state = server();
        const line = state === undefined || state.state === "running" ? undefined : state.message;
        return line === undefined ? null : <Text role="alert" class="text-sm text-err">{line}</Text>;
      }}
      <Input
        testID="address"
        placeholder={WORDS.address}
        keyboardType="url"
        autoComplete="url"
        autoCapitalize="none"
        autoCorrect={false}
        value={address()}
        onChange={({ value }) => address.set(value)}
        class={FIELD}
      />
      <Input
        testID="token"
        placeholder={WORDS.token}
        masked
        autoComplete="one-time-code"
        autoCapitalize="none"
        autoCorrect={false}
        value={token()}
        onChange={({ value }) => token.set(value)}
        class={FIELD}
      />
      <View role="button" testID="pair" onPress={() => void pair()} class="h-11 items-center justify-center rounded-(--radius) bg-pri active:opacity-80">
        <Text class="text-base font-medium text-onpri">{WORDS.pair}</Text>
      </View>
    </Scroll>
  );
}

type Loaded<T> = { readonly state: "loading" } | { readonly state: "loaded"; readonly value: T } | { readonly state: "failed"; readonly message: string };

function load<T>(read: () => Promise<T>) {
  const loaded = signal<Loaded<T>>({ state: "loading" });
  const reload = async (): Promise<void> => {
    try {
      loaded.set({ state: "loaded", value: await read() });
    } catch (error) {
      loaded.set({ state: "failed", message: messageOf(error) });
    }
  };
  void reload();
  return { loaded, reload, set: (value: T) => loaded.set({ state: "loaded", value }) };
}

/** A row of a list: the task's title over its state and reason or step; a press opens its chat. */
function TaskRow(props: { readonly task: TaskSummary }) {
  const { task } = props;
  const note = taskNote(task);
  return (
    <View
      role="button"
      testID={`open:${task.id}`}
      accessibilityLabel={`${task.title ?? task.id}, ${STATE_WORDS[task.state]}`}
      onPress={() => nav.push({ name: "chat", chat: task.chat })}
      class="min-h-11 justify-center gap-0.5 active:opacity-60"
    >
      <Text class="line-clamp-2 text-base font-medium text-ink">{task.title ?? task.id}</Text>
      <Text class="line-clamp-2 text-sm text-weak">{note === undefined ? STATE_WORDS[task.state] : `${STATE_WORDS[task.state]} · ${note}`}</Text>
    </View>
  );
}

function Card(props: { readonly children: JSX.Element }) {
  return <View class="gap-3 rounded-[14px] bg-sheet p-4">{props.children}</View>;
}

function Note(props: { readonly text: string; readonly alert?: boolean }) {
  if (props.alert === true) return <Text role="alert" class="p-4 text-sm text-err">{props.text}</Text>;
  return <Text class="p-4 text-sm text-weak">{props.text}</Text>;
}

function itemKey(item: InboxItem): string {
  if (item.kind === "task") return `task:${item.task.id}`;
  if (item.kind === "login") return `login:${item.url}`;
  return `question:${item.chat}:${item.question.id}`;
}

/** The inbox: pending tasks and the questions agents ask. Pulling down reads it again. */
function InboxSection(props: { readonly client: OperadClient }) {
  const { loaded, reload, set } = load<Inbox>(() => props.client.readInbox());
  const refreshing = signal(false);
  const refresh = async (): Promise<void> => {
    refreshing.set(true);
    await reload();
    refreshing.set(false);
  };
  return (
    <Scroll testID="inbox" class="flex-1" contentClass="gap-3 p-4 pb-28" refreshing={refreshing()} onRefresh={() => void refresh()}>
      {() => {
        const now = loaded();
        if (now.state === "loading") return <Note text="…" />;
        if (now.state === "failed") return <Note text={now.message} alert />;
        const { items } = now.value;
        if (items.length === 0) return <Note text={WORDS.empty} />;
        const without = (key: string): void => set({ items: items.filter((item) => itemKey(item) !== key) });
        return items.map((item) => (
          <Card>
            {item.kind === "login" ? (
              <Text class="text-base text-ink">{item.prompt}</Text>
            ) : item.kind === "task" ? (
              <View class="gap-3">
                <TaskRow task={item.task} />
                <TaskActions
                  task={item.task}
                  client={props.client}
                  onChange={(task) => {
                    if (task.state === "pending") set({ items: items.map((entry) => (itemKey(entry) === itemKey(item) ? { kind: "task", task } : entry)) });
                    else without(itemKey(item));
                  }}
                />
              </View>
            ) : (
              <View class="gap-3">
                {item.task === undefined ? null : <TaskRow task={item.task} />}
                <QuestionCard chat={item.chat} question={item.question} client={props.client} onAnswered={() => without(itemKey(item))} />
              </View>
            )}
          </Card>
        ));
      }}
    </Scroll>
  );
}

/** Every task, newest first. */
function TasksSection(props: { readonly client: OperadClient }) {
  const { loaded } = load(() => props.client.listTasks());
  return (
    <Scroll testID="tasks" class="flex-1" contentClass="gap-3 p-4 pb-28">
      {() => {
        const now = loaded();
        if (now.state === "loading") return <Note text="…" />;
        if (now.state === "failed") return <Note text={now.message} alert />;
        if (now.value.tasks.length === 0) return <Note text={WORDS.empty} />;
        return [...now.value.tasks].reverse().map((task) => (
          <Card>
            <TaskRow task={task} />
          </Card>
        ));
      }}
    </Scroll>
  );
}

const SECTIONS = [
  { title: WORDS.inbox, icon: "tray" },
  { title: WORDS.tasks, icon: "checklist" },
] as const;

function Home(props: { readonly client: OperadClient }) {
  const section = signal(0);
  return (
    <NavPage title={section() === 0 ? WORDS.inbox : WORDS.tasks} headerLargeTitle class="flex-1 bg-ground">
      {() => (section() === 0 ? <InboxSection client={props.client} /> : <TasksSection client={props.client} />)}
      <TabBar
        items={SECTIONS.map((entry) => ({ title: entry.title, icon: entry.icon }))}
        selectedIndex={section()}
        onChange={({ index }) => section.set(index)}
        class="absolute inset-x-0 bottom-0"
      />
    </NavPage>
  );
}

function Chat(props: { readonly client: OperadClient; readonly chat: string }) {
  return (
    <NavPage title={WORDS.chat} class="flex-1 bg-sheet pb-[env(safe-area-inset-bottom)]">
      <ChatPage client={props.client} chat={props.chat} go={go} />
    </NavPage>
  );
}

function App() {
  void connect(() => session.start(false));
  return (
    <View class="flex-1 bg-ground">
      {() => {
        const state = server();
        const now = client();
        if (state === undefined) return <Note text="…" />;
        if (state.state !== "running" || now === undefined) return <PairingPage />;
        return (
          <NavStack state={nav} class="flex-1">
            {(route) => (route.name === "home" ? <Home client={now} /> : <Chat client={now} chat={route.chat} />)}
          </NavStack>
        );
      }}
    </View>
  );
}

mount(App);
