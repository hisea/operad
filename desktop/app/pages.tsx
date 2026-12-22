// The fixed pages (ADR 0002 D10) in the settled design (desktop/design, commit
// f7fe18f): the Inbox (one sheet with list and open thing, or empty page with
// working tasks), Tasks (a full-width table grouped by state, up to 1120px),
// and a project's or a bot's page (its tasks and sheet). Every request is the
// generated client's.
import { batch, cleanup, computed, effect, List, Scroll, signal, type Signal, Text, token, untracked, View, windowSize } from "nsh";
import { AgentIcon } from "./agentmark";
import { FILL, openClose, popupMotion, revealed } from "./motion";
import { Button as BaseButton, Input, Menu, MenuItem } from "nsh/base";
import type { InputRef, JSX, ScrollRef, ViewRef } from "nsh/types";
import type { ApprovalAsked, CheckResult, Done, Inbox, InboxItem, OperadClient, Owner, Question, Review, TaskDetail, TaskList, TaskState, TaskSummary } from "../src/api/operad-api";
import { OperadApiError } from "../src/api/operad-api";
import { messageOf } from "../src/logic/host";
import { httpsLink } from "../src/logic/links";
import { clampListWidth, listMax } from "../src/logic/listwidth";
import { ago, checkDuration, checksFailed, filterTasks, groupByState, shortModel, TASKS_FILTERS, tasksTableColumns, visibleCheck, type TasksFilter } from "../src/logic/steps";
import { askedApproval, chainFailed, chainLineChangeIn, chainRowLinksChangeIn, chainRows } from "../src/logic/chain";
import { orderFindings } from "../src/logic/chatpage";
import { stateIcon } from "../src/logic/stateicon";
import { inboxItemKey, inboxWithout, itemChat, answerFor, confirmationFor, isReviewStep, reviewIsOpen, taskActions, taskIsAsking, taskListRows, taskNote, taskStateLine, waitingForTask, waitingIndex, waitingTasksText, withoutReviews, type TaskAction } from "../src/logic/tasks";
import { STATE_WORDS, STEP_WORDS, WORDS } from "../src/logic/words";
import { Approval, ChainRowLinks } from "./chain";
import { changes, readClock } from "./changes";
import { readInbox, type Tickets } from "../src/logic/heldinbox";
import { Answers, CoalescedRead, keepSame, touchesInbox, touchesTasks, type Change } from "../src/logic/changes";
import { FindingsList } from "./findings";
import type { ChipEnv } from "./taskchip";
import type { FollowState } from "../src/logic/chatstate";
import { ChatPage } from "./chat";
import { chooseListWidth, ListEdge, listWidth } from "./listedge";
import { interfaceScale } from "./scale";
import { newestOfText } from "../src/logic/jump";
import type { Jumping } from "./jumping";
import { BACK_SHIFT, ICON_END_SHIFT, scaled } from "../src/logic/toolbaredge";
import { liveClock } from "./liveclock";
import { shadow } from "./raised";
import { isHeld } from "./taskbook";
import { IdLine, TaskId } from "./taskid";
import { codeStyle } from "./typeface";
import { questionHeading, questionRows, serverWord } from "../src/logic/serverquestion";
import { ScheduledTasks, useScheduledList } from "./scheduled";
import { TopicMenu } from "./topics";
import { withoutTemplates } from "../src/logic/scheduled";
import { taskReasonText } from "../src/logic/serverlines";
import { MENU_ITEM_CLASS } from "./choiceitem";
import { Button as UiButton, Column, edgeOn, isNarrow, NARROW_WIDTH, FRAME, Group, Icon, LoadFailed, Notice, Problem, QuestionText, Row, Sheet, StateMark, Steps, Tabs, Title, Toolbar, Weak, type ToolbarEdge } from "./ui";

export type ChatOrigin =
  | { readonly page: "inbox" }
  | { readonly page: "tasks"; readonly project?: string; readonly bot?: string }
  | { readonly page: "project"; readonly project: string; readonly name: string; readonly chat: string }
  | { readonly page: "bot"; readonly bot: string; readonly name: string; readonly chat: string }
  | { readonly page: "topic"; readonly bot: string; readonly name: string; readonly chat: string }
  | { readonly page: "task"; readonly chat: string; readonly title: string; readonly from?: ChatOrigin };

export type RiskKind = "close" | "failedChecks";

export type Route =
  | { readonly page: "inbox" }
  | { readonly page: "projects" }
  | { readonly page: "bots" }
  | { readonly page: "project"; readonly project: string; readonly name: string; readonly chat: string }
  | { readonly page: "bot"; readonly bot: string; readonly name: string; readonly chat: string }
  /** The New bot page on the sheet; `back` is where the person was, which Cancel goes back to. */
  | { readonly page: "botnew"; readonly back: Route }
  /** A bot's settings, from the bar of its chat or the skills menu of its message field; `section` is where the page opens. */
  | { readonly page: "botsettings"; readonly bot: string; readonly name: string; readonly chat: string; readonly section?: "skills" | "servers" }
  // One topic of a bot (a chat beside its own); `rename` opens it with the title in edit.
  | { readonly page: "topic"; readonly bot: string; readonly name: string; readonly chat: string; readonly rename?: boolean }
  // A bot's All topics page.
  | { readonly page: "topics"; readonly bot: string; readonly name: string }
  | { readonly page: "tasks"; readonly project?: string; readonly bot?: string }
  | { readonly page: "chat"; readonly chat: string; readonly from?: ChatOrigin; readonly risk?: RiskKind }
  /** One scheduled task: its rule, its next time and all its runs; `project` and `bot` are the Tasks page it came from. */
  | { readonly page: "scheduled"; readonly task: string; readonly project?: string; readonly bot?: string }
  | { readonly page: "terminal" }
  /** The wiki, the knowledge base the bots write: read here, never changed. */
  | { readonly page: "wiki" }
  | { readonly page: "settings" }
  | { readonly page: "server" };

export interface PageProps {
  readonly client: OperadClient;
  readonly go: (route: Route) => void;
  readonly ownerName?: (owner: Owner) => string;
  /** The inbox the app holds, whose questions name the tasks waiting on the person. */
  readonly inbox?: () => Inbox | undefined;
  readonly reset?: () => number;
  readonly sidebarClosed?: () => boolean;
  /** Keeps the list's width in `desktop.json` (once, when a drag ends). */
  readonly saveListWidth?: (width: number) => void;
  readonly onConnectionChange?: (state: FollowState) => void;
  /** A question of an opened chat was answered or ended: the inbox the app holds loses it at once. */
  readonly onQuestionClosed?: (chat: string, question: string) => void;
}

/** Below this width the list goes away and a back button leads to it (the Narrow board). */
export { NARROW_WIDTH, isNarrow };

/** How often a task list made a row and drew its list: what a test counts to see that a switch does little. */
export const builds = { rows: 0, list: 0, waits: 0 };

/** The states Active shows: the tasks that are open. */
const ACTIVE_STATES: readonly TaskState[] = ["pending", "working", "queued"];

/** Preserved filter and scroll offset per Tasks scope so returning from a task keeps both. */
const tasksMemory = new Map<string, { filter: TasksFilter; scrollY: number; selected?: string; scheduled?: boolean }>();

export type Loaded<T> =
  | { readonly state: "loading" }
  | { readonly state: "loaded"; readonly value: T }
  | { readonly state: "failed"; readonly message: string };

/**
 * Reads once, and again on `reload`. With `follow` it also reads again, quietly, when the change stream says
 * something it names changed: the list stays as it is (never "loading"), a failed read keeps what is shown,
 * `same` keeps each row that did not change as the same object, and an answer older than one already shown is
 * dropped. Events that come together make one read at a time and one after it.
 */
export function load<T>(
  read: () => Promise<T>,
  follow?: { readonly relevant: (change: Change) => boolean; readonly same?: (before: T, next: T) => T },
  onShown?: (value: T) => void,
  /** The order of the answers when another place shares it (the held inbox); else this list's own. */
  tickets: Tickets = new Answers(),
  /** Whether the first read starts now; a list that is not shown yet starts it with `reload`. */
  start = true,
) {
  const loaded = signal<Loaded<T>>({ state: "loading" });
  const answers = tickets;
  // An answer that comes after the page is gone is shown nowhere.
  let gone = false;
  cleanup(() => {
    gone = true;
  });
  const run = (quiet: boolean): Promise<void> => {
    if (!quiet && loaded().state === "failed") loaded.set({ state: "loading" });
    const ticket = answers.ticket();
    return read().then(
      (value) => {
        if (gone) return;
        if (!answers.accept(ticket)) {
          // Someone else's newer answer (the held inbox's) was shown first: with nothing of this list shown yet, read again.
          if (loaded().state !== "loaded") void run(quiet);
          return;
        }
        const now = loaded();
        // Only a quiet read keeps the rows that did not change; a read a person asked for shows its answer as it comes.
        const next = quiet && now.state === "loaded" && follow?.same !== undefined ? follow.same(now.value, value) : value;
        if (quiet && now.state === "loaded" && next === now.value) return;
        onShown?.(next);
        loaded.set({ state: "loaded", value: next });
      },
      (error: unknown) => {
        if (gone || quiet || !answers.accept(ticket)) return;
        loaded.set({ state: "failed", message: messageOf(error) });
      },
    );
  };
  const reload = (): void => void run(false);
  if (start) reload();
  if (follow !== undefined) {
    const quiet = new CoalescedRead(() => run(true), readClock);
    const stop = changes.subscribe((change) => {
      if (follow.relevant(change)) quiet.request();
    });
    cleanup(() => {
      stop();
      quiet.dispose();
    });
  }
  return {
    loaded,
    reload,
    /** A quiet read: what is shown stays, and the answer replaces it keeping the rows that did not change. */
    refresh: (): void => void run(true),
    /** Shows a value another reader's accepted answer gave (the held inbox), keeping the rows that did not change. */
    adopt: (value: T) => {
      if (gone) return;
      const now = loaded();
      const next = now.state === "loaded" && follow?.same !== undefined ? follow.same(now.value, value) : value;
      if (now.state === "loaded" && next === now.value) return;
      onShown?.(next);
      loaded.set({ state: "loaded", value: next });
    },
    set: (value: T) => {
      // What a person's own action showed is newer than any read that began before it.
      answers.accept(answers.ticket());
      onShown?.(value);
      loaded.set({ state: "loaded", value });
    },
  };
}

/** One entry of the Inbox list: a group's heading, or the key of a row. */
type InboxEntry = { readonly key: string; readonly heading?: string };

/** The groups of the Inbox list: their heading and the keys of their rows in order. */
type InboxLayout = readonly { readonly heading: string | undefined; readonly keys: readonly string[] }[];

function sameInboxLayout(before: Loaded<InboxLayout>, next: Loaded<InboxLayout>): boolean {
  if (before.state === "loaded" && next.state === "loaded") return JSON.stringify(before.value) === JSON.stringify(next.value);
  if (before.state === "failed" && next.state === "failed") return before.message === next.message;
  return before.state === next.state;
}

/** The groups of the Tasks list: their state and the ids of their rows in order. */
type TasksLayout = readonly { readonly state: TaskState; readonly ids: readonly string[] }[];

/** Two views of a load that show the same: the same state, or the same groups in the same order. */
function sameLayout(before: Loaded<TasksLayout>, next: Loaded<TasksLayout>): boolean {
  if (before.state === "loaded" && next.state === "loaded") return JSON.stringify(before.value) === JSON.stringify(next.value);
  if (before.state === "failed" && next.state === "failed") return before.message === next.message;
  return before.state === next.state;
}

/** The tasks of the next read, each row that did not change being the object it was. */
function sameTasks(before: { readonly tasks: readonly TaskSummary[] }, next: { readonly tasks: readonly TaskSummary[] }) {
  const tasks = keepSame(before.tasks, next.tasks, (task) => task.id);
  return tasks === before.tasks ? before : { ...next, tasks };
}

/** The inbox of the next read, each item that did not change being the object it was. */
function sameInbox(before: Inbox, next: Inbox): Inbox {
  const items = keepSame(before.items, next.items, inboxItemKey);
  return items === before.items ? before : { ...next, items };
}

