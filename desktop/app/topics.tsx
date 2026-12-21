// A bot's topics on the sheet (boards BotTopic, BotTopicDark, BotTopicNew, BotTopicMenu, BotTopicRename and
// BotTopicsAll): a topic's page is its chat under a toolbar that says the bot and the topic, with Settings and the
// "⋯" menu (Rename, Close topic); Rename edits the title in place with Cancel and Save. A topic with nothing said yet
// says what a topic is. The All topics page lists them in two groups, Open and Closed, a closed one with "Open again".
// Every request is the generated client's; which topics there are is the app's (App.tsx), read again on each change.
import { Image, Scroll, signal, Text, token, View } from "nsh";
import { Button as BaseButton, Input, Menu, MenuItem } from "nsh/base";
import type { JSX } from "nsh/types";
import type { OperadClient, Topic } from "../src/api/operad-api";
import { messageOf } from "../src/logic/host";
import { iconSource } from "../src/logic/icons";
import { ago } from "../src/logic/steps";
import { ICON_END_SHIFT, scaled } from "../src/logic/toolbaredge";
import { titleToSave, topicGroups, topicTitle } from "../src/logic/topics";
import { STATE_WORDS, WORDS } from "../src/logic/words";
import { ChatPage } from "./chat";
import { FILL, popupMotion } from "./motion";
import type { ChatOrigin, Route } from "./pages";
import { shadow } from "./raised";
import { interfaceScale } from "./scale";
import { Button, edgeOn, Icon, IconButton, Problem, Sheet, Title, Toolbar } from "./ui";

/** One choice of a topic's "⋯" menu. */
export interface TopicMenuItem {
  readonly id: "rename" | "close" | "new";
  readonly label: string;
  readonly onSelect: () => void;
}

/** The "⋯" menu of a topic or of a bot's chat: 26 in a row (`sm`), 28 in a toolbar, the menu 190 wide under it. */
export function TopicMenu(props: {
  readonly testID: string;
  readonly items: readonly TopicMenuItem[];
  readonly sm?: boolean;
  /** At the right end of a toolbar: the dots end on its edge. */
  readonly edge?: boolean;
  /** Smaller, in a sidebar row: 20, as the board's. */
  readonly row?: boolean;
}) {
  const size = props.row === true ? "size-[calc(var(--u)*20)] rounded-(--radius-6)" : props.sm === true ? "size-(--size-control-sm) rounded-full" : "size-(--size-control) rounded-full";
  return (
    <Menu
      placement="bottom"
      align="end"
      offset={4}
      popupClass="w-[190px] rounded-(--radius-16) bg-menu p-[calc(var(--u)*6)]"
      popupStyle={popupMotion("bottom", "end").popupStyle}
      popupStartingStyle={popupMotion("bottom", "end").popupStartingStyle}
      popupEndingStyle={popupMotion("bottom", "end").popupEndingStyle}
      trigger={
        <BaseButton
          testID={props.testID}
          accessibilityLabel="…"
          style={edgeOn(props.edge) ? [FILL, { marginRight: scaled(ICON_END_SHIFT, interfaceScale()) }] : FILL}
          class={`${size} shrink-0 items-center justify-center hover:bg-fill focus-visible:ring-2 focus-visible:ring-now`}
        >
          <Icon name="more" color={token(props.row === true ? "mid" : "weak")} size={props.row === true ? 14 : 16} />
        </BaseButton>
      }
    >
      {props.items.map((item) => (
        <MenuItem
          testID={`${props.testID}:${item.id}`}
          onSelect={item.onSelect}
          style={FILL}
          class="w-full rounded-(--radius-8) px-[calc(var(--u)*10)] py-[calc(var(--u)*8)] hover:bg-fill focus:bg-fill"
        >
          <Text class="text-(length:--fs-ui-13) leading-[18px] text-ink">{item.label}</Text>
        </MenuItem>
      ))}
    </Menu>
  );
}

/** The small paper plane after a topic's name that came from Telegram; a screen reader says "From Telegram". */
export function TelegramMark(props: { readonly testID?: string; readonly size?: 12 | 14 }) {
  const size = props.size ?? 14;
  return (
    <Image
      testID={props.testID ?? "from-telegram"}
      role="image"
      accessibilityLabel={WORDS.fromTelegram}
      src={iconSource("plane", token("weak"))}
      class={size === 12 ? "size-3 shrink-0" : "size-3.5 shrink-0"}
    />
  );
}

