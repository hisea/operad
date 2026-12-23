// A bot's page on the phone (board PhoneBotList): Main, the open tasks, the topics, the scheduled tasks and a row for
// the closed topics. What it holds, in what order and what each row says is desktop/src/logic/botpage.ts, the logic of
// the desktop's column (desktop/app/botlist.tsx); the server gives the facts in one read. A server that cannot give them
// gives the bot's chat.
import { cleanup, computed, effect, Scroll, signal, Text, token, untracked, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { JSX } from "nsh/types";
import type { BotPage as BotPageData, Topic } from "../../desktop/src/api/operad-api";
import { pulseOpacity } from "../../desktop/app/pulse";
import { Icon } from "../../desktop/app/ui";
import { botList, cannotGiveBotPage, type BotList, type ChatLine, type ChatRow, type ScheduledRow, type TaskRow } from "../../desktop/src/logic/botpage";
import { touchesTasks } from "../../desktop/src/logic/changes";
import { tabTitle } from "../../desktop/src/logic/phonetabs";
import { STATE_WORDS, WORDS } from "../../desktop/src/logic/words";
import { clock, type Connection } from "./connection";
import { Feed } from "./feed";
import type { Opened } from "./inbox";
import { Problem, ReadFailed, TelegramMark, Top, topicMaker, topicOpened } from "./topics";
import { Glyph, RoundButton } from "./ui";

const TITLE = "min-w-0 shrink text-base leading-[22px] font-semibold text-ink line-clamp-1";
const TIME = "shrink-0 text-sm tabular-nums text-mid";
const LINE = "text-sm leading-5 text-mid line-clamp-1";

/** One row, the whole of it a button; the rows after a group's first have a line above. A title alone stands in the row's middle. */
function ListRow(props: { readonly testID: string; readonly label: string; readonly first: boolean; readonly centred?: boolean; readonly onPress: () => void; readonly children: JSX.Element }) {
  return (
    <BaseButton
      testID={props.testID}
      accessibilityLabel={props.label}
      onPress={props.onPress}
      class={`min-h-[62px] w-full flex-row ${props.centred === true ? "items-center" : "items-start"} gap-[10px] py-[10px] focus-visible:ring-2 focus-visible:ring-now ${props.first ? "" : "border-t border-ink/9"}`}
    >
      {props.children}
    </BaseButton>
  );
}

/** Working: the pulsing dot and the word. */
function Working() {
  const pulse = pulseOpacity(() => true);
  return (
    <View class="flex-row items-center gap-[6px]">
      <View style={{ opacity: pulse }} class="size-1.5 shrink-0 rounded-[3px] bg-step" />
      <Text class={LINE}>{STATE_WORDS.working}</Text>
    </View>
  );
}

function Line(props: { readonly line: ChatLine | undefined }) {
  const { line } = props;
  if (line === undefined) return null;
  if (line.kind === "working") return <Working />;
  if (line.kind === "waiting") {
    return (
      <View class="flex-row items-center gap-[6px]">
        <Icon name={line.icon.name} color={token(line.icon.color)} mark={token("sheet")} size={14} />
        <Text class="text-sm leading-5 font-medium text-ink">{WORDS.waitingForYou}</Text>
      </View>
    );
  }
  return <Text class={LINE}>{line.text}</Text>;
}

/** Main and a topic: the title, the Telegram mark, the time, and the second line. */
function ChatEntry(props: { readonly testID: string; readonly row: ChatRow; readonly first: boolean; readonly mark?: string; readonly onPress: () => void }) {
  const { row } = props;
  return (
    <ListRow testID={props.testID} label={row.title} first={props.first} centred={row.line === undefined} onPress={props.onPress}>
      <View class="min-w-0 flex-1">
        <View class="flex-row items-center gap-2">
          <Text class={TITLE}>{row.title}</Text>
          {row.telegram && props.mark !== undefined ? <TelegramMark testID={props.mark} /> : null}
          <View class="flex-1" />
          {row.time === undefined ? null : <Text class={TIME}>{row.time}</Text>}
        </View>
        <Line line={row.line} />
      </View>
    </ListRow>
  );
}

function TaskEntry(props: { readonly row: TaskRow; readonly first: boolean; readonly onPress: () => void }) {
  const { row } = props;
  return (
    <ListRow testID={`task-row:${row.id}`} label={row.title} first={props.first} onPress={props.onPress}>
      <View class="h-[22px] shrink-0 justify-center">
        <Icon name={row.icon.name} color={token(row.icon.color)} mark={token("sheet")} size={14} />
      </View>
      <View class="min-w-0 flex-1">
        <View class="flex-row items-center gap-2">
          <Text class={TITLE}>{row.title}</Text>
          <View class="flex-1" />
          {row.time === undefined ? null : <Text class={TIME}>{row.time}</Text>}
        </View>
        <Text class={LINE}>{row.line}</Text>
      </View>
    </ListRow>
  );
}

function ScheduledEntry(props: { readonly row: ScheduledRow; readonly first: boolean; readonly onPress: () => void }) {
  const { row } = props;
  return (
    <ListRow testID={`scheduled-row:${row.id}`} label={row.title} first={props.first} onPress={props.onPress}>
      <View class="h-[22px] shrink-0 justify-center">
        <Icon name="clock" color={token("weak")} size={14} />
      </View>
      <View class="min-w-0 flex-1">
        <Text class={TITLE}>{row.title}</Text>
        <View class="min-h-5 flex-row items-center gap-2">
          {row.when === undefined ? null : <Text class={`min-w-0 shrink ${LINE}`}>{row.when}</Text>}
          <View class="flex-1" />
          {row.result === undefined ? null : (
            <View testID={`result:${row.id}`} class="shrink-0 flex-row items-center gap-[6px]">
              <Icon name={row.result.icon.name} color={token(row.result.icon.color)} mark={token("sheet")} size={12} />
              <Text class={`text-xs tabular-nums ${row.result.waits ? "font-medium text-ink" : "text-mid"}`}>{row.result.text}</Text>
            </View>
          )}
        </View>
      </View>
    </ListRow>
  );
}

function Heading(props: { readonly testID: string; readonly title: string; readonly count: number }) {
  return (
    <View testID={props.testID} class="mt-5 h-8 flex-row items-center gap-2">
      <Text role="header" class="text-sm leading-5 font-semibold text-ink">{props.title}</Text>
      {props.count === 0 ? null : <Text class="text-sm tabular-nums text-weak">{String(props.count)}</Text>}
    </View>
  );
}

/**
 * A bot's page. It is the list, unless the server does not have its read: then it is the bot's chat, so that a server
 * that cannot say what a bot holds still gives the bot. Any other first read that fails shows why and lets the person
 * try again. Once the list is shown a later failure keeps it and says why; a server that later gives the page brings
 * the list.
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
  readonly chat: () => JSX.Element;
}) {
  const { connection, bot } = props;
  const mode = signal<"chat" | "list" | undefined>(undefined);
  const decide = (next: "chat" | "list"): void => {
    const now = untracked(mode);
    if (now === next || (next === "chat" && now === "list")) return;
    mode.set(next);
    props.showTabs(next === "list");
  };
  let gone = false;
  const page = new Feed<BotPageData>(
    () =>
      connection
        .client()
        ?.readBotPage(bot)
        .then(
          (read) => {
            if (!gone) decide("list");
            return read;
          },
          (error: unknown) => {
            if (!gone) decide(cannotGiveBotPage(error) ? "chat" : "list");
            throw error;
          },
        ),
    () => connection.client(),
    (change) => touchesTasks(change, { bot }) || change.events.some((event) => (event.type === "topics" && event.bot === bot) || event.type === "question"),
    connection.changes,
    clock,
  );
  cleanup(() => {
    gone = true;
    page.dispose();
  });
  // Read when first shown and each time it comes back into view: what was done on a page above shows.
  effect(() => {
    if (!props.active()) return;
    queueMicrotask(() => page.reload());
  });

  const expanded = signal(false);
  const list = computed((): BotList | undefined => {
    const read = page.value();
    return read === undefined ? undefined : botList(read, { now: Date.now(), expanded: expanded() });
  });
  const problem = signal<string | undefined>(undefined);
  const name = (): string => connection.ownerName({ type: "bot", id: bot });
  const from = (): string => props.opened.from ?? tabTitle("bots");
  const add = topicMaker(connection, bot, props.onOpen, (line) => problem.set(line));
  const owner = { type: "bot", id: bot } as const;
  const topicOf = (chat: string): Topic | undefined => untracked(page.value)?.topics.find((one) => one.topic.chat === chat)?.topic;

  const view = () => (
    <View testID={`bot-page:${bot}`} class="flex-1 bg-sheet">
      <Top back={from()} onBack={props.onBack} title={name} connection={connection} right={<RoundButton icon="plus" label={WORDS.newTopic} testID="new-topic" color={token("mid")} onPress={add} />} />
      <Problem line={problem} />
      <ReadFailed feed={page} />
      <Scroll testID="topic-list" class="flex-1" contentClass="px-5 pb-6">
        {() => {
          const shown = list();
          if (shown === undefined) return null;
          return (
            <View>
              <ChatEntry
                testID="topic-row:main"
                row={shown.main}
                first
                onPress={() => props.onOpen({ chat: props.opened.chat, title: WORDS.mainChat, owner, from: name(), main: true })}
              />
              {shown.tasks.count === 0 ? null : (
                <View>
                  <Heading testID="group:tasks" title={WORDS.tasks} count={shown.tasks.count} />
                  {shown.tasks.rows.map((row, at) => (
                    <TaskEntry row={row} first={at === 0} onPress={() => props.onOpen({ chat: row.chat, title: row.title, task: row.id, from: name() })} />
                  ))}
                  {shown.tasks.more === 0 ? null : (
                    <BaseButton
                      testID="more-tasks"
                      accessibilityLabel={`${WORDS.tasks} +${shown.tasks.more}`}
                      onPress={() => expanded.set(true)}
                      class="h-11 w-full flex-row items-center gap-1 border-t border-ink/9 focus-visible:ring-2 focus-visible:ring-now"
                    >
                      <Icon name="right" color={token("weak")} size={14} />
                      <Text class="text-sm font-medium text-mid">{`+${shown.tasks.more}`}</Text>
                    </BaseButton>
                  )}
                </View>
              )}
              <Heading testID="group:topics" title={WORDS.topics} count={shown.topics.count} />
              {shown.topics.rows.map((row, at) => (
                <ChatEntry
                  testID={`topic-row:${row.chat}`}
                  row={row}
                  first={at === 0}
                  mark={`telegram:${row.chat}`}
                  onPress={() => {
                    const topic = topicOf(row.chat);
                    if (topic !== undefined) props.onOpen(topicOpened(connection, topic));
                  }}
                />
              ))}
              {shown.topics.any ? null : <Text testID="topics-none" class="text-sm leading-5 text-weak">{WORDS.topicLine(name())}</Text>}
              {shown.scheduled.count === 0 ? null : (
                <View>
                  <Heading testID="group:scheduled" title={WORDS.scheduled} count={shown.scheduled.count} />
                  {shown.scheduled.rows.map((row, at) => (
                    <ScheduledEntry row={row} first={at === 0} onPress={() => props.onOpen({ chat: row.id, title: row.title, task: row.id, from: name(), scheduled: true })} />
                  ))}
                </View>
              )}
              {shown.closedTopics === 0 ? null : (
                <BaseButton
                  testID="closed-topics"
                  accessibilityLabel={`${STATE_WORDS.closed} ${shown.closedTopics}`}
                  onPress={() => props.onOpen({ chat: props.opened.chat, title: STATE_WORDS.closed, owner, from: name(), closedTopics: true })}
                  class="mt-5 h-[52px] w-full flex-row items-center gap-3 border-t border-ink/9 focus-visible:ring-2 focus-visible:ring-now"
                >
                  <Text class="flex-1 text-base text-mid">{STATE_WORDS.closed}</Text>
                  <Text testID="closed-count" class="text-base tabular-nums text-weak">{String(shown.closedTopics)}</Text>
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
        if (now === "chat") return untracked(props.chat);
        if (now === "list") return untracked(view);
        return (
          <View testID={`bot-page:${bot}`} class="flex-1 bg-sheet">
            <Top back={from()} onBack={props.onBack} title={name} connection={connection} />
          </View>
        );
      }}
    </View>
  );
}
