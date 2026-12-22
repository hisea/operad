// A bot's topics on the phone (boards BotTopics, BotTopic, BotTopicMenu, BotTopicNew, BotTopicsClosed). A bot with no
// topic opens straight into its chat; one with topics opens on a list: Main, the open topics by last use, and a row for
// the closed ones. A topic's chat is the task page's (./task.tsx); the sheet of its "⋯" is here. Every request is the
// generated client's, and the titles and the order are the desktop's (desktop/src/logic/topics.ts).
import { cleanup, effect, Image, network, safeAreaInsets, Scroll, signal, Text, token, untracked, View, type Signal } from "nsh";
import { Button as BaseButton, Sheet } from "nsh/base";
import type { JSX } from "nsh/types";
import type { OperadClient, Topic, TopicList } from "../../desktop/src/api/operad-api";
import { shadow } from "../../desktop/app/raised";
import { messageOf } from "../../desktop/src/logic/host";
import { iconSource } from "../../desktop/src/logic/icons";
import { tabTitle } from "../../desktop/src/logic/phonetabs";
import { ago } from "../../desktop/src/logic/steps";
import { titleToSave, topicGroups, topicTitle } from "../../desktop/src/logic/topics";
import { STATE_WORDS, WORDS } from "../../desktop/src/logic/words";
import { clock, type Connection } from "./connection";
import { Feed } from "./feed";
import type { Opened } from "./inbox";
import { ActionButton, Field, Glyph, NavBar, ReconnectingLine, RoundButton } from "./ui";

/** The bot of a topic's chat: bot-<bot>.<rest>. */
export function botOfTopic(chat: string): string {
  return chat.slice("bot-".length, chat.indexOf("."));
}

/** The small paper plane after the name of a topic that came from Telegram; a screen reader says "From Telegram". */
export function TelegramMark(props: { readonly testID: string }) {
  return <Image testID={props.testID} role="image" accessibilityLabel={WORDS.fromTelegram} src={iconSource("plane", token("weak"))} class="size-[14px] shrink-0" />;
}

/**
 * The topics of one bot, read on `reload` and on each change of them, and dropped with the page that asks. `answered`
 * hears every read: its list, or nothing when it failed.
 */
export function topicsFeed(connection: Connection, bot: string, answered?: (list: TopicList | undefined) => void): Feed<TopicList> {
  let gone = false;
  const tell = (list: TopicList | undefined): void => {
    if (!gone) answered?.(list);
  };
  const feed = new Feed(
    () =>
      connection
        .client()
        ?.listTopics(bot)
        .then(
          (list) => {
            tell(list);
            return list;
          },
          (error: unknown) => {
            tell(undefined);
            throw error;
          },
        ),
    () => connection.client(),
    (change) => change.reconnected || change.events.some((event) => event.type === "topics" && event.bot === bot),
    connection.changes,
    clock,
  );
  cleanup(() => {
    gone = true;
    feed.dispose();
  });
  return feed;
}

/** The page of a topic's chat, as a row or "+" opens it. */
export function topicOpened(connection: Connection, topic: Topic): Opened {
  return { chat: topic.chat, title: topicTitle(topic), owner: { type: "bot", id: topic.bot }, from: connection.ownerName({ type: "bot", id: topic.bot }) };
}

/** Makes a topic of the bot and gives its page to `open`, one at a time; `refused` is told why when the server does not. */
export function topicMaker(connection: Connection, bot: string, open: (opened: Opened) => void, refused: (line: string | undefined) => void): () => void {
  let making: OperadClient | undefined;
  return () => {
    const client = connection.client();
    if (client === undefined || making === client) return;
    making = client;
    refused(undefined);
    void client.makeTopic(bot).then(
      (topic) => {
        making = undefined;
        open(topicOpened(connection, topic));
      },
      (error: unknown) => {
        making = undefined;
        refused(messageOf(error));
      },
    );
  };
}

/** Why a topic could not be made, renamed, closed or opened again, in the server's words. */
export function Problem(props: { readonly line: () => string | undefined }) {
  return (
    <>
      {() => {
        const line = props.line();
        return line === undefined ? null : (
          <Text testID="topic-problem" role="alert" class="shrink-0 px-5 pb-2 text-sm leading-5 text-err">
            {line}
          </Text>
        );
      }}
    </>
  );
}

