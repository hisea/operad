// The fixed pages (ADR 0002 D10) in the settled design (desktop/design): the
// Inbox (a list and the one sheet), Tasks (a table grouped by state), a
// project's or a bot's page (its tasks and the sheet), with a task's actions
// where its state allows them (D2). Every request is the generated client's.
// The one chat page is ./chat.tsx (task 261217-5fb8, restyled in its own
// task); the exports at the end keep the names it imports.
import { Scroll, signal, Text, token, View, windowSize } from "nsh";
import { Input } from "nsh/base";
import type { JSX } from "nsh/types";
import type { Done, Inbox, InboxItem, OperadClient, Question, TaskState, TaskSummary } from "../src/api/operad-api";
import { OperadApiError } from "../src/api/operad-api";
import { messageOf } from "../src/logic/host";
import { httpsLink } from "../src/logic/links";
import { ago, groupByState } from "../src/logic/steps";
import { answerFor, confirmationFor, taskActions, taskNote, type TaskAction } from "../src/logic/tasks";
import { STATE_WORDS, WORDS } from "../src/logic/words";
import { Button as UiButton, Column, Icon, Notice, Problem, QuestionText, Row, Sheet, Steps, Tabs, Title, Toolbar, Weak, type ButtonKind } from "./ui";

export type Route =
  | { readonly page: "inbox" }
  | { readonly page: "projects" }
  | { readonly page: "bots" }
  | { readonly page: "project"; readonly project: string; readonly name: string; readonly chat: string }
  | { readonly page: "bot"; readonly bot: string; readonly name: string; readonly chat: string }
  | { readonly page: "tasks"; readonly project?: string; readonly bot?: string }
  | { readonly page: "chat"; readonly chat: string }
  | { readonly page: "terminal" }
  | { readonly page: "server" };

export interface PageProps {
  readonly client: OperadClient;
  readonly go: (route: Route) => void;
}

/** Below this width the list goes away and a back button leads to it (the Narrow board). */
export const NARROW_WIDTH = 900;
export const isNarrow = (): boolean => windowSize().width < NARROW_WIDTH;

type Loaded<T> =
  | { readonly state: "loading" }
  | { readonly state: "loaded"; readonly value: T }
  | { readonly state: "failed"; readonly message: string };

/** Reads once, and again on `reload`. */
function load<T>(read: () => Promise<T>) {
  const loaded = signal<Loaded<T>>({ state: "loading" });
  const reload = (): void => {
    void read().then(
      (value) => loaded.set({ state: "loaded", value }),
      (error: unknown) => loaded.set({ state: "failed", message: messageOf(error) }),
    );
  };
  reload();
  return { loaded, reload, set: (value: T) => loaded.set({ state: "loaded", value }) };
}

function Rows<T>(props: { readonly loaded: () => Loaded<T>; readonly rows: (value: T) => readonly unknown[]; readonly children: (value: T) => JSX.Element }) {
  return (
    <View class="gap-0.5">
      {() => {
        const loaded = props.loaded();
        if (loaded.state === "loading") return <View class="px-3.5 pt-2"><Weak text="…" /></View>;
        if (loaded.state === "failed") return <View class="px-3.5 pt-2"><Problem text={loaded.message} /></View>;
        if (props.rows(loaded.value).length === 0) return <View class="px-3.5 pt-2 pb-0.5"><Weak text={WORDS.empty} /></View>;
        return props.children(loaded.value);
      }}
    </View>
  );
}

/** The list column on the ground: its heading, then its rows. */
function ListColumn(props: { readonly heading: string; readonly children?: JSX.Element; readonly testID?: string }) {
  return (
    <View testID={props.testID ?? "list"} class={`min-h-0 gap-0.5 pr-2.5 pl-1.5 ${isNarrow() ? "flex-1" : "w-(--size-list-column) shrink-0"}`}>
      <View class="h-[52px] shrink-0 justify-center px-3.5">
        <Text role="header" class="text-[15px] leading-5 font-semibold text-ink">
          {props.heading}
        </Text>
      </View>
      <Scroll testID={`${props.testID ?? "list"}-scroll`} class="flex-1 min-h-0" contentClass="w-full pb-3">
        {props.children}
      </Scroll>
    </View>
  );
}

