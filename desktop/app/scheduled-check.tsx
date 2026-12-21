// The Scheduled filter and the page of one scheduled task alone, for `nsh test` (scheduled.test.tsx), on a fake of the
// generated client. Two scheduled tasks: one that runs on weekdays and has 100 runs (a day apart, read 40 at a time), and
// a paused one with none. The test's presses make the server older than the list (`ctl:old`), change the tasks (`ctl:emit`),
// put the language in Chinese (`ctl:zh`), and show what was asked (`calls`) and where the page went (`went`).
import { colorScheme, effect, mount, setFontScale, setTheme, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { ChangeEvent, OperadClient, Scheduled, ScheduledRun, TaskSummary } from "../src/api/operad-api";
import { OperadApiError } from "../src/api/operad-api";
import { builtInThemes } from "../src/logic/builtin-themes";
import { applyFonts, fontTokens, scaleTokens, textScale, type Scale } from "../src/logic/fonts";
import { loadThemes, nshTokens, themeFor } from "../src/logic/theme";
import { setWordsLanguage } from "../src/logic/words";
import { changes } from "./changes";
import { ScheduledTaskPage } from "./scheduled";
import { TasksPage, type Route } from "./pages";

const tomorrowAtNine = (): number => {
  const day = new Date();
  day.setDate(day.getDate() + 1);
  day.setHours(9, 0, 0, 0);
  return day.getTime();
};

// A run a day, at noon UTC, the newest on 18 December 2026.
const RUNS: ScheduledRun[] = Array.from({ length: 100 }, (_, index) => {
  const startedAt = Date.UTC(2026, 11, 18 - index, 12, 0, 0);
  const id = `r${String(index).padStart(3, "0")}`;
  const ended = { startedAt, endedAt: startedAt + 125_000 };
  // The latest waits for the person with its checks failed; the fourth was closed after a failure; the fifth was closed by hand.
  if (index === 0) return { id, state: "pending", startedAt, failed: true, checksFailed: true };
  if (index === 3) return { id, state: "closed", failed: true, ...ended };
  if (index === 4) return { id, state: "closed", ...ended };
  return { id, state: "done", ...ended };
});

const packages: Scheduled = {
  id: "s-packages",
  title: "Check for outdated packages",
  owner: { type: "project", id: "p1" },
  start: { kind: "calendar", days: [1, 2, 3, 4, 5], time: "18:30", zone: "Europe/Paris" },
  paused: false,
  confirmed: true,
  model: "anthropic/sonnet",
  next: tomorrowAtNine(),
  runCount: RUNS.length,
  // Two of the latest five went wrong, and one run long before them: three in all.
  failedCount: 3,
  runs: RUNS.slice(0, 5),
};
const notes: Scheduled = {
  id: "s-notes",
  title: "Weekly notes",
  owner: { type: "bot", id: "helper" },
  start: { kind: "repeat", everyMs: 7_200_000 },
  paused: true,
  confirmed: true,
  runCount: 0,
  runs: [],
};
const early: Scheduled = {
  id: "s-early",
  title: "Early task",
  owner: { type: "project", id: "p1" },
  start: { kind: "calendar", days: [1], time: "07:00", zone: "Europe/Paris" },
  paused: false,
  confirmed: true,
  next: tomorrowAtNine(),
  runCount: 0,
  runs: [],
};
let scheduled: Scheduled[] = [early, packages, notes];
let old = false;
let refuseRun = false;
/** The tasks Run now opened. */
let opened: TaskSummary[] = [];

const running: TaskSummary = { id: "run-going", title: "Check for outdated packages", owner: { type: "project", id: "p1" }, state: "working", step: "work", queue: "default", chat: "run-going", createdAt: 5, updatedAt: 6 };
const template: TaskSummary = { id: "s-packages", title: "Check for outdated packages", owner: { type: "project", id: "p1" }, state: "queued", queue: "default", chat: "s-packages", createdAt: 1, updatedAt: 2 };

const log: string[] = [];
const calls = signal("calls");
const went = signal<readonly string[]>([]);
const mode = signal<"tasks" | "page">("tasks");
const generation = signal(0);

/** The interface scale a test gives in its storage (`scale`, in percent): the sizes the app multiplies by it and the text follow, as in the app. */
const scale = signal<Scale>(100);
void Storage.getItem("scale").then((stored) => {
  if (stored === "90") scale.set(90);
  if (stored === "125") scale.set(125);
});

const change = (id: string, update: Partial<Scheduled>): Scheduled => {
  const found = scheduled.find((item) => item.id === id);
  if (found === undefined) throw new Error(`no ${id}`);
  const next = { ...found, ...update };
  scheduled = scheduled.map((item) => (item.id === id ? next : item));
  return next;
};

const overrides: Record<string, unknown> = {
  listTasks: async (): Promise<{ tasks: TaskSummary[] }> => {
    log.push("listTasks");
    return { tasks: [template, running, ...opened] };
  },
  listScheduled: async () => {
    log.push("listScheduled");
    if (old) throw new OperadApiError(404, "not found");
    return { scheduled: scheduled.map((item) => ({ ...item })) };
  },
  listScheduledRuns: async (id: string, query?: { limit?: string; after?: string }) => {
    log.push(`runs ${query?.after ?? "first"}`);
    const all = id === packages.id ? RUNS : [];
    const limit = Number(query?.limit ?? 40);
    const from = query?.after === undefined ? 0 : all.findIndex((run) => run.id === query.after) + 1;
    const page = all.slice(from, from + limit);
    const last = page.at(-1);
    return { runs: page, ...(from + limit < all.length && last !== undefined ? { next: last.id } : {}) };
  },
  pauseTask: async (id: string) => {
    log.push(`pause ${id}`);
    return change(id, { paused: true, next: undefined });
  },
  resumeTask: async (id: string) => {
    log.push(`resume ${id}`);
    return change(id, { paused: false, next: tomorrowAtNine() });
  },
  runNowTask: async (id: string) => {
    log.push(`run-now ${id}`);
    if (refuseRun) throw new OperadApiError(409, "The last run is still working.");
    const run: ScheduledRun = { id: `run-of-${id}`, state: "working", startedAt: Date.UTC(2026, 11, 20, 12) };
    opened = [{ id: run.id, title: "Run now", owner: { type: "project", id: "p1" }, state: "working", step: "work", queue: "default", chat: run.id, createdAt: 7, updatedAt: 8 }, ...opened];
    const found = scheduled.find((item) => item.id === id);
    return change(id, { runCount: (found?.runCount ?? 0) + 1, runs: [run, ...(found?.runs ?? [])] });
  },
  closeTask: async (id: string) => {
    log.push(`close ${id}`);
    scheduled = scheduled.filter((item) => item.id !== id);
    return { ...template, id, state: "closed" };
  },
};

const client = new Proxy(
  {},
  {
    get: (_target, name) => {
      const answer = overrides[String(name)];
      if (typeof answer === "function") return answer;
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

const changed: ChangeEvent = { type: "task", task: "s-packages", owner: { type: "project", id: "p1" } };
const goes = (route: Route): void => {
  went.update((all) => [...all, route.page === "chat" ? `chat ${route.chat}` : route.page === "scheduled" ? `scheduled ${route.task}` : route.page]);
  if (route.page === "scheduled") mode.set("page");
  if (route.page === "tasks") mode.set("tasks");
};

mount(() => (
  <Window id="main" title="scheduled">
    {() => {
      effect(() => {
        const now = scale();
        if (now === 100) return;
        const theme = themeFor(colorScheme(), { light: "light", dark: "dark" }, loadThemes(builtInThemes(), new Map())).theme;
        setTheme({ cssVars: { theme: scaleTokens({ ...nshTokens(theme), ...fontTokens(applyFonts(theme, {})) }, now) } });
        setFontScale(textScale(now));
      });
      return (
      <View class="flex-1 flex-col bg-ground">
        <View class="shrink-0 flex-row flex-wrap gap-2">
          {control("ctl:old", "old", () => void (old = true))}
          {control("ctl:remount", "remount", () => generation.update((count) => count + 1))}
          {control("ctl:refuse", "refuse", () => void (refuseRun = true))}
          {control("ctl:ended", "ended", () => {
            const last = RUNS[0];
            if (last === undefined) return;
            const ended: ScheduledRun = { id: last.id, state: "done", startedAt: last.startedAt, endedAt: last.startedAt + 1_000 };
            change("s-packages", { runs: [ended, ...RUNS.slice(1, 5)] });
            changes.emit({ reconnected: false, events: [changed] });
          })}
          {control("ctl:zh", "zh", () => setWordsLanguage("zh-Hans"))}
          {control("ctl:emit", "emit", () => changes.emit({ reconnected: false, events: [changed] }))}
          {control("ctl:another-run", "another run", () => {
            const run: ScheduledRun = { id: "r-new", state: "working", startedAt: Date.UTC(2026, 11, 19, 12) };
            change("s-packages", { runCount: 101, runs: [run, ...RUNS.slice(0, 4)] });
            RUNS.unshift(run);
            changes.emit({ reconnected: false, events: [changed] });
          })}
          {control("ctl:count", "count", () => calls.set(`calls ${log.join(" | ")}`))}
          {control("ctl:zero", "zero", () => {
            log.length = 0;
            went.set([]);
          })}
        </View>
        <Text testID="calls">{() => calls()}</Text>
        <Text testID="went">{() => `went ${went().join(" ")}`}</Text>
        <View class="flex-1 min-h-0 flex-row">
          {/* The room the sidebar takes in the app: the page's width is the window's less this. */}
          <View class="w-[196px] shrink-0" />
          <View class="flex-1 min-w-0 min-h-0">
            {() => {
              generation();
              return mode() === "tasks" ? <TasksPage client={client} go={goes} /> : <ScheduledTaskPage client={client} id="s-packages" scope={{}} go={goes} />;
            }}
          </View>
        </View>
      </View>
      );
    }}
  </Window>
));