/** Why the topics could not be read, in the server's words, and the button that reads them again. */
function ReadFailed(props: { readonly feed: Feed<TopicList> }) {
  return (
    <>
      {() => {
        const failure = props.feed.failure();
        return failure === undefined ? null : (
          <View testID="topics-failed" class="shrink-0 flex-row flex-wrap items-center gap-3 px-5 pb-2">
            <Text role="alert" class="text-sm leading-5 text-err">
              {failure}
            </Text>
            <ActionButton label={WORDS.tryAgain} kind="fill" compact testID="retry-topics" onPress={() => props.feed.reload()} />
          </View>
        );
      }}
    </>
  );
}

/** A topic's title with the Telegram mark, and its last line. */
function TopicText(props: { readonly title: string; readonly line: string | undefined; readonly mark: string | undefined; readonly closed?: boolean }) {
  return (
    <View class="min-w-0 flex-1">
      <View class="flex-row items-center gap-2">
        <Text class={`min-w-0 shrink text-base leading-[22px] font-semibold line-clamp-1 ${props.closed === true ? "text-mid" : "text-ink"}`}>{props.title}</Text>
        {props.mark === undefined ? null : <TelegramMark testID={props.mark} />}
      </View>
      {props.line === undefined ? null : <Text class={`text-sm leading-[18px] line-clamp-1 ${props.closed === true ? "text-weak" : "text-mid"}`}>{props.line}</Text>}
    </View>
  );
}

function ListRow(props: { readonly testID: string; readonly title: string; readonly line: string | undefined; readonly at: number | undefined; readonly mark: string | undefined; readonly last: boolean; readonly onPress: () => void }) {
  return (
    <BaseButton
      testID={props.testID}
      accessibilityLabel={props.title}
      onPress={props.onPress}
      class={`min-h-[66px] w-full flex-row items-center gap-3 py-[11px] focus-visible:ring-2 focus-visible:ring-now ${props.last ? "" : "border-b border-ink/9"}`}
    >
      <TopicText title={props.title} line={props.line} mark={props.mark} />
      {props.at === undefined ? null : <Text class="text-sm tabular-nums text-weak">{ago(Date.now(), props.at)}</Text>}
    </BaseButton>
  );
}

/** The top of a page of topics: the way back, what stands at the right, and the big title under them. */
function Top(props: { readonly back: string; readonly onBack: () => void; readonly title: () => string; readonly right?: JSX.Element; readonly connection: Connection }) {
  return (
    <View class="shrink-0">
      <NavBar back={props.back} onBack={props.onBack} right={props.right} />
      <Text testID="page-title" role="header" class="px-5 pt-1 pb-[10px] text-(length:--size-title) leading-[34px] font-semibold tracking-[-0.018em] text-ink">
        {props.title()}
      </Text>
      {() => (props.connection.waiting() || !props.connection.live() || !network().online ? <ReconnectingLine text={WORDS.reconnecting} /> : null)}
    </View>
  );
}

/** The last thing said in the bot's own chat: its first line and its time. */
interface Said {
  readonly line: string | undefined;
  readonly at: number | undefined;
}

/**
 * A bot's page. Which it is, the chat or the list, is decided by the first answer about its topics (a server that
 * cannot answer gives the chat) and changes only when the person makes the bot's first topic here, so a topic that
 * arrives from Telegram does not take the chat away while it is read.
 */