/**
 * The list and the sheet side by side; in a narrow window one of them, the
 * sheet once something is open, with a back button to the list.
 */
function ListAndSheet(props: { readonly list: () => JSX.Element; readonly sheet: (backButton: JSX.Element | null) => JSX.Element; readonly open: () => boolean; readonly onBack: () => void }) {
  return (
    <View class="flex-1 flex-row">
      {() => {
        if (!isNarrow()) {
          return (
            <View class="flex-1 flex-row">
              {props.list()}
              {props.sheet(null)}
            </View>
          );
        }
        if (!props.open()) return props.list();
        return props.sheet(
          <View role="button" testID="back" accessibilityLabel={WORDS.back} onPress={props.onBack} class="size-(--size-control) items-center justify-center rounded-(--radius-8) hover:bg-hov">
            <Icon name="left" color={token("weak")} />
          </View>,
        );
      }}
    </View>
  );
}

const ACTION_WORDS: Readonly<Record<TaskAction, string>> = {
  done: WORDS.done,
  runChecksAgain: WORDS.runChecksAgain,
  moveToFront: WORDS.moveToFront,
  close: WORDS.close,
};

/** Done is the view's one solid button; Close has no fill. */
const ACTION_KIND: Readonly<Record<TaskAction, ButtonKind>> = { done: "pri", runChecksAgain: "fill", moveToFront: "fill", close: "gho" };

/** The task's actions and what came of them: a refusal, and Done's confirmation when the server's line allows one. */
function useTaskActions(task: TaskSummary, client: OperadClient, onChange: (task: TaskSummary) => void) {
  const refusal = signal<string | undefined>(undefined);
  const confirm = signal<Done | undefined>(undefined);
  const act = async (call: () => Promise<TaskSummary>, sent?: Done): Promise<void> => {
    refusal.set(undefined);
    confirm.set(undefined);
    try {
      onChange(await call());
    } catch (error) {
      const message = messageOf(error);
      refusal.set(message);
      if (sent !== undefined && error instanceof OperadApiError) confirm.set(confirmationFor(message, sent));
    }
  };
  const done = (body: Done): void => void act(() => client.doneTask(task.id, body), body);
  const run = (action: TaskAction): void => {
    if (action === "done") done({});
    else if (action === "runChecksAgain") void act(() => client.runChecksAgain(task.id));
    else if (action === "moveToFront") void act(() => client.moveTaskToFront(task.id));
    else void act(() => client.closeTask(task.id));
  };
  // Buttons right to left as the boards have them: Close, then the others, Done last.
  const order: readonly TaskAction[] = ["close", "moveToFront", "runChecksAgain", "done"];
  const buttons = (sm: boolean): JSX.Element => (
    <View class="flex-row items-center gap-1">
      {order
        .filter((action) => taskActions(task.state, task.step).includes(action))
        .map((action) => (
          <UiButton label={ACTION_WORDS[action]} testID={`${action}:${task.id}`} kind={ACTION_KIND[action]} sm={sm} onPress={() => run(action)} />
        ))}
    </View>
  );
  const outcome = (): JSX.Element => (
    <View>
      {() => {
        const line = refusal();
        if (line === undefined) return null;
        const body = confirm();
        if (body === undefined) return <Problem text={line} />;
        return (
          <Notice text={line} risk>
            <UiButton label={WORDS.cancel} kind="gho" testID={`cancel:${task.id}`} onPress={() => refusal.set(undefined)} />
            <UiButton label={WORDS.confirmDone} kind="dng" testID={`confirm:${task.id}`} onPress={() => done(body)} />
          </Notice>
        );
      }}
    </View>
  );
  return { buttons, outcome };
}

