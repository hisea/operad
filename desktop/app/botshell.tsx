// A bot's page (boards BotColumn, BotColumnTopic, BotColumnScheduled, BotColumnMany, BotColumnEmpty, BotColumnNarrow):
// inside one sheet, the list of its chats and tasks in a column, and beside it what is open: its own chat, a topic, All
// topics, a task's chat or a scheduled task. The column is made once for a bot, so a press on a row changes only what is
// beside it. In a narrow window there is no column, and the name in the toolbar opens the same list in a popover.
import { computed, Scroll, signal, Text, token, untracked, View } from "nsh";
import { Button as BaseButton, Popover } from "nsh/base";
import type { JSX } from "nsh/types";
import type { BotPage, OperadClient, Owner, Topic } from "../src/api/operad-api";
import { botList, cannotGiveBotPage, type BotList, type ChatRow } from "../src/logic/botpage";
import { touchesTasks, type Change } from "../src/logic/changes";
import type { FollowState } from "../src/logic/chatstate";
import { WORDS } from "../src/logic/words";
import { botPicture } from "./botavatar";
import { BotListView } from "./botlist";
import { ChatPage } from "./chat";
import { FILL, popupMotion } from "./motion";
import { isNarrow, LinkBack, load, ListColumn, type Back, type ChatOrigin, type Route } from "./pages";
import { ScheduledTaskPage } from "./scheduled";
import { newTopic, TopicMenu, topicItems, TopicPage, TopicsPage, type TopicMenuItem } from "./topics";
import { FRAME, IconButton, LoadFailed, Problem, Toolbar, Weak, Icon } from "./ui";

/** What stands after the bot's name in a toolbar: a title, or an element of its own (a task's id, a field). */
export interface CrumbAfter {
  readonly title?: (() => string) | undefined;
  readonly titleID?: string | undefined;
  readonly element?: (() => JSX.Element) | undefined;
}

export type Crumb = (after?: CrumbAfter) => JSX.Element;

export interface BotShellProps {
  readonly client: OperadClient;
  readonly bot: string;
  /** The bot's name as the app shows it. */
  readonly name: () => string;
  /** The id of the bot's own chat. */
  readonly botChat: () => string;
  /** The open page, one of this bot's. */
  readonly route: () => Route;
  /** Whether a route is a page of this bot: the sheet draws nothing for another on the way out. */
  readonly ofThisBot: (route: Route) => boolean;
  readonly go: (route: Route) => void;
  /** The bot's topics, open and closed, for the pages of one and of all; undefined before the first read. */
  readonly topics: () => readonly Topic[] | undefined;
  readonly reloadTopics: () => void;
  readonly sidebarClosed: () => boolean;
  readonly saveListWidth: (width: number) => void;
  readonly ownerName: (owner: Owner) => string;
  readonly onConnectionChange: (state: FollowState) => void;
  readonly onQuestionClosed: (chat: string, question: string) => void;
  readonly reset: () => number;
  /** The way back of the bot's page when a link in a message opened it. */
  readonly backOf: (route: Route) => Back | undefined;
  readonly chatProps: (route: Extract<Route, { readonly page: "chat" }>) => Partial<Parameters<typeof ChatPage>[0]>;
}

/** The open row of the list for a route. */
function selectedOf(route: Route, botChat: string): string {
  if (route.page === "topic") return `topic:${route.chat}`;
  if (route.page === "topics") return "topics";
  if (route.page === "scheduled") return `scheduled:${route.task}`;
  if (route.page === "chat" && route.chat !== botChat) return `task:${route.chat}`;
  return "main";
}

