// An opened task or chat (boards Task, TaskPaper, TaskDark, TaskPaperDark,
// TaskPending, TaskSteps): the way back, the task's id and More at the top;
// under them the title, the state line, the card of a pending task and the
// chat as one list that rests at its end; at the foot the open question, or
// the buttons of a pending task above the message field. The chat is live from
// its stream. The list draws only what is near the screen, a new message does
// not move a person who reads further up, and a downward drag closes the
// keyboard. A task that runs a chain has its steps as a row of text tabs under
// the bar (./steps.tsx): the code step is the chat, which stays made while
// another step shows its line, its log, its findings or its approval.
import { batch, cleanup, computed, effect, fontScale, keyboardFrame, List, safeAreaInsets, Scroll, signal, Text, token, untracked, View, windowSize, type Signal } from "nsh";
import { Button as BaseButton, Menu, MenuItem } from "nsh/base";
import type { InputRef, JSX, ListRef } from "nsh/types";
import type { Message, Owner, TaskDetail, Topic } from "../../desktop/src/api/operad-api";
import { Icon, Steps, Title } from "../../desktop/app/ui";
import { shadow } from "../../desktop/app/raised";
import type { ChipEnv } from "../../desktop/app/taskchip";
import { openedOfPage } from "./pagelinks";
import { openChats, readEnded } from "../../desktop/app/taskbook";
import { liveClock } from "../../desktop/app/liveclock";
import { jumpPresence } from "../../desktop/app/motion";
import { cardScope, CommandCards, withCardRow } from "../../desktop/src/logic/commandcard";
import { CommandCard } from "./commandcard";
import { jumping } from "../../desktop/app/jumping";
import { AT_END, newestOfChat } from "../../desktop/src/logic/jump";
import { MENU_ITEM } from "../../desktop/src/logic/menurow";
import { JumpButton } from "./jump";
import { asksSomething, currentLink, kindName, linkRunTimeChangeIn } from "../../desktop/src/logic/chain";
import { chatRows, instructionMessages, messageSize, reuseRows, withOffered, type ChatRow } from "../../desktop/src/logic/chatpage";
import type { ChatView } from "../../desktop/src/logic/chatstate";
import type { Schedule } from "../../desktop/src/logic/frames";
import { chooseRun, chooseStep, fieldShown, nameCut, shownStep, stepContent, stepTabs, type Chosen, type StepTab } from "../../desktop/src/logic/phonesteps";
import { checkDuration, visibleCheck } from "../../desktop/src/logic/steps";
import { modelTextFrom } from "../../desktop/src/logic/modelnames";
import { messageOf } from "../../desktop/src/logic/host";
import { isTopicChat, titleToSave, topicTitle } from "../../desktop/src/logic/topics";
import { taskIsAsking, taskStateLine } from "../../desktop/src/logic/tasks";
import type { Piece } from "../../desktop/src/logic/transcript";
import { WORDS } from "../../desktop/src/logic/words";
import { ChatSession, type DetailLoad } from "./chat";
import { phoneTaskControls, type TaskControls } from "./controls";
import type { Connection } from "./connection";
import { BotMessageField, WaitingStrip } from "./botfield";
import { MessageField, QuestionCard, TaskActions } from "./foot";
import type { Opened } from "./inbox";
import { StepImages, StepPanel, StepTabs, Approval } from "./steps";
import { hasCard, TaskCard } from "./taskcard";
import { draftWithStart, showsFirstRows } from "../../desktop/src/logic/firstchat";
import { FirstChat } from "./firstchat";
import { heldOf } from "./files";
import { botOfTopic, Problem, TelegramMark, topicMaker, topicsFeed, TopicSheet, type TopicChoice, type TopicSheetMode } from "./topics";
import { placeRecords, reportRows, resultRow, type TaskRow } from "./records";
import { EndedRow, MessageRow, OutputRow, ReportRow, ResultRow, rowContextOf, sameContext, WorkingLineView, type Folds, type RowContext, type WorkingSource } from "./transcript";
import { ActionButton, NavBar, ReconnectingLine, RoundButton } from "./ui";
import { toggled, cellKey } from "../../desktop/src/logic/transcript";

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** How many rows the page made, for a check of the page to count. */
export const builds = { rows: 0 };

/** The chat's own messages once it has any; before it begins, the task's instructions as the chat will show them once it starts. */
function visibleMessages(view: ChatView, loaded: DetailLoad): readonly Message[] {
  if (view.messages.length > 0 || loaded.state !== "loaded") return withOffered(view);
  return instructionMessages(loaded.value);
}