/** The state in words beside the bars, the reason or step, and the id in mono. */
function StateLine(props: { readonly task: TaskSummary }) {
  const note = taskNote(props.task);
  return (
    <View class="flex-row flex-wrap items-center gap-2.5">
      <Steps task={props.task} />
      <Text class="text-[13px] text-mid">{note === undefined ? STATE_WORDS[props.task.state] : `${STATE_WORDS[props.task.state]}, ${note}`}</Text>
      <Text class="font-mono text-xs text-weak">{props.task.id}</Text>
    </View>
  );
}

/** A question an agent asks, answered in place: Yes and No, one option per choice, or text. */
export function QuestionCard(props: { readonly chat: string; readonly question: Question; readonly client: OperadClient; readonly onAnswered: (shown: string) => void }) {
  const { question } = props;
  const text = signal("");
  const picked = signal<readonly string[]>([]);
  const refusal = signal<string | undefined>(undefined);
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
    <View class="gap-3">
      <QuestionText text={question.text} />
      {yesNo ? (
        <View class="flex-row gap-1">
          <UiButton label={WORDS.no} testID={`no:${question.id}`} onPress={() => void send({ allow: false })} />
          <UiButton label={WORDS.yes} testID={`yes:${question.id}`} kind="pri" onPress={() => void send({ allow: true })} />
        </View>
      ) : null}
      <View class="gap-0.5">
        {choices.map((choice, index) => {
          const on = (): boolean => picked().includes(choice.label);
          return (
            <View
              role={question.multiple === true ? "checkbox" : "button"}
              accessibilityState={{ checked: on() }}
              onPress={() => {
                if (question.multiple === true) picked.update((now) => (on() ? now.filter((label) => label !== choice.label) : [...now, choice.label]));
                else void send({ choice: choice.label, text: text() });
              }}
              class={`flex-row items-center gap-3.5 rounded-(--radius-10) px-4 py-[11px] ${on() ? "bg-tint" : "hover:bg-hov"}`}
            >
              <Text class={`w-3.5 text-[13px] font-semibold ${on() ? "text-now" : "text-weak"}`}>{String(index + 1)}</Text>
              <View class="flex-1">
                <Text class="text-sm leading-5 font-medium text-ink">{choice.label}</Text>
                {choice.description === undefined ? null : <Text class="text-[13px] leading-[18px] text-mid">{choice.description}</Text>}
              </View>
            </View>
          );
        })}
      </View>
      {question.freeText === true ? (
        <View class="rounded-(--radius-14) bg-fill pt-[13px] pr-2 pb-2 pl-4">
          <Input testID={`answer:${question.id}`} placeholder={WORDS.answer} value={text()} onChange={({ value }) => text.set(value)} class="text-[15px] leading-5 text-ink placeholder:text-weak" />
        </View>
      ) : null}
      {question.multiple === true || (question.freeText === true && choices.length === 0) ? (
        <View class="flex-row">
          <UiButton label={WORDS.answer} kind="pri" onPress={() => void send({ choices: picked(), text: text() })} />
        </View>
      ) : null}
      {() => {
        const line = refusal();
        return line === undefined ? null : <Problem text={line} />;
      }}
    </View>
  );
}

function itemKey(item: InboxItem): string {
  if (item.kind === "task") return `task:${item.task.id}`;
  if (item.kind === "login") return `login:${item.url}`;
  return `question:${item.chat}:${item.question.id}`;
}

function itemTitle(item: InboxItem): string {
  if (item.kind === "login") return item.prompt;
  if (item.kind === "task") return item.task.title ?? item.task.id;
  return item.task?.title ?? item.task?.id ?? WORDS.chat;
}

function itemLine(item: InboxItem): string | undefined {
  if (item.kind === "login") return undefined;
  if (item.kind === "task") return taskNote(item.task);
  return item.question.text;
}