/** The lists of tasks the pages follow: all of them, or those of one project or bot. */
const followTasks = (owner?: { readonly project?: string | undefined; readonly bot?: string | undefined }) => ({
  relevant: (change: Change) => touchesTasks(change, owner),
  same: sameTasks,
});

/** Reads `TaskDetail` (for real `check.passed` results) for pending tasks, cached by id + updatedAt. */
function useCheckCache(client: OperadClient) {
  const details = signal<ReadonlyMap<string, TaskDetail>>(new Map());
  const pending = new Set<string>();
  const ensure = (tasks: readonly TaskSummary[]): void => {
    for (const task of tasks) {
      if (task.state !== "pending") continue;
      const key = `${task.id}:${task.updatedAt}`;
      if (details().has(key) || pending.has(key)) continue;
      pending.add(key);
      void client.readTask(task.id).then(
        (detail) => {
          pending.delete(key);
          details.update((prev) => {
            const next = new Map(prev);
            next.set(key, detail);
            return next;
          });
        },
        () => {
          pending.delete(key);
        },
      );
    }
  };
  const detailOf = (task: TaskSummary): TaskDetail | undefined => details().get(`${task.id}:${task.updatedAt}`);
  const checkOf = (task: TaskSummary): CheckResult | undefined => detailOf(task)?.check;
  const reviewOf = (task: TaskSummary): Review | undefined => detailOf(task)?.review;
  const tookOf = (task: TaskSummary): string | undefined => checkDuration(detailOf(task));
  return { ensure, detailOf, checkOf, reviewOf, tookOf };
}

/** Back button in a sheet toolbar: `<left chevron> <label>`, matching TaskPending / Narrow boards. */
export function BackButton(props: { readonly label: string; readonly onPress: () => void; readonly edge?: ToolbarEdge }) {
  return (
    <BaseButton
      testID="back"
      accessibilityLabel={WORDS.backTo(props.label)}
      onPress={props.onPress}
      style={edgeOn(props.edge) ? [FILL, { marginLeft: scaled(BACK_SHIFT, interfaceScale()) }] : FILL} class={`${edgeOn(props.edge) ? "" : "ml-[calc(var(--u)*-13)] "}h-(--size-control) shrink-0 flex-row items-center gap-[calc(var(--u)*4)] rounded-(--radius-8) pr-[calc(var(--u)*10)] pl-[calc(var(--u)*6)] hover:bg-fill focus-visible:ring-2 focus-visible:ring-now`}
    >
      <Icon name="left" color={token("mid")} />
      <Text class="text-(length:--fs-ui-13) font-medium text-mid">{props.label}</Text>
    </BaseButton>
  );
}

/** Breadcrumb in a task toolbar: `project / id`, the id a pill that copies it and a Tab stop. */
export function TaskBreadcrumb(props: { readonly owner: string; readonly id: string }) {
  return (
    <View class="min-w-0 flex-row items-center gap-[calc(var(--u)*4)]">
      <Text testID="crumb" class="text-(length:--fs-ui-13) text-weak line-clamp-1">{props.owner}</Text>
      <Text class="px-[calc(var(--u)*4)] text-(length:--fs-ui-13) text-faint">/</Text>
      <TaskId id={props.id} slot={`toolbar:${props.id}`} />
    </View>
  );
}

function Rows<T>(props: {
  readonly loaded: () => Loaded<T>;
  readonly onRetry?: () => void;
  readonly rows: (value: T) => readonly unknown[];
  readonly children: (value: T) => JSX.Element;
}) {
  return (
    <View class="gap-[calc(var(--u)*10)]">
      {() => {
        const loaded = props.loaded();
        if (loaded.state === "loading") return <View class="px-[calc(var(--u)*12)] pt-[calc(var(--u)*8)]"><Weak text="…" /></View>;
        if (loaded.state === "failed") {
          return (
            <View class="px-[calc(var(--u)*12)] pt-[calc(var(--u)*8)]">
              <LoadFailed testID="load-error" retryTestID="retry-load" text={loaded.message} {...(props.onRetry === undefined ? {} : { onRetry: props.onRetry })} />
            </View>
          );
        }
        if (props.rows(loaded.value).length === 0) return <View class="px-[calc(var(--u)*12)] pt-[calc(var(--u)*8)] pb-[calc(var(--u)*2)]"><Weak text={WORDS.empty} /></View>;
        return props.children(loaded.value);
      }}
    </View>
  );
}

/**
 * The rows of a list column: its loading, failed or empty line, or the rows, of which only those near the visible part exist.
 * A change of the rows leaves the list as it is; only a change of what it shows (loading, failed, empty, rows) draws it again.
 */
function RowList<T>(props: {
  readonly loaded: () => Loaded<unknown>;
  readonly onRetry?: () => void;
  readonly each: () => readonly T[];
  readonly keyOf: (item: T) => string;
  readonly testID: string;
  readonly children: (item: () => T) => JSX.Element;
}) {
  const phase = computed(
    (): string => {
      const now = props.loaded();
      if (now.state === "failed") return `failed:${now.message}`;
      if (now.state === "loading") return "loading";
      return props.each().length === 0 ? "empty" : "rows";
    },
  );
  return (
    <View class="flex-1 min-h-0">
      {() => {
        const now = phase();
        if (now === "loading") return <View class="px-[calc(var(--u)*20)] pt-[calc(var(--u)*12)]"><Weak text="…" /></View>;
        if (now.startsWith("failed:")) {
          return (
            <View class="px-[calc(var(--u)*20)] pt-[calc(var(--u)*12)]">
              <LoadFailed testID="load-error" retryTestID="retry-load" text={now.slice("failed:".length)} {...(props.onRetry === undefined ? {} : { onRetry: props.onRetry })} />
            </View>
          );
        }
        if (now === "empty") return <View class="px-[calc(var(--u)*20)] pt-[calc(var(--u)*12)] pb-[calc(var(--u)*2)]"><Weak text={WORDS.empty} /></View>;
        return (
          <List testID={`${props.testID}-scroll`} class="flex-1 min-h-0" contentClass="w-full gap-[calc(var(--u)*10)] px-[calc(var(--u)*8)] pt-[calc(var(--u)*4)] pb-[calc(var(--u)*12)]" each={props.each()} keyExtractor={props.keyOf} estimatedItemSize={Math.round((88 * interfaceScale()) / 100)}>
            {(item) => props.children(item)}
          </List>
        );
      }}
    </View>
  );
}

/** The list column inside the one sheet: its heading + count, then rows separated by 10px, with a right `edge` divider on wide. */
export function ListColumn(props: {
  readonly heading: string;
  readonly count?: number | (() => number);
  readonly action?: JSX.Element;
  readonly children?: JSX.Element;
  /** The children are a list that scrolls itself. */
  readonly bare?: boolean;
  readonly testID?: string;
  readonly sidebarClosed?: () => boolean;
  readonly saveListWidth?: (width: number) => void;
}) {
  const max = (): number => listMax(windowSize().width, FRAME.sidebarWidthPx(props.sidebarClosed?.() ?? false));
  const width = (): number => clampListWidth(listWidth(), max());
  return (
    <View
      testID={props.testID ?? "list"}
      class={`min-h-0 flex-col ${isNarrow() ? "flex-1" : `relative shrink-0 ${FRAME.listDivider}`}`}
      style={isNarrow() ? undefined : { width: width() }}
    >
      <View testID="list-head" class="h-(--size-toolbar) shrink-0 flex-row items-center gap-[calc(var(--u)*8)] px-[calc(var(--u)*20)]">
        <Text role="header" class="text-(length:--fs-ui-15) leading-5 font-semibold text-ink">
          {props.heading}
        </Text>
        {() => {
          const count = typeof props.count === "function" ? props.count() : props.count;
          return count === undefined || count === 0 ? null : (
            <Text testID="list-count" class="text-(length:--fs-ui-13) font-normal tabular-nums text-weak">{String(count)}</Text>
          );
        }}
        <View class="flex-1" />
        {props.action}
      </View>
      {props.bare === true ? (
        props.children
      ) : (
        <Scroll testID={`${props.testID ?? "list"}-scroll`} class="flex-1 min-h-0" contentClass="w-full px-[calc(var(--u)*8)] pt-[calc(var(--u)*4)] pb-[calc(var(--u)*12)]">
          {props.children}
        </Scroll>
      )}
      {isNarrow() ? null : <ListEdge width={width} max={max} set={chooseListWidth} save={(next) => props.saveListWidth?.(next)} />}
    </View>
  );
}

/**
 * One sheet holding the list and the open thing side by side separated by one
 * `edge` line; in a narrow window one of them at a time, with a back button.
 */
export function ListAndSheet(props: {
  readonly list: () => JSX.Element;
  readonly sheet: (backButton: JSX.Element | null) => JSX.Element;
  readonly open: () => boolean;
  readonly backLabel: string;
  readonly onBack: () => void;
}) {
  return (
    <Sheet>
      {() => {
        if (!isNarrow()) {
          return (
            <View class="flex-1 min-h-0 flex-row">
              {props.list()}
              <View testID="detail" class="flex-1 min-w-0 min-h-0 flex-col">
                {props.sheet(null)}
              </View>
            </View>
          );
        }
        if (!props.open()) return props.list();
        return (
          <View testID="detail" class="flex-1 min-w-0 min-h-0 flex-col">
            {props.sheet(<BackButton edge label={props.backLabel} onPress={props.onBack} />)}
          </View>
        );
      }}
    </Sheet>
  );
}

const ACTION_WORDS: Readonly<Record<TaskAction, string>> = {
  get done() {
    return WORDS.done;
  },
  get runChecksAgain() {
    return WORDS.runChecksAgain;
  },
  get moveToFront() {
    return WORDS.moveToFront;
  },
  get close() {
    return WORDS.close;
  },
};

/** The three-dot More menu (`⋯`) for secondary/destructive task actions. */
export function MoreMenu(props: {
  readonly taskId: string;
  readonly items: readonly { readonly action: TaskAction; readonly label: string; readonly onSelect: () => void }[];
  readonly sm?: boolean;
  /** At the right end of a chat-style page's toolbar: the dots end on its edge, the hover circle hangs past it. */
  readonly edge?: boolean;
}) {
  if (props.items.length === 0) return null;
  const size = props.sm === true ? "size-(--size-control-sm)" : "size-(--size-control)";
  return (
    <Menu
      placement="bottom"
      align="end"
      offset={4}
      popupClass="w-[176px] rounded-(--radius-16) bg-menu p-[calc(var(--u)*6)]"
      popupStyle={popupMotion("bottom", "end").popupStyle}
      popupStartingStyle={popupMotion("bottom", "end").popupStartingStyle}
      popupEndingStyle={popupMotion("bottom", "end").popupEndingStyle}
      trigger={
        <BaseButton
          testID={`more:${props.taskId}`}
          accessibilityLabel="…"
          style={edgeOn(props.edge) ? [FILL, { marginRight: scaled(ICON_END_SHIFT, interfaceScale()) }] : FILL} class={`${size} shrink-0 items-center justify-center rounded-full hover:bg-fill focus-visible:ring-2 focus-visible:ring-now`}
        >
          <Icon name="more" color={token("weak")} />
        </BaseButton>
      }
    >
      {props.items.map((item) => (
        <MenuItem
          testID={`${item.action}:${props.taskId}`}
          onSelect={item.onSelect}
          style={FILL} class={`w-full ${MENU_ITEM_CLASS} hover:bg-fill focus:bg-fill`}
        >
          <Text class="text-(length:--fs-ui-13) leading-[18px] text-ink">{item.label}</Text>
        </MenuItem>
      ))}
    </Menu>
  );
}

/**
 * The task's toolbar actions and risk notices:
 * - From the right: Done (solid `pri`, or secondary `fill` when checks failed), Run checks again, More `⋯`.
 * - Close is ONLY in the More menu, and opens a `risk` Notice ("A closed task cannot be opened again.").
 * - Done on failed checks opens a `risk` Notice and only "Done anyway" accepts.
 * - While a risk Notice is shown, Done is hidden.
 */
/** What a task's controls hold that must outlive the row that shows them. */
export type TaskMemory = Map<
  string,
  {
    readonly refusal: Signal<string | undefined>;
    readonly status: Signal<string | undefined>;
    readonly confirmDone: Signal<{ readonly reason: string | undefined; readonly body: Done } | undefined>;
    readonly confirmClose: Signal<boolean>;
  }