/** The bottom of the page: clear of the home indicator at rest, of the keyboard while it is up. */
function footPadding(insetBottom: number, keyboard: number): number {
  return keyboard > 0 ? keyboard + 8 : Math.max(insetBottom - 4, 10);
}

function MoreMenu(props: { readonly controls: TaskControls }) {
  const { controls } = props;
  return (
    <View class="size-11">
      {() => {
        const actions = controls.actions();
        const items = [
          ...(actions.includes("moveToFront") ? [{ id: "moveToFront", label: WORDS.moveToFront, select: () => controls.moveToFront() }] : []),
          ...(actions.includes("close") ? [{ id: "close", label: WORDS.close, select: () => controls.requestClose() }] : []),
        ];
        if (items.length === 0) return null;
        return (
          <Menu
            presentation="popover"
            placement="bottom"
            align="end"
            offset={4}
            margin={4}
            popupClass="w-[220px] rounded-(--radius-16) bg-menu p-[6px]"
            popupStyle={{ boxShadow: shadow("pop") }}
            trigger={
              <BaseButton testID="more" accessibilityLabel="…" class="size-11 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-now">
                <Icon name="more" color={token("mid")} size={17} />
              </BaseButton>
            }
          >
            <View testID="more-menu" class="w-full">
              {items.map((item) => (
                <MenuItem testID={`more:${item.id}`} onSelect={item.select} class={`min-h-11 w-full justify-center rounded-(--radius-8) px-3 ${MENU_ITEM}`}>
                  <Text class="text-base leading-[22px] text-ink">{item.label}</Text>
                </MenuItem>
              ))}
            </View>
          </Menu>
        );
      }}
    </View>
  );
}

/** The line under the title: the step bars, the state said once (a chain says where it stands), and the model at the right end. */
function StateLine(props: { readonly session: ChatSession; readonly asking: () => boolean }) {
  const task = computed(() => props.session.view()?.task);
  const check = computed(() => {
    const loaded = props.session.detail();
    return loaded.state === "loaded" ? visibleCheck(task() ?? { state: "done" }, loaded.value.check) : undefined;
  });
  return (
    <View testID="state-wrap">
      {() => {
        const now = task();
        if (now === undefined) return null;
        const model = modelTextFrom(now);
        const found = check();
        return (
          <View testID={`state-line:${now.id}`} class="mt-[10px] flex-row items-center gap-[10px]">
            <Steps task={now} {...(found === undefined ? {} : { check: found })} asking={props.asking()} />
            <Text testID={`state-text:${now.id}`} class="min-w-0 shrink text-sm leading-5 text-mid line-clamp-1">
              {taskStateLine(now)}
            </Text>
            <View class="flex-1" />
            {model === "" ? null : (
              <Text
                testID={`state-model:${now.id}`}
                {...(now.model === undefined || now.model === "" ? {} : { tooltip: <Text class="text-xs text-ink">{now.model}</Text> })}
                class="shrink-0 text-sm text-weak"
              >
                {model}
              </Text>
            )}
          </View>
        );
      }}
    </View>
  );
}