export function BotPage(props: {
  readonly connection: Connection;
  readonly opened: Opened;
  readonly bot: string;
  /** Whether the page is the one in view: it reads again each time it comes back. */
  readonly active: () => boolean;
  /** The list keeps the tab bar; the chat does not. */
  readonly showTabs: (shown: boolean) => void;
  readonly onBack: () => void;
  readonly onOpen: (opened: Opened) => void;
  /** The bot's own chat. */
  readonly chat: (onTopicMade: () => void) => JSX.Element;
}) {
  const { connection, bot } = props;
  const mode = signal<"chat" | "list" | undefined>(undefined);
  const decide = (next: "chat" | "list"): void => {
    if (untracked(mode) !== undefined) return;
    mode.set(next);
    props.showTabs(next === "list");
    if (next === "list") main.reload();
  };
  const topics = topicsFeed(connection, bot, (list) => decide(list === undefined || list.topics.length === 0 ? "chat" : "list"));
  // Only the list shows it: the chat page reads the chat itself.
  const main = new Feed<Said>(
    () =>
      mode() === "list"
        ? connection
            .client()
            ?.readChat(props.opened.chat)
            .then((chat) => {
              // As the server's line of a topic: the last thing the person or the bot said, not a note of the server's.
              const last = chat.messages.findLast((message) => message.from !== "note");
              const line = last?.text.trim().split(/\r?\n/, 1)[0]?.trim();
              return { line: line === "" ? undefined : line, at: last?.time };
            })
        : undefined,
    () => connection.client(),
    (change) => change.reconnected,
    connection.changes,
    clock,
  );
  cleanup(() => main.dispose());
  // Read when first shown and each time it comes back into view: what was done on a page above shows.
  effect(() => {
    if (!props.active()) return;
    queueMicrotask(() => {
      topics.reload();
      main.reload();
    });
  });
  const madeHere = (): void => {
    mode.set("list");
    props.showTabs(true);
  };

  const problem = signal<string | undefined>(undefined);
  const name = (): string => connection.ownerName({ type: "bot", id: bot });
  const from = (): string => props.opened.from ?? tabTitle("bots");
  const add = topicMaker(connection, bot, props.onOpen, (line) => problem.set(line));

  const list = () => (
    <View testID={`bot-page:${bot}`} class="flex-1 bg-sheet">
      <Top back={from()} onBack={props.onBack} title={name} connection={connection} right={<RoundButton icon="plus" label={WORDS.newTopic} testID="new-topic" color={token("mid")} onPress={add} />} />
      <Problem line={problem} />
      <ReadFailed feed={topics} />
      <Scroll testID="topic-list" class="flex-1" contentClass="px-5 pb-6">
        {() => {
          const groups = topicGroups(topics.value()?.topics ?? []);
          const said = main.value();
          return (
            <View>
              <ListRow
                testID="topic-row:main"
                title={WORDS.mainChat}
                line={said?.line}
                at={said?.at}
                mark={undefined}
                last={groups.open.length === 0}
                onPress={() => props.onOpen({ chat: props.opened.chat, title: WORDS.mainChat, owner: { type: "bot", id: bot }, from: name(), main: true })}
              />
              {groups.open.map((topic, at) => (
                <ListRow
                  testID={`topic-row:${topic.chat}`}
                  title={topicTitle(topic)}
                  line={topic.lastLine}
                  at={topic.lastAt}
                  mark={topic.fromTelegram ? `telegram:${topic.chat}` : undefined}
                  last={at === groups.open.length - 1}
                  onPress={() => props.onOpen(topicOpened(connection, topic))}
                />
              ))}
              {groups.closed.length === 0 ? null : (
                <BaseButton
                  testID="closed-topics"
                  accessibilityLabel={`${STATE_WORDS.closed} ${groups.closed.length}`}
                  onPress={() => props.onOpen({ chat: props.opened.chat, title: STATE_WORDS.closed, owner: { type: "bot", id: bot }, from: name(), closedTopics: true })}
                  class="mt-[22px] min-h-[52px] w-full flex-row items-center gap-3 focus-visible:ring-2 focus-visible:ring-now"
                >
                  <Text class="flex-1 text-base text-mid">{STATE_WORDS.closed}</Text>
                  <Text testID="closed-count" class="text-base tabular-nums text-weak">{String(groups.closed.length)}</Text>
                  <Glyph name="right" color={token("weak")} />
                </BaseButton>
              )}
            </View>
          );
        }}
      </Scroll>
    </View>
  );

  return (
    <View class="flex-1 bg-sheet">
      {() => {
        const now = mode();
        if (now === "chat") return untracked(() => props.chat(madeHere));
        if (now === "list") return untracked(list);
        return (
          <View testID={`bot-page:${bot}`} class="flex-1 bg-sheet">
            <Top back={from()} onBack={props.onBack} title={name} connection={connection} />
          </View>
        );
      }}
    </View>
  );
}

