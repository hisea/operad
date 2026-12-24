// A chat page alone, for `nsh test` (commandcard.test.tsx): a fake of the generated client answers the chat and the
// three reads of the card with the boards' examples. The params choose the chat and the example; the controls change
// what the server says, tell the change stream and fail the next reads. What was asked and sent is written in `calls`.
import { host, mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { OperadApiError, type Chat, type DoctorAnswer, type DoctorCheck, type Message, type OperadClient, type QueuesAnswer, type QueueTask, type TodayAnswer, type Usage } from "../src/api/operad-api";
import { fakeClient, followScale } from "./check-harness";
import { message } from "../test/fixtures";
import { changes } from "./changes";
import { ChatPage } from "./chat";
import { shownLanguage } from "./language";

const params = (host.params ?? {}) as Record<string, unknown>;
const param = (name: string): string | undefined => (typeof params[name] === "string" ? (params[name] as string) : undefined);
const kind = (param("kind") ?? "bot") as "bot" | "project";
const example = param("example") ?? "usual";
/** The worker node's name, for a long one. */
const machine = param("node") ?? "mini";
/** Whether a read of the chat is answered in parts, as the server answers `limit` and `before`. */
const parts = param("parts") === "yes";
/** The reads this server does not have. */
const without = (params["without"] as string[] | undefined) ?? [];
const count = (params["messages"] as number | undefined) ?? 1;

const MINUTE = 60_000;
const now = Date.now();

const calls = signal("calls");
const went = signal("went nowhere");
const note = (text: string): void => calls.update((all) => `${all} ${text}`);

let failing = false;
let older = (): void => undefined;
let places = 3;
let problems = example === "problems";
let waitingAgents = 2;

const running = (id: string, title: string, minutes: number, extra: Partial<QueueTask> = {}): QueueTask => ({
  id,
  title,
  state: "working",
  queue: "claude",
  since: now - minutes * MINUTE,
  waitsFor: [],
  held: true,
  ...extra,
});

const waiting = (id: string, title: string, minutes: number, reason = 'waiting for a place in queue "pi"'): QueueTask => ({
  ...running(id, title, minutes, { state: "queued", held: false, queue: "pi" }),
  reason,
  reasonLine: reason.startsWith("waiting for tasks")
    ? { code: "waiting-for-tasks", text: reason, tasks: reason.slice("waiting for tasks: ".length).split(", ") }
    : { code: "waiting-for-place", text: reason, queue: "pi" },
});

function queues(project: string | undefined): QueuesAnswer {
  const operad = {
    project: "operad",
    queues: [
      { name: "claude", places, used: 2, tasks: [running("261222-k4tn", "Phone: pair again after a token is revoked", 12), running("261222-p8wd", "Desktop: a chat keeps its place", 3)] },
      {
        name: "pi",
        places: 2,
        used: 1,
        workerNode: machine,
        tasks: [
          running("261222-h7mc", "Settings: one place for the agents", 41, { queue: "pi" }),
          waiting("261222-w9qe", "The server tells what each queue does", 26, "waiting for tasks: 261222-h7mc"),
          waiting("261222-aaaa", "Second in line", 20),
          waiting("261222-bbbb", "Third in line", 18),
          waiting("261222-cccc", "Fourth in line", 9),
          waiting("261222-dddd", "Fifth in line", 2),
        ],
      },
      { name: "review", places: 1, used: 0, tasks: [] },
    ],
  };
  const atlas = { project: "atlas", queues: [{ name: "claude", places: 2, used: 1, tasks: [running("261222-t5bn", "Map tiles", 18)] }] };
  // A task whose checks run stands in its own queue and in the queue of the checks, each with the command run there.
  const checked = running("261222-m2xa", "Telegram: send a long report as one message", 4, { state: "working", step: "check", queue: "pi", checks: ["bun test"] });
  if (example === "shared") {
    operad.queues = [
      { name: "pi", places: 1, used: 1, tasks: [{ ...checked, checks: ["bun run lint"] }] },
      { name: "checks", places: 2, used: 1, tasks: [checked] },
    ];
  }
  if (example === "idle") operad.queues = operad.queues.map((queue) => ({ ...queue, used: 0, tasks: [] }));
  if (example === "offline") {
    operad.queues = [{ name: "pi", places: 2, used: 0, workerNode: machine, tasks: [{ ...waiting("261222-w9qe", "Waits for the node", 26), reason: "worker node mini does not answer", reasonLine: { code: "worker-node-does-not-answer", text: "worker node mini does not answer", node: "mini" } }] }];
  }
  return {
    projects: example === "nothing" ? [] : [operad, atlas].filter((one) => project === undefined || one.project === project),
    agents: example === "nothing" ? [] : [{ name: "claude", used: 3 }, { name: "codex", used: 0 }, { name: "pi", used: waitingAgents }],
    nodes: [{ name: machine, fingerprint: "SHA256:a", joinedAt: 0, online: example !== "offline", ready: true, lastSeenAt: now - 12 * MINUTE }],
  };
}

function today(project: string | undefined): TodayAnswer {
  const task = (id: string, title: string) => ({ id, title, owner: { type: "project" as const, id: "operad" }, state: "pending" as const, queue: "claude", chat: id, createdAt: now, updatedAt: now });
  const busy = example !== "nothing";
  const operad = {
    project: "operad",
    working: busy ? 3 : 0,
    opened: busy ? 5 : 0,
    waiting: busy ? [{ kind: "task" as const, task: { ...task("261222-m2xa", "Telegram: send a long report as one message"), reason: "waiting for you to accept the task" } }] : [],
    waitingCount: busy ? 2 : 0,
    merged: busy ? [{ id: "261222-h7mc", title: "Settings: one place", endedAt: new Date(2026, 11, 22, 16, 42).getTime(), tookMs: 130 * MINUTE }] : [],
    mergedCount: busy ? 4 : 0,
    sentBack: busy ? [{ id: "261222-w9qe", title: "The server tells", times: 3, by: { check: 2, review: 1 }, state: "working" as const }] : [],
    sentBackCount: busy ? 2 : 0,
  };
  const atlas = { ...operad, project: "atlas" };
  return { projects: [operad, atlas].filter((one) => project === undefined || one.project === project) } as TodayAnswer;
}

let holding = false;
let release = (): void => undefined;
let claudeLeft = 62;
let piPlan = false;
let codexPlan = true;

/** What is left of each plan: by the example, the states of the board CommandUsage. */
function plans(): readonly Usage[] {
  const hour = 60 * MINUTE;
  const window = (label: string, leftPercent: number, resets: number, group?: string) => ({ label, leftPercent, resetsAt: now + resets, ...(group === undefined ? {} : { group }) });
  const claude = (windows: Usage["windows"]): Usage => ({ id: "claude", title: "Claude Max 20x", plan: "Max 20x", windows, stale: false });
  if (example === "limit") {
    return [
      claude([window("5h", 12, 45 * MINUTE), window("7d", 38, 76 * hour)]),
      { id: "codex", title: "Codex", plan: "Pro", windows: [window("5h", 88, 250 * MINUTE), window("7d", 0, 30 * hour)], stale: false },
    ];
  }
  if (example === "old") {
    return [
      { ...claude([window("5h", 60, 2 * hour)]), stale: true, error: "timed out", checkedAt: now - 12 * MINUTE },
      { id: "grok", title: "Grok", windows: [], stale: true, error: "grok is not logged in" },
      { id: "opencode-go", title: "OpenCode Go", windows: [], stale: false },
    ];
  }
  if (example === "eight") return [claude(Array.from({ length: 8 }, (_, at) => window(`w${at}`, at === 6 ? 18 : 90 - at, 2 * hour)))];
  // The longest real times to a reset, and one longer than any: the headless runner draws narrower than a Mac does.
  if (example === "long") return [claude([20 * 24 + 22, 29 * 24 + 23, 23 + 59 / 60, 4 + 58 / 60, 100_000 * 24 + 23].map((hours, at) => window("w" + at, 100, hours * hour)))];
  return [
    claude([window("5h", claudeLeft, 2 * hour + 5 * MINUTE), window("7d", 74, 76 * hour), window("7d", 71, 76 * hour, "Opus")]),
    ...(codexPlan ? [{ id: "codex", title: "Codex", plan: "Pro", windows: [window("5h", 41, 250 * MINUTE)], stale: false }] : []),
    ...(piPlan ? [{ id: "pi", title: "pi", windows: [window("5h", 9, hour)], stale: false }] : []),
  ];
}

const check = (code: string, extra: Partial<DoctorCheck> = {}): DoctorCheck => ({ code, state: "ok", check: code, text: `${code} text`, line: `ok ${code}: ${code} text`, ...extra });

function doctor(): DoctorAnswer {
  const failed: readonly DoctorCheck[] = problems
    ? [
        check("telegram", { state: "failed", check: "telegram", problem: "token-refused", bot: "Assistant" }),
        check("project", { state: "failed", check: "project harbor", problem: "no-folder", project: "harbor", path: "~/code/harbor" }),
      ]
    : [];
  return {
    checks: [
      ...failed,
      check("server", { version: "0.9.2", since: now - (3 * 24 + 4) * 60 * MINUTE }),
      check("store"),
      check("agent", { agent: "claude" }),
      check("agent", { agent: "codex" }),
      check("bot", { bot: "Assistant" }),
      ...(problems ? [] : [check("telegram", { connected: true })]),
      check("tailnet", { connected: true, address: "operad.example.ts.net" }),
      check("project", { project: "operad" }),
      check("disk", { usedBytes: 12.4 * 1024 ** 3, freeBytes: 212 * 1024 ** 3, storeBytes: 48 * 1024 ** 2 }),
    ],
    checkedAt: now,
    ageMs: 0,
  } as DoctorAnswer;
}

const read = <T,>(name: string, project: string | undefined, answer: () => T): Promise<T> => {
  note(`${name}:${project ?? "all"}`);
  if (without.includes(name)) return Promise.reject(new OperadApiError(404, "not found"));
  if (failing) return Promise.reject(new Error("the server does not answer"));
  return Promise.resolve(answer());
};

const messages: readonly Message[] = Array.from({ length: count }, (_, at) =>
  message(`m${at}`, `message number ${at}`, { from: at % 2 === 0 ? "person" : "agent", time: now - (count - at) * MINUTE }),
);

const chat: Chat = {
  id: "c1",
  kind,
  owner: kind === "bot" ? "b1" : "operad",
  agent: "claude",
  messages: example === "empty-chat" ? [] : messages,
  questions: [],
  answered: [],
  lastEventId: "0",
} as Chat;

const client: OperadClient = fakeClient({
  readChat: (_chat: string, query: { readonly limit?: string; readonly before?: string }) => {
    if (!parts) return Promise.resolve(chat);
    const end = query.before === undefined ? chat.messages.length : chat.messages.findIndex((entry) => entry.id === query.before);
    const from = Math.max(end - Number(query.limit ?? end), 0);
    const read: Chat = { ...chat, messages: chat.messages.slice(from, end), ...(from > 0 ? { earlier: true } : {}) };
    note(`read:${query.before ?? "newest"}`);
    // Older ones come when the control lets them, so that the place can be read before they do.
    return query.before === undefined ? Promise.resolve(read) : new Promise<Chat>((done) => (older = () => done(read)));
  },
  chatEvents: () => new Promise<Response>(() => undefined),
  readChatTools: () => Promise.resolve({ skills: [], servers: [] }),
  sendMessage: (_chat: string, body: { readonly text: string }) => {
    note(`sent:${body.text}`);
    return new Promise(() => undefined);
  },
  startReview: () => new Promise(() => undefined),
  listQueues: (query: { readonly project?: string }) => read("queues", query.project, () => queues(query.project)),
  listToday: (query: { readonly project?: string }) => read("today", query.project, () => today(query.project)),
  readDoctor: () => read("doctor", undefined, doctor),
  readAgentUsage: () => {
    note("usage:all");
    if (failing) return Promise.reject(new Error("the server does not answer"));
    const said = { usage: plans() };
    // Held until the control lets it go, so that what stands before it can be read.
    return holding ? new Promise((done) => (release = () => done(said))) : Promise.resolve(said);
  },
});

const control = (testID: string, onPress: () => void) => (
  <View testID={testID} onPress={onPress} focusable={false} class="h-6 px-2">
    <Text class="text-xs">{testID}</Text>
  </View>
);

mount(() => (
  <Window id="main" title="card">
    {() => {
      followScale(() => 100);
      // Read the language, so the words follow a change of it.
      shownLanguage();
      return (
        <View class="flex-1 flex-col bg-sheet">
          <View class="shrink-0 flex-row flex-wrap gap-2">
            {control("ctl:fail", () => void (failing = true))}
            {control("ctl:hold", () => void (holding = true))}
            {control("ctl:release", () => release())}
            {control("ctl:used", () => void (claudeLeft = 33))}
            {control("ctl:low", () => void (claudeLeft = 5))}
            {control("ctl:codex-gone", () => void (codexPlan = false))}
            {control("ctl:pi-plan", () => void (piPlan = true))}
            {control("ctl:older", () => older())}
            {control("ctl:mend", () => void (failing = false))}
            {control("ctl:places", () => void (places = 4))}
            {control("ctl:agents", () => void (waitingAgents = 7))}
            {control("ctl:problems", () => void (problems = true))}
            {control("ctl:emit-queues", () => changes.emit({ reconnected: false, events: [{ type: "queues" }] }))}
            {control("ctl:reconnect", () => changes.emit({ reconnected: true, events: [] }))}
          </View>
          <Text testID="calls">{calls()}</Text>
          <Text testID="went">{went()}</Text>
          <View class="flex-1 min-h-0">
            <ChatPage client={client} chat="c1" go={(route) => went.set(route.page === "chat" ? `went ${route.chat}` : route.page)} />
          </View>
        </View>
      );
    }}
  </Window>
));
