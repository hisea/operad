// The list of a bot's page (boards BotColumn, BotColumnTopic, BotColumnScheduled, BotColumnMany, BotColumnEmpty and
// BotColumnNarrow): Main, the open tasks, the topics and the scheduled tasks. One component for the column beside the
// chat and for the popover the name in the toolbar opens. What it holds and says is ../src/logic/botpage.ts.
import { signal, Text, token, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { JSX } from "nsh/types";
import type { BotList, ChatLine, ChatRow, ScheduledRow, TaskRow } from "../src/logic/botpage";
import { BUTTON_WEAK, MENU_BUTTON, MENU_NEAR, MENU_ON, menuWeak } from "../src/logic/menurow";
import { STATE_WORDS, WORDS } from "../src/logic/words";
import { FILL } from "./motion";
import { pulseOpacity } from "./pulse";
import { shadow } from "./raised";
import { TelegramMark, TopicMenu, type TopicMenuItem } from "./topics";
import { Icon } from "./ui";

/** What the list is given: what to show, which row is the open one, and what a press does. */
export interface BotListProps {
  readonly list: BotList;
  readonly bot: string;
  /** The bot's name, for the line of a bot with no topic. */
  readonly name: string;
  /** The open row: `main`, `topics`, `task:<chat>`, `topic:<chat>` or `scheduled:<id>`. */
  readonly selected: () => string;
  readonly onMain: () => void;
  readonly onTask: (row: TaskRow) => void;
  readonly onMoreTasks: () => void;
  readonly onTopic: (row: ChatRow) => void;
  readonly onAllTopics: () => void;
  readonly onNewTopic: () => void;
  readonly onScheduled: (row: ScheduledRow) => void;
  /** A topic's menu (Rename, Close topic). */
  readonly topicMenu: (row: ChatRow) => readonly TopicMenuItem[];
  /** The list stands on a `menu` ground (the popover), not on the sheet: its rows are highlighted as a menu's. */
  readonly onMenu: boolean;
}

const TITLE = "min-w-0 shrink text-sm leading-5 font-medium text-ink line-clamp-1";
const SMALL = "shrink-0 text-xs tabular-nums";
const LINE = "text-(length:--fs-ui-13) leading-[18px] text-mid line-clamp-1";

/** The classes of a row that is or is not the open one, on the sheet or on a menu. */
function rowStates(on: boolean, onMenu: boolean): string {
  if (onMenu) return on ? MENU_ON : MENU_BUTTON;
  return on ? "bg-lift" : "hover:bg-hov";
}

/** The grey of a row's time: a highlighted row of a menu needs the darker one. */
function timeTone(on: boolean, onMenu: boolean): string {
  if (!onMenu) return "text-weak";
  return on ? menuWeak(on) : BUTTON_WEAK;
}

/** One row: a button that is the whole row, raised while it is the open one. `after` stands over its right end. */
function ListRow(props: {
  readonly testID: string;
  readonly label: string;
  readonly on: () => boolean;
  readonly onPress: () => void;
  readonly children: JSX.Element;
  readonly menu?: readonly TopicMenuItem[] | undefined;
  readonly onMenu: boolean;
}) {
  const near = signal(false);
  const focused = signal(false);
  // On a menu, a row with a button of its own, and the ground under that button, are drawn from this one value: the
  // row's `hover:` ends where the pointer goes onto the button, and its `focus-visible:` is not the button's.
  const lit = (): string => (props.on() || focused() ? MENU_ON : near() ? MENU_NEAR : "");
  const ground = (): string => (props.onMenu && props.menu !== undefined ? lit() : rowStates(props.on(), props.onMenu));
  return (
    <View
      class="relative w-full"
      onMouseEnter={() => near.set(true)}
      onMouseLeave={() => near.set(false)}
      onFocusIn={() => focused.set(true)}
      onFocusOut={() => focused.set(false)}
    >
      <BaseButton
        testID={props.testID}
        accessibilityLabel={props.label}
        selected={props.on()}
        onPress={props.onPress}
        style={props.on() && !props.onMenu ? [FILL, { boxShadow: shadow("lift") }] : FILL}
        class={`group w-full flex-row items-start gap-[calc(var(--u)*10)] rounded-(--radius-12) px-[calc(var(--u)*12)] py-[calc(var(--u)*8)] focus-visible:ring-2 focus-visible:ring-now ${ground()}`}
      >
        {props.children}
      </BaseButton>
      {() =>
        props.menu !== undefined && (near() || focused()) ? (
          // The ground under the dots covers the row's time in the row's own colour: on a menu, the row's ink over `menu`.
          <View class={`absolute top-[calc(var(--u)*8)] right-[calc(var(--u)*8)] rounded-(--radius-6) ${props.onMenu ? "bg-menu" : "bg-hov"}`}>
            <View testID={`ground:${props.testID}`} class={`rounded-(--radius-6) ${props.onMenu ? lit() : ""}`}>
              <TopicMenu testID={`menu:${props.testID}`} row onMenu={props.onMenu} items={props.menu} />
            </View>
          </View>
        ) : null
      }
    </View>
  );
}

/** Working: the pulsing dot and the word. */
function Working() {
  const pulse = pulseOpacity(() => true);
  return (
    <View class="flex-row items-center gap-[calc(var(--u)*6)]">
      <View style={{ opacity: pulse }} class="size-1.5 shrink-0 rounded-[3px] bg-step" />
      <Text class={LINE}>{STATE_WORDS.working}</Text>
    </View>
  );
}

function Line(props: { readonly line: ChatLine | undefined }) {
  const { line } = props;
  if (line === undefined) return <View class="h-[18px]" />;
  if (line.kind === "working") return <Working />;
  if (line.kind === "waiting") {
    return (
      <View class="flex-row items-center gap-[calc(var(--u)*6)]">
        <Icon name={line.icon.name} color={token(line.icon.color)} mark={token("sheet")} size={14} />
        <Text class="text-(length:--fs-ui-13) leading-[18px] font-medium text-ink">{WORDS.waitingForYou}</Text>
      </View>
    );
  }
  return <Text class={LINE}>{line.text}</Text>;
}

/** Main and a topic: the title, the Telegram mark, the time, and the second line. */
function ChatEntry(props: { readonly testID: string; readonly row: ChatRow; readonly on: () => boolean; readonly onPress: () => void; readonly menu?: readonly TopicMenuItem[]; readonly onMenu: boolean }) {
  const { row } = props;
  return (
    <ListRow testID={props.testID} label={row.title} on={props.on} onPress={props.onPress} menu={props.menu} onMenu={props.onMenu}>
      <View class="min-w-0 flex-1 gap-0.5">
        <View class="flex-row items-center gap-[calc(var(--u)*8)]">
          <Text class={TITLE}>{row.title}</Text>
          {row.telegram ? <TelegramMark testID={`telegram:${props.testID}`} size={12} /> : null}
          <View class="flex-1" />
          {row.time === undefined ? null : <Text class={`${SMALL} ${timeTone(props.on(), props.onMenu)}`}>{row.time}</Text>}
        </View>
        <Line line={row.line} />
      </View>
    </ListRow>
  );
}

/** A group's heading with how many it has; Topics has its plus. */
function Heading(props: { readonly testID: string; readonly title: string; readonly count: number; readonly onAdd?: () => void; readonly onMenu: boolean }) {
  return (
    <View testID={props.testID} class="mt-[calc(var(--u)*8)] h-[calc(var(--u)*32)] flex-row items-center gap-[calc(var(--u)*8)] pr-[calc(var(--u)*6)] pl-[calc(var(--u)*12)]">
      <Text role="header" class="text-(length:--fs-ui-13) leading-[18px] font-semibold text-ink">{props.title}</Text>
      {props.count === 0 ? null : <Text testID={`${props.testID}:count`} class="text-xs tabular-nums text-weak">{String(props.count)}</Text>}
      <View class="flex-1" />
      {props.onAdd === undefined ? null : (
        <BaseButton
          testID="new-topic"
          accessibilityLabel={WORDS.newTopic}
          onPress={props.onAdd}
          style={FILL}
          class={`size-[calc(var(--u)*24)] shrink-0 items-center justify-center rounded-(--radius-8) ${props.onMenu ? MENU_BUTTON : "hover:bg-hov"} focus-visible:ring-2 focus-visible:ring-now`}
        >
          <Icon name="plus" color={token("mid")} size={14} />
        </BaseButton>
      )}
    </View>
  );
}

/** The row behind which the rest stand, and All topics: a short row with an arrow. `named` is what a screen reader says of a row that shows only a number. */
function ShortRow(props: { readonly testID: string; readonly label: string; readonly named?: string; readonly onPress: () => void; readonly on?: () => boolean; readonly opens?: boolean; readonly onMenu: boolean }) {
  return (
    <BaseButton
      testID={props.testID}
      accessibilityLabel={props.named ?? props.label}
      selected={props.on?.() ?? false}
      {...(props.opens === true ? { expanded: false } : {})}
      onPress={props.onPress}
      style={FILL}
      class={`h-[calc(var(--u)*32)] w-full flex-row items-center gap-[calc(var(--u)*4)] rounded-(--radius-10) px-[calc(var(--u)*12)] focus-visible:ring-2 focus-visible:ring-now ${rowStates(props.on?.() === true, props.onMenu)}`}
    >
      {props.opens === true ? <Icon name="right" color={token("weak")} size={14} /> : null}
      <Text class="min-w-0 flex-1 text-(length:--fs-ui-13) font-medium text-mid">{props.label}</Text>
      {props.opens === true ? null : <Icon name="right" color={token("weak")} size={14} />}
    </BaseButton>
  );
}

export function BotListView(props: BotListProps): JSX.Element {
  const { list } = props;
  const on = (key: string) => (): boolean => props.selected() === key;
  return (
    <View testID={`bot-list:${props.bot}`} class="w-full gap-0.5">
      <ChatEntry onMenu={props.onMenu} testID="bot-row:main" row={list.main} on={on("main")} onPress={props.onMain} />
      {list.tasks.count === 0 ? null : (
        <View class="gap-0.5">
          <Heading onMenu={props.onMenu} testID="group:tasks" title={WORDS.tasks} count={list.tasks.count} />
          {list.tasks.rows.map((row) => (
            <ListRow onMenu={props.onMenu} testID={`bot-row:task:${row.id}`} label={row.title} on={on(`task:${row.chat}`)} onPress={() => props.onTask(row)}>
              <View class="h-5 shrink-0 justify-center">
                <Icon name={row.icon.name} color={token(row.icon.color)} mark={token("sheet")} size={14} />
              </View>
              <View class="min-w-0 flex-1 gap-0.5">
                <View class="flex-row items-center gap-[calc(var(--u)*8)]">
                  <Text class={TITLE}>{row.title}</Text>
                  <View class="flex-1" />
                  {row.time === undefined ? null : <Text class={`${SMALL} ${timeTone(props.selected() === `task:${row.chat}`, props.onMenu)}`}>{row.time}</Text>}
                </View>
                <Text testID={`line:${row.id}`} class={LINE}>{row.line}</Text>
              </View>
            </ListRow>
          ))}
          {list.tasks.more === 0 ? null : <ShortRow onMenu={props.onMenu} testID="bot-row:more" label={`+${list.tasks.more}`} named={`${WORDS.tasks} +${list.tasks.more}`} opens onPress={props.onMoreTasks} />}
        </View>
      )}
      <View class="gap-0.5">
        <Heading onMenu={props.onMenu} testID="group:topics" title={WORDS.topics} count={list.topics.count} onAdd={props.onNewTopic} />
        {list.topics.rows.map((row) => (
          <ChatEntry onMenu={props.onMenu} testID={`bot-row:topic:${row.chat}`} row={row} on={on(`topic:${row.chat}`)} onPress={() => props.onTopic(row)} menu={props.topicMenu(row)} />
        ))}
        {list.topics.any ? (
          <ShortRow onMenu={props.onMenu} testID="bot-row:all-topics" label={WORDS.allTopics} on={on("topics")} onPress={props.onAllTopics} />
        ) : (
          <Text testID="topics-none" class="px-[calc(var(--u)*12)] text-(length:--fs-ui-13) leading-[19px] text-weak">{WORDS.topicLine(props.name)}</Text>
        )}
      </View>
      {list.scheduled.count === 0 ? null : (
        <View class="gap-0.5">
          <Heading onMenu={props.onMenu} testID="group:scheduled" title={WORDS.scheduled} count={list.scheduled.count} />
          {list.scheduled.rows.map((row) => (
            <ListRow onMenu={props.onMenu} testID={`bot-row:scheduled:${row.id}`} label={row.title} on={on(`scheduled:${row.id}`)} onPress={() => props.onScheduled(row)}>
              <View class="h-5 shrink-0 justify-center">
                <Icon name="clock" color={token("weak")} size={14} />
              </View>
              <View class="min-w-0 flex-1 gap-0.5">
                <Text class={TITLE}>{row.title}</Text>
                <View class="min-h-[18px] flex-row items-center gap-[calc(var(--u)*8)]">
                  {row.when === undefined ? null : <Text testID={`when:${row.id}`} class="shrink-0 text-(length:--fs-ui-13) leading-[18px] text-mid">{row.when}</Text>}
                  <View class="flex-1" />
                  {row.result === undefined ? null : (
                    <View testID={`result:${row.id}`} class="min-w-0 shrink flex-row items-center gap-[calc(var(--u)*6)]">
                      <Icon name={row.result.icon.name} color={token(row.result.icon.color)} mark={token("sheet")} size={12} />
                      <Text class={`min-w-0 shrink text-xs tabular-nums line-clamp-1 ${row.result.waits ? "font-medium text-ink" : "text-mid"}`}>{row.result.text}</Text>
                    </View>
                  )}
                </View>
              </View>
            </ListRow>
          ))}
        </View>
      )}
    </View>
  );
}