/** "From Telegram" with its plane, beside an opened topic's title and in a row of the All topics page. */
function FromTelegram(props: { readonly testID: string }) {
  return (
    <View testID={props.testID} class="shrink-0 flex-row items-center gap-[calc(var(--u)*6)]">
      <Icon name="plane" color={token("weak")} size={12} />
      <Text class="text-xs text-weak">{WORDS.fromTelegram}</Text>
    </View>
  );
}

/** The bot's name, the slash and what is open after it: the toolbar of a topic and of the All topics page. */
function Crumb(props: { readonly bot: string; readonly onBot: () => void; readonly children?: JSX.Element }) {
  return (
    <View class="min-w-0 flex-1 flex-row items-center gap-[calc(var(--u)*4)]">
      <BaseButton testID="crumb-bot" accessibilityLabel={props.bot} onPress={props.onBot} style={FILL} class="shrink-0 rounded-(--radius-6) focus-visible:ring-2 focus-visible:ring-now">
        <Text class="text-(length:--fs-ui-13) text-weak">{props.bot}</Text>
      </BaseButton>
      <Text class="mx-[calc(var(--u)*4)] text-(length:--fs-ui-13) text-faint">/</Text>
      {props.children}
    </View>
  );
}

/** What a topic page and the All topics page need of the app. */
export interface TopicPageProps {
  readonly client: OperadClient;
  readonly go: (route: Route) => void;
  readonly bot: string;
  /** The bot's name as the app shows it. */
  readonly name: string;
  /** The id of the bot's own chat. */
  readonly botChat: string;
  /** The bot's topics as the app read them last; undefined before the first read. */
  readonly topics: () => readonly Topic[] | undefined;
  /** Reads the topics again after a change made here. */
  readonly reload: () => void;
}

/** A topic's Rename and Close topic, from its menu anywhere: Rename opens its page with the title in edit. */
export function topicItems(props: Pick<TopicPageProps, "client" | "go" | "bot" | "name" | "reload">, topic: Topic, after?: () => void): readonly TopicMenuItem[] {
  return [
    { id: "rename", label: WORDS.rename, onSelect: () => props.go({ page: "topic", bot: props.bot, name: props.name, chat: topic.chat, rename: true }) },
    {
      id: "close",
      label: WORDS.closeTopic,
      onSelect: () =>
        void props.client.closeTopic(topic.chat).then(
          () => {
            props.reload();
            after?.();
          },
          () => props.reload(),
        ),
    },
  ];
}

