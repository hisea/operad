// The scheduled tasks (boards TasksScheduled and ScheduledTask, with their dark
// ones): the Scheduled filter of the Tasks page, with a row for each task that
// opens to its latest runs, and the page of one task with all its runs by month,
// read a page at a time as the person scrolls. Every request is the generated
// client's.
import { batch, computed, effect, Scroll, signal, Text, token, untracked, View, type Signal } from "nsh";
import { FILL, openClose, revealed } from "./motion";
import { Button as BaseButton } from "nsh/base";
import type { JSX, ViewRef } from "nsh/types";
import type { OperadClient, Scheduled, ScheduledList as ScheduledListAnswer, ScheduledRun } from "../src/api/operad-api";
import { keepSame, touchesTasks } from "../src/logic/changes";
import { messageOf } from "../src/logic/host";
import {
  belongsTo,
  hasRunNow,
  lastRunWorking,
  recentLine,
  ruleLine,
  runFailed,
  runIcon,
  runLength,
  runMark,
  runWord,
  runsByMonth,
  runTime,
  whenLine,
  withPage,
  type Month,
} from "../src/logic/scheduled";
import { shortModel } from "../src/logic/steps";
import { modelTextFrom } from "../src/logic/modelnames";
import { stateIcon } from "../src/logic/stateicon";
import { STATE_WORDS, WORDS } from "../src/logic/words";
import { shadow } from "./raised";
import type { Crumb } from "./botshell";
import { load, MoreMenu, BackButton, type Loaded, type Route } from "./pages";
import { TaskId } from "./taskid";
import { Button as UiButton, Group, Icon, LoadFailed, Notice, Sheet, StateMark, Title, Toolbar, Weak } from "./ui";

/** The scope a Tasks page has: all of them, or one project's or one bot's. */
export interface Scope {
  readonly project?: string | undefined;
  readonly bot?: string | undefined;
}

/** The scheduled tasks as a page reads them: kept as the objects they were while they do not change. */
function sameScheduled(before: ScheduledListAnswer, next: ScheduledListAnswer): ScheduledListAnswer {
  const scheduled = keepSame(before.scheduled, next.scheduled, (item) => item.id);
  return scheduled === before.scheduled ? before : { scheduled };
}

/**
 * The list of scheduled tasks, read at once and again when a task changes. `supported` is false until it was read: a
 * server older than the list does not answer it, and has no such filter.
 */
export function useScheduledList(client: OperadClient, scope: Scope) {
  const read = load(() => client.listScheduled(), { relevant: (change) => touchesTasks(change), same: sameScheduled });
  const tasks = (): readonly Scheduled[] => {
    const now = read.loaded();
    return now.state === "loaded" ? now.value.scheduled.filter((item) => belongsTo(item.owner, scope)) : [];
  };
  const supported = (): boolean => read.loaded().state === "loaded";
  /** The ids of every scheduled task, whatever the scope: what the lists of tasks leave out. */
  const ids = computed((): ReadonlySet<string> => {
    const now = read.loaded();
    return now.state === "loaded" ? new Set(now.value.scheduled.map((item) => item.id)) : new Set<string>();
  });
  return { ...read, tasks, supported, ids };
}

export type ScheduledSource = ReturnType<typeof useScheduledList>;

/** What the Pause button does for a task: stops it, or lets it go on. */
function act(client: OperadClient, task: Scheduled): Promise<Scheduled> {
  return task.paused ? client.resumeTask(task.id) : client.pauseTask(task.id);
}

/** Run now: one press opens a run, and the page reads again; a refusal is said where it was pressed. */
function useRunNow(client: OperadClient, id: string, done: (task: Scheduled) => void) {
  const busy = signal(false);
  const failure = signal<string | undefined>(undefined);
  const press = async (): Promise<void> => {
    if (busy()) return;
    busy.set(true);
    failure.set(undefined);
    try {
      done(await client.runNowTask(id));
    } catch (error) {
      failure.set(messageOf(error));
    } finally {
      busy.set(false);
    }
  };
  const notice = (): JSX.Element | null => {
    const line = failure();
    return line === undefined ? null : <Notice text={line} risk testID={`refusal-run:${id}`} />;
  };
  return { busy, press, notice };
}