>;

export function useTaskControls(options: {
  readonly task: () => TaskSummary;
  readonly check?: () => CheckResult | undefined;
  /** Whether the person may end a working chain now, as its detail says. */
  readonly mayAccept?: () => boolean;
  readonly dependents?: () => readonly TaskSummary[];
  readonly client: OperadClient;
  readonly onChange: (task: TaskSummary) => void;
  readonly onStatus?: (line: string) => void;
  readonly initialRisk?: RiskKind;
  readonly onOpenRisk?: (risk: RiskKind) => void;
  /** Keeps a task's refusal, status and opened confirmation while its row is made again. */
  readonly memory?: TaskMemory;
}) {
  const kept = options.memory?.get(options.task().id);
  const refusal = kept?.refusal ?? signal<string | undefined>(undefined);
  const status = kept?.status ?? signal<string | undefined>(undefined);
  const confirmDone = kept?.confirmDone ?? signal<{ readonly reason: string | undefined; readonly body: Done } | undefined>(undefined);
  const confirmClose = kept?.confirmClose ?? signal(false);
  if (kept === undefined) options.memory?.set(options.task().id, { refusal, status, confirmDone, confirmClose });

  const actionsOf = (task: TaskSummary): readonly TaskAction[] =>
    taskActions(task.state, task.step, {
      ...(task.progress === undefined ? {} : { progress: task.progress }),
      mayAccept: options.mayAccept?.() === true,
    });
  /** Done is the one solid button where the person's word is what the task waits for. */
  const doneKind = (task: TaskSummary): "pri" | "fill" =>
    checksFailed(task, options.check?.()) || chainFailed(task) || task.state === "working" ? "fill" : "pri";
  /** Why a Done goes past failed checks: a chain's own reason, as an older check may say another. */
  const knownReason = (task: TaskSummary): string | undefined => (task.progress === undefined ? options.check?.()?.reason : taskReasonText(task));

  if (options.initialRisk === "close") {
    confirmClose.set(true);
  } else if (options.initialRisk === "failedChecks") {
    confirmDone.set({
      reason: knownReason(options.task()),
      body: { pastFailedChecks: true },
    });
  }

  const showingRisk = (): boolean => confirmClose() || confirmDone() !== undefined;

  const act = async (call: () => Promise<TaskSummary>, sent?: Done): Promise<void> => {
    refusal.set(undefined);
    status.set(undefined);
    confirmDone.set(undefined);
    confirmClose.set(false);
    try {
      const changed = await call();
      if (sent !== undefined) {
        const next = options.dependents?.()[0];
        if (next !== undefined) {
          const line = WORDS.mergingStarts(next.title ?? next.id);
          if (options.onStatus !== undefined) options.onStatus(line);
          else status.set(line);
        }
      }
      options.onChange(changed);
    } catch (error) {
      const message = messageOf(error);
      if (sent !== undefined && error instanceof OperadApiError) {
        const next = confirmationFor(message, sent);
        if (next !== undefined) {
          confirmDone.set({ reason: message, body: next });
          return;
        }
      }
      refusal.set(message);
    }
  };

  const requestDone = (): void => {
    const task = options.task();
    const check = options.check?.();
    if (checksFailed(task, check)) {
      if (options.onOpenRisk !== undefined) {
        options.onOpenRisk("failedChecks");
        return;
      }
      refusal.set(undefined);
      confirmClose.set(false);
      confirmDone.set({
        reason: knownReason(task),
        body: { pastFailedChecks: true },
      });
      return;
    }
    void act(() => options.client.doneTask(task.id, {}), {});
  };

  const requestClose = (): void => {
    if (options.onOpenRisk !== undefined) {
      options.onOpenRisk("close");
      return;
    }
    refusal.set(undefined);
    confirmDone.set(undefined);
    confirmClose.set(true);
  };

  const runImmediate = (action: "runChecksAgain" | "moveToFront"): void => {
    const task = options.task();
    if (action === "runChecksAgain") void act(() => options.client.runChecksAgain(task.id));
    else void act(() => options.client.moveTaskToFront(task.id));
  };

  const toolbarActions = (): JSX.Element | null => {
    const task = options.task();
    const available = actionsOf(task);
    if (available.length === 0) return null;
    const moreItems: { readonly action: TaskAction; readonly label: string; readonly onSelect: () => void }[] = [];
    if (available.includes("moveToFront")) {
      moreItems.push({ action: "moveToFront", label: ACTION_WORDS.moveToFront, onSelect: () => runImmediate("moveToFront") });
    }
    if (available.includes("close")) {
      moreItems.push({ action: "close", label: ACTION_WORDS.close, onSelect: requestClose });
    }
    const kind = doneKind(task);
    const doneShown = available.includes("done") && !showingRisk();
    const lastIsDots = !available.includes("runChecksAgain") && !doneShown;
    return (
      <View class="flex-row items-center gap-[calc(var(--u)*6)]">
        <MoreMenu taskId={task.id} items={moreItems} edge={lastIsDots} />
        {available.includes("runChecksAgain") ? (
          <UiButton label={WORDS.runChecksAgain} testID={`runChecksAgain:${task.id}`} kind="fill" onPress={() => runImmediate("runChecksAgain")} />
        ) : null}
        {doneShown ? (
          <UiButton label={WORDS.done} testID={`done:${task.id}`} kind={kind} onPress={requestDone} />
        ) : null}
      </View>
    );
  };

  const tableActions = (): JSX.Element => {
    const task = options.task();
    const available = actionsOf(task);
    if (available.length === 0) return <View class="w-[84px] shrink-0" />;
    const moreItems: { readonly action: TaskAction; readonly label: string; readonly onSelect: () => void }[] = [];
    if (available.includes("runChecksAgain")) {
      moreItems.push({ action: "runChecksAgain", label: ACTION_WORDS.runChecksAgain, onSelect: () => runImmediate("runChecksAgain") });
    }
    if (available.includes("moveToFront")) {
      moreItems.push({ action: "moveToFront", label: ACTION_WORDS.moveToFront, onSelect: () => runImmediate("moveToFront") });
    }
    if (available.includes("close")) {
      moreItems.push({ action: "close", label: ACTION_WORDS.close, onSelect: requestClose });
    }
    const kind = doneKind(task);
    return (
      <View class="w-[84px] shrink-0 flex-row items-center justify-end gap-[calc(var(--u)*4)]">
        {available.includes("done") ? (
          <UiButton label={WORDS.done} testID={`done:${task.id}`} kind={kind} sm onPress={requestDone} />
        ) : null}
        <MoreMenu taskId={task.id} items={moreItems} sm />
      </View>
    );
  };

  // What the notice slot holds now: a risk notice, a refusal or a status line, or nothing.
  const noticeContent = (): JSX.Element | null => {
        const task = options.task();
        if (confirmClose()) {
          return (
            <Notice text={WORDS.closeNotice} risk testID={`risk-close:${task.id}`}>
              <UiButton label={WORDS.cancel} kind="gho" testID={`cancel-close:${task.id}`} onPress={() => confirmClose.set(false)} />
              <UiButton
                label={WORDS.close}
                kind="dng"
                testID={`confirm-close:${task.id}`}
                onPress={() => void act(() => options.client.closeTask(task.id))}
              />
            </Notice>
          );
        }
        const pendingDone = confirmDone();
        if (pendingDone !== undefined) {
          const reason = pendingDone.reason ?? knownReason(task) ?? WORDS.checksFailed;
          return (
            <Notice text={reason} risk testID={`risk-done:${task.id}`}>
              <UiButton label={WORDS.cancel} kind="gho" testID={`cancel:${task.id}`} onPress={() => confirmDone.set(undefined)} />
              <UiButton
                label={WORDS.confirmDone}
                kind="dng"
                testID={`confirm:${task.id}`}
                onPress={() => void act(() => options.client.doneTask(task.id, pendingDone.body), pendingDone.body)}
              />
            </Notice>
          );
        }
        const line = refusal();
        if (line !== undefined) return <Problem text={line} />;
        const info = status();
        return info === undefined ? null : <Notice text={info} testID={`status:${task.id}`} />;
  };
  const notice = (): JSX.Element => <View>{noticeContent}</View>;

  const hasPrimaryAction = (): boolean => {
    const task = options.task();
    return task.state === "pending" && doneKind(task) === "pri" && !showingRisk();
  };

  return { toolbarActions, tableActions, notice, noticeContent, showingRisk, hasPrimaryAction };
}

/** The line under a task title: step bars, state said once, and model at the right end. An id in the state's words is a pill; no elapsed time. */
export function StateLine(props: { readonly task: TaskSummary; readonly check?: CheckResult; readonly asking?: boolean }) {
  const model = shortModel(props.task.model);
  return (
    <View testID={`state-line:${props.task.id}`} class="flex-row items-center gap-[calc(var(--u)*10)]">
      <Steps task={props.task} {...(props.check === undefined ? {} : { check: props.check })} asking={props.asking === true} />
      <View class="min-w-0 flex-1">
        <IdLine testID={`state-text:${props.task.id}`} slot={`state:${props.task.id}`} line={taskStateLine(props.task)} class="text-(length:--fs-ui-13) leading-[18px] text-weak line-clamp-1" />
      </View>
      {model === "" ? null : <Text testID={`state-model:${props.task.id}`} class="shrink-0 text-(length:--fs-ui-13) leading-[18px] text-weak">{model}</Text>}
    </View>
  );
}

/**
 * A bounded, internally scrolling log that opens at its end, where failed tests
 * appear, and stays there as it grows, until the person scrolls away from it.
 */
export function LogTail(props: {
  readonly testID: string;
  readonly text: () => string;
  /** The box's largest height. */
  readonly class: string;
  readonly contentClass?: string;
  /** Text of 12 in place of 13. */
  readonly small?: boolean;
  /** The box is an output the button that jumps to the end serves: where it stands, what is new, and how to reach its end. */
  readonly tail?: { readonly jump: Jumping; readonly bind: (toEnd: () => void) => void };
}) {
  let scrollRef: ScrollRef | undefined;
  let scrolledFor: string | undefined;
  let atEnd = true;
  let height = 0;
  const scrollToBottom = (): void => {
    const text = props.text();
    if (scrolledFor === text || !atEnd) return;
    scrolledFor = text;
    scrollRef?.scrollToEnd({ animated: false });
  };
  const tail = props.tail;
  if (tail !== undefined) {
    tail.bind(() => {
      atEnd = true;
      scrollRef?.scrollToEnd({ animated: false });
    });
    effect(() => tail.jump.arrived(newestOfText(props.text())));
  }
  return (
    <Scroll
      ref={(el) => {
        scrollRef = el;
      }}
      testID={`${props.testID}-scroll`}
      class={props.class}
      contentClass={props.contentClass ?? ""}
      onScroll={(event) => {
        const { offset, size, contentSize } = event;
        // Where the person is only counts while the text stands still: text that arrives moves the end away.
        if (contentSize.height === height) atEnd = offset.y + size.height >= contentSize.height - 24;
        height = contentSize.height;
        tail?.jump.scrolled(event);
      }}
      onLayout={({ bounds }) => tail?.jump.placed({ viewport: bounds.size.height })}
    >
      <View
        onLayout={({ bounds }) => {
          tail?.jump.placed({ content: bounds.size.height });
          scrollToBottom();
        }}
      >
        <Text style={codeStyle()} testID={props.testID} class={`font-mono ${props.small === true ? "text-(length:--fs-code-12)" : "text-(length:--fs-code-13)"} leading-5 text-mid`}>
          {() => props.text()}
        </Text>
        <View testID={`${props.testID}-end`} class="h-px" />
      </View>
    </Scroll>
  );
}

// The raised card's rows: 44px tall, a 64px label, a hairline (9% ink) between rows.
const CARD_ROW = "min-h-11 flex-row gap-[calc(var(--u)*20)]";
const CARD_LABEL = "w-16 shrink-0 text-(length:--fs-ui-14) leading-5 text-weak";
const CARD_HAIRLINE = "border-t border-ink/9";

/**
 * Metadata in one raised card under a task's title/notice (TaskPending, TaskClose, Main boards):
 * Checks (passed/failed, plus failure details card when failed), Review (in review,
 * its findings or no findings) and "After it" (tasks waiting for this one). Uses
 * only ADR 0002 D2 approved words.
 */
