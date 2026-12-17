// The fixed pages (ADR 0002 D10): inbox, projects, bots and tasks, with a
// task's actions where its state allows them (D2). Every request is the
// generated client's. The chat page is a later task: its route shows a
// placeholder.
import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { JSX } from "nsh/types";
import type { Done, Inbox, InboxItem, OperadClient, Question, TaskState, TaskSummary } from "../src/api/operad-api";
import { OperadApiError } from "../src/api/operad-api";
import { messageOf } from "../src/logic/host";
import { httpsLink } from "../src/logic/links";
import { answerFor, confirmationFor, taskActions, taskNote, type TaskAction } from "../src/logic/tasks";
import { STATE_WORDS, WORDS } from "../src/logic/words";

export type Route =
  | { readonly page: "inbox" }
  | { readonly page: "projects" }
  | { readonly page: "bots" }
  | { readonly page: "tasks"; readonly project?: string; readonly bot?: string }
  | { readonly page: "chat"; readonly chat: string }
  | { readonly page: "terminal" }
  | { readonly page: "server" };

export interface PageProps {
  readonly client: OperadClient;
  readonly go: (route: Route) => void;
}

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

export function Button(props: { readonly label: string; readonly onPress: () => void; readonly testID?: string; readonly quiet?: boolean }) {
  return (
    <View
      role="button"
      testID={props.testID}
      onPress={props.onPress}
      class={props.quiet === true ? "rounded-md border border-border px-3 py-1.5" : "rounded-md bg-primary px-3 py-1.5 active:bg-primary/90"}
    >
      <Text class={props.quiet === true ? "text-sm text-foreground" : "text-sm text-primary-foreground"}>{props.label}</Text>
    </View>
  );
}

export function Title(props: { readonly text: string }) {
  return <Text class="text-xl font-semibold text-foreground">{props.text}</Text>;
}

export function Muted(props: { readonly text: string }) {
  return <Text class="text-sm text-muted-foreground">{props.text}</Text>;
}

export function Refusal(props: { readonly text: string }) {
  return <Text role="alert" class="text-sm text-destructive">{props.text}</Text>;
}

/** The state, the title (which opens the task's chat) and the reason or step of a task. */
function TaskLine(props: { readonly task: TaskSummary; readonly go: (route: Route) => void }) {
  const note = taskNote(props.task);
  return (
    <View class="flex-row items-center gap-2">
      <Text class="text-xs text-muted-foreground">{STATE_WORDS[props.task.state]}</Text>
      <View role="link" onPress={() => props.go({ page: "chat", chat: props.task.chat })}>
        <Text class="text-sm text-foreground">{props.task.title ?? props.task.id}</Text>
      </View>
      {note === undefined ? null : <Muted text={note} />}
    </View>
  );
}

const ACTION_WORDS: Readonly<Record<TaskAction, string>> = {
  done: WORDS.done,
  runChecksAgain: WORDS.runChecksAgain,
  moveToFront: WORDS.moveToFront,
  close: WORDS.close,
};

/**
 * A task's actions where its state allows them. A Done the server refuses with
 * one of its two lines a person may confirm past (failed checks, a review's
 * major findings) shows the line and asks once more.
 */
