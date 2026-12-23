// The Inbox (boards Main, InboxPaper, InboxDark, InboxPaperDark, InboxEmpty,
// InboxOff): what waits for the person in two kinds of group, a project's or a
// bot's name over its rows. A row has the state icon, the title and the time,
// two lines of text, and the step bars with what waits. With nothing waiting
// the page says so and lists the working tasks. The inbox is the one the
// connection holds (the tab's mark counts the same), so the page only shows it.
import { cleanup, computed, effect, network, openUrl, Scroll, signal, Text, token, untracked, View, type Signal } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { CheckResult, InboxItem, Owner, TaskSummary } from "../../desktop/src/api/operad-api";
import { Icon, Steps } from "../../desktop/app/ui";
import { touchesTasks } from "../../desktop/src/logic/changes";
import { LOGIN_ITEM, openInboxLink } from "../../desktop/src/logic/links";
import { inboxGroups, inboxItems, itemAgo, itemLine, itemTask, itemTitle, workingLine } from "../../desktop/src/logic/phoneinbox";
import { checksFailed } from "../../desktop/src/logic/steps";
import { stateIcon, type StateIcon } from "../../desktop/src/logic/stateicon";
import { inboxItemKey, taskIsAsking, taskListRows, waitingForTask, waitingTasksText } from "../../desktop/src/logic/tasks";
import { chainLineChangeIn } from "../../desktop/src/logic/chain";
import { liveClock } from "../../desktop/app/liveclock";
import { STATE_WORDS, WORDS } from "../../desktop/src/logic/words";
import { AgentIcon } from "../../desktop/app/agentmark";
import { clock, type Connection } from "./connection";
import { isHeld } from "../../desktop/app/taskbook";
import { Feed } from "./feed";
import type { WikiPlace } from "../../desktop/src/logic/phonewiki";
import type { Section } from "../../desktop/src/logic/settingspage";
import { Checks } from "./checks";
import { GroupHeading, IdPill, PageHeader, ReconnectingLine, rowName, type PageBack } from "./ui";

/** What a row opens: the page of a task, or of the chat of a question. */
export interface Opened {
  /** The id of the chat. */
  readonly chat: string;
  /** The title the page shows. */
  readonly title: string;
  /** The task's id, when the row is a task's. */
  readonly task?: string;
  /** The word on the way back: the tab or the page this page was opened from; the Inbox when none. */
  readonly from?: string;
  /** The project or the bot whose own chat this is: the page then has its name at the top, not a task's id. */
  readonly owner?: Owner;
  /** The task is a scheduled one: the page is its own (its rule, Pause or Resume and its runs), not a chat. */
  readonly scheduled?: boolean;
  /** A project's page as the Projects list opens it: its tasks (./project.tsx). */
  readonly projectPage?: boolean;
  /** A bot's page as the Bots list opens it: its chat, or its list of topics when it has some. */
  readonly botPage?: boolean;
  /** The bot's own chat opened from that list, as "Main". */
  readonly main?: boolean;
  /** The bot's closed topics. */
  readonly closedTopics?: boolean;
  /** The settings of the bot (./botsettings.tsx), which are no chat. */
  readonly botSettings?: boolean;
  /** The New bot page (./botnew.tsx), which is no chat. */
  readonly botNew?: boolean;
  /** Settings or the Inbox above a chat, from a link in a message; neither is a chat. */
  readonly appPage?: "settings" | "inbox";
  /** The section of Settings the link named: the page opens scrolled to it. */
  readonly section?: Section;
  /** A page of the wiki (./wiki.tsx), which is no chat. */
  readonly wiki?: WikiPlace;
}

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function iconOf(item: InboxItem, check: CheckResult | undefined, asking: boolean): StateIcon | undefined {
  const task = itemTask(item);
  if (task === undefined) return item.kind === "question" ? { name: "state-asking", color: "warn" } : undefined;
  return stateIcon(task, { checksFailed: checksFailed(task, check), asking });
}

