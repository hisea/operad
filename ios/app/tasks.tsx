// Tasks (board Tasks): three filters, Active (first, the default; Pending, Working and Queued), Done and Closed, and
// Scheduled as a fourth when the server lists scheduled tasks (as the desktop has it; a task that waits for its time is in it only).
// The rows are one list with the group headings among them, the headings held at the top while their rows
// scroll; only the rows near the screen are made. Each filter keeps its last answer, so a press shows it at
// once and a quiet read brings it up to date; a filter reads only while it is the one shown. The server
// answers a filter whole, so the list takes its rows in parts as the person comes near the end. Used for
// the Tasks tab and for the Tasks of a project or a bot.
import { cleanup, computed, effect, List, network, Scroll, signal, Text, token, untracked, View, type Signal } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { Scheduled, ScheduledList, TaskList, TaskSummary } from "../../desktop/src/api/operad-api";
import { Icon } from "../../desktop/app/ui";
import { liveClock } from "../../desktop/app/liveclock";
import { shadow } from "../../desktop/app/raised";
import { heldClient, isHeld } from "../../desktop/app/taskbook";
import { belongsTo, withoutTemplates } from "../../desktop/src/logic/scheduled";
import { chainFailed, chainLineChangeIn } from "../../desktop/src/logic/chain";
import { touchesTasks } from "../../desktop/src/logic/changes";
import { entryKey, headingIndices, nextShown, PART, rowLine, taskEntries, type TaskEntries, type TaskEntry } from "../../desktop/src/logic/phonetasks";
import { checksFailed, TASKS_FILTERS, type TasksFilter } from "../../desktop/src/logic/steps";
import { stateIcon } from "../../desktop/src/logic/stateicon";
import { taskIsAsking } from "../../desktop/src/logic/tasks";
import { STATE_WORDS, WORDS } from "../../desktop/src/logic/words";
import { AgentIcon } from "../../desktop/app/agentmark";
import { Checks } from "./checks";
import { clock, type Connection } from "./connection";
import { Feed } from "./feed";
import type { Opened } from "./inbox";
import { ScheduledRow } from "./scheduled";
import { GroupHeading, IdPill, PageHeader, ReconnectingLine, rowName } from "./ui";

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Where the Tasks are: of every project and bot, or of one. */
export interface TasksScope {
  readonly project?: string;
  readonly bot?: string;
}

// The filter a scope was left on: a page made again (after a task was opened from a project) comes back to it.
/** The filters of the page: the three of the tasks, and Scheduled when the server has the list. */
type PhoneFilter = TasksFilter | "scheduled";
const remembered = new Map<string, PhoneFilter>();
const scopeKey = (scope: TasksScope): string => (scope.project !== undefined ? `project:${scope.project}` : scope.bot !== undefined ? `bot:${scope.bot}` : "all");

function filterWord(filter: PhoneFilter): string {
  return filter === "scheduled" ? WORDS.scheduled : filter === "active" ? WORDS.active : STATE_WORDS[filter];
}

/** The filters: the desktop's pill tabs in a `well` track (radius 24), 44 tall buttons of radius 22, the active one raised. */
function FilterTabs(props: { readonly chosen: Signal<PhoneFilter>; readonly options: () => readonly PhoneFilter[]; readonly onChoose: (filter: PhoneFilter) => void }) {
  return (
    <View testID="tasks-filter" role="tablist" class="mx-5 mb-3 shrink-0 flex-row gap-[2px] self-start bg-well p-[2px]" style={{ borderRadius: 24 }}>
      {() => props.options().map((filter) => (
        <BaseButton
          testID={`filter:${filter}`}
          role="tab"
          accessibilityState={{ selected: props.chosen() === filter }}
          onPress={() => props.onChoose(filter)}
          style={props.chosen() === filter ? { boxShadow: shadow("lift"), borderRadius: 22 } : { borderRadius: 22 }}
          class={`h-11 shrink-0 items-center justify-center px-[10px] focus-visible:ring-2 focus-visible:ring-now ${props.chosen() === filter ? "bg-lift" : ""}`}
        >
          <Text class={`text-sm ${props.chosen() === filter ? "font-semibold text-ink" : "font-medium text-weak"}`}>{filterWord(filter)}</Text>
        </BaseButton>
      ))}
    </View>
  );
}