function TaskActions(props: { readonly task: TaskSummary; readonly client: OperadClient; readonly onChange: (task: TaskSummary) => void }) {
  const { task, client } = props;
  const refusal = signal<string | undefined>(undefined);
  const confirm = signal<Done | undefined>(undefined);
  const act = async (call: () => Promise<TaskSummary>, sent?: Done): Promise<void> => {
    refusal.set(undefined);
    confirm.set(undefined);
    try {
      props.onChange(await call());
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
  return (
    <View class="gap-1">
      <View class="flex-row gap-2">
        {taskActions(task.state).map((action) => (
          <Button label={ACTION_WORDS[action]} testID={`${action}:${task.id}`} quiet={action === "close"} onPress={() => run(action)} />
        ))}
      </View>
      {() => {
        const line = refusal();
        if (line === undefined) return null;
        const body = confirm();
        return (
          <View class="gap-1">
            <Refusal text={line} />
            {body === undefined ? null : <Button label={WORDS.confirmDone} testID={`confirm:${task.id}`} onPress={() => done(body)} />}
          </View>
        );
      }}
    </View>
  );
}

/** A question an agent asks, answered in place: Yes and No, one row per choice, or text. */
function QuestionCard(props: {
  readonly chat: string;
  readonly question: Question;
  readonly client: OperadClient;
  readonly onAnswered: () => void;
}) {
  const { question } = props;
  const text = signal("");
  const picked = signal<readonly string[]>([]);
  const refusal = signal<string | undefined>(undefined);
  const choices = question.choices ?? [];
  const send = async (given: Parameters<typeof answerFor>[1]): Promise<void> => {
    refusal.set(undefined);
    try {
      await props.client.answerQuestion(props.chat, question.id, answerFor(question, given).body);
      props.onAnswered();
    } catch (error) {
      refusal.set(messageOf(error));
    }
  };
  const yesNo = choices.length === 0 && question.freeText !== true;
  return (
    <View class="gap-2">
      <Text class="text-sm text-foreground">{question.text}</Text>
      {yesNo ? (
        <View class="flex-row gap-2">
          <Button label={WORDS.yes} testID={`yes:${question.id}`} onPress={() => void send({ allow: true })} />
          <Button label={WORDS.no} testID={`no:${question.id}`} quiet onPress={() => void send({ allow: false })} />
        </View>
      ) : null}
      {choices.map((choice) =>
        question.multiple === true ? (
          <View
            role="checkbox"
            onPress={() =>
              picked.update((now) => (now.includes(choice.label) ? now.filter((label) => label !== choice.label) : [...now, choice.label]))
            }
          >
            <Text class="text-sm text-foreground">{() => `${picked().includes(choice.label) ? "☑" : "☐"} ${choice.label}`}</Text>
          </View>
        ) : (
          <Button label={choice.label} quiet onPress={() => void send({ choice: choice.label, text: text() })} />
        ),
      )}
      {question.freeText === true ? (
        <Input
          testID={`answer:${question.id}`}
          placeholder={WORDS.answer}
          value={text()}
          onChange={({ value }) => text.set(value)}
          class="rounded-md border border-border px-2 py-1 text-sm text-foreground"
        />
      ) : null}
      {question.multiple === true || (question.freeText === true && choices.length === 0) ? (
        <Button label={WORDS.answer} onPress={() => void send({ choices: picked(), text: text() })} />
      ) : null}
      {() => {
        const line = refusal();
        return line === undefined ? null : <Refusal text={line} />;
      }}
    </View>
  );
}

function itemKey(item: InboxItem): string {
  if (item.kind === "task") return `task:${item.task.id}`;
  if (item.kind === "login") return `login:${item.url}`;
  return `question:${item.chat}:${item.question.id}`;
}

function Rows<T>(props: { readonly loaded: () => Loaded<T>; readonly rows: (value: T) => readonly unknown[]; readonly children: (value: T) => JSX.Element }) {
  return (
    <View class="gap-3">
      {() => {
        const loaded = props.loaded();
        if (loaded.state === "loading") return <Muted text="…" />;
        if (loaded.state === "failed") return <Refusal text={loaded.message} />;
        if (props.rows(loaded.value).length === 0) return <Muted text={WORDS.empty} />;
        return props.children(loaded.value);
      }}
    </View>
  );
}

/** The inbox: pending tasks, the questions agents ask, and the server's login link. */
export function InboxPage(props: PageProps & { readonly onRead: (inbox: Inbox) => void; readonly openLogin: () => void }) {
  const { loaded, set } = load(async () => {
    const inbox = await props.client.readInbox();
    props.onRead(inbox);
    return inbox;
  });
  const without = (items: readonly InboxItem[], key: string): void => {
    const left = items.filter((item) => itemKey(item) !== key);
    set({ items: left });
    props.onRead({ items: left });
  };
  return (
    <View class="gap-3">
      <Title text={WORDS.inbox} />
      <Rows loaded={loaded} rows={(inbox) => inbox.items}>
        {({ items }) =>
          items.map((item) => (
            <View class="gap-2 border-b border-border pb-3">
              {item.kind === "login" ? (
                <View class="gap-2">
                  <Text class="text-sm text-foreground">{item.prompt}</Text>
                  {httpsLink(item.url) === undefined ? null : <Button label={WORDS.openLink} onPress={props.openLogin} />}
                </View>
              ) : item.kind === "task" ? (
                <View class="gap-2">
                  <TaskLine task={item.task} go={props.go} />
                  <TaskActions
                    task={item.task}
                    client={props.client}
                    onChange={(task) => {
                      if (task.state === "pending") set({ items: items.map((entry) => (itemKey(entry) === itemKey(item) ? { kind: "task", task } : entry)) });
                      else without(items, itemKey(item));
                    }}
                  />
                </View>
              ) : (
                <View class="gap-2">
                  {item.task === undefined ? (
                    <View role="link" onPress={() => props.go({ page: "chat", chat: item.chat })}>
                      <Text class="text-sm text-primary">{WORDS.chat}</Text>
                    </View>
                  ) : (
                    <TaskLine task={item.task} go={props.go} />
                  )}
                  <QuestionCard chat={item.chat} question={item.question} client={props.client} onAnswered={() => without(items, itemKey(item))} />
                </View>
              )}
            </View>
          ))
        }
      </Rows>
    </View>
  );
}

/** The projects; each opens its chat or its tasks. */
export function ProjectsPage(props: PageProps) {
  const { loaded } = load(() => props.client.listProjects());
  return (
    <View class="gap-3">
      <Title text={WORDS.projects} />
      <Rows loaded={loaded} rows={(list) => list.projects}>
        {({ projects }) =>
          projects.map((project) => (
            <View class="gap-1 border-b border-border pb-3">
              <Text class="text-sm font-medium text-foreground">{project.name ?? project.id}</Text>
              <Muted text={`${WORDS.queue}: ${project.defaultQueue}`} />
              <View class="flex-row gap-2">
                <Button label={WORDS.chat} testID={`chat:${project.id}`} quiet onPress={() => props.go({ page: "chat", chat: project.chat })} />
                <Button label={WORDS.tasks} testID={`tasks:${project.id}`} quiet onPress={() => props.go({ page: "tasks", project: project.id })} />
              </View>
            </View>
          ))
        }
      </Rows>
    </View>
  );
}

/** The bots; each opens its chat or its tasks. */
export function BotsPage(props: PageProps) {
  const { loaded } = load(() => props.client.listBots());
  return (
    <View class="gap-3">
      <Title text={WORDS.bots} />
      <Rows loaded={loaded} rows={(list) => list.bots}>
        {({ bots }) =>
          bots.map((bot) => (
            <View class="gap-1 border-b border-border pb-3">
              <Text class="text-sm font-medium text-foreground">{bot.name}</Text>
              <Muted text={bot.model === undefined ? bot.agent : `${bot.agent} · ${bot.model}`} />
              <View class="flex-row gap-2">
                <Button label={WORDS.chat} testID={`chat:${bot.id}`} quiet onPress={() => props.go({ page: "chat", chat: bot.chat })} />
                <Button label={WORDS.tasks} testID={`tasks:${bot.id}`} quiet onPress={() => props.go({ page: "tasks", bot: bot.id })} />
              </View>
            </View>
          ))
        }
      </Rows>
    </View>
  );
}

const FILTERS: readonly (TaskState | "all")[] = ["all", "pending", "working", "queued", "done", "closed"];

/** Tasks, of every project and bot or of one, with their state, reason or step, and actions. */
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
    <View class="gap-3">
      <Title text={owner === undefined ? WORDS.tasks : `${WORDS.tasks} · ${owner}`} />
      <View role="tablist" class="flex-row gap-2">
        {FILTERS.map((state) => (
          <View
            role="tab"
            testID={`filter:${state}`}
            onPress={() => {
              filter.set(state);
              reload();
            }}
            class="rounded-md px-2 py-1"
          >
            <Text class="text-sm text-foreground">{state === "all" ? WORDS.allTasks : STATE_WORDS[state]}</Text>
          </View>
        ))}
      </View>
      <Rows loaded={loaded} rows={(list) => list.tasks}>
        {({ tasks }) =>
          [...tasks].reverse().map((task) => (
            <View class="gap-1 border-b border-border pb-3">
              <TaskLine task={task} go={props.go} />
              <Muted text={task.model === undefined ? `${WORDS.queue}: ${task.queue}` : `${WORDS.queue}: ${task.queue} · ${WORDS.model}: ${task.model}`} />
              <TaskActions
                task={task}
                client={props.client}
                onChange={(changed) => set({ tasks: tasks.map((entry) => (entry.id === changed.id ? changed : entry)) })}
              />
            </View>
          ))
        }
      </Rows>
    </View>
  );
}

/** Where a page links to a chat: the chat page is a later task. */
export function ChatPlaceholder() {
  return (
    <View class="gap-3">
      <Title text={WORDS.chat} />
    </View>
  );
}