/** The inbox: what waits for the person in the list, the chosen one on the sheet; when nothing waits, the working tasks. */
export function InboxPage(props: PageProps & { readonly onRead: (inbox: Inbox) => void; readonly openLogin: () => void }) {
  const chosen = signal<string | undefined>(undefined);
  const opened = signal(false);
  const { loaded, set } = load(async () => {
    const inbox = await props.client.readInbox();
    props.onRead(inbox);
    return inbox;
  });
  const working = load(() => props.client.listTasks({ state: "working" }));
  const items = (): readonly InboxItem[] => {
    const now = loaded();
    return now.state === "loaded" ? now.value.items : [];
  };
  const shown = (): InboxItem | undefined => items().find((item) => itemKey(item) === chosen()) ?? items()[0];
  const without = (key: string): void => {
    const left = items().filter((item) => itemKey(item) !== key);
    set({ items: left });
    props.onRead({ items: left });
  };
  const replace = (key: string, task: TaskSummary): void => set({ items: items().map((item) => (itemKey(item) === key ? { kind: "task", task } : item)) });
  const pick = (key: string): void => {
    chosen.set(key);
    opened.set(true);
  };

  const list = (): JSX.Element => (
    <ListColumn heading={WORDS.inbox}>
      <Rows loaded={loaded} rows={() => [0]}>
        {({ items: all }) => (
          <View class="gap-0.5">
            {all.map((item) => (
              <Row
                testID={`row:${itemKey(item)}`}
                title={itemTitle(item)}
                {...(item.kind === "login" ? {} : { time: ago(Date.now(), (item.kind === "task" ? item.task : item.task)?.updatedAt ?? Date.now()) })}
                {...(itemLine(item) === undefined ? {} : { line: itemLine(item) ?? "" })}
                on={!isNarrow() && shown() !== undefined && itemKey(shown() ?? item) === itemKey(item)}
                onPress={() => pick(itemKey(item))}
              />
            ))}
            {all.length > 0 ? null : (
              <View testID="inbox-empty">
                <View class="px-3.5 pt-2 pb-0.5">
                  <Weak text={WORDS.empty} />
                </View>
                <Rows loaded={working.loaded} rows={(list) => list.tasks}>
                  {({ tasks }) => (
                    <View class="gap-0.5">
                      <View class="px-3.5 pt-5 pb-1.5">
                        <Text class="text-xs text-weak">{STATE_WORDS.working}</Text>
                      </View>
                      {tasks.map((task) => (
                        <Row
                          testID={`row:working:${task.id}`}
                          title={task.title ?? task.id}
                          time={ago(Date.now(), task.updatedAt)}
                          foot={<Steps task={task} />}
                          on={false}
                          onPress={() => props.go({ page: "chat", chat: task.chat })}
                        />
                      ))}
                    </View>
                  )}
                </Rows>
              </View>
            )}
          </View>
        )}
      </Rows>
    </ListColumn>
  );

  const sheet = (backButton: JSX.Element | null): JSX.Element => (
    <Sheet>
      {() => {
        const item = shown();
        if (item === undefined) return <Toolbar>{backButton}</Toolbar>;
        const key = itemKey(item);
        if (item.kind === "login") {
          return (
            <View class="flex-1 min-h-0">
              <Toolbar>{backButton}</Toolbar>
              <Scroll testID="sheet-scroll" class="flex-1 min-h-0" contentClass="w-full">
                <Column>
                  <View class="gap-4">
                    <Title text={item.prompt} />
                    {httpsLink(item.url) === undefined ? null : (
                      <View class="flex-row">
                        <UiButton label={WORDS.openLink} kind="pri" onPress={props.openLogin} />
                      </View>
                    )}
                  </View>
                </Column>
              </Scroll>
            </View>
          );
        }
        const task = item.task;
        const actions = task === undefined ? undefined : useTaskActions(task, props.client, (changed) => (changed.state === "pending" ? replace(key, changed) : without(key)));
        return (
          <View class="flex-1 min-h-0">
            <Toolbar actions={actions?.buttons(false)}>
              {backButton}
              {task === undefined ? null : <Text class="text-[13px] text-weak">{task.owner.id}</Text>}
            </Toolbar>
            <Scroll testID="sheet-scroll" class="flex-1 min-h-0" contentClass="w-full">
              <Column>
                <View class="gap-[26px]">
                  <View class="gap-2.5">
                    <View role="link" onPress={() => props.go({ page: "chat", chat: item.kind === "question" ? item.chat : (task?.chat ?? "") })}>
                      <Title text={itemTitle(item)} />
                    </View>
                    {task === undefined ? null : <StateLine task={task} />}
                  </View>
                  {actions?.outcome()}
                  {item.kind === "question" ? <QuestionCard chat={item.chat} question={item.question} client={props.client} onAnswered={() => without(key)} /> : null}
                </View>
              </Column>
            </Scroll>
          </View>
        );
      }}
    </Sheet>
  );

  return <ListAndSheet list={list} sheet={sheet} open={opened} onBack={() => opened.set(false)} />;
}