function TaskBody(props: {
  readonly connection: Connection;
  readonly opened: Opened;
  readonly session: ChatSession;
  readonly onBack: () => void;
  readonly onOpen: (opened: Opened) => void;
  /** Opens a page above this one, with the way back to it as it is: the chat of a step that runs elsewhere. */
  readonly onOpenAbove?: ((opened: Opened) => void) | undefined;
  readonly newTopic?: boolean | undefined;
  readonly active?: (() => boolean) | undefined;
}) {
  const { connection, opened, session } = props;
  // A project's or a bot's own chat has its name at the top and no title, state or card of a task.
  const topicChat = isTopicChat(opened.chat);
  // The bot whose chat this is, its own or a topic: its "⋯" is the sheet of ./topics.tsx. A bot's own chat opened from
  // a question of the Inbox names no owner: the chat says whose it is once it is read.
  const topicBot = topicChat ? botOfTopic(opened.chat) : undefined;
  const bot = computed((): string | undefined => {
    if (topicChat) return topicBot;
    if (opened.owner !== undefined) return opened.owner.type === "bot" ? opened.owner.id : undefined;
    const read = session.view();
    return read?.kind === "bot" ? read.owner : undefined;
  });
  // A project's or a bot's own chat, also one that only the read chat says is a bot's.
  const own = computed(() => opened.owner !== undefined || topicChat || session.view()?.kind === "bot");
  // A topic's title, mark and state come from the bot's list, which follows the server.
  const topics = topicBot === undefined ? undefined : topicsFeed(connection, topicBot);
  queueMicrotask(() => topics?.reload());
  const topic = (): Topic | undefined => topics?.value()?.topics.find((one) => one.chat === opened.chat);
  const topicName = (): string => {
    const now = topic();
    return now === undefined ? opened.title : topicTitle(now);
  };
  const sheet = signal<TopicSheetMode>(undefined);
  const renamed = signal("");
  const problem = signal<string | undefined>(undefined);
  const save = (): void => {
    const title = titleToSave(renamed());
    if (title === undefined) return;
    problem.set(undefined);
    void session.client.renameTopic(opened.chat, { title }).then(
      () => {
        sheet.set(undefined);
        topics?.reload();
      },
      (error: unknown) => problem.set(messageOf(error)),
    );
  };
  const close = (): void => {
    sheet.set(undefined);
    problem.set(undefined);
    void session.client.closeTopic(opened.chat).then(
      () => {
        if (!session.aborted) props.onBack();
      },
      (error: unknown) => problem.set(messageOf(error)),
    );
  };
  const maker = computed(() => {
    const owner = bot();
    return owner === undefined
      ? undefined
      : topicMaker(
          connection,
          owner,
          (made) => {
            (props.onOpenAbove ?? props.onOpen)(made);
          },
          (line) => problem.set(line),
        );
  });
  const add = (): void => maker()?.();
  /** The bot's settings, above its chat: the way back returns to it as it was. */
  const openSettings = (): void => {
    sheet.set(undefined);
    const owner = bot();
    if (owner === undefined) return;
    const whose = { type: "bot", id: owner } as const;
    (props.onOpenAbove ?? props.onOpen)({ chat: opened.chat, title: WORDS.settings, owner: whose, from: connection.ownerName(whose), botSettings: true });
  };
  const choices = (): readonly TopicChoice[] => {
    if (!topicChat) {
      const settings: TopicChoice = { id: "settings", label: WORDS.settings, onSelect: openSettings };
      if (props.newTopic !== true) return [settings];
      const create: TopicChoice = {
        id: "new",
        label: WORDS.newTopic,
        onSelect: () => {
          sheet.set(undefined);
          add();
        },
      };
      return [create, settings];
    }
    const rename: TopicChoice = {
      id: "rename",
      label: WORDS.rename,
      onSelect: () => {
        renamed.set(topic()?.title ?? "");
        problem.set(undefined);
        sheet.set("rename");
      },
    };
    return topic()?.closed === true ? [rename] : [rename, { id: "close", label: WORDS.closeTopic, onSelect: close }];
  };
  // "Main" from the list and a topic have their name in the middle of the bar; a topic with nothing said says what it is.
  const named = topicChat || opened.main === true;
  const insets = safeAreaInsets();
  const controls = phoneTaskControls(session);
  const draft = signal("");
  const composing = signal(false);
  const openBlocks = signal<ReadonlySet<string>>(new Set());
  const folds: Folds = {
    open: (key) => openBlocks().has(key),
    toggle: (key) => {
      if (!untracked(openBlocks).has(key)) jump.opened();
      openBlocks.update((now) => toggled(now, key));
    },
  };
  let listRef: ListRef | undefined;
  const jump = jumping();
  const foldTick = signal(0);
  const foldIndex = signal(0);
  effect(() => {
    if (foldTick() === 0) return;
    listRef?.scrollToIndex({ index: foldIndex(), viewPosition: 0, animated: false });
  });
  const returnToRun = (listIndex: number): void => {
    foldIndex.set(listIndex);
    foldTick.update((count) => count + 1);
  };

  const { view, detail } = session;
  // The card of /queues, /today and /doctor: the last thing in the chat, gone with the page.
  const scope = computed(() => cardScope(view()), { equals: (a, b) => a.project === b.project });
  const cards = new CommandCards({ signal, computed, untracked }, session.client, scope, connection.timers);
  cleanup(connection.changes.subscribe((change) => cards.changed(change)));
  cleanup(() => cards.close());
  // A page stays made under the pages opened over it: its card goes when another chat or page is opened.
  effect(() => {
    if (props.active?.() === false) untracked(() => cards.close());
  });
  const cardPresence = jumpPresence(
    () => cards.state() !== undefined,
    () => true,
  );
  const cardThere = computed(() => cardPresence.present());
  // The button that jumps to the end of the chat (./jump.tsx).
  effect(() => {
    const now = view();
    if (now !== undefined) jump.arrived(newestOfChat(now));
  });
  const loaded = computed(() => view() !== undefined);
  const taskNow = computed(() => view()?.task);
  const detailValue = (): TaskDetail | undefined => {
    const now = detail();
    return now.state === "loaded" ? now.value : undefined;
  };
  const titleNow = computed(() => view()?.task?.title ?? opened.title);
  const asking = computed(() => {
    const task = view()?.task;
    return task !== undefined && taskIsAsking(task, { chatQuestions: view()?.questions ?? [], inbox: connection.inbox() });
  });
  const rowContext = computed(
    (): RowContext | undefined => {
      const now = view();
      return now === undefined ? undefined : rowContextOf(now, (owner: Owner) => connection.ownerName(owner));
    },
    { equals: sameContext },
  );
  const rows = computed((previous: readonly ChatRow[] | undefined): readonly ChatRow[] => {
    const now = view();
    if (now === undefined) return [];
    return reuseRows(previous ?? [], chatRows({ ...now, messages: visibleMessages(now, detail()) }, { turn: session.turnStartedAt() !== null }));
  });
  const latestKey = computed(() => {
    const newest = rows().find((row) => row.kind === "message");
    return newest?.kind === "message" ? newest.message.id : "";
  });
  /** What the approval in the header asks about: a pending task's, unless an open person link asks in its own step. */
  const approvalShown = (): TaskDetail["asks"] => {
    const now = detailValue();
    const asked = now?.asks;
    const openPerson = now?.links?.some((link) => link.state === "open" && link.asks !== undefined) === true;
    return taskNow()?.state !== "pending" || asked === undefined || !asksSomething(asked) || openPerson ? undefined : asked;
  };
  // What the task reported and its result; the rows of the reports are made again only when the detail changes.
  const reports = computed(() => reportRows(detailValue()));
  const result = computed(
    () => {
      const now = view();
      const loadedDetail = detailValue();
      if (now === undefined || loadedDetail === undefined) return undefined;
      // Said already: by a message of the chat, or by the approval above it.
      const approval = approvalShown()?.result;
      return resultRow(loadedDetail.result, [...now.messages.map((message) => message.text), ...(approval === undefined ? [] : [approval])]);
    },
    { equals: sameJson },
  );
  // The list reads from the top: the oldest row first, the newest at the end, where it opens.
  const ordered = computed((): readonly TaskRow[] => placeRecords([...rows()].reverse(), reports(), result(), view()?.earlier === true));
  const listed = computed(() => withCardRow(ordered(), cardThere()));
  const blank = computed(() => topicChat && rows().length === 0);
  // A bot's empty Main chat offers three rows; a press starts a message in the field and sends nothing.
  const offersFirst = computed((): boolean => showsFirstRows({ bot: view()?.kind === "bot", id: opened.chat }, rows().length === 0) && !cardThere());
  let botInput: InputRef | undefined;
  const startMessage = (start: string): void => {
    const held = heldOf(session.chat);
    batch(() => {
      held.text.set(draftWithStart(untracked(held.text), start));
      held.caret.set(start.length);
    });
    // The field stands already: it takes the focus and the cursor now, also when the same row is pressed again.
    botInput?.focus();
    botInput?.setSelection(start.length);
  };
  const botName = (): string => connection.ownerName({ type: "bot", id: view()?.owner ?? "" });
  // What the card of a pending task shows, as a value that changes only when the card does.
  const card = computed(
    () => {
      const task = taskNow();
      const loadedDetail = detailValue();
      if (task === undefined || loadedDetail === undefined) return undefined;
      const { check, review } = loadedDetail;
      const chained = task.progress !== undefined && loadedDetail.links !== undefined;
      // A chain says in its links what was checked and reviewed; only a check of the merged content has none.
      const shownCheck = !chained || (check?.passed === false && check.current && currentLink(task) === undefined) ? visibleCheck(task, check) : undefined;
      const ownReview = chained && loadedDetail.links?.some((link) => link.reviewTaskId === review?.id) === true ? undefined : review;
      const took = checkDuration(loadedDetail);
      return { check: shownCheck, review: ownReview, took, dependents: session.dependents() };
    },
    { equals: sameJson },
  );

  // The steps of a chain: what the person chose (nothing follows the present step), the tabs, the run shown and what shows it.
  const chosen = signal<Chosen>({});
  const chainDetail = computed((): TaskDetail | undefined => {
    const task = taskNow();
    const loadedDetail = detailValue();
    return own() || task?.progress === undefined || loadedDetail?.links === undefined ? undefined : loadedDetail;
  });
  const tabs = computed(
    () => {
      const task = taskNow();
      return task === undefined ? [] : stepTabs(task, chainDetail());
    },
    { equals: sameJson },
  );
  const shown = computed(
    () => {
      const now = chainDetail();
      return now === undefined ? undefined : shownStep(now, chosen());
    },
    { equals: sameJson },
  );
  const content = computed(() => {
    const now = chainDetail();
    return now === undefined ? "own" : stepContent(now, shown());
  });
  const cutKinds = signal<ReadonlySet<string>>(new Set());
  const nameWidth = (kind: string, width: number): void => {
    const cut = nameCut(width, untracked(fontScale));
    if (untracked(cutKinds).has(kind) === cut) return;
    cutKinds.update((now) => {
      const next = new Set(now);
      if (cut) next.add(kind);
      else next.delete(kind);
      return next;
    });
  };
  const runningNow = liveClock(
    () => chainDetail() !== undefined && shown()?.state === "open",
    (at) => {
      const now = chainDetail();
      const link = shown();
      return now === undefined || link === undefined ? undefined : linkRunTimeChangeIn(now, link, at);
    },
  );
  const chooseTab = (tab: StepTab): void => chosen.set(chooseStep(untracked(chosen), tab, untracked(shown)?.kind));
  const chooseEarlier = (number: number, at: number): void => {
    const now = untracked(chainDetail);
    const link = untracked(shown);
    if (now !== undefined && link !== undefined) chosen.set(chooseRun(now, link, number, at));
  };

  const keyboard = computed(() => keyboardFrame().height);
  const dockMax = computed(() => Math.max(160, windowSize().height - keyboard() - insets().top - 44 - 96));

  // The tasks the chips of this chat's text show are followed while a chat is open (the connection reads them again).
  openChats.count += 1;
  cleanup(() => {
    openChats.count -= 1;
  });
  // A tap on a task's chip, or on a task's line of the card, opens the task above this page, with the way back to it.
  const openTask = (chat: string, title: string, task: string = chat): void => {
    if (chat === opened.chat) return;
    const from = untracked(() => (topicChat ? topicName() : titleNow()));
    (props.onOpenAbove ?? props.onOpen)({ chat, title, task, from });
  };
  // A long press on a chip copies the id.
  const chipEnv: ChipEnv = {
    touch: true,
    open: (task) => openTask(task.chat, task.title ?? task.id, task.id),
    asking: (task) => taskIsAsking(task, { inbox: connection.inbox() }),
    unknown: () => readEnded(session.client),
    openPage: (target) => {
      // The bot's own chat is its page already.
      if (target.page === "bot" && target.chat === opened.chat) return;
      const from = untracked(() => (topicChat ? topicName() : titleNow()));
      (props.onOpenAbove ?? props.onOpen)(openedOfPage(target, from));
    },
  };

  const send = async (): Promise<void> => {
    const result = await session.send(draft, composing());
    if (result.kind === "moved") {
      const task = result.receipt.task;
      props.onOpen({ chat: result.receipt.chat, title: task?.title ?? opened.title, ...(task === undefined ? {} : { task: task.id }) });
    }
  };

  const header = (): JSX.Element => (
    <View testID="chat-header" class="w-full gap-4">
      {() => {
        // A name cut in the strip is said whole at the head of its step, here too when the step is the chat.
        const link = shown();
        return chainDetail() !== undefined && content() === "own" && link !== undefined && cutKinds().has(link.kind) ? (
          <Text testID="step-title" class="text-base leading-[22px] font-semibold text-ink">
            {kindName(link.kind)}
          </Text>
        ) : null;
      }}
      <View>
        <Title text={titleNow()} />
        {() => (session.live() === "reconnecting" ? <View class="mt-[10px]"><ReconnectingLine text={WORDS.reconnecting} /></View> : null)}
        <StateLine session={session} asking={asking} />
      </View>
      {() => {
        const now = detail();
        return now.state === "failed" ? (
          <View testID="detail-error" class="flex-row flex-wrap items-center gap-3">
            <Text role="alert" class="text-sm text-err">
              {now.message}
            </Text>
            <ActionButton label={WORDS.tryAgain} kind="fill" compact testID="retry-detail" onPress={() => { const task = taskNow(); if (task !== undefined) session.loadDetail(task.id); }} />
          </View>
        ) : null;
      }}
      {() => {
        // The images the code step made, in place under the state line, as on the desktop.
        const link = shown();
        const task = taskNow();
        if (chainDetail() === undefined || link === undefined || task === undefined || content() !== "own" || link.state === "open" || link.endedAt === undefined) return null;
        return untracked(() => <StepImages client={session.client} task={task.id} number={link.number} />);
      }}
      {() => {
        const shown = card();
        if (shown === undefined || !hasCard({ ...(shown.check === undefined ? {} : { check: shown.check }), ...(shown.review === undefined ? {} : { review: shown.review }), dependents: shown.dependents })) return null;
        return (
          <TaskCard
            {...(shown.check === undefined ? {} : { check: shown.check })}
            {...(shown.took === undefined ? {} : { checkTook: shown.took })}
            {...(shown.review === undefined ? {} : { review: shown.review })}
            dependents={shown.dependents}
            env={chipEnv}
          />
        );
      }}
      {() => {
        const task = taskNow();
        const asked = approvalShown();
        if (task === undefined || asked === undefined) return null;
        return (
          <View testID="task-approval" class="mt-3">
            <Approval client={session.client} task={task.id} asks={asked} env={chipEnv} />
          </View>
        );
      }}
    </View>
  );

  const workingSource = (): WorkingSource | undefined => {
    const now = view();
    if (now === undefined) return undefined;
    if (now.task === undefined) {
      const startedAt = session.turnStartedAt();
      return typeof startedAt !== "number" || now.questions.length > 0 ? undefined : { turnStartedAt: startedAt, steps: now.steps, output: now.output, asking: false };
    }
    const loadedDetail = detailValue();
    return { task: now.task, steps: now.steps, output: now.output, ...(loadedDetail === undefined ? {} : { detail: loadedDetail }), asking: asking() };
  };

  /** A finished message, or an ended question: made once and made again only when its own row changes. */
  const staticRow = (item: () => TaskRow, listIndex: () => number) => (
    <>
      {() => {
        const current = item();
        if (current.kind === "working") return <WorkingLineView source={workingSource} />;
        if (current.kind === "report") return <ReportRow id={current.key} report={current.report} folds={folds} env={chipEnv} />;
        if (current.kind === "result") return <ResultRow text={current.text} folds={folds} env={chipEnv} />;
        const context = rowContext();
        if (context === undefined) return null;
        builds.rows += 1;
        if (current.kind === "message") {
          const taskDetail = current.first ? detailValue() : undefined;
          return (
            <MessageRow
              message={current.message}
              view={context}
              index={current.index}
              continued={current.continued}
              first={current.first}
              folds={folds}
              env={chipEnv}
              onFold={() => returnToRun(untracked(listIndex))}
              {...(context.ownerName === undefined ? {} : { ownerName: context.ownerName })}
              {...(taskDetail === undefined ? {} : { detail: taskDetail })}
            />
          );
        }
        // Where a new session of a bot's chat begins, as on the desktop.
        if (current.kind === "begin") {
          return (
            <View testID="session-begins" class="w-full flex-row items-center gap-3">
              <View class="h-px flex-1 bg-edge" />
              <Text class="text-xs text-weak">{WORDS.newChat}</Text>
              <View class="h-px flex-1 bg-edge" />
            </View>
          );
        }
        if (current.kind === "output") return null;
        const { ended } = current;
        return <EndedRow id={ended.id} text={ended.text} line={WORDS.questionEnded(ended.reason === "answered", ended.answer)} />;
      }}
    </>
  );

  /** The reply being written: made once, its pieces follow it as it grows. */
  const outputRow = (item: () => TaskRow, first: Extract<ChatRow, { readonly kind: "output" }>, listIndex: () => number) => {
    const pieces = (): readonly Piece[] => {
      const current = item();
      return current.kind === "output" ? current.pieces : first.pieces;
    };
    return <OutputRow context={rowContext} pieces={pieces} index={first.index} folds={folds} env={chipEnv} onFold={() => returnToRun(untracked(listIndex))} />;
  };

  const isBot = computed(() => view()?.kind === "bot");
  const foot = computed(() => {
    const now = view();
    return now === undefined ? undefined : now.questions.length > 0 ? ("question" as const) : ("message" as const);
  });

  return (
    <View testID="task-page" class="flex-1 bg-sheet">
      <NavBar
        back={opened.from ?? WORDS.inbox}
        onBack={props.onBack}
        title={() =>
          named ? (
            <>
              <Text testID="topic-title" role="header" class="min-w-0 shrink text-base font-semibold text-ink line-clamp-1">
                {topicChat ? topicName() : opened.title}
              </Text>
              {() => (topic()?.fromTelegram === true ? <TelegramMark testID="topic-telegram" /> : null)}
            </>
          ) : own() ? (
            <Text testID="owner-name" class="min-w-0 shrink font-mono text-xs text-weak line-clamp-1">
              {opened.owner === undefined && !topicChat ? connection.ownerName({ type: "bot", id: bot() ?? "" }) : opened.title}
            </Text>
          ) : opened.task === undefined ? null : (
            <Text testID="task-id" class="font-mono text-xs text-weak">
              {opened.task}
            </Text>
          )
        }
        right={
          <>{() => (bot() === undefined ? <MoreMenu controls={controls} /> : <RoundButton icon="more" label="…" testID="more" color={token("mid")} onPress={() => sheet.set("menu")} />)}</>
        }
      />
      <Problem line={() => (sheet() === "rename" ? undefined : problem())} />
      {() => (bot() === undefined ? null : <TopicSheet mode={sheet} choices={choices} draft={renamed} onSave={save} problem={problem} onDismiss={() => problem.set(undefined)} />)}
      {() => (tabs().length === 0 ? null : <StepTabs tabs={tabs} shown={() => shown()?.kind} onChoose={chooseTab} onWidth={nameWidth} />)}
      <View class="min-h-0 flex-1">
      {() =>
        content() === "own" ? null : (
          <StepPanel
            client={session.client}
            task={taskNow()?.id ?? opened.task ?? ""}
            detail={chainDetail}
            link={shown}
            content={content}
            env={chipEnv}
            cut={() => cutKinds().has(shown()?.kind ?? "")}
            now={runningNow}
            onRun={chooseEarlier}
            onOpenChat={(chat) => (props.onOpenAbove ?? props.onOpen)({ chat, title: chat, task: chat, from: titleNow() })}
          />
        )
      }
      {/* Says which message is the newest while the list is hidden under another step: nothing is drawn, a test reads it. */}
      {() => <View testID={`chat-latest:${latestKey()}`} class="absolute h-px w-px" />}
      <View class={content() === "own" ? "relative min-h-0 flex-1" : "hidden"}>
        {() => {
          const failed = session.failure();
          if (failed !== undefined) {
            return (
              <View class="gap-3 px-5 pt-[6px]">
                {own() ? null : <Title text={titleNow()} />}
                <View testID="chat-error" class="flex-row flex-wrap items-center gap-3">
                  <Text role="alert" class="text-sm text-err">
                    {failed}
                  </Text>
                  <ActionButton label={WORDS.tryAgain} kind="fill" compact testID="retry-chat" onPress={() => session.load()} />
                </View>
              </View>
            );
          }
          if (!loaded()) {
            return (
              <View class="px-5 pt-[6px]">{own() ? null : <Title text={titleNow()} />}</View>
            );
          }
          if (offersFirst()) return <FirstChat name={botName} onStart={startMessage} />;
          if (blank() && !cardThere()) {
            return (
              <View testID="topic-empty" class="min-h-0 flex-1 items-center justify-center gap-[6px] px-8">
                <Text class="text-center text-base leading-6 font-semibold text-ink">{topicName()}</Text>
                <Text class="text-center text-sm leading-5 text-mid">{WORDS.topicLine(connection.ownerName({ type: "bot", id: bot() ?? "" }))}</Text>
              </View>
            );
          }
          // The list is made once: events change `rows`, and the rows that did not change are not made again.
          return (
            <View class="relative min-h-0 flex-1">
            <List
              ref={(el) => {
                listRef = el;
                jump.remade(false);
                el?.scrollToEnd({ animated: false });
              }}
              testID="messages"
              // From the chat's own words, once: with nsh's 50 a list of long replies makes many rows far above the screen.
              estimatedItemSize={untracked(() => messageSize(view()?.messages ?? []))}
              onLoadMoreAtStart={() => void session.readEarlier()}
              class="min-h-0 flex-1"
              contentClass="gap-4 px-5 pt-[6px] pb-3"
              maintainVisibleContentPosition={{ autoscrollToBottomThreshold: AT_END }}
              onScroll={(event) => jump.scrolled(event)}
              onContentSizeChange={({ size }) => jump.placed({ content: size.height })}
              onLayout={({ bounds }) => jump.placed({ viewport: bounds.size.height })}
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled"
              each={listed()}
              keyExtractor={(item) => item.key}
              {...(own() ? {} : { header: header() })}
            >
              {(item, index) => {
                // A cell is reused for another row (or the reply's row after its place moved): then it is made again.
                const cell = computed(() => cellKey(item()));
                return (
                  <View class="w-full">
                    {() => {
                      cell();
                      return untracked(() => {
                        const first = item();
                        if (first.kind === "card") return <CommandCard cards={cards} scope={scope} presence={cardPresence} onOpen={openTask} />;
                        // A cell on its way to another row keeps what it showed until it is made again.
                        let last: TaskRow = first;
                        const row = (): TaskRow => {
                          const now = item();
                          if (now.kind !== "card") last = now;
                          return last;
                        };
                        return first.kind === "output" ? outputRow(row, first, index) : staticRow(row, index);
                      });
                    }}
                  </View>
                );
              }}
            </List>
            <JumpButton jump={jump} toEnd={() => listRef?.scrollToEnd({ animated: false })} field={() => foot() !== undefined} />
            </View>
          );
        }}
      </View>
      <View testID="foot" class="shrink-0 px-2" style={{ paddingBottom: footPadding(insets().bottom, keyboard()) }}>
        {() => {
          const now = foot();
          if (now === undefined || session.failure() !== undefined) return null;
          if (now === "question") {
            const questions = computed(() => view()?.questions ?? []);
            return (
              <View testID="question-dock" style={{ maxHeight: dockMax() }}>
                <Scroll keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled" class="shrink">
                  <View class="gap-2">
                    <Each of={questions()} key={(question) => question.id}>
                      {(question) => <QuestionCard session={session} drafts={connection.drafts} question={question} />}
                    </Each>
                  </View>
                </Scroll>
              </View>
            );
          }
          return (
            <View>
              <TaskActions controls={controls} session={session} />
              {() => {
                const refusal = session.refusal();
                return refusal === undefined ? null : (
                  <Text testID="send-refusal" role="alert" class="mb-2 px-3 text-sm leading-5 text-err">
                    {refusal}
                  </Text>
                );
              }}
              {() =>
                isBot() ? (
                  <>
                    <WaitingStrip session={session} />
                    <BotMessageField session={session} onInput={(el) => (botInput = el)} name={() => rowContext()?.botName} composing={composing} onComposition={(state) => composing.set(state)} onNewTopic={add} onReflect={() => void session.reflect()} cards={cards} />
                  </>
                ) : (
                  <View class={fieldShown(content()) ? "" : "hidden"}>
                    <MessageField
                      agent={() => view()?.agent}
                      draft={draft}
                      onChange={(value) => draft.set(value)}
                      onComposition={(state) => composing.set(state)}
                      onSend={() => void send()}
                      quiet={() => controls.hasPrimary()}
                      session={session}
                      cards={cards}
                      composing={composing}
                    />
                  </View>
                )
              }
            </View>
          );
        }}
      </View>
      </View>
    </View>
  );
}

