// The Tasks page alone, for `nsh test` (tasks.test.tsx), on a fake of the generated client that holds the owner's
// numbers: 443 done, 89 closed and 15 open tasks. The test's presses decide when an answer is let through
// (`ctl:hold`, `ctl:release`), change a task (`ctl:change`), tell the change stream (`ctl:emit`) and write down what
// the page made (`ctl:count`); each request is written in `calls`.
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { ChangeEvent, OperadClient, TaskList, TaskState, TaskSummary } from "../src/api/operad-api";
import { changes } from "./changes";
import { builds, TasksPage, type Route } from "./pages";

const make = (id: string, state: TaskState, updatedAt: number): TaskSummary => ({
  id,
  title: `task ${id}`,
  owner: { type: "project", id: "p1" },
  state,
  queue: "default",
  chat: `chat-${id}`,
  createdAt: 1,
  updatedAt,
});

const tasks: { -readonly [K in keyof TaskSummary]: TaskSummary[K] }[] = [
  ...Array.from({ length: 5 }, (_, i) => make(`p${String(i).padStart(3, "0")}`, "pending", 10_000 - i)),
  ...Array.from({ length: 5 }, (_, i) => make(`w${String(i).padStart(3, "0")}`, "working", 10_000 - i)),
  ...Array.from({ length: 5 }, (_, i) => make(`q${String(i).padStart(3, "0")}`, "queued", 10_000 - i)),
  ...Array.from({ length: 443 }, (_, i) => make(`d${String(i).padStart(3, "0")}`, "done", 5_000 - i)),
  ...Array.from({ length: 89 }, (_, i) => make(`c${String(i).padStart(3, "0")}`, "closed", 2_000 - i)),
];

/** The states each read asked for, in order. */
const log: string[] = [];
const counted = signal("rows 0 list 0");
const calls = signal("calls");
const went = signal<readonly string[]>([]);
/** Whether the page is open: `ctl:leave` goes away from it, as a task opened does, and `ctl:return` comes back. */
const present = signal(true);
let holding = false;
const held: (() => void)[] = [];

const listTasks = async (query?: { readonly state?: readonly TaskState[] }): Promise<TaskList> => {
  log.push(query?.state === undefined ? "all" : [query.state].flat().join("+"));
  const answer: TaskList = { tasks: tasks.filter((task) => query?.state === undefined || [query.state].flat().includes(task.state)).map((task) => ({ ...task })) };
  if (holding) await new Promise<void>((resolve) => held.push(resolve));
  return answer;
};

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

const changed: ChangeEvent = { type: "task", task: "d001", owner: { type: "project", id: "p1" } };

mount(() => (
  <Window id="main" title="tasks">
    {() => (
      <View class="flex-1 flex-col bg-ground">
        <View class="shrink-0 flex-row gap-2">
          {control("ctl:hold", "hold", () => void (holding = true))}
          {control("ctl:release", "release", () => {
            holding = false;
            for (const resolve of held.splice(0)) resolve();
          })}
          {control("ctl:change", "change", () => {
            const target = tasks.find((task) => task.id === "d001");
            if (target !== undefined) target.title = "d001 renamed";
          })}
          {control("ctl:emit", "emit", () => changes.emit({ reconnected: false, events: [changed] }))}
          {control("ctl:count", "count", () => {
            counted.set(`rows ${builds.rows} list ${builds.list} waits ${builds.waits}`);
            calls.set(`calls ${log.join(" ")}`);
          })}
          {control("ctl:zero", "zero", () => {
            builds.rows = 0;
            builds.list = 0;
            builds.waits = 0;
            log.length = 0;
            went.set([]);
          })}
          {control("ctl:leave", "leave", () => present.set(false))}
          {control("ctl:return", "return", () => present.set(true))}
        </View>
        <Text testID="counted">{() => counted()}</Text>
        <Text testID="calls">{() => calls()}</Text>
        <Text testID="went">{() => `went ${went().join(" ")}`}</Text>
        <View class="flex-1 min-h-0">
          {() => (present() ? <TasksPage client={client} go={(route: Route) => went.update((all) => [...all, route.page === "chat" ? route.chat : route.page])} /> : null)}
        </View>
      </View>
    )}
  </Window>
));