/** A task's row: the state icon, the title and, under it, the model with what the state says. */
function TaskRow(props: {
  readonly task: () => TaskSummary | undefined;
  readonly last: boolean;
  readonly connection: Connection;
  readonly checks: Checks;
  readonly now: () => number;
  readonly onPress: (task: TaskSummary) => void;
}) {
  return (
    <>
      {() => {
        const task = props.task();
        if (task === undefined) return null;
        const check = props.checks.of(task)();
        const asking = taskIsAsking(task, { inbox: props.connection.inbox() });
        const icon = stateIcon(task, { checksFailed: checksFailed(task, check) || chainFailed(task), asking });
        const line = rowLine(task, untracked(props.now));
        return (
          <BaseButton
            testID={`row:${task.id}`}
            accessibilityLabel={rowName(task.title, task.id)}
            onPress={() => props.onPress(task)}
            class={`min-h-[62px] w-full flex-row items-center gap-3 py-[10px] focus-visible:ring-2 focus-visible:ring-now ${props.last ? "" : "border-b border-ink/9"}`}
          >
            <Icon name={icon.name} color={token(icon.color)} mark={token("sheet")} />
            <View class="min-w-0 flex-1">
              <Text testID="row-title" class="text-base leading-[22px] font-medium text-ink line-clamp-1">
                {task.title ?? task.id}
              </Text>
              {line === "" ? null : (
                <View class="flex-row items-center gap-2">
                  <AgentIcon agent={task.agent} color={token("weak")} />
                  <Text
                    testID="row-line"
                    {...(task.model === undefined || task.model === "" ? {} : { tooltip: <Text class="text-xs text-ink">{task.model}</Text> })}
                    class="min-w-0 flex-1 text-sm leading-[18px] tabular-nums text-weak line-clamp-1"
                  >
                    {() => rowLine(task, props.now())}
                  </Text>
                </View>
              )}
              <View class="mt-1">
                <IdPill id={task.id} />
              </View>
            </View>
          </BaseButton>
        );
      }}
    </>
  );
}