/** One row of a group: it reads its item as a signal, so a change of the item changes its text and leaves the row. */
function InboxRow(props: {
  readonly item: () => InboxItem;
  readonly last: boolean;
  readonly connection: Connection;
  readonly checks: Checks;
  readonly dependents: (task: TaskSummary) => number;
  readonly now: () => number;
  readonly onPress: (item: InboxItem) => void;
}) {
  const asking = computed((): boolean => {
    const task = itemTask(props.item());
    return task !== undefined && taskIsAsking(task, { inbox: props.connection.inbox() });
  });
  return (
    <BaseButton
      testID={`row:${inboxItemKey(props.item())}`}
      accessibilityLabel={rowName(itemTitle(props.item()), itemTask(props.item())?.id)}
      onPress={() => props.onPress(props.item())}
      class={`min-h-11 w-full pt-[14px] pb-[15px] focus-visible:ring-2 focus-visible:ring-now ${props.last ? "" : "border-b border-ink/9"}`}
    >
      {() => {
        const item = props.item();
        const task = itemTask(item);
        const check = task === undefined ? undefined : props.checks.of(task)();
        const icon = iconOf(item, check, asking());
        const line = untracked(() => itemLine(item, props.now()));
        const time = itemAgo(item, Date.now());
        const waits = task === undefined || task.state === "queued" ? undefined : waitingTasksText(props.dependents(task));
        return (
          <View class="w-full">
            <View class="flex-row items-center gap-[10px]">
              {icon === undefined ? null : <Icon name={icon.name} color={token(icon.color)} mark={token("sheet")} />}
              <Text testID="row-title" class="min-w-0 flex-1 text-base leading-[22px] font-semibold text-ink line-clamp-1">
                {itemTitle(item)}
              </Text>
              {time === undefined ? null : <Text class="text-sm tabular-nums text-weak">{time}</Text>}
            </View>
            {line === undefined ? null : (
              <Text testID="row-line" class="mt-[2px] pl-[26px] text-sm leading-5 text-mid line-clamp-2">
                {() => itemLine(props.item(), props.now()) ?? ""}
              </Text>
            )}
            {task === undefined ? null : (
              <View class="mt-1 pl-[26px]">
                <IdPill id={task.id} />
              </View>
            )}
            {task === undefined ? null : (
              <View class="mt-[9px] flex-row items-center gap-[10px] pl-[26px]">
                <Steps task={task} {...(check === undefined ? {} : { check })} asking={asking()} />
                {waits === undefined ? null : <Text class="min-w-0 flex-1 text-sm text-weak line-clamp-1">{waits}</Text>}
              </View>
            )}
          </View>
        );
      }}
    </BaseButton>
  );
}

/** A working task's row under the empty Inbox: its icon, its title, and the model with the step. */
function WorkingRow(props: { readonly task: TaskSummary; readonly last: boolean; readonly now: () => number; readonly onPress: (task: TaskSummary) => void }) {
  const icon = stateIcon(props.task);
  const line = untracked(() => workingLine(props.task, props.now()));
  return (
    <BaseButton
      testID={`working:${props.task.id}`}
      accessibilityLabel={rowName(props.task.title, props.task.id)}
      onPress={() => props.onPress(props.task)}
      class={`min-h-[62px] w-full flex-row items-center gap-3 py-[10px] focus-visible:ring-2 focus-visible:ring-now ${props.last ? "" : "border-b border-ink/9"}`}
    >
      <Icon name={icon.name} color={token(icon.color)} mark={token("sheet")} />
      <View class="min-w-0 flex-1">
        <Text class="text-base leading-[22px] font-medium text-ink line-clamp-1">{props.task.title ?? props.task.id}</Text>
        {line === "" ? null : (
          <View class="flex-row items-center gap-2">
            <AgentIcon agent={props.task.agent} color={token("weak")} />
            <Text
              testID="row-line"
              {...(props.task.model === undefined || props.task.model === "" ? {} : { tooltip: <Text class="text-xs text-ink">{props.task.model}</Text> })}
              class="min-w-0 flex-1 text-sm leading-[18px] tabular-nums text-weak line-clamp-1"
            >
              {() => workingLine(props.task, props.now())}
            </Text>
          </View>
        )}
        <View class="mt-1">
          <IdPill id={props.task.id} />
        </View>
      </View>
    </BaseButton>
  );
}