export function hasTaskMetadata(props: { readonly check?: CheckResult; readonly review?: Review; readonly dependents?: readonly TaskSummary[] }): boolean {
  return props.check !== undefined || props.review !== undefined || (props.dependents ?? []).length > 0;
}

export function TaskMetadata(props: {
  /** The task whose metadata this is: the slot of a check mark kept for an id in the After it line. */
  readonly taskId: string;
  readonly check?: CheckResult;
  /** How long the latest finished check took; left out when the detail does not say. */
  readonly checkTook?: string;
  readonly review?: Review;
  readonly onOpenReview?: (review: Review) => void;
  readonly dependents?: readonly TaskSummary[];
  /** In a chat: the ids in the findings' summaries and fixes are chips. */
  readonly env?: ChipEnv;
}) {
  const check = props.check;
  const review = props.review;
  const dependents = props.dependents ?? [];
  const hasChecks = check !== undefined;
  const hasReview = review !== undefined;
  const hasAfter = dependents.length > 0;
  const hasFailureCard = check !== undefined && check.passed === false && (check.reason !== undefined || check.logTail !== undefined);
  if (!hasChecks && !hasReview && !hasAfter) return null;
  return (
    <View testID="task-metadata" class="gap-[calc(var(--u)*12)]">
      <View testID="task-card" style={{ boxShadow: shadow("card") }} class="rounded-(--radius-16) bg-lift px-[calc(var(--u)*16)] py-[calc(var(--u)*2)]">
        {hasChecks ? (
          <View testID="meta-checks" class={`${CARD_ROW} items-center`}>
            <Text class={CARD_LABEL}>{WORDS.checks}</Text>
            <Text class="min-w-0 flex-1 text-(length:--fs-ui-14) leading-5 font-medium text-ink line-clamp-1">
              {check.passed ? WORDS.passed : WORDS.failed}
            </Text>
            {props.checkTook === undefined ? null : (
              <Text testID="check-took" class="shrink-0 text-(length:--fs-ui-13) leading-[18px] tabular-nums text-weak">
                {props.checkTook}
              </Text>
            )}
          </View>
        ) : null}
        {review === undefined ? null : (
          <BaseButton
            testID="meta-review"
            accessibilityLabel={WORDS.review}
            onPress={() => props.onOpenReview?.(review)}
            class={`${CARD_ROW} ${hasChecks ? CARD_HAIRLINE : ""} w-full text-left focus-visible:ring-2 focus-visible:ring-now ${reviewIsOpen(review) ? "items-center" : "items-start"}`}
          >
            <Text class={`${CARD_LABEL} ${reviewIsOpen(review) ? "" : "pt-[calc(var(--u)*12)]"}`}>{WORDS.review}</Text>
            {reviewIsOpen(review) ? (
              <Text class="min-w-0 flex-1 text-(length:--fs-ui-14) leading-5 font-medium text-ink">{STEP_WORDS.review}</Text>
            ) : (
              <View class="min-w-0 flex-1 pt-[calc(var(--u)*8)]">
                <FindingsList findings={orderFindings(review.findings ?? [])} {...(props.env === undefined ? {} : { env: props.env })} />
              </View>
            )}
          </BaseButton>
        )}
        {hasAfter ? (
          <View testID="meta-after" class={`${CARD_ROW} ${hasChecks || hasReview ? CARD_HAIRLINE : ""} items-center`}>
            <Text class={CARD_LABEL}>{WORDS.afterIt}</Text>
            <View class="min-w-0 flex-1">
              <IdLine line={WORDS.joined(dependents.map((task) => task.title ?? task.id))} class="text-(length:--fs-ui-14) leading-5 font-medium text-ink line-clamp-1" tall slot={`after:${props.taskId}`} />
            </View>
          </View>
        ) : null}
      </View>
      {hasFailureCard ? (
        <View testID="check-failure" class="gap-[calc(var(--u)*8)] rounded-(--radius-16) bg-fill px-[calc(var(--u)*16)] py-[calc(var(--u)*12)]">
          {check.reason === undefined ? null : (
            <View testID="check-reason" class="flex-row items-center gap-[calc(var(--u)*8)]">
              <Icon name="x" color={token("err")} size={14} />
              <Text class="flex-1 text-sm font-medium text-ink">{check.reason}</Text>
            </View>
          )}
          {check.logTail === undefined ? null : <LogTail testID="check-log" text={() => check.logTail ?? ""} class="max-h-[240px]" contentClass="pl-[calc(var(--u)*22)]" />}
        </View>
      ) : null}
    </View>
  );
}

export interface QuestionDrafts {
  readonly text: (id: string) => string;
  readonly picked: (id: string) => readonly string[];
  readonly setText: (id: string, value: string) => void;
  readonly setPicked: (id: string, value: readonly string[]) => void;
  readonly drop: (id: string) => void;
}

/** Typed answer and picked options for open questions, keyed by question id. */
export function useQuestionDrafts(): QuestionDrafts {
  const drafts = signal<ReadonlyMap<string, { readonly text: string; readonly picked: readonly string[] }>>(new Map());
  const get = (id: string): { readonly text: string; readonly picked: readonly string[] } =>
    drafts().get(id) ?? { text: "", picked: [] };
  const write = (id: string, patch: { readonly text?: string; readonly picked?: readonly string[] }): void => {
    drafts.update((now) => {
      const current = now.get(id) ?? { text: "", picked: [] };
      const next = new Map(now);
      next.set(id, { text: patch.text ?? current.text, picked: patch.picked ?? current.picked });
      return next;
    });
  };
  return {
    text: (id) => get(id).text,
    picked: (id) => get(id).picked,
    setText: (id, value) => write(id, { text: value }),
    setPicked: (id, value) => write(id, { picked: value }),
    drop: (id) => {
      drafts.update((now) => {
        if (!now.has(id)) return now;
        const next = new Map(now);
        next.delete(id);
        return next;
      });
    },
  };
}

/**
 * A question an agent asks, answered in place: outlined with `edge` (radius-20),
 * options `radius-12` (chosen on `fill` with number and check in `now`), and the
 * answer field on `fill` (`radius-6`, 4px padding, clicking anywhere focuses it).
 */
export function QuestionCard(props: {
  readonly chat: string;
  readonly question: Question;
  readonly client: OperadClient;
  readonly text: () => string;
  readonly picked: () => readonly string[];
  readonly onText: (value: string) => void;
  readonly onPicked: (picked: readonly string[]) => void;
  readonly onAnswered: (shown: string) => void;
}) {
  const { question } = props;
  const refusal = signal<string | undefined>(undefined);
  let inputRef: InputRef | undefined;
  const choices = question.choices ?? [];
  const send = async (given: Parameters<typeof answerFor>[1]): Promise<void> => {
    refusal.set(undefined);
    try {
      const answer = answerFor(question, given);
      await props.client.answerQuestion(props.chat, question.id, answer.body);
      props.onAnswered(answer.shown);
    } catch (error) {
      refusal.set(messageOf(error));
    }
  };
  const yesNo = choices.length === 0 && question.freeText !== true;
  return (
    <View
      testID={`question-card:${question.id}`}
      style={{ boxShadow: shadow("soft") }}
      class="gap-[calc(var(--u)*8)] rounded-(--radius-20) bg-lift px-[calc(var(--u)*10)] pt-[calc(var(--u)*16)] pb-[calc(var(--u)*10)]"
    >
      <View class="px-[calc(var(--u)*10)] pb-[calc(var(--u)*2)]">
        <QuestionText text={questionHeading(question)} />
      </View>
      {questionRows(question).length === 0 ? null : (
        <View testID={`question-rows:${question.id}`} class="mx-[calc(var(--u)*10)] mb-[calc(var(--u)*4)] rounded-(--radius-12) bg-well px-[calc(var(--u)*12)] py-[calc(var(--u)*2)]">
          {questionRows(question).map((row, at) => (
            <View testID={`question-row:${question.id}:${at}`} class={`min-h-[calc(var(--u)*38)] flex-row items-center gap-[calc(var(--u)*16)] py-[calc(var(--u)*6)] ${at === 0 ? "" : CARD_HAIRLINE}`}>
              <Text class="w-[calc(var(--u)*112)] shrink-0 text-sm text-weak">{row.label}</Text>
              <Text style={codeStyle()} class="min-w-0 flex-1 font-mono text-(length:--fs-code-12) leading-5 text-ink">{row.value}</Text>
            </View>
          ))}
        </View>
      )}
      {yesNo ? (
        <View class="flex-row gap-[calc(var(--u)*6)] px-[calc(var(--u)*10)]">
          <UiButton label={WORDS.no} testID={`no:${question.id}`} onPress={() => void send({ allow: false })} />
          <UiButton label={WORDS.yes} testID={`yes:${question.id}`} kind="pri" onPress={() => void send({ allow: true })} />
        </View>
      ) : null}
      {choices.length === 0 ? null : (
        <View class="gap-[calc(var(--u)*2)]">
          {choices.map((choice, index) => {
            const on = (): boolean => props.picked().includes(choice.label);
            return (
              <BaseButton
                testID={`choice:${question.id}:${index}`}
                role={question.multiple === true ? "checkbox" : "button"}
                accessibilityState={{ checked: on() }}
                selected={on()}
                onPress={() => {
                  if (question.multiple === true) {
                    const now = props.picked();
                    props.onPicked(on() ? now.filter((label) => label !== choice.label) : [...now, choice.label]);
                  } else void send({ choice: choice.label, text: props.text() });
                }}
                style={FILL} class={`w-full flex-row items-center gap-[calc(var(--u)*12)] rounded-(--radius-12) px-[calc(var(--u)*12)] py-[calc(var(--u)*8)] focus-visible:ring-2 focus-visible:ring-now ${on() ? "bg-fill" : "hover:bg-ink/3"}`}
              >
                <Text class={`w-3.5 text-(length:--fs-ui-13) font-semibold tabular-nums ${on() ? "text-now" : "text-weak"}`}>{String(index + 1)}</Text>
                <View class="flex-1">
                  <Text class="text-sm leading-5 font-medium text-ink">{serverWord(choice.label)}</Text>
                  {choice.description === undefined ? null : <Text class="text-(length:--fs-ui-13) leading-[18px] text-mid">{choice.description}</Text>}
                </View>
                {on() ? <Icon name="check" color={token("now")} /> : null}
              </BaseButton>
            );
          })}
        </View>
      )}
      {question.freeText === true ? (
        <View
          testID={`answer-box:${question.id}`}
          onPress={() => inputRef?.focus()}
          class="mt-[calc(var(--u)*8)] flex-row items-center rounded-[18px] bg-well py-[calc(var(--u)*4)] pr-[calc(var(--u)*4)] pl-[calc(var(--u)*16)] focus-within:ring-2 focus-within:ring-now"
        >
          <Input
            ref={(el) => {
              inputRef = el;
            }}
            testID={`answer:${question.id}`}
            accessibilityLabel={WORDS.answer}
            placeholder={WORDS.orWriteAnswer}
            value={props.text()}
            onChange={({ value }) => props.onText(value)}
            onSubmit={() => void send({ choices: props.picked(), text: props.text() })}
            class="flex-1 text-(length:--fs-ui-15) leading-5 text-ink placeholder:text-weak"
          />
          <UiButton label={WORDS.answer} testID={`submit-answer:${question.id}`} kind="pri" onPress={() => void send({ choices: props.picked(), text: props.text() })} />
        </View>
      ) : question.multiple === true ? (
        <View class="flex-row justify-end px-[calc(var(--u)*4)]">
          <UiButton label={WORDS.answer} testID={`submit-answer:${question.id}`} kind="pri" onPress={() => void send({ choices: props.picked(), text: props.text() })} />
        </View>
      ) : null}
      {() => {
        const line = refusal();
        return line === undefined ? null : (
          <View class="px-[calc(var(--u)*10)]">
            <Problem text={line} />
          </View>
        );
      }}
    </View>
  );
}

const itemKey = inboxItemKey;

function itemTitle(item: InboxItem): string {
  if (item.kind === "login") return item.prompt;
  if (item.kind === "task") return item.task.title ?? item.task.id;
  return item.task?.title ?? item.task?.id ?? WORDS.chat;
}