/** The filters and the list, for one server (made again when the server changes). */
function TasksBody(props: {
  readonly connection: Connection;
  readonly scope: TasksScope;
  readonly active: () => boolean;
  readonly from: string;
  readonly onOpen: (opened: Opened) => void;
  readonly client: NonNullable<ReturnType<Connection["client"]>>;
}) {
  const { connection, scope } = props;
  const read = heldClient(props.client);
  const key = scopeKey(scope);
  const filter = signal<PhoneFilter>(remembered.get(key) ?? "active");
  const checks = new Checks(connection);
  // Each row reads its own task: a row whose task did not change is not made again.
  const rowTasks = new Map<string, Signal<TaskSummary>>();
  const holdRows = (list: readonly TaskSummary[]): void => {
    if (connection.client() !== props.client) return;
    for (const task of list) {
      const have = rowTasks.get(task.id);
      if (have === undefined) rowTasks.set(task.id, signal(task));
      else if (untracked(have).updatedAt <= task.updatedAt && !sameJson(untracked(have), task)) have.set(task);
    }
  };
  const query = (state: TasksFilter) => ({
    ...(scope.project === undefined ? {} : { project: scope.project }),
    ...(scope.bot === undefined ? {} : { bot: scope.bot }),
    state: state === "active" ? (["pending", "working", "queued"] as const) : ([state] as const),
  });
  const feeds = new Map(
    TASKS_FILTERS.map((state) => [
      state,
      new Feed<TaskList>(
        () => {
          if (!props.active() || filter() !== state) return undefined;
          return read.listTasks(query(state)).then((list) => {
            holdRows(list.tasks);
            return list;
          });
        },
        () => connection.client(),
        (change) => touchesTasks(change, scope),
        connection.changes,
        clock,
      ),
    ]),
  );
  // The scheduled tasks: read while the page is in view, whatever the filter, for Active leaves them out. A server that has no
  // list refuses the read: the list stays unread and there is no Scheduled filter.
  const scheduledFeed = new Feed<ScheduledList>(
    () => (props.active() ? read.listScheduled() : undefined),
    () => connection.client(),
    (change) => touchesTasks(change),
    connection.changes,
    clock,
  );
  cleanup(() => scheduledFeed.dispose());
  const scheduledIds = computed((): ReadonlySet<string> => new Set(scheduledFeed.value()?.scheduled.map((item) => item.id) ?? []), {
    equals: (before, next) => before.size === next.size && [...before].every((id) => next.has(id)),
  });
  const supported = (): boolean => scheduledFeed.value() !== undefined;
  const options = (): readonly PhoneFilter[] => (supported() ? [...TASKS_FILTERS, "scheduled"] : TASKS_FILTERS);
  const scheduledRows = computed((): readonly Scheduled[] => (scheduledFeed.value()?.scheduled ?? []).filter((item) => belongsTo(item.owner, scope)), { equals: sameJson });
  const feedOf = (state: TasksFilter): Feed<TaskList> => {
    const found = feeds.get(state);
    if (found === undefined) throw new Error(`no list for ${state}`);
    return found;
  };
  cleanup(() => {
    for (const feed of feeds.values()) feed.dispose();
  });
  // What is shown decides what is read: the filter in view is read again (quietly: its last answer stays) when it is chosen or the page comes back.
  effect(() => {
    const state = filter();
    props.active();
    untracked(() => {
      scheduledFeed.reload();
      if (state !== "scheduled") feedOf(state).reload();
    });
  });
  // How many rows each filter takes so far.
  const shown = new Map(TASKS_FILTERS.map((state) => [state, signal(PART)]));
  const shownOf = (state: TasksFilter): Signal<number> => {
    const found = shown.get(state);
    if (found === undefined) throw new Error(`no count for ${state}`);
    return found;
  };
  const asking = (task: TaskSummary): boolean => taskIsAsking(task, { inbox: connection.inbox() });
  const current = computed(
    (): TaskEntries | undefined => {
      const state = filter();
      if (state === "scheduled") return undefined;
      const list = feedOf(state).value();
      return list === undefined ? undefined : taskEntries(withoutTemplates(list.tasks, scheduledIds()), state, shownOf(state)(), { asking, known: isHeld });
    },
    { equals: (before, next) => (before === undefined || next === undefined ? before === next : before.total === next.total && sameJson(before.entries, next.entries)) },
  );
  const entries = computed((): readonly TaskEntry[] => current()?.entries ?? []);
  const sticky = computed(() => headingIndices(entries()), { equals: sameJson });
  const empty = computed(() => (filter() === "scheduled" ? supported() && scheduledRows().length === 0 : current() !== undefined && current()?.total === 0));

  const changeIn = (at: number): number | undefined => {
    let best: number | undefined;
    for (const task of rowTasks.values()) {
      const delay = chainLineChangeIn(untracked(task), at);
      if (delay !== undefined && (best === undefined || delay < best)) best = delay;
    }
    return best;
  };
  const liveNow = liveClock(() => changeIn(Date.now()) !== undefined, changeIn);
  const away = (): boolean => connection.waiting() || !connection.live() || !network().online;

  const choose = (state: PhoneFilter): void => {
    remembered.set(key, state);
    filter.set(state);
  };
  const more = (): void => {
    const state = filter();
    if (state === "scheduled") return;
    const total = untracked(current)?.total ?? 0;
    shownOf(state).update((now) => nextShown(now, total));
  };

  return (
    <View testID="tasks" class="min-h-0 flex-1">
      {() => (away() ? <ReconnectingLine text={WORDS.reconnecting} /> : null)}
      <FilterTabs chosen={filter} options={options} onChoose={choose} />
      {() =>
        empty() ? (
          <Text testID="tasks-empty" class="mx-5 text-base leading-6 text-mid">
            {WORDS.empty}
          </Text>
        ) : null
      }
      {() =>
        filter() === "scheduled" ? (
          <Scroll testID="scheduled-list" class="min-h-0 flex-1" contentClass="px-5 pb-6">
            {scheduledRows().map((item, at, all) => (
              <ScheduledRow
                task={item}
                last={at === all.length - 1}
                now={Date.now()}
                onPress={(chosen) => props.onOpen({ chat: chosen.id, title: chosen.title ?? chosen.id, task: chosen.id, from: props.from, scheduled: true })}
              />
            ))}
          </Scroll>
        ) : null
      }
      <List
        testID="tasks-list"
        class={filter() === "scheduled" ? "hidden" : "min-h-0 flex-1"}
        contentClass="px-3 pb-6"
        each={entries()}
        keyExtractor={(entry) => entryKey(entry)}
        stickyHeaderIndices={sticky()}
        onLoadMore={more}
        loadMoreThreshold={1}
      >
        {(item) => (
          <View class="w-full">
            {() => {
              const entry = item();
              if (entry.kind === "heading") {
                const first = entries()[0];
                return (
                  // The first heading stands right under the filters, whose own margin is the gap.
                  <View testID={`group:${entry.state}`} class={`bg-sheet pb-[2px] ${first?.kind === "heading" && first.state === entry.state ? "" : "pt-[14px]"}`}>
                    <GroupHeading text={STATE_WORDS[entry.state]} count={entry.count} />
                  </View>
                );
              }
              const task = (): TaskSummary | undefined => rowTasks.get(entry.id)?.();
              return (
                <View class="px-2">
                  <TaskRow
                    task={task}
                    last={entry.last}
                    connection={connection}
                    checks={checks}
                    now={liveNow}
                    onPress={(chosen) => props.onOpen({ chat: chosen.chat, title: chosen.title ?? chosen.id, task: chosen.id, from: props.from })}
                  />
                </View>
              );
            }}
          </View>
        )}
      </List>
    </View>
  );
}