/** One topic of a bot: its chat, under a toolbar with the bot, the topic and its menu. */
export function TopicPage(props: TopicPageProps & {
  readonly chat: string;
  /** The page opens with the title in edit (Rename in a menu elsewhere). */
  readonly rename?: boolean;
  /** Cancel or a successful Save ended a rename. */
  readonly onRenameEnd?: () => void;
  readonly onConnectionChange?: ChatPageConnection;
  readonly ownerName?: ChatPageOwnerName;
  readonly onQuestionClosed?: (chat: string, question: string) => void;
}) {
  const editing = signal(props.rename === true);
  const draft = signal("");
  const problem = signal<string | undefined>(undefined);
  const topic = (): Topic | undefined => props.topics()?.find((one) => one.chat === props.chat);
  const shownTitle = (): string => {
    const now = topic();
    return now === undefined ? WORDS.newTopic : topicTitle(now);
  };
  if (props.rename === true) draft.set(topic()?.title ?? "");
  const startRename = (): void => {
    draft.set(topic()?.title ?? "");
    problem.set(undefined);
    editing.set(true);
  };
  const endRename = (): void => {
    editing.set(false);
    props.onRenameEnd?.();
  };
  const save = (): void => {
    const title = titleToSave(draft());
    if (title === undefined) return;
    props.client.renameTopic(props.chat, { title }).then(
      () => {
        endRename();
        props.reload();
      },
      (error: unknown) => problem.set(messageOf(error)),
    );
  };
  const bot: Route = { page: "bot", bot: props.bot, name: props.name, chat: props.botChat };
  const from: ChatOrigin = { page: "topic", bot: props.bot, name: props.name, chat: props.chat };
  return (
    <Sheet>
      <View testID={`topic:${props.chat}`} class="flex-1 min-h-0">
        {() =>
          editing() ? (
            <Toolbar
              edge
              testID="toolbar"
              actions={
                <View class="flex-row gap-[calc(var(--u)*6)]">
                  <Button label={WORDS.cancel} testID="rename-cancel" kind="fill" onPress={endRename} />
                  <Button label={WORDS.save} testID="rename-save" kind="pri" disabled={titleToSave(draft()) === undefined} onPress={save} />
                </View>
              }
            >
              <Crumb bot={props.name} onBot={() => props.go(bot)}>
                <View testID="rename-field" class="h-(--size-control) min-w-[220px] flex-1 justify-center rounded-(--radius-8) bg-sheet px-[calc(var(--u)*10)] ring-2 ring-now">
                  <Input
                    testID="rename-input"
                    accessibilityLabel={WORDS.rename}
                    autoFocus
                    value={draft()}
                    onChange={({ value }) => draft.set(value)}
                    onSubmit={save}
                    class="text-(length:--fs-ui-14) font-semibold text-ink"
                  />
                </View>
              </Crumb>
            </Toolbar>
          ) : (
            <Toolbar
              edge
              testID="toolbar"
              actions={
                <View class="flex-row items-center gap-[calc(var(--u)*4)]">
                  <IconButton icon="gear" label={WORDS.settings} testID={`settings:${props.bot}`} onPress={() => props.go({ page: "botsettings", bot: props.bot, name: props.name, chat: props.botChat })} />
                  <TopicMenu
                    testID={`topic-menu:${props.chat}`}
                    edge
                    items={[
                      { id: "rename", label: WORDS.rename, onSelect: startRename },
                      ...topicItems(props, topic() ?? { chat: props.chat, bot: props.bot, lastAt: 0, fromTelegram: false, closed: false }, () => props.go(bot)).filter((item) => item.id === "close"),
                    ]}
                  />
                </View>
              }
            >
              <Crumb bot={props.name} onBot={() => props.go(bot)}>
                <Text testID="topic-title" class="min-w-0 shrink text-(length:--fs-ui-14) leading-[18px] font-semibold text-ink line-clamp-1">
                  {shownTitle()}
                </Text>
                {topic()?.fromTelegram === true ? (
                  <View class="ml-[calc(var(--u)*10)]">
                    <FromTelegram testID="topic-from-telegram" />
                  </View>
                ) : null}
              </Crumb>
            </Toolbar>
          )
        }
        {() => {
          const line = problem();
          return line === undefined ? null : (
            <View class="px-[calc(var(--u)*32)]">
              <Problem text={line} />
            </View>
          );
        }}
        <ChatPage
          client={props.client}
          chat={props.chat}
          go={props.go}
          bare
          opensFrom={from}
          empty={() => (
            <View testID="topic-empty" class="flex-1 items-center justify-center gap-[calc(var(--u)*6)] px-[calc(var(--u)*32)]">
              <Text class="text-(length:--fs-ui-15) leading-[22px] font-semibold text-ink">{shownTitle()}</Text>
              <Text class="max-w-[420px] text-center text-(length:--fs-ui-13) leading-[19px] text-weak">{WORDS.topicLine(props.name)}</Text>
            </View>
          )}
          {...(props.ownerName === undefined ? {} : { ownerName: props.ownerName })}
          {...(props.onConnectionChange === undefined ? {} : { onConnectionChange: props.onConnectionChange })}
          {...(props.onQuestionClosed === undefined ? {} : { onQuestionClosed: props.onQuestionClosed })}
        />
      </View>
    </Sheet>
  );
}

type ChatPageOwnerName = NonNullable<Parameters<typeof ChatPage>[0]["ownerName"]>;
type ChatPageConnection = NonNullable<Parameters<typeof ChatPage>[0]["onConnectionChange"]>;

