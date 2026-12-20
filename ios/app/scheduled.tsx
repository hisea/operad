// The scheduled tasks on the phone: the rows of the Scheduled filter of Tasks (the same words and lines as the desktop's
// rows: the title, the rule in words, when it runs next and how the last run ended), and the page of one task with its
// Pause or Resume and its runs by month, read a page at a time as the list is scrolled. Every request is the generated
// client's; no time is shown as a number: the lines come from the desktop's `logic/scheduled`.
import { batch, cleanup, computed, effect, safeAreaInsets, Scroll, signal, Text, token, untracked, View, type Signal } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { OperadClient, Scheduled, ScheduledRun } from "../../desktop/src/api/operad-api";
import { Icon } from "../../desktop/app/ui";
import { touchesTasks } from "../../desktop/src/logic/changes";
import { messageOf } from "../../desktop/src/logic/host";
import { hasRunNow, lastRunWorking, recentLine, ruleLine, runFailed, runIcon, runLength, runMark, runsByMonth, runTime, runWord, whenLine, withPage } from "../../desktop/src/logic/scheduled";
import { shortModel } from "../../desktop/src/logic/steps";
import { stateIcon } from "../../desktop/src/logic/stateicon";
import { WORDS } from "../../desktop/src/logic/words";
import { clock, type Connection } from "./connection";
import { Feed } from "./feed";
import type { Opened } from "./inbox";
import { ActionButton, BackButton, GroupHeading, IdPill, rowName } from "./ui";

/** How many runs a read asks for, and how near the end of the list (in points) the next read starts. */
const PAGE = "50";
const NEAR_END = 320;

/** One scheduled task's row: its icon, title, its rule in words, then when it runs next and how its last run ended. */
export function ScheduledRow(props: { readonly task: Scheduled; readonly last: boolean; readonly now: number; readonly onPress: (task: Scheduled) => void }) {
  const { task } = props;
  const title = task.title ?? task.id;
  const when = whenLine(task, props.now);
  const recent = recentLine(task.runs, props.now, {}, task.failedCount);
  const second = [when, recent?.text].filter((part): part is string => part !== undefined && part !== "").join(" · ");
  const icon = task.paused ? stateIcon({ state: "queued" }, { paused: true }) : undefined;
  return (
    <BaseButton
      testID={`scheduled:${task.id}`}
      accessibilityLabel={rowName(title, task.id)}
      onPress={() => props.onPress(task)}
      class={`min-h-[62px] w-full flex-row items-center gap-3 py-[10px] focus-visible:ring-2 focus-visible:ring-now ${props.last ? "" : "border-b border-ink/9"}`}
    >
      {icon === undefined ? <Icon name="clock" color={token("weak")} /> : <Icon name={icon.name} color={token(icon.color)} mark={token("sheet")} />}
      <View class="min-w-0 flex-1">
        <Text testID={`scheduled-title:${task.id}`} class={`text-base leading-[22px] font-medium text-ink line-clamp-1 ${task.paused ? "opacity-60" : ""}`}>
          {title}
        </Text>
        <Text testID={`scheduled-rule:${task.id}`} class="text-sm leading-[18px] tabular-nums text-weak line-clamp-1">
          {ruleLine(task.start)}
        </Text>
        {second === "" ? null : (
          <Text testID={`scheduled-next:${task.id}`} class={`text-sm leading-[18px] tabular-nums line-clamp-1 ${recent?.failed === true && !task.paused ? "text-err" : "text-weak"}`}>
            {second}
          </Text>
        )}
        <View class="mt-1">
          <IdPill id={task.id} />
        </View>
      </View>
    </BaseButton>
  );
}