/** Ending a task from its More menu: the question that asks once, the refusal if there is one, and the end. */
function useEnd(client: OperadClient, id: string, ended: () => void) {
  const asking = signal(false);
  const failure = signal<string | undefined>(undefined);
  const end = async (): Promise<void> => {
    try {
      await client.closeTask(id);
      asking.set(false);
      ended();
    } catch (error) {
      failure.set(messageOf(error));
    }
  };
  const ask = (): void => {
    failure.set(undefined);
    asking.set(true);
  };
  const notice = (): JSX.Element | null => {
    if (asking()) {
      return (
        <Notice text={WORDS.closeNotice} risk testID={`risk-close:${id}`}>
          <UiButton label={WORDS.cancel} kind="gho" testID={`cancel-close:${id}`} onPress={() => asking.set(false)} />
          <UiButton label={WORDS.close} kind="dng" testID={`confirm-close:${id}`} onPress={() => void end()} />
        </Notice>
      );
    }
    const line = failure();
    return line === undefined ? null : <Notice text={line} risk testID={`refusal:${id}`} />;
  };
  return { ask, notice };
}

/** The runs a row or a page lists: one line each, a time, how it ended, its id and how long it took. */
function RunLine(props: { readonly run: ScheduledRun; readonly wide: boolean; readonly first?: boolean; readonly open: (run: ScheduledRun) => void; readonly slot: string }) {
  const { run } = props;
  const length = runLength(run);
  // The second drawing: a run that went well is quiet, a failed one stands out; the other states keep their look.
  const failed = runFailed(run);
  const well = run.state === "done" && !failed;
  return (
    <BaseButton
      testID={`run:${run.id}`}
      accessibilityLabel={runTime(run.startedAt)}
      onPress={() => props.open(run)}
      style={FILL}
      class={`${props.wide ? "min-h-[40px] rounded-(--radius-10) px-[calc(var(--u)*12)]" : `min-h-[calc(var(--u)*36)] ${props.first === true ? "" : "border-t border-ink/9"}`} flex-row items-center gap-[calc(var(--u)*16)] focus-visible:ring-2 focus-visible:ring-now hover:bg-ink/3`}
    >
      <Text testID={`run-time:${run.id}`} class={`${props.wide ? "w-[170px] text-sm" : "w-[150px] text-(length:--fs-ui-13)"} shrink-0 tabular-nums ${failed ? "text-ink" : "text-mid"}`}>{runTime(run.startedAt)}</Text>
      <View class={`${props.wide ? "min-w-0 flex-1" : "w-[150px] shrink-0"} flex-row items-center gap-[calc(var(--u)*8)]`}>
        <StateMark icon={{ name: runIcon(run), color: runMark(run) }} />
        <Text testID={`run-word:${run.id}`} class={`${props.wide ? "text-sm" : "text-(length:--fs-ui-13)"} ${well ? "font-normal text-weak" : failed ? "font-medium text-ink" : "text-ink"} line-clamp-1`}>{runWord(run)}</Text>
      </View>
      <View class="w-[108px] shrink-0 flex-row">
        <TaskId id={run.id} testID={`run-id:${run.id}`} inRow slot={props.slot} />
      </View>
      <Text class={`${props.wide ? "w-[70px] shrink-0 text-right" : "min-w-0 flex-1"} text-(length:--fs-ui-13) tabular-nums text-weak`}>{length ?? ""}</Text>
    </BaseButton>
  );
}

/** Which rows of the Scheduled list are open to their latest runs; kept while the page goes away and comes back. */
const openRows = signal<ReadonlyMap<string, boolean>>(new Map());

