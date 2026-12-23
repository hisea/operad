// Tailnet probe app for iOS on Native Shell:
// pairs with a typed address and token, starts/stops the embedded tailnet node,
// shows the Tailscale login link, and reads /v1/inbox (and follows a chat's SSE
// stream) over the tailnet.
//
// Every user-visible word comes from desktop/src/logic/words.ts (ADR 0002 D2).
import { mount, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { Inbox, InboxItem, OperadClient } from "../../desktop/src/api/operad-api";
import { applyEvent, chatView, followChat, type ChatView, type FollowState } from "../../desktop/src/logic/chatstate";
import { messageOf, type ServerState } from "../../desktop/src/logic/host";
import { Session } from "../../desktop/src/logic/session";
import { taskNote } from "../../desktop/src/logic/tasks";
import { questionHeading } from "../../desktop/src/logic/serverquestion";
import { STATE_WORDS, TAILNET_WORDS, WORDS } from "../../desktop/src/logic/words";
import { clearSavedPairing, openLoginLink, sessionPorts, startPlatformObservers, tailnetManager } from "./ports";

const session = new Session(sessionPorts);
const server = signal<ServerState | undefined>(undefined);
const client = signal<OperadClient | undefined>(undefined);

const nodeEnabled = signal(tailnetManager.isEnabled);
const nodeStateText = signal(tailnetManager.stateText);
const nodeTailnet = signal(tailnetManager.tailnetName);
const nodeLoginUrl = signal(tailnetManager.loginUrl);
const nodeMessage = signal(tailnetManager.message);

tailnetManager.subscribe(() => {
  nodeEnabled.set(tailnetManager.isEnabled);
  nodeStateText.set(tailnetManager.stateText);
  nodeTailnet.set(tailnetManager.tailnetName);
  nodeLoginUrl.set(tailnetManager.loginUrl);
  nodeMessage.set(tailnetManager.message);
});

const address = signal("");
const token = signal("");
const pairing = signal(false);

type Loaded<T> =
  | { readonly state: "idle" }
  | { readonly state: "loading" }
  | { readonly state: "loaded"; readonly value: T }
  | { readonly state: "failed"; readonly message: string };

const inbox = signal<Loaded<Inbox>>({ state: "idle" });

// Optional live SSE stream check when a person taps an inbox task/question chat.
const activeChatId = signal<string | undefined>(undefined);
const activeChat = signal<ChatView | undefined>(undefined);
const streamState = signal<FollowState>("live");
let streamAbort: AbortController | undefined;

function stopChatStream(): void {
  streamAbort?.abort();
  streamAbort = undefined;
  activeChatId.set(undefined);
  activeChat.set(undefined);
  streamState.set("live");
}

async function openChatStream(chatId: string): Promise<void> {
  const api = client();
  if (api === undefined) return;
  stopChatStream();
  activeChatId.set(chatId);
  const controller = new AbortController();
  streamAbort = controller;
  try {
    const read = await api.readChat(chatId, undefined, controller.signal);
    if (controller.signal.aborted) return;
    activeChat.set(chatView(read));
    void followChat({
      client: api,
      chat: chatId,
      from: read.lastEventId,
      signal: controller.signal,
      onState: (next) => streamState.set(next),
      onEvent: (event) => {
        const current = activeChat();
        if (current !== undefined) activeChat.set(applyEvent(current, event));
      },
    });
  } catch {
    if (streamAbort === controller) stopChatStream();
  }
}

async function loadInbox(): Promise<void> {
  const api = client();
  if (api === undefined) return;
  inbox.set({ state: "loading" });
  try {
    inbox.set({ state: "loaded", value: await api.readInbox() });
  } catch (error) {
    inbox.set({ state: "failed", message: messageOf(error) });
  }
}

async function applyServer(state: ServerState): Promise<void> {
  client.set(session.client());
  server.set(state);
  if (state.state === "running") {
    await loadInbox();
  } else {
    inbox.set({ state: "idle" });
    stopChatStream();
  }
}

async function pairNow(): Promise<void> {
  if (pairing()) return;
  pairing.set(true);
  try {
    const state = await session.pair({ address: address(), token: token() });
    // A newer choice of server won: nothing here changes.
    if (state === undefined) return;
    if (state.state === "running") token.set("");
    await applyServer(state);
  } finally {
    pairing.set(false);
  }
}

async function unpairNow(): Promise<void> {
  const current = server();
  const currentUrl = current?.state === "running" ? current.url : undefined;
  stopChatStream();
  await tailnetManager.stopForUnpair();
  await clearSavedPairing(currentUrl);
  client.set(undefined);
  inbox.set({ state: "idle" });
  server.set({ state: "unpaired" });
}

const FIELD = "h-11 rounded-(--radius) border border-edge bg-sheet px-3 text-base text-ink";
const CARD = "gap-3 rounded-[14px] bg-sheet p-4";

function itemSummary(item: InboxItem): { readonly title: string; readonly detail: string; readonly chat?: string } {
  if (item.kind === "task") {
    const note = taskNote(item.task);
    const stateWord = STATE_WORDS[item.task.state];
    return {
      title: item.task.title ?? item.task.id,
      detail: note === undefined ? stateWord : `${stateWord} · ${note}`,
      chat: item.task.chat,
    };
  }
  if (item.kind === "login") {
    return { title: TAILNET_WORDS.logIn, detail: item.prompt };
  }
  return {
    title: item.task?.title ?? WORDS.chat,
    detail: questionHeading(item.question),
    chat: item.chat,
  };
}

function TailnetCard() {
  return (
    <View class={CARD}>
      <View class="flex-row items-center justify-between gap-3">
        <View class="flex-1 gap-1">
          <Text class="text-lg font-semibold text-ink">{TAILNET_WORDS.title}</Text>
          <Text testID="tailnet-state" class="text-sm text-weak">
            {() => {
              const name = nodeTailnet();
              return name === undefined ? nodeStateText() : `${nodeStateText()} · ${name}`;
            }}
          </Text>
        </View>
        <View
          role="button"
          testID="tailnet-toggle"
          onPress={() => void tailnetManager.setEnabled(!nodeEnabled())}
          class="h-10 min-w-[76px] items-center justify-center rounded-(--radius) bg-pri px-4 active:opacity-80"
        >
          <Text class="text-sm font-medium text-onpri">{() => (nodeEnabled() ? WORDS.no : WORDS.yes)}</Text>
        </View>
      </View>

      <Text class="text-xs text-weak">{TAILNET_WORDS.caption}</Text>

      {() => {
        const url = nodeLoginUrl();
        if (url === undefined) return null;
        return (
          <View
            role="button"
            testID="tailnet-login"
            onPress={() => openLoginLink()}
            class="gap-1 rounded-(--radius) border border-edge bg-fill p-3 active:opacity-70"
          >
            <Text class="text-sm font-medium text-now">{TAILNET_WORDS.logIn}</Text>
            <Text testID="tailnet-url" class="text-xs text-weak">
              {url}
            </Text>
          </View>
        );
      }}

      {() => {
        const msg = nodeMessage();
        return msg === undefined ? null : (
          <Text role="alert" testID="tailnet-message" class="text-xs text-err">
            {msg}
          </Text>
        );
      }}

      <View
        role="button"
        testID="tailnet-logout"
        onPress={() => void tailnetManager.logOut()}
        class="h-10 items-start justify-center active:opacity-60"
      >
        <Text class="text-sm font-medium text-err">{TAILNET_WORDS.logOut}</Text>
      </View>
    </View>
  );
}

function ServerCard() {
  return (
    <View class={CARD}>
      <Text class="text-lg font-semibold text-ink">{WORDS.server}</Text>
      {() => {
        const current = server();
        if (current?.state === "running") {
          return (
            <View class="gap-3">
              <Text testID="server-status" class="text-sm text-ok">
                {`${TAILNET_WORDS.connected} · ${current.url}`}
              </Text>
              <View
                role="button"
                testID="unpair"
                onPress={() => void unpairNow()}
                class="h-10 items-start justify-center active:opacity-60"
              >
                <Text class="text-sm font-medium text-err">{TAILNET_WORDS.unpair}</Text>
              </View>
            </View>
          );
        }
        const errorLine = current === undefined ? undefined : current.message;
        return (
          <View class="gap-3">
            {errorLine === undefined ? null : (
              <Text role="alert" testID="pair-error" class="text-sm text-err">
                {errorLine}
              </Text>
            )}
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
            <View
              role="button"
              testID="pair"
              onPress={() => void pairNow()}
              class="h-11 items-center justify-center rounded-(--radius) bg-pri active:opacity-80"
            >
              <Text class="text-base font-medium text-onpri">{WORDS.pair}</Text>
            </View>
          </View>
        );
      }}
    </View>
  );
}

function InboxCard() {
  return (
    <View class={CARD}>
      <View class="flex-row items-center justify-between gap-3">
        <Text class="text-lg font-semibold text-ink">{WORDS.inbox}</Text>
        <View
          role="button"
          testID="inbox-reload"
          onPress={() => void loadInbox()}
          class="h-9 items-center justify-center rounded-(--radius) border border-edge bg-fill px-3 active:opacity-70"
        >
          <Text class="text-sm text-ink">{WORDS.tryAgain}</Text>
        </View>
      </View>

      {() => {
        const current = inbox();
        if (current.state === "idle") return null;
        if (current.state === "loading") return <Text class="text-sm text-weak">…</Text>;
        if (current.state === "failed") {
          return (
            <Text role="alert" testID="inbox-error" class="text-sm text-err">
              {current.message}
            </Text>
          );
        }
        const items = current.value.items;
        if (items.length === 0) {
          return (
            <Text testID="inbox-empty" class="text-sm text-weak">
              {WORDS.empty}
            </Text>
          );
        }
        return (
          <View testID="inbox-items" class="gap-2">
            {items.map((item) => {
              const summary = itemSummary(item);
              const chat = summary.chat;
              return (
                <View
                  role={chat === undefined ? undefined : "button"}
                  onPress={chat === undefined ? undefined : () => void openChatStream(chat)}
                  class="gap-1 rounded-(--radius) bg-fill p-3 active:opacity-70"
                >
                  <Text class="text-sm font-medium text-ink">{summary.title}</Text>
                  <Text class="text-xs text-weak">{summary.detail}</Text>
                </View>
              );
            })}
          </View>
        );
      }}

      {() => {
        const chat = activeChat();
        if (chat === undefined) return null;
        const last = chat.messages.at(-1);
        return (
          <View testID="chat-stream" class="gap-2 rounded-(--radius) border border-edge bg-panel p-3">
            <View class="flex-row items-center justify-between">
              <Text class="text-sm font-semibold text-ink">{WORDS.chat}</Text>
              <View role="button" testID="chat-close" onPress={stopChatStream} class="px-2 py-1 active:opacity-60">
                <Text class="text-xs text-weak">{WORDS.close}</Text>
              </View>
            </View>
            {streamState() === "reconnecting" ? <Text class="text-xs text-warn">{WORDS.reconnecting}</Text> : null}
            {chat.output.length > 0 ? <Text class="text-xs text-ink">{chat.output}</Text> : null}
            {last === undefined ? null : <Text class="text-xs text-weak">{last.text}</Text>}
          </View>
        );
      }}
    </View>
  );
}

function App() {
  void startPlatformObservers(() => activeChatId() !== undefined)
    .then(() => session.start(false))
    .then((state) => (state === undefined ? undefined : applyServer(state)));
  return (
    <Scroll
      class="flex-1 bg-ground"
      contentClass="gap-4 p-4 pt-[calc(env(safe-area-inset-top)+16px)] pb-[calc(env(safe-area-inset-bottom)+24px)]"
      keyboardShouldPersistTaps="handled"
    >
      <TailnetCard />
      <ServerCard />
      {() => (server()?.state === "running" ? <InboxCard /> : null)}
    </Scroll>
  );
}

mount(App);