function itemLine(item: InboxItem, now: number): string | undefined {
  if (item.kind === "login") return undefined;
  if (item.kind === "task") return item.task.state === "queued" && item.task.progress === undefined ? undefined : taskNote(item.task, now);
  return questionHeading(item.question);
}

/** The middle line of an Inbox row: its text, or for a queued task what it waits for. */
function rowLine(item: InboxItem, now: number): string | undefined {
  const line = itemLine(item, now);
  if (line !== undefined) return line;
  return item.kind === "task" && item.task.state === "queued" ? taskReasonText(item.task) : undefined;
}

/** The timestamp shown on an Inbox row: the question's own `askedAt`, or the task's `updatedAt`. */
export function inboxItemTime(item: InboxItem): number | undefined {
  if (item.kind === "login") return undefined;
  if (item.kind === "question") return item.question.askedAt;
  return item.task.updatedAt;
}

/** Groups inbox items by project/bot owner name, preserving order of first appearance. */
function groupInboxItems(items: readonly InboxItem[], nameOf: (owner: Owner) => string): readonly { readonly heading?: string; readonly items: readonly InboxItem[] }[] {
  const groups: { readonly heading?: string; readonly items: InboxItem[] }[] = [];
  const byHeading = new Map<string, InboxItem[]>();
  for (const item of items) {
    const owner = item.kind === "task" ? item.task.owner : item.kind === "question" ? item.task?.owner : undefined;
    const heading = owner === undefined ? undefined : nameOf(owner);
    if (heading === undefined) {
      groups.push({ items: [item] });
      continue;
    }
    let bucket = byHeading.get(heading);
    if (bucket === undefined) {
      bucket = [];
      byHeading.set(heading, bucket);
      groups.push({ heading, items: bucket });
    }
    bucket.push(item);
  }
  return groups;
}

/**
 * One task's row in the Tasks table (and in the empty Inbox's working group),
 * as the raised look draws it: 12px radius, at least 58px, the state icon then
 * the title (15px) with its second line (13px), steps, id and model, and the
 * actions at the right. The selected row is raised (`lift` and its shadow);
 * the others take a faint tint under the pointer.
 * - Title takes free width (min 240px), steps 104, id 108, agent and model 156, actions 84, gaps 16.
 * - Drops model first, then id when narrow.
 * - No row lines; focusable button opens task on click or Return.
 */
/** The chains whose row was opened or folded by hand; a waiting one is open until then, as the board shows it. */
const openChains = signal<ReadonlyMap<string, boolean>>(new Map());

function chainRowOpen(task: TaskSummary): boolean {
  return task.progress !== undefined && (openChains().get(task.id) ?? task.state === "pending");
}

function soonest(delays: readonly (number | undefined)[]): number | undefined {
  let best: number | undefined;
  for (const delay of delays) if (delay !== undefined && (best === undefined || delay < best)) best = delay;
  return best;
}

function tableRowChangeIn(task: TaskSummary, now: number): number | undefined {
  const line = task.state === "done" || task.state === "closed" ? undefined : chainLineChangeIn(task, now);
  const links = chainRowOpen(task) ? chainRowLinksChangeIn(task, now) : undefined;
  return soonest([line, links]);
}

function tableTasksChangeIn(tasks: readonly TaskSummary[], now: number): number | undefined {
  return soonest(tasks.map((task) => tableRowChangeIn(task, now)));
}

function TableRow(props: {
  readonly task: TaskSummary;
  readonly check?: () => CheckResult | undefined;
  readonly dependents?: () => readonly TaskSummary[];
  readonly waitingText?: string;
  readonly statusText?: string;
  readonly asking?: () => boolean;
  readonly selected?: boolean;
  readonly onOpen?: () => void;
  readonly onStatus?: (line: string) => void;
  readonly cols: { readonly showModel: boolean; readonly showId: boolean };
  readonly from: ChatOrigin;
  readonly client: OperadClient;
  readonly go: (route: Route) => void;
  readonly onChange: (task: TaskSummary) => void;
  readonly now: () => number;
  /** Keeps the row's own state while it is made again. */
  readonly memory?: TaskMemory;
}) {
  const { task } = props;
  builds.rows += 1;
  const open = (risk?: RiskKind): void => {
    props.onOpen?.();
    props.go({ page: "chat", chat: task.chat, from: props.from, ...(risk === undefined ? {} : { risk }) });
  };
  const controls = useTaskControls({
    task: () => task,
    check: () => props.check?.(),
    ...(props.dependents === undefined ? {} : { dependents: props.dependents }),
    ...(props.onStatus === undefined ? {} : { onStatus: props.onStatus }),
    client: props.client,
    onChange: props.onChange,
    onOpenRisk: (risk) => open(risk),
    ...(props.memory === undefined ? {} : { memory: props.memory }),
  });
  const subline = (): string | undefined => {
    if (task.state === "done" || task.state === "closed") return WORDS.agoLine(ago(props.now(), task.updatedAt));
    const note = taskNote(task, props.now());
    if (props.waitingText !== undefined) {
      return note === undefined || note === "" ? props.waitingText : WORDS.joined([note, props.waitingText]);
    }
    return note;
  };
  const model = shortModel(task.model);
  const selected = props.selected === true;
  const chained = task.progress !== undefined;
  const expanded = (): boolean => chainRowOpen(task);
  let box: ViewRef | undefined;
  const fold = (): void => {
    const next = !expanded();
    openClose(box, `chain:${task.id}`, next);
    openChains.update((now) => new Map(now).set(task.id, next));
  };
  return (
    <View
      testID={`task:${task.id}`}
      ref={(el: ViewRef) => (box = el)}
      style={[FILL, selected ? { boxShadow: shadow("lift") } : undefined]}
      class={`rounded-(--radius-12) pr-[calc(var(--u)*10)] pl-[calc(var(--u)*16)] ${selected ? "bg-lift" : "hover:bg-ink/3"}`}
    >
      <View class="min-h-[58px] flex-row items-center gap-[calc(var(--u)*16)]">
        <BaseButton
          testID={`open:${task.id}`}
          accessibilityLabel={task.title ?? task.id}
          selected={selected}
          onPress={() => open()}
          class="min-w-0 flex-1 flex-row items-center gap-[calc(var(--u)*16)] rounded-(--radius-8) py-[calc(var(--u)*6)] focus-visible:ring-2 focus-visible:ring-now"
        >
          <View class="min-w-0 flex-1 flex-row items-center gap-[calc(var(--u)*12)]">
            {/* A task summary does not say whether a question is open, so a task list never draws state-asking: a working task shows its step's icon. */}
            {() => <StateMark icon={stateIcon(task, { checksFailed: checksFailed(task, props.check?.()) || chainFailed(task) })} />}
            <View class="min-w-0 flex-1">
              <Text testID={`title:${task.id}`} class="text-(length:--fs-ui-15) leading-[21px] font-medium tracking-[-0.006em] text-ink line-clamp-1">
                {task.title ?? task.id}
              </Text>
              {(() => {
                const lineView = () => (
                  <View class="min-w-0 flex-1">
                    {untracked(subline) === undefined ? null : (
                      <IdLine testID={`subline:${task.id}`} line={() => subline() ?? ""} class="text-(length:--fs-ui-13) leading-[18px] tabular-nums text-weak line-clamp-1" inRow slot={`table:${task.id}:line`} />
                    )}
                  </View>
                );
                if (!chained) return lineView();
                return (
                  <View class="flex-row items-center gap-[calc(var(--u)*6)]">
                    <BaseButton
                      testID={`fold:${task.id}`}
                      accessibilityLabel={task.title ?? task.id}
                      expanded={expanded()}
                      onPress={fold}
                      style={FILL} class="my-[calc(var(--u)*-4)] ml-[calc(var(--u)*-4)] size-[calc(var(--u)*20)] shrink-0 items-center justify-center rounded-(--radius-6) hover:bg-hov focus-visible:ring-2 focus-visible:ring-now"
                    >
                      {() => <Icon name={expanded() ? "down" : "right"} color={token("weak")} size={12} />}
                    </BaseButton>
                    {lineView()}
                  </View>
                );
              })()}
            </View>
          </View>
          <View class="w-[104px] shrink-0">
            {() => {
              const check = props.check?.();
              return <Steps task={task} {...(check === undefined ? {} : { check })} asking={props.asking?.() === true} />;
            }}
          </View>
          {props.cols.showId ? (
            <View class="w-[calc(var(--u)*108)] shrink-0 flex-row">
              <TaskId id={task.id} testID={`col-id:${task.id}`} inRow slot={`table:${task.id}:id`} />
            </View>
          ) : null}
          {props.cols.showModel ? (
            <View testID={`col-model:${task.id}`} class="w-[156px] shrink-0 flex-row items-center gap-[calc(var(--u)*8)]">
              <AgentIcon agent={task.agent} color={token("weak")} />
              <Text class="min-w-0 flex-1 text-(length:--fs-ui-13) text-mid line-clamp-1">{model}</Text>
            </View>
          ) : null}
        </BaseButton>
        {() => controls.tableActions()}
      </View>
      {() => {
        if (!expanded()) return null;
        const fade = revealed(`chain:${task.id}`)?.style;
        return <ChainRowLinks task={task} now={props.now} fade={fade} />;
      }}
      <View class="pb-[calc(var(--u)*4)]">
        {controls.notice()}
        {props.statusText === undefined ? null : <Notice text={props.statusText} testID={`status:${task.id}`} />}
      </View>
    </View>
  );
}

function tableAvailableWidth(closed: boolean): number {
  const sidebar = FRAME.sidebarWidthPx(closed);
  // The sheet's margin (8), the page's padding (32 at each side), the well's (8) and the row's (26).
  return Math.min(1120, Math.max(320, windowSize().width - sidebar - 8 - 64 - 8 - 26));
}

/**
 * One Inbox task/question detail sheet with stable `useTaskControls` signals:
 * keeping controls at component level (with toolbarActions inside a nested
 * reactive closure) ensures Close and failed-check Done risk notices persist.
 */
