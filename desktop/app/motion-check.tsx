// The Tasks page alone, for `nsh test` (motion.test.tsx), on a fake of the generated client: a chain at the top, 200 queued
// tasks under it, one done and one closed. The test's presses write down what the page made (`ctl:count`) and the movements it
// started (`ctl:moves`, app/motion.ts), and change the chain's title as an event of the change stream does (`ctl:rename`).
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { ChangeEvent, Inbox, OperadClient, TaskList, TaskState, TaskSummary } from "../src/api/operad-api";
import { changes } from "./changes";
import { started } from "./motion";
import { builds, TasksPage, type Route } from "./pages";

const make = (id: string, state: TaskState, updatedAt: number, extra: Partial<TaskSummary> = {}): TaskSummary => ({
  id,
  title: `task ${id}`,
  owner: { type: "project", id: "p1" },
  state,
  queue: "default",
  chat: `chat-${id}`,
  createdAt: 1,
  updatedAt,
  ...extra,
});

const chain: { -readonly [K in keyof TaskSummary]: TaskSummary[K] } = make("t1", "queued", 9_000, {
  title: "Four icons",
  progress: [
    { kind: "Image", doer: "agent", state: "passed", runs: 1, failures: 0, sentBack: 0 },
    { kind: "Test", doer: "exec", state: "later", runs: 0, failures: 0, sentBack: 0 },
  ],
});

const tasks: { -readonly [K in keyof TaskSummary]: TaskSummary[K] }[] = [
  chain,
  ...Array.from({ length: 200 }, (_, index) => make(`q${String(index).padStart(3, "0")}`, "queued", 5_000 - index)),
  make("d001", "done", 4_000),
  make("c001", "closed", 3_000),
];

const counted = signal("rows 0 list 0");
const moved = signal("moves");
const inbox = signal<Inbox>({ items: [] });

const listTasks = async (query?: { readonly state?: readonly TaskState[] }): Promise<TaskList> => ({
  tasks: tasks.filter((task) => query?.state === undefined || [query.state].flat().includes(task.state)).map((task) => ({ ...task })),
});

const client = new Proxy(
  {},
  {
    get: (_target, name) => {
      if (name === "listTasks") return listTasks;
      return async () => {
        throw new Error(`no ${String(name)} here`);
      };
    },
  },
) as OperadClient;

const control = (testID: string, label: string, onPress: () => void) => (
  <View testID={testID} onPress={onPress} focusable={false} class="h-6 px-2">
    <Text class="text-xs">{label}</Text>
  </View>
);

const changedChain: ChangeEvent = { type: "task", task: "t1", owner: { type: "project", id: "p1" } };

mount(() => (
  <Window id="main" title="motion">
    {() => (
      <View class="flex-1 flex-col bg-ground">
        <View class="shrink-0 flex-row flex-wrap gap-2">
          {control("ctl:count", "count", () => counted.set(`rows ${builds.rows} list ${builds.list}`))}
          {control("ctl:moves", "log", () => moved.set(`moves ${started.join(" ")}`))}
          {control("ctl:rename", "rename", () => {
            chain.title = "Four icons, renamed";
            changes.emit({ reconnected: false, events: [changedChain] });
          })}
        </View>
        <Text testID="counted">{() => counted()}</Text>
        <Text testID="moved">{() => moved()}</Text>
        <View class="flex-1 min-h-0">
          <TasksPage client={client} inbox={() => inbox()} go={(_route: Route) => undefined} />
        </View>
      </View>
    )}
  </Window>
));