export function InboxPage(props: { readonly connection: Connection; readonly onOpen: (opened: Opened) => void; readonly back?: PageBack }) {
  const connection = props.connection;
  const items = (): readonly InboxItem[] => inboxItems(connection.inbox());
  const empty = computed(() => connection.loaded() && items().length === 0);
  const checks = new Checks(connection);

  // A row reads its item as a signal that changes only when the item's content does, so the row stays while its item changes.
  const rowItem = (key: string): (() => InboxItem) | undefined => {
    const first = untracked(items).find((entry) => inboxItemKey(entry) === key);
    if (first === undefined) return undefined;
    let last: InboxItem = first;
    return computed(
      (): InboxItem => {
        const found = items().find((entry) => inboxItemKey(entry) === key);
        if (found !== undefined) last = found;
        return last;
      },
      { equals: sameJson },
    );
  };
  // What the list is made of: the groups and the keys of their rows. A change inside a row leaves it as it is.
  const layout = computed(
    () => inboxGroups(items(), (owner) => connection.ownerName(owner)).map((group) => ({ heading: group.heading, keys: group.items.map(inboxItemKey) })),
    { equals: sameJson },
  );

  // The tasks that wait for another (to say "1 task waits for this") and, with nothing waiting, the working ones.
  const has = computed(() => items().length > 0);
  const queued = new Feed(
    () => (has() ? connection.client()?.listTasks({ state: ["queued"] }) : undefined),
    () => connection.client(),
    (change) => touchesTasks(change),
    connection.changes,
    clock,
  );
  const working = new Feed(
    () => (empty() ? connection.client()?.listTasks({ state: ["working"] }) : undefined),
    () => connection.client(),
    (change) => touchesTasks(change),
    connection.changes,
    clock,
  );
  cleanup(() => {
    queued.dispose();
    working.dispose();
  });
  // What is shown decides what is read; another server is read from the start.
  effect(() => {
    connection.client();
    has();
    empty();
    untracked(() => {
      queued.reload();
      working.reload();
    });
  });
  // The working rows are the tasks a list shows: a running review belongs to the task it reviews, not a row of its own.
  const workingRows = (): readonly TaskSummary[] => taskListRows(working.value()?.tasks ?? [], { asking: (task) => taskIsAsking(task, { inbox: connection.inbox() }), known: isHeld });
  const dependents = (task: TaskSummary): number => waitingForTask(task.id, queued.value()?.tasks ?? []).length;
  const phoneChangeIn = (at: number): number | undefined => {
    let best: number | undefined;
    const take = (delay: number | undefined): void => {
      if (delay !== undefined && (best === undefined || delay < best)) best = delay;
    };
    for (const item of items()) if (item.kind === "task") take(chainLineChangeIn(item.task, at));
    if (empty()) for (const task of workingRows()) take(chainLineChangeIn(task, at));
    return best;
  };
  const liveNow = liveClock(
    () => phoneChangeIn(Date.now()) !== undefined,
    phoneChangeIn,
  );

  const open = (item: InboxItem): void => {
    if (item.kind === "login") {
      void openInboxLink(
        LOGIN_ITEM,
        () => connection.client()?.readInbox(),
        (url) => void openUrl(url),
      );
      return;
    }
    const task = itemTask(item);
    props.onOpen({ chat: item.kind === "task" ? item.task.chat : item.chat, title: itemTitle(item), ...(task === undefined ? {} : { task: task.id }) });
  };
  const away = (): boolean => connection.waiting() || !connection.live() || !network().online;

  return (
    <View testID="inbox" class="flex-1 bg-sheet">
      <PageHeader title={WORDS.inbox} back={props.back} />
      {() => (away() ? <ReconnectingLine text={WORDS.reconnecting} /> : null)}
      <Scroll testID="inbox-list" class="flex-1" contentClass="gap-[22px] px-3 pb-6" keyboardShouldPersistTaps="handled">
        {() =>
          empty() ? (
            <Text testID="inbox-empty" class="mx-2 text-base leading-6 text-mid">
              {WORDS.inboxEmpty}
            </Text>
          ) : null
        }
        {() => {
          const tasks = workingRows();
          if (!empty() || tasks.length === 0) return null;
          return (
            <View testID="group:working">
              <GroupHeading text={STATE_WORDS.working} count={tasks.length} />
              <View class="px-2">
                {tasks.map((task, at) => (
                  <WorkingRow task={task} last={at === tasks.length - 1} now={liveNow} onPress={(chosen) => props.onOpen({ chat: chosen.chat, title: chosen.title ?? chosen.id, task: chosen.id })} />
                ))}
              </View>
            </View>
          );
        }}
        {() =>
          layout().map((group) => (
            <View testID={group.heading === undefined ? undefined : `group:${group.heading}`}>
              {group.heading === undefined ? null : <GroupHeading text={group.heading} count={group.keys.length} />}
              <View class="px-2">
                {group.keys.map((key, at) => {
                  const item = rowItem(key);
                  if (item === undefined) return null;
                  return <InboxRow item={item} last={at === group.keys.length - 1} now={liveNow} connection={connection} checks={checks} dependents={dependents} onPress={open} />;
                })}
              </View>
            </View>
          ))
        }
      </Scroll>
    </View>
  );
}