/** One scheduled task's row: its title and rule, when it runs next, what went wrong lately, and its actions. */
function ScheduledRow(props: {
  readonly task: Scheduled;
  readonly client: OperadClient;
  readonly go: (route: Route) => void;
  readonly scope: Scope;
  readonly now: () => number;
  readonly changed: () => void;
}) {
  const { task } = props;
  const expanded = (): boolean => openRows().get(task.id) === true;
  let box: ViewRef | undefined;
  const fold = (): void => {
    openClose(box, `scheduled:${task.id}`, !expanded());
    openRows.update((now) => new Map(now).set(task.id, !expanded()));
  };
  const open = (): void => props.go({ page: "scheduled", task: task.id, ...(props.scope.project === undefined ? {} : { project: props.scope.project }), ...(props.scope.bot === undefined ? {} : { bot: props.scope.bot }) });
  const end = useEnd(props.client, task.id, props.changed);
  const run = useRunNow(props.client, task.id, props.changed);
  const title = task.title ?? task.id;
  const when = whenLine(task, props.now());
  const recent = recentLine(task.runs, props.now(), {}, task.failedCount);
  const runs = task.runs;
  return (
    <View testID={`scheduled:${task.id}`} ref={(el: ViewRef) => (box = el)} style={[FILL, expanded() ? { boxShadow: shadow("card") } : undefined]} class={`rounded-(--radius-12) pr-[calc(var(--u)*10)] pl-[calc(var(--u)*16)] ${expanded() ? "bg-lift" : "hover:bg-ink/3"}`}>
      <View class="min-h-[58px] flex-row items-center gap-[calc(var(--u)*16)]">
        <BaseButton
          testID={`open:${task.id}`}
          accessibilityLabel={title}
          onPress={open}
          class="min-w-0 flex-1 flex-row items-center gap-[calc(var(--u)*16)] rounded-(--radius-8) py-[calc(var(--u)*6)] focus-visible:ring-2 focus-visible:ring-now"
        >
          <View class="min-w-[240px] flex-1 flex-row items-center gap-[calc(var(--u)*12)]">
            {task.paused ? <View testID={`paused:${task.id}`}><StateMark icon={stateIcon({ state: "queued" }, { paused: true })} /></View> : <Icon name="clock" color={token("weak")} />}
            <View class={`min-w-0 flex-1 ${task.paused ? "opacity-60" : ""}`}>
              <Text testID={`title:${task.id}`} class="text-(length:--fs-ui-15) leading-[21px] font-medium tracking-[-0.006em] text-ink line-clamp-1">
                {title}
              </Text>
              <Text testID={`rule:${task.id}`} class="text-(length:--fs-ui-13) leading-[18px] tabular-nums text-weak line-clamp-1">
                {ruleLine(task.start)}
              </Text>
            </View>
          </View>
          <Text testID={`next:${task.id}`} class={`w-[228px] shrink-0 text-(length:--fs-ui-13) tabular-nums line-clamp-1 ${task.paused ? "text-weak" : "text-mid"}`}>
            {when ?? ""}
          </Text>
          <View class="w-[172px] shrink-0 flex-row items-center gap-[calc(var(--u)*8)]">
            {recent === undefined ? null : (
              <>
                <StateMark icon={{ name: recent.icon, color: recent.failed ? "err" : recent.icon === "state-done" ? "ink" : "faint" }} />
                <Text testID={`recent:${task.id}`} class="text-(length:--fs-ui-13) tabular-nums text-mid line-clamp-1">
                  {recent.text}
                </Text>
              </>
            )}
          </View>
        </BaseButton>
        {hasRunNow(task) ? <UiButton label={WORDS.runNow} testID={`run-now:${task.id}`} kind="gho" sm disabled={lastRunWorking(task) || run.busy()} onPress={() => void run.press()} /> : null}
        <View class="w-[62px] shrink-0 flex-row justify-end gap-[calc(var(--u)*2)]">
          <BaseButton
            testID={`fold:${task.id}`}
            accessibilityLabel={WORDS.earlierRuns}
            expanded={expanded()}
            onPress={fold}
            style={FILL} class="size-(--size-control-sm) shrink-0 items-center justify-center rounded-full hover:bg-fill focus-visible:ring-2 focus-visible:ring-now"
          >
            {() => <Icon name={expanded() ? "down" : "right"} color={token("weak")} />}
          </BaseButton>
          <MoreMenu taskId={task.id} items={[{ action: "close", label: WORDS.close, onSelect: end.ask }]} sm />
        </View>
      </View>
      {() => {
        if (!expanded() || runs.length === 0) return null;
        const fade = revealed(`scheduled:${task.id}`)?.style;
        return (
          <View style={fade} class="ml-4 mr-[calc(var(--u)*6)]">
          <View testID={`runs:${task.id}`} role="list" accessibilityLabel={WORDS.earlierRuns} class="ml-[calc(var(--u)*12)] border-t border-ink/9">
            {runs.map((run, index) => (
              <RunLine run={run} wide={false} first={index === 0} slot={`scheduled:${task.id}:${run.id}`} open={(item) => props.go({ page: "chat", chat: item.id, from: { page: "tasks", ...props.scope } })} />
            ))}
            {task.runCount > runs.length ? (
              <BaseButton
                testID={`all-runs:${task.id}`}
                onPress={open}
                class="h-[calc(var(--u)*36)] w-full flex-row items-center gap-1 border-t border-ink/9 focus-visible:ring-2 focus-visible:ring-now"
              >
                <Text class="text-(length:--fs-ui-13) font-medium text-mid">{WORDS.allRuns(task.runCount)}</Text>
                <Icon name="right" color={token("weak")} size={14} />
              </BaseButton>
            ) : null}
          </View>
          </View>
        );
      }}
      {hasRunNow(task) && lastRunWorking(task) ? (
        // Under the title's edge: the state icon (16) and the gap after it (12), both from the table.
        <View class="pb-[calc(var(--u)*8)] pl-[calc(var(--u)*16)]">
          <View testID={`run-now-line:${task.id}`} class="pl-[calc(var(--u)*12)]">
            <Text class="text-(length:--fs-ui-13) text-weak">{WORDS.lastRunWorking}</Text>
          </View>
        </View>
      ) : null}
      <View class="pb-[calc(var(--u)*4)]">{() => run.notice()}</View>
      <View class="pb-[calc(var(--u)*4)]">{() => end.notice()}</View>
    </View>
  );
}