export function BotShell(props: BotShellProps) {
  const relevant = (change: Change): boolean =>
    touchesTasks(change, { bot: props.bot }) || change.events.some((event) => (event.type === "topics" && event.bot === props.bot) || event.type === "question");
  const page = load<BotPage | null>(
    () =>
      props.client.readBotPage(props.bot).then(
        (value) => value,
        (error: unknown) => {
          if (cannotGiveBotPage(error)) return null;
          throw error;
        },
      ),
    { relevant },
  );
  const expanded = signal(false);
  const problem = signal<string | undefined>(undefined);
  const missing = (): boolean => {
    const now = page.loaded();
    return now.state === "loaded" && now.value === null;
  };
  const list = computed((): BotList | undefined => {
    const now = page.loaded();
    return now.state === "loaded" && now.value !== null ? botList(now.value, { now: Date.now(), expanded: expanded() }) : undefined;
  });
  const selected = (): string => selectedOf(props.route(), props.botChat());
  const main = (): Extract<Route, { readonly page: "bot" }> => ({ page: "bot", bot: props.bot, name: props.name(), chat: props.botChat() });
  const origin = (): ChatOrigin => {
    const now = untracked(props.route);
    const from = now.page === "bot" ? now.from : undefined;
    return { page: "bot", bot: props.bot, name: props.name(), chat: props.botChat(), ...(from === undefined ? {} : { from }) };
  };
  const reload = (): void => {
    page.refresh();
    props.reloadTopics();
  };
  const topicContext = () => ({
    client: props.client,
    go: props.go,
    bot: props.bot,
    name: props.name(),
    botChat: props.botChat(),
    topics: props.topics,
    reload,
  });

  /**
   * The list, or why there is none. In the popover too a row only goes where it leads: the page beside is made again with
   * its toolbar, and the popover goes with the old one. A refused New topic stays and says why.
   */
  const listBody = (onMenu: boolean): JSX.Element => {
    const topicOf = (row: ChatRow): Topic => ({ chat: row.chat, bot: props.bot, lastAt: 0, fromTelegram: row.telegram, closed: false });
    return (
      <View class="w-full">
        {() => {
          const line = problem();
          return line === undefined ? null : <Problem text={line} />;
        }}
        {() => {
          const now = page.loaded();
          if (now.state === "failed") return <LoadFailed testID="load-error" retryTestID="retry-load" text={now.message} onRetry={page.reload} />;
          if (now.state === "loaded" && now.value === null) return null;
          const shown = list();
          if (shown === undefined) return <Weak text="…" />;
          return (
            <BotListView
              onMenu={onMenu}
              list={shown}
              bot={props.bot}
              name={props.name()}
              selected={selected}
              onMain={() => props.go(main())}
              onTask={(row) => props.go({ page: "chat", chat: row.chat, from: origin() })}
              onMoreTasks={() => expanded.set(true)}
              onTopic={(row) => props.go({ page: "topic", bot: props.bot, name: props.name(), chat: row.chat })}
              onAllTopics={() => props.go({ page: "topics", bot: props.bot, name: props.name() })}
              onNewTopic={() => {
                problem.set(undefined);
                newTopic(topicContext(), (refusal) => problem.set(refusal));
              }}
              onScheduled={(row) => props.go({ page: "scheduled", task: row.id, bot: props.bot })}
              topicMenu={(row) =>
                topicItems(topicContext(), topicOf(row), () => {
                  // The closed topic leaves the list: its own page goes back to the bot's.
                  if (untracked(selected) === `topic:${row.chat}`) props.go(main());
                })
              }
            />
          );
        }}
      </View>
    );
  };

  /** The name in a toolbar: in a narrow window it is the button that opens the list. */
  const crumb: Crumb = (after) => {
    const slash = <Text class="mx-[calc(var(--u)*4)] text-(length:--fs-ui-13) text-faint">/</Text>;
    const title = (): JSX.Element | null =>
      after?.title === undefined ? null : (
        <Text testID={after.titleID} class="min-w-0 shrink text-(length:--fs-ui-14) leading-[18px] font-semibold text-ink line-clamp-1">
          {after.title()}
        </Text>
      );
    const rest = (): JSX.Element | null => {
      if (after?.element !== undefined) return after.element();
      return title();
    };
    /** The bot's picture, before its name where that name is the title: the bot's own chat (board PixelGameApp). */
    const picture = (): JSX.Element | null => {
      if (after !== undefined) return null;
      const drawn = botPicture(props.bot, "bust");
      // 12 to the name, as on the board: 8 here and the row's gap.
      return drawn === null ? null : <View class="mr-[calc(var(--u)*8)] shrink-0">{drawn}</View>;
    };
    return (
      <View class="min-w-0 flex-1 flex-row items-center gap-[calc(var(--u)*4)]">
        {() => {
          if (isNarrow() && !missing()) {
            const open = signal(false);
            const inside = after?.element === undefined;
            return (
              <View class="min-w-0 flex-1 flex-row items-center gap-[calc(var(--u)*4)]">
                <Popover
                  placement="bottom"
                  align="start"
                  offset={4}
                  open={open()}
                  onOpenChange={(event) => open.set(event.open)}
                  popupClass="w-[324px] max-h-[560px] rounded-(--radius-16) bg-menu p-[calc(var(--u)*6)]"
                  popupStyle={popupMotion("bottom", "start").popupStyle}
                  popupStartingStyle={popupMotion("bottom", "start").popupStartingStyle}
                  popupEndingStyle={popupMotion("bottom", "start").popupEndingStyle}
                  trigger={
                    <BaseButton
                      testID="bot-name"
                      accessibilityLabel={props.name()}
                      expanded={open()}
                      style={FILL}
                      class={`h-[calc(var(--u)*30)] min-w-0 shrink flex-row items-center gap-[calc(var(--u)*6)] rounded-(--radius-8) pr-[calc(var(--u)*8)] pl-[calc(var(--u)*10)] focus-visible:ring-2 focus-visible:ring-now ${open() ? "bg-fill" : "hover:bg-fill"}`}
                    >
                      {picture}
                      <Text testID="crumb" class={`shrink-0 text-(length:--fs-ui-13) ${after === undefined ? "font-semibold text-ink" : "text-weak"}`}>{props.name()}</Text>
                      {inside && after !== undefined ? slash : null}
                      {inside ? title() : null}
                      <Icon name="down" color={token("weak")} size={12} />
                    </BaseButton>
                  }
                >
                  <View testID="bot-popover" role="dialog" accessibilityLabel={props.name()} class="min-h-0 shrink">
                    <Scroll class="-m-[calc(var(--u)*2)] min-h-0 shrink" contentClass="w-full p-[calc(var(--u)*2)]">
                      {listBody(true)}
                    </Scroll>
                  </View>
                </Popover>
                {inside ? null : slash}
                {inside ? null : rest()}
              </View>
            );
          }
          if (after === undefined) {
            return (
              <>
                {picture}
                <Text testID="crumb" class="text-(length:--fs-ui-14) leading-[18px] font-semibold text-ink">{props.name()}</Text>
              </>
            );
          }
          return (
            <View class="min-w-0 flex-1 flex-row items-center gap-[calc(var(--u)*4)]">
              <BaseButton testID="crumb-bot" accessibilityLabel={props.name()} onPress={() => props.go(main())} style={FILL} class="shrink-0 rounded-(--radius-6) focus-visible:ring-2 focus-visible:ring-now">
                <Text testID="crumb" class="text-(length:--fs-ui-13) text-weak">{props.name()}</Text>
              </BaseButton>
              {slash}
              {rest()}
            </View>
          );
        }}
      </View>
    );
  };

  /** What the "⋯" of the bot's chat offers: New topic while the server cannot give the page, and Tasks. */
  const ownMenu = (): readonly TopicMenuItem[] => [
    ...(missing()
      ? [
          {
            id: "new" as const,
            label: WORDS.newTopic,
            onSelect: () => {
              problem.set(undefined);
              newTopic(topicContext(), (refusal) => problem.set(refusal));
            },
          },
        ]
      : []),
    { id: "tasks", label: WORDS.tasks, onSelect: () => props.go({ page: "tasks", bot: props.bot }) },
  ];

  /** The bot's own chat under its toolbar: the name, Settings and "⋯". */
  const own = (): JSX.Element => (
    <View testID={`bot-chat:${props.bot}`} class="flex-1 min-h-0">
      <Toolbar
        edge
        testID="toolbar"
        actions={
          <View class="flex-row items-center gap-[calc(var(--u)*4)]">
            <IconButton icon="gear" label={WORDS.settings} testID={`settings:${props.bot}`} onPress={() => props.go({ page: "botsettings", bot: props.bot, name: props.name(), chat: props.botChat() })} />
            {() => <TopicMenu testID={`bot-menu:${props.bot}`} edge items={ownMenu()} />}
          </View>
        }
      >
        <LinkBack back={props.backOf(untracked(props.route))} />
        {crumb()}
      </Toolbar>
      {() => {
        if (!missing()) return null;
        const line = problem();
        return line === undefined ? null : (
          <View class="px-[calc(var(--u)*32)]">
            <Problem text={line} />
          </View>
        );
      }}
      <ChatPage
        client={props.client}
        chat={props.botChat()}
        go={props.go}
        bare
        opensFrom={origin()}
        ownerName={props.ownerName}
        onConnectionChange={props.onConnectionChange}
        onQuestionClosed={props.onQuestionClosed}
      />
    </View>
  );

  const detail = (): JSX.Element => (
    <View testID="detail" class="flex-1 min-w-0 min-h-0 flex-col">
      {() => {
        const now = props.route();
        if (!props.ofThisBot(now)) return null;
        return untracked(() => {
          if (now.page === "topic") {
            return (
              <TopicPage
                {...topicContext()}
                chat={now.chat}
                crumb={crumb}
                {...(now.rename === true ? { rename: true } : {})}
                onConnectionChange={props.onConnectionChange}
                ownerName={props.ownerName}
                onQuestionClosed={props.onQuestionClosed}
              />
            );
          }
          if (now.page === "topics") return <TopicsPage {...topicContext()} crumb={crumb} />;
          if (now.page === "scheduled") return <ScheduledTaskPage client={props.client} id={now.task} scope={{ bot: props.bot }} go={props.go} crumb={crumb} home={main()} />;
          if (now.page === "chat" && now.chat !== props.botChat()) return <ChatPage client={props.client} chat={now.chat} go={props.go} crumb={crumb} {...props.chatProps(now)} />;
          return own();
        });
      }}
    </View>
  );

  return (
    <View testID="sheet" class={`${FRAME.sheet} flex-row`}>
      {() =>
        isNarrow() || missing() ? null : (
          <ListColumn heading={props.name()} bare testID="bot-column" sidebarClosed={props.sidebarClosed} saveListWidth={props.saveListWidth}>
            <Scroll testID="bot-column-scroll" class="-mt-[calc(var(--u)*2)] flex-1 min-h-0" contentClass="w-full px-[calc(var(--u)*8)] pt-[calc(var(--u)*2)] pb-[calc(var(--u)*12)]">
              {listBody(false)}
            </Scroll>
          </ListColumn>
        )
      }
      {detail()}
    </View>
  );
}