/** One task's row in the table: title and reason, the bars, the id, the agent and model, its actions. */
function TableRow(props: { readonly task: TaskSummary; readonly client: OperadClient; readonly go: (route: Route) => void; readonly onChange: (task: TaskSummary) => void }) {
  const { task } = props;
  const actions = useTaskActions(task, props.client, props.onChange);
  const note = taskNote(task);
  return (
    <View testID={`task:${task.id}`} class="border-b border-edge">
      <View class="min-h-(--size-table-row) flex-row items-center gap-4">
        <View role="link" class="min-w-0 flex-1" onPress={() => props.go({ page: "chat", chat: task.chat })}>
          <Text class="text-sm font-medium text-ink line-clamp-1">
            {task.title ?? task.id}
          </Text>
          {note === undefined ? null : (
            <Text class="text-xs text-weak line-clamp-1">
              {note}
            </Text>
          )}
        </View>
        <Steps task={task} />
        <Text class="w-[92px] font-mono text-xs text-weak">{task.id}</Text>
        <Text class="w-[110px] text-xs text-weak line-clamp-1">
          {task.model === undefined ? task.queue : `${task.queue}, ${task.model}`}
        </Text>
        <View class="w-[220px] flex-row justify-end">{actions.buttons(true)}</View>
      </View>
      <View class="pb-2">{actions.outcome()}</View>
    </View>
  );
}

const FILTERS: readonly (TaskState | "all")[] = ["all", "pending", "working", "queued", "done", "closed"];

/** Tasks, of every project and bot or of one: a table grouped by state on the sheet. */
export function TasksPage(props: PageProps & { readonly project?: string; readonly bot?: string }) {
  const filter = signal<TaskState | "all">("all");
  const query = (): { project?: string; bot?: string; state?: TaskState } => {
    const state = filter();
    return {
      ...(props.project === undefined ? {} : { project: props.project }),
      ...(props.bot === undefined ? {} : { bot: props.bot }),
      ...(state === "all" ? {} : { state }),
    };
  };
  const { loaded, reload, set } = load(() => props.client.listTasks(query()));
  const owner = props.project ?? props.bot;
  return (
    <Sheet>
      <Toolbar>
        <Text role="header" class="text-[15px] font-semibold text-ink">
          {owner === undefined ? WORDS.tasks : `${WORDS.tasks} · ${owner}`}
        </Text>
        <View class="w-3" />
        <Tabs
          options={FILTERS}
          chosen={filter}
          label={(state) => (state === "all" ? WORDS.allTasks : STATE_WORDS[state])}
          testID={(state) => `filter:${state}`}
          onChoose={(state) => {
            filter.set(state);
            reload();
          }}
        />
      </Toolbar>
      <Scroll testID="tasks-scroll" class="flex-1 min-h-0" contentClass="w-full">
        <Column wide>
          <Rows loaded={loaded} rows={(list) => list.tasks}>
            {({ tasks }) => (
              <View>
                {groupByState(tasks).map((group) => (
                  <View testID={`group:${group.state}`}>
                    <View class="flex-row items-center gap-2 pt-[22px] pb-1.5">
                      <Text class="text-xs font-medium text-ink">{STATE_WORDS[group.state]}</Text>
                      <Text class="text-xs tabular-nums text-weak">{String(group.tasks.length)}</Text>
                    </View>
                    {group.tasks.map((task) => (
                      <TableRow task={task} client={props.client} go={props.go} onChange={(changed) => set({ tasks: tasks.map((entry) => (entry.id === changed.id ? changed : entry)) })} />
                    ))}
                  </View>
                ))}
              </View>
            )}
          </Rows>
        </Column>
      </Scroll>
    </Sheet>
  );
}