/** The Scheduled filter: a row for each scheduled task, in the well of the Tasks page. */
export function ScheduledTasks(props: {
  readonly source: ScheduledSource;
  readonly client: OperadClient;
  readonly go: (route: Route) => void;
  readonly scope: Scope;
}) {
  const now = (): number => Date.now();
  return (
    <View testID="scheduled-list" class="gap-[calc(var(--u)*10)]">
      {() => {
        const tasks = props.source.tasks();
        const state = props.source.loaded();
        if (state.state === "loading") return <View class="px-[calc(var(--u)*12)] pt-[calc(var(--u)*8)]"><Weak text="…" /></View>;
        if (state.state === "failed") {
          return (
            <View class="px-[calc(var(--u)*12)] pt-[calc(var(--u)*8)]">
              <LoadFailed testID="load-error" retryTestID="retry-load" text={state.message} onRetry={props.source.reload} />
            </View>
          );
        }
        if (tasks.length === 0) return <View class="px-[calc(var(--u)*12)] pt-[calc(var(--u)*8)]"><Weak text={WORDS.empty} /></View>;
        return (
          <View testID="well:scheduled" class="mt-[calc(var(--u)*24)] gap-[calc(var(--u)*2)] rounded-(--radius-16) bg-well p-[calc(var(--u)*4)]">
            {tasks.map((task) => (
              <ScheduledRow task={task} client={props.client} go={props.go} scope={props.scope} now={now} changed={props.source.refresh} />
            ))}
          </View>
        );
      }}
    </View>
  );
}