/** A run's row on a task's page: when it started, how it ended, how long it took. */
function RunRow(props: { readonly run: ScheduledRun; readonly last: boolean; readonly onPress: (run: ScheduledRun) => void }) {
  const { run } = props;
  const failed = runFailed(run);
  const mark = runIcon(run);
  const length = runLength(run);
  return (
    <BaseButton
      testID={`run:${run.id}`}
      accessibilityLabel={runTime(run.startedAt)}
      onPress={() => props.onPress(run)}
      class={`min-h-[52px] w-full flex-row items-center gap-3 py-[8px] focus-visible:ring-2 focus-visible:ring-now ${props.last ? "" : "border-b border-ink/9"}`}
    >
      <Icon name={mark} color={token(runMark(run))} mark={token("sheet")} />
      <View class="min-w-0 flex-1">
        <Text testID={`run-time:${run.id}`} class={`text-base leading-[22px] tabular-nums ${failed ? "font-medium text-ink" : "text-mid"}`}>
          {runTime(run.startedAt)}
        </Text>
        <Text testID={`run-word:${run.id}`} class={`text-sm leading-[18px] line-clamp-1 ${failed ? "text-err" : "text-weak"}`}>
          {length === undefined ? runWord(run) : `${runWord(run)} · ${length}`}
        </Text>
      </View>
    </BaseButton>
  );
}