/**
 * The Tasks page, or a project's or a bot's Tasks (with a `scope`, and no title of its own). `active` is whether
 * the page is the one in view: a page that is not does not read.
 */
export function TasksPage(props: {
  readonly connection: Connection;
  readonly active: () => boolean;
  readonly onOpen: (opened: Opened) => void;
  readonly scope?: TasksScope;
  /** The word on the way back from a task opened here. */
  readonly from: string;
  /** A page that has its own title above (a project's). */
  readonly titled?: boolean;
}) {
  return (
    // Under a title its padding is the gap above; a bot's Tasks, with none, have their own.
    <View testID="page:tasks" class={`min-h-0 flex-1 bg-sheet ${props.scope === undefined || props.titled === true ? "" : "pt-3"}`}>
      {props.scope === undefined ? <PageHeader title={WORDS.tasks} /> : null}
      {() => {
        const client = props.connection.client();
        // No client yet (the app opens or waits): the line is here, for the body that has its own is not made.
        if (client === undefined) return props.connection.waiting() || !network().online ? <ReconnectingLine text={WORDS.reconnecting} /> : null;
        // What the app knew of another server's tasks is cleared by the connection when the server changes, not here.
        return untracked(() => <TasksBody connection={props.connection} scope={props.scope ?? {}} active={props.active} from={props.from} onOpen={props.onOpen} client={client} />);
      }}
    </View>
  );
}