function InboxTaskSheet(props: {
  // The item as it is now: the sheet is made once for its key and kind, and reads the item through this.
  readonly item: () => Extract<InboxItem, { readonly kind: "task" | "question" }>;
  readonly backButton: JSX.Element | null;
  readonly checkOf: (task: TaskSummary) => CheckResult | undefined;
  readonly reviewOf: (task: TaskSummary) => Review | undefined;
  readonly tookOf: (task: TaskSummary) => string | undefined;
  readonly detailOf: (task: TaskSummary) => TaskDetail | undefined;
  readonly dependentsOf: (taskId: string) => readonly TaskSummary[];
  readonly nameOf: (owner: Owner) => string;
  readonly client: OperadClient;
  readonly go: (route: Route) => void;
  readonly drafts: QuestionDrafts;
  readonly onReplace: (task: TaskSummary) => void;
  readonly onRemove: () => void;
  readonly onStatus: (line: string) => void;
  readonly statusBanner: () => string | undefined;
}) {
  // What does not change while the sheet stands: its kind, its chat and question, and whether it has a task.
  const first = props.item();
  const initialTask = first.task;
  const currentTask = (): TaskSummary | undefined => props.item().task ?? initialTask;
  // What a chain asks approval of, as its detail says it. While the detail of a chain that stands where it stood is read
  // again, what was read stays, so the pictures and the scroll do too; a chain that went on shows nothing older.
  let stoodAt = "";
  let known: ApprovalAsked | undefined;
  const asks = computed(
    (): ApprovalAsked | undefined => {
      const task = currentTask();
      if (task === undefined) return undefined;
      const at = JSON.stringify(task.progress);
      const detail = props.detailOf(task);
      if (detail !== undefined || at !== stoodAt) known = askedApproval(detail);
      stoodAt = at;
      return known;
    },
    { equals: (before, next) => JSON.stringify(before) === JSON.stringify(next) },
  );
  const agent = signal<string | undefined>(undefined);
  const chatRead =
    first.kind === "question"
      ? props.client.readChat(first.chat).then(
          (read) => {
            agent.set(read.agent);
            return read.agent;
          },
          () => undefined,
        )
      : undefined;
  const controls =
    initialTask === undefined
      ? undefined
      : useTaskControls({
          task: () => currentTask() ?? initialTask,
          check: () => props.checkOf(currentTask() ?? initialTask),
          dependents: () => props.dependentsOf(initialTask.id),
          client: props.client,
          onChange: (changed) => (changed.state === "pending" ? props.onReplace(changed) : props.onRemove()),
          onStatus: props.onStatus,
        });
  return (
    <View class="flex-1 min-h-0">
      <Toolbar edge actions={controls === undefined ? undefined : <View>{() => controls.toolbarActions()}</View>}>
        {props.backButton}
        {props.backButton !== null && initialTask !== undefined ? <View class="w-2.5" /> : null}
        {initialTask === undefined ? null : <TaskBreadcrumb owner={props.nameOf(initialTask.owner)} id={initialTask.id} />}
      </Toolbar>
      <Scroll testID="sheet-scroll" class="flex-1 min-h-0" contentClass="w-full pt-[calc(var(--u)*16)]">
        <Column>
          <View>
            <View class="gap-[calc(var(--u)*12)]">
              <BaseButton
                role="link"
                onPress={() =>
                  props.go({
                    page: "chat",
                    chat: itemChat(props.item()),
                    from: { page: "inbox" },
                  })
                }
                class="rounded-(--radius-6) focus-visible:ring-2 focus-visible:ring-now"
              >
                {() => <Title text={itemTitle(props.item())} />}
              </BaseButton>
              {initialTask === undefined ? null : (
                <View>
                  {() => {
                    const task = currentTask() ?? initialTask;
                    const check = props.checkOf(task);
                    return <StateLine task={task} {...(check === undefined ? {} : { check })} asking={taskIsAsking(task, { inbox: { items: [props.item()] } })} />;
                  }}
                </View>
              )}
            </View>
            {() => {
              const note = controls?.noticeContent();
              return note === undefined || note === null ? null : <View class="mt-[calc(var(--u)*24)]">{note}</View>;
            }}
            {() => {
              const line = props.statusBanner();
              return line === undefined ? null : (
                <View class="mt-[calc(var(--u)*24)]">
                  <Notice text={line} testID="status-notice" />
                </View>
              );
            }}
            {initialTask === undefined ? null : (
              <View>
                {() => {
                  const task = currentTask() ?? initialTask;
                  const check = visibleCheck(task, props.checkOf(task));
                  const review = props.reviewOf(task);
                  const took = props.tookOf(task);
                  const deps = props.dependentsOf(task.id);
                  if (!hasTaskMetadata({ ...(check === undefined ? {} : { check }), ...(review === undefined ? {} : { review }), dependents: deps })) return null;
                  return (
                    <View class="mt-[calc(var(--u)*24)]">
                    <TaskMetadata
                      taskId={task.id}
                      {...(check === undefined ? {} : { check })}
                      {...(took === undefined ? {} : { checkTook: took })}
                      {...(review === undefined
                        ? {}
                        : {
                            review,
                            onOpenReview: (chosenReview: Review) =>
                              props.go({
                                page: "chat",
                                chat: chosenReview.id,
                                from: {
                                  page: "task",
                                  chat: task.chat,
                                  title: task.title ?? task.id,
                                  from: { page: "inbox" },
                                },
                              }),
                          })}
                      dependents={deps}
                    />
                    </View>
                  );
                }}
                {() => {
                  const asked = asks();
                  return asked === undefined ? null : (
                    <View class="mt-[calc(var(--u)*24)]">
                      <Approval client={props.client} task={initialTask.id} asks={asked} />
                    </View>
                  );
                }}
              </View>
            )}
          </View>
        </Column>
      </Scroll>
      {/* The question waits under the scrolling part, as the board has it. */}
      {first.kind === "question" ? (
        <View testID="question-dock-pad" class="w-full shrink-0 px-[calc(var(--u)*32)] pb-[calc(var(--u)*20)]">
        <View testID="question-dock" class="w-full max-w-(--size-chat-column) self-center">
          <QuestionCard
            chat={first.chat}
            question={first.question}
            client={props.client}
            text={() => props.drafts.text(first.question.id)}
            picked={() => props.drafts.picked(first.question.id)}
            onText={(value) => props.drafts.setText(first.question.id, value)}
            onPicked={(value) => props.drafts.setPicked(first.question.id, value)}
            onAnswered={() => {
              props.drafts.drop(first.question.id);
              if (initialTask !== undefined) {
                const known = agent();
                if (known !== undefined) {
                  props.onStatus(WORDS.sentGoesOn(known));
                } else {
                  void (chatRead ?? Promise.resolve(undefined)).then((resolved) => {
                    props.onStatus(WORDS.sentGoesOn(resolved ?? WORDS.agent));
                  });
                }
              }
              props.onRemove();
            }}
          />
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** The inbox: what waits for the person in the list beside its sheet, or an empty page with working tasks. */
export function InboxPage(props: PageProps & { readonly onRead: (inbox: Inbox) => void; readonly tickets: Tickets; readonly openLogin: () => void }) {
  const chosen = signal<string | undefined>(undefined);
  const opened = signal(false);
  const statusBanner = signal<{ readonly key: string; readonly text: string } | undefined>(undefined);
  const drafts = useQuestionDrafts();
  const nameOf = (owner: Owner): string => props.ownerName?.(owner) ?? owner.id;
  const checks = useCheckCache(props.client);

  let lastReset = props.reset?.() ?? 0;
  effect(() => {
    const tick = props.reset?.() ?? 0;
    if (tick !== lastReset) {
      lastReset = tick;
      opened.set(false);
      statusBanner.set(undefined);
    }
  });

  const itemSignals = new Map<string, Signal<InboxItem>>();
  const { loaded, reload, set, adopt } = load(
    async () => withoutReviews(await readInbox(props.client)),
    { relevant: touchesInbox, same: sameInbox },
    // What is shown is what the app and the menu bar hold too, and only an answer that is shown gets there.
    (visible) => {
      if (visible !== props.inbox?.()) props.onRead(visible);
      checks.ensure(visible.items.flatMap((item) => (item.kind === "task" ? [item.task] : item.kind === "question" && item.task !== undefined ? [item.task] : [])));
      batch(() => {
        for (const item of visible.items) {
          const have = itemSignals.get(itemKey(item));
          if (have === undefined) itemSignals.set(itemKey(item), signal(item));
          else if (have() !== item) have.set(item);
        }
      });
    },
    props.tickets,
  );
  // An inbox the app accepted from another reader (the menu bar's, a read for other pages) while this page's own read was
  // on its way: that answer is newer than this page's, which is dropped, so the page takes the held one.
  effect(() => {
    const held = props.inbox?.();
    if (held !== undefined) untracked(() => adopt(held));
  });
  const working = load(() => props.client.listTasks({ state: ["working"] }), followTasks());
  const queued = load(() => props.client.listTasks({ state: ["queued"] }), followTasks());
  const queuedTasks = (): readonly TaskSummary[] => {
    const state = queued.loaded();
    return state.state === "loaded" ? state.value.tasks : [];
  };
  const dependents = computed(() => waitingIndex(queuedTasks()));
  const dependentsOf = (taskId: string): readonly TaskSummary[] => dependents()(taskId);
  const items = (): readonly InboxItem[] => {
    const now = loaded();
    return now.state === "loaded" ? now.value.items : [];
  };
  // The chosen item: the sheet and the marked row change only when it does, not with every read.
  const shownItem = computed((): InboxItem | undefined => items().find((item) => itemKey(item) === chosen()) ?? items()[0]);
  const shown = (): InboxItem | undefined => shownItem();
  const without = (key: string): void => {
    set(inboxWithout({ items: items() }, key));
  };
  // What the list is made of: the groups and the keys of their rows in order. A change inside a row leaves it as it is.
  const layout = computed(
    (): Loaded<InboxLayout> => {
      const now = loaded();
      if (now.state !== "loaded") return now;
      return { state: "loaded", value: groupInboxItems(now.value.items, nameOf).map((group) => ({ heading: group.heading, keys: group.items.map(itemKey) })) };
    },
    { equals: sameInboxLayout },
  );
  const empty = computed(() => {
    const now = loaded();
    return now.state === "loaded" && now.value.items.length === 0;
  });
  const workingTasks = (): readonly TaskSummary[] => {
    const state = working.loaded();
    return state.state === "loaded" ? chainRows(state.value.tasks).filter((task) => !isReviewStep(task)) : [];
  };
  const inboxChangeIn = (at: number): number | undefined =>
    soonest([
      ...items().flatMap((item) => (item.kind === "task" ? [chainLineChangeIn(item.task, at)] : [])),
      ...(empty() ? [tableTasksChangeIn(workingTasks(), at)] : []),
    ]);
  const liveNow = liveClock(
    () => inboxChangeIn(Date.now()) !== undefined,
    inboxChangeIn,
  );
  const replace = (key: string, task: TaskSummary): void => {
    checks.ensure([task]);
    set({ items: items().map((item) => (itemKey(item) === key ? { kind: "task", task } : item)) });
  };
  const pick = (key: string): void => {
    chosen.set(key);
    opened.set(true);
    statusBanner.set(undefined);
  };

  // The list's entries in order: a group's heading, then the keys of its rows. A change inside a row leaves them as they are.
  const entries = computed(
    (): readonly InboxEntry[] => {
      const now = layout();
      if (now.state !== "loaded") return [];
      return now.value.flatMap((group) => [...(group.heading === undefined ? [] : [{ key: `heading:${group.heading}`, heading: group.heading }]), ...group.keys.map((key) => ({ key }))]);
    },
    { equals: (before, next) => JSON.stringify(before) === JSON.stringify(next) },
  );
  const list = (): JSX.Element => (
    <ListColumn heading={WORDS.inbox} count={items().length} bare sidebarClosed={props.sidebarClosed} saveListWidth={props.saveListWidth}>
      <RowList
        loaded={layout}
        onRetry={() => {
          reload();
          working.reload();
          queued.reload();
        }}
        each={entries}
        keyOf={(entry) => entry.key}
        testID="list"
      >
        {(entry) => (
          <View class="w-full">
            {() => {
              const current = entry();
              if (current.heading !== undefined) {
                return (
                  <Text testID={`inbox-group:${current.heading}`} class="px-[calc(var(--u)*12)] py-[calc(var(--u)*2)] text-xs leading-4 text-weak">
                    {current.heading}
                  </Text>
                );
              }
              const key = current.key;
              const item = itemSignals.get(key)?.();
              if (item === undefined) return null;
              const time = inboxItemTime(item);
              const task = item.kind === "task" ? item.task : item.kind === "question" ? item.task : undefined;
              return (
              <Row
                testID={`row:${key}`}
                title={itemTitle(item)}
                {...(time === undefined ? {} : { time: ago(Date.now(), time) })}
                line={() => rowLine(item, liveNow())}
                {...(task === undefined
                  ? {}
                  : {
                      foot: (
                        <View class="min-w-0 flex-1 flex-row items-center gap-[calc(var(--u)*10)]">
                          {() => {
                            const check = checks.checkOf(task);
                            const footText = task.state === "queued" ? undefined : waitingTasksText(dependentsOf(task.id).length);
                            return (
                              <View class="min-w-0 flex-1 flex-row items-center gap-[calc(var(--u)*10)]">
                                <Steps task={task} {...(check === undefined ? {} : { check })} asking={taskIsAsking(task, { inbox: { items: items() } })} />
                                {footText === undefined ? null : <Text class="min-w-0 flex-1 text-xs text-weak line-clamp-1">{footText}</Text>}
                              </View>
                            );
                          }}
                        </View>
                      ),
                    })}
                on={!isNarrow() && shown() !== undefined && itemKey(shown() ?? item) === key}
                onPress={() => pick(key)}
              />
            );
            }}
          </View>
        )}
      </RowList>
    </ListColumn>
  );

  // The sheet is made once for each item (its key, its kind and whether it has a task) and reads the item as a signal:
  // a change of the chosen item itself leaves the sheet, its answer field, its scroll and its confirmations as they are.
  const sheetKey = computed((): string => {
    const item = shown();
    if (item === undefined) return "";
    return `${item.kind}:${itemKey(item)}:${item.kind === "login" ? "" : item.task === undefined ? "no-task" : "task"}`;
  });
  const sheet = (backButton: JSX.Element | null): JSX.Element => (
    <View class="flex-1 min-h-0 flex-col">
      {() => {
        sheetKey();
        const item = untracked(shown);
        if (item === undefined) return <Toolbar edge>{backButton}</Toolbar>;
        const key = itemKey(item);
        const itemNow = computed((): Extract<InboxItem, { readonly kind: "task" | "question" }> | undefined => {
          const found = items().find((entry) => itemKey(entry) === key);
          return found !== undefined && found.kind !== "login" ? found : undefined;
        });
        if (item.kind === "login") {
          // The login item as it is now: the prompt and whether there is a link follow it while the sheet stands.
          const loginNow = computed((): Extract<InboxItem, { readonly kind: "login" }> => {
            const found = items().find((entry) => itemKey(entry) === key);
            return found !== undefined && found.kind === "login" ? found : item;
          });
          return (
            <View class="flex-1 min-h-0">
              <Toolbar edge>{backButton}</Toolbar>
              <Scroll testID="sheet-scroll" class="flex-1 min-h-0" contentClass="w-full pt-[calc(var(--u)*16)]">
                <Column>
                  <View class="gap-[calc(var(--u)*16)]">
                    {() => <Title text={loginNow().prompt} />}
                    {() =>
                      httpsLink(loginNow().url) === undefined ? null : (
                        <View class="flex-row">
                          <UiButton label={WORDS.openLink} kind="pri" onPress={props.openLogin} />
                        </View>
                      )
                    }
                  </View>
                </Column>
              </Scroll>
            </View>
          );
        }
        return (
          <InboxTaskSheet
            item={() => itemNow() ?? item}
            backButton={backButton}
            checkOf={checks.checkOf}
            reviewOf={checks.reviewOf}
            tookOf={checks.tookOf}
            detailOf={checks.detailOf}
            dependentsOf={dependentsOf}
            nameOf={nameOf}
            client={props.client}
            go={props.go}
            drafts={drafts}
            onReplace={(changed) => replace(key, changed)}
            onRemove={() => without(key)}
            onStatus={(line) => statusBanner.set({ key, text: line })}
            statusBanner={() => {
              const current = statusBanner();
              return current !== undefined && current.key === key ? current.text : undefined;
            }}
          />
        );
      }}
    </View>
  );

  return (
    <View class="flex-1 min-h-0 flex-row">
      {() => {
        // Only whether the inbox is empty decides the view: the list and the sheet stay while its items change.
        if (empty()) {
          const cols = tasksTableColumns(tableAvailableWidth(props.sidebarClosed?.() ?? isNarrow()));
          return (
            <Sheet>
              <Scroll testID="inbox-empty-scroll" class="flex-1 min-h-0" contentClass="w-full px-[calc(var(--u)*32)] pt-[calc(var(--u)*24)] pb-[calc(var(--u)*32)]">
                <View testID="inbox-empty" class="w-full max-w-[1120px] self-center">
                  <Title text={WORDS.inbox} />
                  <Text class="mt-[calc(var(--u)*8)] mb-[calc(var(--u)*12)] text-(length:--fs-ui-15) leading-6 text-mid">{WORDS.inboxEmpty}</Text>
                  {() => {
                    const current = statusBanner();
                    return current === undefined ? null : (
                      <View class="mb-[calc(var(--u)*16)]">
                        <Notice text={current.text} testID="status-notice" />
                      </View>
                    );
                  }}
                  {() => {
                    const workState = working.loaded();
                    if (workState.state !== "loaded") return null;
                    const tasks = workingTasks();
                    if (tasks.length === 0) return null;
                    return (
                      <Group testID="inbox-working" title={STATE_WORDS.working} count={tasks.length}>
                        {tasks.map((task) => (
                          <TableRow
                            task={task}
                            cols={cols}
                            from={{ page: "inbox" }}
                            client={props.client}
                            go={props.go}
                            now={liveNow}
                            asking={() => taskIsAsking(task, { inbox: props.inbox?.() })}
                            onChange={(changed) => working.set({ tasks: tasks.map((entry) => (entry.id === changed.id ? changed : entry)) })}
                          />
                        ))}
                      </Group>
                    );
                  }}
                </View>
              </Scroll>
            </Sheet>
          );
        }
        return <ListAndSheet list={list} sheet={sheet} open={opened} backLabel={WORDS.inbox} onBack={() => opened.set(false)} />;
      }}
    </View>
  );
}

/** Tasks, of every project and bot or of one: a full-width table (up to 1120px) grouped by state on the sheet. */
export function TasksPage(props: PageProps & { readonly project?: string; readonly bot?: string }) {
  const scopeKey = props.project !== undefined ? `project:${props.project}` : props.bot !== undefined ? `bot:${props.bot}` : "all";
  const saved = tasksMemory.get(scopeKey);
  const filter = signal<TasksFilter>(saved?.filter ?? "active");
  // Scheduled is beside the task filters: a filter of its own, with its own list, that only a server that has the list offers.
  const scheduled = useScheduledList(props.client, { project: props.project, bot: props.bot });
  const scheduledChosen = signal(saved?.scheduled === true);
  const showScheduled = (): boolean => scheduledChosen() && scheduled.supported();
  /** What the page remembers of itself: the filter, whether Scheduled stands in its place, and where it was scrolled. */
  const remembered = (scrollY: number, selected?: string): { filter: TasksFilter; scrollY: number; selected?: string; scheduled?: boolean } => ({
    filter: filter(),
    scrollY,
    ...(selected === undefined ? {} : { selected }),
    ...(scheduledChosen() ? { scheduled: true } : {}),
  });
  // The row of the task last opened from this page stays raised: the place to return to.
  let selectedId = saved?.selected;
  const statusNotice = signal<{ readonly taskId: string; readonly text: string } | undefined>(undefined);
  const checks = useCheckCache(props.client);
  const taskMemory: TaskMemory = new Map();
  let scrollRef: ScrollRef | undefined;
  let restoredScroll = false;

  /** Active asks for the tasks that are open only; Done and Closed for their own. */
  const statesOf = (state: TasksFilter): readonly TaskState[] => (state === "active" ? ACTIVE_STATES : [state]);
  const queryOf = (state: TasksFilter): { project?: string; bot?: string; state: readonly TaskState[] } => ({
    ...(props.project === undefined ? {} : { project: props.project }),
    ...(props.bot === undefined ? {} : { bot: props.bot }),
    state: statesOf(state),
  });
  const owner = { project: props.project, bot: props.bot };
  // Each filter keeps its last answer while the page is open: a press on a filter shows it at once, and a quiet read brings it
  // up to date. A filter reads (and follows the change stream) only while it is the one shown.
  const started = new Set<TasksFilter>();
  const views = new Map(
    TASKS_FILTERS.map((state) => {
      // Each row reads its own task: a row whose task did not change is not made again.
      const rowTasks = new Map<string, Signal<TaskSummary>>();
      const read = load(
        async () => {
          const tasks = chainRows((await props.client.listTasks(queryOf(state))).tasks);
          checks.ensure(tasks);
          return { tasks };
        },
        { relevant: (change) => filter() === state && touchesTasks(change, owner), same: sameTasks },
        (list) =>
          batch(() => {
            for (const task of list.tasks) {
              const have = rowTasks.get(task.id);
              if (have === undefined) rowTasks.set(task.id, signal(task));
              else if (have() !== task) have.set(task);
            }
          }),
        new Answers(),
        state === filter(),
      );
      if (state === filter()) started.add(state);
      return [state, { ...read, rowTasks }] as const;
    }),
  );
  const viewOf = (state: TasksFilter) => {
    const view = views.get(state);
    if (view === undefined) throw new Error(`no view for ${state}`);
    return view;
  };
  const loaded = (): Loaded<TaskList> => viewOf(filter()).loaded();
  const set = (value: TaskList): void => viewOf(filter()).set(value);
  const askingOf = (task: TaskSummary): boolean => taskIsAsking(task, { inbox: props.inbox?.() });
  const rows = computed(
    (): readonly TaskSummary[] => {
      const now = loaded();
      if (now.state !== "loaded") return [];
      return taskListRows(withoutTemplates(filterTasks(now.value.tasks, filter()), scheduled.ids()), { asking: askingOf, known: isHeld });
    },
  );
  // What the list is made of: the groups and the order of their rows. A change inside a row leaves it as it is.
  const layout = computed(
    (): Loaded<TasksLayout> => {
      const now = loaded();
      if (now.state !== "loaded") return now;
      return { state: "loaded", value: groupByState(rows()).map((group) => ({ state: group.state, ids: group.tasks.map((task) => task.id) })) };
    },
    { equals: sameLayout },
  );
  // What the page is drawn from: the filter and its groups (not their rows). A change of the rows leaves the groups as they are.
  const shape = computed(
    (): Loaded<{ readonly filter: TasksFilter; readonly states: readonly TaskState[] }> => {
      const now = layout();
      return now.state === "loaded" ? { state: "loaded", value: { filter: filter(), states: now.value.map((group) => group.state) } } : now;
    },
    {
      equals: (before, next) =>
        before.state === "loaded" && next.state === "loaded"
          ? before.value.filter === next.value.filter && before.value.states.join() === next.value.states.join()
          : before.state === next.state && (before.state !== "failed" || (next.state === "failed" && before.message === next.message)),
    },
  );
  const idsOf = (state: TaskState) =>
    computed(
      (): readonly string[] => {
        const now = layout();
        return now.state === "loaded" ? (now.value.find((group) => group.state === state)?.ids ?? []) : [];
      },
      { equals: (before, next) => before.length === next.length && before.every((id, index) => id === next[index]) },
    );

  const queued = load(() => props.client.listTasks({ state: ["queued"] }), followTasks());
  const queuedTasks = (): readonly TaskSummary[] => {
    const state = queued.loaded();
    return state.state === "loaded" ? state.value.tasks : [];
  };
  // Which tasks wait for a task: worked out once for each answer, not for each row.
  const waiting = computed((): ((taskId: string) => readonly TaskSummary[]) => {
    builds.waits += 1;
    return waitingIndex(queuedTasks());
  });

  const chooseScheduled = (): void => {
    batch(() => {
      scheduledChosen.set(true);
      statusNotice.set(undefined);
      selectedId = undefined;
      tasksMemory.set(scopeKey, { ...remembered(0), scheduled: true });
    });
    scrollRef?.scrollTo({ y: 0, animated: false });
    scheduled.refresh();
  };

  const choose = (state: TasksFilter): void => {
    batch(() => {
      scheduledChosen.set(false);
      filter.set(state);
      statusNotice.set(undefined);
      selectedId = undefined;
      tasksMemory.set(scopeKey, { filter: state, scrollY: 0 });
    });
    // The new filter starts at its top, as the saved offset says.
    scrollRef?.scrollTo({ y: 0, animated: false });
    const view = viewOf(state);
    if (!started.has(state)) {
      // Never read: its usual loading state shows until its answer comes.
      started.add(state);
      view.reload();
    } else if (view.loaded().state === "failed") view.reload();
    else view.refresh();
  };

  effect(() => {
    const state = loaded();
    if (state.state === "loaded" && !restoredScroll) {
      restoredScroll = true;
      const y = tasksMemory.get(scopeKey)?.scrollY ?? 0;
      if (y > 0) scrollRef?.scrollTo({ y, animated: false });
    }
  });

  let lastReset = props.reset?.() ?? 0;
  effect(() => {
    const tick = props.reset?.() ?? 0;
    if (tick !== lastReset) {
      lastReset = tick;
      untracked(() => {
        scheduledChosen.set(false);
        filter.set("active");
        statusNotice.set(undefined);
        tasksMemory.set(scopeKey, { filter: "active", scrollY: 0 });
        selectedId = undefined;
        scrollRef?.scrollTo({ y: 0, animated: false });
        const active = viewOf("active");
        started.add("active");
        active.reload();
        queued.reload();
        for (const [state, view] of views) if (view !== active && started.has(state)) view.refresh();
      });
    }
  });

  const ownerName = props.project ?? props.bot;
  const from: ChatOrigin = {
    page: "tasks",
    ...(props.project === undefined ? {} : { project: props.project }),
    ...(props.bot === undefined ? {} : { bot: props.bot }),
  };
  const shownTasks = (): readonly TaskSummary[] => rows();
  const tasksChangeIn = (at: number): number | undefined => tableTasksChangeIn(shownTasks(), at);
  const liveNow = liveClock(
    () => tasksChangeIn(Date.now()) !== undefined,
    tasksChangeIn,
  );

  return (
    <Sheet>
      <Scroll
        ref={(el) => {
          scrollRef = el;
        }}
        testID="tasks-scroll"
        class="flex-1 min-h-0"
        contentClass="w-full px-[calc(var(--u)*32)] pt-[calc(var(--u)*24)] pb-[calc(var(--u)*32)]"
        onScroll={({ offset }) => {
          const prev = tasksMemory.get(scopeKey);
          tasksMemory.set(scopeKey, remembered(offset.y, prev?.selected));
        }}
      >
        <View class="w-full max-w-[1120px] self-center">
          <View class="flex-row flex-wrap items-center gap-[calc(var(--u)*20)]">
            <Title text={ownerName === undefined ? WORDS.tasks : `${WORDS.tasks} · ${ownerName}`} />
            <View class="flex-1" />
            {() => {
              const withScheduled = scheduled.supported();
              return (
                <Tabs<TasksFilter | "scheduled">
                  trackTestID="tasks-filter"
                  options={withScheduled ? [...TASKS_FILTERS, "scheduled"] : TASKS_FILTERS}
                  chosen={() => (showScheduled() ? "scheduled" : filter())}
                  label={(state) => (state === "scheduled" ? WORDS.scheduled : state === "active" ? WORDS.active : STATE_WORDS[state])}
                  testID={(state) => `filter:${state}`}
                  onChoose={(state) => (state === "scheduled" ? chooseScheduled() : choose(state))}
                />
              );
            }}
          </View>
          {() =>
            showScheduled() ? (
              <ScheduledTasks source={scheduled} client={props.client} go={props.go} scope={{ project: props.project, bot: props.bot }} />
            ) : (
          <Rows
            loaded={shape}
            onRetry={() => {
              viewOf(filter()).reload();
              queued.reload();
            }}
            rows={(shown) => shown.states}
          >
            {(shown) => {
              builds.list += 1;
              // The rows this list reads, and the signals of their tasks, are those of the filter it is drawn for.
              const rowTasks = viewOf(shown.filter).rowTasks;
              return (
                <View>
                  {shown.states.map((state) => {
                    const ids = idsOf(state);
                    return (
                      <Group testID={`group:${state}`} title={STATE_WORDS[state]} count={() => ids().length}>
                        {/* Only the rows near the visible part of the page are made: the list is scrolled by the page's own scroll. */}
                        <List
                          viewport="parent"
                          each={ids()}
                          keyExtractor={(id) => id}
                          estimatedItemSize={Math.round((62 * interfaceScale()) / 100)}
                          contentClass="gap-[calc(var(--u)*2)]"
                        >
                          {(item) => (
                            <View>
                              {() => {
                                const task = rowTasks.get(item())?.();
                                if (task === undefined) return null;
                                const cols = tasksTableColumns(tableAvailableWidth(props.sidebarClosed?.() ?? isNarrow()));
                                const waitText = task.state === "pending" ? waitingTasksText(waiting()(task.id).length) : undefined;
                                const activeNotice = statusNotice();
                                return (
                                  <TableRow
                                    task={task}
                                    check={() => checks.checkOf(task)}
                                    dependents={() => waiting()(task.id)}
                                    asking={() => askingOf(task)}
                                    onStatus={(line) => statusNotice.set({ taskId: task.id, text: line })}
                                    {...(activeNotice !== undefined && activeNotice.taskId === task.id ? { statusText: activeNotice.text } : {})}
                                    {...(waitText === undefined ? {} : { waitingText: waitText })}
                                    selected={selectedId === task.id}
                                    onOpen={() => {
                                      const prev = tasksMemory.get(scopeKey);
                                      tasksMemory.set(scopeKey, remembered(prev?.scrollY ?? 0, task.id));
                                    }}
                                    cols={cols}
                                    from={from}
                                    client={props.client}
                                    go={props.go}
                                    now={liveNow}
                                    memory={taskMemory}
                                    onChange={(changed) => {
                                      checks.ensure([changed]);
                                      const now = loaded();
                                      if (now.state === "loaded") set({ ...now.value, tasks: now.value.tasks.map((entry) => (entry.id === changed.id ? changed : entry)) });
                                    }}
                                  />
                                );
                              }}
                            </View>
                          )}
                        </List>
                      </Group>
                    );
                  })}
                </View>
              );
            }}
          </Rows>
            )
          }
        </View>
      </Scroll>
    </Sheet>
  );
}

/** A project's or a bot's page: its tasks in the list and its actions on the sheet, both inside one sheet. */
export function OwnerPage(props: PageProps & { readonly kind: "project" | "bot"; readonly id: string; readonly name: string; readonly chat: string; readonly onNewTopic?: () => void }) {
  const opened = signal(false);
  const checks = useCheckCache(props.client);

  let lastReset = props.reset?.() ?? 0;
  effect(() => {
    const tick = props.reset?.() ?? 0;
    if (tick !== lastReset) {
      lastReset = tick;
      opened.set(false);
    }
  });

  // Each row reads its own task and its own waiting line: a row whose task did not change is not made again.
  const rowTasks = new Map<string, Signal<TaskSummary>>();
  const rowFoot = new Map<string, Signal<string | undefined>>();
  const { loaded, reload } = load(
    async () => {
      const tasks = chainRows((await props.client.listTasks(props.kind === "project" ? { project: props.id } : { bot: props.id })).tasks);
      checks.ensure(tasks);
      return { tasks };
    },
    followTasks(props.kind === "project" ? { project: props.id } : { bot: props.id }),
    (list) =>
      batch(() => {
        // Which tasks wait for a task: worked out once for the answer, not for each row.
        const waitingFor = waitingIndex(list.tasks);
        for (const task of list.tasks) {
          const have = rowTasks.get(task.id);
          if (have === undefined) rowTasks.set(task.id, signal(task));
          else if (have() !== task) have.set(task);
          const foot = task.state === "queued" ? undefined : waitingTasksText(waitingFor(task.id).length);
          const shown = rowFoot.get(task.id);
          if (shown === undefined) rowFoot.set(task.id, signal(foot));
          else if (shown() !== foot) shown.set(foot);
        }
      }),
  );
  const askingOf = (task: TaskSummary): boolean => taskIsAsking(task, { inbox: props.inbox?.() });
  const rows = computed(
    (): readonly TaskSummary[] => {
      const now = loaded();
      return now.state === "loaded" ? taskListRows(now.value.tasks, { asking: askingOf, known: isHeld }) : [];
    },
  );
  // What the list is made of: the ids of its rows in order. A change inside a row leaves it as it is.
  const layout = computed(
    (): Loaded<readonly string[]> => {
      const now = loaded();
      if (now.state !== "loaded") return now;
      return { state: "loaded", value: groupByState(rows()).flatMap((group) => group.tasks.map((task) => task.id)) };
    },
    { equals: (before, next) => before.state === "loaded" && next.state === "loaded" ? before.value.length === next.value.length && before.value.every((id, index) => id === next.value[index]) : before.state === next.state && before.state !== "failed" },
  );

  const from: ChatOrigin =
    props.kind === "project"
      ? { page: "project", project: props.id, name: props.name, chat: props.chat }
      : { page: "bot", bot: props.id, name: props.name, chat: props.chat };

  const ids = computed((): readonly string[] => {
    const now = layout();
    return now.state === "loaded" ? now.value : [];
  }, { equals: (before, next) => before.length === next.length && before.every((id, index) => id === next[index]) });

  // The list is made again when how many tasks it has changes, not with every read.
  const taskCount = computed((): number => rows().length);
  const ownerChangeIn = (at: number): number | undefined =>
    soonest(rows().map((task) => chainLineChangeIn(task, at)));
  const liveNow = liveClock(
    () => ownerChangeIn(Date.now()) !== undefined,
    ownerChangeIn,
  );

  const list = (): JSX.Element => (
    <ListColumn
      heading={props.name}
      count={() => taskCount()}
      bare
      sidebarClosed={props.sidebarClosed}
      saveListWidth={props.saveListWidth}
      action={
        isNarrow() ? (
          <UiButton label={WORDS.chat} testID={`open-owner:${props.id}`} kind="gho" sm onPress={() => opened.set(true)} />
        ) : undefined
      }
    >
      <RowList loaded={layout} onRetry={reload} each={ids} keyOf={(id) => id} testID="list">
        {(item) => (
          <View class="w-full">
            {() => {
              const id = item();
              const task = rowTasks.get(id)?.();
              if (task === undefined) return null;
              builds.rows += 1;
              const queued = task.state === "queued";
            return (
              <Row
                testID={`row:${task.id}`}
                title={task.title ?? task.id}
                {...(queued ? {} : { time: ago(Date.now(), task.updatedAt) })}
                line={() => taskNote(task, liveNow())}
                foot={
                  <View class="min-w-0 flex-1 flex-row items-center gap-[calc(var(--u)*10)]">
                    {() => {
                      const check = checks.checkOf(task);
                      const footText = rowFoot.get(id)?.();
                      return (
                        <View class="min-w-0 flex-1 flex-row items-center gap-[calc(var(--u)*10)]">
                          <Steps task={task} {...(check === undefined ? {} : { check })} asking={askingOf(task)} />
                          {footText === undefined ? null : <Text class="min-w-0 flex-1 text-xs text-weak line-clamp-1">{footText}</Text>}
                        </View>
                      );
                    }}
                  </View>
                }
                on={false}
                onPress={() => props.go({ page: "chat", chat: task.chat, from })}
              />
            );
            }}
          </View>
        )}
      </RowList>
    </ListColumn>
  );

  const sheet = (backButton: JSX.Element | null): JSX.Element => (
    <View class="flex-1 min-h-0">
      <Toolbar
        edge
        actions={
          <View class="flex-row gap-[calc(var(--u)*6)]">
            {props.kind === "bot" ? (
              <UiButton
                label={WORDS.settings}
                testID={`settings:${props.id}`}
                kind="gho"
                onPress={() => props.go({ page: "botsettings", bot: props.id, name: props.name, chat: props.chat })}
              />
            ) : null}
            <UiButton
              label={WORDS.tasks}
              testID={`tasks:${props.id}`}
              kind="gho"
              onPress={() => props.go({ page: "tasks", ...(props.kind === "project" ? { project: props.id } : { bot: props.id }) })}
            />
            <UiButton label={WORDS.chat} testID={`chat:${props.id}`} onPress={() => props.go({ page: "chat", chat: props.chat, from })} />
            {props.kind === "bot" && props.onNewTopic !== undefined ? (
              <TopicMenu testID={`bot-menu:${props.id}`} edge items={[{ id: "new", label: WORDS.newTopic, onSelect: props.onNewTopic }]} />
            ) : null}
          </View>
        }
      >
        {backButton}
        {backButton !== null ? <View class="w-2.5" /> : null}
        <Text testID="crumb" class="text-(length:--fs-ui-13) text-weak">{props.name}</Text>
      </Toolbar>
      <ChatPage client={props.client} chat={props.chat} go={props.go} bare opensFrom={props.kind === "project" ? { page: "project", project: props.id, name: props.name, chat: props.chat } : { page: "bot", bot: props.id, name: props.name, chat: props.chat }} {...(props.ownerName === undefined ? {} : { ownerName: props.ownerName })} {...(props.onConnectionChange === undefined ? {} : { onConnectionChange: props.onConnectionChange })} {...(props.onQuestionClosed === undefined ? {} : { onQuestionClosed: props.onQuestionClosed })} />
    </View>
  );

  return <ListAndSheet list={list} sheet={sheet} open={opened} backLabel={props.name} onBack={() => opened.set(false)} />;
}

/** The names the chat page (./chat.tsx) imports, in the design's components. */
export function Button(props: { readonly label: string; readonly onPress: () => void; readonly testID?: string; readonly quiet?: boolean }) {
  return <UiButton label={props.label} onPress={props.onPress} kind={props.quiet === true ? "fill" : "pri"} {...(props.testID === undefined ? {} : { testID: props.testID })} />;
}
export const Muted = Weak;
export const Refusal = Problem;
export { Title };