/** The page of one scheduled task, for one client (made again when the server changes). */
function ScheduledBody(props: { readonly connection: Connection; readonly opened: Opened; readonly client: OperadClient; readonly onBack: () => void; readonly onOpen: (opened: Opened) => void }) {
  const { client, opened } = props;
  const id = opened.task ?? opened.chat;
  const insets = safeAreaInsets();
  const server = (): unknown => props.connection.client();
  // The answer holds the task or, when the list no longer has it, none: a read that has not answered is no value at all.
  const info = new Feed<{ readonly task: Scheduled | undefined }>(
    () => client.listScheduled().then((list) => ({ task: list.scheduled.find((item) => item.id === id) })),
    server,
    (change) => touchesTasks(change),
    props.connection.changes,
    clock,
  );
  cleanup(() => info.dispose());
  info.reload();
  const task: Signal<Scheduled | undefined> = signal(undefined);
  const runs = signal<readonly ScheduledRun[]>([]);
  const next: Signal<string | undefined> = signal(undefined);
  const reading = signal(false);
  const problem = signal<string | undefined>(undefined);
  const pausing = signal(false);
  const running = signal(false);

  /** The newest page, again: what ran since is added at the top, and the pages read stay. */
  const readFirst = async (quiet: boolean): Promise<void> => {
    try {
      const page = await client.listScheduledRuns(id, { limit: PAGE });
      batch(() => {
        runs.update((read) => withPage(read, page.runs));
        if (!quiet || untracked(runs).length <= page.runs.length) next.set(page.next);
      });
    } catch (error) {
      if (!quiet) problem.set(messageOf(error));
    }
  };
  void readFirst(false);
  const more = async (): Promise<void> => {
    const after = untracked(next);
    if (after === undefined || untracked(reading)) return;
    reading.set(true);
    try {
      const page = await client.listScheduledRuns(id, { limit: PAGE, after });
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
  // The task and its runs follow the change stream: a run that ends or opens shows without a read of the person's.
  // The first answer needs no read of the runs: the page made its own.
  let answered = false;
  effect(() => {
    const read = info.value();
    untracked(() => {
      if (read === undefined) return;
      task.set(read.task);
      if (answered) void readFirst(true);
      answered = true;
    });
  });
  const toggle = async (): Promise<void> => {
    const current = untracked(task);
    if (current === undefined || untracked(pausing)) return;
    pausing.set(true);
    problem.set(undefined);
    try {
      task.set(await (current.paused ? client.resumeTask(current.id) : client.pauseTask(current.id)));
    } catch (error) {
      problem.set(messageOf(error));
    } finally {
      pausing.set(false);
    }
  };
  /** Run now: one press opens a run; the page shows the task as the server answers, with that run as its last. */
  const runNow = async (): Promise<void> => {
    const current = untracked(task);
    if (current === undefined || untracked(running)) return;
    running.set(true);
    problem.set(undefined);
    try {
      task.set(await client.runNowTask(current.id));
      void readFirst(true);
    } catch (error) {
      problem.set(messageOf(error));
    } finally {
      running.set(false);
    }
  };
  const months = computed(() => runsByMonth(runs()));
  const from = opened.from ?? WORDS.tasks;

  return (
    <View testID="scheduled-page" class="flex-1 bg-sheet">
      <View class="shrink-0 flex-row items-center px-[6px] pb-1" style={{ paddingTop: insets().top }}>
        <BackButton label={from} accessibilityLabel={WORDS.backTo(from)} onPress={props.onBack} />
        <View class="flex-1" />
        <Text testID="task-id" class="font-mono text-xs text-weak">
          {id}
        </Text>
      </View>
      <Scroll
        testID="scheduled-scroll"
        class="min-h-0 flex-1"
        contentClass="gap-4 px-5 pt-2 pb-8"
        onScroll={({ offset, contentSize, size }) => {
          if (offset.y + size.height >= contentSize.height - NEAR_END) void more();
        }}
      >
        {() => {
          const now = task();
          if (now === undefined) {
            // The list has answered without it, the read failed (with its retry), or no read has answered yet.
            if (info.value() !== undefined) {
              return (
                <Text testID="scheduled-gone" class="text-base leading-[22px] text-weak">
                  {WORDS.empty}
                </Text>
              );
            }
            const failure = info.failure();
            if (failure !== undefined) {
              return (
                <View testID="scheduled-error" class="flex-row flex-wrap items-center gap-3">
                  <Text role="alert" class="text-sm text-err">
                    {failure}
                  </Text>
                  <ActionButton label={WORDS.tryAgain} kind="fill" compact testID="retry-scheduled" onPress={() => info.reload()} />
                </View>
              );
            }
            return (
              <Text testID="scheduled-loading" class="text-base leading-[22px] text-weak">
                …
              </Text>
            );
          }
          const when = whenLine(now, Date.now());
          const model = shortModel(now.model);
          return (
            <View class="gap-1">
              <Text testID="scheduled-title" role="header" class="text-(length:--size-title) leading-[34px] font-semibold tracking-[-0.018em] text-ink">
                {now.title ?? now.id}
              </Text>
              <Text testID="rule" class="text-base leading-[22px] tabular-nums text-mid">
                {ruleLine(now.start)}
              </Text>
              {when === undefined ? null : (
                <Text testID="next" class="text-sm leading-[18px] tabular-nums text-weak">
                  {when}
                </Text>
              )}
              {model === "" ? null : (
                <Text testID="model" class="text-sm leading-[18px] text-weak">
                  {model}
                </Text>
              )}
            </View>
          );
        }}
        {() => {
          const now = task();
          if (now === undefined) return null;
          return (
            <View class="gap-2">
              <View class="flex-row gap-3">
                <ActionButton testID="toggle" kind="fill" label={now.paused ? WORDS.resume : WORDS.pause} disabled={pausing()} onPress={() => void toggle()} />
                {hasRunNow(now) ? <ActionButton testID="run-now" kind="fill" label={WORDS.runNow} disabled={lastRunWorking(now) || running()} onPress={() => void runNow()} /> : null}
              </View>
              {hasRunNow(now) && lastRunWorking(now) ? (
                <Text testID="run-now-line" class="text-sm leading-[18px] text-weak">
                  {WORDS.lastRunWorking}
                </Text>
              ) : null}
            </View>
          );
        }}
        {() => {
          const line = problem();
          return line === undefined ? null : (
            <Text testID="problem" class="text-base leading-[22px] text-err">
              {line}
            </Text>
          );
        }}
        {() =>
          months().map((month) => (
            <View testID={`month:${month.key}`}>
              <GroupHeading text={month.title} count={month.runs.length} />
              {month.runs.map((run, at) => (
                <RunRow run={run} last={at === month.runs.length - 1} onPress={(chosen) => props.onOpen({ chat: chosen.id, title: chosen.id, task: chosen.id, from: untracked(task)?.title ?? id })} />
              ))}
            </View>
          ))
        }
      </Scroll>
    </View>
  );
}

/** The page of one scheduled task (opened from the Scheduled filter of Tasks). */
export function ScheduledPage(props: {
  readonly connection: Connection;
  readonly opened: Opened;
  readonly onBack: () => void;
  /** Opens a run above this page. */
  readonly onOpen: (opened: Opened) => void;
}) {
  return (
    <>
      {() => {
        const client = props.connection.client();
        if (client === undefined) return <View testID="scheduled-page" class="flex-1 bg-sheet" />;
        return untracked(() => <ScheduledBody connection={props.connection} opened={props.opened} client={client} onBack={props.onBack} onOpen={props.onOpen} />);
      }}
    </>
  );
}