/** How near the end of the runs the scroll is when the next page is read: this many points before it. */
const NEAR_END = 320;
/** How many runs a page asks for. */
const PAGE = "50";

/** One scheduled task: the rule and next time, Pause or Resume, and every run by month, a page at a time as the scroll comes near the end. */
export function ScheduledTaskPage(props: {
  readonly client: OperadClient;
  readonly id: string;
  readonly scope: Scope;
  readonly go: (route: Route) => void;
  /** Inside a bot's sheet (`botshell.tsx`): its name in the toolbar, in place of the way back to Tasks. */
  readonly crumb?: Crumb | undefined;
  /** The bot's own page: where a task that ended goes back to, and where a run's chat comes from. */
  readonly home?: Extract<Route, { readonly page: "bot" }> | undefined;
}) {
  const tasks: Route = { page: "tasks", ...(props.scope.project === undefined ? {} : { project: props.scope.project }), ...(props.scope.bot === undefined ? {} : { bot: props.scope.bot }) };
  const info = load(
    async (): Promise<Scheduled | undefined> => (await props.client.listScheduled()).scheduled.find((item) => item.id === props.id),
    { relevant: (change) => touchesTasks(change), same: (before, next) => (JSON.stringify(before) === JSON.stringify(next) ? before : next) },
  );
  const runs = signal<readonly ScheduledRun[]>([]);
  const next: Signal<string | undefined> = signal(undefined);
  const first = signal<Loaded<true>>({ state: "loading" });
  const reading = signal(false);
  const problem = signal<string | undefined>(undefined);
  const pausing = signal(false);

  /** The newest page, again: what ran since is added at the top, and the pages read stay. */
  const readFirst = async (quiet: boolean): Promise<void> => {
    try {
      const page = await props.client.listScheduledRuns(props.id, { limit: PAGE });
      batch(() => {
        runs.update((read) => withPage(read, page.runs));
        // The cursor of the oldest page read stays, unless nothing older was read.
        if (!quiet || untracked(runs).length <= page.runs.length) next.set(page.next);
        first.set({ state: "loaded", value: true });
      });
    } catch (error) {
      if (!quiet) first.set({ state: "failed", message: messageOf(error) });
    }
  };
  void readFirst(false);
  const more = async (): Promise<void> => {
    const after = next();
    if (after === undefined || reading()) return;
    reading.set(true);
    try {
      const page = await props.client.listScheduledRuns(props.id, { limit: PAGE, after });
      batch(() => {
        runs.update((read) => withPage(read, page.runs));
        next.set(page.next);
      });
    } catch (error) {
      problem.set(messageOf(error));
    } finally {
      reading.set(false);
    }
  };
  // The runs follow the change stream together with the task: a run that ends or opens shows without a read of the person's.
  effect(() => {
    const now = info.loaded();
    if (now.state === "loaded") untracked(() => void readFirst(true));
  });

  const ended = (): void => props.go(props.home ?? tasks);
  const end = useEnd(props.client, props.id, ended);
  const run = useRunNow(props.client, props.id, (task) => info.set(task));
  const toggle = async (task: Scheduled): Promise<void> => {
    if (pausing()) return;
    pausing.set(true);
    problem.set(undefined);
    try {
      info.set(await act(props.client, task));
    } catch (error) {
      problem.set(messageOf(error));
    } finally {
      pausing.set(false);
    }
  };
  const now = (): number => Date.now();
  const months = computed((): readonly Month[] => runsByMonth(runs()));

  const body = (): JSX.Element => (
    <>
      {() => {
        const state = info.loaded();
        const task = state.state === "loaded" ? state.value : undefined;
        return (
          <Toolbar
            edge
            testID="toolbar"
            actions={
              task === undefined ? undefined : (
                <View class="flex-row items-center gap-[calc(var(--u)*6)]">
                  {hasRunNow(task) && lastRunWorking(task) ? <Text testID="run-now-line" class="text-(length:--fs-ui-13) text-weak">{WORDS.lastRunWorking}</Text> : null}
                  {hasRunNow(task) ? <UiButton label={WORDS.runNow} testID={`run-now:${task.id}`} kind="gho" disabled={lastRunWorking(task) || run.busy()} onPress={() => void run.press()} /> : null}
                  <UiButton label={task.paused ? WORDS.resume : WORDS.pause} testID={`toggle:${task.id}`} kind="fill" disabled={pausing()} onPress={() => void toggle(task)} />
                  <MoreMenu taskId={task.id} items={[{ action: "close", label: WORDS.close, onSelect: end.ask }]} edge />
                </View>
              )
            }
          >
            {props.crumb === undefined ? <BackButton edge label={WORDS.tasks} onPress={() => props.go(tasks)} /> : props.crumb({ title: () => task?.title ?? "" })}
          </Toolbar>
        );
      }}
      <Scroll
        testID="scheduled-scroll"
        class="flex-1 min-h-0"
        contentClass="w-full px-[calc(var(--u)*32)] pt-[calc(var(--u)*16)] pb-[calc(var(--u)*32)]"
        onScroll={({ offset, contentSize, size }) => {
          if (offset.y + size.height >= contentSize.height - NEAR_END) void more();
        }}
      >
        <View class="w-full max-w-(--size-chat-column) gap-[calc(var(--u)*24)] self-center">
          {() => {
            const state = info.loaded();
            if (state.state === "loading") return <Weak text="…" />;
            if (state.state === "failed") return <LoadFailed testID="load-error" retryTestID="retry-load" text={state.message} onRetry={info.reload} />;
            const task = state.value;
            if (task === undefined) return <Weak text={WORDS.empty} />;
            const when = whenLine(task, now());
            return (
              <View testID="scheduled-head" class="gap-[calc(var(--u)*24)]">
                <View>
                  <Title text={task.title ?? task.id} />
                  <View testID="scheduled-rule" class="mt-[calc(var(--u)*10)] flex-row items-center gap-[calc(var(--u)*8)]">
                    {task.paused ? <View testID="paused"><StateMark icon={stateIcon({ state: "queued" }, { paused: true })} /></View> : <Icon name="clock" color={token("weak")} />}
                    <Text testID="rule" class="text-sm leading-[18px] text-mid">{ruleLine(task.start)}</Text>
                    {when === undefined ? null : (
                      <>
                        <Text class="text-sm text-weak">·</Text>
                        <Text testID="next" class="text-sm leading-[18px] text-weak">{when}</Text>
                      </>
                    )}
                    {modelTextFrom(task) === "" ? null : (
                      <>
                        <View class="flex-1" />
                        <Text
                          testID="model"
                          {...(task.model === undefined || task.model === "" ? {} : { tooltip: <Text class="text-xs text-ink">{task.model}</Text> })}
                          class="text-sm leading-[18px] text-weak"
                        >
                          {modelTextFrom(task)}
                        </Text>
                      </>
                    )}
                  </View>
                </View>
                {end.notice()}
                {run.notice()}
                {() => {
                  const line = problem();
                  return line === undefined ? null : <Notice text={line} risk testID="refusal" />;
                }}
              </View>
            );
          }}
          {() => {
            const read = first();
            if (read.state === "failed") return <LoadFailed testID="runs-error" retryTestID="retry-runs" text={read.message} onRetry={() => void readFirst(false)} />;
            return null;
          }}
          {() =>
            months().map((month) => (
              <Group testID={`month:${month.key}`} title={month.title} count={month.runs.length} flush>
                {month.runs.map((run) => (
                  <RunLine run={run} wide slot={`scheduled-page:${run.id}`} open={(item) => props.go({ page: "chat", chat: item.id, from: props.home ?? { page: "tasks", ...props.scope } })} />
                ))}
              </Group>
            ))
          }
        </View>
      </Scroll>
    </>
  );
  // Inside a bot's sheet the frame is the bot's.
  return props.crumb === undefined ? <Sheet>{body()}</Sheet> : <View class="flex-1 min-h-0">{body()}</View>;
}