/** A project's or a bot's page: its tasks in the list, its chat on the sheet (a placeholder until the chat page). */
export function OwnerPage(props: PageProps & { readonly kind: "project" | "bot"; readonly id: string; readonly name: string; readonly chat: string }) {
  const opened = signal(false);
  const { loaded } = load(() => props.client.listTasks(props.kind === "project" ? { project: props.id } : { bot: props.id }));
  const list = (): JSX.Element => (
    <ListColumn heading={props.name}>
      <Rows loaded={loaded} rows={(list) => list.tasks}>
        {({ tasks }) => (
          <View class="gap-0.5">
            {groupByState(tasks)
              .flatMap((group) => group.tasks)
              .map((task) => (
                <Row
                  testID={`row:${task.id}`}
                  title={task.title ?? task.id}
                  time={ago(Date.now(), task.updatedAt)}
                  {...(taskNote(task) === undefined ? {} : { line: taskNote(task) ?? "" })}
                  foot={<Steps task={task} />}
                  on={false}
                  onPress={() => props.go({ page: "chat", chat: task.chat })}
                />
              ))}
          </View>
        )}
      </Rows>
    </ListColumn>
  );
  const sheet = (backButton: JSX.Element | null): JSX.Element => (
    <Sheet>
      <Toolbar
        actions={
          <View class="flex-row gap-1">
            <UiButton label={WORDS.tasks} testID={`tasks:${props.id}`} kind="gho" onPress={() => props.go({ page: "tasks", ...(props.kind === "project" ? { project: props.id } : { bot: props.id }) })} />
            <UiButton label={WORDS.chat} testID={`chat:${props.id}`} onPress={() => props.go({ page: "chat", chat: props.chat })} />
          </View>
        }
      >
        {backButton}
        <Text class="text-[13px] text-weak">{props.name}</Text>
      </Toolbar>
    </Sheet>
  );
  return <ListAndSheet list={list} sheet={sheet} open={opened} onBack={() => opened.set(false)} />;
}

/** The names the chat page (./chat.tsx) imports, in the design's components; it is restyled in its own task. */
export function Button(props: { readonly label: string; readonly onPress: () => void; readonly testID?: string; readonly quiet?: boolean }) {
  return <UiButton label={props.label} onPress={props.onPress} kind={props.quiet === true ? "fill" : "pri"} {...(props.testID === undefined ? {} : { testID: props.testID })} />;
}
export const Muted = Weak;
export const Refusal = Problem;
export { Title };

/** A task's actions and what came of them, as one block (the chat page's). */
export function TaskActions(props: { readonly task: TaskSummary; readonly client: OperadClient; readonly onChange: (task: TaskSummary) => void }) {
  const actions = useTaskActions(props.task, props.client, props.onChange);
  return (
    <View class="gap-2">
      {actions.buttons(false)}
      {actions.outcome()}
    </View>
  );
}