/** The closed topics of a bot, each with "Open again". */
export function ClosedTopicsPage(props: { readonly connection: Connection; readonly bot: string; readonly from: string; readonly onBack: () => void }) {
  const topics = topicsFeed(props.connection, props.bot);
  queueMicrotask(() => topics.reload());
  const problem = signal<string | undefined>(undefined);
  const openAgain = (chat: string): void => {
    problem.set(undefined);
    void props.connection
      .client()
      ?.openTopic(chat)
      .then(
        () => topics.reload(),
        (error: unknown) => problem.set(messageOf(error)),
      );
  };
  return (
    <View testID="closed-page" class="flex-1 bg-sheet">
      <Top back={props.from} onBack={props.onBack} title={() => STATE_WORDS.closed} connection={props.connection} />
      <Problem line={problem} />
      <ReadFailed feed={topics} />
      <Scroll testID="closed-list" class="flex-1" contentClass="px-5 pb-6">
        {() => {
          const closed = topicGroups(topics.value()?.topics ?? []).closed;
          return (
            <View>
              {closed.map((topic, at) => (
                <View testID={`closed-row:${topic.chat}`} class={`min-h-[66px] w-full flex-row items-center gap-3 py-[11px] ${at === closed.length - 1 ? "" : "border-b border-ink/9"}`}>
                  <TopicText title={topicTitle(topic)} line={topic.lastLine} mark={topic.fromTelegram ? `telegram:${topic.chat}` : undefined} closed />
                  <BaseButton
                    testID={`open-again:${topic.chat}`}
                    accessibilityLabel={WORDS.openAgain}
                    onPress={() => openAgain(topic.chat)}
                    style={{ boxShadow: shadow("lift") }}
                    class="h-11 shrink-0 items-center justify-center rounded-full bg-lift px-[14px] focus-visible:ring-2 focus-visible:ring-now"
                  >
                    <Text class="text-sm font-medium text-ink">{WORDS.openAgain}</Text>
                  </BaseButton>
                </View>
              ))}
            </View>
          );
        }}
      </Scroll>
    </View>
  );
}

/** What the sheet of "⋯" shows: its choices, or the field of Rename; undefined while it is closed. */
export type TopicSheetMode = "menu" | "rename" | undefined;

/** One choice of the sheet. */
export interface TopicChoice {
  readonly id: "rename" | "close" | "new" | "settings";
  readonly label: string;
  readonly onSelect: () => void;
}

/** The bottom sheet of a topic's "⋯" (and of a bot's chat): the choices, or a title to edit with Cancel and Save. */
export function TopicSheet(props: {
  readonly mode: Signal<TopicSheetMode>;
  readonly choices: () => readonly TopicChoice[];
  readonly draft: Signal<string>;
  readonly onSave: () => void;
  readonly problem: () => string | undefined;
  /** The person dismissed the sheet (Cancel or the backdrop): what was said in it goes with it. */
  readonly onDismiss: () => void;
}) {
  const insets = safeAreaInsets();
  const dismiss = (): void => {
    props.onDismiss();
    props.mode.set(undefined);
  };
  return (
    <Sheet
      open={props.mode() !== undefined}
      onOpenChange={({ open }) => {
        if (!open) dismiss();
      }}
      accessibilityLabel={props.mode() === "rename" ? WORDS.rename : "…"}
      backdropClass="bg-black/28"
      popupClass="w-full px-2"
    >
      <View style={{ paddingBottom: Math.max(insets().bottom - 4, 10) }}>
        <View testID="topic-sheet" style={{ boxShadow: shadow("pop") }} class="rounded-[20px] bg-menu p-[6px]">
          {() => {
            if (props.mode() === "rename") {
              return (
                <View class="gap-3 p-2">
                  <Field label={WORDS.rename} testID="rename-input" autoFocus value={props.draft} onChange={(value) => props.draft.set(value)} onSubmit={props.onSave} />
                  <Problem line={props.problem} />
                  <View class="flex-row gap-2">
                    <ActionButton label={WORDS.cancel} kind="fill" testID="rename-cancel" onPress={dismiss} />
                    <ActionButton label={WORDS.save} kind="pri" testID="rename-save" disabled={titleToSave(props.draft()) === undefined} onPress={props.onSave} />
                  </View>
                </View>
              );
            }
            return (
              <View>
                {props.choices().map((choice, at) => (
                  <BaseButton
                    testID={`choice:${choice.id}`}
                    accessibilityLabel={choice.label}
                    onPress={choice.onSelect}
                    class={`min-h-[52px] w-full justify-center rounded-[14px] px-[14px] focus-visible:ring-2 focus-visible:ring-now ${at === 0 ? "" : "border-t border-ink/9"}`}
                  >
                    <Text class="text-base text-ink">{choice.label}</Text>
                  </BaseButton>
                ))}
              </View>
            );
          }}
        </View>
      </View>
    </Sheet>
  );
}