export function TaskPage(props: {
  readonly connection: Connection;
  readonly opened: Opened;
  readonly onBack: () => void;
  readonly onOpen: (opened: Opened) => void;
  /** Opens a page above this one (see TaskBody). */
  readonly onOpenAbove?: (opened: Opened) => void;
  /** When the stream's events are shown: the next display frame, unless a test brings its own. */
  readonly schedule?: Schedule;
  /** The bot's chat stands where its page would, which the server cannot give: its "⋯" makes a topic. */
  readonly newTopic?: boolean;
  /** Whether no page is open over this one. */
  readonly active?: (() => boolean) | undefined;
}) {
  // The page is made again when the server changes (a new client): what an older one still reads is dropped.
  return (
    <>
      {() => {
        const client = props.connection.client();
        if (client === undefined) return <View testID="task-page" class="flex-1 bg-sheet" />;
        return untracked(() => {
          const session = new ChatSession(client, props.opened.chat, {
            ...(props.schedule === undefined ? {} : { schedule: props.schedule }),
            onQuestionEnd: (question) => props.connection.drafts.drop(props.opened.chat, question),
          });
          cleanup(() => session.dispose());
          cleanup(props.connection.changes.subscribe((change) => session.changed(change)));
          return <TaskBody connection={props.connection} opened={props.opened} session={session} onBack={props.onBack} onOpen={props.onOpen} onOpenAbove={props.onOpenAbove} newTopic={props.newTopic} active={props.active} />;
        });
      }}
    </>
  );
}