/** One row of the All topics page: title, last line, the Telegram mark, the time, and the menu or "Open again". */
function TopicRow(props: TopicPageProps & { readonly topic: Topic; readonly first: boolean }) {
  const { topic } = props;
  return (
    <View testID={`topic-row:${topic.chat}`} class={`flex-row items-center gap-[calc(var(--u)*16)] ${props.first ? "" : "border-t border-edge"}`}>
      <BaseButton
        testID={`open-topic:${topic.chat}`}
        accessibilityLabel={topicTitle(topic)}
        onPress={() => props.go({ page: "topic", bot: props.bot, name: props.name, chat: topic.chat })}
        style={FILL}
        class="min-h-[calc(var(--u)*52)] min-w-0 flex-1 flex-row items-center gap-[calc(var(--u)*16)] rounded-(--radius-8) focus-visible:ring-2 focus-visible:ring-now"
      >
        <View class="min-w-0 flex-1">
          <Text class={`text-sm leading-5 font-medium line-clamp-1 ${topic.closed ? "text-mid" : "text-ink"}`}>{topicTitle(topic)}</Text>
          {topic.lastLine === undefined ? null : <Text class="text-(length:--fs-ui-13) leading-[18px] text-weak line-clamp-1">{topic.lastLine}</Text>}
        </View>
        <View class="w-[calc(var(--u)*120)] shrink-0">{topic.fromTelegram ? <FromTelegram testID={`row-from-telegram:${topic.chat}`} /> : null}</View>
        <Text class="w-[calc(var(--u)*110)] shrink-0 text-xs tabular-nums text-weak">{ago(Date.now(), topic.lastAt)}</Text>
      </BaseButton>
      <View class="w-[calc(var(--u)*96)] shrink-0 flex-row justify-end">
        {topic.closed ? (
          <Button
            label={WORDS.openAgain}
            testID={`open-again:${topic.chat}`}
            sm
            kind="fill"
            onPress={() => void props.client.openTopic(topic.chat).then(() => props.reload(), () => props.reload())}
          />
        ) : (
          <TopicMenu testID={`topic-menu:${topic.chat}`} sm items={topicItems(props, topic)} />
        )}
      </View>
    </View>
  );
}

/** A group of the All topics page: its heading with the count, and the rows in a card. */
function TopicGroup(props: TopicPageProps & { readonly title: string; readonly testID: string; readonly list: readonly Topic[] }) {
  if (props.list.length === 0) return null;
  return (
    <View testID={props.testID}>
      <View class="flex-row items-baseline gap-[calc(var(--u)*8)] px-[calc(var(--u)*4)] pt-[calc(var(--u)*24)] pb-[calc(var(--u)*8)]">
        <Text role="header" class="text-sm leading-[18px] font-semibold text-ink">{props.title}</Text>
        <Text class="text-sm tabular-nums text-weak">{String(props.list.length)}</Text>
      </View>
      <View testID={`card:${props.testID}`} style={{ boxShadow: shadow("card") }} class="rounded-(--radius-16) bg-lift px-[calc(var(--u)*16)] py-[calc(var(--u)*2)]">
        {props.list.map((topic, at) => (
          <TopicRow {...props} topic={topic} first={at === 0} />
        ))}
      </View>
    </View>
  );
}

/** Makes a topic of the bot and opens it. */
export function newTopic(props: Pick<TopicPageProps, "client" | "go" | "bot" | "name" | "reload">, onRefusal?: (line: string) => void): void {
  props.client.makeTopic(props.bot).then(
    (topic) => {
      props.reload();
      props.go({ page: "topic", bot: props.bot, name: props.name, chat: topic.chat });
    },
    (error: unknown) => onRefusal?.(messageOf(error)),
  );
}

/** The All topics page of a bot: "Topics", "New topic", and the groups Open and Closed. */
export function TopicsPage(props: TopicPageProps) {
  const problem = signal<string | undefined>(undefined);
  return (
    <Sheet>
      <View testID={`topics:${props.bot}`} class="flex-1 min-h-0">
        <Toolbar edge testID="toolbar">
          <Crumb bot={props.name} onBot={() => props.go({ page: "bot", bot: props.bot, name: props.name, chat: props.botChat })}>
            <Text class="text-(length:--fs-ui-14) leading-[18px] font-semibold text-ink">{WORDS.topics}</Text>
          </Crumb>
        </Toolbar>
        <Scroll class="flex-1 min-h-0" contentClass="w-full px-[calc(var(--u)*32)] pt-[calc(var(--u)*8)] pb-[calc(var(--u)*32)]">
          <View class="w-full max-w-(--size-chat-column) self-center">
            <View class="flex-row items-center gap-[calc(var(--u)*20)]">
              <View class="min-w-0 flex-1">
                <Title text={WORDS.topics} />
              </View>
              <Button label={WORDS.newTopic} testID="topics-new" kind="fill" onPress={() => newTopic(props, (line) => problem.set(line))} />
            </View>
            {() => {
              const line = problem();
              return line === undefined ? null : <Problem text={line} />;
            }}
            {() => {
              const groups = topicGroups(props.topics() ?? []);
              return (
                <View>
                  <TopicGroup {...props} title={WORDS.openTopics} testID="topics-open" list={groups.open} />
                  <TopicGroup {...props} title={STATE_WORDS.closed} testID="topics-closed" list={groups.closed} />
                </View>
              );
            }}
          </View>
        </Scroll>
      </View>
    </Sheet>
  );
}
