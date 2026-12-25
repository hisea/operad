// `nsh test`: the app headless as a macOS app, with stand-ins for what is
// outside it: the files, the `operad` command, the keychain, the tray and the
// server (network routes). The app's clock is manual: waits move it.
// A terminal's stream is a stub response whose parts are server-sent events.
import { expect, open, test, type StubRequest, type StubResponse } from "nsh/test";
import { MOTION_MS } from "../src/logic/motion";
import { START_GAP_MS, START_TRIES } from "../src/logic/service";
import { UPDATE_CHECK_MS } from "../src/logic/update";
import { TITLE_BAR_HEIGHT, TRAFFIC_LIGHT_HEIGHT, windowTitleBar } from "../src/logic/sidebar";
import darkIcon from "./icons/dark.png";
import lightIcon from "./icons/light.png";
import paperDarkIcon from "./icons/paper-dark.png";
import paperIcon from "./icons/paper.png";
import appConfig from "./nsh.json";
import { bot, chat, message, task as fixtureTask, taskDetail } from "../test/fixtures";
import type { ChainLink, Chat, Finding, LinkProgress, LinkProgressState, Message, Question, TaskBarStep, TaskDetail, TaskLink, TaskState, TaskSummary } from "../src/api/operad-api";
import { builds } from "./pages";
import { framed, indicatorOf } from "../test/indicator";
import { toTop } from "../test/to-top";

const HOME = "/Users/p";
const SETTINGS = `${HOME}/Library/Application Support/operad-desktop/desktop.json`;
const SERVE = `${HOME}/.operad/serve.json`;
const LOCAL = "http://127.0.0.1:8766";
const REMOTE = "http://10.0.0.5:8766";

const task = (id: string, state: TaskState, extra: Partial<TaskSummary> = {}): TaskSummary => fixtureTask(id, { title: `task ${id}`, state, ...extra });

interface World {
  /** The Resources folder of the app's bundle; empty when it runs from none. */
  resources: string;
  readonly files: Map<string, string>;
  readonly items: Map<string, string>;
  /** The pictures the running app's icon was set to, in order. */
  readonly icons: number[][];
  /** Whether the system refuses to set the icon. */
  iconFails: boolean;
  readonly ran: string[][];
  /** The bundle identifiers of the apps this Mac has, and what the system's panel for choosing an app gives. */
  apps: string[];
  appChosen: string[];
  /** What `open` says when it does not open a folder; unset, it opens it. */
  openFails?: string;
  readonly trays: string[];
  /** The tray's icon each time it was set. */
  readonly trayIcons: string[];
  /** The tray's menu each time it was set. */
  readonly menus: TrayItem[][];
  /** How many of the next tray sets fail, as when the host does not answer while the machine is busy. */
  trayFails: number;
  /** How often the native menu was popped up. */
  popups: number;
  /** The build of the code package the server offers, and how often the app restarted into one. */
  packageBuild?: number;
  restarts: number;
  inbox: unknown[];
  /** The agents' usage rows the server answers with, and how often it was asked. */
  usage: unknown[];
  usageReads: number;
  /** The terminals the server lists, what each stream sends, and the bodies sent to each route. */
  terminals: unknown[] | { status: number; body: unknown };
  /** Optional custom StubResponse handler for `GET /v1/inbox`. */
  inboxResponse?: () => StubResponse;
  // The lists of bots and projects of a server, when a test wants them slow or different by server.
  botsResponse?: (origin: string) => StubResponse;
  projectsResponse?: (origin: string) => StubResponse;
  /** Optional custom StubResponse handler for `GET /v1/tasks*`. */
  tasksResponse?: (request: StubRequest) => StubResponse;
  /** The tasks the server lists, when a test needs its own; otherwise the four sample tasks. */
  tasks: TaskSummary[] | undefined;
  /** Optional task details by id (for `check`, `brief`, etc.). */
  readonly taskDetails: Map<string, TaskDetail>;
  /** Optional custom StubResponse handler for `GET /v1/tasks/<id>` (e.g. delayed or failing reads). */
  readonly taskDetailResponses: Map<string, () => StubResponse>;
  /** What the server answers for `links/<n>/output`, `links/<n>/files` and `file?…` of a task, by the rest of the path; each read is recorded. */
  readonly chainReads: Map<string, () => StubResponse>;
  readonly chainAsked: string[];
  /** Optional chats by id. */
  readonly chats: Map<string, Chat>;
  toolServers?: { name: string; state: string }[];
  /** The tool servers bot b1 has in its settings; unset, none. */
  botServers?: { name: string; command: string; args: string[]; envNames: string[] }[];
  /** The skills `GET /v1/chats/<id>/tools` says; none set answers as an older server does. */
  skills?: { name: string; description?: string }[];
  /** How often that was asked. */
  toolReads?: number;
  /** Optional custom StubResponse handler for `GET /v1/chats/<id>`. */
  readonly chatResponses: Map<string, () => StubResponse>;
  readonly streams: Map<string, StubResponse>;
  /** Optional chat event streams by chat id (`GET /v1/chats/<id>/events`). */
  readonly chatStreams: Map<string, StubResponse>;
  /** What `GET /v1/version` says; without it the server is one that has no such route. */
  serverVersion?: string;
  /** The version of the server at an origin that says another than `serverVersion`. */
  serverVersions?: Record<string, string>;
  /** The change stream (`GET /v1/events`) each time it is opened; the last is kept for further opens. */
  changeStreams: StubResponse[];
  /** The Last-Event-ID of each change stream opened. */
  readonly changeIds: string[];
  readonly sent: Map<string, string[]>;
  /** Tokens each server takes. */
  readonly takes: Map<string, string>;
  /** What `POST /v1/tasks/<id>/done` answers, by the body sent. */
  done: (body: string) => StubResponse;
  /** Optional custom StubResponse handler for `POST /v1/chats/<id>/messages`. */
  sendMessage?: (chatId: string, body: string) => StubResponse;
  /** Whether the server refuses an answer to a question. */
  refuseAnswer: boolean;
  readonly sentDone: string[];
  readonly sentClose: string[];
  /** What the person answers when asked about this computer's server, and how often they were asked. */
  answer: "yes" | "no";
  asked: number;
  /** The title of the question asked on first open. */
  askedWith?: string;
  /** `serve install` ends without the server answering yet (a test writes `serve.json` when it does), or fails. */
  install?: "slow" | "fails";
  /** The Last-Event-ID of each chat stream opened. */
  readonly lastEventIds: string[];
  /** Bodies posted to answer a question. */
  readonly answers: string[];
  /** The paths of `files` that are links (to somewhere else), as `lstat` tells. */
  readonly links: Set<string>;
  /** What the person picks in the system's file dialog, one for each time it opens (none: they cancel), and the options it was opened with. */
  readonly picks: { name: string; text?: string; size?: number }[];
  readonly pickOptions: unknown[];
  /** The tailnet node the server holds; undefined is a server from before the tailnet routes (404). */
  tailnet: { enabled: boolean; state: string; loginUrl?: string; hostname?: string; address?: string; note?: string } | undefined;
  /** The line a change of the tailnet node is refused with (403); none: the change is made. */
  tailnetRefusal?: string;
  /** How many of the next reads of the tailnet setting fail with a 503. */
  tailnetFailReads: number;
  /** How long the server takes to answer a change of the tailnet node, on the app's clock. */
  tailnetDelay: number;
  /** The bodies sent to `PUT /v1/settings/tailnet`, how often `POST …/log-out` came, and how often the setting was read. */
  readonly tailnetPuts: string[];
  tailnetLogOuts: number;
  tailnetReads: number;
  /** The worker nodes that joined the server; undefined is a server from before these routes (404). */
  workerNodes: { name: string; fingerprint: string; joinedAt: number; online: boolean; ready: boolean; version?: string; lastSeenAt?: number }[] | undefined;
  /** The names asked to be removed. */
  readonly removedNodes: string[];
  // The topics the server lists for any bot (`GET /v1/bots/<bot>/topics`), and each call that makes, renames, closes or opens one.
  topics: Record<string, unknown>[];
  readonly topicCalls: string[];
  // What `bots/options` answers; unset, there are none.
  botOptions?: unknown;
  /** What `GET /v1/bots/<bot>/page` answers; unset, it is made from `topics` and `tasks`. */
  botPage?: () => StubResponse;
  /** What `GET /v1/scheduled` lists; unset, nothing. */
  scheduled?: unknown[];
  /** The system's notifications: what it allows, what the person answers its question, and what the app told it. */
  readonly notices: {
    permission: string;
    answer: string;
    asked: number;
    readonly shown: { id: string; title: string; body?: string | null }[];
    readonly closed: string[];
    readonly badges: number[];
  };
}

function world(): World {
  return {
    resources: "",
    files: new Map(),
    items: new Map(),
    icons: [],
    iconFails: false,
    ran: [],
    apps: [],
    appChosen: [],
    trays: [],
    trayIcons: [],
    menus: [],
    trayFails: 0,
    popups: 0,
    restarts: 0,
    inbox: [],
    usage: [],
    usageReads: 0,
    terminals: [],
    tasks: undefined,
    taskDetails: new Map(),
    taskDetailResponses: new Map(),
    chainReads: new Map(),
    chainAsked: [],
    chats: new Map(),
    chatResponses: new Map(),
    streams: new Map(),
    chatStreams: new Map(),
    changeStreams: [],
    changeIds: [],
    refuseAnswer: false,
    sent: new Map(),
    takes: new Map([[LOCAL, "t-local"]]),
    done: () => ({ body: task("t1", "done") }),
    sentDone: [],
    sentClose: [],
    answer: "yes",
    asked: 0,
    lastEventIds: [],
    answers: [],
    links: new Set(),
    picks: [],
    pickOptions: [],
    tailnet: undefined,
    tailnetDelay: 0,
    tailnetFailReads: 0,
    tailnetPuts: [],
    tailnetLogOuts: 0,
    tailnetReads: 0,
    workerNodes: undefined,
    removedNodes: [],
    topics: [],
    topicCalls: [],
    notices: { permission: "granted", answer: "granted", asked: 0, shown: [], closed: [], badges: [] },
  };
}

const chatIn = (w: World, id: string): Chat => {
  const found = w.chats.get(id);
  if (found === undefined) throw new Error(`no chat: ${id}`);
  return found;
};

const appendMessages = (w: World, id: string, ...added: Message[]): void => {
  const read = chatIn(w, id);
  w.chats.set(id, { ...read, messages: [...read.messages, ...added] });
};

/** A tray menu item as the stub of `Tray.set` gets it. */
interface TrayItem {
  readonly type?: string;
  readonly label?: string;
  readonly role?: string;
  readonly disabled?: boolean;
  readonly submenu?: TrayItem[];
  readonly onSelect?: () => void;
}

function labels(items: readonly TrayItem[]): string[] {
  return items.map((item) => (item.type === "separator" ? "—" : (item.label ?? "")));
}

/** A server-sent event of a terminal's stream. */
function sse(event: unknown): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

const terminal = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  folder: HOME,
  command: "",
  cols: 80,
  rows: 24,
  state: "running",
  startedAt: 1,
  ...extra,
});

function record(w: World, route: string, body: string | null | undefined): void {
  w.sent.set(route, [...(w.sent.get(route) ?? []), body ?? ""]);
}

function authorised(w: World, origin: string, request: StubRequest): boolean {
  return request.headers["authorization"] === `Bearer ${w.takes.get(origin) ?? "none"}`;
}

/** The routes of one server: every one asks for its token. */
/** A bot's page as the server makes it from what it holds: the open topics, and the open tasks of bot b1. */
function botPageOf(w: World) {
  const open = w.topics.filter((one) => one["closed"] !== true).sort((left, right) => Number(right["lastAt"]) - Number(left["lastAt"]));
  const mine = (w.tasks ?? []).filter((entry) => {
    const one = entry as { owner?: { type?: string; id?: string }; state?: string };
    return one.owner?.type === "bot" && one.state !== "done" && one.state !== "closed";
  });
  const asks = (id: string): boolean =>
    w.inbox.some((item) => {
      const one = item as { kind?: string; task?: { id?: string } };
      return one.kind === "question" && one.task?.id === id;
    });
  return {
    main: { working: false, waiting: false },
    topics: open.map((one) => ({ topic: one, working: false, waiting: false })),
    closedTopics: w.topics.length - open.length,
    tasks: mine.map((entry) => ({ task: entry, asking: asks(String((entry as { id?: string }).id)) })),
    scheduled: [],
  };
}

function routes(w: World, origin: string): Record<string, (request: StubRequest) => StubResponse> {
  const guard = (answer: (request: StubRequest) => StubResponse) => (request: StubRequest): StubResponse =>
    authorised(w, origin, request) ? answer(request) : { status: 401, body: { message: "the token is not known" } };
  return {
    [`GET ${origin}/v1/projects`]: guard(() => (w.projectsResponse !== undefined ? w.projectsResponse(origin) : { body: { projects: [{ id: "p1", name: "Alpha", chat: "chat-p1", queues: ["default"], defaultQueue: "default", doneBy: "accept" }] } })),
    [`GET ${origin}/v1/bots`]: guard(() => (w.botsResponse !== undefined ? w.botsResponse(origin) : { body: { bots: [bot()] } })),
    [`GET ${origin}/v1/bots/*/page`]: guard(() => (w.botPage === undefined ? { body: botPageOf(w) } : w.botPage())),
    [`GET ${origin}/v1/scheduled`]: guard(() => ({ body: { scheduled: w.scheduled ?? [] } })),
    [`GET ${origin}/v1/scheduled/*/runs`]: guard(() => ({ body: { runs: [] } })),
    // Before the bot itself: its topics.
    [`GET ${origin}/v1/bots/*/topics`]: guard(() => ({ body: { topics: w.topics } })),
    [`GET ${origin}/v1/bots/*`]: guard((request) => {
      if (request.url.split("/").at(-1) !== "options") return { body: { ...bot(), folder: `${HOME}/.operad/bots/scout`, access: "full", skillPaths: [], ...(w.botServers === undefined ? {} : { mcpServers: w.botServers }) } };
      return w.botOptions === undefined ? { status: 404, body: { message: "there are no options" } } : { body: w.botOptions };
    }),
    [`GET ${origin}/v1/inbox`]: guard(() => (w.inboxResponse !== undefined ? w.inboxResponse() : { body: { items: w.inbox } })),
    ...Object.fromEntries(
      ["links/*/output", "links/*/files", "file?*"].map((path) => [
        `GET ${origin}/v1/tasks/*/${path}`,
        guard((request) => {
          const asked = decodeURIComponent(request.url.slice(`${origin}/v1/tasks/`.length));
          w.chainAsked.push(asked);
          return w.chainReads.get(asked)?.() ?? { status: 404, body: { message: `there is no ${asked}` } };
        }),
      ]),
    ),
    [`GET ${origin}/v1/tasks/*`]: guard((request) => {
      const id = request.url.split("/").at(-1) ?? "";
      const custom = w.taskDetailResponses.get(id);
      if (custom !== undefined) return custom();
      const detail = w.taskDetails.get(id);
      if (detail !== undefined) return { body: detail };
      const all = w.tasks ?? [task("t1", "pending"), task("t2", "queued"), task("t3", "working", { step: "check" }), task("t4", "done")];
      const found = all.find((entry) => entry.id === id) ?? task(id, "pending");
      return { body: taskDetail(found) };
    }),
    [`GET ${origin}/v1/tasks*`]: guard((request) => {
      if (w.tasksResponse !== undefined) return w.tasksResponse(request);
      const all = w.tasks ?? [task("t1", "pending"), task("t2", "queued"), task("t3", "working", { step: "check" }), task("t4", "done")];
      const url = new URL(request.url);
      const states = url.searchParams.getAll("state");
      const filtered = states.length === 0 ? all : all.filter((entry) => states.includes(entry.state));
      return { body: { tasks: filtered } };
    }),
    [`POST ${origin}/v1/tasks/*/close`]: guard((request) => {
      const id = request.url.split("/").at(-2) ?? "";
      w.sentClose.push(id);
      return { body: task(id, "closed") };
    }),
    [`GET ${origin}/v1/events`]: guard((request) => {
      w.changeIds.push(request.headers["last-event-id"] ?? "");
      const next = w.changeStreams.length > 1 ? w.changeStreams.shift() : w.changeStreams[0];
      // Without a stream of its own a test has a server that has none: the app keeps reading as it did.
      return next ?? { status: 404, body: { message: "there is no such stream" } };
    }),
    // A bot's chat asks for its waiting messages too.
    ...Object.fromEntries(
      ["events", "events?include=waiting"].map((path) => [
        `GET ${origin}/v1/chats/*/${path}`,
        guard((request) => {
          const id = request.url.split("/").at(-2) ?? "";
          w.lastEventIds.push(request.headers["last-event-id"] ?? "");
          const streamed = w.chatStreams.get(id);
          if (streamed !== undefined) return streamed;
          return { body: "", open: true };
        }),
      ]),
    ),
    [`GET ${origin}/v1/chats/*/tools`]: guard(() => {
      w.toolReads = (w.toolReads ?? 0) + 1;
      return w.skills === undefined ? { status: 404, body: { message: "no such call" } } : { body: { skills: w.skills, toolServers: w.toolServers ?? [] } };
    }),
    // The read of a chat, whole or a part of it (`?limit=`).
    ...Object.fromEntries(["*", "*?*"].map((path) => [`GET ${origin}/v1/chats/${path}`, guard((request) => {
      const id = new URL(request.url).pathname.split("/").at(-1) ?? "";
      const response = w.chatResponses.get(id);
      if (response !== undefined) return response();
      const custom = w.chats.get(id);
      if (custom !== undefined) return { body: custom };
      const taskId = id.replace(/^chat-/, "");
      const all = w.tasks ?? [task("t1", "pending"), task("t2", "queued"), task("t3", "working", { step: "check" }), task("t4", "done")];
      const found = all.find((entry) => (entry as { id?: string }).id === taskId) ?? task(taskId, "pending");
      return {
        body: chat({
          id,
          kind: "task",
          owner: taskId,
          task: found,
          messages: [message("m1", "Do the work", { from: "person", time: 100_000 })],
          lastEventId: "1",
        }),
      };
    })])),
    [`GET ${origin}/v1/settings/agents/usage`]: guard(() => {
      w.usageReads += 1;
      return { body: { usage: w.usage } };
    }),
    [`GET ${origin}/v1/version`]: guard(() => {
      const version = w.serverVersions?.[origin] ?? w.serverVersion;
      return version === undefined ? { status: 404, body: { message: "there is nothing at this address" } } : { body: { version } };
    }),
    [`GET ${origin}/v1/worker-nodes`]: guard(() =>
      w.workerNodes === undefined ? { status: 404, body: { message: "there is nothing at this address" } } : { body: { nodes: w.workerNodes } },
    ),
    [`POST ${origin}/v1/worker-nodes/*/remove`]: guard((request) => {
      const name = decodeURIComponent(request.url.split("/").at(-2) ?? "");
      w.removedNodes.push(name);
      const found = w.workerNodes?.find((item) => item.name === name);
      if (found === undefined) return { status: 404, body: { message: `there is no worker node named "${name}"` } };
      w.workerNodes = (w.workerNodes ?? []).filter((item) => item.name !== name);
      return { body: { ...found, online: false, ready: false } };
    }),
    [`GET ${origin}/v1/settings/tailnet`]: guard(() => {
      w.tailnetReads += 1;
      if (w.tailnetFailReads > 0) {
        w.tailnetFailReads -= 1;
        return { status: 503, body: { message: "the server is busy" } };
      }
      return w.tailnet === undefined ? { status: 404, body: { message: "there is no such route" } } : { body: w.tailnet };
    }),
    [`PUT ${origin}/v1/settings/tailnet`]: guard((request) => {
      w.tailnetPuts.push(request.body ?? "");
      if (w.tailnet === undefined) return { status: 404, body: { message: "there is no such route" } };
      if (w.tailnetRefusal !== undefined) return { status: 403, body: { message: w.tailnetRefusal }, delay: w.tailnetDelay };
      const enabled = (JSON.parse(request.body ?? "{}") as { enabled: boolean }).enabled;
      // Turned on, a node with a login link waits for the login; any other runs.
      const { loginUrl, ...rest } = w.tailnet;
      w.tailnet = enabled ? { ...rest, enabled, state: loginUrl === undefined ? "running" : "needs login", ...(loginUrl === undefined ? {} : { loginUrl }) } : { enabled, state: "stopped" };
      return { body: w.tailnet, delay: w.tailnetDelay };
    }),
    [`POST ${origin}/v1/settings/tailnet/log-out`]: guard(() => {
      w.tailnetLogOuts += 1;
      if (w.tailnetRefusal !== undefined) return { status: 403, body: { message: w.tailnetRefusal } };
      w.tailnet = { enabled: false, state: "stopped" };
      return { body: w.tailnet };
    }),
    [`GET ${origin}/v1/wiki`]: guard(() => ({ body: { notes: [] } })),
    [`GET ${origin}/v1/terminals`]: guard(() => (Array.isArray(w.terminals) ? { body: { terminals: w.terminals } } : w.terminals)),
    [`POST ${origin}/v1/terminals`]: guard((request) => {
      record(w, "start", request.body);
      const started = terminal("x2", { project: "p1", command: "bun test" });
      w.terminals = [started];
      return { status: 201, body: started };
    }),
    [`GET ${origin}/v1/terminals/*/events`]: guard((request) => w.streams.get(request.url.split("/").at(-2) ?? "") ?? { status: 404, body: { message: "no such terminal" } }),
    [`POST ${origin}/v1/terminals/*`]: guard((request) => {
      const [id, action] = request.url.split("/").slice(-2);
      record(w, `${action ?? ""}:${id ?? ""}`, request.body);
      return { body: terminal(id ?? "") };
    }),
    [`POST ${origin}/v1/chats/*/questions/*/answer`]: guard((request) => {
      const parts = request.url.split("/");
      w.answers.push(request.body ?? "");
      if (w.refuseAnswer) return { status: 409, body: { message: "The question is closed." } };
      return { body: { chat: parts.at(-4) ?? "", question: parts.at(-2) ?? "" } };
    }),
    [`POST ${origin}/v1/bots/*/topics`]: guard((request) => {
      const bot = request.url.split("/").at(-2) ?? "";
      w.topicCalls.push(`make ${bot} ${request.body ?? ""}`);
      const made = { chat: `bot-${bot}.topic-${w.topics.length + 1}`, bot, lastAt: 1_000, fromTelegram: false, closed: false };
      w.topics = [made, ...w.topics];
      return { status: 201, body: made };
    }),
    ...Object.fromEntries(
      ["rename", "close", "open"].map((action) => [
        `POST ${origin}/v1/chats/*/${action}`,
        guard((request) => {
          const chat = decodeURIComponent(request.url.split("/").at(-2) ?? "");
          w.topicCalls.push(`${action} ${chat}${request.body === undefined || request.body === null || request.body === "" || request.body === "{}" ? "" : ` ${request.body}`}`);
          const title = action === "rename" ? (JSON.parse(request.body ?? "{}") as { title: string }).title : undefined;
          w.topics = w.topics.map((topic) => (topic["chat"] !== chat ? topic : title !== undefined ? { ...topic, title } : { ...topic, closed: action === "close" }));
          return { body: w.topics.find((topic) => topic["chat"] === chat) ?? { message: "no such topic" } };
        }),
      ]),
    ),
    [`POST ${origin}/v1/chats/*/stop`]: guard((request) => ({ body: { chat: request.url.split("/").at(-2) ?? "", stopped: true } })),
    [`POST ${origin}/v1/chats/*/messages`]: guard((request) => {
      const id = request.url.split("/").at(-2) ?? "";
      if (w.sendMessage !== undefined) return w.sendMessage(id, request.body ?? "");
      return { body: { chat: id, delivered: true, message: message("m-sent", "", { from: "person", time: 2 }) } };
    }),
    [`POST ${origin}/v1/tasks/t1/done`]: guard((request) => {
      w.sentDone.push(request.body ?? "");
      return w.done(request.body ?? "");
    }),
  };
}

async function openApp(
  w: World,
  options: {
    readonly width?: number;
    readonly height?: number;
    /** Screen pixels per point; the window keeps its size in points. */
    readonly pixels?: number;
    readonly colorScheme?: "light" | "dark";
    readonly time?: number;
    readonly platform?: "macos" | "linux" | "windows";
    // The system's preferred languages, most preferred first.
    readonly languages?: string[];
    readonly reducedMotion?: boolean;
    /** The question about this computer's server is left open. */
    readonly unanswered?: boolean;
    /** A check file that is the app with something done to it. */
    readonly entry?: string;
    // Routes beside those of the two servers.
    readonly network?: Record<string, (request: StubRequest) => StubResponse>;
  } = {},
) {
  const app = await open(options.entry ?? "./App.tsx", {
    platform: options.platform ?? "macos",
    // The window as the design draws it (1280 × 800); narrower than 900 is the narrow window.
    width: (options.width ?? 1280) * (options.pixels ?? 1),
    height: (options.height ?? 800) * (options.pixels ?? 1),
    ...(options.pixels === undefined ? {} : { uiScale: options.pixels }),
    colorScheme: options.colorScheme ?? "light",
    ...(options.reducedMotion === undefined ? {} : { reducedMotion: options.reducedMotion }),
    clock: options.time === undefined ? {} : { time: options.time },
    ...(options.languages === undefined ? {} : { localeSettings: { languages: options.languages } }),
    network: { ...routes(w, LOCAL), ...routes(w, REMOTE), ...options.network },
    modules: {
      os: { homedir: () => HOME },
      // The system's notifications: a headless run has none.
      nsh: {
        "Notifications.permission": () => w.notices.permission,
        "Notifications.requestPermission": () => {
          w.notices.asked += 1;
          w.notices.permission = w.notices.answer;
          return w.notices.answer;
        },
        "Notifications.show": (notice: { id: string; title: string; body?: string | null }) => {
          w.notices.shown.push(notice);
          return w.notices.permission === "granted";
        },
        "Notifications.close": (id: string) => void w.notices.closed.push(id),
        "Notifications.closeAll": () => undefined,
        "Notifications.setBadge": (count: number) => void w.notices.badges.push(count),
      },
      "fs/promises": {
        readFile: (path: string) => {
          const text = w.files.get(path);
          if (text === undefined) throw Object.assign(new Error("no such file"), { code: "ENOENT" });
          return text;
        },
        writeFile: (path: string, text: string) => void w.files.set(path, text),
        mkdir: () => undefined,
        stat: (path: string) => {
          const text = w.files.get(path);
          if (text === undefined) throw Object.assign(new Error("no such file"), { code: "ENOENT" });
          return { size: new TextEncoder().encode(text).length };
        },
        lstat: (path: string) => {
          if (!w.files.has(path)) throw Object.assign(new Error("no such file"), { code: "ENOENT" });
          // The kind of entry as the `mode` of a stat tells it: a link, or a plain file.
          return { mode: w.links.has(path) ? 0o120777 : 0o100644 };
        },
        unlink: (path: string) => void w.files.delete(path),
        readdir: (path: string) => {
          const names = [...w.files.keys()].filter((file) => file.startsWith(`${path}/`)).map((file) => file.slice(path.length + 1));
          if (names.length === 0) throw Object.assign(new Error("no such folder"), { code: "ENOENT" });
          return names;
        },
      },
      process: {
        // The machine's own OPERAD_HOME must not reach the app.
        env: {},
        run: (command: string, args: string[]) => {
          w.ran.push([command, ...args]);
          if (command === "/usr/bin/open") {
            return w.openFails === undefined ? { code: 0, stdout: "", stderr: "" } : { code: 1, stdout: "", stderr: `${w.openFails}\n` };
          }
          if (args.includes("--from")) {
            const copy = `${HOME}/Library/Application Support/io.operad.desktop/server/1.0.1`;
            return { code: 0, stdout: `${JSON.stringify({ bun: `${copy}/bun`, script: `${copy}/bin/operad.ts`, service: "none", restarted: false })}\n`, stderr: "" };
          }
          if (args.includes("install")) {
            if (w.install === "fails") return { code: 1, stdout: "", stderr: "operad: it would not load\n" };
            if (w.install !== "slow") w.files.set(SERVE, JSON.stringify({ url: LOCAL }));
            return { code: 0, stdout: "installed", stderr: "" };
          }
          return { code: 0, stdout: "t-local\n", stderr: "" };
        },
      },
      "nsh-apps": {
        "Apps.installed": (ids: string[]) => ids.filter((id) => w.apps.includes(id)),
        "Apps.choose": () => w.appChosen,
      },
      "nsh-appicon": {
        "AppBundle.resources": () => w.resources,
        "AppIcon.set": (picture: Uint8Array) => {
          if (w.iconFails) throw new Error("the icon is not an image");
          // A stand-in is given the bytes as a record of their places.
          w.icons.push(Object.values(picture));
        },
      },
      "nsh-keychain": {
        "Keychain.get": (service: string, account: string) => {
          expect(service).toBe("io.operad.desktop");
          return w.items.get(account) ?? null;
        },
        "Keychain.set": (service: string, account: string, token: string) => {
          expect(service).toBe("io.operad.desktop");
          w.items.set(account, token);
        },
        "Keychain.delete": (service: string, account: string) => {
          expect(service).toBe("io.operad.desktop");
          w.items.delete(account);
        },
      },
      "nsh/updater": {
        checkForPackage: () => (w.packageBuild === undefined ? null : { version: `0.7.${w.packageBuild}`, build: w.packageBuild }),
        checkForUpdate: () => null,
        downloadPackage: () => undefined,
        restartToPackage: () => void (w.restarts += 1),
      },
      "nsh/desktop": {
        "Tray.set": (options: { icon?: string; title?: { text: string }[]; menu?: TrayItem[]}) => {
          if (w.trayFails > 0) {
            w.trayFails -= 1;
            throw new Error("the tray did not answer");
          }
          w.trayIcons.push(options.icon ?? "");
          w.trays.push((options.title ?? []).map((run) => run.text).join(""));
          w.menus.push(options.menu ?? []);
        },
        "Menu.popup": () => {
          w.popups += 1;
          return Promise.resolve();
        },
      },
    },
  });
  // The system's file dialog: the person picks the next of `picks`, or cancels when there is none.
  app.onPick((request) => {
    w.pickOptions.push(request);
    const pick = w.picks.shift();
    return pick === undefined ? null : [{ name: pick.name, data: pick.size === undefined ? new TextEncoder().encode(pick.text ?? "") : new Uint8Array(pick.size) }];
  });
  // The person answers the question about this computer's server, when the app asks it at its start.
  if (options.unanswered !== true && app.shows("id:keep-running")) {
    w.asked += 1;
    w.askedWith = app.accessibility("id:keep-running")?.label ?? "";
    await app.press(`id:keep-${w.answer}`);
  }
  return app;
}

/** Opens the app and goes to a page by its row of the sidebar. */
async function openOn(page: string, w: World, options: Parameters<typeof openApp>[1] = {}) {
  const app = await openApp(w, options);
  await app.waitFor(`id:nav:${page}`);
  await app.press(`id:nav:${page}`);
  return app;
}

test("on first open with no server, asks once, registers the service and waits for it", async () => {
  const w = world();
  w.inbox = [{ kind: "task", task: task("t1", "pending") }, { kind: "task", task: task("t9", "pending") }];
  const app = await openApp(w);
  await app.waitFor("id:nav:inbox");
  expect(w.asked).toBe(1);
  expect(w.ran).toEqual([
    ["operad", "serve", "install"],
    ["operad", "serve", "token", "--client", "operad desktop"],
  ]);
  expect(w.ran.some((args) => args.length === 2 && args[1] === "serve")).toBe(false);
  expect(w.items.get(LOCAL)).toBe("t-local");
  // The server has a bot and a project: once they are read, the app notes that its first run needs no page.
  await app.waitUntil(() => JSON.parse(w.files.get(SETTINGS) ?? "{}").setupDone !== undefined);
  expect(JSON.parse(w.files.get(SETTINGS) ?? "{}")).toEqual({ setupDone: ["local"], askedService: true });
  await app.waitUntil(() => w.trays.at(-1) === "2");
});

test("a build that carries the server copies it out first and runs every command with the copy's Bun", async () => {
  const w = world();
  w.resources = "/Applications/operad.app/Contents/Resources";
  const app = await openApp(w);
  await app.waitFor("id:nav:inbox");
  expect(w.asked).toBe(1);
  const bundled = `${w.resources}/server`;
  const copy = `${HOME}/Library/Application Support/io.operad.desktop/server/1.0.1`;
  const flags = ["--no-env-file", "--config=/dev/null"];
  const operad = ["/usr/bin/env", `${copy}/bun`, ...flags, `${copy}/bin/operad.ts`];
  expect(w.ran).toEqual([
    ["/usr/bin/env", `${bundled}/bun`, ...flags, `${bundled}/src/cli/app-server.ts`, "--from", bundled],
    operad,
    [...operad, "serve", "install"],
    [...operad, "serve", "token", "--client", "operad desktop"],
  ]);
});

const installs = (w: World): number => w.ran.filter((args) => args.includes("install")).length;

// The two ways to the question: the first open, and "This computer" on the pairing page.
for (const way of ["at the first open", "from the pairing page"] as const) {
  test(`asked ${way}, a yes leaves the dialog busy until the server answers, with no pairing page`, async () => {
    const w = world();
    w.install = "slow";
    if (way === "from the pairing page") w.files.set(SETTINGS, JSON.stringify({ askedService: true }));
    const app = await openApp(w, { unanswered: true });
    if (way === "from the pairing page") await app.press("id:this-computer");
    await app.waitFor("id:keep-yes");
    expect(app.shows("id:keep-dot")).toBe(false);
    expect(app.accessibility("id:keep-yes")?.busy).toBe(false);
    // Return says yes at the first open, where the focus is on Yes.
    if (way === "at the first open") await app.keyboard.press("Enter");
    else await app.press("id:keep-yes");
    expect(app.shows("id:keep-dot")).toBe(true);
    expect(app.accessibility("id:keep-yes")?.busy).toBe(true);
    expect(app.accessibility("id:keep-no")?.disabled).toBe(true);
    expect(app.shows("id:pair")).toBe(false);
    await app.press("id:keep-yes");
    await app.keyboard.press("escape");
    await expect(app.press("id:keep-no")).rejects.toMatchObject({ code: "ERR_NSH_TEST_DISABLED" });
    expect(app.shows("id:keep-dot")).toBe(true);
    expect(installs(w)).toBe(1);
    w.files.set(SERVE, JSON.stringify({ url: LOCAL }));
    await app.wait(50);
    await app.waitFor("id:nav:inbox");
    await app.waitUntil(() => !app.shows("id:keep-running"));
  });
}

for (const failure of [
  { what: "a server that does not load", install: "fails" as const, wait: 0, message: "the server could not start: operad: it would not load" },
  { what: "a server that never answers", install: "slow" as const, wait: START_GAP_MS * START_TRIES, message: "the server started but does not answer" },
]) {
  test(`${failure.what} ends the dialog, and the pairing page says why`, async () => {
    const w = world();
    w.install = failure.install;
    const app = await openApp(w);
    // A timer of the manual clock fires on a display frame, so the tries take longer on it than their gaps add up to.
    if (failure.wait > 0) await app.clock?.runFor(failure.wait * 2);
    await app.waitFor("id:pair");
    await app.waitUntil(() => !app.shows("id:keep-running"));
    expect(app.texts()).toContain(failure.message);
  });
}

test("asks only once: declined, it shows pairing now and on the next open", async () => {
  const w = world();
  w.answer = "no";
  const first = await openApp(w);
  await first.waitFor("id:link");
  expect(w.asked).toBe(1);
  expect(w.ran).toEqual([]);
  const second = await openApp(w);
  await second.waitFor("id:link");
  expect(w.asked).toBe(1);
  expect(w.ran).toEqual([]);
});

test("the Pair page is one sheet 8 from every edge with a 360px form, a 26px title, a raised This computer and a primary Pair", async () => {
  const w = world();
  w.answer = "no";
  const app = await openApp(w);
  await app.waitFor("id:pair-button");
  expect(app.layout("id:sheet")?.x).toBe(8);
  expect(app.viewStyle("id:sheet")?.cornerRadii).toEqual([20, 20, 20, 20]);
  expect(app.layout("id:pair")?.width).toBe(360);
  // The board's 38px fields (the form-field token) and its 44px mark.
  expect(app.layout("id:field:link")?.height).toBe(38);
  expect(app.layout("id:field:token")?.height).toBe(38);
  // A field's text starts 12 inside it, and its label stands 8 over it.
  const field = box(app, "id:field:link");
  const label = box(app, "id:pair >> text:Pairing link");
  expect(box(app, "id:link").x - field.x).toBe(12);
  expect(field.y - (label.y + label.height)).toBe(8);
  expect(app.layout("id:mark")?.width).toBe(44);
  expect(app.spanStyle("id:title >> text:operad").fontSize).toBe(26);
  expect(app.viewStyle("id:pair")?.borderWidths).toBeUndefined();
  expect(app.viewStyle("id:this-computer")?.backgroundColor).toBe("#ffffffff");
  expect(app.viewStyle("id:this-computer")?.boxShadow?.length).toBeGreaterThan(0);
  expect(app.viewStyle("id:pair-button")?.backgroundColor).toBe("#1a1a1eff");
  expect(app.viewStyle("id:pair-button")?.boxShadow?.[0]?.inset).toBe(true);
});

test("pairs by a pasted link, keeping the token only after the server takes it", async () => {
  const w = world();
  w.files.set(SETTINGS, JSON.stringify({ askedService: true }));
  w.takes.set(REMOTE, "good");
  const app = await openApp(w);
  await app.waitFor("id:link");
  await app.type("id:link", `operad://pair?url=${encodeURIComponent(REMOTE)}&token=bad`);
  await app.press("id:pair-button");
  await app.waitFor("text:the token is not known");
  expect(w.items.size).toBe(0);
  await app.type("id:link", `operad://pair?url=${encodeURIComponent(REMOTE)}&token=good`);
  await app.press("id:pair-button");
  await app.waitFor("id:nav:inbox");
  expect(w.items.get(REMOTE)).toBe("good");
  expect(JSON.parse(w.files.get(SETTINGS) ?? "{}")).toEqual({ setupDone: [REMOTE], askedService: true, address: REMOTE });
});

test("a pairing that another one overtakes keeps nothing and leaves the page to the newer one", async () => {
  const w = world();
  w.files.set(SETTINGS, JSON.stringify({ askedService: true }));
  const app = await openApp(w, { time: 10_000, network: { [`GET ${REMOTE}/v1/projects`]: () => ({ delay: 1_000, body: { projects: [] } }) } });
  await app.waitFor("id:pair-button");
  await app.type("id:address", "10.0.0.5:8766");
  await app.type("id:token", "good");
  await app.press("id:pair-button");
  // A link wins over the two fields, and this one cannot be read: it is answered at once.
  await app.type("id:link", "ftp://x");
  await app.press("id:pair-button");
  await app.clock?.runFor(1_000);
  expect(app.shows("id:pair-button")).toBe(true);
  expect(app.texts()).toContain("a pairing link starts with operad://pair?");
  expect(w.items.size).toBe(0);
  expect(JSON.parse(w.files.get(SETTINGS) ?? "{}")).toEqual({ askedService: true });
});

test("pairs by address and token", async () => {
  const w = world();
  w.files.set(SETTINGS, JSON.stringify({ askedService: true }));
  w.takes.set(REMOTE, "good");
  const app = await openApp(w);
  await app.waitFor("id:pair-button");
  await app.type("id:address", "10.0.0.5:8766");
  await app.type("id:token", "good");
  await app.press("id:pair-button");
  await app.waitFor("id:nav:inbox");
  expect(w.items.get(REMOTE)).toBe("good");
});

const PLAIN_HTTP = "Plain HTTP works only for an address on this network: a private IP address, a .local name or a name without a dot. Use https for this address.";

test("plain HTTP to an address beyond this network is refused on Pair, typed or linked, and nothing is kept", async () => {
  const w = world();
  w.files.set(SETTINGS, JSON.stringify({ askedService: true }));
  const app = await openApp(w);
  await app.waitFor("id:pair-button");
  // The app's runtime reads the odd spellings as Bun does: each is refused with the line, not with "does not answer".
  for (const address of ["example.com", "203.0.113.7:8766", "0x08080808", "http://[::ffff:8.8.8.8]", "http://8.8.8.8.."]) {
    await app.type("id:address", address);
    await app.type("id:token", "good");
    await app.press("id:pair-button");
    // The answer draws the page again, with empty fields.
    await app.waitUntil(() => app.value("id:address") === "");
    expect(app.texts()).toContain(PLAIN_HTTP);
  }
  await app.type("id:link", `operad://pair?url=${encodeURIComponent("http://example.com")}&token=good`);
  await app.press("id:pair-button");
  await app.waitUntil(() => app.value("id:link") === "");
  expect(app.texts()).toContain(PLAIN_HTTP);
  expect(w.items.size).toBe(0);
  expect(JSON.parse(w.files.get(SETTINGS) ?? "{}")).toEqual({ askedService: true });
});

test("a saved address beyond this network in plain HTTP gets no request: Pair says why and the token stays", async () => {
  const stored = "http://example.com";
  const w = world();
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, address: stored }));
  w.items.set(stored, "good");
  const sent: string[] = [];
  const app = await openApp(w, {
    network: {
      [`GET ${stored}/v1/projects`]: (request) => {
        sent.push(request.url);
        return { body: { projects: [] } };
      },
    },
  });
  await app.waitFor(`text:${PLAIN_HTTP}`);
  expect(app.shows("id:pair-button")).toBe(true);
  expect(sent).toEqual([]);
  expect(w.items.get(stored)).toBe("good");
});

for (const [given, address] of [
  ["mac.tail1.ts.net", "http://mac.tail1.ts.net"],
  ["100.64.0.2:8766", "http://100.64.0.2:8766"],
] as const) {
  test(`the desktop pairs with ${given} in plain HTTP, a tailnet address, and opens on it again`, async () => {
    const w = world();
    w.files.set(SETTINGS, JSON.stringify({ askedService: true }));
    w.takes.set(address, "good");
    const network = routes(w, address);
    const app = await openApp(w, { network });
    await app.waitFor("id:pair-button");
    await app.type("id:address", given);
    await app.type("id:token", "good");
    await app.press("id:pair-button");
    await app.waitFor("id:nav:inbox");
    expect(w.items.get(address)).toBe("good");
    expect(JSON.parse(w.files.get(SETTINGS) ?? "{}")).toEqual({ setupDone: [address], askedService: true, address });
    app.dispose();
    const again = await openApp(w, { network });
    await again.waitFor("id:nav:inbox");
  });
}

test("each task offers the actions its state allows", async () => {
  const w = world();
  w.files.set(SERVE, JSON.stringify({ url: LOCAL }));
  w.items.set(LOCAL, "t-local");
  const app = await openOn("tasks", w);
  await app.waitFor("text:task t1");
  // Pending: Done is direct, Run checks again & Close are in More.
  expect(app.shows("id:done:t1")).toBe(true);
  expect(app.shows("id:more:t1")).toBe(true);
  expect(app.shows("id:close:t1")).toBe(false);
  expect(app.shows("id:runChecksAgain:t1")).toBe(false);
  await app.press("id:more:t1");
  await app.waitFor("id:runChecksAgain:t1");
  expect(app.shows("id:close:t1")).toBe(true);
  await app.keyboard.press("escape");
  // Queued: Move to front & Close are in More, no Done.
  expect(app.shows("id:done:t2")).toBe(false);
  expect(app.shows("id:more:t2")).toBe(true);
  await app.press("id:more:t2");
  await app.waitFor("id:moveToFront:t2");
  expect(app.shows("id:close:t2")).toBe(true);
  await app.keyboard.press("escape");
  // Working: only More (Close), no Done.
  expect(app.shows("id:done:t3")).toBe(false);
  expect(app.shows("id:more:t3")).toBe(true);
  expect(app.shows("text:Running checks")).toBe(true);
  // Done: no actions at all (shown under Done filter).
  await app.press("id:filter:done");
  await app.waitFor("id:task:t4");
  expect(app.shows("id:more:t4")).toBe(false);
  expect(app.shows("id:close:t4")).toBe(false);
});

test("a task in review shows Working, in review, last bar current and Done offered as a secondary button", async () => {
  const w = world();
  w.files.set(SERVE, JSON.stringify({ url: LOCAL }));
  w.items.set(LOCAL, "t-local");
  w.tasks = [task("t5", "working", { step: "review" })];
  const app = await openOn("tasks", w);
  await app.waitFor("id:task:t5");
  expect(app.shows("id:group:working")).toBe(true);
  expect(app.shows("id:task:t5 >> text:in review")).toBe(true);
  expect(app.count("id:bar:done")).toBe(3);
  expect(app.count("id:bar:now")).toBe(1);
  expect(app.shows("id:done:t5")).toBe(true);
  // Secondary is a raised pill: lift with the lift shadow.
  expect(app.viewStyle("id:done:t5")?.backgroundColor).toBe("#ffffffff");
  expect(app.viewStyle("id:done:t5")?.boxShadow?.length).toBe(2);
  expect(app.shows("id:runChecksAgain:t5")).toBe(false);
  // Close is in the More menu, as for every task.
  await app.press("id:more:t5");
  await app.waitFor("id:close:t5");
  expect(app.shows("id:runChecksAgain:t5")).toBe(false);
  await app.keyboard.press("escape");
  // In the task view the state line says Working, in review and Done stays secondary.
  await app.press("id:open:t5");
  await app.waitFor("id:state-line:t5");
  expect(app.shows("id:state-line:t5 >> text:Working, in review")).toBe(true);
  expect(app.shows("id:done:t5")).toBe(true);
  // Secondary is a raised pill: lift with the lift shadow.
  expect(app.viewStyle("id:done:t5")?.backgroundColor).toBe("#ffffffff");
  expect(app.viewStyle("id:done:t5")?.boxShadow?.length).toBe(2);
  await app.press("id:more:t5");
  await app.waitFor("id:close:t5");
  expect(app.shows("id:runChecksAgain:t5")).toBe(false);
});

test("a Done refused for failed checks asks once more and confirms past them", async () => {
  const w = world();
  w.files.set(SERVE, JSON.stringify({ url: LOCAL }));
  w.items.set(LOCAL, "t-local");
  const line = 'task "t1" has not passed its checks on the latest work; a person can confirm to merge it without them';
  w.done = (body) => (body.includes("pastFailedChecks") ? { body: task("t1", "done") } : { status: 409, body: { message: line } });
  const app = await openOn("tasks", w);
  await app.waitFor("id:done:t1");
  await app.press("id:done:t1");
  await app.waitFor(`text:${line}`);
  await app.press("id:confirm:t1");
  await app.waitUntil(() => w.sentDone.length === 2);
  expect(w.sentDone.map((body) => JSON.parse(body) as unknown)).toEqual([{}, { pastFailedChecks: true }]);
});

test("a Done refused for another reason shows the line and no confirmation", async () => {
  const w = world();
  w.files.set(SERVE, JSON.stringify({ url: LOCAL }));
  w.items.set(LOCAL, "t-local");
  w.done = () => ({ status: 409, body: { message: 'the opener is not authorised to accept task "t1" as done' } });
  const app = await openOn("tasks", w);
  await app.waitFor("id:done:t1");
  await app.press("id:done:t1");
  await app.waitFor('text:the opener is not authorised to accept task "t1" as done');
  expect(app.shows("id:confirm:t1")).toBe(false);
});

test("the inbox's login link opens only when the server gave it and it is https", async () => {
  const w = world();
  w.files.set(SERVE, JSON.stringify({ url: LOCAL }));
  w.items.set(LOCAL, "t-local");
  w.inbox = [{ kind: "login", prompt: "Log in to the tailnet", url: "https://login.tailscale.com/a/1" }];
  const app = await openApp(w);
  await app.waitFor("text:Log in to the tailnet");
  await app.press("text:Open the link");
  await app.waitUntil(() => app.openedUrls().length === 1);
  expect(app.openedUrls()).toEqual(["https://login.tailscale.com/a/1"]);

  const plain = world();
  plain.files.set(SERVE, JSON.stringify({ url: LOCAL }));
  plain.items.set(LOCAL, "t-local");
  plain.inbox = [{ kind: "login", prompt: "Log in to the tailnet", url: "http://login.example/a/1" }];
  const other = await openApp(plain);
  await other.waitFor("text:Log in to the tailnet");
  expect(other.shows("text:Open the link")).toBe(false);
});

test("the tray shows how many things wait, read again every 30 seconds", async () => {
  const w = world();
  w.files.set(SERVE, JSON.stringify({ url: LOCAL }));
  w.items.set(LOCAL, "t-local");
  w.inbox = [{ kind: "task", task: task("t1", "pending") }];
  const app = await openApp(w);
  await app.waitUntil(() => w.trays.at(-1) === "1");
  w.inbox = [...w.inbox, { kind: "task", task: task("t9", "pending") }, { kind: "task", task: task("t8", "pending") }];
  await app.wait(30_000);
  await app.waitUntil(() => w.trays.at(-1) === "3");
});

test("a tray set that fails is caught and dropped, and the next change sets the icon again", async () => {
  const w = running();
  w.inbox = [{ kind: "task", task: task("t1", "pending") }];
  w.trayFails = 1;
  const app = await openApp(w);
  await app.waitUntil(() => w.trays.at(-1) === "1");
  expect(w.trays.at(-1)).toBe("1");
});

test("a click on the tray icon opens the panel under it, a second one closes it, and a choice in it closes it", async () => {
  const w = running();
  w.inbox = [{ kind: "task", task: task("t1", "pending") }];
  w.usage = [CLAUDE];
  const app = await openApp(w);
  await app.waitUntil(() => w.trays.at(-1) === "1 · 20%");
  const reads = w.usageReads;
  const icon = { bounds: { origin: { x: 600, y: 0 }, size: { width: 80, height: 24 } } };
  await app.host.send("tray-click", icon);
  await app.waitUntil(() => app.windowIds().includes("menubar-panel"));
  const state = app.window("menubar-panel").state();
  // It hangs under the icon: the card's top is the icon's bottom and a gap, the window starts the margin above it.
  expect(state?.bounds.origin.y).toBe(24);
  expect(state?.bounds.origin.x).toBe(640 - 408 / 2 - 24);
  expect(state?.bounds.size.width).toBe(408 + 2 * 24);
  // Opening the panel reads the usage again, and it shows what it has.
  await app.waitUntil(() => w.usageReads > reads);
  await app.waitFor("id:agent:claude");
  expect(app.shows("id:waiting:task:t1")).toBe(true);
  // When its content grows (a row opens its windows) the window grows with it, and its top edge stays under the icon.
  const before = app.window("menubar-panel").state()?.bounds;
  await app.press("id:agent:claude");
  await app.waitFor("id:bar:claude:5h");
  await app.waitUntil(() => (app.window("menubar-panel").state()?.bounds.size.height ?? 0) > (before?.size.height ?? 0));
  expect(app.window("menubar-panel").state()?.bounds.origin.y).toBe(24);
  await app.host.send("tray-click", icon);
  await app.waitUntil(() => !app.windowIds().includes("menubar-panel"));
  expect(app.windowIds()).toContain("main");
  // Choosing Settings opens the page in the main window and closes the panel.
  await app.host.send("tray-click", { bounds: { origin: { x: 600, y: 0 }, size: { width: 80, height: 24 } } });
  await app.waitFor("id:action:settings");
  await app.press("id:action:settings");
  await app.waitFor("id:section:language:item");
  expect(app.windowIds()).not.toContain("menubar-panel");
});

for (const scheme of ["light", "dark"] as const) {
  test(`${scheme}: the tray icon is drawn for the system's appearance, black on a light one and white on a dark one`, async () => {
    const w = running();
    const app = await openApp(w, { colorScheme: scheme });
    await app.waitUntil(() => w.trayIcons.length > 0);
    const icon = decodeURIComponent(w.trayIcons.at(-1) ?? "");
    expect(icon).toContain(scheme === "dark" ? "#ffffff" : "#000000");
    expect(icon).not.toContain(scheme === "dark" ? "#000000" : "#ffffff");
  });
}

test("Escape closes the panel; opening it does not bring the main window forward and closing it leaves the main window as it was", async () => {
  const w = running();
  w.inbox = [{ kind: "task", task: task("t1", "pending") }];
  const app = await openApp(w);
  await app.waitUntil(() => w.trays.at(-1) === "1");
  const icon = { bounds: { origin: { x: 600, y: 0 }, size: { width: 80, height: 24 } } };
  const main = () => app.window("main").state();
  const panel = () => app.window("menubar-panel").state();
  const before = main();
  expect(before?.focused).toBe(true);
  // Opening: the panel has the focus, the main window gives it up and does not move or change its mode.
  await app.host.send("tray-click", icon);
  await app.waitUntil(() => app.windowIds().includes("menubar-panel"));
  expect(panel()?.focused).toBe(true);
  expect(main()?.focused).toBe(false);
  expect(main()?.mode).toBe(before?.mode);
  expect(main()?.bounds).toEqual(before?.bounds);
  // Escape closes it, and the main window is as it was before.
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.windowIds().includes("menubar-panel"));
  expect(main()?.focused).toBe(before?.focused);
  expect(main()?.mode).toBe(before?.mode);
  expect(main()?.bounds).toEqual(before?.bounds);
  expect(main()?.visible).toBe(before?.visible);
  // The next click on the icon, at once, opens it again: Escape was the panel's own close.
  await app.host.send("tray-click", icon);
  await app.waitUntil(() => app.windowIds().includes("menubar-panel"));
});

test("a system that does not say where its icon is gets the native menu from a click", async () => {
  const w = running();
  const app = await openApp(w);
  await app.waitUntil(() => w.menus.length > 0);
  await app.host.send("tray-click", { bounds: null });
  expect(w.popups).toBe(1);
  expect(app.windowIds()).not.toContain("menubar-panel");
});

test("Settings in the menu bar opens the settings page in the main window", async () => {
  const w = running();
  const app = await openApp(w);
  await app.waitFor("id:nav:inbox");
  await app.host.send("tray-choose", { action: "open-settings" });
  await app.waitFor("id:section:language:item");
});

test("a row of a project's page opens the task's chat, read and then live, and Back says the project's name", async () => {
  const w = running();
  const app = await openOn("project:p1", w);
  await app.waitFor("id:open:t1");
  expect(app.spanStyle("id:title >> text:Alpha").fontSize).toBe(26);
  await app.press("id:open:t1");
  await app.waitFor("id:message:m1");
  await app.waitUntil(() => w.lastEventIds.length === 1);
  expect(w.lastEventIds).toEqual(["1"]);
  await app.press("id:back");
  await app.waitFor("id:tasks-filter");
});

test("a task's chat opened from a project's page tells the app when its stream is reconnecting", async () => {
  const w = running();
  w.chatStreams.set("chat-t1", { body: "" });
  const app = await openOn("project:p1", w);
  await app.press("id:open:t1");
  await app.waitFor("id:nav:server >> text:Reconnecting…");
});

const CLAUDE = {
  id: "claude",
  title: "Claude Max",
  windows: [
    { label: "5h", leftPercent: 60 },
    { label: "7d", leftPercent: 20 },
  ],
  stale: false,
};
const GROK = { id: "grok", title: "Grok", windows: [], stale: true, error: "grok is not logged in" };

function running(): World {
  const w = world();
  w.files.set(SERVE, JSON.stringify({ url: LOCAL }));
  w.items.set(LOCAL, "t-local");
  return w;
}

test("a waiting update is a row of the sidebar above Settings, on every page and in the 72px sidebar, and a press restarts", async () => {
  const w = running();
  const app = await openOn("inbox", w);
  await app.waitUntil(() => w.menus.length > 0);
  expect(app.shows("id:nav:update")).toBe(false);
  w.packageBuild = 12;
  await app.clock?.runFor(UPDATE_CHECK_MS);
  await app.waitFor("id:nav:update");
  expect(app.shows("id:nav:update >> text:Restart to update")).toBe(true);
  expect(app.shows("id:nav:update >> id:icon:update")).toBe(true);
  expect(app.shows("id:nav:update >> id:icon:arrow-down")).toBe(false);
  expect(labels(w.menus.at(-1) ?? [])).toContain("Restart to update");
  // Open: the outlined button of the board, its label mixed from ok and ink, weight 500, its icon 16 in ok.
  expect(app.layout("id:sidebar")?.width).toBe(196);
  expect(app.layout("id:nav:update")?.height).toBe(30);
  expect(app.layout("id:nav:update >> id:icon:update")).toMatchObject({ width: 16, height: 16 });
  expect(app.viewStyle("id:nav:update")?.backgroundColor).toBe("#1d7a4b24");
  expect(app.viewStyle("id:nav:update")?.cornerRadii).toEqual([8, 8, 8, 8]);
  expect(app.viewStyle("id:nav:update:line")?.boxShadow).toEqual([
    { x: 0, y: 0, blur: 0, spread: 1.5, color: "#1d7a4b8c", inset: true },
  ]);
  expect(app.viewStyle("id:nav:update:line")?.cornerRadii).toEqual([8, 8, 8, 8]);
  expect(app.spanStyle("id:nav:update >> text:Restart to update")).toMatchObject({
    color: "#1c583bff",
    fontSize: 13,
    fontWeight: 500,
  });
  // The same look from the tokens in a dark theme.
  await app.setColorScheme("dark");
  await app.waitUntil(() => app.spanStyle("id:nav:update >> text:Restart to update").color === "#93d4b5ff");
  expect(app.viewStyle("id:nav:update")?.backgroundColor).toBe("#62c79524");
  expect(app.viewStyle("id:nav:update:line")?.boxShadow).toEqual([
    { x: 0, y: 0, blur: 0, spread: 1.5, color: "#62c7958c", inset: true },
  ]);
  await app.setColorScheme("light");
  await app.waitUntil(() => app.spanStyle("id:nav:update >> text:Restart to update").color === "#1c583bff");
  const ringed = (): boolean => (app.viewStyle("id:nav:update")?.boxShadow ?? []).some((layer) => layer.color === "#35569eff");
  await app.hover("id:nav:update");
  expect(app.viewStyle("id:nav:update")?.backgroundColor).toBe("#1d7a4b3d");
  await app.hover("id:nav:settings");
  expect(app.viewStyle("id:nav:update")?.backgroundColor).toBe("#1d7a4b24");
  // The open row takes the keyboard's focus ring too.
  expect(ringed()).toBe(false);
  for (let tabs = 0; tabs < 60 && !ringed(); tabs += 1) await app.keyboard.press("Tab");
  expect(ringed()).toBe(true);
  await app.keyboard.press("Tab");
  expect(ringed()).toBe(false);
  const row = box(app, "id:nav:update");
  const settings = box(app, "id:nav:settings");
  const scroll = box(app, "id:sidebar-scroll");
  expect(row.y + row.height <= settings.y).toBe(true);
  expect(settings.y - (row.y + row.height)).toBe(2);
  expect(scroll.y + scroll.height <= row.y).toBe(true);
  for (const page of ["tasks", "terminal", "wiki", "settings"]) {
    await app.press(`id:nav:${page}`);
    expect(app.shows("id:nav:update")).toBe(true);
  }
  await app.press("id:sidebar-toggle");
  await app.waitUntil(() => app.layout("id:sidebar")?.width === 72);
  expect(app.shows("id:nav:update >> text:Restart to update")).toBe(false);
  expect(app.accessibility("id:nav:update")?.label).toBe("Restart to update");
  // Closed: the icon alone, 17 in ok, in a 40 by 34 row with the same fill and line.
  expect(app.layout("id:nav:update")).toMatchObject({ width: 40, height: 34 });
  expect(app.layout("id:nav:update >> id:icon:update")).toMatchObject({ width: 17, height: 17 });
  expect(app.viewStyle("id:nav:update")?.backgroundColor).toBe("#1d7a4b24");
  expect(app.viewStyle("id:nav:update")?.cornerRadii).toEqual([8, 8, 8, 8]);
  expect(app.viewStyle("id:nav:update:line")?.boxShadow).toEqual([
    { x: 0, y: 0, blur: 0, spread: 1.5, color: "#1d7a4b8c", inset: true },
  ]);
  await app.hover("id:nav:update");
  expect(app.viewStyle("id:nav:update")?.backgroundColor).toBe("#1d7a4b3d");
  await app.clock?.runFor(1_000);
  await app.waitFor("text:Restart to update");
  expect(w.restarts).toBe(0);
  // It has not taken the focus. Tab reaches it: its focus ring shows in now like the other rows, and Return presses it.
  expect(ringed()).toBe(false);
  for (let tabs = 0; tabs < 60 && !ringed(); tabs += 1) await app.keyboard.press("Tab");
  expect(ringed()).toBe(true);
  await app.keyboard.press("Enter");
  await app.waitUntil(() => w.restarts === 1);
});

test("the menu bar's native menu has the waiting items and the three entries; the usage is in the panel", async () => {
  const w = running();
  w.inbox = [{ kind: "task", task: task("t1", "pending") }];
  w.usage = [CLAUDE, GROK];
  const app = await openApp(w);
  await app.waitUntil(() => w.trays.at(-1) === "1 · 20%");
  const menu = w.menus.at(-1) ?? [];
  expect(labels(menu)).toEqual(["task t1", "—", "Open operad", "Settings", "Quit operad"]);
  expect(menu.at(-1)?.role).toBe("quit");
});

test("the menu bar reads the usage again every 5 minutes on the app's clock, and when the app is reopened", async () => {
  const w = running();
  w.usage = [CLAUDE];
  const app = await openApp(w);
  await app.waitUntil(() => w.trays.at(-1) === "20%");
  const first = w.usageReads;
  w.usage = [{ ...CLAUDE, windows: [{ label: "7d", leftPercent: 15 }] }];
  await app.wait(4 * 60_000);
  expect(w.usageReads).toBe(first);
  await app.wait(60_000);
  await app.waitUntil(() => w.trays.at(-1) === "15%");
  expect(w.usageReads).toBe(first + 1);
  await app.reopen();
  await app.waitUntil(() => w.usageReads === first + 2);
});

test("Wiki is in the sidebar under Terminal, with the book icon, and opens the wiki the server reads", async () => {
  const app = await openApp(running());
  await app.waitFor("id:nav:wiki");
  const terminal = app.layout("id:nav:terminal");
  const wiki = app.layout("id:nav:wiki");
  expect((wiki?.y ?? 0) > (terminal?.y ?? Number.POSITIVE_INFINITY)).toBe(true);
  await app.press("id:nav:wiki");
  await app.waitFor("text:The wiki is empty");
  expect(app.accessibility("id:nav:wiki")?.selected).toBe(true);
});

test("the Terminal page shows the output, and Esc, Ctrl+C, Shift+Tab, a paste and Chinese text reach the shell in order", async () => {
  const w = running();
  w.terminals = [terminal("x1", { project: "p1", command: "bash" })];
  w.streams.set("x1", { body: sse({ type: "output", data: "ready$ " }), open: true });
  const app = await openApp(w);
  await app.press("id:nav:terminal");
  await app.waitFor("text:bash · p1");
  await app.waitUntil(() => app.texts().some((line) => line.includes("ready$")));
  await app.type("id:screen:x1", "ls\r");
  await app.keyboard.press("escape");
  await app.keyboard.press("ctrl+c");
  await app.keyboard.press("shift+tab");
  await app.paste("id:screen:x1", { text: "echo pasted" });
  await app.type("id:screen:x1", "你好");
  const typed = ["l", "s", "\r", "\u001b", "\u0003", "\u001b[Z", "echo pasted", "你", "好"];
  await app.waitUntil(() => (w.sent.get("input:x1") ?? []).length === typed.length);
  expect((w.sent.get("input:x1") ?? []).map((body) => (JSON.parse(body) as { data: string }).data)).toEqual(typed);
  // Its size follows the view, not the 80 by 24 it started at.
  const sizes = (w.sent.get("resize:x1") ?? []).map((body) => JSON.parse(body) as { cols: number; rows: number });
  expect(sizes.length).toBe(1);
  expect(sizes[0]?.cols === 80 && sizes[0]?.rows === 24).toBe(false);
});

test("the Terminal page: a tab is 30px tall with radius 8 and a round close button, the screen 26px in", async () => {
  const w = running();
  w.terminals = [terminal("x1", { project: "p1", command: "bash" })];
  w.streams.set("x1", { body: sse({ type: "output", data: "ready$ " }), open: true });
  const app = await openApp(w);
  await app.press("id:nav:terminal");
  await app.waitFor("id:tabcell:x1");
  expect(app.layout("id:tabcell:x1")?.height).toBe(30);
  expect(app.viewStyle("id:tabcell:x1")?.cornerRadii).toEqual([8, 8, 8, 8]);
  expect(app.viewStyle("id:tabcell:x1")?.backgroundColor).toBe("#efeff3ff");
  expect(app.viewStyle("id:close:x1")?.cornerRadii).toEqual([9999, 9999, 9999, 9999]);
  expect(app.layout("id:close:x1")?.width).toBe(24);
  await app.waitFor("id:screen:x1");
  // The screen sits 26px in from the sides and 6px from the top of its area, as the board has it.
  const pad = app.layout("id:screen-pad");
  const screen = app.layout("id:screen:x1");
  expect(pad !== null && screen !== null && [screen.x - pad.x, screen.y - pad.y]).toEqual([26, 6]);
  // The tab bar's right end stands 12 in from the sheet's edge line.
  const sheet = box(app, "id:sheet");
  const add = box(app, "id:new-terminal");
  expect(sheet.x + sheet.width - 1 - (add.x + add.width)).toBe(12);
});

test("language: a terminal stream stopped at an event over 16 MiB says so in Chinese", async () => {
  const w = running();
  w.terminals = [terminal("x1")];
  w.streams.set("x1", { body: `data: ${"a".repeat(16 * 1024 * 1024)}` });
  const app = await openApp(w, { languages: ["zh-CN"] });
  await app.press("id:nav:terminal");
  await app.waitFor("text:收到的一条数据超过 16 MiB，已停止读取");
  expect(app.texts()).not.toContain("an event of the stream is larger than 16 MiB");
});

test("an ended terminal keeps its tab and output, across pages, until it is closed; closing it asks nothing of the server", async () => {
  const w = running();
  w.terminals = [terminal("x1")];
  w.streams.set("x1", { body: sse({ type: "output", data: "last words" }), parts: [{ body: sse({ type: "exit", exitCode: 2 }), delay: 10 }] });
  const app = await openApp(w);
  await app.press("id:nav:terminal");
  // The server drops a terminal once its end was read.
  w.terminals = [];
  await app.waitFor("text:Login shell · Home folder · ended (exit code 2)");
  await app.press("id:nav:inbox");
  await app.press("id:nav:terminal");
  await app.waitFor("text:Login shell · Home folder · ended (exit code 2)");
  await app.waitUntil(() => app.texts().some((line) => line.includes("last words")));
  await app.press("id:close:x1");
  await app.waitFor("text:Nothing here");
  expect(w.sent.get("close:x1")).toBeUndefined();
});

test("starts a terminal in a project with a command, and closes a running one on the server", async () => {
  const w = running();
  w.streams.set("x2", { body: "", open: true });
  const app = await openApp(w);
  await app.press("id:nav:terminal");
  await app.waitFor("text:Nothing here");
  // The form is a popover: New terminal opens it, its Command choice shows the field, its own New terminal starts.
  await app.press("id:new-terminal");
  await app.waitFor("id:where:p1");
  await app.press("id:where:p1");
  await app.press("id:mode:command");
  await app.type("id:command", " bun test ");
  await app.press("id:start-terminal");
  await app.waitFor("text:bun test · p1");
  expect((w.sent.get("start") ?? []).map((body) => JSON.parse(body) as unknown)).toEqual([{ cols: 80, rows: 24, project: "p1", command: "bun test" }]);
  w.terminals = [];
  await app.press("id:close:x2");
  await app.waitFor("text:Nothing here");
  expect(w.sent.get("close:x2")).toEqual([""]);
});

test("the Terminal page shows the server's refusal", async () => {
  const w = running();
  w.terminals = { status: 403, body: { message: "terminals work only from the computer the server runs on" } };
  const app = await openApp(w);
  await app.press("id:nav:terminal");
  await app.waitFor("text:terminals work only from the computer the server runs on");
});

test("a task done from the inbox leaves the menu bar's count at once, without waiting for the next read", async () => {
  const w = running();
  w.inbox = [{ kind: "task", task: task("t1", "pending") }];
  const app = await openApp(w);
  await app.waitUntil(() => w.trays.at(-1) === "1");
  await app.waitFor("id:done:t1");
  await app.press("id:done:t1");
  // The server would still list it: only the inbox page's own change can clear the count.
  await app.waitUntil(() => w.trays.at(-1) === "");
});

// --- The settled design (desktop/design), in each of the four themes ---------

const THEMES = `${HOME}/Library/Application Support/operad-desktop/themes`;

/** Each built-in theme: how desktop.json chooses it, the appearance it shows in, and its glass ground, sheet, hov, ink and reading face. */
const FOUR = [
  { id: "light", wash: "#f4f4f68f", lift: "#ffffffff", menu: "#ffffffff", well: "#efeff3ff", scheme: "light", choice: undefined, ground: "#e7e7ecff", glass: "#e7e7ecad", sheet: "#f9f9fbff", edge: "#e2e2e8ff", fill: "#efeff3ff", hov: "#dadae1ff", ink: "#1a1a1eff", mid: "#4d4d56ff", weak: "#5b5b65ff", now: "#35569eff", ok: "#1d7a4bff", err: "#c3242cff", read: "Geist" },
  { id: "dark", wash: "#09090b8c", lift: "#212126ff", menu: "#27272dff", well: "#111114ff", scheme: "dark", choice: undefined, ground: "#09090bff", glass: "#09090bad", sheet: "#1c1c21ff", edge: "#2b2b32ff", fill: "#282830ff", hov: "#222228ff", ink: "#ededf0ff", mid: "#bebec7ff", weak: "#9d9da7ff", now: "#8faef0ff", ok: "#62c795ff", err: "#f58086ff", read: "Geist" },
  { id: "paper", wash: "#f4f1eb8f", lift: "#fffdf9ff", menu: "#fffdf9ff", well: "#f3ece0ff", scheme: "light", choice: { light: "paper", dark: "paper-dark" }, ground: "#e7dfd2ff", glass: "#e7dfd2ad", sheet: "#fbf8f2ff", edge: "#e2d9caff", fill: "#f3ece0ff", hov: "#d9cebbff", ink: "#2b2722ff", mid: "#54493eff", weak: "#5f5446ff", now: "#9a4a2bff", ok: "#3f6b45ff", err: "#a33a2aff", read: "Newsreader" },
  { id: "paper-dark", wash: "#0d0b098c", lift: "#28231dff", menu: "#2f2922ff", well: "#15110eff", scheme: "dark", choice: { light: "paper", dark: "paper-dark" }, ground: "#0d0b09ff", glass: "#0d0b09ad", sheet: "#231e19ff", edge: "#3a3229ff", fill: "#302921ff", hov: "#2b251dff", ink: "#e8e0d4ff", mid: "#c8baa6ff", weak: "#ac9e8bff", now: "#d08a63ff", ok: "#8fbf98ff", err: "#e88a78ff", read: "Newsreader" },
] as const;

function themed(choice: unknown): World {
  const w = running();
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, ...(choice === undefined ? {} : { theme: choice }) }));
  return w;
}

for (const theme of FOUR) {
  test(`${theme.id}: the glass sidebar, one sheet, grouped list rows, title face and active sidebar item`, async () => {
    const w = themed(theme.choice);
    w.inbox = [{ kind: "task", task: task("t1", "pending", { reason: "Waiting for acceptance" }) }];
    const app = await openApp(w, { colorScheme: theme.scheme });
    await app.waitFor("id:done:t1");
    await app.waitUntil(() => app.viewStyle("id:sheet")?.backgroundColor === theme.sheet);
    expect(app.viewStyle("id:root")?.backgroundColor).toBe(theme.glass);
    expect(app.viewStyle("id:sidebar")?.backgroundColor).toBeUndefined();
    expect(app.viewStyle("id:sheet")?.borderWidths).toEqual([1, 1, 1, 1]);
    expect(app.viewStyle("id:sheet")?.cornerRadii).toEqual([20, 20, 20, 20]);
    expect(app.spanStyle("id:detail >> text:task t1").fontFamily?.startsWith(theme.read)).toBe(true);
    expect(app.spanStyle("id:list >> text:Inbox").fontFamily?.startsWith("Geist")).toBe(true);
    // Inbox groups under project name and shows list count.
    expect(app.shows("id:inbox-group:Alpha")).toBe(true);
    expect(app.shows("id:list-count")).toBe(true);
    // Selected list row: radius 12, raised on the sheet (lift with its shadow, no outline, no well), 14px/500 title.
    expect(app.viewStyle("id:row:task:t1")?.cornerRadii).toEqual([12, 12, 12, 12]);
    expect(app.viewStyle("id:row:task:t1")?.borderWidths ?? [0, 0, 0, 0]).toEqual([0, 0, 0, 0]);
    expect(app.viewStyle("id:row:task:t1")?.backgroundColor).toBe(theme.lift);
    expect(app.viewStyle("id:row:task:t1")?.boxShadow?.length).toBeGreaterThan(0);
    expect(app.spanStyle("id:row:task:t1 >> text:task t1").fontSize).toBe(14);
    expect(app.spanStyle("id:row:task:t1 >> text:task t1").fontWeight).toBe(500);
    // Current sidebar item is marked with hov fill, weight 500, ink text.
    expect(app.viewStyle("id:nav:inbox")?.backgroundColor).toBe(theme.hov);
    expect(app.spanStyle("id:nav:inbox >> text:Inbox").fontWeight).toBe(500);
    expect(app.spanStyle("id:nav:inbox >> text:Inbox").color).toBe(theme.ink);
    expect(app.count("id:steps:t1")).toBe(2);
  });

  test(`${theme.id}: Tasks is a table grouped by state with four step bars and stays marked in sidebar when a task opens`, async () => {
    const w = themed(theme.choice);
    const app = await openOn("tasks", w, { colorScheme: theme.scheme });
    await app.waitFor("id:group:pending");
    expect(["pending", "working", "queued", "done"].map((state) => app.shows(`id:group:${state}`))).toEqual([true, true, true, false]);
    expect(app.layout("id:task:t1")?.height).toBeGreaterThanOrEqual(50);
    expect(app.count("id:bar:done")).toBeGreaterThan(0);
    expect(app.layout("id:sidebar")?.width).toBe(196);
    expect(app.viewStyle("id:nav:tasks")?.backgroundColor).toBe(theme.hov);
    expect(app.spanStyle("id:nav:tasks >> text:Tasks").fontWeight).toBe(500);
    // Opening a task keeps Tasks marked in the sidebar.
    await app.press("id:open:t1");
    await app.waitFor("id:back");
    expect(app.viewStyle("id:nav:tasks")?.backgroundColor).toBe(theme.hov);
    expect(app.spanStyle("id:nav:tasks >> text:Tasks").fontWeight).toBe(500);
    expect(app.spanStyle("id:nav:tasks >> text:Tasks").color).toBe(theme.ink);
    // Every other page marks its own sidebar item in all four themes.
    await app.press("id:nav:terminal");
    await app.waitFor("id:new-terminal");
    expect(app.viewStyle("id:nav:terminal")?.backgroundColor).toBe(theme.hov);
    expect(app.spanStyle("id:nav:terminal >> text:Terminal").fontWeight).toBe(500);
    await app.press("id:nav:project:p1");
    await app.waitFor("id:tasks-filter");
    expect(app.viewStyle("id:nav:project:p1")?.backgroundColor).toBe(theme.hov);
    expect(app.spanStyle("id:nav:project:p1 >> text:Alpha").fontWeight).toBe(500);
    await app.press("id:nav:bot:b1");
    await app.waitFor("id:bot-menu:b1");
    expect(app.viewStyle("id:nav:bot:b1")?.backgroundColor).toBe(theme.hov);
    expect(app.spanStyle("id:nav:bot:b1 >> text:Scout").fontWeight).toBe(500);
  });
}

for (const theme of FOUR) {
  test(`${theme.id}: a run of steps draws its folded line, opened rail, failed call and refusal in the theme's colors`, async () => {
    const w = themed(theme.choice);
    const stepsTask = task("t-steps", "done", { title: "Show steps" });
    w.tasks = [stepsTask];
    const thought = ["Line one.", "Line two.", "Line three.", "Line four.", "Line five."].join("\n");
    w.chats.set("chat-t-steps", chat({
      id: "chat-t-steps",
      kind: "task",
      owner: "t-steps",
      agent: "pi",
      task: stepsTask,
      messages: [
        message("m1", "Do the work", { from: "person", time: 1_000_000 }),
        message("m2", "Done.", { items: [
            { kind: "thinking", text: thought },
            { kind: "tool", name: "run_command", summary: "bun test", result: "failed", error: "boom" },
            { kind: "tool", name: "run_command", summary: "security find-generic-password", result: "refused", reason: "not allowed" },
          ], time: 1_060_000 }),
      ],
      lastEventId: "2",
    }));
    const app = await openOn("tasks", w, { colorScheme: theme.scheme });
    await app.waitFor("id:filter:done");
    await app.press("id:filter:done");
    await app.waitFor("id:open:t-steps");
    await app.press("id:open:t-steps");
    await app.waitFor("id:run:1:0");
    expect(app.viewStyle("id:run:1:0")?.backgroundColor).toBe(theme.sheet);
    expect(app.spanStyle("id:run:1:0 >> text:3 steps").color).toBe(theme.mid);
    expect(app.spanStyle("id:run:1:0 >> text:1 failed").color).toBe(theme.err);
    expect(app.spanStyle("id:run:1:0 >> text:1 refused").color).toBe(theme.err);
    expect(app.spanStyle("id:refused:1:0:2 >> text:refused").color).toBe(theme.err);
    expect(app.spanStyle("id:refused:1:0:2 >> text:not allowed").color).toBe(theme.ink);
    await app.press("id:run:1:0");
    await app.waitFor("id:run:1:0:list");
    expect(app.spanStyle("id:thought:1:0:0 >> text:Thinking").color).toBe(theme.weak);
    expect(app.spanStyle("id:thought:1:0:0 >> text:Line one.").color).toBe(theme.mid);
    expect(app.spanStyle("id:call:1:0:1 >> text:bun test").color).toBe(theme.ink);
    expect(app.spanStyle("text:boom").color).toBe(theme.err);
  });
}

for (const theme of FOUR) {
  test(`${theme.id}: an opened task uses the 760px centred column, a two-line title, and a scrolling header under a top bar that gains the edge line`, async () => {
    const w = themed(theme.choice);
    const longTitle = "Stop tests wait for the process to be gone and get their bound back; the real serve stop is tested again and again and once more";
    expect(longTitle.length).toBeGreaterThanOrEqual(120);
    const opened = task("t-scroll", "pending", { title: longTitle, reason: "waiting for acceptance" });
    const messages = Array.from({ length: 20 }, (_, index) => message(`m${index + 1}`, `Message ${index + 1}: a long task chat.`, { from: index % 2 === 0 ? "person" : "agent", time: 1_000_000 + index * 60_000 }));
    w.tasks = [opened];
    w.chats.set("chat-t-scroll", chat({
      id: "chat-t-scroll",
      kind: "task",
      owner: "t-scroll",
      task: opened,
      messages,
      lastEventId: "1",
    }));
    w.taskDetails.set("t-scroll", taskDetail(opened));
    const app = await openOn("tasks", w, { colorScheme: theme.scheme });
    await app.waitFor("id:open:t-scroll");
    await app.press("id:open:t-scroll");
    await app.waitFor("id:title");
    // Title wraps to at most two lines inside the 760px column, centred in the sheet.
    const wrap = app.layout("id:title-wrap");
    const title = app.layout("id:title");
    const list = app.layout("id:messages");
    expect(wrap !== null && wrap.width === 760).toBe(true);
    expect(title !== null && title.height > 40 && title.height <= 75).toBe(true);
    expect(wrap !== null && list !== null && Math.abs(wrap.x + wrap.width / 2 - (list.x + list.width / 2)) <= 1).toBe(true);
    // The long chat opens at its newest message: the title is out of view, so the
    // top bar shows the title, step bar and state word, with the theme's edge line.
    await app.waitFor("id:toolbar-title");
    expect(app.shows("id:toolbar-task")).toBe(true);
    expect(app.shows("id:toolbar-task >> text:" + longTitle)).toBe(true);
    expect(app.spanStyle("id:toolbar-title >> text:" + longTitle).fontSize).toBe(14);
    expect(app.spanStyle("id:toolbar-title >> text:" + longTitle).fontWeight).toBe(600);
    expect(app.spanStyle("id:toolbar-title >> text:" + longTitle).color).toBe(theme.ink);
    expect(app.shows("id:toolbar-task >> text:Pending")).toBe(true);
    expect(app.shows("id:toolbar >> id:steps:t-scroll")).toBe(true);
    expect(app.viewStyle("id:toolbar")?.borderWidths).toEqual([0, 0, 1, 0]);
    expect(app.viewStyle("id:toolbar")?.borderColors?.[2]).toBe(theme.edge);
    const field = app.layout("id:message-field");
    expect(field !== null && field.clipped === false).toBe(true);
    // Scrolling back to the title returns the first form, with no line under the top bar.
    await toTop(app);
    await app.waitUntil(() => app.layout("id:title")?.clipped === false);
    await app.waitUntil(() => !app.shows("id:toolbar-title"));
    expect(app.shows("id:id:t-scroll")).toBe(true);
    expect(app.viewStyle("id:toolbar")?.borderWidths).toBeUndefined();
    const fieldAgain = app.layout("id:message-field");
    expect(fieldAgain !== null && field !== null && fieldAgain.y === field.y && fieldAgain.clipped === false).toBe(true);
  });
}

test("the Inbox with nothing waiting has no list column and shows working tasks (or only two lines when none work)", async () => {
  const w = running();
  const app = await openApp(w);
  await app.waitFor("id:inbox-empty");
  expect(app.shows("id:list")).toBe(false);
  expect(app.shows("id:inbox-empty >> text:Nothing waits for you")).toBe(true);
  expect(app.shows("text:Nothing here")).toBe(false);
  await app.waitFor("id:inbox-working");
  expect(app.shows("id:task:t3")).toBe(true);
  // Opening a working task from empty Inbox gives a back control to Inbox.
  await app.press("id:open:t3");
  await app.waitFor("id:back");
  expect(app.shows("id:back >> text:Inbox")).toBe(true);
  await app.press("id:back");
  await app.waitFor("id:inbox-empty");

  // With nothing working either, only Inbox and the new line of the empty Inbox ("Nothing waits for you") stay.
  const quiet = running();
  quiet.tasks = [];
  const emptyApp = await openApp(quiet);
  await emptyApp.waitFor("id:inbox-empty");
  expect(emptyApp.shows("id:inbox-empty >> text:Nothing waits for you")).toBe(true);
  expect(emptyApp.shows("text:Nothing here")).toBe(false);
  expect(emptyApp.shows("id:inbox-working")).toBe(false);
  // The Inbox's line is its own: the Tasks page's empty list keeps "Nothing here".
  await emptyApp.press("id:nav:tasks");
  await emptyApp.waitFor("text:Nothing here");
  expect(emptyApp.shows("text:Nothing waits for you")).toBe(false);
});

test("the empty Inbox says its line in Chinese, with and without working tasks", async () => {
  for (const working of [true, false]) {
    const w = running();
    if (!working) w.tasks = [];
    const app = await openApp(w, { languages: ["zh-CN"] });
    await app.waitFor("id:inbox-empty");
    expect(app.shows("id:inbox-empty >> text:没有等你处理的事")).toBe(true);
    expect(app.shows("text:这里没有内容")).toBe(false);
  }
});

test("the narrow window: icons only, the list alone, back from Inbox, and a project's tasks", async () => {
  const w = running();
  w.inbox = [{ kind: "task", task: task("t1", "pending") }];
  const app = await openApp(w, { width: 700 });
  await app.waitFor("id:row:task:t1");
  expect(app.layout("id:sidebar")?.width).toBe(72);
  expect(app.accessibility("id:sidebar-toggle")?.label).toBe("Show sidebar");
  expect(app.shows("id:dot:nav:inbox")).toBe(true);
  expect(app.shows("id:initial:nav:project:p1 >> text:A")).toBe(true);
  expect(app.shows("text:Tasks")).toBe(false);
  expect(app.shows("id:detail")).toBe(false);
  await app.press("id:row:task:t1");
  await app.waitFor("id:back");
  expect(app.shows("id:row:task:t1")).toBe(false);
  await app.press("id:back");
  await app.waitFor("id:row:task:t1");

  // A project's page is one page at any width: its tasks, with no list and sheet.
  await app.press("id:nav:project:p1");
  await app.waitFor("id:task:t1");
  expect(app.shows("id:detail")).toBe(false);
  expect(app.shows("id:back")).toBe(false);
});

test("first open asks in the board's words", async () => {
  const w = world();
  w.answer = "no";
  const app = await openApp(w);
  await app.waitFor("id:link");
  expect(w.askedWith).toBe("Keep operad running on this computer?");
});

test("a person's theme file extends a built-in theme; the window follows the system's appearance", async () => {
  const w = running();
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, theme: { light: "dawn", dark: "dark" } }));
  w.files.set(`${THEMES}/theme.schema.json`, "{}");
  w.files.set(
    `${THEMES}/dawn.tokens`,
    JSON.stringify({ $extensions: { "io.operad.desktop": { extends: "light" } }, color: { sheet: { $value: "#FFFDF8" } } }),
  );
  const app = await openApp(w);
  await app.waitFor("id:nav:inbox");
  await app.waitUntil(() => app.viewStyle("id:sheet")?.backgroundColor === "#fffdf8ff");
  await app.setColorScheme("dark");
  await app.waitUntil(() => app.viewStyle("id:sheet")?.backgroundColor === "#1c1c21ff");
  expect(app.shows("id:theme-problem")).toBe(false);
});

test("a theme file that fails is refused with one line, and the built-in theme stays", async () => {
  const w = running();
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, theme: { light: "dim" } }));
  w.files.set(`${THEMES}/dim.tokens`, JSON.stringify({ $extensions: { "io.operad.desktop": { extends: "light" } }, color: { weak: { $value: "#A0A0A8" } } }));
  const app = await openApp(w);
  await app.waitFor("text:dim.tokens: weak on ground is 2.10:1, below 4.5:1");
  expect(app.viewStyle("id:sheet")?.backgroundColor).toBe("#f9f9fbff");
});

test("the Terminal page sits on the sheet and its screen takes the theme's colors", async () => {
  const w = themed({ light: "paper", dark: "paper-dark" });
  w.terminals = [terminal("x1")];
  w.streams.set("x1", { body: sse({ type: "output", data: "hi" }) });
  const app = await openOn("terminal", w);
  await app.waitFor("id:screen:x1");
  expect(app.viewStyle("id:screen:x1")?.backgroundColor).toBe("#fbf8f2ff");
});

test("a long Inbox list and a long Tasks list scroll to their last row", async () => {
  const w = running();
  const many = Array.from({ length: 40 }, (_, index) => task(`t${index + 1}`, "pending", { title: `task t${index + 1}` }));
  w.inbox = many.map((entry) => ({ kind: "task", task: entry }));
  w.tasks = many;
  const app = await openApp(w);
  await app.waitFor("id:row:task:t1");
  expect(app.shows("id:row:task:t40")).toBe(false);
  await app.scroll("id:list-scroll", 10_000);
  await app.waitUntil(() => app.layout("id:row:task:t40")?.clipped === false);

  await app.press("id:nav:tasks");
  await app.waitFor("id:task:t1");
  expect(app.shows("id:task:t40")).toBe(false);
  await app.scroll("id:tasks-scroll", 10_000);
  await app.waitUntil(() => app.layout("id:task:t40")?.clipped === false);
});

test("a project's page lists its own tasks, and a bot's page and Tasks list the bot's", async () => {
  const w = running();
  w.tasks = [task("t1", "pending"), task("t8", "working", { title: "the bot's own", owner: { type: "bot", id: "b1" } })];
  const app = await openOn("project:p1", w);
  await app.waitFor("id:group:pending");
  expect(tasksReads(app, "project=p1")).toBeGreaterThan(0);
  await app.press("id:nav:bot:b1");
  await app.waitFor("id:bot-row:task:t8");
  expect(app.shows("id:bot-column >> id:group:tasks >> text:Tasks")).toBe(true);
  await app.press("id:bot-menu:b1");
  await app.press("id:bot-menu:b1:tasks");
  await app.waitFor("id:group:working");
});

// --- Fixes from the owner's screenshots and design commit f7fe18f ------------

for (const theme of [FOUR[1], FOUR[2]] as const) {
  test(`${theme.id}: way back from a task (chevron, Escape, cmd-[, sidebar) keeps filter and scroll position`, async () => {
    const w = themed(theme.choice);
    w.tasks = Array.from({ length: 30 }, (_, index) => task(`t${index + 1}`, "done", { title: `done item ${index + 1}` }));
    const app = await openOn("tasks", w, { colorScheme: theme.scheme });
    await app.waitFor("id:filter:done");
    await app.press("id:filter:done");
    await app.waitFor("id:task:t1");
    await app.scroll("id:tasks-scroll", 10_000);
    await app.waitUntil(() => app.layout("id:task:t30")?.clipped === false);

    // 1. Open task and return with chevron back button.
    await app.press("id:open:t30");
    await app.waitFor("id:back");
    expect(app.shows("id:back >> text:Tasks")).toBe(true);
    expect(app.shows("id:id:t30")).toBe(true);
    await app.press("id:back");
    await app.waitFor("id:task:t30");
    expect(app.accessibility("id:filter:done")?.selected).toBe(true);
    await app.waitUntil(() => app.layout("id:task:t30")?.clipped === false);

    // 2. Open task and return with Escape.
    await app.press("id:open:t30");
    await app.waitFor("id:back");
    await app.keyboard.press("escape");
    await app.waitFor("id:task:t30");
    expect(app.accessibility("id:filter:done")?.selected).toBe(true);

    // 3. Open task and return with cmd-[.
    await app.press("id:open:t30");
    await app.waitFor("id:back");
    await app.keyboard.press("mod+[");
    await app.waitFor("id:task:t30");
    expect(app.accessibility("id:filter:done")?.selected).toBe(true);

    // 4. Open task and return by clicking the active Tasks sidebar item.
    await app.press("id:open:t30");
    await app.waitFor("id:back");
    await app.press("id:nav:tasks");
    await app.waitFor("id:task:t30");
  });

  test(`${theme.id}: Close is only in the More menu and confirms with the risk notice`, async () => {
    const w = themed(theme.choice);
    const app = await openOn("tasks", w, { colorScheme: theme.scheme });
    await app.waitFor("id:open:t1");
    await app.press("id:open:t1");
    await app.waitFor("id:more:t1");
    expect(app.shows("id:close:t1")).toBe(false);
    expect(app.shows("id:done:t1")).toBe(true);
    await app.press("id:more:t1");
    await app.waitFor("id:close:t1");
    await app.press("id:close:t1");
    await app.waitFor("id:risk-close:t1");
    expect(app.shows("text:A closed task cannot be opened again.")).toBe(true);
    // Done is hidden while the risk notice shows, and Cancel restores it.
    expect(app.shows("id:done:t1")).toBe(false);
    expect(w.sentClose).toEqual([]);
    await app.press("id:cancel-close:t1");
    await app.waitFor("id:done:t1");
    expect(app.shows("id:risk-close:t1")).toBe(false);
    // Confirming closes the task.
    await app.press("id:more:t1");
    await app.waitFor("id:close:t1");
    await app.press("id:close:t1");
    await app.waitFor("id:confirm-close:t1");
    await app.press("id:confirm-close:t1");
    await app.waitUntil(() => w.sentClose.length === 1);
    expect(w.sentClose).toEqual(["t1"]);
  });

  test(`${theme.id}: Tasks table fits a 60-character title at 1280px, shows short model without queue, and drops model then id when narrow`, async () => {
    const title60 = "Implement the glass sidebar, one sheet and polished list row";
    expect(title60.length).toBe(60);
    const w = themed(theme.choice);
    w.tasks = [
      task("261217-xpwm", "pending", {
        title: title60,
        queue: "work-queue",
        model: "openrouter/deepseek/deepseek-v4.1-flash",
      }),
    ];
    const app = await openOn("tasks", w, { width: 1280, colorScheme: theme.scheme });
    await app.waitFor("id:title:261217-xpwm");
    const box = app.layout("id:title:261217-xpwm");
    expect(box !== null && box.width >= 400 && !box.clipped).toBe(true);
    expect(app.shows(`text:${title60}`)).toBe(true);
    expect(app.shows("text:deepseek-v4.1-flash")).toBe(true);
    expect(app.shows("text:work-queue")).toBe(false);
    expect(app.shows("id:col-id:261217-xpwm")).toBe(true);
    expect(app.shows("id:col-model:261217-xpwm")).toBe(true);

    // Narrow enough to drop model first, keeping id.
    await app.setViewport(780, 800);
    await app.waitFor("id:col-model:261217-xpwm", { state: "gone" });
    expect(app.shows("id:col-id:261217-xpwm")).toBe(true);

    // Narrower still: drops id too.
    await app.setViewport(640, 800);
    await app.waitFor("id:col-id:261217-xpwm", { state: "gone" });
    expect(app.shows("id:title:261217-xpwm")).toBe(true);
  });

  test(`${theme.id}: opened review task folds the brief and renders findings as a list`, async () => {
    const w = themed(theme.choice);
    const reviewTask = task("t-rev", "done", { title: "Review of desktop design", model: "openrouter/deepseek-v4.1-flash" });
    w.tasks = [reviewTask];
    w.taskDetails.set("t-rev", taskDetail(reviewTask, { instructions: ["Review the change."], brief: ".operad/brief/review.md" }));
    const findingsJson = JSON.stringify([
      { severity: "major", file: "desktop/app/pages.tsx", line: 212, summary: "Long lists cut off", fix: "Wrap in Scroll." },
    ]);
    w.chats.set("chat-t-rev", chat({
      id: "chat-t-rev",
      kind: "task",
      owner: "t-rev",
      agent: "pi",
      task: reviewTask,
      messages: [
        message("m1", "Review the change.\n\n---\n\n## Review rules\n\nCheck every board.", { from: "person", added: "Read only: change no file. The commit to review is abc123.", sender: { type: "session", id: "s1" }, time: 1_000_000 }),
        message("m2", `One thing must change.\n\n\`\`\`findings\n${findingsJson}\n\`\`\``, { time: 1_060_000 }),
      ],
      lastEventId: "2",
    }));
    const app = await openOn("tasks", w, { colorScheme: theme.scheme });
    await app.waitFor("id:filter:done");
    await app.press("id:filter:done");
    await app.waitFor("id:open:t-rev");
    await app.press("id:open:t-rev");
    await app.waitFor("id:brief:m1");
    expect(app.shows("id:brief-body:m1")).toBe(false);
    expect(app.texts().some((line) => line.includes("Check every board."))).toBe(false);
    expect(app.shows("id:findings-list")).toBe(true);
    expect(app.shows("id:finding:0 >> text:major")).toBe(true);
    expect(app.shows("id:finding:0 >> text:desktop/app/pages.tsx:212")).toBe(true);
    await app.press("id:brief:m1");
    await app.waitFor("id:brief-body:m1");
    expect(app.texts().some((line) => line.includes("Check every board."))).toBe(true);
  });
}

for (const theme of [FOUR[2], FOUR[1]] as const) {
  test(`${theme.id}: a task's Review row sits between Checks and After it, says in review while open, and opens the review task with a way back`, async () => {
    const w = themed(theme.choice);
    const reviewed = task("t1", "pending", { title: "Reviewed task", reason: "Waiting for acceptance" });
    const review = task("t-rev", "working", { title: "Review of Reviewed task", step: "review" });
    const dependent = task("t2", "queued", { title: "Desktop shell", reason: "waiting for tasks: t1" });
    w.tasks = [reviewed, review, dependent];
    w.taskDetails.set("t1", taskDetail(reviewed, { checks: ["bun test"], check: { passed: true, current: true }, review: {
        id: "t-rev",
        state: "working",
        commit: "abc123",
        findings: [{ severity: "major", file: "a.ts", line: 4, summary: "Ignored while open", fix: "Wait." }],
      } }));
    const app = await openOn("tasks", w, { colorScheme: theme.scheme });
    await app.waitFor("id:open:t1");
    await app.press("id:open:t1");
    await app.waitFor("id:meta-review");
    expect(app.shows("id:meta-checks >> text:Checks")).toBe(true);
    expect(app.shows("id:meta-review >> text:Review")).toBe(true);
    expect(app.spanStyle("id:meta-review >> text:Review").color).toBe(theme.weak);
    expect(app.shows("id:meta-review >> text:in review")).toBe(true);
    expect(app.shows("id:meta-after >> text:After it")).toBe(true);
    expect(app.shows("id:findings-list")).toBe(false);
    const ys = ["id:meta-checks", "id:meta-review", "id:meta-after"].map((id) => app.layout(id)?.y ?? -1);
    expect(ys[0] !== undefined && ys[1] !== undefined && ys[2] !== undefined && ys[0] < ys[1] && ys[1] < ys[2]).toBe(true);
    // Checks, Review and After it are rows of one raised card (lift, its shadow, radius 16) with a hairline above each row but the first.
    expect(app.viewStyle("id:task-card")?.backgroundColor).toBe(theme.lift);
    expect(app.viewStyle("id:task-card")?.cornerRadii).toEqual([16, 16, 16, 16]);
    expect(app.viewStyle("id:task-card")?.boxShadow?.length).toBeGreaterThan(0);
    expect(app.viewStyle("id:meta-checks")?.borderWidths ?? [0, 0, 0, 0]).toEqual([0, 0, 0, 0]);
    expect(app.viewStyle("id:meta-review")?.borderWidths).toEqual([1, 0, 0, 0]);
    expect(app.viewStyle("id:meta-after")?.borderWidths).toEqual([1, 0, 0, 0]);
    expect(app.layout("id:meta-checks")?.height).toBeGreaterThanOrEqual(44);
    await app.press("id:meta-review");
    await app.waitFor("id:id:t-rev");
    expect(app.shows("id:back >> text:Reviewed task")).toBe(true);
    await app.press("id:back");
    await app.waitFor("id:id:t1");
    await app.press("id:back");
    await app.waitFor("id:group:pending");
  });

  test(`${theme.id}: an ended Review row lists findings in order or says no findings, and is absent with no review`, async () => {
    const w = themed(theme.choice);
    const withFindings = task("t1", "pending", { title: "With findings" });
    const noFindings = task("t2", "pending", { title: "No findings" });
    const noReview = task("t3", "pending", { title: "No review" });
    w.tasks = [withFindings, noFindings, noReview];
    const base = { checks: ["bun test"], check: { passed: true, current: true } };
    w.taskDetails.set("t1", taskDetail(withFindings, {
      ...base,
      review: {
        id: "t-rev",
        state: "done",
        commit: "abc123",
        findings: [
          { severity: "minor", file: "b.ts", line: 8, summary: "Second summary", fix: "Second fix" },
          { severity: "major", file: "a.ts", line: 12, summary: "First summary", fix: "First fix" },
        ],
      },
    }));
    w.taskDetails.set("t2", taskDetail(noFindings, {
      ...base,
      review: { id: "t-rev2", state: "done", commit: "abc123", findings: [] },
    }));
    w.taskDetails.set("t3", taskDetail(noReview, base));
    const app = await openOn("tasks", w, { colorScheme: theme.scheme });
    await app.waitFor("id:open:t1");
    await app.press("id:open:t1");
    await app.waitFor("id:findings-list");
    expect(app.shows("id:meta-review >> text:Review")).toBe(true);
    expect(app.shows("id:finding:0 >> text:major")).toBe(true);
    expect(app.shows("id:finding:1 >> text:minor")).toBe(true);
    expect(app.shows("id:finding:0 >> text:First summary")).toBe(true);
    expect(app.shows("id:finding:0 >> text:First fix")).toBe(true);
    expect(app.shows("id:finding:0 >> text:a.ts:12")).toBe(true);
    expect(app.spanStyle("id:finding:0 >> text:major").color).toBe(theme.err);
    expect(app.spanStyle("id:finding:1 >> text:minor").color).toBe(theme.weak);
    expect(app.spanStyle("id:finding:0 >> text:First summary").color).toBe(theme.ink);
    expect(app.spanStyle("id:finding:0 >> text:First fix").color).toBe(theme.mid);
    expect(app.spanStyle("id:finding:0 >> text:a.ts:12").color).toBe(theme.weak);
    await app.press("id:back");
    await app.waitFor("id:open:t2");
    await app.press("id:open:t2");
    await app.waitFor("id:meta-review");
    expect(app.shows("id:meta-review >> text:no findings")).toBe(true);
    expect(app.shows("id:findings-list")).toBe(false);
    await app.press("id:back");
    await app.waitFor("id:open:t3");
    await app.press("id:open:t3");
    await app.waitFor("id:meta-checks");
    expect(app.shows("id:meta-review")).toBe(false);
  });
}

test("a task in review shows under Working in Tasks and the project page, and not in the Inbox or the menu bar", async () => {
  const w = running();
  const reviewing = task("t5", "working", { title: "Reviewed change", step: "review" });
  const working = task("t6", "working", { title: "Other work", step: "work" });
  w.tasks = [reviewing, working];
  w.inbox = [{ kind: "task", task: reviewing }];
  const app = await openApp(w);
  await app.waitFor("id:inbox-empty");
  await app.waitFor("id:task:t6");
  expect(app.shows("id:task:t5")).toBe(false);
  expect(app.shows("id:row:task:t5")).toBe(false);
  await app.waitUntil(() => w.menus.length > 0 && w.trays.at(-1) === "");
  // It is not counted as waiting: neither the Inbox's badge nor the menu bar's title and menu.
  expect(app.shows("id:nav:inbox >> text:1")).toBe(false);
  expect(labels(w.menus.at(-1) ?? [])).toEqual(["Open operad", "Settings", "Quit operad"]);
  await app.press("id:nav:tasks");
  await app.waitFor("id:task:t5");
  expect(app.shows("id:group:working")).toBe(true);
  expect(app.shows("id:task:t5 >> text:in review")).toBe(true);
  await app.press("id:nav:project:p1");
  await app.waitFor("id:tasks-filter");
  await app.waitFor("id:task:t5");
  expect(app.shows("id:task:t5 >> text:in review")).toBe(true);
});

for (const { owner, page, others, row, by } of [
  // With many other rows the count is read from the list, not from what is drawn.
  { owner: "project", page: "project:p1", others: 20, row: "id:task:", by: { type: "project", id: "p1" } as const },
  { owner: "bot", page: "bot:b1", others: 0, row: "id:bot-row:task:", by: { type: "bot", id: "b1" } as const },
]) {
  test(`a review is not a row or a count on a ${owner}'s page until it needs the person`, async () => {
    const w = running();
    const parent = task("t1", "pending", { title: "Parent task", owner: by });
    const review = (state: TaskState, extra: Partial<TaskSummary> = {}) =>
      task("r1", state, { title: "Review of Parent task", reviewOf: "t1", owner: by, ...extra });
    const rest = Array.from({ length: others }, (_, index) => task(`x${index + 1}`, "pending", { title: `other ${index + 1}` }));
    w.tasks = [parent, review("working", { step: "work" }), ...rest];
    w.changeStreams = [changesAt({ after: 10_000, event: taskChange("r1", by) })];
    const app = await openOn(page, w);
    await app.waitFor(`${row}t1`);
    expect(app.shows(`${row}r1`)).toBe(false);
    const counted = owner === "bot" ? "id:group:tasks >> " : "";
    expect(app.shows(`${counted}text:${others + 1}`)).toBe(true);

    w.tasks = [parent, review("pending", { reason: "waiting for acceptance" }), ...rest];
    await app.clock?.runFor(10_000);
    await app.waitFor(`${row}r1`);
    expect(app.shows(`${counted}text:${others + 2}`)).toBe(true);
    if (owner === "project") {
      expect(app.count("id:task:r1 >> id:steps:r1 >> id:bar:now")).toBe(1);
      expect(app.count("id:task:r1 >> id:bar:done")).toBe(0);
    }
  });
}

test("an opened review task shows one bar, and opening it by the task's Review link marks Tasks in the sidebar", async () => {
  const w = running();
  const reviewed = task("t1", "pending", { title: "Reviewed task", reason: "Waiting for acceptance" });
  const review = task("r1", "working", { title: "Review of Reviewed task", step: "work", reviewOf: "t1" });
  w.tasks = [reviewed, review];
  w.taskDetails.set("t1", taskDetail(reviewed, { review: { id: "r1", state: "working", commit: "abc" } }));
  const app = await openOn("tasks", w);
  await app.waitFor("id:open:t1");
  expect(app.shows("id:task:r1")).toBe(false);
  await app.press("id:open:t1");
  await app.waitFor("id:meta-review");
  await app.press("id:meta-review");
  await app.waitFor("id:id:r1");
  expect(app.accessibility("id:nav:tasks")?.selected).toBe(true);
  expect(app.count("id:state-line:r1 >> id:steps:r1 >> id:bar:now")).toBe(1);
  expect(app.count("id:state-line:r1 >> id:bar:done")).toBe(0);
  expect(app.count("id:state-line:r1 >> id:bar:todo")).toBe(0);
});

test("Done on a task with check.passed === false is secondary, opens the risk notice and accepts only via Done anyway", async () => {
  const w = running();
  w.tasks = [task("t1", "pending", { reason: "waiting" })];
  w.taskDetails.set("t1", taskDetail(task("t1", "pending", { reason: "waiting" }), { checks: ["bun test"], check: { passed: false, current: true, reason: "a test failed" } }));
  w.done = () => ({ body: task("t1", "done") });
  const app = await openOn("tasks", w);
  await app.waitFor("id:bar:bad");
  // Secondary button is a raised pill (lift), not pri.
  expect(app.viewStyle("id:done:t1")?.backgroundColor).toBe("#ffffffff");
  expect(app.viewStyle("id:done:t1")?.boxShadow?.length).toBe(2);
  await app.press("id:done:t1");
  await app.waitFor("id:risk-done:t1");
  expect(app.shows("text:a test failed")).toBe(true);
  expect(w.sentDone).toEqual([]);
  await app.press("id:confirm:t1");
  await app.waitUntil(() => w.sentDone.length === 1);
  expect(JSON.parse(w.sentDone[0] ?? "{}")).toEqual({ pastFailedChecks: true });
});

test("working task shows its state once (never Working Working) and id only in toolbar", async () => {
  const w = running();
  w.tasks = [task("t3", "working", { step: "work", model: "anthropic/claude-opus-4" })];
  const app = await openOn("tasks", w);
  await app.waitFor("id:open:t3");
  await app.press("id:open:t3");
  await app.waitFor("id:state-line:t3");
  expect(app.count("id:state-line:t3 >> text:Working")).toBe(1);
  expect(app.shows("id:state-line:t3 >> text:claude-opus-4")).toBe(true);
  expect(app.shows("id:state-line:t3 >> text:t3")).toBe(false);
  expect(app.shows("id:id:t3")).toBe(true);
});

test("an inbox question with no task shows its own askedAt time, not 0m", async () => {
  const now = 1_700_000_000_000;
  const w = running();
  w.inbox = [
    {
      kind: "question",
      chat: "chat-b1",
      question: { id: "q1", text: "Deploy now?", askedAt: now - 45 * 60_000 },
    },
  ];
  const app = await openApp(w, { time: now });
  await app.waitFor("id:row:question:chat-b1:q1");
  expect(app.shows("id:row:question:chat-b1:q1 >> text:45m")).toBe(true);
});

test("the connection dot changes shape and label when offline vs connected", async () => {
  const w = running();
  const app = await openApp(w);
  await app.waitFor("id:conn-dot");
  // Connected: filled ok dot, "This computer".
  expect(app.viewStyle("id:conn-dot")?.backgroundColor).toBe("#1d7a4bff");
  expect(app.viewStyle("id:conn-dot")?.borderWidths).toBeUndefined();
  expect(app.shows("id:nav:server >> text:This computer")).toBe(true);

  // Offline: hollow weak ring (transparent fill, border > 0), "Reconnecting…".
  await app.setNetworkState({ kind: "none" });
  await app.waitFor("id:nav:server >> text:Reconnecting…");
  expect(app.viewStyle("id:conn-dot")?.backgroundColor).toBeUndefined();
  expect(app.viewStyle("id:conn-dot")?.borderWidths?.every((width) => width > 0)).toBe(true);
});

test("the versions stand at the bottom of Settings, a press copies both, and the server's line follows the connection", async () => {
  const w = running();
  w.serverVersion = "0.7.2792";
  w.changeStreams = [
    { body: "", parts: [{ delay: 10_000, body: changeFrame(7, { type: "question", chat: "chat-t9" }) }] },
    { body: "", open: true, parts: [{ delay: 100_000_000, body: ": ping\n\n" }] },
  ];
  const app = await openOn("settings", w);
  const mine = `operad ${appConfig.version}`;
  await app.waitFor("id:version-line:1");
  expect(app.shows(`id:version-line:0 >> text:${"operad"}`)).toBe(true);
  expect(app.shows(`id:version-line:0 >> text:${appConfig.version}`)).toBe(true);
  expect(app.shows(`id:version-line:1 >> text:${"This computer"}`)).toBe(true);
  expect(app.shows(`id:version-line:1 >> text:${"0.7.2792"}`)).toBe(true);
  expect(app.accessibility("id:versions")?.label).toBe(`Copy ${mine}, This computer 0.7.2792`);
  // At the bottom of the left column, 12 above its end, two lines of 16.
  const list = app.layout("id:settings-list");
  const button = app.layout("id:versions");
  if (list === null || button === null) throw new Error("the list and its button have no place");
  expect(button.x).toBe(list.x + 20);
  expect([button.width, button.height]).toEqual([176, 44]);
  expect(list.y + list.height - (button.y + button.height)).toBe(12);

  // The copy icon shows under the pointer only.
  expect(app.viewStyle("id:versions-copy-mark")?.opacity).toBe(0);
  await app.hover("id:versions");
  expect(app.viewStyle("id:versions-copy-mark")?.opacity).toBe(1);

  await app.press("id:versions");
  expect(app.clipboard()).toBe(`${mine}, This computer 0.7.2792`);
  await app.waitFor("id:versions-copied");
  await app.clock?.runFor(1_200);
  expect(app.shows("id:versions-copied")).toBe(true);
  await app.clock?.runFor(400 + MOTION_MS.copyOut);
  expect(app.shows("id:versions-copied")).toBe(false);
  expect(app.shows("id:versions-copy")).toBe(true);

  // The stream ends and opens again: the server, restarted meanwhile, is asked again.
  w.serverVersion = "0.7.2800";
  await app.clock?.runFor(10_000);
  await app.waitFor("id:version-line:1 >> text:0.7.2800");

  await app.setNetworkState({ kind: "none" });
  await app.waitFor("id:nav:server >> text:Reconnecting…");
  expect(app.shows("id:version-line:1")).toBe(false);
  await app.press("id:versions");
  expect(app.clipboard()).toBe(mine);
});

test("after a change of server the line at the bottom of Settings has the new server's name and version", async () => {
  const w = running();
  w.serverVersions = { [LOCAL]: "0.7.2792", [REMOTE]: "0.7.3000" };
  w.takes.set(REMOTE, "good");
  const app = await openOn("settings", w);
  await app.waitFor("text:0.7.2792");
  await app.press("id:nav:server");
  await app.waitFor("id:link");
  await app.type("id:link", `operad://pair?url=${encodeURIComponent(REMOTE)}&token=good`);
  await app.press("id:pair-button");
  await app.waitUntil(() => w.items.get(REMOTE) === "good");
  await app.press("id:nav:settings");
  await app.waitFor("text:0.7.3000");
  expect(app.shows(`id:version-line:1 >> text:${REMOTE}`)).toBe(true);
  expect(app.shows("id:version-line:1 >> text:0.7.3000")).toBe(true);
  await app.press("id:versions");
  expect(app.clipboard()).toBe(`operad ${appConfig.version}, ${REMOTE} 0.7.3000`);
});

test("a server too old to say its version has no line at the bottom of Settings", async () => {
  const app = await openOn("settings", running());
  await app.waitFor("id:version-line:0");
  // One Tab stop after the sidebar's 12 buttons and the six list items: the icon shows with the ring, and Return copies.
  for (let i = 0; i < 19; i += 1) await app.keyboard.press("tab");
  expect(app.viewStyle("id:versions-copy-mark")?.opacity).toBe(1);
  await app.keyboard.press("enter");
  expect(app.clipboard()).toBe(`operad ${appConfig.version}`);
  expect(app.shows("id:version-line:1")).toBe(false);
});

test("keyboard Return opens a focused list row", async () => {
  const w = running();
  w.inbox = [
    { kind: "task", task: task("t1", "pending", { title: "First item" }) },
    { kind: "task", task: task("t2", "pending", { title: "Second item" }) },
  ];
  const app = await openApp(w);
  await app.waitFor("id:row:task:t2");
  expect(app.shows("id:detail >> text:First item")).toBe(true);
  // Tab past the 12 sidebar buttons (toggle, Inbox, Tasks, Terminal, Wiki, the Bots heading, its plus, Scout, the Projects heading, Alpha, Settings, Server) and row 1 to focus row 2, then press Return.
  for (let i = 0; i < 14; i += 1) {
    await app.keyboard.press("tab");
  }
  await app.keyboard.press("enter");
  await app.waitFor("id:detail >> text:Second item");
});

test("Inbox sheet keeps Close and failed-checks Done risk notices visible until cancelled or confirmed", async () => {
  const w = running();
  const pending = task("t1", "pending", { reason: "Waiting for acceptance" });
  w.inbox = [{ kind: "task", task: pending }];
  w.taskDetails.set("t1", taskDetail(pending, { checks: ["bun test"], check: { passed: false, current: true, reason: "a test failed", logTail: "expected 2, received 3" } }));
  const app = await openApp(w);
  await app.waitFor("id:bar:bad");
  // Failed-checks Done in Inbox sheet opens risk notice and keeps it visible.
  await app.press("id:done:t1");
  await app.waitFor("id:risk-done:t1");
  expect(app.shows("id:done:t1")).toBe(false);
  expect(app.shows("id:meta-checks >> text:failed")).toBe(true);
  expect(app.shows("id:check-failure >> text:expected 2, received 3")).toBe(true);
  await app.press("id:cancel:t1");
  await app.waitFor("id:done:t1");

  // Close from Inbox sheet More menu opens Close risk notice and keeps it visible.
  await app.press("id:more:t1");
  await app.waitFor("id:close:t1");
  await app.press("id:close:t1");
  await app.waitFor("id:risk-close:t1");
  expect(app.shows("text:A closed task cannot be opened again.")).toBe(true);
  // The notice stands 24 under the state line.
  expect(box(app, "id:risk-close:t1").y - (box(app, "id:state-line:t1").y + box(app, "id:state-line:t1").height)).toBe(24);
  expect(app.shows("id:done:t1")).toBe(false);
  await app.press("id:confirm-close:t1");
  await app.waitUntil(() => w.sentClose.length === 1);
  expect(w.sentClose).toEqual(["t1"]);
});

test("task view and Inbox show Checks, After it and '1 task waits for this' metadata", async () => {
  const w = running();
  const t1 = task("t1", "pending", { title: "Native module", reason: "Waiting for acceptance" });
  const t2 = task("t2", "queued", { title: "Desktop shell", reason: "waiting for tasks: t1" });
  w.inbox = [{ kind: "task", task: t1 }];
  w.tasks = [t1, t2];
  w.taskDetails.set("t1", taskDetail(t1, { checks: ["bun test"], check: { passed: true, current: true } }));
  const app = await openApp(w);
  await app.waitFor("id:meta-checks");
  expect(app.shows("id:meta-checks >> text:Checks")).toBe(true);
  expect(app.shows("id:meta-checks >> text:passed")).toBe(true);
  await app.waitFor("id:meta-after");
  expect(app.shows("id:meta-after >> text:After it")).toBe(true);
  expect(app.shows("id:meta-after >> text:Desktop shell")).toBe(true);
  expect(app.shows("id:row:task:t1 >> text:1 task waits for this")).toBe(true);

  // Tasks table also includes "1 task waits for this" in the pending subline.
  await app.press("id:nav:tasks");
  await app.waitFor("id:task:t1");
  expect(app.shows("id:task:t1 >> text:Waiting for acceptance, 1 task waits for this")).toBe(true);
  await app.press("id:open:t1");
  await app.waitFor("id:meta-checks");
  expect(app.shows("id:meta-checks >> text:passed")).toBe(true);
  await app.waitFor("id:meta-after");
  expect(app.shows("id:meta-after >> text:Desktop shell")).toBe(true);
});

test("an inbox question keeps its typed answer and pick after another item is opened", async () => {
  const w = running();
  const asked = task("t2", "working", { title: "Keep going", step: "work" });
  const other = task("t1", "pending", { title: "Other item" });
  const question = {
    id: "q1",
    text: "Keep old chats?",
    askedAt: 1,
    freeText: true,
    multiple: true,
    choices: [{ label: "Keep them" }, { label: "Clear them" }],
  };
  w.inbox = [
    { kind: "question", chat: "chat-t2", question, task: asked },
    { kind: "task", task: other },
  ];
  w.tasks = [asked, other];
  const app = await openApp(w);
  await app.waitFor("id:question-card:q1");
  await app.waitFor("id:answer:q1");
  await app.type("id:answer:q1", "half-written");
  await app.press("id:choice:q1:0");
  expect(app.accessibility("id:choice:q1:0")?.selected).toBe(true);
  await app.press("id:row:task:t1");
  await app.waitFor("id:question-card:q1", { state: "gone" });
  await app.press("id:row:question:chat-t2:q1");
  await app.waitFor("id:question-card:q1");
  expect(app.accessibility("id:choice:q1:0")?.selected).toBe(true);
  await app.press("id:submit-answer:q1");
  await app.waitUntil(() => w.answers.length === 1);
  expect(JSON.parse(w.answers[0] ?? "{}")).toEqual({ choices: ["Keep them"], text: "half-written" });
});

const ADD_QUESTION = {
  id: "q1",
  text: "Add this project?\n\nFolder: code/harbor\n\nTest command: bun test",
  askedAt: 1,
  freeText: true,
  choices: [{ label: "Add" }, { label: "Don't add" }],
  details: [
    { label: "Folder", value: "code/harbor" },
    { label: "Test command", value: "bun test" },
    { label: "Agent", value: "claude · opus" },
    { label: ".operad/project.json", value: '{\n  "checks": ["bun test"]\n}' },
  ],
};

test("a question with rows shows its title, then the folder, the test command, the agent and the file as rows, and Add answers it", async () => {
  const w = running();
  w.inbox = [{ kind: "question", chat: "bot-ada", question: ADD_QUESTION }];
  const app = await openApp(w);
  await app.waitFor("id:question-card:q1");
  expect(app.shows("id:question-card:q1 >> text:Add this project?")).toBe(true);
  expect(app.shows("id:question-card:q1 >> text:Folder: code/harbor")).toBe(false);
  for (const [at, label, value] of [
    [0, "Folder", "code/harbor"],
    [1, "Test command", "bun test"],
    [2, "Agent", "claude · opus"],
    [3, ".operad/project.json", undefined],
  ] as const) {
    expect(app.shows(`id:question-row:q1:${at} >> text:${label}`)).toBe(true);
    if (value !== undefined) expect(app.shows(`id:question-row:q1:${at} >> text:${value}`)).toBe(true);
  }
  expect(app.shows("id:answer-box:q1")).toBe(true);
  expect(app.shows("id:choice:q1:0 >> text:Add")).toBe(true);
  expect(app.shows("id:choice:q1:1 >> text:Don't add")).toBe(true);
  await app.press("id:choice:q1:0");
  await app.waitUntil(() => w.answers.length === 1);
  expect(JSON.parse(w.answers[0] ?? "{}")).toEqual({ choice: "Add" });
});

test("what is written in the answer field of a question with rows goes as a written answer, never as a choice", async () => {
  const w = running();
  w.inbox = [{ kind: "question", chat: "bot-ada", question: ADD_QUESTION }];
  const app = await openApp(w);
  await app.waitFor("id:answer:q1");
  await app.type("id:answer:q1", "Add");
  await app.press("id:submit-answer:q1");
  await app.waitUntil(() => w.answers.length === 1);
  expect(JSON.parse(w.answers[0] ?? "{}")).toEqual({ text: "Add" });
});

test("a question with rows is in Chinese where the words are approved, and the answer is still the English choice", async () => {
  const w = speaking("zh-Hans");
  w.inbox = [{ kind: "question", chat: "bot-ada", question: ADD_QUESTION }];
  const app = await openApp(w, { languages: ["en-US"] });
  await app.waitFor("id:question-card:q1");
  expect(app.shows("id:question-card:q1 >> text:添加这个项目？")).toBe(true);
  expect(app.shows("id:question-row:q1:0 >> text:文件夹")).toBe(true);
  expect(app.shows("id:question-row:q1:1 >> text:测试命令")).toBe(true);
  expect(app.shows("id:question-row:q1:2 >> text:Agent")).toBe(true);
  expect(app.shows("id:choice:q1:0 >> text:添加")).toBe(true);
  expect(app.shows("id:choice:q1:1 >> text:不添加")).toBe(true);
  await app.press("id:choice:q1:1");
  await app.waitUntil(() => w.answers.length === 1);
  expect(JSON.parse(w.answers[0] ?? "{}")).toEqual({ choice: "Don't add" });
});

test("an agent's own choices named as the server's are shown as they came, in Chinese too", async () => {
  const w = speaking("zh-Hans");
  w.inbox = [{ kind: "question", chat: "bot-ada", question: { id: "q1", text: "Which?", askedAt: 1, choices: [{ label: "Add" }, { label: "Cancel" }] } }];
  const app = await openApp(w, { languages: ["en-US"] });
  await app.waitFor("id:question-card:q1");
  expect(app.shows("id:choice:q1:0 >> text:Add")).toBe(true);
  expect(app.shows("id:choice:q1:1 >> text:Cancel")).toBe(true);
});

for (const [at, label] of [
  [1, "Allow all in this chat"],
  [2, "reject_once"],
] as const) {
  test(`a command question of a bot's chat is in the language in use, and a press sends the server's label: ${label}`, async () => {
    const w = speaking("zh-Hans");
    const choices = [{ label: "allow_once" }, { label: "Allow all in this chat" }, { label: "reject_once" }];
    w.inbox = [{ kind: "question", chat: "bot-ada", question: { id: "q1", text: "Run this command? pwd", askedAt: 1, freeText: true, choices } }];
    const app = await openApp(w, { languages: ["en-US"] });
    await app.waitFor("id:question-card:q1");
    expect(app.shows("id:choice:q1:0 >> text:只允许这一次")).toBe(true);
    expect(app.shows("id:choice:q1:1 >> text:这个对话里都允许")).toBe(true);
    expect(app.shows("id:choice:q1:2 >> text:不允许")).toBe(true);
    await app.press(`id:choice:q1:${at}`);
    await app.waitUntil(() => w.answers.length === 1);
    expect(JSON.parse(w.answers[0] ?? "{}")).toEqual({ choice: label });
  });
}

test("opening a task from the menu bar marks Inbox in the sidebar and shows Back to Inbox", async () => {
  const w = running();
  w.inbox = [{ kind: "task", task: task("t1", "pending", { title: "Review parser" }) }];
  const app = await openApp(w);
  await app.waitUntil(() => (w.menus.at(-1)?.[0]?.label ?? "") === "Review parser");
  // Move away from Inbox first so only the menu bar open marks Inbox again.
  await app.press("id:nav:tasks");
  await app.waitFor("id:group:pending");
  expect(app.viewStyle("id:nav:tasks")?.backgroundColor).toBe("#dadae1ff");
  // Trigger the menu bar item for task t1.
  await app.host.send("tray-choose", { action: "open-chat", data: { chat: "chat-t1" } });
  await app.waitFor("id:back >> text:Inbox");
  expect(app.viewStyle("id:nav:inbox")?.backgroundColor).toBe("#dadae1ff");
  expect(app.spanStyle("id:nav:inbox >> text:Inbox").fontWeight).toBe(500);
  expect(app.viewStyle("id:nav:tasks")?.backgroundColor).not.toBe("#dadae1ff");
  await app.press("id:back");
  await app.waitFor("id:row:task:t1");
});

test("a reply that opens a new task keeps the origin's marked sidebar item and Back control", async () => {
  const w = running();
  w.tasks = [task("t4", "done", { title: "Finished task" }), task("t5", "working", { title: "Follow-up task", step: "work" })];
  w.sendMessage = () => ({ body: { chat: "chat-t5", delivered: true } });
  const app = await openOn("tasks", w);
  await app.waitFor("id:filter:done");
  await app.press("id:filter:done");
  await app.waitFor("id:open:t4");
  await app.press("id:open:t4");
  await app.waitFor("id:draft");
  await app.type("id:draft", "Follow up on this");
  await app.press("id:send");
  await app.waitFor("id:id:t5");
  expect(app.shows("id:back >> text:Tasks")).toBe(true);
  expect(app.viewStyle("id:nav:tasks")?.backgroundColor).toBe("#dadae1ff");
  expect(app.spanStyle("id:nav:tasks >> text:Tasks").fontWeight).toBe(500);
  await app.press("id:back");
  await app.waitFor("id:task:t4");
});

test("clicking the current page's sidebar item returns Inbox, Project and Tasks to their start", async () => {
  const w = running();
  const many = Array.from({ length: 30 }, (_, index) => task(`t${index + 1}`, index < 5 ? "working" : "done", { title: `item ${index + 1}` }));
  w.inbox = [{ kind: "task", task: many[0] }];
  w.tasks = many;
  // Narrow window: clicking current Inbox or Project sidebar item closes the opened sheet back to the list.
  const narrow = await openApp(w, { width: 760 });
  await narrow.waitFor("id:row:task:t1");
  await narrow.press("id:row:task:t1");
  await narrow.waitFor("id:back");
  await narrow.press("id:nav:inbox");
  await narrow.waitFor("id:row:task:t1");
  expect(narrow.shows("id:back")).toBe(false);

  await narrow.press("id:nav:project:p1");
  await narrow.waitFor("id:filter:done");
  await narrow.press("id:filter:done");
  await narrow.waitFor("id:group:done");
  await narrow.press("id:nav:project:p1");
  await narrow.waitFor("id:group:working");
  expect(narrow.accessibility("id:filter:active")?.selected).toBe(true);

  // Wide window: clicking current Tasks sidebar item resets filter to Active and scrolls back to top.
  const wide = await openApp(w);
  await wide.waitFor("id:nav:tasks");
  await wide.press("id:nav:tasks");
  await wide.waitFor("id:filter:done");
  await wide.press("id:filter:done");
  await wide.waitFor("id:task:t25");
  await wide.scroll("id:tasks-scroll", 1200);
  await wide.waitUntil(() => wide.layout("id:task:t25")?.clipped === false);
  expect(wide.accessibility("id:filter:done")?.selected).toBe(true);
  await wide.press("id:nav:tasks");
  await wide.waitFor("id:group:working");
  expect(wide.accessibility("id:filter:active")?.selected).toBe(true);
  await wide.waitUntil(() => wide.layout("id:task:t1")?.clipped === false);
});

test("answering a question from the Inbox names the chat's agent (not the model) in the status notice", async () => {
  const w = running();
  const askedTask = task("t1", "working", { title: "Pair phone", step: "work", model: "google/gemini-4-neon-high" });
  w.inbox = [
    {
      kind: "question",
      chat: "chat-t1",
      question: { id: "q1", text: "Keep old chats?", askedAt: 1000, choices: [{ label: "Keep them" }, { label: "Clear them" }] },
      task: askedTask,
    },
  ];
  w.chats.set("chat-t1", chat({
    id: "chat-t1",
    kind: "task",
    owner: "t1",
    task: askedTask,
    messages: [],
    lastEventId: "1",
  }));
  const app = await openApp(w);
  await app.waitFor("text:Keep them");
  await app.press("text:Keep them");
  await app.waitFor("id:status-notice");
  expect(app.shows("id:status-notice >> text:Sent to claude. The task goes on.")).toBe(true);
  expect(app.texts().some((line) => line.includes("gemini-4-neon-high"))).toBe(false);
});

test("Done from the Inbox on a task with waiting tasks shows the merging status notice", async () => {
  const w = running();
  const t1 = task("t1", "pending", { title: "Native module", reason: "Waiting for acceptance" });
  const t2 = task("t2", "queued", { title: "Desktop shell", reason: "waiting for tasks: t1" });
  w.inbox = [{ kind: "task", task: t1 }];
  w.tasks = [t1, t2];
  w.done = () => ({ body: task("t1", "working", { step: "merge" }) });
  const app = await openApp(w);
  await app.waitFor("id:meta-after");
  await app.press("id:done:t1");
  await app.waitFor("id:status-notice");
  expect(app.shows("id:status-notice >> text:Merging. When it is merged, Desktop shell starts.")).toBe(true);
});

test("opening from the menu bar a task already open from Tasks switches its origin to Inbox", async () => {
  const w = running();
  const pending = task("t1", "pending", { title: "Review parser" });
  w.inbox = [{ kind: "task", task: pending }];
  w.tasks = [pending];
  const app = await openApp(w);
  await app.waitUntil(() => (w.menus.at(-1)?.[0]?.label ?? "") === "Review parser");
  // Open t1 from Tasks first: origin is Tasks.
  await app.press("id:nav:tasks");
  await app.waitFor("id:open:t1");
  await app.press("id:open:t1");
  await app.waitFor("id:back >> text:Tasks");
  expect(app.viewStyle("id:nav:tasks")?.backgroundColor).toBe("#dadae1ff");
  // Now open the same task t1 from the menu bar: origin must change to Inbox.
  await app.host.send("tray-choose", { action: "open-chat", data: { chat: "chat-t1" } });
  await app.waitFor("id:back >> text:Inbox");
  expect(app.viewStyle("id:nav:inbox")?.backgroundColor).toBe("#dadae1ff");
  expect(app.viewStyle("id:nav:tasks")?.backgroundColor).not.toBe("#dadae1ff");
  await app.press("id:back");
  await app.waitFor("id:row:task:t1");
});

test("Done from the Tasks table on a task with waiting tasks shows the merging status notice", async () => {
  const w = running();
  const t1 = task("t1", "pending", { title: "Native module", reason: "Waiting for acceptance" });
  const t2 = task("t2", "queued", { title: "Desktop shell", reason: "waiting for tasks: t1" });
  w.tasks = [t1, t2];
  w.done = () => ({ body: task("t1", "working", { title: "Native module", step: "merge" }) });
  const app = await openOn("tasks", w);
  await app.waitFor("id:done:t1");
  await app.press("id:done:t1");
  await app.waitFor("id:status:t1");
  expect(app.shows("id:status:t1 >> text:Merging. When it is merged, Desktop shell starts.")).toBe(true);
});

test("Inbox status notice from one item does not appear on the next Inbox item", async () => {
  const w = running();
  const first = task("t1", "pending", { title: "Native module", reason: "Waiting for acceptance" });
  const second = task("t9", "pending", { title: "Second item", reason: "Waiting for review" });
  const dependent = task("t2", "queued", { title: "Desktop shell", reason: "waiting for tasks: t1" });
  w.inbox = [{ kind: "task", task: first }, { kind: "task", task: second }];
  w.tasks = [first, second, dependent];
  w.done = () => ({ body: task("t1", "working", { step: "merge" }) });
  const app = await openApp(w);
  await app.waitFor("id:meta-after");
  await app.press("id:done:t1");
  await app.waitFor("id:detail >> text:Second item");
  expect(app.shows("id:status-notice")).toBe(false);
  expect(app.texts().some((line) => line.includes("Merging. When it is merged"))).toBe(false);
});

test("answering a question from the Inbox falls back to Agent when readChat fails", async () => {
  const w = running();
  const askedTask = task("t1", "working", { title: "Pair phone", step: "work", model: "google/gemini-4-neon-high" });
  w.inbox = [
    {
      kind: "question",
      chat: "chat-t1",
      question: { id: "q1", text: "Keep old chats?", askedAt: 1000, choices: [{ label: "Keep them" }, { label: "Clear them" }] },
      task: askedTask,
    },
  ];
  w.chatResponses.set("chat-t1", () => ({ status: 503, body: { message: "unavailable" } }));
  const app = await openApp(w);
  await app.waitFor("text:Keep them");
  await app.press("text:Keep them");
  await app.waitFor("id:status-notice");
  expect(app.shows("id:status-notice >> text:Sent to Agent. The task goes on.")).toBe(true);
  expect(app.texts().some((line) => line.includes("gemini-4-neon-high"))).toBe(false);
});

// --- Collapsible sidebar rail, three radii, and Tasks Active pill filter -----

test("sidebar closes to the 72px rail with project initials and now dot, navigates, opens again, and remembers across restarts", async () => {
  const w = themed({ light: "paper", dark: "paper-dark" });
  w.inbox = [{ kind: "task", task: task("t1", "pending", { title: "Waiting task" }) }];
  const app = await openApp(w, { colorScheme: "light" });
  await app.waitFor("id:done:t1");
  await app.waitUntil(() => app.viewStyle("id:sheet")?.backgroundColor === FOUR[2].sheet);

  // Open sidebar: 196px, toggle button beside traffic lights labelled "Hide sidebar".
  expect(app.layout("id:sidebar")?.width).toBe(196);
  expect(app.accessibility("id:sidebar-toggle")?.label).toBe("Hide sidebar");
  const openToggle = app.layout("id:sidebar-toggle");
  expect(openToggle !== null && openToggle.y < 52).toBe(true);
  expect(app.shows("id:nav:inbox >> text:Inbox")).toBe(true);

  // Close sidebar: 72px rail, toggle button under traffic lights labelled "Show sidebar".
  await app.press("id:sidebar-toggle");
  await app.waitUntil(() => app.layout("id:sidebar")?.width === 72);
  expect(app.accessibility("id:sidebar-toggle")?.label).toBe("Show sidebar");
  const railToggle = app.layout("id:sidebar-toggle");
  expect(railToggle !== null && railToggle.y >= 52).toBe(true);

  // Rail shows icons only, project first letter in a square, and a now dot for Inbox count.
  expect(app.shows("id:nav:tasks >> text:Tasks")).toBe(false);
  expect(app.shows("id:initial:nav:project:p1 >> text:A")).toBe(true);
  expect(app.viewStyle("id:initial:nav:project:p1")?.cornerRadii).toEqual([6, 6, 6, 6]);
  expect(app.shows("id:dot:nav:inbox")).toBe(true);
  expect(app.viewStyle("id:dot:nav:inbox")?.backgroundColor).toBe(FOUR[2].now);

  // Current page stays marked on the rail, and every item navigates as in the open sidebar.
  // The selected rail item is the board's 9% ink tint; its icon is 17px.
  expect(app.viewStyle("id:nav:inbox")?.backgroundColor).toBe(`${FOUR[2].ink.slice(0, 7)}17`);
  expect(app.layout("id:nav:inbox >> id:icon:inbox")).toMatchObject({ width: 17, height: 17 });
  expect(app.accessibility("id:nav:inbox")?.selected).toBe(true);
  await app.press("id:nav:tasks");
  await app.waitFor("id:group:pending");
  expect(app.viewStyle("id:nav:tasks")?.backgroundColor).toBe(`${FOUR[2].ink.slice(0, 7)}17`);
  await app.press("id:nav:project:p1");
  await app.waitFor("id:tasks-filter");
  expect(app.viewStyle("id:nav:project:p1")?.backgroundColor).toBe(`${FOUR[2].ink.slice(0, 7)}17`);
  await app.press("id:nav:bot:b1");
  await app.waitFor("id:bot-menu:b1");
  expect(app.viewStyle("id:nav:bot:b1")?.backgroundColor).toBe(`${FOUR[2].ink.slice(0, 7)}17`);
  // Clearing the inbox removes the rail's now dot reactively.
  await app.press("id:nav:inbox");
  await app.waitFor("id:done:t1");
  await app.press("id:done:t1");
  await app.waitFor("id:dot:nav:inbox", { state: "gone" });

  // Persisted to desktop.json beside other settings; stays closed after restart.
  await app.waitUntil(() => JSON.parse(w.files.get(SETTINGS) ?? "{}").sidebarClosed === true);
  expect(JSON.parse(w.files.get(SETTINGS) ?? "{}")).toEqual({ setupDone: ["local"],
    askedService: true,
    theme: { light: "paper", dark: "paper-dark" },
    sidebarClosed: true,
  });
  const restartedClosed = await openApp(w, { colorScheme: "light" });
  await restartedClosed.waitFor("id:nav:inbox");
  await restartedClosed.waitUntil(() => restartedClosed.layout("id:sidebar")?.width === 72);
  expect(restartedClosed.accessibility("id:sidebar-toggle")?.label).toBe("Show sidebar");
  expect(restartedClosed.viewStyle("id:nav:inbox")?.backgroundColor).toBe(`${FOUR[2].ink.slice(0, 7)}17`);

  // Open sidebar again, restart, and see it stay open.
  await restartedClosed.press("id:sidebar-toggle");
  await restartedClosed.waitUntil(() => restartedClosed.layout("id:sidebar")?.width === 196);
  expect(restartedClosed.accessibility("id:sidebar-toggle")?.label).toBe("Hide sidebar");
  await restartedClosed.waitUntil(() => JSON.parse(w.files.get(SETTINGS) ?? "{}").sidebarClosed === false);

  const restartedOpen = await openApp(w, { colorScheme: "light" });
  await restartedOpen.waitFor("id:nav:inbox");
  await restartedOpen.waitUntil(() => restartedOpen.layout("id:sidebar")?.width === 196);
  expect(restartedOpen.accessibility("id:sidebar-toggle")?.label).toBe("Hide sidebar");
});

test("the sidebar toggle's frame centre equals the window controls offset centre when open, and the title row when closed", async () => {
  const w = running();
  const app = await openApp(w);
  await app.waitFor("id:sidebar-toggle");
  const lightsCentreY = (closed: boolean): number => {
    const y = windowTitleBar("macos", closed).controlsOffset?.y ?? -1;
    return y + TRAFFIC_LIGHT_HEIGHT / 2;
  };
  const toggleCentreY = (): number => {
    const box = app.layout("id:sidebar-toggle");
    return box !== null ? box.y + box.height / 2 : -1;
  };

  const openSidebar = app.layout("id:sidebar");
  const openToggle = app.layout("id:sidebar-toggle");
  expect(openSidebar?.width).toBe(196);
  expect(openToggle !== null && openSidebar !== null && openSidebar.x + openSidebar.width - (openToggle.x + openToggle.width)).toBe(6);
  expect(toggleCentreY()).toBe(lightsCentreY(false));
  expect(lightsCentreY(false)).toBe(TITLE_BAR_HEIGHT / 2);

  await app.press("id:sidebar-toggle");
  await app.waitUntil(() => app.layout("id:sidebar")?.width === 72);
  await app.waitUntil(() => JSON.parse(w.files.get(SETTINGS) ?? "{}").sidebarClosed === true);
  const rail = app.layout("id:sidebar");
  const railToggle = app.layout("id:sidebar-toggle");
  expect(rail?.width).toBe(72);
  expect(railToggle).not.toBeNull();
  expect(railToggle !== null ? railToggle.x + railToggle.width / 2 : -1).toBe((rail?.x ?? 0) + (rail?.width ?? 0) / 2);
  expect(lightsCentreY(true)).toBe(TITLE_BAR_HEIGHT / 2);
  expect(app.layout("id:sheet")?.x).toBe(72);
  // InboxRail: the closed toggle sits under the 52px title row, not in it.
  expect(railToggle !== null && railToggle.y >= TITLE_BAR_HEIGHT).toBe(true);
});

test("the radii: the sheet 20, blocks 16, the question card 20, pills for controls, radius-8 for sidebar items, radius-6 inside", async () => {
  const w = running();
  const pending = task("t1", "pending", { reason: "Waiting for acceptance" });
  const asked = task("t2", "working", { step: "work" });
  w.inbox = [
    { kind: "task", task: pending },
    { kind: "question", chat: "chat-t2", question: { id: "q1", text: "Keep going?", askedAt: 1, freeText: true }, task: asked },
  ];
  w.tasks = [pending, asked];
  w.taskDetails.set("t1", taskDetail(pending, { checks: ["bun test"], check: { passed: false, current: true, reason: "a test failed", logTail: "boom" } }));

  const app = await openApp(w);
  await app.waitFor("id:check-failure");
  // Open a risk Notice so we check its block too.
  await app.press("id:done:t1");
  await app.waitFor("id:risk-done:t1");

  // The sheet is radius-20; the Notice and the check-failure card are radius-16.
  expect(app.viewStyle("id:sheet")?.cornerRadii).toEqual([20, 20, 20, 20]);
  expect(app.viewStyle("id:risk-done:t1")?.cornerRadii).toEqual([16, 16, 16, 16]);
  expect(app.viewStyle("id:check-failure")?.cornerRadii).toEqual([16, 16, 16, 16]);

  // Controls: a sidebar item keeps radius-8, a button is a pill.
  expect(app.viewStyle("id:nav:inbox")?.cornerRadii).toEqual([8, 8, 8, 8]);
  expect(app.viewStyle("id:sidebar-toggle")?.cornerRadii).toEqual([9999, 9999, 9999, 9999]);
  expect(app.viewStyle("id:confirm:t1")?.cornerRadii).toEqual([9999, 9999, 9999, 9999]);

  // Inner items: an Inbox row is radius 12, the answer box inside the question block is a well of radius 18.
  expect(app.viewStyle("id:row:task:t1")?.cornerRadii).toEqual([12, 12, 12, 12]);
  await app.press("id:row:question:chat-t2:q1");
  await app.waitFor("id:question-card:q1");
  expect(app.viewStyle("id:question-card:q1")?.cornerRadii).toEqual([20, 20, 20, 20]);
  // The card is raised (lift and its shadow, no outline) and waits under the scrolling part, 760 wide at most (694 in this 1280 window).
  expect(app.viewStyle("id:question-card:q1")?.backgroundColor).toBe("#ffffffff");
  expect(app.viewStyle("id:question-card:q1")?.boxShadow?.length).toBeGreaterThan(0);
  expect(app.viewStyle("id:question-card:q1")?.borderWidths ?? [0, 0, 0, 0]).toEqual([0, 0, 0, 0]);
  expect(app.shows("id:sheet-scroll >> id:question-card:q1")).toBe(false);
  expect(app.layout("id:question-dock")?.width).toBe(694);
  expect(app.layout("id:question-card:q1")?.width).toBe(694);
  expect(app.viewStyle("id:answer-box:q1")?.cornerRadii).toEqual([18, 18, 18, 18]);
  expect(app.viewStyle("id:answer-box:q1")?.backgroundColor).toBe("#efeff3ff");

  // A Tasks row is radius-12 in a radius-16 well; the More button is round; its menu radius-16 with radius-8 items.
  await app.press("id:nav:tasks");
  await app.waitFor("id:task:t1");
  expect(app.viewStyle("id:task:t1")?.cornerRadii).toEqual([12, 12, 12, 12]);
  expect(app.viewStyle("id:group:pending")?.cornerRadii).toBeUndefined();
  expect(app.viewStyle("id:more:t1")?.cornerRadii).toEqual([9999, 9999, 9999, 9999]);
  await app.press("id:more:t1");
  await app.waitFor("id:close:t1");
  expect(app.viewStyle("id:close:t1")?.cornerRadii).toEqual([8, 8, 8, 8]);
  await app.keyboard.press("escape");

  // Form field on Server/Pair page uses radius-8 (changed from 10).
  await app.press("id:nav:server");
  await app.waitFor("id:field:link");
  expect(app.viewStyle("id:field:link")?.cornerRadii).toEqual([8, 8, 8, 8]);
});

for (const theme of [FOUR[2], FOUR[1]] as const) {
  test(`${theme.id}: Tasks opens on Active (excluding Done and Closed) with pill filter track and returns to the filter it came from`, async () => {
    const w = themed(theme.choice);
    w.tasks = [
      task("t-p", "pending", { title: "Pending task" }),
      task("t-w", "working", { title: "Working task", step: "work" }),
      task("t-q", "queued", { title: "Queued task" }),
      task("t-d", "done", { title: "Done task" }),
      task("t-c", "closed", { title: "Closed task" }),
    ];
    const app = await openOn("tasks", w, { colorScheme: theme.scheme });
    await app.waitFor("id:tasks-filter");
    await app.waitUntil(() => app.viewStyle("id:sheet")?.backgroundColor === theme.sheet);

    // Opens on Active: Pending, Working, Queued shown; Done and Closed excluded; no "All" filter.
    expect(app.accessibility("id:filter:active")?.selected).toBe(true);
    expect(app.shows("id:filter:all")).toBe(false);
    for (const gone of ["pending", "working", "queued"]) expect(app.shows(`id:filter:${gone}`)).toBe(false);
    expect(app.shows("id:filter:done")).toBe(true);
    expect(app.shows("id:filter:closed")).toBe(true);
    expect(app.shows("id:task:t-p")).toBe(true);
    expect(app.shows("id:task:t-w")).toBe(true);
    expect(app.shows("id:task:t-q")).toBe(true);
    expect(app.shows("id:group:pending")).toBe(true);
    expect(app.shows("id:group:working")).toBe(true);
    expect(app.shows("id:group:queued")).toBe(true);
    expect(app.shows("id:group:done")).toBe(false);
    expect(app.shows("id:group:closed")).toBe(false);
    expect(app.shows("id:task:t-d")).toBe(false);
    expect(app.shows("id:task:t-c")).toBe(false);

    // The filter sits in a well (radius 17, no outline); the chosen pill is raised.
    const trackStyle = app.viewStyle("id:tasks-filter");
    expect(trackStyle?.cornerRadii).toEqual([17, 17, 17, 17]);
    expect(trackStyle?.borderWidths).toBeUndefined();
    expect(trackStyle?.backgroundColor).toBe(theme.well);
    expect(trackStyle?.boxShadow).toBeUndefined();

    // Buttons: 30px tall, radius 15, 14px type; the chosen one is lift with its shadow and ink weight 500; the others transparent and weak.
    expect(app.layout("id:filter:active")?.height).toBe(30);
    // The raised look is one pill under the chosen button (it slides to the one pressed): the same frame, lift with its shadow.
    // (nsh's indicator of the tab list: a headless run shows its frame only; its look is `pillClass` and `pillStyle`, held in test/logic/motion.test.ts.
    // The chosen button draws no lift of its own, so only one is drawn.)
    expect(app.viewStyle("id:filter:active")?.cornerRadii).toEqual([15, 15, 15, 15]);
    expect(app.viewStyle("id:filter:active")?.backgroundColor).toBeUndefined();
    expect(app.viewStyle("id:filter:active")?.boxShadow).toBeUndefined();
    expect(indicatorOf(app, "tasks-filter")).toEqual(framed(app.layout("id:filter:active")));
    expect(app.spanStyle("id:filter:active >> text:Active").color).toBe(theme.ink);
    expect(app.spanStyle("id:filter:active >> text:Active").fontWeight).toBe(500);
    expect(app.spanStyle("id:filter:active >> text:Active").fontSize).toBe(14);

    expect(app.layout("id:filter:done")?.height).toBe(30);
    expect(app.viewStyle("id:filter:done")?.cornerRadii).toEqual([15, 15, 15, 15]);
    expect(app.viewStyle("id:filter:done")?.backgroundColor).toBeUndefined();
    expect(app.viewStyle("id:filter:done")?.boxShadow).toBeUndefined();
    expect(app.spanStyle("id:filter:done >> text:Done").color).toBe(theme.weak);

    // Filter order: Active, Done, Closed.
    const xs = ["active", "done", "closed"].map((id) => app.layout(`id:filter:${id}`)?.x ?? -1);
    for (let i = 1; i < xs.length; i += 1) {
      expect(xs[i]).toBeGreaterThan(xs[i - 1] ?? -1);
    }

    // Done and Closed show only under their own filters, and Back returns to the filter it came from.
    await app.press("id:filter:done");
    await app.waitFor("id:task:t-d");
    expect(app.shows("id:task:t-p")).toBe(false);
    expect(app.shows("id:task:t-c")).toBe(false);
    await app.press("id:open:t-d");
    await app.waitFor("id:back");
    await app.press("id:back");
    await app.waitFor("id:task:t-d");
    expect(app.accessibility("id:filter:done")?.selected).toBe(true);

    await app.press("id:filter:closed");
    await app.waitFor("id:task:t-c");
    expect(app.shows("id:task:t-d")).toBe(false);
  });
}

test("Tasks page with no active tasks shows Nothing here on Active while Done and Closed still list theirs", async () => {
  const w = running();
  w.tasks = [
    task("t-d", "done", { title: "Done task" }),
    task("t-c", "closed", { title: "Closed task" }),
  ];
  const app = await openOn("tasks", w);
  await app.waitFor("text:Nothing here");
  expect(app.shows("id:task:t-d")).toBe(false);
  expect(app.shows("id:task:t-c")).toBe(false);
  await app.press("id:filter:done");
  await app.waitFor("id:task:t-d");
  await app.press("id:filter:closed");
  await app.waitFor("id:task:t-c");
});

test("one glass surface: root carries the 68% tint on macOS (solid ground elsewhere), sidebar and server page carry none", async () => {
  for (const theme of [FOUR[0], FOUR[1]] as const) {
    const w = themed(theme.choice);
    const app = await openApp(w, { colorScheme: theme.scheme, platform: "macos" });
    await app.waitFor("id:nav:inbox");
    await app.waitUntil(() => app.viewStyle("id:sheet")?.backgroundColor === theme.sheet);
    // Open sidebar: root has 68% tint, sidebar has no background of its own.
    expect(app.viewStyle("id:root")?.backgroundColor).toBe(theme.glass);
    expect(app.viewStyle("id:sidebar")?.backgroundColor).toBeUndefined();
    // Closed rail: still one surface.
    await app.press("id:sidebar-toggle");
    await app.waitUntil(() => app.layout("id:sidebar")?.width === 72);
    expect(app.viewStyle("id:root")?.backgroundColor).toBe(theme.glass);
    expect(app.viewStyle("id:sidebar")?.backgroundColor).toBeUndefined();
    // Server/Pair page sits on the same one surface with no extra tint layer.
    await app.press("id:nav:server");
    await app.waitFor("id:server-page");
    expect(app.viewStyle("id:root")?.backgroundColor).toBe(theme.glass);
    expect(app.viewStyle("id:server-page")?.backgroundColor).toBeUndefined();

    // Where the macOS material cannot be had (Linux): whole surface is solid ground.
    const solidWorld = themed(theme.choice);
    const solidApp = await openApp(solidWorld, { colorScheme: theme.scheme, platform: "linux" });
    await solidApp.waitFor("id:nav:inbox");
    await solidApp.waitUntil(() => solidApp.viewStyle("id:sheet")?.backgroundColor === theme.sheet);
    expect(solidApp.viewStyle("id:root")?.backgroundColor).toBe(theme.ground);
    expect(solidApp.viewStyle("id:sidebar")?.backgroundColor).toBeUndefined();
  }
});

test("two or more waiting tasks show '<count> tasks wait for this' in Inbox, Tasks and Project", async () => {
  const w = running();
  const t1 = task("t1", "pending", { title: "Native module", reason: "Waiting for acceptance" });
  const t2 = task("t2", "queued", { title: "Desktop shell", reason: "waiting for tasks: t1" });
  const t3 = task("t3", "queued", { title: "Menu bar", reason: "waiting for tasks: t1" });
  w.inbox = [{ kind: "task", task: t1 }];
  w.tasks = [t1, t2, t3];
  const app = await openApp(w);
  await app.waitFor("id:row:task:t1 >> text:2 tasks wait for this");

  await app.press("id:nav:tasks");
  await app.waitFor("id:task:t1 >> text:Waiting for acceptance, 2 tasks wait for this");

  await app.press("id:nav:project:p1");
  await app.waitFor("id:tasks-filter");
  await app.waitFor("id:task:t1 >> text:Waiting for acceptance, 2 tasks wait for this");
});

test("Try again reloads failed loads on Inbox, Tasks, Project and Terminal pages", async () => {
  const w = running();
  const t1 = task("t1", "pending", { title: "Ship patch" });
  w.inbox = [{ kind: "task", task: t1 }];
  w.tasks = [t1];

  let failInbox = false;
  let failTasks = false;
  w.inboxResponse = () =>
    failInbox ? { status: 503, body: { message: "inbox unavailable" } } : { body: { items: w.inbox } };
  w.tasksResponse = (request) => {
    const url = new URL(request.url);
    if (url.searchParams.getAll("state").length === 1) return { body: { tasks: [] } };
    return failTasks ? { status: 503, body: { message: "tasks unavailable" } } : { body: { tasks: w.tasks ?? [] } };
  };
  w.terminals = { status: 503, body: { message: "terminals unavailable" } };

  const app = await openApp(w);
  await app.waitFor("id:nav:tasks");

  failTasks = true;
  await app.press("id:nav:tasks");
  await app.waitFor("id:load-error >> text:tasks unavailable");
  expect(app.shows("id:retry-load >> text:Try again")).toBe(true);
  failTasks = false;
  await app.press("id:retry-load");
  await app.waitFor("id:task:t1");

  failTasks = true;
  await app.press("id:nav:project:p1");
  await app.waitFor("id:load-error >> text:tasks unavailable");
  expect(app.shows("id:retry-load >> text:Try again")).toBe(true);
  failTasks = false;
  await app.press("id:retry-load");
  await app.waitFor("id:tasks-filter");
  await app.waitFor("id:task:t1");

  failInbox = true;
  await app.press("id:nav:inbox");
  await app.waitFor("id:load-error >> text:inbox unavailable");
  expect(app.shows("id:retry-load >> text:Try again")).toBe(true);
  failInbox = false;
  await app.press("id:retry-load");
  await app.waitFor("id:row:task:t1");

  await app.press("id:nav:terminal");
  await app.waitFor("id:terminals-error >> text:terminals unavailable");
  expect(app.shows("id:retry-terminals >> text:Try again")).toBe(true);
  w.terminals = [];
  await app.press("id:retry-terminals");
  await app.waitFor("id:terminals-error", { state: "gone" });
});

// --- The raised look: controls (owner, 2026-12-19) ---------------------------

for (const theme of [FOUR[0], FOUR[1]] as const) {
  test(`${theme.id}: the primary button is a pill with the highlight, the secondary a raised pill`, async () => {
    const w = running();
    w.inbox = [{ kind: "task", task: task("t1", "pending", { reason: "Waiting for acceptance" }) }];
    w.tasks = [task("t1", "pending", { reason: "Waiting for acceptance" })];
    const app = await openApp(w, { colorScheme: theme.scheme });
    await app.waitFor("id:done:t1");
    const pill = [9999, 9999, 9999, 9999];
    const primary = app.viewStyle("id:done:t1");
    expect(primary?.cornerRadii).toEqual(pill);
    expect(primary?.backgroundColor).toBe(theme.scheme === "light" ? "#1a1a1eff" : "#ededf0ff");
    expect(primary?.boxShadow?.length).toBe(2);
    expect(primary?.boxShadow?.[0]).toMatchObject({ x: 0, y: 1, blur: 0, spread: 0, inset: true });
    expect(primary?.boxShadow?.[1]).toMatchObject({ x: 0, y: 1, blur: 2, inset: false });
    // The secondary button (Run checks again, in the toolbar) is lift with the lift shadow.
    const secondary = app.viewStyle("id:runChecksAgain:t1");
    expect(secondary?.cornerRadii).toEqual(pill);
    expect(secondary?.backgroundColor).toBe(theme.lift);
    expect(secondary?.boxShadow?.length).toBe(theme.scheme === "light" ? 2 : 1);
    expect(secondary?.boxShadow?.some((layer) => layer.inset)).toBe(false);
  });
}

test("the collapsed rail (a narrow window): a round toggle, 40 by 34 items of radius 8, the sheet of radius 20", async () => {
  const w = running();
  const app = await openApp(w, { width: 800 });
  await app.waitFor("id:nav:inbox");
  expect(app.layout("id:sidebar")?.width).toBe(72);
  expect(app.viewStyle("id:sidebar-toggle")?.cornerRadii).toEqual([9999, 9999, 9999, 9999]);
  expect(app.viewStyle("id:nav:inbox")?.cornerRadii).toEqual([8, 8, 8, 8]);
  expect([app.layout("id:nav:inbox")?.width, app.layout("id:nav:inbox")?.height]).toEqual([40, 34]);
  expect(app.viewStyle("id:sheet")?.cornerRadii).toEqual([20, 20, 20, 20]);
});

// --- The raised look: the Tasks page (owner, 2026-12-19) ---------------------

const TASK_ICONS: readonly { readonly id: string; readonly state: TaskState; readonly extra: Partial<TaskSummary>; readonly icon: string }[] = [
  { id: "a1", state: "pending", extra: { reason: "Waiting for acceptance" }, icon: "state-pending" },
  { id: "a2", state: "pending", extra: { reason: "waiting" }, icon: "state-failed" },
  { id: "a3", state: "working", extra: { step: "work" }, icon: "state-working" },
  { id: "a4", state: "working", extra: { step: "check" }, icon: "state-checking" },
  { id: "a5", state: "working", extra: { step: "review" }, icon: "state-reviewing" },
  { id: "a8", state: "working", extra: { step: "merge" }, icon: "state-merging" },
  { id: "a6", state: "queued", extra: { reason: "waiting for a1" }, icon: "state-waiting" },
  { id: "a7", state: "queued", extra: {}, icon: "state-queued" },
];

for (const theme of [FOUR[0], FOUR[1]] as const) {
  test(`${theme.id}: Tasks groups sit in a well, each row starts with its state icon, titles are 15px and second lines 13px`, async () => {
    const w = running();
    w.tasks = TASK_ICONS.map((entry) => task(entry.id, entry.state, { title: `title ${entry.id}`, ...entry.extra }));
    w.taskDetails.set("a2", taskDetail(task("a2", "pending", { reason: "waiting" }), { checks: ["bun test"], check: { passed: false, current: true, reason: "a test failed" } }));
    const app = await openOn("tasks", w, { colorScheme: theme.scheme });
    await app.waitFor("id:task:a7");
    // The page's title is 26px.
    expect(app.spanStyle("id:title >> text:Tasks").fontSize).toBe(26);
    // The icon of each row, drawn through Icon.
    for (const entry of TASK_ICONS) {
      await app.waitFor(`id:task:${entry.id} >> id:icon:${entry.icon}`);
    }
    // A row: radius 12, no shadow unless selected; the group's well is behind it (radius 16 in `well`).
    expect(app.viewStyle("id:task:a1")?.cornerRadii).toEqual([12, 12, 12, 12]);
    expect(app.viewStyle("id:task:a1")?.backgroundColor).toBeUndefined();
    expect(app.viewStyle("id:task:a1")?.boxShadow).toBeUndefined();
    expect(app.layout("id:task:a1 >> id:icon:state-pending")).toMatchObject({ width: 16, height: 16 });
    expect(app.layout("id:task:a1")?.height).toBeGreaterThanOrEqual(58);
    // Title 15px, second line 13px.
    expect(app.spanStyle("id:title:a1 >> text:title a1").fontSize).toBe(15);
    expect(app.spanStyle("id:task:a1 >> text:Waiting for acceptance").fontSize).toBe(13);
    // The well and its group heading: 14px, 600.
    expect(app.spanStyle("id:group:pending >> text:Pending").fontSize).toBe(14);
    expect(app.spanStyle("id:group:pending >> text:Pending").fontWeight).toBe(600);
    expect(app.viewStyle("id:group:pending")?.backgroundColor).toBeUndefined();
    expect(app.viewStyle("id:well:group:pending")?.backgroundColor).toBe(theme.well);
    expect(app.viewStyle("id:well:group:pending")?.cornerRadii).toEqual([16, 16, 16, 16]);
    expect(app.viewStyle("id:well:group:pending")?.boxShadow).toBeUndefined();
  });
}

test("a task opened from Tasks is the raised row when the page comes back; a new filter clears it", async () => {
  const w = running();
  w.tasks = [task("a1", "pending", { title: "first", reason: "waiting" }), task("a2", "pending", { title: "second", reason: "waiting" })];
  const app = await openOn("tasks", w);
  await app.waitFor("id:task:a2");
  expect(app.viewStyle("id:task:a1")?.boxShadow).toBeUndefined();
  expect(app.viewStyle("id:task:a2")?.boxShadow).toBeUndefined();
  await app.press("id:open:a2");
  await app.waitFor("id:back");
  await app.press("id:back");
  await app.waitFor("id:task:a2");
  expect(app.viewStyle("id:task:a2")?.backgroundColor).toBe("#ffffffff");
  expect(app.viewStyle("id:task:a2")?.boxShadow?.length).toBe(2);
  expect(app.viewStyle("id:task:a1")?.boxShadow).toBeUndefined();
  await app.press("id:filter:done");
  await app.waitFor("id:task:a2", { state: "gone" });
  await app.press("id:filter:active");
  await app.waitFor("id:task:a2");
  expect(app.viewStyle("id:task:a2")?.boxShadow).toBeUndefined();
});

test("a person's theme file sets lift and its shadow: the chosen filter pill is nsh's indicator, drawn by pillClass and pillStyle, and no tab draws a lift of its own", async () => {
  const w = running();
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, theme: { light: "soft" } }));
  w.files.set(
    `${THEMES}/soft.tokens`,
    JSON.stringify({ $extensions: { "io.operad.desktop": { extends: "light" } }, surface: { lift: { $value: "#FAFAFA" } }, shadow: { lift: { $value: "0 1px 2px rgba(0,0,0,.3)" } } }),
  );
  w.tasks = [task("t1", "pending", { title: "first", reason: "waiting" })];
  const app = await openOn("tasks", w);
  await app.waitFor("id:filter:active");
  // A headless run shows the indicator's frame only (its style is held by test/logic/motion.test.ts): it stands on the chosen tab, which draws nothing of its own.
  await app.waitUntil(() => indicatorOf(app, "tasks-filter")?.x === app.layout("id:filter:active")?.x);
  expect(app.viewStyle("id:filter:active")?.backgroundColor).toBeUndefined();
  expect(app.viewStyle("id:filter:active")?.boxShadow).toBeUndefined();
  expect(app.viewStyle("id:more:t1")?.boxShadow).toBeUndefined();
});

// --- The settings page: the page and the choice of theme ---------------------

test("Settings is the last page of the sidebar, open and closed, and opens the page with its bar, its list and the 680px column", async () => {
  const w = themed(undefined);
  const app = await openApp(w);
  await app.waitFor("id:nav:settings");
  expect(app.shows("id:nav:settings >> text:Settings")).toBe(true);
  const settings = app.layout("id:nav:settings");
  const server = app.layout("id:nav:server");
  expect(settings !== null && server !== null && settings.y < server.y).toBe(true);
  await app.press("id:nav:settings");
  await app.waitFor("id:settings-bar");
  expect(app.shows("id:settings-bar >> text:Settings")).toBe(true);
  expect(app.accessibility("id:nav:settings")?.selected).toBe(true);
  expect(app.accessibility("id:section:theme:item")?.selected).toBe(true);
  expect(app.layout("id:settings-list")?.width).toBe(200);
  expect(app.layout("id:settings-column")?.width).toBe(680);
  // The list holds the sections built so far, Language, Theme and Fonts, and no Tailnet.
  expect(app.shows("id:section:fonts:item")).toBe(true);
  expect(app.shows("id:section:tailnet:item")).toBe(false);

  await app.press("id:sidebar-toggle");
  await app.waitUntil(() => app.layout("id:sidebar")?.width === 72);
  expect(app.accessibility("id:nav:settings")?.label).toBe("Settings");
  expect(app.accessibility("id:nav:settings")?.selected).toBe(true);
  await app.press("id:nav:inbox");
  await app.press("id:nav:settings");
  await app.waitFor("id:settings-bar");
});

test("in a narrow window the list of sections shows alone, and a back button leads to it", async () => {
  const w = themed(undefined);
  const app = await openOn("settings", w, { width: 760 });
  await app.waitFor("id:section:theme:item");
  expect(app.shows("id:section:theme")).toBe(false);
  await app.press("id:section:theme:item");
  await app.waitFor("id:section:theme");
  expect(app.shows("id:section:theme:item")).toBe(false);
  await app.press("id:back");
  await app.waitFor("id:section:theme:item");
});

test("one row of swatches for each appearance: the four built-in themes and each theme file, each drawn in its own colours", async () => {
  const w = themed({ light: "dawn" });
  w.files.set(`${THEMES}/dawn.tokens`, JSON.stringify({ $extensions: { "io.operad.desktop": { extends: "light" } }, color: { sheet: { $value: "#FFFDF8" } } }));
  const app = await openApp(w);
  await app.press("id:nav:settings");
  await app.waitFor("id:theme-row:dark");
  expect(app.shows("id:theme-row:light >> text:When the system is light")).toBe(true);
  expect(app.shows("id:theme-row:dark >> text:When the system is dark")).toBe(true);
  for (const scheme of ["light", "dark"]) {
    for (const id of ["light", "dark", "paper", "paper-dark", "dawn"]) expect(app.shows(`id:swatch:${scheme}:${id}`)).toBe(true);
  }
  expect(app.viewStyle("id:swatch-box:light:paper")?.backgroundColor).toBe(FOUR[2].sheet);
  expect(app.viewStyle("id:swatch-box:dark:paper-dark")?.backgroundColor).toBe(FOUR[3].sheet);
  expect(app.viewStyle("id:swatch-box:light:dawn")?.backgroundColor).toBe("#fffdf8ff");
  expect(app.accessibility("id:swatch:light:dawn")?.checked).toBe("true");
  expect(app.accessibility("id:swatch:light:light")?.checked).toBe("false");
  expect(app.accessibility("id:swatch:dark:dark")?.checked).toBe("true");
  expect(app.accessibility("id:swatch:dark:paper")?.label).toBe("Paper");
  expect(app.accessibility("id:swatch:dark:paper-dark")?.label).toBe("Paper dark");
  expect(app.accessibility("id:swatch:light:dawn")?.label).toBe("dawn");
  expect(app.shows("id:swatch:light:paper-dark >> text:Paper dark")).toBe(true);
});

test("picking a theme for the system's appearance changes the window at once and is kept in desktop.json with its other keys", async () => {
  const w = themed({ light: "paper", dark: "paper-dark" });
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, unknown: [1], theme: { light: "paper", dark: "paper-dark" } }));
  const app = await openApp(w);
  await app.press("id:nav:settings");
  await app.waitFor("id:swatch:light:light");
  await app.waitUntil(() => app.viewStyle("id:sheet")?.backgroundColor === FOUR[2].sheet);
  // The dark row is not the appearance now: the window stays.
  await app.press("id:swatch:dark:dark");
  await app.waitUntil(() => JSON.parse(w.files.get(SETTINGS) ?? "{}").theme?.dark === "dark");
  expect(app.viewStyle("id:sheet")?.backgroundColor).toBe(FOUR[2].sheet);
  expect(app.accessibility("id:swatch:dark:dark")?.checked).toBe("true");
  // The light row is: the window changes.
  await app.press("id:swatch:light:dark");
  await app.waitUntil(() => app.viewStyle("id:sheet")?.backgroundColor === FOUR[1].sheet);
  expect(JSON.parse(w.files.get(SETTINGS) ?? "{}")).toEqual({ setupDone: ["local"], askedService: true, unknown: [1], theme: { light: "dark", dark: "dark" } });
  // The dark appearance now shows the chosen dark row's theme.
  await app.press("id:swatch:dark:paper-dark");
  await app.setColorScheme("dark");
  await app.waitUntil(() => app.viewStyle("id:sheet")?.backgroundColor === FOUR[3].sheet);
  const restarted = await openApp(w);
  await restarted.waitFor("id:nav:inbox");
  await restarted.waitUntil(() => restarted.viewStyle("id:sheet")?.backgroundColor === FOUR[1].sheet);
});

test("a swatch is reached and chosen from the keyboard", async () => {
  const w = themed(undefined);
  const app = await openApp(w);
  await app.press("id:nav:settings");
  await app.waitFor("id:swatch:light:paper");
  // Tab past the 12 sidebar buttons, the six list items and the versions to the first swatch (light), then two on to paper.
  for (let i = 0; i < 22; i += 1) await app.keyboard.press("tab");
  await app.keyboard.press("enter");
  expect(app.accessibility("id:swatch:light:paper")?.checked).toBe("true");
  await app.waitUntil(() => JSON.parse(w.files.get(SETTINGS) ?? "{}").theme?.light === "paper");
  await app.waitUntil(() => app.viewStyle("id:sheet")?.backgroundColor === FOUR[2].sheet);
});

test("a chosen theme that is missing or refused: the built-in one shows in use, with the refusal line", async () => {
  const w = themed({ light: "dim", dark: "ghost" });
  w.files.set(`${THEMES}/dim.tokens`, JSON.stringify({ $extensions: { "io.operad.desktop": { extends: "light" } }, color: { weak: { $value: "#A0A0A8" } } }));
  const app = await openApp(w);
  await app.press("id:nav:settings");
  await app.waitFor("id:not-used:light");
  expect(app.shows("text:Not used: weak on ground is 2.10:1, below 4.5:1")).toBe(true);
  expect(app.shows("text:Not used: there is no such theme")).toBe(true);
  expect(app.accessibility("id:swatch:light:light")?.checked).toBe("true");
  expect(app.accessibility("id:swatch:dark:dark")?.checked).toBe("true");
  expect(app.shows("id:swatch:light:dim")).toBe(false);
  expect(app.viewStyle("id:sheet")?.backgroundColor).toBe(FOUR[0].sheet);
});

// --- Theme files: import and remove ------------------------------------------

const DAWN = JSON.stringify({ $extensions: { "io.operad.desktop": { extends: "light", name: "Dawn" } }, color: { sheet: { $value: "#FFFDF8" } } });
// A small light VS Code theme written for the tests: comments, trailing commas, and a description colour too faint on its sheet.
const DAYLIGHT = `// A small light theme.
{
  "name": "Test Daylight",
  "type": "light",
  "colors": {
    "editor.background": "#FAF6EC",
    "editor.foreground": "#2A2A33",
    "sideBar.background": "#EFE9DA",
    "textLink.foreground": "#1F5FBF",
    "descriptionForeground": "#9A9A9A", /* too faint on this sheet */
  },
  "tokenColors": [{ "scope": ["keyword"], "settings": { "foreground": "#8A2BE2" } },],
}
`;
// A dark one, by its background alone (no type).
const MIDNIGHT = JSON.stringify({ name: "Midnight", colors: { "editor.background": "#101820", "editor.foreground": "#D8DEE9" } });

const themeFile = (name: string): string => `${THEMES}/${name}`;
const folderNames = (w: World): string[] => [...w.files.keys()].filter((path) => path.startsWith(`${THEMES}/`)).map((path) => path.slice(THEMES.length + 1)).sort();

test("Theme files: each file of the folder with its theme's name, its file and Remove; a refused file stays listed with its line; names are cleaned", async () => {
  const w = themed(undefined);
  w.files.set(themeFile("dawn.tokens"), JSON.stringify({ $extensions: { "io.operad.desktop": { extends: "light", name: "Da\u202Ewn\u0007  Light" } }, color: { sheet: { $value: "#FFFDF8" } } }));
  w.files.set(themeFile("night.tokens"), JSON.stringify({ $description: "Converted from a VS Code theme", $extensions: { "io.operad.desktop": { extends: "dark", name: "Night" } }, color: { sheet: { $value: "#1E2230" } } }));
  w.files.set(themeFile("dim.tokens"), JSON.stringify({ $extensions: { "io.operad.desktop": { extends: "light" } }, color: { weak: { $value: "#A0A0A8" } } }));
  w.files.set(themeFile("huge.tokens"), " ".repeat(512 * 1024 + 1));
  w.files.set(themeFile("old.json"), "{}");
  const app = await openApp(w);
  await app.press("id:nav:settings");
  await app.waitFor("id:theme-files");
  expect(app.shows("text:Theme files")).toBe(true);
  expect(app.shows("id:theme-file:old.json")).toBe(false);
  expect(app.shows("id:theme-file:dawn.tokens >> text:Dawn Light")).toBe(true);
  expect(app.shows("id:theme-file:dawn.tokens >> text:dawn.tokens")).toBe(true);
  expect(app.shows("id:theme-file:dawn.tokens >> text:VS Code theme")).toBe(false);
  expect(app.shows("id:theme-file:night.tokens >> text:Night")).toBe(true);
  expect(app.shows("id:theme-file:night.tokens >> text:VS Code theme")).toBe(true);
  expect(app.shows("id:theme-file:dim.tokens >> text:Not used: weak on ground is 2.10:1, below 4.5:1")).toBe(true);
  expect(app.shows("id:theme-file:huge.tokens >> text:Not used:")).toBe(true);
  // A file whose name shows nothing is named by what is shown of it, once.
  w.files.set(themeFile("\u202E.tokens"), "{nope");
  const hidden = await openApp(w);
  await hidden.press("id:nav:settings");
  await hidden.waitFor("id:theme-files");
  expect(hidden.texts().filter((line) => line === ".tokens")).toHaveLength(1);
  // A refused file has no swatch, a used one has.
  expect(app.shows("id:swatch:light:dawn")).toBe(true);
  expect(app.shows("id:swatch:light:dim")).toBe(false);
  expect(app.shows("id:swatch:light:huge")).toBe(false);
  // Remove names its file; the import button and its hint are there.
  expect(app.accessibility("id:remove:dawn.tokens")?.name).toBe("Remove Dawn Light");
  expect(app.shows("id:remove:dim.tokens >> text:Remove")).toBe(true);
  expect(app.shows("id:import-theme >> text:Import a theme…")).toBe(true);
  expect(app.shows("text:A .tokens file or a VS Code theme. It is checked before it is used.")).toBe(true);
});

test("Import a theme: the system's file dialog opens for one .tokens or .json file, a .tokens file is copied in as it is under a lowercase id, and it never takes a taken name", async () => {
  const w = themed(undefined);
  const app = await openApp(w);
  await app.press("id:nav:settings");
  await app.waitFor("id:import-theme");
  expect(app.shows("id:theme-files")).toBe(false);
  w.picks.push({ name: "Dusk Theme.tokens", text: DAWN });
  await app.press("id:import-theme");
  await app.waitFor("id:theme-file:dusk-theme.tokens");
  expect(w.pickOptions[0]).toMatchObject({ kind: "files", multiple: false, maxSize: 512 * 1024, filters: [{ name: "Theme files", extensions: ["tokens", "json"] }] });
  expect(w.files.get(themeFile("dusk-theme.tokens"))).toBe(DAWN);
  expect(app.shows("id:swatch:light:dusk-theme")).toBe(true);
  expect(app.shows("id:import-refused")).toBe(false);
  // The same name again, and a built-in theme's name: each gets a number, nothing is overwritten.
  w.picks.push({ name: "Dusk Theme.tokens", text: JSON.stringify({ $extensions: { "io.operad.desktop": { extends: "dark" } }, color: { sheet: { $value: "#222233" } } }) });
  await app.press("id:import-theme");
  await app.waitFor("id:theme-file:dusk-theme-2.tokens");
  w.picks.push({ name: "Light.tokens", text: DAWN });
  await app.press("id:import-theme");
  await app.waitFor("id:theme-file:light-2.tokens");
  expect(w.files.get(themeFile("dusk-theme.tokens"))).toBe(DAWN);
  expect(folderNames(w)).toEqual(["dusk-theme-2.tokens", "dusk-theme.tokens", "light-2.tokens"]);
  // Cancelling the dialog changes nothing.
  await app.press("id:import-theme");
  expect(folderNames(w).length).toBe(3);
});

test("Import a theme: a VS Code theme (comments and trailing commas allowed) is written in the app's format over the nearest built-in theme, its faint text colour moved until it passes", async () => {
  const w = themed(undefined);
  const app = await openApp(w);
  await app.press("id:nav:settings");
  await app.waitFor("id:import-theme");
  w.picks.push({ name: "Test Daylight.json", text: DAYLIGHT });
  await app.press("id:import-theme");
  await app.waitFor("id:theme-file:test-daylight.tokens");
  const written = JSON.parse(w.files.get(themeFile("test-daylight.tokens")) ?? "{}");
  expect(written.$extensions["io.operad.desktop"]).toEqual({ name: "Test Daylight", extends: "paper" });
  expect(written.color.sheet.$value).toBe("#faf6ec");
  expect(written.color.ink.$value).toBe("#2a2a33");
  expect(written.color["syn-k"].$value).toBe("#8a2be2");
  expect(written.color.weak.$value).not.toBe("#9a9a9a");
  expect(app.shows("id:theme-file:test-daylight.tokens >> text:Test Daylight")).toBe(true);
  expect(app.shows("id:theme-file:test-daylight.tokens >> text:VS Code theme")).toBe(true);
  expect(app.viewStyle("id:swatch-box:light:test-daylight")?.backgroundColor).toBe("#faf6ecff");
  expect(app.shows("id:import-refused")).toBe(false);
  // A dark one by its background alone: it is laid over a dark built-in theme.
  w.picks.push({ name: "midnight.json", text: MIDNIGHT });
  await app.press("id:import-theme");
  await app.waitFor("id:theme-file:midnight.tokens");
  expect(JSON.parse(w.files.get(themeFile("midnight.tokens")) ?? "{}").$extensions["io.operad.desktop"].extends).toBe("dark");
});

test("Import a theme: a refused file writes nothing and shows its line; a file too large is refused unread", async () => {
  const w = themed(undefined);
  const app = await openApp(w);
  await app.press("id:nav:settings");
  await app.waitFor("id:import-theme");
  w.picks.push({ name: "broken.tokens", text: "{nope" });
  await app.press("id:import-theme");
  await app.waitFor("id:import-refused");
  expect(app.shows("id:import-refused >> text:broken.tokens")).toBe(true);
  expect(app.shows("id:import-refused >> text:Not used: it is not JSON")).toBe(true);
  expect(folderNames(w)).toEqual([]);
  w.picks.push({ name: "weak.tokens", text: JSON.stringify({ $extensions: { "io.operad.desktop": { extends: "light" } }, color: { weak: { $value: "#A0A0A8" } } }) });
  await app.press("id:import-theme");
  await app.waitUntil(() => app.shows("text:Not used: weak on ground is 2.10:1, below 4.5:1"));
  expect(folderNames(w)).toEqual([]);
  w.picks.push({ name: "huge.json", size: 600 * 1024 });
  await app.press("id:import-theme");
  await app.waitUntil(() => app.shows("id:import-refused >> text:Not used:") && app.shows("id:import-refused >> text:huge.json"));
  w.picks.push({ name: "notes.txt", text: "hello" });
  await app.press("id:import-theme");
  await app.waitUntil(() => app.shows("id:import-refused >> text:notes.txt"));
  // A VS Code theme whose grounds leave no text colour that passes on all of them is refused with the loader's line.
  w.picks.push({ name: "clash.json", text: JSON.stringify({ type: "dark", colors: { "editor.background": "#808080", "sideBar.background": "#000000", "list.hoverBackground": "#FFFFFF" } }) });
  await app.press("id:import-theme");
  await app.waitUntil(() => app.texts().some((line) => /^Not used: \w+ on \w+ is \d+\.\d+:1, below /.test(line)));
  expect(folderNames(w)).toEqual([]);
  // The next file that works takes the line away.
  w.picks.push({ name: "fine.tokens", text: DAWN });
  await app.press("id:import-theme");
  await app.waitFor("id:theme-file:fine.tokens");
  expect(app.shows("id:import-refused")).toBe(false);
});

test("Remove deletes that file alone; the appearance that had it chosen goes back to the built-in theme and desktop.json keeps the rest", async () => {
  const w = themed({ light: "dawn", dark: "dawn" });
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, unknown: [1], theme: { light: "dawn", dark: "dawn" } }));
  w.files.set(themeFile("dawn.tokens"), DAWN);
  w.files.set(themeFile("other.tokens"), DAWN);
  const app = await openApp(w);
  await app.press("id:nav:settings");
  await app.waitFor("id:theme-file:dawn.tokens");
  await app.waitUntil(() => app.viewStyle("id:sheet")?.backgroundColor === "#fffdf8ff");
  await app.press("id:remove:dawn.tokens");
  await app.waitUntil(() => !app.shows("id:theme-file:dawn.tokens"));
  expect(folderNames(w)).toEqual(["other.tokens"]);
  expect(app.shows("id:theme-file:other.tokens")).toBe(true);
  expect(app.accessibility("id:swatch:light:light")?.checked).toBe("true");
  expect(app.accessibility("id:swatch:dark:dark")?.checked).toBe("true");
  expect(app.viewStyle("id:sheet")?.backgroundColor).toBe(FOUR[0].sheet);
  expect(app.shows("id:not-used:light")).toBe(false);
  await app.waitUntil(() => JSON.parse(w.files.get(SETTINGS) ?? "{}").theme?.dark === "dark");
  expect(JSON.parse(w.files.get(SETTINGS) ?? "{}")).toEqual({ setupDone: ["local"], askedService: true, unknown: [1], theme: { light: "light", dark: "dark" } });
});

test("Import a theme and Remove are reached and used from the keyboard, each with its own accessible name", async () => {
  const none = themed(undefined);
  none.picks.push({ name: "kb.tokens", text: DAWN });
  const first = await openApp(none);
  await first.press("id:nav:settings");
  await first.waitFor("id:import-theme");
  expect(first.accessibility("id:import-theme")?.name).toBe("Import a theme…");
  // Tab past the 12 sidebar buttons, the six list items, the versions, the eight swatches, the Transparency slider and the Bot Avatar and Pixel rooms switches to Import a theme…
  for (let i = 0; i < 31; i += 1) await first.keyboard.press("tab");
  await first.keyboard.press("enter");
  await first.waitFor("id:theme-file:kb.tokens");
  expect(folderNames(none)).toEqual(["kb.tokens"]);
  // Now one file is listed, which adds a swatch to each row: its Remove comes after ten swatches, the slider and the two switches.
  const some = themed(undefined);
  some.files.set(themeFile("kb.tokens"), DAWN);
  const second = await openApp(some);
  await second.press("id:nav:settings");
  await second.waitFor("id:remove:kb.tokens");
  expect(second.accessibility("id:remove:kb.tokens")?.name).toBe("Remove Dawn");
  for (let i = 0; i < 33; i += 1) await second.keyboard.press("tab");
  await second.keyboard.press("enter");
  await second.waitUntil(() => !second.shows("id:theme-file:kb.tokens"));
  expect(folderNames(some)).toEqual([]);
});

test("the sidebar's line for a refused theme file is cleaned and capped like the others", async () => {
  const w = themed({ light: "wild", dark: "dark" });
  w.files.set(themeFile("wild.tokens"), JSON.stringify({ color: { ink: { $value: `${"\u202E"}${"q".repeat(400)}` } } }));
  const app = await openApp(w);
  await app.waitFor("id:theme-problem");
  const line = app.texts().find((text) => text.startsWith("wild.tokens:")) ?? "";
  expect(line.length).toBeGreaterThan(100);
  expect(line.length).toBeLessThanOrEqual(160);
  expect(line.includes("\u202E")).toBe(false);
});

test("Remove does not follow a link: a theme file that is a link out of the folder stays, with its line", async () => {
  const w = themed(undefined);
  w.files.set(themeFile("linked.tokens"), DAWN);
  w.links.add(themeFile("linked.tokens"));
  const app = await openApp(w);
  await app.press("id:nav:settings");
  await app.waitFor("id:remove:linked.tokens");
  await app.press("id:remove:linked.tokens");
  await app.waitFor("id:import-refused");
  expect(app.shows("id:import-refused >> text:Not used:")).toBe(true);
  expect(folderNames(w)).toEqual(["linked.tokens"]);
});

function speaking(language: unknown): World {
  const w = running();
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, unknown: [1], ...(language === undefined ? {} : { language }) }));
  return w;
}

test("language: the system's Simplified Chinese gives the Chinese words; Traditional Chinese and any other give English", async () => {
  for (const [languages, nav] of [
    [["zh-CN"], "收件箱"],
    [["zh-Hans-SG", "en-US"], "收件箱"],
    [["zh"], "收件箱"],
    [["zh-TW"], "Inbox"],
    [["zh-Hant-HK"], "Inbox"],
    [["fr-FR", "zh-CN"], "Inbox"],
    [["en-US"], "Inbox"],
  ] as const) {
    const app = await openApp(speaking(undefined), { languages: [...languages] });
    await app.waitFor("id:nav:inbox");
    expect(app.shows(`id:nav:inbox >> text:${nav}`)).toBe(true);
  }
});

test("language: a choice of English or Chinese in desktop.json wins over the system's", async () => {
  const zh = await openApp(speaking("zh-Hans"), { languages: ["en-US"] });
  await zh.waitFor("id:nav:inbox");
  expect(zh.shows("id:nav:inbox >> text:收件箱")).toBe(true);
  const en = await openApp(speaking("en"), { languages: ["zh-CN"] });
  await en.waitFor("id:nav:inbox");
  expect(en.shows("id:nav:inbox >> text:Inbox")).toBe(true);
});

test("language: a broken or unknown value falls back to following the system and the app starts", async () => {
  for (const value of ["klingon", 3, null, ["en"]]) {
    const app = await openApp(speaking(value), { languages: ["zh-CN"] });
    await app.waitFor("id:nav:inbox");
    expect(app.shows("id:nav:inbox >> text:收件箱")).toBe(true);
  }
  const w = running();
  w.files.set(SETTINGS, "{not json");
  const app = await openApp(w, { languages: ["en-US"] });
  await app.waitFor("id:nav:inbox");
  expect(app.shows("id:nav:inbox >> text:Inbox")).toBe(true);
});

test("language: the Language section lists three choices, each named in its own language, and the page follows a choice at once", async () => {
  const w = speaking(undefined);
  const app = await openApp(w, { languages: ["en-US"] });
  await app.press("id:nav:settings");
  await app.press("id:section:language:item");
  await app.waitFor("id:language:zh-Hans");
  expect(app.shows("text:Follow the system")).toBe(true);
  expect(app.shows("text:English")).toBe(true);
  expect(app.shows("text:简体中文")).toBe(true);
  expect(app.accessibility("id:language:system")?.checked).toBe("true");
  await app.press("id:language:zh-Hans");
  await app.waitFor("text:跟随系统");
  expect(app.shows("text:English")).toBe(true);
  expect(app.shows("text:简体中文")).toBe(true);
  expect(app.shows("text:设置")).toBe(true);
  expect(app.shows("text:收件箱")).toBe(true);
  expect(app.shows("text:Settings")).toBe(false);
  expect(app.accessibility("id:language:zh-Hans")?.checked).toBe("true");
  expect(app.accessibility("id:language:system")?.checked).toBe("false");
  await app.waitUntil(() => JSON.parse(w.files.get(SETTINGS) ?? "{}").language === "zh-Hans");
  expect(JSON.parse(w.files.get(SETTINGS) ?? "{}")).toEqual({ setupDone: ["local"], askedService: true, unknown: [1], language: "zh-Hans" });
  await app.press("id:language:en");
  await app.waitFor("text:Follow the system");
  expect(app.shows("text:Inbox")).toBe(true);
  await app.waitUntil(() => JSON.parse(w.files.get(SETTINGS) ?? "{}").language === "en");
  await app.press("id:language:system");
  await app.waitUntil(() => JSON.parse(w.files.get(SETTINGS) ?? "{}").language === "system");
  expect(app.shows("text:Follow the system")).toBe(true);
  // The system's language changes while the app follows it.
  await app.setLocaleSettings({ languages: ["zh-CN"] });
  await app.waitFor("text:跟随系统");
});

test("language: a language row has its name as its accessible name and is chosen from the keyboard", async () => {
  const w = speaking(undefined);
  const app = await openApp(w, { languages: ["en-US"] });
  await app.press("id:nav:settings");
  await app.press("id:section:language:item");
  await app.waitFor("id:language:system");
  expect(app.accessibility("id:language:system")?.label).toBe("Follow the system");
  expect(app.accessibility("id:language:en")?.label).toBe("English");
  expect(app.accessibility("id:language:zh-Hans")?.label).toBe("简体中文");
  // Tab past the 12 sidebar buttons , the six list items and the versions to the first row (the 20th stop), then two on to Chinese.
  for (let i = 0; i < 22; i += 1) await app.keyboard.press("tab");
  await app.keyboard.press("enter");
  expect(app.accessibility("id:language:zh-Hans")?.checked).toBe("true");
  await app.waitUntil(() => JSON.parse(w.files.get(SETTINGS) ?? "{}").language === "zh-Hans");
});

test("language: the pages, the task actions and the menu bar follow the language", async () => {
  const w = speaking("zh-Hans");
  w.inbox = [{ kind: "task", task: task("t1", "pending", { reason: "Waiting for acceptance" }) }];
  w.usage = [CLAUDE];
  const app = await openApp(w);
  await app.waitFor("id:done:t1");
  expect(app.shows("id:done:t1 >> text:完成")).toBe(true);
  // A state and its reason are one line with the Chinese comma.
  expect(app.shows("text:待处理，Waiting for acceptance")).toBe(true);
  await app.waitUntil(() => labels(w.menus.at(-1) ?? []).includes("打开 operad"));
  expect(labels(w.menus.at(-1) ?? []).slice(-3)).toEqual(["打开 operad", "设置", "退出 operad"]);
  // A change of language draws the menu again.
  await app.press("id:nav:settings");
  await app.press("id:section:language:item");
  await app.press("id:language:en");
  await app.waitUntil(() => labels(w.menus.at(-1) ?? []).includes("Open operad"));
  expect(labels(w.menus.at(-1) ?? []).slice(-3)).toEqual(["Open operad", "Settings", "Quit operad"]);
});

test("language: the pairing line is one sentence in each language", async () => {
  for (const [languages, line] of [
    [["en-US"], "Run operad pair on the computer with the server, then paste its link here."],
    [["zh-CN"], "在运行服务器的电脑上执行 operad pair，然后把链接粘贴到这里。"],
  ] as const) {
    const w = world();
    w.answer = "no";
    const app = await openApp(w, { languages: [...languages] });
    await app.waitFor("id:pair");
    expect(app.shows(`text:${line}`)).toBe(true);
  }
});

test("language: the Theme section names the four built-in themes in Chinese", async () => {
  const app = await openApp(speaking("zh-Hans"));
  await app.press("id:nav:settings");
  await app.waitFor("id:swatch:light:light");
  for (const name of ["浅色", "深色", "纸张", "纸张深色"]) expect(app.shows(`text:${name}`)).toBe(true);
  for (const name of ["Light", "Dark", "Paper", "Paper dark"]) expect(app.shows(`text:${name}`)).toBe(false);
  expect(app.accessibility("id:swatch:light:paper-dark")?.label).toBe("纸张深色");
});

test("language: a review's findings show their severity in Chinese", async () => {
  const w = speaking("zh-Hans");
  const reviewTask = task("t-rev", "done", { title: "Review of desktop design" });
  w.tasks = [reviewTask];
  w.taskDetails.set("t-rev", taskDetail(reviewTask, { instructions: ["Review the change."], brief: ".operad/brief/review.md" }));
  const findingsJson = JSON.stringify(
    (["critical", "major", "minor", "nit"] as const).map((severity) => ({ severity, file: "a.ts", line: 1, summary: `s ${severity}`, fix: "" })),
  );
  w.chats.set("chat-t-rev", chat({
    id: "chat-t-rev",
    kind: "task",
    owner: "t-rev",
    agent: "pi",
    task: reviewTask,
    messages: [
      message("m1", "Review the change.\n\n---\n\n## Review rules\n\nCheck.", { from: "person", added: "Read only.", sender: { type: "session", id: "s1" }, time: 1_000_000 }),
      message("m2", `One thing.\n\n\`\`\`findings\n${findingsJson}\n\`\`\``, { time: 1_060_000 }),
    ],
    lastEventId: "2",
  }));
  const app = await openOn("tasks", w);
  await app.waitFor("id:filter:done");
  await app.press("id:filter:done");
  await app.waitFor("id:open:t-rev");
  await app.press("id:open:t-rev");
  await app.waitFor("id:findings-list");
  for (const [at, word] of ["严重", "重要", "次要", "细节"].entries()) expect(app.shows(`id:finding:${at} >> text:${word}`)).toBe(true);
  for (const word of ["critical", "major", "minor", "nit"]) expect(app.shows(`text:${word}`)).toBe(false);
});

// 261219-drtm part 1: how long the check took, at the right of the Checks row.
/** The detail the server of `w` has for a task a test put there. */
function servedDetail(w: World, id: string): TaskDetail {
  const found = w.taskDetails.get(id);
  if (found === undefined) throw new Error(`no detail: ${id}`);
  return found;
}

const detailOf = (summary: TaskSummary, extra: Partial<TaskDetail> = {}): TaskDetail =>
  taskDetail(summary, { checks: ["bun test"], check: { passed: true, current: true }, ...extra });

for (const theme of FOUR) {
  test(`${theme.id}: the Checks row ends with how long the latest finished check took, in the weak colour; the Review row has no value`, async () => {
    const w = themed(theme.choice);
    const t1 = task("t1", "pending", { title: "Timed", reason: "Waiting for acceptance" });
    w.inbox = [{ kind: "task", task: t1 }];
    w.tasks = [t1];
    w.taskDetails.set(
      "t1",
      detailOf(t1, {
        links: [
          { number: 1, kind: "check", state: "failed", startedAt: 1_000, endedAt: 11_000 },
          { number: 2, kind: "check", state: "passed", startedAt: 20_000, endedAt: 248_000 },
        ],
        review: { id: "r1", state: "done", commit: "abc", findings: [] },
      }),
    );
    const app = await openApp(w, { colorScheme: theme.scheme });
    await app.waitFor("id:meta-checks >> text:3m 48s");
    expect(app.spanStyle("id:meta-checks >> text:3m 48s").color).toBe(theme.weak);
    expect(app.spanStyle("id:meta-checks >> text:3m 48s").fontSize).toBe(13);
    // The review's model is not on the page's reads: the Review row has only its words.
    expect(app.shows("id:meta-review >> text:no findings")).toBe(true);
    expect(app.shows("id:meta-review >> text:3m 48s")).toBe(false);
  });
}

test("a task whose detail has no links shows Checks without a time, and its opened page too", async () => {
  const w = running();
  const t1 = task("t1", "pending", { title: "Old", reason: "Waiting for acceptance" });
  w.inbox = [{ kind: "task", task: t1 }];
  w.tasks = [t1];
  w.taskDetails.set("t1", detailOf(t1));
  const app = await openApp(w);
  await app.waitFor("id:meta-checks");
  expect(app.shows("id:check-took")).toBe(false);
  await app.press("id:nav:tasks");
  await app.waitFor("id:open:t1");
  await app.press("id:open:t1");
  await app.waitFor("id:meta-checks");
  expect(app.shows("id:check-took")).toBe(false);
});

test("an opened task's Checks row shows the time from its own detail", async () => {
  const w = running();
  const t1 = task("t1", "pending", { title: "Timed", reason: "Waiting for acceptance" });
  w.tasks = [t1];
  w.taskDetails.set("t1", detailOf(t1, { links: [{ number: 1, kind: "check", state: "passed", startedAt: 0, endedAt: 48_000 }] }));
  const app = await openOn("tasks", w);
  await app.waitFor("id:open:t1");
  await app.press("id:open:t1");
  await app.waitFor("id:meta-checks >> text:48s");
});

// 261219-drtm part 2: the New terminal popover.
const bodiesOf = (w: World, key: string): unknown[] => (w.sent.get(key) ?? []).map((body) => JSON.parse(body) as unknown);

test("New terminal opens a popover with Login shell and Command, the projects, Home folder, Cancel and New terminal; nothing of it is on the page before", async () => {
  const w = running();
  const app = await openApp(w);
  await app.press("id:nav:terminal");
  await app.waitFor("text:Nothing here");
  expect(app.shows("id:new-terminal-popover")).toBe(false);
  expect(app.shows("id:command")).toBe(false);
  await app.press("id:new-terminal");
  await app.waitFor("id:new-terminal-popover");
  for (const word of ["Login shell", "Command", "Alpha", "Home folder", "Cancel", "New terminal"]) expect(app.shows(`id:new-terminal-popover >> text:${word}`)).toBe(true);
  expect(app.layout("id:new-terminal-popover")?.width).toBe(288 - 20);
  // The Command field shows with the Command choice only.
  expect(app.shows("id:command")).toBe(false);
  await app.press("id:mode:command");
  await app.waitFor("id:command");
});

test("each choice of the popover reaches the server: a login shell at home, a login shell in a project, a command in a project, a command at home", async () => {
  const w = running();
  w.streams.set("x2", { body: "", open: true });
  const app = await openApp(w);
  await app.press("id:nav:terminal");
  await app.waitFor("text:Nothing here");
  const run = async (steps: () => Promise<void>): Promise<void> => {
    await app.press("id:new-terminal");
    await app.waitFor("id:new-terminal-popover");
    await steps();
    await app.press("id:start-terminal");
    await app.waitFor("id:new-terminal-popover", { state: "gone" });
  };
  await run(async () => undefined);
  await run(async () => app.press("id:where:p1"));
  await run(async () => {
    await app.press("id:where:p1");
    await app.press("id:mode:command");
    await app.type("id:command", "bun test");
  });
  await run(async () => {
    await app.press("id:where:home");
    await app.press("id:mode:command");
    await app.type("id:command", "ls");
  });
  expect(bodiesOf(w, "start")).toEqual([
    { cols: 80, rows: 24 },
    { cols: 80, rows: 24, project: "p1" },
    { cols: 80, rows: 24, project: "p1", command: "bun test" },
    { cols: 80, rows: 24, command: "ls" },
  ]);
});

test("a command typed and then left by choosing Login shell is not sent; Return in the command field starts", async () => {
  const w = running();
  w.streams.set("x2", { body: "", open: true });
  const app = await openApp(w);
  await app.press("id:nav:terminal");
  await app.press("id:new-terminal");
  await app.press("id:mode:command");
  await app.type("id:command", "rm -rf x");
  await app.press("id:mode:shell");
  await app.press("id:start-terminal");
  await app.waitFor("id:new-terminal-popover", { state: "gone" });
  expect(bodiesOf(w, "start")).toEqual([{ cols: 80, rows: 24 }]);
  w.terminals = [];
  await app.press("id:new-terminal");
  await app.press("id:mode:command");
  await app.type("id:command", "top");
  await app.keyboard.press("enter");
  await app.waitFor("id:new-terminal-popover", { state: "gone" });
  expect(bodiesOf(w, "start").at(-1)).toEqual({ cols: 80, rows: 24, command: "top" });
});

test("Escape, a click outside and Cancel close the popover without starting; focus goes into it and back to the button", async () => {
  const w = running();
  w.terminals = [terminal("x1")];
  w.streams.set("x1", { body: sse({ type: "output", data: "hi" }), open: true });
  const app = await openApp(w);
  await app.press("id:nav:terminal");
  await app.waitFor("id:tab:x1");
  await app.press("id:new-terminal");
  await app.waitFor("id:new-terminal-popover");
  // The focus is on the popover's first control: Tab moves to Command, Return chooses it.
  await app.keyboard.press("tab");
  await app.keyboard.press("enter");
  await app.waitFor("id:command");
  await app.keyboard.press("escape");
  await app.waitFor("id:new-terminal-popover", { state: "gone" });
  // The focus is back on the button: Return opens the popover again.
  await app.keyboard.press("enter");
  await app.waitFor("id:new-terminal-popover");
  await app.press("id:tab:x1");
  await app.waitFor("id:new-terminal-popover", { state: "gone" });
  await app.press("id:new-terminal");
  await app.waitFor("id:new-terminal-popover");
  await app.press("id:cancel-terminal");
  await app.waitFor("id:new-terminal-popover", { state: "gone" });
  await app.keyboard.press("enter");
  await app.waitFor("id:new-terminal-popover");
  expect(w.sent.get("start")).toBeUndefined();
});

// 261219-drtm part 3: the larger soft shadow, on the message field and the question card only.
for (const theme of FOUR) {
  test(`${theme.id}: the message field and the question card have the soft shadow; a card of facts has the card shadow`, async () => {
    const w = themed(theme.choice);
    const asked = task("t1", "pending", { title: "Asked", reason: "Waiting for acceptance" });
    w.inbox = [{ kind: "question", chat: "chat-t1", question: { id: "q1", text: "Deploy now?", askedAt: 1 }, task: asked }];
    w.tasks = [asked];
    w.taskDetails.set("t1", detailOf(asked));
    const app = await openApp(w, { colorScheme: theme.scheme });
    await app.waitFor("id:question-card:q1");
    const card = app.viewStyle("id:question-card:q1")?.boxShadow ?? [];
    const lifted = app.viewStyle("id:task-card")?.boxShadow ?? [];
    // The soft shadow is a hairline ring and one small layer; a card of facts has the card shadow, which is not it.
    expect(card.length).toBe(2);
    expect(card[0]).toMatchObject({ x: 0, y: 0, blur: 0, spread: 1, inset: false });
    expect(card.at(-1)).toMatchObject({ x: 0, y: 1, blur: 3, spread: 0, inset: false });
    expect(lifted.length).toBe(2);
    expect(lifted).not.toEqual(card);
    // Each kind has its own ring and ground (owner, 2026-12-20): a control `lift`, a card `card`, the field and the question card `soft`, all on the lift ground.
    const ring = (layers: readonly { readonly color: string }[] | null | undefined): string | undefined => layers?.[0]?.color;
    const RINGS = {
      light: { lift: "#14141e21", card: "#14141e1a", soft: "#14141e1a" },
      dark: { lift: "#ffffff24", card: "#ffffff12", soft: "#ffffff1a" },
      paper: { lift: "#3c281421", card: "#3c28141a", soft: "#3c28141a" },
      "paper-dark": { lift: "#fff0dc24", card: "#fff0dc12", soft: "#fff0dc1a" },
    } as const;
    expect(ring(app.viewStyle("id:runChecksAgain:t1")?.boxShadow)).toBe(RINGS[theme.id].lift);
    expect(ring(lifted)).toBe(RINGS[theme.id].card);
    expect(ring(card)).toBe(RINGS[theme.id].soft);
    for (const id of ["id:runChecksAgain:t1", "id:task-card", "id:question-card:q1"]) expect(app.viewStyle(id)?.backgroundColor).toBe(theme.lift);
    // The message field of a bot's chat has it too.
    await app.press("id:nav:bot:b1");
    await app.waitFor("id:message-field");
    expect(app.viewStyle("id:message-field")?.boxShadow).toEqual(card);
  });
}

// 261219-drtm part 4: one Pair button.
async function unpaired(taken?: string) {
  const w = world();
  w.files.set(SETTINGS, JSON.stringify({ askedService: true }));
  if (taken !== undefined) w.takes.set(REMOTE, taken);
  const app = await openApp(w);
  await app.waitFor("id:pair-button");
  return { w, app };
}
const linkTo = (token: string): string => `operad://pair?url=${encodeURIComponent(REMOTE)}&token=${token}`;

test("the Pair page has one Pair button, bottom right beside This computer, and no Pair beside the link field", async () => {
  const { app } = await unpaired();
  expect(app.count("id:pair >> text:Pair")).toBe(1);
  expect(app.count("id:pair-button")).toBe(1);
  expect(app.shows("id:pair-link")).toBe(false);
  expect(app.shows("id:pair-address")).toBe(false);
  const button = app.layout("id:pair-button");
  const computer = app.layout("id:this-computer");
  expect(button !== null && computer !== null && button.x > computer.x && button.y === computer.y).toBe(true);
});

test("Pair cannot be pressed with neither a link nor both an address and a token, and can once there is one or the other", async () => {
  const { w, app } = await unpaired("good");
  const dim = app.viewStyle("id:pair-button")?.opacity;
  expect(dim).toBeLessThan(1);
  await expect(app.press("id:pair-button")).rejects.toThrow("disabled");
  expect(w.items.size).toBe(0);
  await app.type("id:address", "10.0.0.5:8766");
  expect(app.viewStyle("id:pair-button")?.opacity).toBe(dim);
  await app.type("id:token", "good");
  expect(app.viewStyle("id:pair-button")?.opacity ?? 1).toBe(1);
  await app.clear("id:token");
  expect(app.viewStyle("id:pair-button")?.opacity).toBe(dim);
  await app.type("id:link", linkTo("good"));
  expect(app.viewStyle("id:pair-button")?.opacity ?? 1).toBe(1);
  await app.clear("id:link");
  expect(app.viewStyle("id:pair-button")?.opacity).toBe(dim);
  await app.keyboard.press("enter");
  expect(w.items.size).toBe(0);
});

test("with a link in its field Pair pairs by the link, whatever the address and token say", async () => {
  const { w, app } = await unpaired("good");
  await app.type("id:address", "10.9.9.9:1");
  await app.type("id:token", "wrong");
  await app.type("id:link", linkTo("good"));
  await app.press("id:pair-button");
  await app.waitFor("id:nav:inbox");
  expect(w.items.get(REMOTE)).toBe("good");
  expect(w.items.size).toBe(1);
});

test("with the link field empty Pair pairs by the address and the token", async () => {
  const { w, app } = await unpaired("good");
  await app.type("id:address", "10.0.0.5:8766");
  await app.type("id:token", "good");
  await app.press("id:pair-button");
  await app.waitFor("id:nav:inbox");
  expect(w.items.get(REMOTE)).toBe("good");
});

for (const field of ["link", "address", "token"] as const) {
  test(`Return in the ${field} field does what the Pair button does: by the link when it has text, else by the address and token`, async () => {
    const byLink = await unpaired("good");
    await byLink.app.type("id:address", "10.9.9.9:1");
    await byLink.app.type("id:token", "wrong");
    await byLink.app.type("id:link", linkTo("good"));
    // Typing focuses the field; Return there submits.
    await byLink.app.clear(`id:${field}`);
    await byLink.app.type(`id:${field}`, field === "link" ? linkTo("good") : field === "address" ? "10.9.9.9:1" : "wrong");
    await byLink.app.keyboard.press("enter");
    await byLink.app.waitFor("id:nav:inbox");
    expect(byLink.w.items.get(REMOTE)).toBe("good");

    const byAddress = await unpaired("good");
    await byAddress.app.type("id:address", "10.0.0.5:8766");
    await byAddress.app.type("id:token", "good");
    const own = field === "link" ? "address" : field;
    await byAddress.app.clear(`id:${own}`);
    await byAddress.app.type(`id:${own}`, own === "token" ? "good" : "10.0.0.5:8766");
    await byAddress.app.keyboard.press("enter");
    await byAddress.app.waitFor("id:nav:inbox");
    expect(byAddress.w.items.get(REMOTE)).toBe("good");
  });
}

test("a refused token shows the server's line and never the token", async () => {
  const { w, app } = await unpaired("good");
  await app.type("id:address", "10.0.0.5:8766");
  await app.type("id:token", "bad-secret-token");
  await app.press("id:pair-button");
  await app.waitFor("text:the token is not known");
  expect(app.shows("text:bad-secret-token")).toBe(false);
  expect(w.items.size).toBe(0);
  await app.type("id:link", linkTo("bad-link-secret"));
  await app.press("id:pair-button");
  await app.waitFor("text:the token is not known");
  expect(app.shows("text:bad-link-secret")).toBe(false);
  await app.type("id:link", "operad://pair?url=nonsense&token=bad-link-secret");
  await app.press("id:pair-button");
  await app.waitFor("text:the pairing link has no address or token", { state: "gone" }).catch(() => undefined);
  expect(app.shows("text:bad-link-secret")).toBe(false);
});

// 261219-drtm part 5: a queued task shows its opener's text as the chat will show it once the task starts.
const LONG = Array.from({ length: 8 }, (_, index) => `line ${index + 1}`).join("\n");
const WITH_BRIEF = `${LONG}\n\n---\n\n## Rules\n\nNever skip tests.`;

/** A task opened by `by` (a session `lead`, the person, or unknown to an older server), queued or started. */
function openedBy(by: "lead" | "person" | "older", started: boolean): World {
  const w = running();
  const state = started ? "working" : "queued";
  const shown = task("t-q", state, { title: "Queued task", ...(started ? { step: "work" } : { reason: 'queue "default" is full' }) });
  w.tasks = [shown];
  const sender: Partial<Message> = by === "lead" ? { sender: { type: "session", id: "lead" } } : {};
  w.chats.set("chat-t-q", chat({
    id: "chat-t-q",
    kind: "task",
    owner: "t-q",
    task: shown,
    messages: started ? [message("m1", WITH_BRIEF, { from: "person", added: "Commit your changes.", ...sender, time: 1_000_000 })] : [],
    lastEventId: "1",
  }));
  w.taskDetails.set("t-q", {
    ...detailOf(shown),
    instructions: [LONG],
    brief: ".operad/brief/work.md",
    ...(by === "older" ? {} : { instructionMessages: [{ from: "person", text: WITH_BRIEF, added: "Commit your changes.", ...sender, time: 1_000_000 }] }),
  });
  return w;
}

async function theFirstMessage(w: World, id: string, expectBrief = true) {
  const app = await openOn("tasks", w);
  await app.waitFor("id:open:t-q");
  await app.press("id:open:t-q");
  await app.waitFor(`id:message:${id}`);
  if (expectBrief) await app.waitFor("id:brief:" + id);
  return {
    app,
    width: app.layout(`id:message:${id}`)?.width,
    name: app.shows(`id:message:${id} >> text:Alpha`),
    time: app.shows(`id:message:${id} >> text:${new Date(1_000_000).getHours().toString().padStart(2, "0")}`),
    folded: app.shows(`id:message:${id} >> text:line 8`),
    foldButton: app.shows(`id:fold:${id}`),
    briefLine: app.shows(`id:brief:${id} >> text:Brief`),
    briefFile: app.shows(`id:brief:${id} >> text:.operad/brief/work.md`),
    briefOpen: app.shows(`id:brief-body:${id}`),
  };
}

test("a queued task opened by a session reads as it will once it starts: the column's full width, the sender's name and time, folded after six lines, a Brief line", async () => {
  const before = await theFirstMessage(openedBy("lead", false), "instruction:0");
  const after = await theFirstMessage(openedBy("lead", true), "m1");
  expect(before.width).toBeGreaterThan(490);
  expect(before.width).toBe(after.width);
  expect([before.name, before.time, before.folded, before.foldButton, before.briefLine, before.briefFile, before.briefOpen]).toEqual([
    after.name,
    after.time,
    after.folded,
    after.foldButton,
    after.briefLine,
    after.briefFile,
    after.briefOpen,
  ]);
  expect([before.name, before.folded, before.foldButton, before.briefLine, before.briefFile, before.briefOpen]).toEqual([true, false, true, true, true, false]);
});

test("a queued task the person opened keeps the person's bubble, before and after it starts", async () => {
  const before = await theFirstMessage(openedBy("person", false), "instruction:0");
  const after = await theFirstMessage(openedBy("person", true), "m1");
  expect(before.width).toBeLessThanOrEqual(490);
  expect(before.width).toBe(after.width);
  expect([before.briefLine, before.briefFile]).toEqual([after.briefLine, after.briefFile]);
  expect(before.name).toBe(false);
  expect(before.foldButton).toBe(false);
});

test("against a server that does not say who wrote the instructions, a queued task draws the full-width form without a name", async () => {
  const before = await theFirstMessage(openedBy("older", false), "instruction:0", false);
  const started = await theFirstMessage(openedBy("lead", true), "m1");
  expect(before.width).toBe(started.width);
  expect(before.name).toBe(false);
  expect(before.foldButton).toBe(true);
});

// 261219-drtm part 6: the reading column of the Inbox detail and of the chat beside a list is 760 at most.
const REASON = "Pending, changes files only the person accepts: docs/adr/0002-core-boundary.md";

/** An Inbox with one pending task that has a question, a long reason, a model and a review with a minor finding. */
function inboxDetail(): World {
  const w = running();
  const asked = task("t1", "pending", { title: "A task with a long reason", reason: REASON.replace("Pending, ", ""), model: "anthropic/claude-sonnet-4" });
  w.inbox = [{ kind: "question", chat: "chat-t1", question: { id: "q1", text: "Deploy now?", askedAt: 1 }, task: asked }];
  w.tasks = [asked];
  w.taskDetails.set(
    "t1",
    detailOf(asked, {
      review: { id: "r1", state: "done", commit: "abc", findings: [{ severity: "minor", file: "a.ts", line: 3, summary: "Rename it", fix: "Use a better name." }] },
    }),
  );
  return w;
}

const edges = (app: Awaited<ReturnType<typeof openApp>>, ids: readonly string[]): { x: number; right: number }[] =>
  ids.map((id) => {
    const box = app.layout(id);
    if (box === null) throw new Error(`no layout for ${id}`);
    return { x: box.x, right: box.x + box.width };
  });

test("the Inbox detail's state line, card and question card share one left and one right edge, 760 wide in a wide window", async () => {
  const app = await openApp(inboxDetail(), { width: 1500 });
  await app.waitFor("id:question-card:q1");
  await app.waitFor("id:task-card");
  const [first, ...rest] = edges(app, ["id:state-line:t1", "id:task-card", "id:question-card:q1"]);
  for (const edge of rest) expect(edge).toEqual(first);
  expect(first !== undefined && first.right - first.x).toBe(760);
  expect(app.layout("id:question-dock")?.width).toBe(760);
});

test("the column is what the sheet leaves less 32 on each side, 760 from a 1346px window, and nothing runs past the sheet in the narrowest", async () => {
  for (const [width, expected] of [[1280, 694], [1345, 759], [1346, 760], [1500, 760]] as const) {
    const app = await openApp(inboxDetail(), { width });
    await app.waitFor("id:task-card");
    expect(app.layout("id:task-card")?.width).toBe(expected);
    expect(app.layout("id:question-card:q1")?.width).toBe(expected);
  }
  // The narrowest window the design draws (the Narrow board): the sheet alone, the column fills it less its padding.
  const narrow = await openApp(inboxDetail(), { width: 640 });
  await narrow.waitFor("id:row:question:chat-t1:q1");
  await narrow.press("id:row:question:chat-t1:q1");
  await narrow.waitFor("id:task-card");
  const sheet = narrow.layout("id:sheet");
  if (sheet === null) throw new Error("no sheet");
  for (const id of ["id:state-line:t1", "id:task-card", "id:question-card:q1"]) {
    const box = narrow.layout(id);
    expect(box !== null && box.x >= sheet.x && box.x + box.width <= sheet.x + sheet.width).toBe(true);
    expect(box?.width).toBe(sheet.width - 2 - 64);
  }
});

test("a long reason on the state line is cut on one line with the steps and the model keeping their size, the model ending at the column's right edge", async () => {
  const app = await openApp(inboxDetail(), { width: 1280 });
  await app.waitFor("id:state-line:t1");
  const text = app.layout("id:state-text:t1");
  const model = app.layout("id:state-model:t1");
  const steps = app.layout("id:state-line:t1 >> id:steps:t1");
  const card = app.layout("id:task-card");
  if (text === null || model === null || steps === null || card === null) throw new Error("no layout");
  expect(text.height).toBe(18);
  expect(model.x + model.width).toBe(card.x + card.width);
  expect(text.x + text.width).toBeLessThanOrEqual(model.x);
  expect(steps.width).toBe(22 * 4 + 4 * 3);
  // A short reason gives the model the same size, at the same right edge.
  const short = running();
  const quick = task("t1", "pending", { title: "Short", reason: "Waiting for acceptance", model: "anthropic/claude-sonnet-4" });
  short.inbox = [{ kind: "task", task: quick }];
  short.tasks = [quick];
  short.taskDetails.set("t1", detailOf(quick));
  const other = await openApp(short, { width: 1280 });
  await other.waitFor("id:state-model:t1");
  expect(other.layout("id:state-model:t1")?.width).toBe(model.width);
  expect(other.layout("id:state-model:t1")?.x).toBe(model.x);
  // The same on an opened task.
  await app.press("id:nav:tasks");
  await app.waitFor("id:open:t1");
  await app.press("id:open:t1");
  await app.waitFor("id:state-model:t1");
  expect(app.layout("id:state-text:t1")?.height).toBe(18);
  const openedModel = app.layout("id:state-model:t1");
  const openedLine = app.layout("id:state-line:t1");
  if (openedModel === null || openedLine === null) throw new Error("no layout");
  expect(openedModel.x + openedModel.width).toBe(openedLine.x + openedLine.width);
});

test("there is one 24px between the state line and the card, and none for a notice or a status line that is not there", async () => {
  const app = await openApp(inboxDetail(), { width: 1500 });
  await app.waitFor("id:task-card");
  const line = app.layout("id:state-line:t1");
  const card = app.layout("id:task-card");
  expect(line !== null && card !== null && card.y - (line.y + line.height)).toBe(24);
  // The same on an opened task.
  await app.press("id:nav:tasks");
  await app.waitFor("id:open:t1");
  await app.press("id:open:t1");
  await app.waitFor("id:task-card");
  const openedLine = app.layout("id:state-line:t1");
  const openedCard = app.layout("id:task-card");
  expect(openedLine !== null && openedCard !== null && openedCard.y - (openedLine.y + openedLine.height)).toBe(24);
});

test("in the card the label Review and the first finding's severity start on the same line, as the other rows' labels do", async () => {
  const app = await openApp(inboxDetail(), { width: 1500 });
  await app.waitFor("id:finding:0");
  const label = app.layout("id:meta-review >> text:Review");
  const severity = app.layout("id:finding:0 >> text:minor");
  // The label has 12 of padding above its line (the row is 44 tall for one line of 20), as the other rows' text is centred.
  expect((label?.y ?? 0) + 12).toBe(severity?.y);
  const review = app.layout("id:meta-review");
  // The hairline above the row is 1.
  expect(label !== null && review !== null && label.y + 12 - review.y).toBe(13);
  const checks = app.layout("id:meta-checks >> text:Checks");
  const row = app.layout("id:meta-checks");
  expect(checks !== null && row !== null && checks.y - row.y).toBe(12);
});

test("language: how long a check took, and the checks' words, are in Chinese", async () => {
  const w = speaking("zh-Hans");
  const t1 = task("t1", "pending", { title: "Timed", reason: "Waiting for acceptance" });
  w.inbox = [{ kind: "task", task: t1 }];
  w.tasks = [t1];
  w.taskDetails.set(
    "t1",
    detailOf(t1, { links: [{ number: 1, kind: "check", state: "passed", startedAt: 20_000, endedAt: 248_000 }] }),
  );
  const app = await openApp(w);
  await app.waitFor("id:meta-checks >> text:3 分 48 秒");
  expect(app.shows("id:meta-checks >> text:通过")).toBe(true);
});

test("language: the line under a theme that is not used is one sentence in Chinese", async () => {
  const w = themed({ light: "dim", dark: "dark" });
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, language: "zh-Hans", theme: { light: "dim", dark: "dark" } }));
  w.files.set(`${THEMES}/dim.tokens`, JSON.stringify({ $extensions: { "io.operad.desktop": { extends: "light" } }, color: { weak: { $value: "#A0A0A8" } } }));
  const app = await openApp(w);
  await app.press("id:nav:settings");
  await app.waitFor("id:not-used:light");
  expect(app.shows("text:未使用：weak on ground is 2.10:1, below 4.5:1")).toBe(true);
});

// What a page may show in English in Chinese: product names, the words the owner keeps in English,
// model names, ids, paths, commands, and the text the server sends (here, the made-up data below).
const KEPT = new Set(["operad", "bot", "agent", "token", "claude", "grok", "shell", "pair", "bash", "json", "tokens", "vs", "code", "nord", "dracula", "english"]);
const SERVER_TEXT = [
  "Alpha",
  "Scout",
  "Claude Max",
  "Waiting for acceptance",
  "Deploy now?",
  "Plan the release",
  "Do the work",
  "The release plan.",
  "grok is not logged in",
  "Reviewed change",
  "Review parser",
  "Long lists cut off",
  "Wrap in Scroll.",
  "Review the change.",
  "One thing must change.",
  "Check every board.",
  "Read only: change no file.",
  "weak on ground",
  "task t1",
  "task t2",
  "task t3",
  "task t4",
  "task t5",
];

// The English words in a line of the page, once the server's own text, ids, paths and commands are taken out.
function englishIn(line: string): string[] {
  let rest = line;
  for (const text of SERVER_TEXT) rest = rest.split(text).join(" ");
  rest = rest.replace(/operad:\/\/\S+/g, " ").replace(/\b[a-z]\d+\b/g, " ").replace(/[\w.-]+\/[\w./-]+/g, " ").replace(/`[^`]*`/g, " ");
  return (rest.match(/[A-Za-z][A-Za-z'.-]*/g) ?? []).filter((word) => word.length > 1 && !KEPT.has(word.toLowerCase()) && !/^(\d+[smhdkM]?|[hmsd]\d*)$/.test(word));
}

test("language: the main pages in Chinese show no English word outside the allowed list", async () => {
  const w = speaking("zh-Hans");
  const now = 1_000_000_000;
  const pending = task("t1", "pending", { title: "task t1", reason: "Waiting for acceptance", updatedAt: now - 5 * 60_000 });
  const working = task("t2", "working", { title: "task t2", step: "review", updatedAt: now - 60_000 });
  const queued = task("t3", "queued", { title: "task t3", reason: "Waiting for acceptance" });
  const done = task("t4", "done", { title: "task t4", updatedAt: now - 3 * 3_600_000 });
  const closed = task("t5", "closed", { title: "task t5", updatedAt: now - 2 * 86_400_000 });
  w.tasks = [pending, working, queued, done, closed];
  w.inbox = [
    { kind: "task", task: pending },
    { kind: "question", chat: "chat-b1", question: { id: "q1", text: "Deploy now?", askedAt: now - 45 * 60_000 } },
  ];
  w.usage = [{ ...CLAUDE, windows: [{ label: "5h", leftPercent: 60, resetsAt: now + 125 * 60_000 }, { label: "7d", leftPercent: 20 }], checkedAt: now - 5 * 60_000 }, GROK];
  w.terminals = [terminal("x1", { project: "p1", command: "bash" }), terminal("x2", { project: "p1", command: "", state: "ended", exitCode: 1 })];
  w.streams.set("x1", { body: "", open: true });
  const findings = (["critical", "major", "minor", "nit"] as const).map((severity) => ({ severity, file: "src/a.ts", line: 3, summary: "Long lists cut off", fix: "Wrap in Scroll." }));
  w.taskDetails.set("t1", taskDetail(pending, { after: ["t2"], checks: ["bun test"], instructions: ["Review the change."], check: { passed: false, current: true }, links: [{ number: 1, kind: "check", state: "failed", startedAt: 1_000, endedAt: 248_000 }], review: { id: "r1", state: "done", commit: "abc", findings } }));
  const app = await openApp(w, { time: now });
  const seen: string[] = [];
  const look = (where: string): void => {
    for (const line of app.texts()) for (const word of englishIn(line)) seen.push(`${where}: "${word}" in "${line}"`);
  };
  await app.waitFor("id:row:task:t1");
  look("inbox");
  await app.press("id:row:question:chat-b1:q1");
  await app.waitFor("id:question-card:q1");
  look("inbox question");
  await app.press("id:row:task:t1");
  await app.waitFor("id:done:t1");
  look("inbox task");
  await app.press("id:more:t1");
  look("task menu");
  await app.keyboard.press("escape");
  await app.press("id:done:t1");
  look("done refused for failed checks");
  await app.press("id:nav:tasks");
  await app.waitFor("id:filter:done");
  for (const filter of ["active", "done", "closed"]) {
    await app.press(`id:filter:${filter}`);
    look(`tasks ${filter}`);
  }
  await app.press("id:filter:done");
  await app.press("id:open:t4");
  look("opened task");
  await app.press("id:nav:project:p1");
  await app.waitFor("id:ask-bot");
  look("project");
  await app.press("id:nav:terminal");
  await app.waitFor("id:new-terminal");
  look("terminal");
  await app.press("id:new-terminal");
  look("new terminal");
  await app.keyboard.press("escape");
  await app.press("id:nav:settings");
  await app.waitFor("id:swatch:light:light");
  look("settings theme");
  await app.press("id:section:language:item");
  look("settings language");
  const menu = labels(w.menus.at(-1) ?? []).concat((w.menus.at(-1) ?? []).flatMap((item) => labels(item.submenu ?? [])));
  for (const line of menu) for (const word of englishIn(line)) seen.push(`menu bar: "${word}" in "${line}"`);
  expect(seen).toEqual([]);
  // The pair page, with no server.
  const alone = world();
  alone.answer = "no";
  const pairing = await openApp(alone, { languages: ["zh-CN"] });
  await pairing.waitFor("id:pair");
  const pairSeen: string[] = [];
  for (const line of pairing.texts()) for (const word of englishIn(line)) pairSeen.push(`pair: "${word}" in "${line}"`);
  expect(pairSeen).toEqual([]);
});

test("language: a back button is named in one sentence in Chinese", async () => {
  const app = await openApp(speaking("zh-Hans"), { width: 800 });
  await app.press("id:nav:settings");
  await app.press("id:section:theme:item");
  await app.waitFor("id:back");
  expect(app.accessibility("id:back")?.label).toBe("返回：设置");
});

// Rows of one height beside the sheet, and the draggable edge (261219-fbvj).
const LONG_LINE = "A question that goes on and on and on, far past the width of any list this window can show, so one line cannot hold all of it";

function rowsWorld(): World {
  const w = running();
  const plain = task("t1", "pending", { title: "No text", reason: undefined });
  const asked = task("t2", "pending", { title: "A long question", reason: "Waiting for acceptance" });
  const queued = task("t3", "queued", { title: "Waits for another", reason: "waiting for tasks: t1" });
  const working = task("t4", "working", { title: "Working one", reason: LONG_LINE });
  w.inbox = [
    { kind: "task", task: plain },
    { kind: "question", chat: "chat-t2", question: { id: "q1", text: LONG_LINE, askedAt: 1 }, task: asked },
    { kind: "task", task: queued },
    { kind: "task", task: working },
  ];
  w.tasks = [plain, asked, queued, working];
  return w;
}

test("a queued task's row in the Inbox says the time it waits for as a time, not as milliseconds", async () => {
  const w = running();
  // The expected text comes from the date itself, so no zone is fixed.
  const at = new Date(2026, 11, 22, 9, 5).getTime();
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const date = new Date(at);
  const two = (value: number): string => String(value).padStart(2, "0");
  const written = `starts at ${date.getDate()} ${months[date.getMonth()]}, ${two(date.getHours())}:${two(date.getMinutes())}`;
  const queued = task("t3", "queued", { title: "Waits for its time", reason: `starts at ${at}` });
  w.inbox = [{ kind: "task", task: queued }];
  w.tasks = [queued];
  const app = await openApp(w);
  await app.waitFor("id:row:task:t3");
  expect(app.texts()).toContain(written);
  expect(app.texts().some((line) => line.includes(String(at)))).toBe(false);
});

test("a queued task's server reasonLine with a time shows the readable time, not milliseconds", async () => {
  const w = running();
  const at = new Date(2026, 11, 22, 9, 5).getTime();
  const now = new Date(2026, 11, 20, 12, 0).getTime();
  const written = "starts Tuesday at 09:05";
  const queued = task("t3", "queued", {
    title: "Waits for its time",
    reason: `starts at ${at}`,
    reasonLine: { code: "starts-at", text: `starts at ${at}`, at },
  });
  w.inbox = [{ kind: "task", task: queued }];
  w.tasks = [queued];
  const app = await openApp(w, { time: now });
  await app.waitFor("id:row:task:t3");
  expect(app.texts()).toContain(written);
  expect(app.texts().some((line) => line.includes(String(at)))).toBe(false);
});

test("every row beside the sheet is 88 high whatever it holds, with the steps on one line", async () => {
  const app = await openApp(rowsWorld());
  await app.waitFor("id:row:task:t4");
  const ids = ["id:row:task:t1", "id:row:question:chat-t2:q1", "id:row:task:t3", "id:row:task:t4"];
  expect(ids.map((id) => app.layout(id)?.height)).toEqual([88, 88, 88, 88]);
  const stepsFromTop = ids.map((id) => {
    const row = app.layout(id);
    const steps = app.layout(`${id} >> id:steps:${id.split(":").at(-1) === "q1" ? "t2" : id.split(":").at(-1)}`);
    return row === null || steps === null ? undefined : steps.y - row.y;
  });
  expect(new Set(stepsFromTop).size).toBe(1);
  // The long text is one line cut with an ellipsis, in the middle line.
  const line = app.layout("id:row:task:t4 >> id:row-line");
  expect(line?.height).toBe(18);
  expect(app.layout(`id:row:task:t4 >> text:${LONG_LINE}`)?.height).toBeLessThanOrEqual(18);
  // A row with no text keeps its middle line empty.
  expect(app.layout("id:row:task:t1 >> id:row-line")?.height).toBe(18);
});

test("a row that has only a waiting-for note shows it on the middle line, not beside the steps", async () => {
  const app = await openApp(rowsWorld());
  await app.waitFor("id:row:task:t3");
  const note = app.layout("id:row:task:t3 >> text:waiting for tasks: t1");
  const line = app.layout("id:row:task:t3 >> id:row-line");
  const steps = app.layout("id:row:task:t3 >> id:steps:t3");
  expect(note !== null && line !== null && note.y >= line.y && note.y + note.height <= line.y + line.height).toBe(true);
  expect(note !== null && steps !== null && note.y + note.height <= steps.y).toBe(true);
});

const settingsOf = (w: World): Record<string, unknown> => JSON.parse(w.files.get(SETTINGS) ?? "{}") as Record<string, unknown>;

test("the edge is dragged: the list follows it, keeps its place and the sheet what it shows, and the width is written once, at the end, with the other keys", async () => {
  const w = rowsWorld();
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, theme: { light: "paper" } }));
  const app = await openApp(w, { width: 1500 });
  await app.waitFor("id:row:task:t4");
  expect(app.layout("id:list")?.width).toBe(316);
  expect(app.layout("id:list-edge")?.width).toBe(8);
  expect(app.count("id:list-edge-line")).toBe(0);
  const asked = app.requests().length;
  const before = app.layout("id:row:task:t4")?.y;
  await app.dragAndHold("id:list-edge", { x: 60 });
  expect(app.layout("id:list")?.width).toBe(376);
  expect(app.layout("id:list-edge-line")?.width).toBe(3);
  expect(settingsOf(w).listWidth).toBeUndefined();
  await app.drop();
  expect(app.count("id:list-edge-line")).toBe(0);
  expect(settingsOf(w)).toEqual({ setupDone: ["local"], askedService: true, theme: { light: "paper" }, listWidth: 376 });
  expect(app.layout("id:row:task:t4")?.y).toBe(before);
  expect(app.requests().length).toBe(asked);
  // Past the limits it stops at them, even when the pointer goes on.
  await app.drag("id:list-edge", { x: 300 });
  expect(app.layout("id:list")?.width).toBe(420);
  await app.drag("id:list-edge", { x: -400 });
  expect(app.layout("id:list")?.width).toBe(260);
});

test("a double click on the edge, and Return, put the list back to 316; the arrows move it by 16", async () => {
  const w = rowsWorld();
  const app = await openApp(w, { width: 1500 });
  await app.waitFor("id:row:task:t4");
  await app.drag("id:list-edge", { x: 80 });
  expect(app.layout("id:list")?.width).toBe(396);
  await app.press("id:list-edge");
  await app.press("id:list-edge");
  expect(app.layout("id:list")?.width).toBe(316);
  expect(settingsOf(w).listWidth).toBe(316);
  // Tab past the sidebar's 12 buttons and the 4 rows: the next stop is the edge.
  for (let stop = 0; stop < 17; stop += 1) await app.keyboard.press("tab");
  await app.keyboard.press("right");
  await app.keyboard.press("right");
  expect(app.layout("id:list")?.width).toBe(348);
  expect(settingsOf(w).listWidth).toBe(348);
  await app.keyboard.press("left");
  expect(app.layout("id:list")?.width).toBe(332);
  await app.keyboard.press("enter");
  expect(app.layout("id:list")?.width).toBe(316);
  expect(settingsOf(w).listWidth).toBe(316);
  expect(app.accessibility("id:list-edge")).toMatchObject({ role: "adjustable", value: "316" });
});

test("the saved width comes back: one for every page with a list, a missing or broken value is 316 and an out-of-range one is brought into range", async () => {
  for (const [saved, shown] of [
    [380, 380],
    [9000, 420],
    [10, 260],
    ["wide", 316],
    [undefined, 316],
  ] as const) {
    const w = rowsWorld();
    w.files.set(SETTINGS, JSON.stringify({ askedService: true, ...(saved === undefined ? {} : { listWidth: saved }) }));
    const app = await openApp(w, { width: 1500 });
    await app.waitFor("id:row:task:t4");
    await app.waitUntil(() => app.layout("id:list")?.width === shown);
    await app.press("id:nav:bot:b1");
    await app.waitFor("id:bot-column");
    await app.waitUntil(() => app.layout("id:bot-column")?.width === shown);
  }
});

test("a smaller window gives the list less than 420 so the sheet keeps room for its buttons, and the choice stays as it was", async () => {
  const w = rowsWorld();
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, listWidth: 420 }));
  const app = await openApp(w, { width: 960 });
  await app.waitFor("id:row:task:t4");
  const list = app.layout("id:list")?.width ?? 0;
  expect(list).toBeLessThan(420);
  expect(list).toBeGreaterThanOrEqual(260);
  const detail = app.layout("id:detail");
  const toolbar = app.layout("id:detail >> id:done:t1");
  expect(detail !== null && detail.width >= 360).toBe(true);
  expect(toolbar !== null && !toolbar.clipped).toBe(true);
  await app.drag("id:list-edge", { x: 200 });
  expect(app.layout("id:list")?.width).toBe(list);
  expect(settingsOf(w).listWidth).toBe(420);
});

test("in a narrow window there is no edge, and the saved width stays as it is", async () => {
  const w = rowsWorld();
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, listWidth: 400 }));
  const app = await openApp(w, { width: 700 });
  await app.waitFor("id:row:task:t4");
  expect(app.shows("id:list-edge")).toBe(false);
  expect(settingsOf(w).listWidth).toBe(400);
  await app.setViewport(1500, 800);
  await app.waitFor("id:list-edge");
  expect(app.layout("id:list")?.width).toBe(400);
});

// The edge's keys go with the edge (261219-fbvj).
test("the edge's keys go when the edge goes: a narrow window and another page leave the width, the file and the focused control's keys alone", async () => {
  const w = rowsWorld();
  const app = await openApp(w, { width: 1500 });
  await app.waitFor("id:row:task:t4");
  const focusEdge = async (): Promise<void> => {
    // Tab past the sidebar's 12 buttons and the 4 rows: the next stop is the edge.
    for (let stop = 0; stop < 17; stop += 1) await app.keyboard.press("tab");
    await app.keyboard.press("right");
    expect(app.layout("id:list")?.width).toBe(332);
  };
  await focusEdge();
  const written = w.files.get(SETTINGS);
  await app.setViewport(700, 800);
  await app.waitFor("id:list-edge", { state: "gone" });
  await app.keyboard.press("left");
  expect(w.files.get(SETTINGS)).toBe(written);
  // The control that has the focus now takes Return: the sidebar's button opens it.
  await app.keyboard.press("tab");
  const rail = app.layout("id:sidebar")?.width;
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.layout("id:sidebar")?.width !== rail);
  expect(w.files.get(SETTINGS)).toBe(written);
  await app.setViewport(1500, 800);
  await app.waitFor("id:list-edge");
  expect(app.layout("id:list")?.width).toBe(332);
  // Another page while the edge has the focus.
  await app.keyboard.press("shift+tab");
  for (let stop = 0; stop < 17; stop += 1) await app.keyboard.press("tab");
  await app.keyboard.press("left");
  expect(app.layout("id:list")?.width).toBe(316);
  const second = w.files.get(SETTINGS);
  await app.press("id:nav:tasks");
  await app.waitFor("id:group:pending");
  await app.keyboard.press("left");
  await app.keyboard.press("enter");
  expect(w.files.get(SETTINGS)).toBe(second);
  await app.press("id:nav:inbox");
  await app.waitFor("id:list-edge");
  expect(app.layout("id:list")?.width).toBe(316);
});

// --- Settings, Fonts (step 3) -----------------------------------------------

function fontsFile(extra: Record<string, unknown> = {}): World {
  const w = running();
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, unknown: [1], ...extra }));
  return w;
}

const saved = (w: World): Record<string, unknown> => JSON.parse(w.files.get(SETTINGS) ?? "{}") as Record<string, unknown>;

async function openFonts(w: World, options: Parameters<typeof openApp>[1] = {}) {
  const app = await openApp(w, options);
  await app.press("id:nav:settings");
  await app.press("id:section:fonts:item");
  await app.waitFor("id:section:fonts");
  return app;
}

const SAMPLE = "text:The server now refuses a revoked token at once. 手机显示了拒绝的提示。";

test("fonts: the section is as its board: three rows, the reset button, the scale and the sample, in the 680px column", async () => {
  const w = fontsFile();
  const app = await openFonts(w);
  expect(app.layout("id:settings-column")?.width).toBe(680);
  for (const [part, name, hint, family, size] of [
    ["interface", "Interface", "Lists, buttons and menus", "Geist", "13"],
    ["reading", "Reading", "Titles, questions and chat text", "Geist", "15"],
    ["code", "Code", "Code, commands and the terminal", "JetBrains Mono", "13"],
  ] as const) {
    expect(app.shows(`id:font-row:${part} >> text:${name}`)).toBe(true);
    expect(app.shows(`id:font-row:${part} >> text:${hint}`)).toBe(true);
    expect(app.accessibility(`id:family:${part}`)).toMatchObject({ role: "combobox", label: name, value: family });
    expect(app.layout(`id:family:${part}`)?.width).toBe(160);
    expect(app.layout(`id:family:${part}`)?.height).toBe(30);
    expect(app.layout(`id:font-row:${part}`)?.height).toBeGreaterThanOrEqual(60);
    expect(app.shows(`id:size:${part} >> text:${size}`)).toBe(true);
    expect(app.accessibility(`id:font-row:${part}`)).toMatchObject({ role: "group", label: name });
  }
  // Interface has no weight; Reading and Code have one, Regular.
  expect(app.shows("id:weight:interface")).toBe(false);
  for (const part of ["reading", "code"]) {
    expect(app.accessibility(`id:weight:${part}`)).toMatchObject({ role: "combobox", label: "Weight", value: "Regular" });
    expect(app.layout(`id:weight:${part}`)?.width).toBe(112);
  }
  expect(app.shows("id:use-theme-fonts")).toBe(true);
  expect(app.shows("text:Use the theme's fonts")).toBe(true);
  expect(app.shows("text:Interface scale")).toBe(true);
  expect(app.shows("text:Text and spacing together")).toBe(true);
  for (const scale of [90, 100, 110, 125]) expect(app.accessibility(`id:scale:${scale}`)).toMatchObject({ role: "radio", label: `${scale}%` });
  expect(app.accessibility("id:scale:100")?.checked).toBe("true");
  expect(app.accessibility("id:scale:125")?.checked).toBe("false");
  expect(app.accessibility("id:scale-rows")).toMatchObject({ role: "radiogroup", label: "Interface scale" });
  expect(app.shows("text:Sample")).toBe(true);
  expect(app.shows(SAMPLE)).toBe(true);
  expect(app.shows("text:bash scripts/verify.sh")).toBe(true);
  // Smaller and Larger are named, inside a group named Size.
  expect(app.accessibility("id:font-row:code >> id:size:code:smaller")).toMatchObject({ role: "button", label: "Smaller" });
  expect(app.accessibility("id:size:code:larger")?.label).toBe("Larger");
});

test("fonts: a family chosen from the list applies at once, is kept in desktop.json with its other keys, and stays when the theme changes", async () => {
  const w = fontsFile({ theme: { light: "paper", dark: "paper-dark" } });
  const app = await openFonts(w);
  await app.waitUntil(() => app.viewStyle("id:sheet")?.backgroundColor === FOUR[2].sheet);
  // Reading follows the theme (paper reads in Newsreader) until the person chooses.
  expect(app.accessibility("id:family:reading")?.value).toBe("Newsreader");
  expect(app.spanStyle(SAMPLE).fontFamily?.startsWith("Newsreader")).toBe(true);
  await app.press("id:family:reading");
  expect(app.accessibility("id:family:reading")?.expanded).toBe(true);
  for (const family of ["Geist", "Newsreader", "JetBrains Mono", "system-ui", "sans-serif", "serif", "monospace"]) expect(app.accessibility(`role:option[${family}]`)).not.toBeNull();
  await app.press("role:option[Geist]");
  // At once: the sample and the window's own reading font, before the file is written.
  expect(app.spanStyle(SAMPLE).fontFamily?.startsWith("'Geist', Newsreader")).toBe(true);
  expect(app.accessibility("id:family:reading")?.value).toBe("Geist");
  await app.waitUntil(() => JSON.stringify(saved(w).fonts) === JSON.stringify({ reading: { family: "Geist" } }));
  expect(saved(w)).toEqual({ setupDone: ["local"], askedService: true, unknown: [1], theme: { light: "paper", dark: "paper-dark" }, fonts: { reading: { family: "Geist" } } });
  // The other parts follow the theme; the chosen one stays when the theme changes.
  expect(app.spanStyle("id:nav:inbox >> text:Inbox").fontFamily?.startsWith("Geist")).toBe(true);
  await app.press("id:section:theme:item");
  await app.press("id:swatch:light:dark");
  await app.waitUntil(() => app.viewStyle("id:sheet")?.backgroundColor === FOUR[1].sheet);
  await app.press("id:section:fonts:item");
  expect(app.accessibility("id:family:reading")?.value).toBe("Geist");
  expect(app.spanStyle(SAMPLE).fontFamily?.startsWith("'Geist'")).toBe(true);
  // A restart keeps it.
  const again = await openFonts(w);
  expect(again.accessibility("id:family:reading")?.value).toBe("Geist");
});

test("fonts: a part the person has not set follows the theme when the theme changes", async () => {
  const w = fontsFile({ theme: { light: "paper", dark: "paper-dark" } });
  const app = await openFonts(w);
  await app.waitUntil(() => app.accessibility("id:family:reading")?.value === "Newsreader");
  await app.press("id:section:theme:item");
  await app.press("id:swatch:light:light");
  await app.press("id:section:fonts:item");
  await app.waitUntil(() => app.accessibility("id:family:reading")?.value === "Geist");
  expect(app.spanStyle(SAMPLE).fontFamily?.startsWith("Geist")).toBe(true);
  expect(saved(w).fonts).toBeUndefined();
});

test("fonts: Smaller and Larger step a size between its lowest and highest, applying at once to the part's own text", async () => {
  const w = fontsFile();
  const app = await openFonts(w);
  // Interface: 13 to 12 and 16.
  expect(app.spanStyle("id:nav:inbox >> text:Inbox").fontSize).toBe(13);
  await app.press("id:size:interface:larger");
  expect(app.shows("id:size:interface >> text:14")).toBe(true);
  expect(app.spanStyle("id:nav:inbox >> text:Inbox").fontSize).toBe(14);
  await app.press("id:size:interface:larger");
  await app.press("id:size:interface:larger");
  expect(app.shows("id:size:interface >> text:16")).toBe(true);
  expect(app.accessibility("id:size:interface:larger")?.disabled).toBe(true);
  for (let step = 0; step < 4; step += 1) await app.press("id:size:interface:smaller");
  expect(app.shows("id:size:interface >> text:12")).toBe(true);
  expect(app.accessibility("id:size:interface:smaller")?.disabled).toBe(true);
  expect(app.spanStyle("id:nav:inbox >> text:Inbox").fontSize).toBe(12);
  // Reading: the sample's size, and a title's size grows with it. 15 to 18.
  expect(app.spanStyle(SAMPLE).fontSize).toBe(15);
  for (let step = 0; step < 3; step += 1) await app.press("id:size:reading:larger");
  expect(app.spanStyle(SAMPLE).fontSize).toBe(18);
  // Code: the sample's command, 12 of 13 and 13 on.
  expect(app.spanStyle("text:bash scripts/verify.sh").fontSize).toBe(12);
  await app.press("id:size:code:larger");
  await app.press("id:size:code:larger");
  expect(Math.round(app.spanStyle("text:bash scripts/verify.sh").fontSize * 100)).toBe(1385);
  await app.waitUntil(() => JSON.stringify(saved(w).fonts) === JSON.stringify({ interface: { size: 12 }, reading: { size: 18 }, code: { size: 15 } }));
  expect(saved(w)).toMatchObject({ askedService: true, unknown: [1] });
  // The next start has them.
  const again = await openFonts(w);
  expect(again.shows("id:size:interface >> text:12")).toBe(true);
  expect(again.shows("id:size:reading >> text:18")).toBe(true);
  expect(again.shows("id:size:code >> text:15")).toBe(true);
});

test("fonts: only the weights a family has are offered, and a weight the new family lacks stays chosen", async () => {
  const w = fontsFile();
  const app = await openFonts(w);
  const offered = async (part: string): Promise<string[]> => {
    await app.press(`id:weight:${part}`);
    const options = (app.accessibility(null)?.children ?? []).flatMap((node) => (node.role === "listbox" ? node.children.map((child) => child.name) : []));
    await app.keyboard.press("escape");
    // A menu that closes goes with its fade (the rules of motion): it stays that long, taking no press.
    await app.clock?.runFor(MOTION_MS.popupOut);
    return options;
  };
  // Geist has Regular, Medium and Semibold; JetBrains Mono has Regular only.
  expect(await offered("reading")).toEqual(["Regular", "Medium", "Semibold"]);
  expect(await offered("code")).toEqual(["Regular"]);
  await app.press("id:weight:reading");
  await app.press("role:option[Semibold]");
  await app.clock?.runFor(MOTION_MS.popupOut);
  await app.waitUntil(() => JSON.stringify(saved(w).fonts) === JSON.stringify({ reading: { weight: 600 } }));
  expect(app.accessibility("id:weight:reading")?.value).toBe("Semibold");
  expect(app.spanStyle(SAMPLE).fontWeight).toBe(600);
  // Newsreader has Regular and Semibold: the weight stays. A family with Regular only draws its nearest, and the choice stays as it was.
  await app.press("id:family:reading");
  await app.press("role:option[Newsreader]");
  await app.clock?.runFor(MOTION_MS.popupOut);
  expect(await offered("reading")).toEqual(["Regular", "Semibold"]);
  expect(app.accessibility("id:weight:reading")?.value).toBe("Semibold");
  await app.press("id:family:reading");
  await app.press("role:option[serif]");
  await app.clock?.runFor(MOTION_MS.popupOut);
  expect(await offered("reading")).toEqual(["Regular"]);
  // The page shows the choice made, though the family does not offer it.
  expect(app.shows("id:font-row:reading >> text:Semibold")).toBe(true);
  expect(app.spanStyle(SAMPLE).fontWeight).toBe(400);
  await app.waitUntil(() => JSON.stringify(saved(w).fonts) === JSON.stringify({ reading: { family: "serif", weight: 600 } }));
  // Back on a family that has it: the weight chosen itself is drawn.
  await app.press("id:family:reading");
  await app.press("role:option[Geist]");
  await app.clock?.runFor(MOTION_MS.popupOut);
  expect(app.spanStyle(SAMPLE).fontWeight).toBe(600);
  await app.press("id:family:reading");
  await app.press("role:option[serif]");
  await app.clock?.runFor(MOTION_MS.popupOut);
  await app.press("id:weight:reading");
  await app.press("role:option[Regular]");
  await app.clock?.runFor(MOTION_MS.popupOut);
  expect(app.spanStyle(SAMPLE).fontWeight).toBe(400);
  await app.waitUntil(() => JSON.stringify(saved(w).fonts) === JSON.stringify({ reading: { family: "serif", weight: 400 } }));
  // The system's sans has all four; Code takes a weight too.
  await app.press("id:family:code");
  await app.press("role:option[system-ui]");
  await app.clock?.runFor(MOTION_MS.popupOut);
  expect(await offered("code")).toEqual(["Light", "Regular", "Medium", "Semibold"]);
  await app.press("id:weight:code");
  await app.press("role:option[Light]");
  expect(app.spanStyle("text:bash scripts/verify.sh").fontWeight).toBe(300);
  await app.waitUntil(() => (saved(w).fonts as { code?: { weight?: number } }).code?.weight === 300);
});

test("fonts: Use the theme's fonts removes the person's choices of fonts and keeps the scale and every other key", async () => {
  const w = fontsFile({
    theme: { light: "paper", dark: "paper-dark" },
    scale: 110,
    fonts: { interface: { family: "serif", size: 15, other: true }, reading: { family: "Geist", size: 17, weight: 500 }, code: { size: 14 }, extra: 1 },
  });
  const app = await openFonts(w);
  await app.waitUntil(() => app.accessibility("id:family:interface")?.value === "serif");
  expect(app.accessibility("id:family:reading")?.value).toBe("Geist");
  await app.press("id:use-theme-fonts");
  await app.waitUntil(() => app.accessibility("id:family:interface")?.value === "Geist");
  expect(app.accessibility("id:family:reading")?.value).toBe("Newsreader");
  expect(app.shows("id:size:reading >> text:17")).toBe(true);
  expect(app.shows("id:size:code >> text:13")).toBe(true);
  expect(app.accessibility("id:weight:reading")?.value).toBe("Regular");
  expect(app.accessibility("id:scale:110")?.checked).toBe("true");
  await app.waitUntil(() => saved(w).fonts === undefined || JSON.stringify(saved(w).fonts) === JSON.stringify({ interface: { other: true }, extra: 1 }));
  expect(saved(w)).toEqual({ setupDone: ["local"],
    askedService: true,
    unknown: [1],
    theme: { light: "paper", dark: "paper-dark" },
    scale: 110,
    fonts: { interface: { other: true }, extra: 1 },
  });
});

test("fonts: a missing, broken or unknown value is the theme's, and the app starts", async () => {
  for (const fonts of [
    "text",
    [1, 2],
    null,
    { interface: "x", reading: [], code: 3 },
    { interface: { family: 4, size: "big", weight: 500 }, reading: { family: "", size: null, weight: 450 }, code: { family: "Bad\"Name", weight: "bold" } },
    { reading: { family: "A, B", size: Number.NaN } },
  ]) {
    const w = fontsFile({ fonts, scale: "huge" });
    const app = await openFonts(w);
    expect(app.accessibility("id:family:interface")?.value).toBe("Geist");
    expect(app.accessibility("id:family:reading")?.value).toBe("Geist");
    expect(app.accessibility("id:family:code")?.value).toBe("JetBrains Mono");
    expect(app.shows("id:size:interface >> text:13")).toBe(true);
    expect(app.shows("id:size:reading >> text:15")).toBe(true);
    expect(app.accessibility("id:weight:reading")?.value).toBe("Regular");
    expect(app.accessibility("id:scale:100")?.checked).toBe("true");
  }
  // A size out of its range is brought into it; a scale that is not one of the four is 100.
  const w = fontsFile({ fonts: { interface: { size: 40 }, reading: { size: 3 }, code: { size: 14.4 } }, scale: 105 });
  const app = await openFonts(w);
  expect(app.shows("id:size:interface >> text:16")).toBe(true);
  expect(app.shows("id:size:reading >> text:13")).toBe(true);
  expect(app.shows("id:size:code >> text:14")).toBe(true);
  expect(app.accessibility("id:scale:100")?.checked).toBe("true");
});

// The shipped themes' font lists, which a family the person chose is put in front of. Reading's is the Interface's.
const THEME_SANS = "Geist, 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', sans-serif";
const THEME_MONO = "'JetBrains Mono', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', monospace";

test("fonts: a family the system no longer has falls back to the theme's font, in the window and in the sample", async () => {
  const w = fontsFile({ fonts: { reading: { family: "Gone Sans" } } });
  const app = await openFonts(w);
  // The family is asked for first; for what it lacks, the theme's font follows it.
  expect(app.spanStyle(SAMPLE).fontFamily).toBe(`'Gone Sans', ${THEME_SANS}`);
  // The sidebar's text is the Interface's, which has no choice: the theme's list alone. nsh reports the whole list asked for.
  expect(app.spanStyle("id:nav:inbox >> text:Inbox").fontFamily).toBe(THEME_SANS);
  // It is listed as the choice, so that it can be chosen again or replaced.
  expect(app.accessibility("id:family:reading")?.value).toBe("Gone Sans");
  await app.press("id:family:reading");
  expect(app.accessibility("role:option[Gone Sans]")).not.toBeNull();
  await app.press("role:option[Geist]");
  expect(app.spanStyle(SAMPLE).fontFamily?.startsWith("'Geist', Geist")).toBe(true);
});

test("fonts: the interface scale takes 90, 100, 110 and 125 percent, applies at once and is kept as scale", async () => {
  const w = fontsFile();
  const app = await openFonts(w);
  const control = app.layout("id:use-theme-fonts")?.height;
  expect(control).toBe(30);
  await app.press("id:scale:125");
  expect(app.accessibility("id:scale:125")?.checked).toBe("true");
  expect(app.accessibility("id:scale:100")?.checked).toBe("false");
  // Text and the sizes of controls grow together.
  expect(Math.round(app.spanStyle("id:nav:inbox >> text:Inbox").fontSize * 100)).toBe(1625);
  // 37.5, which layout rounds to 37 or 38 by where the control stands.
  expect(Math.abs((app.layout("id:use-theme-fonts")?.height ?? 0) - 37.5)).toBeLessThanOrEqual(0.5);
  await app.waitUntil(() => saved(w).scale === 125);
  expect(saved(w)).toEqual({ setupDone: ["local"], askedService: true, unknown: [1], scale: 125 });
  await app.press("id:scale:90");
  expect(Math.round(app.spanStyle("id:nav:inbox >> text:Inbox").fontSize * 10)).toBe(117);
  expect(app.layout("id:use-theme-fonts")?.height).toBe(27);
  await app.press("id:scale:110");
  expect(app.layout("id:use-theme-fonts")?.height).toBe(33);
  await app.press("id:scale:100");
  expect(app.spanStyle("id:nav:inbox >> text:Inbox").fontSize).toBe(13);
  expect(app.layout("id:use-theme-fonts")?.height).toBe(30);
  await app.waitUntil(() => saved(w).scale === 100);
  // It is kept, and Use the theme's fonts leaves it alone.
  const kept = fontsFile({ scale: 125 });
  const again = await openFonts(kept);
  expect(again.accessibility("id:scale:125")?.checked).toBe("true");
  await again.press("id:use-theme-fonts");
  expect(again.accessibility("id:scale:125")?.checked).toBe("true");
});

test("fonts: the scale leaves the window's frame and the columns as they are", async () => {
  const w = fontsFile({ scale: 125 });
  const app = await openFonts(w);
  await app.waitUntil(() => app.accessibility("id:scale:125")?.checked === "true");
  expect(app.layout("id:sidebar")?.width).toBe(196);
  expect(app.layout("id:settings-list")?.width).toBe(200);
  expect(app.layout("id:settings-column")?.width).toBe(680);
  expect(app.layout("id:settings-bar")?.height).toBe(56);
  // The title bar's row is the 52px the window buttons are placed in.
  const bar = windowTitleBar("macos", false);
  expect(bar.height).toBe(TITLE_BAR_HEIGHT);
  expect(bar.controlsOffset).toEqual({ x: 18, y: (TITLE_BAR_HEIGHT - TRAFFIC_LIGHT_HEIGHT) / 2 });
  await app.press("id:sidebar-toggle");
  await app.waitUntil(() => app.layout("id:sidebar")?.width === 72);
});

test("fonts: every control is reached and used from the keyboard, with its accessible name", async () => {
  const w = fontsFile();
  const app = await openFonts(w);
  // Tab past the 12 sidebar buttons , the six list items and the versions: Interface's family, Smaller, Larger, then Reading's family.
  for (let i = 0; i < 20; i += 1) await app.keyboard.press("tab");
  expect(app.accessibility("id:family:interface")?.label).toBe("Interface");
  await app.keyboard.press("enter");
  expect(app.accessibility("id:family:interface")?.expanded).toBe(true);
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  await app.waitUntil(() => (saved(w).fonts as { interface?: { family?: string } } | undefined)?.interface?.family !== undefined);
  expect(app.accessibility("id:family:interface")?.expanded).toBe(false);
  await app.keyboard.press("tab");
  await app.keyboard.press("tab");
  await app.keyboard.press("enter");
  expect(app.shows("id:size:interface >> text:14")).toBe(true);
  await app.keyboard.press("shift+tab");
  await app.keyboard.press("enter");
  expect(app.shows("id:size:interface >> text:13")).toBe(true);
  // The scale: radios of one group, each named by its percent.
  for (const scale of [90, 100, 110, 125]) expect(app.accessibility(`id:scale:${scale}`)?.label).toBe(`${scale}%`);
});

// An opened task with one message, for the fonts the open page shows.
function openedTask(w: World): void {
  const opened = task("t-one", "pending", { title: "Plan the release", reason: "waiting for acceptance" });
  w.tasks = [opened];
  w.chats.set("chat-t-one", chat({
    id: "chat-t-one",
    kind: "task",
    owner: "t-one",
    task: opened,
    messages: [message("m1", "The release is ready.", { time: 1_000_000 })],
    lastEventId: "1",
  }));
  w.taskDetails.set("t-one", taskDetail(opened));
}

test("fonts: the person's Reading and Code reach the open page's title, chat text and ids, and the Interface its labels", async () => {
  const w = fontsFile({
    fonts: { interface: { family: "JetBrains Mono", size: 15 }, reading: { family: "Newsreader", size: 18, weight: 600 }, code: { family: "monospace", size: 15 } },
  });
  openedTask(w);
  const app = await openOn("tasks", w);
  await app.press("id:open:t-one");
  await app.waitFor("id:title");
  // The title grows with the reading size (26 of 15 is 31.2 of 18) and keeps its semibold; its face is the person's.
  const title = app.spanStyle("id:title >> text:Plan the release");
  expect(title.fontFamily).toBe(`'Newsreader', ${THEME_SANS}`);
  expect(Math.round(title.fontSize * 10)).toBe(312);
  expect(title.fontWeight).toBe(600);
  // The id is in the Code face and size, 12 of 13 on 15.
  const id = app.spanStyle("text:t-one");
  expect(id.fontFamily).toBe(`monospace, ${THEME_MONO}`);
  expect(Math.round(id.fontSize * 100)).toBe(1385);
  // The Interface: the sidebar's labels.
  const nav = app.spanStyle("id:nav:tasks >> text:Tasks");
  expect(nav.fontFamily).toBe(`'JetBrains Mono', ${THEME_SANS}`);
  expect(Math.round(nav.fontSize * 100)).toBe(1500);
});

test("fonts: Reading and Code weights reach the chat text, the code, the titles and the questions", async () => {
  const w = fontsFile({ fonts: { reading: { weight: 500 }, code: { weight: 500, family: "system-ui" } } });
  openedTask(w);
  const app = await openOn("tasks", w);
  await app.press("id:open:t-one");
  await app.waitFor("id:title");
  // The Reading weight is the title's too; with none chosen it stays semibold.
  expect(app.spanStyle("id:title >> text:Plan the release").fontWeight).toBe(500);
  expect(app.spanStyle("text:t-one").fontWeight).toBe(500);
  expect(app.spanStyle("text:The release is ready.").fontWeight).toBe(500);
  const plain = fontsFile();
  openedTask(plain);
  const other = await openApp(plain);
  await other.waitFor("id:nav:tasks");
  await other.press("id:nav:tasks");
  await other.press("id:open:t-one");
  await other.waitFor("id:title");
  expect(other.spanStyle("id:title >> text:Plan the release").fontWeight).toBe(600);
  expect(other.spanStyle("text:t-one").fontWeight).toBe(400);
  expect(other.spanStyle("text:The release is ready.").fontWeight).toBe(400);
});

test("fonts: the Fonts section in Chinese uses the table's words, and the sample is not translated", async () => {
  const w = fontsFile({ language: "zh-Hans" });
  const app = await openApp(w);
  await app.press("id:nav:settings");
  await app.press("id:section:fonts:item");
  await app.waitFor("id:section:fonts");
  for (const word of ["字体", "界面", "阅读", "代码", "列表、按钮和菜单", "标题、问题和聊天文字", "代码、命令和终端", "使用主题的字体", "界面缩放", "文字和间距一起缩放", "示例", "常规"]) expect(app.shows(`text:${word}`)).toBe(true);
  expect(app.accessibility("id:size:code:smaller")?.label).toBe("缩小");
  expect(app.accessibility("id:size:code:larger")?.label).toBe("放大");
  expect(app.accessibility("id:weight:code")?.label).toBe("字重");
  expect(app.accessibility("id:family:reading")?.label).toBe("阅读");
  await app.press("id:weight:reading");
  for (const word of ["常规", "中等", "半粗"]) expect(app.accessibility(`role:option[${word}]`)).not.toBeNull();
  await app.keyboard.press("escape");
  await app.press("id:family:code");
  await app.press("role:option[system-ui]");
  await app.press("id:weight:code");
  expect(app.accessibility("role:option[细体]")).not.toBeNull();
});

/** The columns and rows the server was last told for terminal x1, once the page has shown it. */
async function terminalCells(file: Record<string, unknown>): Promise<{ cols: number; rows: number; count: number }> {
  const w = fontsFile(file);
  w.terminals = [terminal("x1")];
  w.streams.set("x1", { body: sse({ type: "output", data: "hi" }), open: true });
  const app = await openApp(w);
  await app.press("id:nav:terminal");
  await app.waitFor("id:screen:x1");
  await app.waitUntil(() => (w.sent.get("resize:x1") ?? []).length > 0);
  const sizes = (w.sent.get("resize:x1") ?? []).map((body) => JSON.parse(body) as { cols: number; rows: number });
  const last = sizes.at(-1);
  return { cols: last?.cols ?? 0, rows: last?.rows ?? 0, count: sizes.length };
}

test("fonts: the terminal draws in the Code font and size, and its columns and rows are worked out for them", async () => {
  const plain = await terminalCells({});
  // 13 points in the 1280 by 800 window; not the 80 by 24 it started at.
  expect([plain.cols, plain.rows]).toEqual([142, 39]);
  const big = await terminalCells({ fonts: { code: { size: 16, family: "monospace" } } });
  expect(big.cols).toBeLessThan(plain.cols);
  expect(big.rows).toBeLessThan(plain.rows);
  const small = await terminalCells({ fonts: { code: { size: 12 } } });
  expect(small.cols).toBeGreaterThan(plain.cols);
  // The interface scale grows the terminal's text once, with the rest of the text: a quarter more is a fifth fewer cells.
  const scaled = await terminalCells({ scale: 125 });
  // The cells also lose the room the scaled paddings around the screen take: 2 at most.
  expect(Math.abs(scaled.cols - plain.cols / 1.25)).toBeLessThanOrEqual(2);
  expect(Math.abs(scaled.rows - plain.rows / 1.25)).toBeLessThanOrEqual(2);
  // Another part's choice leaves it alone.
  expect(await terminalCells({ fonts: { reading: { size: 20 }, interface: { size: 16 } } })).toEqual(plain);
});

test("language: the notice of Done on a failed check says Checks failed in the language it is drawn in, whichever language it was opened in", async () => {
  const w = running();
  w.tasks = [task("t1", "pending", { reason: "waiting" })];
  w.taskDetails.set("t1", taskDetail(task("t1", "pending", { reason: "waiting" }), { checks: ["bun test"], check: { passed: false, current: true } }));
  const app = await openOn("tasks", w, { languages: ["en-US"] });
  await app.waitFor("id:bar:bad");
  await app.press("id:done:t1");
  await app.waitFor("id:risk-done:t1");
  expect(app.shows("id:risk-done:t1 >> text:Checks failed")).toBe(true);
  // The language changes while the notice is open: it says the new word, and Done anyway still goes through.
  await app.setLocaleSettings({ languages: ["zh-CN"] });
  await app.waitUntil(() => app.shows("id:risk-done:t1 >> text:测试失败"));
  expect(app.shows("id:risk-done:t1 >> text:Checks failed")).toBe(false);
  await app.setLocaleSettings({ languages: ["en-US"] });
  await app.waitUntil(() => app.shows("id:risk-done:t1 >> text:Checks failed"));
  await app.press("id:confirm:t1");
  await app.waitUntil(() => w.sentDone.length === 1);
  expect(JSON.parse(w.sentDone[0] ?? "{}")).toEqual({ pastFailedChecks: true });
});

test("language: the notice of Done on a failed chain says its reason from the server's Chinese line", async () => {
  const made = chainWorld("pending", [link("Test", "exec", "failed")], [], {
    reason: "check failed 3 times: boom",
    reasonLine: { code: "check-failed", text: "check failed 3 times: boom", times: 3, detail: "boom" },
  });
  made.w.done = () => ({ body: task("t1", "done", { progress: [link("Test", "exec", "failed")] }) });
  const app = await openApp(made.w, { languages: ["zh-CN"] });
  await app.waitFor("id:nav:tasks");
  await app.press("id:nav:tasks");
  await app.waitFor("id:done:t1");
  await app.press("id:done:t1");
  await app.waitFor("id:risk-done:t1");
  expect(app.shows("id:risk-done:t1 >> text:失败 3 次：boom")).toBe(true);
  expect(app.shows("id:risk-done:t1 >> text:check failed 3 times: boom")).toBe(false);
});

test("radios say checked: a language row, a swatch and a scale are radios, as the terminal's choices are", async () => {
  const w = fontsFile();
  const app = await openApp(w);
  await app.press("id:nav:settings");
  await app.press("id:section:language:item");
  await app.waitFor("id:language:system");
  for (const choice of ["system", "en", "zh-Hans"]) expect(app.accessibility(`id:language:${choice}`)).toMatchObject({ role: "radio", selected: false });
  expect(app.accessibility("id:language:system")?.checked).toBe("true");
  await app.press("id:section:theme:item");
  await app.waitFor("id:swatch:light:light");
  expect(app.accessibility("id:swatch:light:light")).toMatchObject({ role: "radio", selected: false, checked: "true" });
  expect(app.accessibility("id:swatch:light:paper")).toMatchObject({ role: "radio", selected: false, checked: "false" });
  await app.press("id:section:fonts:item");
  await app.waitFor("id:scale:100");
  expect(app.accessibility("id:scale:100")).toMatchObject({ role: "radio", selected: false, checked: "true" });
});

const PAST_HEX = { light: "#7e7e88ff", dark: "#85858fff", paper: "#2b2722ff", "paper-dark": "#e8e0d4ff" } as const;
const STEP_HEX = { light: "#35569eff", dark: "#8faef0ff", paper: "#aa7520ff", "paper-dark": "#e3b34fff" } as const;

for (const theme of FOUR) {
  test(`${theme.id}: finished bars are past, and a done task is four past bars`, async () => {
    const w = themed(theme.choice);
    w.tasks = [task("w1", "working", { title: "Working one", step: "work" }), task("d1", "done", { title: "Done one" })];
    const app = await openOn("tasks", w, { colorScheme: theme.scheme });
    await app.waitFor("id:group:working");
    expect(app.count("id:bar:done")).toBe(1);
    expect(app.viewStyle("id:bar:done")?.backgroundColor).toBe(PAST_HEX[theme.id]);
    expect(app.viewStyle("id:bar:now")?.backgroundColor).toBe(STEP_HEX[theme.id]);
    await app.press("id:filter:done");
    await app.waitFor("id:task:d1");
    expect(app.count("id:task:d1 >> id:bar:done")).toBe(4);
  });
}

test("ten pulsing rows run their pulse natively without view commits, and reduced motion draws them still", async () => {
  const tasks = Array.from({ length: 10 }, (_, index) => task(`p${index + 1}`, "working", { title: `Working ${index + 1}`, step: "work" }));
  const w = running();
  w.tasks = tasks;
  const app = await openOn("tasks", w, { time: 0 });
  await app.waitFor("id:task:p10");
  expect(app.count("id:bar:now")).toBe(10);
  // The engine lets go of the views of the page that was left (the Inbox) a little after the press, in one commit of its own; that commit is
  // counted before the pulse is.
  await app.clock?.runFor(3000);
  const before = app.workCounts();
  await app.clock?.runFor(1600);
  const after = app.workCounts();
  expect(after.commits).toBe(before.commits);
  expect(after.ops).toBe(before.ops);
  expect(app.viewStyle("id:task:p1 >> id:bar:now")?.opacity).toBe(1);

  const calmWorld = running();
  calmWorld.tasks = tasks;
  const calm = await openOn("tasks", calmWorld, { time: 0, reducedMotion: true });
  await calm.waitFor("id:task:p10");
  await calm.clock?.runFor(3000);
  const calmBefore = calm.workCounts();
  await calm.clock?.runFor(1600);
  const calmAfter = calm.workCounts();
  expect(calmAfter.commits).toBe(calmBefore.commits);
  expect(calm.viewStyle("id:task:p1 >> id:bar:now")?.opacity).toBe(1);
});

const ASKING_PAGES = [
  { name: "Tasks", nav: "id:nav:tasks", row: "id:task:t2" },
  { name: "a project's page", nav: "id:nav:project:p1", row: "id:task:t2" },
] as const;

for (const page of ASKING_PAGES) {
  test(`a working task with an open question stands still on ${page.name}, and moves again once it is answered`, async () => {
    const w = running();
    const asked = task("t2", "working", { title: "Keep going", step: "work" });
    const question = { id: "q1", text: "Keep going?", askedAt: 1 };
    w.tasks = [asked];
    w.inbox = [{ kind: "question", chat: "chat-t2", question, task: asked }];
    const app = await openApp(w);
    await app.press(page.nav);
    await app.waitFor(page.row);
    // The steps' busy state is the pulse: false while the question waits, true once answered.
    expect(app.accessibility("id:steps:t2")?.busy).toBe(false);

    await app.press("id:nav:inbox");
    await app.waitFor("id:question-card:q1");
    await app.press("id:yes:q1");
    await app.waitUntil(() => w.answers.length === 1);
    await app.waitFor("id:question-card:q1", { state: "gone" });

    await app.press(page.nav);
    await app.waitFor(page.row);
    expect(app.accessibility("id:steps:t2")?.busy).toBe(true);
  });
}

for (const page of ASKING_PAGES) {
  test(`a question answered in the task's chat leaves the held inbox at once: ${page.name} and the bar move without another read`, async () => {
    const w = running();
    const asked = task("t2", "working", { title: "Keep going", step: "work" });
    const question = { id: "q1", text: "Keep going?", askedAt: 1 };
    w.tasks = [asked];
    w.inbox = [{ kind: "question", chat: "chat-t2", question, task: asked }];
    w.chats.set("chat-t2", chat({ id: "chat-t2", kind: "task", owner: "t2", task: asked, messages: [message("m1", "Go", { from: "person" })], questions: [question], lastEventId: "1" }));
    let reads = 0;
    w.inboxResponse = () => {
      reads += 1;
      return { body: { items: w.inbox } };
    };
    const app = await openApp(w);
    await app.waitUntil(() => w.trays.at(-1) === "1");
    await app.press("id:nav:tasks");
    await app.waitFor("id:open:t2");
    await app.press("id:open:t2");
    await app.waitFor("id:question-card:q1");
    const readsBefore = reads;
    await app.press("id:yes:q1");
    await app.waitUntil(() => w.answers.length === 1);
    await app.waitFor("id:question-card:q1", { state: "gone" });
    await app.waitUntil(() => w.trays.at(-1) === "");
    await app.press(page.nav);
    await app.waitFor(page.row);
    expect(app.accessibility("id:steps:t2")?.busy).toBe(true);
    expect(reads).toBe(readsBefore);
  });
}

function askedWorld() {
  const w = running();
  const asked = task("t2", "working", { title: "Keep going", step: "work" });
  const question = { id: "q1", text: "Keep going?", askedAt: 1 };
  w.tasks = [asked];
  w.inbox = [{ kind: "question", chat: "chat-t2", question, task: asked }];
  w.chats.set("chat-t2", chat({ id: "chat-t2", kind: "task", owner: "t2", task: asked, messages: [message("m1", "Go", { from: "person" })], questions: [question], lastEventId: "1" }));
  return w;
}

test("a bot's task with an open question is said to wait in the column, and says working again once it is answered", async () => {
  const w = running();
  const asked = task("t2", "working", { title: "Keep going", step: "work", owner: { type: "bot", id: "b1" } });
  w.tasks = [asked];
  w.inbox = [{ kind: "question", chat: "chat-t2", question: { id: "q1", text: "Keep going?", askedAt: 1 }, task: asked }];
  const app = await openOn("bot:b1", w);
  await app.waitFor("id:bot-row:task:t2 >> text:waiting for you");
  await app.press("id:nav:inbox");
  await app.waitFor("id:question-card:q1");
  await app.press("id:yes:q1");
  await app.waitUntil(() => w.answers.length === 1);
  w.inbox = [];
  await app.press("id:nav:bot:b1");
  await app.waitFor("id:bot-row:task:t2");
  expect(app.shows("id:bot-row:task:t2 >> text:waiting for you")).toBe(false);
});

test("a question that ends in an opened chat leaves the held inbox at once", async () => {
  const w = askedWorld();
  w.chatStreams.set("chat-t2", {
    body: "",
    open: true,
    parts: [{ delay: 1000, body: `id: 2\ndata: ${JSON.stringify({ type: "question-end", question: "q1", reason: "closed" })}\n\n` }],
  });
  const app = await openApp(w);
  await app.waitUntil(() => w.trays.at(-1) === "1");
  await app.press("id:nav:tasks");
  await app.press("id:open:t2");
  await app.waitFor("id:question-card:q1");
  await app.clock?.runFor(1000);
  await app.waitFor("id:question-card:q1", { state: "gone" });
  await app.waitUntil(() => w.trays.at(-1) === "");
});

test("a refused answer keeps the question in the held inbox", async () => {
  const w = askedWorld();
  w.refuseAnswer = true;
  const app = await openApp(w);
  await app.waitUntil(() => w.trays.at(-1) === "1");
  await app.press("id:nav:tasks");
  await app.press("id:open:t2");
  await app.waitFor("id:question-card:q1");
  await app.press("id:yes:q1");
  await app.waitUntil(() => w.answers.length === 1);
  await app.waitFor("id:question-card:q1");
  expect(w.trays.at(-1)).toBe("1");
});

// --- A task's id is a small pill that copies it (261219-q4hg) -----------------------

const LONG_TITLE = "Stop tests wait for the process to be gone and get their bound back; the real serve stop is tested again and again and once more";

function pillWorld(): World {
  const w = running();
  const opened = task("261217-xpwm", "pending", { title: LONG_TITLE, reason: "waiting for 261217-ndk3" });
  w.tasks = [opened];
  w.inbox = [{ kind: "task", task: opened }];
  return w;
}

test("Tasks table: a click on the id column copies the id and does not open the task; a click elsewhere in the row opens it", async () => {
  const app = await openApp(pillWorld());
  await app.waitFor("id:nav:tasks");
  await app.press("id:nav:tasks");
  await app.waitFor("id:col-id:261217-xpwm");
  expect(app.layout("id:col-id:261217-xpwm")?.height).toBe(20);
  await app.press("id:col-id:261217-xpwm");
  expect(app.clipboard()).toBe("261217-xpwm");
  expect(app.count("id:copied:261217-xpwm")).toBe(1);
  expect(app.shows("id:toolbar")).toBe(false);
  expect(app.shows("id:open:261217-xpwm")).toBe(true);
  expect(app.accessibility("id:col-id:261217-xpwm")?.label).toBe("Copy 261217-xpwm");
  await app.press("id:open:261217-xpwm", { position: { x: 20, y: 10 } });
  await app.waitFor("id:toolbar");
});

test("language: the pill's label is the word Copy and the id, in Chinese too", async () => {
  const w = pillWorld();
  w.files.set(SETTINGS, JSON.stringify({ askedService: true }));
  const app = await openOn("tasks", w, { languages: ["zh-Hans"] });
  await app.waitFor("id:col-id:261217-xpwm");
  expect(app.accessibility("id:col-id:261217-xpwm")?.label).toBe("复制 261217-xpwm");
});

test("Tasks table: the check mark moves nothing in the row, and the row's second line shows the id it waits for as a pill that copies it", async () => {
  const app = await openApp(pillWorld());
  await app.waitFor("id:nav:tasks");
  await app.press("id:nav:tasks");
  await app.waitFor("id:col-id:261217-xpwm");
  const model = app.layout("id:col-model:261217-xpwm");
  const column = app.layout("id:col-id:261217-xpwm");
  await app.press("id:col-id:261217-xpwm");
  expect(app.layout("id:col-model:261217-xpwm")).toEqual(model);
  expect(app.layout("id:col-id:261217-xpwm")?.x).toBe(column?.x);
  const line = "id:open:261217-xpwm >> id:id:261217-ndk3";
  expect(app.layout(line)?.height).toBe(18);
  await app.press(line);
  expect(app.clipboard()).toBe("261217-ndk3");
  expect(app.shows("id:toolbar")).toBe(false);
});

test("Inbox: the id a row waits for is a pill that copies and does not open the row; the sheet's toolbar has the task's own pill", async () => {
  const w = pillWorld();
  w.inbox = [{ kind: "task", task: task("261217-xpwm", "pending", { title: "First", reason: "waiting for 261217-ndk3" }) }, { kind: "task", task: task("261217-r7hb", "pending", { title: "Second", reason: "waiting for 261217-ndk3" }) }];
  const app = await openApp(w);
  await app.waitFor("id:row:task:261217-r7hb");
  expect(app.layout("id:row:task:261217-r7hb")?.height).toBe(88);
  await app.press("id:row:task:261217-r7hb >> id:id:261217-ndk3");
  expect(app.clipboard()).toBe("261217-ndk3");
  expect(app.accessibility("id:row:task:261217-r7hb")?.selected).toBe(false);
  expect(app.layout("id:row:task:261217-r7hb")?.height).toBe(88);
  expect(app.shows("id:id:261217-r7hb")).toBe(false);
  await app.press("id:row:task:261217-r7hb", { position: { x: 10, y: 10 } });
  await app.waitFor("id:id:261217-r7hb");
  await app.press("id:id:261217-r7hb");
  expect(app.clipboard()).toBe("261217-r7hb");
  expect(app.accessibility("id:id:261217-r7hb")?.label).toBe("Copy 261217-r7hb");
});

function scrolledWorld(): World {
  const w = pillWorld();
  const opened = task("261217-xpwm", "pending", { title: LONG_TITLE });
  w.tasks = [opened];
  w.chats.set("chat-261217-xpwm", chat({
    id: "chat-261217-xpwm",
    kind: "task",
    owner: "261217-xpwm",
    task: opened,
    messages: Array.from({ length: 20 }, (_, index) => message(`m${index + 1}`, `Message ${index + 1}: a long task chat.`, { from: index % 2 === 0 ? "person" : "agent", time: 1_000_000 + index * 60_000 })),
    lastEventId: "1",
  }));
  return w;
}

const BAR_PARTS = ["back", "toolbar-title", "id:261217-xpwm", "steps:261217-xpwm", "toolbar-state", "runChecksAgain:261217-xpwm", "done:261217-xpwm"] as const;

async function openScrolled(width: number) {
  const app = await openApp(scrolledWorld(), { width });
  await app.waitFor("id:nav:tasks");
  await app.press("id:nav:tasks");
  await app.press("id:open:261217-xpwm", { position: { x: 20, y: 10 } });
  await app.waitFor("id:toolbar-task");
  const at = (part: (typeof BAR_PARTS)[number]) => app.layout(`id:toolbar >> id:${part}`);
  return { app, at };
}

test("the scrolled top bar: back, the title, the id pill, the steps, the state, then the actions; the project's name is gone", async () => {
  const { app, at } = await openScrolled(1280);
  const parts = BAR_PARTS.map((part) => at(part));
  for (const [index, box] of parts.entries()) {
    expect(`${BAR_PARTS[index]} ${box === null}`).toBe(`${BAR_PARTS[index]} false`);
  }
  const boxes = parts.flatMap((box) => (box === null ? [] : [box]));
  // From left to right and none over another.
  for (let index = 1; index < boxes.length; index += 1) {
    const before = boxes[index - 1];
    const box = boxes[index];
    expect(before !== undefined && box !== undefined && before.x + before.width <= box.x).toBe(true);
  }
  expect(app.shows("id:toolbar >> text:Alpha")).toBe(false);
  expect(app.layout("id:toolbar >> id:id:261217-xpwm")).toMatchObject({ width: 85, height: 20, clipped: false });
  await app.press("id:toolbar >> id:id:261217-xpwm");
  expect(app.clipboard()).toBe("261217-xpwm");
  // Back at the top the project's name and the id stand as before, with no steps in the bar.
  await toTop(app);
  await app.waitUntil(() => !app.shows("id:toolbar-title"));
  expect(app.shows("id:toolbar >> text:Alpha")).toBe(true);
  expect(app.shows("id:toolbar >> id:id:261217-xpwm")).toBe(true);
});

test("the scrolled top bar: only the title is cut, with an ellipsis; the id keeps its width", async () => {
  const { app, at } = await openScrolled(700);
  const title = at("toolbar-title");
  const id = at("id:261217-xpwm");
  const steps = at("steps:261217-xpwm");
  expect(title !== null && title.width < 200).toBe(true);
  expect(app.spanStyle(`id:toolbar-title >> text:${LONG_TITLE}`).fontSize).toBe(14);
  expect(id?.width).toBe(85);
  expect(steps?.width).toBe(99);
  expect(at("toolbar-state")?.width).toBe(51);
  const wide = await openScrolled(1280);
  expect((wide.at("toolbar-title")?.width ?? 0) > (title?.width ?? 0)).toBe(true);
});

test("the scrolled top bar in a narrow window: the title gives way to nothing; the id, the state and the actions stay whole and apart", async () => {
  const { at } = await openScrolled(600);
  expect(at("toolbar-title")).toBeNull();
  const id = at("id:261217-xpwm");
  const state = at("toolbar-state");
  const run = at("runChecksAgain:261217-xpwm");
  const done = at("done:261217-xpwm");
  expect(id).toMatchObject({ width: 85, clipped: false });
  expect(state).toMatchObject({ width: 51, clipped: false });
  expect(run).toMatchObject({ width: 139, clipped: false });
  expect(done).toMatchObject({ width: 53, clipped: false });
  const edge = (box: { x: number; width: number } | null): number => (box === null ? NaN : box.x + box.width);
  expect(edge(id)).toBeLessThanOrEqual(state?.x ?? 0);
  expect(edge(state)).toBeLessThanOrEqual(run?.x ?? 0);
  expect(edge(run)).toBeLessThanOrEqual(done?.x ?? 0);
});

test("the scrolled top bar: the id is a Tab stop and Return copies it", async () => {
  const { app } = await openScrolled(1280);
  let reached = false;
  for (let tabs = 0; tabs < 40 && !reached; tabs += 1) {
    await app.keyboard.press("tab");
    reached = (app.viewStyle("id:toolbar >> id:id:261217-xpwm")?.boxShadow?.length ?? 0) > 0;
  }
  expect(reached).toBe(true);
  await app.keyboard.press("enter");
  expect(app.clipboard()).toBe("261217-xpwm");
});

// --- A chain: one row, its links, and what each shows (boards Chain, ChainTask) ---

const link = (kind: string, doer: string, state: LinkProgressState, extra: Partial<LinkProgress> = {}): LinkProgress => ({ kind, doer, state, runs: state === "later" ? 0 : 1, failures: 0, sentBack: 0, ...extra });
const MINUTE = 60_000;
/** One pixel, as a PNG. */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const CHAIN: readonly ChainLink[] = [
  { kind: "Image", doer: "agent", changes: true, reviews: false },
  { kind: "Look", doer: "person", changes: false, reviews: false },
  { kind: "Page", doer: "agent", changes: true, reviews: false },
  { kind: "Test", doer: "exec", changes: false, reviews: false, commands: ["bun test"] },
  { kind: "Review", doer: "agent", changes: false, reviews: true },
];

/** The task t1 as a chain, with its chat; `links` are its records and `progress` what the list says of it. */
function chainWorld(state: TaskState, progress: readonly LinkProgress[], links: readonly TaskLink[], extra: Partial<TaskSummary> = {}, more: Partial<TaskDetail> = {}) {
  const w = running();
  const t1 = task("t1", state, { title: "Four icons", progress, ...extra });
  w.tasks = [t1];
  w.taskDetails.set("t1", detailOf(t1, { check: undefined, chain: CHAIN, links, ...more }));
  const chatOf = (id: string, owner: string, text: string, of: TaskSummary, questions: Question[] = []) =>
    w.chats.set(id, chat({
      id,
      kind: "task",
      owner,
      task: of,
      questions,
      lastEventId: "1",
      messages: [message(`m-${owner}`, text, { from: "person" })],
    }));
  chatOf("chat-t1", "t1", "Draw four icons", t1);
  return { w, t1, chatOf };
}

/** Whether the text of a view has these words. */
const says = (app: { spanStyle(selector: string): unknown }, id: string, text: string): boolean => {
  try {
    app.spanStyle(`id:${id} >> text:${text}`);
    return true;
  } catch {
    return false;
  }
};

test("a chain is one row of Tasks with a segment for each link; its links' tasks have none, in no list and in no count", async () => {
  const now = 1_000 * MINUTE;
  const t1 = task("t1", "working", {
    title: "Four icons",
    step: "check",
    progress: [link("Code", "agent", "passed", { startedAt: now - 20 * MINUTE, endedAt: now - 8 * MINUTE }), link("Test", "exec", "running", { runs: 2, failures: 1, startedAt: now - 130_000 }), link("Review", "agent", "later")],
  });
  const asks = task("t5", "pending", { title: "Icons again", reason: "waiting for acceptance", progress: [link("Image", "agent", "passed", { startedAt: 0, endedAt: 112_000 }), link("Look", "person", "waiting")] });
  const linkTask = task("t5-1", "pending", { title: "Image of Icons again", reason: "waiting for acceptance" });
  const w = running();
  w.tasks = [t1, asks, linkTask, task("t1-3", "working", { title: "Review of Four icons", step: "work" }), task("t2", "working", { step: "work" })];
  w.inbox = [{ kind: "task", task: linkTask }, { kind: "task", task: asks }];
  const app = await openApp(w, { time: now });
  await app.waitUntil(() => w.trays.at(-1) === "1");
  expect(labels(w.menus.at(-1) ?? [])).toContain("Icons again · waiting for you to approve the Look link");
  await app.waitFor("id:row:task:t5");
  expect(app.count("id:row:task:t5-1")).toBe(0);
  await app.press("id:nav:tasks");
  await app.waitFor("id:task:t1");
  expect(app.count("id:task:t1-3")).toBe(0);
  expect(app.count("id:task:t5-1")).toBe(0);
  expect(says(app, "subline:t1", "Test · 2m 10s, second time")).toBe(true);
  expect(says(app, "subline:t5", "waiting for you to approve the Look link")).toBe(true);
  const t1Bars = app.count("id:task:t1 >> id:bar:done") + app.count("id:task:t1 >> id:bar:now") + app.count("id:task:t1 >> id:bar:todo");
  expect(t1Bars).toBe(3);
  // The task with no chain keeps its four steps.
  expect(app.count("id:task:t2 >> id:bar:done") + app.count("id:task:t2 >> id:bar:now") + app.count("id:task:t2 >> id:bar:todo")).toBe(4);
  // A waiting chain is open, the others are folded, and the arrow changes that without opening the task.
  expect(says(app, "link-text:t5:1", "1m 52s")).toBe(true);
  expect(says(app, "link-text:t5:2", "waiting for you to approve the Look link")).toBe(true);
  expect(app.count("id:links:t1")).toBe(0);
  await app.press("id:fold:t1");
  await app.waitFor("id:links:t1");
  expect(says(app, "link-text:t1:1", "12m 0s")).toBe(true);
  await app.press("id:fold:t1");
  await app.waitFor("id:links:t1", { state: "gone" });
  expect(app.count("id:task:t2 >> id:fold:t2")).toBe(0);
});

test("a chain's head row has the id pill: a press on it copies the id, neither opens the chain nor the task, and the mark leaves the row and its fold as they were", async () => {
  const now = 1_000 * MINUTE;
  const head = task("261217-xpwm", "working", {
    title: "Four icons",
    step: "check",
    progress: [link("Code", "agent", "passed", { startedAt: now - 20 * MINUTE, endedAt: now - 8 * MINUTE }), link("Test", "exec", "running", { runs: 1, failures: 0, startedAt: now - 130_000 })],
  });
  const w = running();
  w.tasks = [head];
  const app = await openApp(w, { time: now });
  await app.press("id:nav:tasks");
  await app.waitFor("id:col-id:261217-xpwm");
  const before = app.layout("id:task:261217-xpwm");
  expect(app.count("id:links:261217-xpwm")).toBe(0);
  await app.press("id:col-id:261217-xpwm");
  expect(app.clipboard()).toBe("261217-xpwm");
  expect(app.count("id:copied:261217-xpwm")).toBe(1);
  expect(app.count("id:links:261217-xpwm")).toBe(0);
  expect(app.shows("id:toolbar")).toBe(false);
  expect(app.layout("id:task:261217-xpwm")?.height).toBe(before?.height);
  // The row's own fold still opens the chain, and the pill is still there.
  await app.press("id:fold:261217-xpwm");
  await app.waitFor("id:links:261217-xpwm");
  expect(app.shows("id:col-id:261217-xpwm")).toBe(true);
});

test("the id of the shown link is the shared pill: a click on it copies it, a check mark stands a second, and the separate copy button is gone", async () => {
  const progress = [link("Page", "agent", "passed"), link("Test", "exec", "running", { runs: 1, failures: 0, startedAt: 0 })];
  const links = [
    { number: 1, kind: "Page", state: "passed", startedAt: 0, endedAt: 60_000 },
    { number: 2, kind: "Test", state: "open", startedAt: 100_000 },
  ];
  const { w } = chainWorld("working", progress, links, { step: "check" }, { chain: CHAIN.slice(2) });
  w.chainReads.set("t1/links/2/output", () => ({ body: { number: 2, kind: "Test", state: "open", output: "x" } }));
  w.chainReads.set("t1/links/1/files", () => ({ body: { files: [] } }));
  const app = await openApp(w, { time: 230_000 });
  await app.press("id:nav:tasks");
  await app.press("id:open:t1");
  await app.waitFor("id:link-id");
  expect(app.count("id:copy-link-id")).toBe(0);
  expect(app.accessibility("id:link-id")?.label).toBe("Copy t1-2");
  expect(app.count("id:link-line >> id:copied:t1-2")).toBe(0);
  await app.press("id:link-id");
  expect(app.clipboard()).toBe("t1-2");
  expect(app.count("id:link-line >> id:copied:t1-2")).toBe(1);
  await app.clock?.runFor(1_000);
  expect(app.count("id:link-line >> id:copied:t1-2")).toBe(0);
});

test("an opened chain lists its links and shows the output of the commands that run, live, until they end", async () => {
  const progress = [link("Page", "agent", "passed"), link("Test", "exec", "running", { runs: 2, failures: 1, startedAt: 0 }), link("Review", "agent", "later")];
  const links = [
    { number: 1, kind: "Page", state: "passed", startedAt: 0, endedAt: 60_000 },
    { number: 2, kind: "Test", state: "returned", returnedBy: "failure", startedAt: 60_000, endedAt: 70_000 },
    { number: 3, kind: "Test", state: "open", startedAt: 100_000 },
  ];
  const { w, t1 } = chainWorld("working", progress, links, { step: "check" }, { chain: CHAIN.slice(2), mayAccept: true });
  let written = "first line";
  let state = "open";
  w.chainReads.set("t1/links/3/output", () => ({ body: { number: 3, kind: "Test", state, output: written } }));
  w.chainReads.set("t1/links/2/output", () => ({ body: { number: 2, kind: "Test", state: "returned", output: "1 test failed" } }));
  w.chainReads.set("t1/links/1/files", () => ({ body: { files: [] } }));
  const ended = { ...t1, step: "review" as const, progress: [progress[0], link("Test", "exec", "passed"), link("Review", "agent", "running")] };
  w.chatStreams.set("chat-t1", { body: "", open: true, parts: [{ delay: 20_000, body: `id: 2\ndata: ${JSON.stringify({ type: "task", task: ended })}\n\n` }] });
  const app = await openApp(w, { time: 230_000 });
  await app.press("id:nav:tasks");
  await app.press("id:open:t1");
  await app.waitFor("id:link-log");
  expect(says(app, "state-text:t1", "Working, Test")).toBe(true);
  // A step that ran twice is one pill with its count and the mark of its latest run; the kind to come has none.
  expect(app.count("id:link-dot:2:failed")).toBe(0);
  expect(app.count("id:link-dot:3:now")).toBe(1);
  expect(says(app, "link-count:3", "2")).toBe(true);
  expect(app.count("id:link-later:Review")).toBe(1);
  expect(says(app, "link-id", "t1-3")).toBe(true);
  expect(says(app, "link-command", "bun test")).toBe(true);
  await app.waitUntil(() => says(app, "link-log", "first line"));
  expect(says(app, "link-note", "2m 10s")).toBe(true);
  expect(says(app, "working-word", "Running") && says(app, "working-object", "bun test")).toBe(true);
  written = "first line\nsecond line";
  await app.waitUntil(() => says(app, "link-log", "first line\nsecond line"));
  // While commands run the person may end the chain: Done, not as the main button.
  expect(app.count("id:done:t1")).toBe(1);
  // An earlier run, chosen: its own output, no working line, and it stays when the chain goes on.
  await app.press("id:run:3");
  await app.press("id:run:2");
  await app.waitUntil(() => says(app, "link-log", "1 test failed"));
  expect(app.count("id:working-line")).toBe(0);
  await app.press("id:link:3");
  await app.waitUntil(() => says(app, "link-log", written));
  // The commands end while the output is shown: it is read once more, and then no more.
  written = "all passed";
  state = "passed";
  const now = { ...links[2], state: "passed", endedAt: 250_000 };
  w.taskDetails.set("t1", { ...detailOf(ended, { check: undefined }), chain: CHAIN.slice(2), links: [links[0], links[1], now, { number: 4, kind: "Review", state: "open", startedAt: 250_000, reviewTaskId: "t1-4", commit: "c" }] });
  await app.clock?.runFor(20_000);
  await app.waitFor("id:meta-review");
  await app.press("id:link:3");
  await app.waitUntil(() => says(app, "link-log", "all passed"));
  const reads = w.chainAsked.filter((path) => path === "t1/links/3/output").length;
  await app.clock?.runFor(5_000);
  expect(w.chainAsked.filter((path) => path === "t1/links/3/output").length).toBe(reads);
});

test("an agent's link shows its chat: the task's own, and for another link the one of the task that ran it, with its question", async () => {
  const progress = [link("Image", "agent", "passed"), link("Look", "person", "passed"), link("Page", "agent", "running", { startedAt: 0 }), link("Test", "exec", "later")];
  const links = [
    { number: 1, kind: "Image", state: "passed", startedAt: 0, endedAt: 60_000, commit: "c1" },
    { number: 2, kind: "Look", state: "passed", startedAt: 60_000, endedAt: 70_000, commit: "c1" },
    { number: 3, kind: "Page", state: "open", startedAt: 70_000, taskId: "t1-3" },
  ];
  const { w, chatOf } = chainWorld("working", progress, links, { step: "work" });
  const page = task("t1-3", "working", { title: "Page of Four icons", step: "work", chat: "t1-3" });
  chatOf("t1-3", "t1-3", "Write the page", page, [{ id: "q1", text: "Which layout?", askedAt: 1 }]);
  w.chainReads.set("t1/links/1/files", () => ({ body: { commit: "c1", files: ["art/icon.png", "notes.txt"] } }));
  w.chainReads.set("t1/file?commit=c1&path=art/icon.png", () => ({ body: { path: "art/icon.png", commit: "c1", data: PNG } }));
  const app = await openApp(w, { time: 100_000 });
  await app.press("id:nav:tasks");
  await app.press("id:open:t1");
  await app.waitFor("text:Write the page");
  expect(app.count("text:Draw four icons")).toBe(0);
  expect(app.count("id:chat-header")).toBe(1);
  // The link's question is answered in the link's chat, in place of the chain's message field.
  await app.waitFor("id:question-card:q1");
  expect(app.count("id:message-field")).toBe(0);
  await app.press("id:yes:q1");
  await app.waitUntil(() => w.answers.length === 1);
  await app.waitFor("id:message-field");
  expect(app.count("id:message-field")).toBe(1);
  // The first link's chat is the task's own, with the image it made.
  await app.press("id:chat-header >> id:link:1");
  await app.waitFor("text:Draw four icons");
  expect(app.count("text:Write the page")).toBe(0);
  await app.waitFor("id:picture:art/icon.png");
  expect(app.count("id:file:notes.txt")).toBe(0);
  await app.press("id:chat-header >> id:link:2");
  await app.waitUntil(() => says(app, "link-note", "approved by you"));
});

test("a link that waits for the person shows what it asks: the result, the files and the images in place, with Done and the message field", async () => {
  const progress = [link("Image", "agent", "passed"), link("Look", "person", "waiting"), link("Page", "agent", "later")];
  const asks = { result: "Two **drafts**.", commit: "c1", files: ["art/icon.png", "art/lost.PNG", "notes.txt"] };
  const links = [
    { number: 1, kind: "Image", state: "passed", startedAt: 0, endedAt: 60_000, commit: "c1" },
    { number: 2, kind: "Look", state: "open", startedAt: 60_000, asks },
  ];
  const { w, t1 } = chainWorld("pending", progress, links, { reason: "waiting for acceptance" });
  w.inbox = [{ kind: "task", task: t1 }];
  w.chainReads.set("t1/file?commit=c1&path=art/icon.png", () => ({ body: { path: "art/icon.png", commit: "c1", data: PNG } }));
  const app = await openApp(w, { time: 100_000 });
  // In the Inbox too.
  await app.waitFor("id:approval");
  // What the link asks stands 24 under what is above it.
  expect(box(app, "id:approval").y - (box(app, "id:state-line:t1").y + box(app, "id:state-line:t1").height)).toBe(24);
  await app.waitFor("id:picture:art/icon.png");
  expect(says(app, "approval-commit", "c1")).toBe(true);
  expect(app.count("id:runChecksAgain:t1")).toBe(0);
  await app.press("id:nav:tasks");
  await app.press("id:open:t1");
  await app.waitFor("id:link-panel:person");
  expect(says(app, "state-text:t1", "Pending, waiting for you to approve the Look link")).toBe(true);
  expect(says(app, "link-note", "waiting for you to approve the Look link")).toBe(true);
  await app.waitFor("id:picture:art/icon.png");
  // An image that cannot be read is its name alone, and another file is never read.
  expect(app.count("id:file:art/lost.PNG")).toBe(1);
  expect(app.count("id:picture:art/lost.PNG")).toBe(0);
  expect(app.count("id:file:notes.txt")).toBe(1);
  expect(w.chainAsked.some((path) => path.includes("notes.txt"))).toBe(false);
  expect(app.count("id:message-field")).toBe(1);
  await app.press("id:done:t1");
  await app.waitUntil(() => w.sentDone.length === 1);
});

test("a task waiting for acceptance asks the result, commit, files and pictures in the Inbox and when opened", async () => {
  const progress = [
    link("Image", "agent", "passed", { startedAt: 0, endedAt: 1_000 }),
    link("Page", "agent", "passed", { startedAt: 1_000, endedAt: 2_000 }),
  ];
  const links = [
    { number: 1, kind: "Image", state: "passed", startedAt: 0, endedAt: 1_000, commit: "c1" },
    { number: 2, kind: "Page", state: "passed", startedAt: 1_000, endedAt: 2_000, commit: "c1" },
  ];
  const asks = { result: "The page is **done**.", commit: "c1", files: ["art/icon.png", "notes.txt"] };
  const { w, t1 } = chainWorld("pending", progress, links, { reason: "waiting for you to accept the task" }, { asks });
  w.inbox = [{ kind: "task", task: t1 }];
  w.chainReads.set("t1/file?commit=c1&path=art/icon.png", () => ({ body: { path: "art/icon.png", commit: "c1", data: PNG } }));
  const app = await openApp(w, { time: 100_000 });
  await app.waitFor("id:approval");
  expect(says(app, "approval-commit", "c1")).toBe(true);
  await app.waitFor("id:picture:art/icon.png");
  expect(app.count("id:file:notes.txt")).toBe(1);
  await app.press("id:nav:tasks");
  await app.press("id:open:t1");
  await app.waitFor("id:task-approval");
  expect(says(app, "approval-commit", "c1")).toBe(true);
  await app.waitFor("id:picture:art/icon.png");
});

test("a review's link shows its findings in place of the Review row, and a chain that failed for good says so", async () => {
  const findings = [{ severity: "major" as const, file: "src/a.ts", line: 3, summary: "Long lists cut off", fix: "Wrap in Scroll." }];
  const progress = [link("Page", "agent", "passed", { runs: 3, sentBack: 2 }), link("Test", "exec", "passed"), link("Review", "agent", "failed", { runs: 3, failures: 3 })];
  const links = [
    { number: 1, kind: "Page", state: "passed", startedAt: 0, endedAt: 60_000 },
    { number: 2, kind: "Test", state: "passed", startedAt: 60_000, endedAt: 70_000 },
    { number: 3, kind: "Review", state: "failed", startedAt: 70_000, endedAt: 80_000, reviewTaskId: "t1-3", commit: "c1", findings },
  ];
  const { w } = chainWorld("pending", progress, links, { reason: "the review has findings" }, {
    chain: CHAIN.slice(2),
    check: { passed: true, current: true },
    review: { id: "t1-3", state: "done", commit: "c1", findings },
  });
  const app = await openApp(w, { time: 100_000 });
  await app.press("id:nav:tasks");
  await app.waitFor("id:task:t1");
  expect(says(app, "subline:t1", "failed 3 times")).toBe(true);
  expect(app.count("id:task:t1 >> id:bar:bad")).toBe(1);
  await app.press("id:open:t1");
  await app.waitFor("id:finding:0");
  expect(app.count("id:finding:0")).toBe(1);
  expect(app.count("id:meta-review")).toBe(1);
  // What the links show is not said a second time in a card.
  expect(app.count("id:meta-checks")).toBe(0);
  await app.press("id:link:1");
  await app.waitFor("id:messages");
  expect(app.count("id:meta-review")).toBe(0);
});

test("a question of a link's agent is in the Inbox under its chain, and opens the chain", async () => {
  const progress = [link("Image", "agent", "passed"), link("Page", "agent", "running", { startedAt: 0 })];
  const links = [{ number: 1, kind: "Image", state: "passed", startedAt: 0, endedAt: 1 }, { number: 2, kind: "Page", state: "open", startedAt: 2, taskId: "t1-2" }];
  const { w, t1, chatOf } = chainWorld("working", progress, links, { step: "work" });
  const page = task("t1-2", "working", { title: "Page of Four icons", step: "work", chat: "t1-2" });
  const question = { id: "q1", text: "Which layout?", askedAt: 1 };
  chatOf("t1-2", "t1-2", "Write the page", page, [question]);
  w.tasks = [t1, page];
  w.inbox = [{ kind: "question", chat: "t1-2", question, task: page }];
  const app = await openApp(w, { time: 100_000 });
  await app.waitFor("id:question-card:q1");
  await app.waitUntil(() => says(app, "title", "Four icons"));
  expect(app.texts()).not.toContain("Page of Four icons");
  await app.press("id:title");
  await app.waitFor("id:links");
  await app.waitFor("text:Write the page");
});

test("a chain's sheet stays when its item changes: the approval's picture is read once, and another approval takes its place", async () => {
  const progress = [link("Image", "agent", "passed"), link("Look", "person", "waiting")];
  const at = (updatedAt: number, title: string, number: number, file: string, now = progress) => {
    const t1 = task("t1", "pending", { title, progress: now, reason: "waiting for acceptance", updatedAt });
    w.tasks = [t1];
    w.inbox = [{ kind: "task", task: t1 }];
    const asks = { commit: "c1", files: [file] };
    w.taskDetails.set("t1", { ...detailOf(t1, { check: undefined }), chain: CHAIN, links: [{ number, kind: "Look", state: "open", startedAt: 0, asks }] });
  };
  const { w } = chainWorld("pending", progress, []);
  at(1, "Four icons", 2, "first.png");
  for (const name of ["first.png", "second.png"]) w.chainReads.set(`t1/file?commit=c1&path=${name}`, () => ({ body: { path: name, commit: "c1", data: PNG } }));
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("t1") }, { after: 5_000, event: taskChange("t1") })];
  const app = await openApp(w, { time: 100_000 });
  await app.waitFor("id:picture:first.png");
  // The same approval, with another title and time: its detail is read again, its picture is not.
  at(2, "Four icons, renamed", 2, "first.png");
  await app.clock?.runFor(10_000);
  await app.waitUntil(() => says(app, "title", "Four icons, renamed"));
  await app.clock?.runFor(1_000);
  expect(app.shows("id:picture:first.png")).toBe(true);
  expect(w.chainAsked.filter((path) => path.includes("first.png"))).toHaveLength(1);
  // The chain went on and waits again, for something else.
  at(3, "Four icons, again", 4, "second.png", [link("Image", "agent", "passed", { runs: 2 }), link("Look", "person", "waiting", { runs: 2 })]);
  await app.clock?.runFor(5_000);
  await app.waitFor("id:picture:second.png");
  expect(app.count("id:picture:first.png")).toBe(0);
});

/** A chain in review whose reviewer asks; the chain's other links have ended. */
function askingReview() {
  const progress = [link("Page", "agent", "passed"), link("Test", "exec", "passed"), link("Review", "agent", "running", { startedAt: 0 })];
  const links = [
    { number: 1, kind: "Page", state: "passed", startedAt: 0, endedAt: 1 },
    { number: 2, kind: "Test", state: "passed", startedAt: 1, endedAt: 2 },
    { number: 3, kind: "Review", state: "open", startedAt: 2, reviewTaskId: "t1-3", commit: "c1" },
  ];
  const { w, t1, chatOf } = chainWorld("working", progress, links, { step: "review" }, { chain: CHAIN.slice(2) });
  const review = task("t1-3", "working", { title: "Review of Four icons", step: "work", chat: "t1-3" });
  const question = { id: "q1", text: "Which lists count?", askedAt: 1 };
  chatOf("t1-3", "t1-3", "Review the change", review, [question]);
  w.chainReads.set("t1/links/2/output", () => ({ body: { number: 2, kind: "Test", state: "passed", output: "ok" } }));
  w.tasks = [t1, review];
  w.inbox = [{ kind: "question", chat: "t1-3", question, task: review }];
  return w;
}

test("a question of a chain's reviewer, opened from the Inbox, is asked under the review's link and answered there", async () => {
  const w = askingReview();
  const app = await openApp(w, { time: 100_000 });
  await app.waitUntil(() => says(app, "title", "Four icons"));
  await app.press("id:title");
  await app.waitFor("id:link-panel:review");
  await app.waitFor("id:question-dock >> id:question-card:q1");
  // The raised pill is nsh's indicator under the selected tab: the pill itself is marked selected and draws no lift of its own.
  expect(app.accessibility("id:link:3")?.selected).toBe(true);
  expect(app.viewStyle("id:link:3")?.boxShadow).toBeUndefined();
  expect(app.count("id:chat-header")).toBe(1);
  expect(app.count("id:message-field")).toBe(0);
  // The review itself stays in place of its chat.
  expect(app.count("id:meta-review")).toBe(1);
  expect(app.count("text:Review the change")).toBe(0);
  // Another link may be read meanwhile, and the question is there again with its own.
  await app.press("id:link:2");
  await app.waitFor("id:link-panel:exec");
  expect(app.count("id:question-dock")).toBe(0);
  await app.press("id:link:3");
  await app.waitFor("id:question-dock >> id:question-card:q1");
  w.inbox = [];
  await app.press("id:question-dock >> id:yes:q1");
  await app.waitUntil(() => w.answers.length === 1);
  await app.waitFor("id:message-field");
  expect(app.count("id:question-dock")).toBe(0);
  expect(app.count("id:link-panel:review")).toBe(1);
});

test("a question of a chain's reviewer, opened from the menu bar, is shown, also when the chain is open at another link", async () => {
  const w = askingReview();
  const asked = w.inbox;
  w.inbox = [];
  const app = await openApp(w, { time: 100_000 });
  const choose = () => app.host.send("tray-choose", { action: "open-chat", data: { chat: "chat-t1" } });
  await app.press("id:nav:tasks");
  await choose();
  await app.waitFor("id:question-dock >> id:question-card:q1");
  await app.press("id:link:2");
  await app.waitFor("id:link-panel:exec");
  // The app hears of the question: the chain shows the link that asks.
  w.inbox = asked;
  await app.clock?.runFor(120_000);
  await app.waitFor("id:question-dock >> id:question-card:q1");
  expect(w.menus.at(-1)?.find((item) => item.label === "Which lists count?")).toBeDefined();
  // The person reads another link, and chooses the question in the menu bar's panel: its row is the chain's.
  await app.press("id:link:2");
  await app.waitFor("id:link-panel:exec");
  await app.host.send("tray-click", { bounds: { origin: { x: 600, y: 0 }, size: { width: 80, height: 24 } } });
  await app.waitFor("id:waiting:question:t1-3:q1 >> text:Four icons");
  expect(app.shows("id:waiting:question:t1-3:q1 >> id:steps:t1")).toBe(true);
  await app.press("id:waiting:question:t1-3:q1");
  await app.waitFor("id:question-dock >> id:question-card:q1");
});

test("an opened link is never an empty panel: an approval, a return, a stopped review and silent commands say their state, when, and the commit", async () => {
  const at = { startedAt: 0, endedAt: 5 * MINUTE };
  const progress = [link("Image", "agent", "passed"), link("Look", "person", "passed"), link("Test", "exec", "passed"), link("Review", "agent", "failed")];
  const links = [
    { number: 1, kind: "Image", state: "passed", ...at },
    { number: 2, kind: "Look", state: "returned", returnedBy: "person", ...at },
    { number: 3, kind: "Look", state: "passed", commit: "0123456789abcdef", ...at },
    { number: 4, kind: "Test", state: "passed", ...at },
    { number: 5, kind: "Review", state: "failed", reviewTaskId: "t1-5", ...at },
  ];
  const { w } = chainWorld("pending", progress, links, { reason: "review failed: no answer" });
  w.chainReads.set("t1/links/4/output", () => ({ body: { number: 4, kind: "Test", state: "passed", output: "" } }));
  const app = await openApp(w, { time: 10 * MINUTE });
  await app.press("id:nav:tasks");
  await app.press("id:open:t1");
  await app.waitFor("id:link-panel:review");
  const record = async (state: string, commit?: string) => {
    await app.waitUntil(() => app.count("id:link-record") === 1 && says(app, "record-state", state));
    expect(says(app, "record-when", "5m ago")).toBe(true);
    if (commit !== undefined) expect(says(app, "record-commit", commit)).toBe(true);
  };
  await record("failed");
  await app.press("id:link:3");
  await record("approved by you", "01234567");
  await app.press("id:run:3");
  await app.press("id:run:2");
  await record("sent back 1 time");
  await app.press("id:link:4");
  await record("passed");
  expect(app.count("id:link-output")).toBe(0);
});

test("an image that is not committed as it is now is shown by its name only, in the opened link and in the Inbox", async () => {
  const progress = [link("Image", "agent", "passed"), link("Look", "person", "waiting")];
  const asks = { commit: "c1", files: ["changed.png", "kept.png", "new.png"], notCommitted: ["changed.png", "new.png"] };
  const { w, t1 } = chainWorld("pending", progress, [{ number: 2, kind: "Look", state: "open", startedAt: 0, asks }], { reason: "waiting for acceptance" });
  w.inbox = [{ kind: "task", task: t1 }];
  // The commit still holds the old content of the changed one.
  for (const name of ["changed.png", "kept.png"]) {
    w.chainReads.set(`t1/file?commit=c1&path=${name}`, () => ({ body: { path: name, commit: "c1", data: PNG } }));
  }
  const app = await openApp(w, { time: 100_000 });
  const shown = async () => {
    await app.waitFor("id:picture:kept.png");
    for (const name of ["changed.png", "new.png"]) {
      expect(app.count(`id:file:${name}`)).toBe(1);
      expect(app.count(`id:picture:${name}`)).toBe(0);
    }
  };
  await shown();
  await app.press("id:nav:tasks");
  await app.press("id:open:t1");
  await app.waitFor("id:link-panel:person");
  await shown();
  expect(w.chainAsked.filter((path) => path.includes("changed.png") || path.includes("new.png"))).toEqual([]);
});

for (const theme of [FOUR[0], FOUR[1]]) {
  if (theme === undefined) continue;
  test(`${theme.id}: the chain's row and its list of links have the boards' measures`, async () => {
    const w = themed(theme.choice);
    const progress = [
      link("Image", "agent", "passed", { startedAt: 0, endedAt: 112_000 }),
      link("Look", "person", "passed"),
      link("Page", "agent", "passed", { runs: 3, sentBack: 2 }),
      link("Test", "exec", "failed", { runs: 3, failures: 3 }),
      link("Review", "agent", "later"),
    ];
    const t1 = task("t1", "pending", { title: "Four icons", reason: "a report over 4096 characters is sent in order", progress });
    const other = task("t2", "pending", { title: "Two links", progress: [link("Image", "agent", "passed"), link("Look", "person", "waiting")] });
    w.tasks = [t1, other];
    w.taskDetails.set("t1", {
      ...detailOf(t1, { check: undefined }),
      chain: CHAIN,
      links: [
        { number: 1, kind: "Image", state: "passed", startedAt: 0, endedAt: 112_000 },
        { number: 2, kind: "Test", state: "failed", startedAt: 112_000, endedAt: 122_000 },
      ],
    });
    w.chainReads.set("t1/links/2/output", () => ({ body: { number: 2, kind: "Test", state: "failed", output: Array.from({ length: 80 }, (_, at) => `line ${at}`).join("\n") } }));
    const app = await openApp(w, { colorScheme: theme.scheme });
    await app.press("id:nav:tasks");
    await app.waitFor("id:links:t1");
    // The bar is 100px wide however many links there are, its segments equal with 3px between them.
    for (const id of ["t1", "t2"]) expect(app.layout(`id:steps:${id}`)?.width).toBe(100);
    // A segment is drawn on whole pixels: within one of its share.
    expect(Math.abs((app.layout("id:steps:t1 >> id:bar:bad")?.width ?? 0) - (100 - 4 * 3) / 5)).toBeLessThan(1);
    expect(Math.abs((app.layout("id:steps:t2 >> id:bar:done")?.width ?? 0) - (100 - 3) / 2)).toBeLessThan(1);
    expect(app.layout("id:steps:t1 >> id:bar:bad")?.height).toBe(4);
    const rows = [1, 2, 3, 4, 5].map((at) => app.layout(`id:link-row:t1:${at}`));
    expect(rows.map((row) => row?.height)).toEqual([30, 30, 30, 30, 30]);
    // The links' icons start where the row's title does (44px in), and their texts share one edge.
    expect((rows[0]?.x ?? 0) - (app.layout("id:task:t1")?.x ?? 0)).toBe(44);
    expect(new Set([1, 2, 3, 4].map((at) => app.layout(`id:link-text:t1:${at}`)?.x)).size).toBe(1);
    expect(app.spanStyle("id:link-text:t1:4 >> text:a report over 4096 characters is sent in order").color).toBe(theme.err);
    expect(app.spanStyle("id:link-text:t1:3 >> text:sent back 2 times").color).toBe(theme.weak);
    await app.press("id:open:t1");
    await app.waitUntil(() => says(app, "link-log", "line 79"));
    expect(app.layout("id:link:1")?.height).toBe(28);
    expect(app.accessibility("id:link:2")?.selected).toBe(true);
    expect(app.accessibility("id:link:1")?.selected).toBe(false);
    expect(app.viewStyle("id:link:2")?.boxShadow).toBeUndefined();
    expect(app.layout("id:links")?.height).toBe(32);
    // The log opens at its end.
    const box = app.layout("id:link-log-scroll");
    expect((app.layout("id:link-log-end")?.y ?? 0) <= (box?.y ?? 0) + (box?.height ?? 0)).toBe(true);
    expect(box?.height).toBe(420);
  });
}

// The gaps and paddings the views write as `calc(var(--u)*N)`, measured in the task list, in a chat and on the settings page at a scale.
async function spacing(scale: number) {
  const file = JSON.stringify({ askedService: true, unknown: [1], scale });
  const list = rowsWorld();
  list.files.set(SETTINGS, file);
  const tasks = await openApp(list);
  await tasks.waitFor("id:row:task:t4");
  const first = tasks.layout("id:row:task:t1");
  const title = tasks.layout("id:row:task:t1 >> text:No text");
  const second = tasks.layout("id:row:question:chat-t2:q1");

  const w = running();
  openedTask(w);
  w.files.set(SETTINGS, file);
  appendMessages(
    w,
    "chat-t-one",
    message("m2", "Ship it", { from: "person", time: 1_100_000 }),
    message("m3", "Now", { from: "person", attachments: [{ name: "plan.md", type: "text/markdown", size: 12 }], time: 1_200_000 }),
  );
  const opened = await openApp(w);
  await opened.press("id:nav:tasks");
  await opened.press("id:open:t-one");
  await opened.waitFor("id:message:m3");
  const m2 = opened.layout("id:message:m2");
  const m2text = opened.layout("id:message:m2 >> text:Ship it");
  const m3 = opened.layout("id:message:m3");
  const column = opened.layout("id:message:m1")?.width;

  const settings = await openFonts(fontsFile({ scale }));
  const row = settings.layout("id:font-row:interface");
  await settings.press("id:section:theme:item");
  await settings.waitFor("id:swatch:light:light");
  const swatchA = settings.layout("id:swatch:light:light");
  const swatchB = settings.layout("id:swatch:light:dark");
  return {
    listGap: (second?.y ?? 0) - (first?.y ?? 0) - (first?.height ?? 0),
    listPadding: (title?.x ?? 0) - (first?.x ?? 0),
    chatGap: (m3?.y ?? 0) - (m2?.y ?? 0) - (m2?.height ?? 0),
    chatPadding: (m2text?.x ?? 0) - (m2?.x ?? 0),
    pagePadding: (680 - (row?.width ?? 0)) / 2,
    pageGap: (swatchB?.x ?? 0) - (swatchA?.x ?? 0) - (swatchA?.width ?? 0),
    column,
  };
}

const near = (value: number, wanted: number) => Math.abs(value - wanted) <= 1;

test("scale: at 100 every gap and padding is what the views drew before, and at 125 and 90 percent each is that times the scale", async () => {
  const plain = await spacing(100);
  expect(plain).toEqual({ listGap: 10, listPadding: 12, chatGap: 24, chatPadding: 16, pagePadding: 16, pageGap: 12, column: 760 });
  for (const scale of [125, 90]) {
    const scaled = await spacing(scale);
    for (const name of ["listGap", "listPadding", "chatGap", "chatPadding", "pagePadding", "pageGap"] as const) {
      expect(near(scaled[name], (plain[name] * scale) / 100)).toBe(true);
    }
    // The opened task's column is 760 whatever the scale.
    expect(scaled.column).toBe(760);
  }
});

test("scale: a text of two lines or more is as tall as its lines at 125 percent, and none is cut", async () => {
  const long = "The release plan changes the order of the checks, the reviewers and the notes, so read it twice before you say yes to it.";
  const heightAt = async (scale: number) => {
    const w = running();
    openedTask(w);
    w.files.set(SETTINGS, JSON.stringify({ askedService: true, unknown: [1], scale }));
    appendMessages(w, "chat-t-one", message("m2", long, { from: "person", time: 1_100_000 }));
    const app = await openApp(w, { width: 1000 });
    await app.press("id:nav:tasks");
    await app.press("id:open:t-one");
    await app.waitFor("id:message:m2");
    const text = app.layout(`id:message:m2 >> text:${long}`);
    expect(text?.clipped).toBe(false);
    return text?.height ?? 0;
  };
  const plain = await heightAt(100);
  const big = await heightAt(125);
  expect(plain).toBeGreaterThanOrEqual(2 * 18);
  expect(big).toBeGreaterThanOrEqual(plain * 1.25 - 2);
  expect(big).toBeLessThanOrEqual(plain * 1.25 * 1.5);
});

// A theme whose reading size is outside the limits of the Reading size (13 to 20).
async function readingOf(size: number) {
  const w = running();
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, unknown: [1], theme: { light: "odd" } }));
  w.files.set(`${THEMES}/theme.schema.json`, "{}");
  w.files.set(
    `${THEMES}/odd.tokens`,
    JSON.stringify({ $extensions: { "io.operad.desktop": { extends: "light" } }, size: { reading: { $value: { value: size, unit: "px" } } } }),
  );
  const app = await openApp(w);
  await app.press("id:nav:settings");
  await app.press("id:section:fonts:item");
  await app.waitFor("id:section:fonts");
  return { app, w };
}

test("fonts: a theme whose reading size is above the highest steps down to it, and Larger is off", async () => {
  const { app } = await readingOf(24);
  expect(app.shows("id:size:reading >> text:24")).toBe(true);
  expect(app.accessibility("id:size:reading:larger")?.disabled).toBe(true);
  expect(app.accessibility("id:size:reading:smaller")?.disabled).toBe(false);
  await app.press("id:size:reading:smaller");
  expect(app.shows("id:size:reading >> text:20")).toBe(true);
  expect(app.accessibility("id:size:reading:larger")?.disabled).toBe(true);
  await app.press("id:size:reading:smaller");
  expect(app.shows("id:size:reading >> text:19")).toBe(true);
  expect(app.accessibility("id:size:reading:larger")?.disabled).toBe(false);
});

test("fonts: a theme whose reading size is below the lowest steps up to it, and Smaller is off", async () => {
  const { app } = await readingOf(10);
  expect(app.shows("id:size:reading >> text:10")).toBe(true);
  expect(app.accessibility("id:size:reading:smaller")?.disabled).toBe(true);
  expect(app.accessibility("id:size:reading:larger")?.disabled).toBe(false);
  await app.press("id:size:reading:larger");
  expect(app.shows("id:size:reading >> text:13")).toBe(true);
  expect(app.accessibility("id:size:reading:smaller")?.disabled).toBe(true);
  await app.press("id:size:reading:larger");
  expect(app.shows("id:size:reading >> text:14")).toBe(true);
  expect(app.accessibility("id:size:reading:smaller")?.disabled).toBe(false);
});

test("fonts: inline code in an opened brief takes the Code weight, and the rest of the quiet text keeps its own", async () => {
  const brief = async (file: Record<string, unknown>) => {
    const w = openedBy("lead", true);
    w.files.set(SETTINGS, JSON.stringify({ askedService: true, unknown: [1], ...file }));
    const read = chatIn(w, "chat-t-q");
    w.chats.set("chat-t-q", { ...read, messages: read.messages.map((said, at) => (at === 0 ? { ...said, added: "Then run `bun test` before you stop." } : said)) });
    const app = await openOn("tasks", w);
    await app.press("id:open:t-q");
    await app.waitFor("id:brief:m1");
    await app.press("id:brief:m1");
    await app.waitFor("id:brief-body:m1");
    return app;
  };
  const chosen = await brief({ fonts: { reading: { weight: 500 }, code: { family: "system-ui", weight: 600 } } });
  expect(chosen.spanStyle("id:brief-body:m1 >> text:bun test").fontWeight).toBe(600);
  expect(chosen.spanStyle("id:brief-body:m1 >> text:Then run").fontWeight).not.toBe(500);
  const plain = await brief({});
  expect(plain.spanStyle("id:brief-body:m1 >> text:bun test").fontWeight).toBe(400);
});

// The content of a whole row lies inside it and the next row begins after it.
function inside(inner: { x: number; y: number; width: number; height: number } | null, outer: { x: number; y: number; width: number; height: number } | null): boolean {
  if (inner === null || outer === null) return false;
  return inner.y >= outer.y - 0.5 && inner.y + inner.height <= outer.y + outer.height + 0.5 && inner.x >= outer.x - 0.5 && inner.x + inner.width <= outer.x + outer.width + 0.5;
}

test("scale: a list row and a table row hold their content and the next row begins after it, at 90, 100 and 125 percent", async () => {
  const heights: number[] = [];
  for (const scale of [90, 100, 125]) {
    const w = rowsWorld();
    w.files.set(SETTINGS, JSON.stringify({ askedService: true, unknown: [1], scale }));
    const app = await openApp(w);
    await app.waitFor("id:row:task:t4");
    const ids = ["id:row:task:t1", "id:row:question:chat-t2:q1", "id:row:task:t3", "id:row:task:t4"];
    const rows = ids.map((id) => app.layout(id));
    const first = rows[0];
    expect(first).not.toBeNull();
    // Every row is as high as the others, and 88 at 100.
    for (const row of rows) expect(row?.height).toBe(first?.height);
    if (scale === 100) expect(first?.height).toBe(88);
    heights.push(first?.height ?? 0);
    rows.forEach((row, at) => {
      const next = rows[at + 1];
      if (row !== null && next !== null && next !== undefined) expect(next.y).toBeGreaterThanOrEqual(row.y + row.height);
    });
    // The lines, the steps and the texts inside lie inside the row.
    for (const id of ids) {
      const key = id.split(":").at(-1) === "q1" ? "t2" : (id.split(":").at(-1) ?? "");
      const row = app.layout(id);
      expect(inside(app.layout(`${id} >> id:row-line`), row)).toBe(true);
      expect(inside(app.layout(`${id} >> id:steps:${key}`), row)).toBe(true);
      // Each line holds what is in it, and the three lines stand one after the other.
      const lines = ["row-title-line", "row-line", "row-foot"].map((line) => app.layout(`${id} >> id:${line}`));
      lines.forEach((line, at) => {
        const after = lines[at + 1];
        if (line !== null && after !== null && after !== undefined) expect(after.y).toBeGreaterThanOrEqual(line.y + line.height - 0.5);
      });
      expect(inside(app.layout(`${id} >> id:steps:${key}`), lines[2] ?? null)).toBe(true);
      // The titles' own texts and the middle line's text lie in their lines.
      expect(inside(app.layout(`${id} >> id:row-title-line >> text:${id === "id:row:task:t4" ? "Working one" : id === "id:row:task:t3" ? "Waits for another" : id === "id:row:task:t1" ? "No text" : "A long question"}`), lines[0] ?? null)).toBe(true);
      if (id === "id:row:task:t1") expect(inside(app.layout(`${id} >> id:row-foot >> text:1 task waits for this`), lines[2] ?? null)).toBe(true);
      if (id === "id:row:task:t4") expect(inside(app.layout(`${id} >> id:row-line >> text:${LONG_LINE}`), lines[1] ?? null)).toBe(true);
    }
    // A table row of the Tasks page: its title and the next row.
    await app.press("id:nav:tasks");
    await app.waitFor("id:task:t1");
    const table = ["t1", "t2", "t3", "t4"].map((id) => ({ id, row: app.layout(`id:task:${id}`) }));
    for (const { id, row } of table) {
      expect(row === null).toBe(false);
      // The whole row's content: title, subline, steps, the columns and the actions, each shown and inside it.
      const parts = [`title:${id}`, `subline:${id}`, `steps:${id}`, `col-id:${id}`, `col-model:${id}`, `more:${id}`, `done:${id}`, `open:${id}`];
      let found = 0;
      for (const part of parts) {
        const box = app.layout(`id:task:${id} >> id:${part}`);
        if (box === null) continue;
        found += 1;
        expect(inside(box, row)).toBe(true);
      }
      // At least the title, the steps, the id column, the model column's room and More are there on this window.
      expect(app.shows(`id:task:${id} >> id:title:${id}`)).toBe(true);
      expect(app.shows(`id:task:${id} >> id:steps:${id}`)).toBe(true);
      expect(app.shows(`id:task:${id} >> id:col-id:${id}`)).toBe(true);
      expect(app.shows(`id:task:${id} >> id:more:${id}`)).toBe(true);
      expect(found).toBeGreaterThanOrEqual(5);
      // The row's own button and the notices under it end with the row's box or before the next row.
      const buttonBox = app.layout(`id:task:${id} >> id:open:${id}`);
      expect(inside(buttonBox, row)).toBe(true);
    }
    // In the order they stand on the page (grouped by state), each begins after the one before it.
    const stacked = table.flatMap(({ row }) => (row === null ? [] : [row])).sort((a, b) => a.y - b.y);
    stacked.forEach((row, at) => {
      const next = stacked[at + 1];
      if (next !== undefined) expect(next.y).toBeGreaterThanOrEqual(row.y + row.height);
    });
  }
  // The row grows with the scale: 0.9, 1 and 1.25 times 88.
  expect(heights.map((height) => Math.round(height))).toEqual([79, 88, 110]);
});

test("fonts: in a narrow window every control of a font row stays inside the row and the page, and can be used", async () => {
  for (const [width, scale] of [1280, 760, 520, 420].flatMap((width) => [100, 125].map((scale) => [width, scale] as const))) {
    const w = fontsFile({ scale });
    const app = await openFonts(w, { width });
    const column = app.layout("id:settings-column");
    // What lies past the scrolling page's bottom edge is reached by scrolling; above it nothing is cut.
    const scroll = app.layout("id:settings-scroll");
    const edge = (scroll?.y ?? 0) + (scroll?.height ?? 0);
    for (const part of ["interface", "reading", "code"]) {
      const row = app.layout(`id:font-row:${part}`);
      expect(row === null).toBe(false);
      expect(inside(row, column)).toBe(true);
      const ids = [`family:${part}`, `size:${part}:smaller`, `size:${part}`, `size:${part}:larger`, ...(part === "interface" ? [] : [`weight:${part}`])];
      for (const id of ids) {
        const box = app.layout(`id:${id}`);
        expect(box === null).toBe(false);
        expect(box?.hidden).toBe(false);
        if (box !== null && box.y + box.height <= edge) expect(box.clipped).toBe(false);
        expect(inside(box, row)).toBe(true);
      }
    }
    for (const id of ["scale:90", "scale:100", "scale:110", "scale:125", "scale-rows", "use-theme-fonts", "sample", "sample-reading", "sample-code"]) {
      const box = app.layout(`id:${id}`);
      expect(box === null).toBe(false);
      // Past the page's bottom edge it may cut a control; above it nothing is cut.
      if (box !== null && box.y + box.height <= edge) expect(box.clipped).toBe(false);
      expect(inside(box, column)).toBe(true);
    }
    // The scale's label keeps room to read, and the scale's choices do not sit on it.
    const label = app.layout("text:Text and spacing together");
    expect(inside(label, column)).toBe(true);
    if (label !== null && label.y + label.height <= edge) expect(label.clipped).toBe(false);
    expect(label?.width ?? 0).toBeGreaterThanOrEqual(150);
    const choices = app.layout("id:scale-rows");
    if (label !== null && choices !== null) expect(label.y + label.height <= choices.y + 0.5 || label.x + label.width <= choices.x + 0.5).toBe(true);
    await app.press("id:scale:90");
    expect(app.accessibility("id:scale:90")?.checked).toBe("true");
    // The controls still work: Larger steps the Interface size, and the family list opens.
    await app.press("id:size:interface:larger");
    expect(app.shows("id:size:interface >> text:14")).toBe(true);
    await app.press("id:family:code");
    expect(app.accessibility("id:family:code")?.expanded).toBe(true);
  }
});

test("fonts: the Reading weight is the weight of a question, and a question keeps its semibold when none is chosen", async () => {
  const weightOfQuestion = async (file: Record<string, unknown>) => {
    const w = fontsFile(file);
    const asked = task("t2", "working", { title: "Keep going", step: "work" });
    w.inbox = [{ kind: "question", chat: "chat-t2", question: { id: "q1", text: "Keep old chats?", askedAt: 1, choices: [{ label: "Keep them" }] }, task: asked }];
    w.tasks = [asked];
    const app = await openApp(w);
    await app.waitFor("id:question-card:q1");
    return app.spanStyle("id:question-card:q1 >> text:Keep old chats?").fontWeight;
  };
  expect(await weightOfQuestion({ fonts: { reading: { weight: 400 } } })).toBe(400);
  expect(await weightOfQuestion({ fonts: { reading: { weight: 500 } } })).toBe(500);
  expect(await weightOfQuestion({})).toBe(600);
});

test("fonts: a weight chosen that the theme's family lacks stays chosen, is drawn as the nearest, and is drawn itself on a theme whose family has it", async () => {
  // Light reads in Geist (which has Medium); Paper in Newsreader (Regular and Semibold: Medium is as near to both, the heavier is drawn).
  const w = fontsFile({ theme: { light: "light", dark: "dark" }, fonts: { reading: { weight: 500 } } });
  const app = await openFonts(w);
  expect(app.spanStyle(SAMPLE).fontWeight).toBe(500);
  expect(app.accessibility("id:weight:reading")?.value).toBe("Medium");
  await app.press("id:section:theme:item");
  await app.press("id:swatch:light:paper");
  await app.press("id:section:fonts:item");
  await app.waitFor("id:section:fonts");
  expect(app.spanStyle(SAMPLE).fontWeight).toBe(600);
  expect(app.shows("id:font-row:reading >> text:Medium")).toBe(true);
  expect(saved(w).fonts).toEqual({ reading: { weight: 500 } });
  await app.press("id:section:theme:item");
  await app.press("id:swatch:light:light");
  await app.press("id:section:fonts:item");
  await app.waitFor("id:section:fonts");
  expect(app.spanStyle(SAMPLE).fontWeight).toBe(500);
  expect(saved(w).fonts).toEqual({ reading: { weight: 500 } });
});

test("fonts: a heading in a chat message follows the Reading weight and is never lighter than semibold", async () => {
  const headingWeight = async (file: Record<string, unknown>) => {
    const w = fontsFile(file);
    openedTask(w);
    appendMessages(w, "chat-t-one", message("m2", "# A heading\n\nSome words below it.", { time: 1_100_000 }));
    const app = await openApp(w);
    await app.press("id:nav:tasks");
    await app.press("id:open:t-one");
    await app.waitFor("id:message:m2");
    return { heading: app.spanStyle("id:message:m2 >> text:A heading").fontWeight, body: app.spanStyle("id:message:m2 >> text:Some words below it.").fontWeight };
  };
  // Regular text beside a heading that stays semibold; with no choice nothing changes.
  expect(await headingWeight({ fonts: { reading: { weight: 400 } } })).toEqual({ heading: 600, body: 400 });
  expect(await headingWeight({ fonts: { reading: { weight: 500 } } })).toEqual({ heading: 600, body: 500 });
  expect((await headingWeight({})).heading).toBe(600);
});

// --- The lists follow the server's change stream (261219-zvsx) --------------

/** One event of the change stream, as the server sends it. */
const changeFrame = (id: number, event: unknown): string => `id: ${id}\ndata: ${JSON.stringify(event)}\n\n`;
const taskChange = (id: string, owner: { type: string; id: string } = { type: "project", id: "p1" }) => ({ type: "task", task: id, owner });

/** A change stream that says each of `events` once its delay has passed on the app's clock. */
function changesAt(...events: { readonly after: number; readonly event: unknown }[]): StubResponse {
  return {
    body: "",
    open: true,
    parts: events.map((item, index) => ({ delay: item.after, body: changeFrame(index + 1, item.event) })),
  };
}

const tasksReads = (app: { requests(): StubRequest[] }, query = ""): number =>
  app.requests().filter((request) => new RegExp(`/v1/tasks\\?${query}`).test(request.url)).length;
const inboxReads = (app: { requests(): StubRequest[] }): number => app.requests().filter((request) => request.url.endsWith("/v1/inbox")).length;

test("the Tasks list shows a changed task without a press", async () => {
  const w = running();
  w.tasks = [task("t1", "pending", { title: "old title" })];
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("t1") })];
  const app = await openOn("tasks", w);
  await app.waitFor("text:old title");
  w.tasks = [task("t1", "pending", { title: "new title" })];
  await app.clock?.runFor(10_000);
  await app.waitFor("text:new title");
  expect(app.shows("text:old title")).toBe(false);
});

test("the Inbox list, the sidebar's count and the menu bar change without a press", async () => {
  const w = running();
  w.inbox = [{ kind: "task", task: task("t1", "pending", { title: "first one" }) }];
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("t2") }, { after: 10_000, event: { type: "question", chat: "chat-t3" } })];
  const app = await openApp(w);
  await app.waitFor("id:row:task:t1");
  await app.waitUntil(() => w.trays.at(-1) === "1");
  w.inbox = [...w.inbox, { kind: "task", task: task("t2", "pending", { title: "second one" }) }];
  await app.clock?.runFor(10_000);
  await app.waitFor("id:row:task:t2");
  await app.waitUntil(() => w.trays.at(-1) === "2");
  expect(app.shows("id:nav:inbox >> text:2")).toBe(true);
});

test("the sidebar's count and the held inbox change while another page is shown", async () => {
  const w = running();
  w.inbox = [{ kind: "task", task: task("t1", "pending") }];
  w.changeStreams = [changesAt({ after: 10_000, event: { type: "question", chat: "chat-t3" } })];
  const app = await openApp(w);
  await app.waitFor("id:nav:tasks");
  await app.waitUntil(() => w.trays.at(-1) === "1");
  await app.press("id:nav:tasks");
  await app.waitFor("id:task:t1");
  expect(app.shows("id:nav:inbox >> text:1")).toBe(true);
  w.inbox = [...w.inbox, { kind: "task", task: task("t2", "pending") }, { kind: "task", task: task("t3", "pending") }];
  await app.clock?.runFor(10_000);
  await app.waitFor("id:nav:inbox >> text:3");
});

test("a project's list and a bot's list show a changed task without a press", async () => {
  const w = running();
  const theirs = task("t8", "pending", { title: "bot work", owner: { type: "bot", id: "b1" } });
  w.tasks = [task("t1", "pending", { title: "project work" }), theirs];
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("t1") }, { after: 1_000, event: taskChange("t1", { type: "bot", id: "b1" }) })];
  const app = await openOn("project:p1", w);
  await app.waitFor("text:project work");
  w.tasks = [task("t1", "pending", { title: "project renamed" }), theirs];
  await app.clock?.runFor(10_000);
  await app.waitFor("text:project renamed");
  await app.press("id:nav:bot:b1");
  await app.waitFor("id:bot-row:task:t8 >> text:bot work");
  w.tasks = [{ ...theirs, title: "bot renamed" }];
  await app.clock?.runFor(1_000);
  await app.waitFor("id:bot-row:task:t8 >> text:bot renamed");
});

test("a change of another owner makes a list read nothing, and a page that is not shown reads nothing", async () => {
  const w = running();
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("t9", { type: "project", id: "p2" }) }, { after: 1_000, event: taskChange("t1") }, { after: 20_000, event: taskChange("t1") })];
  const app = await openOn("project:p1", w);
  await app.waitFor("id:task:t1");
  const before = tasksReads(app, "project=p1");
  await app.clock?.runFor(10_000);
  expect(tasksReads(app, "project=p1")).toBe(before);
  // The next change is this project's: now it reads.
  await app.clock?.runFor(1_000);
  await app.waitUntil(() => tasksReads(app, "project=p1") > before);
  // On Settings no list is shown, so a task change reads no task list.
  await app.press("id:nav:settings");
  await app.waitFor("id:nav:settings");
  const away = tasksReads(app, "project=p1");
  // The third change comes while Settings is shown: the project's list is gone and reads nothing.
  await app.clock?.runFor(20_000);
  expect(tasksReads(app, "project=p1")).toBe(away);
});

test("many events together make a few reads of a list", async () => {
  const w = running();
  const burst = Array.from({ length: 40 }, () => ({ after: 0, event: taskChange("t1") }));
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("t1") }, ...burst)];
  const app = await openOn("tasks", w);
  await app.waitFor("id:task:t1");
  const before = tasksReads(app);
  const inboxBefore = inboxReads(app);
  await app.clock?.runFor(10_000);
  for (let step = 0; step < 12; step += 1) await app.clock?.runFor(300);
  await app.waitUntil(() => tasksReads(app) > before);
  // The Tasks list and its queue read at most once under way and once after: four reads in all for the 41 events.
  expect(tasksReads(app) - before).toBeLessThanOrEqual(4);
  expect(inboxReads(app) - inboxBefore).toBeLessThanOrEqual(2);
});

test("a read in the background keeps the filter, the scroll position, and an opened confirmation", async () => {
  const w = running();
  const line = 'task "t1" has not passed its checks on the latest work; a person can confirm to merge it without them';
  w.done = () => ({ status: 409, body: { message: line } });
  const many = [task("t1", "pending", { title: "first" }), ...Array.from({ length: 30 }, (_, index) => task(`p${index + 1}`, "pending", { title: `pending item ${index + 1}` }))];
  w.tasks = many;
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("p30") })];
  const app = await openOn("tasks", w);
  await app.waitFor("id:filter:done");
  await app.press("id:filter:done");
  await app.press("id:filter:active");
  await app.waitFor("id:task:t1");
  await app.press("id:done:t1");
  await app.waitFor(`text:${line}`);
  await app.scroll("id:tasks-scroll", 10_000);
  await app.waitUntil(() => app.layout("id:task:p30")?.clipped === false);
  const at = app.layout("id:task:p30")?.y;
  w.tasks = many.map((entry) => (entry.id === "p30" ? task("p30", "pending", { title: "pending item 30 changed" }) : entry));
  await app.clock?.runFor(10_000);
  await app.waitFor("text:pending item 30 changed");
  expect(app.accessibility("id:filter:active")?.selected).toBe(true);
  expect(app.layout("id:task:p30")?.y).toBe(at);
  expect(app.layout("id:task:p30")?.clipped).toBe(false);
  expect(app.shows(`text:${line}`)).toBe(true);
  expect(app.shows("id:cancel:t1")).toBe(true);
});

test("a read in the background keeps a typed answer and the chosen row of the Inbox", async () => {
  const w = running();
  const asked = task("t2", "working", { title: "asks" });
  w.inbox = [
    { kind: "task", task: task("t1", "pending", { title: "plain" }) },
    { kind: "question", chat: "chat-t2", question: { id: "q1", text: "Which one?", askedAt: 1, freeText: true }, task: asked },
  ];
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("t1") })];
  const app = await openApp(w);
  await app.waitFor("id:row:question:chat-t2:q1");
  await app.press("id:row:question:chat-t2:q1");
  await app.waitFor("id:answer:q1");
  await app.type("id:answer:q1", "half-written");
  w.inbox = [{ kind: "task", task: task("t1", "pending", { title: "plain, changed" }) }, ...w.inbox.slice(1)];
  await app.clock?.runFor(10_000);
  await app.waitFor("text:plain, changed");
  expect(app.shows("id:answer:q1")).toBe(true);
  expect(app.shows("text:half-written")).toBe(true);
});

test("a background read of another item leaves the keyboard in the answer field: what is typed on after it stands with what was before", async () => {
  const w = running();
  const asked = task("t2", "working", { title: "asks" });
  w.inbox = [
    { kind: "task", task: task("t1", "pending", { title: "plain" }) },
    { kind: "question", chat: "chat-t2", question: { id: "q1", text: "Which one?", askedAt: 1, freeText: true }, task: asked },
  ];
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("t1") })];
  const app = await openApp(w);
  await app.waitFor("id:row:question:chat-t2:q1");
  await app.press("id:row:question:chat-t2:q1");
  await app.waitFor("id:answer:q1");
  await app.press("id:answer:q1");
  await app.keyboard.press("h");
  await app.keyboard.press("a");
  w.inbox = [{ kind: "task", task: task("t1", "pending", { title: "plain, changed" }) }, ...w.inbox.slice(1)];
  await app.clock?.runFor(10_000);
  await app.waitFor("text:plain, changed");
  // No press in the field after the change: the keys go where the focus is.
  await app.keyboard.press("l");
  await app.keyboard.press("f");
  expect(app.shows("text:half")).toBe(true);
});

test("another server empties the held inbox, the count and the menu bar at once, and a first read that fails leaves them empty", async () => {
  const w = running();
  w.files.set(SERVE, JSON.stringify({ url: LOCAL }));
  w.inbox = [{ kind: "task", task: task("t1", "pending") }];
  w.takes.set(REMOTE, "good");
  const app = await openApp(w);
  await app.waitFor("id:nav:inbox >> text:1");
  await app.waitUntil(() => w.trays.at(-1) === "1");
  // The other server's inbox cannot be read.
  w.inboxResponse = () => ({ status: 500, body: { message: "the server does not answer" } });
  await app.press("id:nav:server");
  await app.waitFor("id:link");
  await app.type("id:link", `operad://pair?url=${encodeURIComponent(REMOTE)}&token=good`);
  await app.press("id:pair-button");
  await app.waitUntil(() => w.items.get(REMOTE) === "good");
  await app.waitUntil(() => w.trays.at(-1) === "");
  await app.clock?.runFor(5_000);
  expect(w.trays.at(-1)).toBe("");
  expect(app.shows("id:nav:inbox >> text:1")).toBe(false);
});

test("a read that fails keeps what is shown, and the list does not go to loading", async () => {
  const w = running();
  w.tasks = [task("t1", "pending", { title: "kept" })];
  let fail = false;
  w.tasksResponse = (request) => {
    if (fail) return { status: 500, body: { message: "the server is busy" } };
    const states = new URL(request.url).searchParams.getAll("state");
    const all = (w.tasks ?? []) as { state?: string }[];
    return { body: { tasks: states.length === 0 ? all : all.filter((entry) => states.includes(entry.state ?? "")) } };
  };
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("t1") })];
  const app = await openOn("tasks", w);
  await app.waitFor("text:kept");
  fail = true;
  await app.clock?.runFor(10_000);
  await app.waitUntil(() => tasksReads(app) >= 3);
  expect(app.shows("text:kept")).toBe(true);
  expect(app.shows("id:load-error")).toBe(false);
});

test("an older answer that comes after a newer one is dropped", async () => {
  const w = running();
  w.tasks = [task("t1", "pending", { title: "first" })];
  let activeReads = 0;
  w.tasksResponse = (request) => {
    const url = new URL(request.url);
    const state = url.searchParams.getAll("state").length === 1 ? url.searchParams.get("state") : null;
    // The menu bar and the queue read their own lists.
    if (state === "queued" || state === "working") return { body: { tasks: [] } };
    activeReads += 1;
    // The second read of the list (the one a change asked for) answers late with what was true then.
    if (activeReads === 2) return { body: "", parts: [{ delay: 5_000, body: JSON.stringify({ tasks: [task("t1", "done", { title: "stale" })] }) }] };
    return { body: { tasks: [task("t1", state === "done" ? "done" : "pending", { title: state === "done" ? "newest" : "first" })] } };
  };
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("t1") })];
  const app = await openOn("tasks", w);
  await app.waitFor("text:first");
  await app.clock?.runFor(10_000);
  // A person's own read (a filter) answers while the background read is still on its way.
  await app.press("id:filter:done");
  await app.waitFor("text:newest");
  await app.clock?.runFor(6_000);
  expect(app.shows("text:newest")).toBe(true);
  expect(app.shows("text:stale")).toBe(false);
});

test("after a reconnect everything shown reads once, from the last id", async () => {
  const w = running();
  w.tasks = [task("t1", "pending", { title: "before" })];
  // The first stream says a change that no task list reads for, and ends; the second is quiet and never ends.
  w.changeStreams = [
    { body: "", parts: [{ delay: 10_000, body: changeFrame(7, { type: "question", chat: "chat-t9" }) }] },
    { body: "", open: true, parts: [{ delay: 100_000_000, body: ": ping\n\n" }] },
  ];
  const app = await openOn("tasks", w);
  await app.waitFor("text:before");
  w.tasks = [task("t1", "pending", { title: "after" })];
  await app.clock?.runFor(10_000);
  await app.waitUntil(() => w.changeIds.length >= 2);
  expect(w.changeIds.slice(0, 2)).toEqual(["", "7"]);
  await app.waitFor("text:after");
  const reads = tasksReads(app);
  await app.clock?.runFor(5_000);
  expect(tasksReads(app)).toBe(reads);
});

test("the menu bar reads when the stream says so, and every 30 seconds only while the stream is away", async () => {
  const w = running();
  w.inbox = [{ kind: "task", task: task("t1", "pending") }];
  w.changeStreams = [changesAt({ after: 40_000, event: taskChange("t2") })];
  const app = await openApp(w);
  await app.waitUntil(() => w.trays.at(-1) === "1");
  // The stream is live: the 30 second read does not happen.
  w.inbox = [...w.inbox, { kind: "task", task: task("t2", "pending") }];
  await app.clock?.runFor(39_000);
  expect(w.trays.at(-1)).toBe("1");
  // The event is what reads it.
  await app.clock?.runFor(1_000);
  await app.waitUntil(() => w.trays.at(-1) === "2");
});

test("the menu bar reads the usage again when the stream says a reading of a plan ended", async () => {
  const w = running();
  w.changeStreams = [changesAt({ after: 40_000, event: { type: "usage" } })];
  const app = await openApp(w);
  await app.waitUntil(() => w.usageReads > 0);
  await app.clock?.runFor(39_000);
  const reads = w.usageReads;
  await app.clock?.runFor(1_000);
  await app.waitUntil(() => w.usageReads === reads + 1);
});

test("a task's opened confirmation stays when its own row changes in the background", async () => {
  const w = running();
  const line = 'task "t1" has not passed its checks on the latest work; a person can confirm to merge it without them';
  w.done = () => ({ status: 409, body: { message: line } });
  w.tasks = [task("t1", "pending", { title: "first" })];
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("t1") })];
  const app = await openOn("tasks", w);
  await app.waitFor("id:done:t1");
  await app.press("id:done:t1");
  await app.waitFor(`text:${line}`);
  w.tasks = [task("t1", "pending", { title: "first, renamed" })];
  await app.clock?.runFor(10_000);
  await app.waitFor("text:first, renamed");
  expect(app.shows(`text:${line}`)).toBe(true);
  expect(app.shows("id:confirm:t1")).toBe(true);
});

test("the Inbox page is read once for a change, not again by the app that holds the inbox", async () => {
  const w = running();
  w.inbox = [{ kind: "task", task: task("t1", "pending", { title: "only" }) }];
  const burst = Array.from({ length: 40 }, () => ({ after: 0, event: taskChange("t1") }));
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("t1") }, ...burst)];
  const app = await openApp(w);
  await app.waitFor("id:row:task:t1");
  await app.waitUntil(() => w.trays.at(-1) === "1");
  const before = inboxReads(app);
  await app.clock?.runFor(10_000);
  for (let step = 0; step < 12; step += 1) await app.clock?.runFor(300);
  await app.waitUntil(() => inboxReads(app) > before);
  expect(inboxReads(app) - before).toBeLessThanOrEqual(2);
});

test("a background read of the Inbox keeps the list's scroll, the chosen item's sheet and its opened confirmation", async () => {
  const w = running();
  const first = task("t1", "pending", { title: "chosen", reason: "Waiting for acceptance", createdAt: 1, updatedAt: 1 });
  const rest = Array.from({ length: 40 }, (_, index) => task(`i${index + 1}`, "pending", { title: `other ${index + 1}`, createdAt: 2 + index, updatedAt: 2 + index }));
  w.inbox = [first, ...rest].map((entry) => ({ kind: "task", task: entry }));
  w.taskDetails.set("t1", taskDetail(first, { checks: ["bun test"], check: { passed: false, current: true, reason: "a test failed" } }));
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("i40") })];
  const app = await openApp(w);
  await app.waitFor("id:row:task:t1");
  // Only the rows near the visible part are made.
  expect(app.shows("id:row:task:i40")).toBe(false);
  await app.waitFor("id:done:t1");
  await app.press("id:done:t1");
  await app.waitFor("id:risk-done:t1");
  await app.scroll("id:list-scroll", 10_000);
  await app.waitUntil(() => app.layout("id:row:task:i40")?.clipped === false);
  const at = app.layout("id:row:task:i40")?.y;
  w.inbox = [first, ...rest.map((entry) => (entry.id === "i40" ? task("i40", "pending", { title: "other 40 renamed", createdAt: 41, updatedAt: 41 }) : entry))].map((entry) => ({ kind: "task", task: entry }));
  await app.clock?.runFor(10_000);
  await app.waitFor("text:other 40 renamed");
  expect(app.shows("id:risk-done:t1")).toBe(true);
  expect(app.layout("id:row:task:i40")?.y).toBe(at);
  expect(app.layout("id:row:task:i40")?.clipped).toBe(false);
});

test("an older read of the Inbox does not bring back what a person's own action took out, in the count and the menu bar", async () => {
  const w = running();
  const one = task("t1", "pending", { title: "goes", reason: "Waiting for acceptance" });
  const two = task("t2", "pending", { title: "stays", reason: "Waiting for acceptance" });
  const both = [{ kind: "task", task: one }, { kind: "task", task: two }];
  w.inbox = both;
  let late = false;
  w.inboxResponse = () => {
    // The read a change asked for answers late with what was true when it began.
    if (!late) return { body: { items: both } };
    late = false;
    return { body: "", parts: [{ delay: 5_000, body: JSON.stringify({ items: both }) }] };
  };
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("t2") })];
  const app = await openApp(w);
  await app.waitFor("id:row:task:t1");
  await app.waitUntil(() => w.trays.at(-1) === "2");
  late = true;
  await app.clock?.runFor(10_000);
  await app.press("id:more:t1");
  await app.waitFor("id:close:t1");
  await app.press("id:close:t1");
  await app.press("id:confirm-close:t1");
  await app.waitUntil(() => w.sentClose.length === 1);
  await app.waitFor("id:row:task:t1", { state: "gone" });
  await app.waitUntil(() => w.trays.at(-1) === "1");
  await app.clock?.runFor(6_000);
  expect(app.shows("id:row:task:t1")).toBe(false);
  expect(w.trays.at(-1)).toBe("1");
  expect(app.shows("id:nav:inbox >> text:1")).toBe(true);
});

test("a project's list, with its scroll position, stays while a task is added to it", async () => {
  const w = running();
  const many = Array.from({ length: 30 }, (_, index) => task(`t${index + 1}`, "pending", { title: `item ${index + 1}` }));
  w.tasks = many;
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("t31") })];
  const app = await openOn("project:p1", w);
  await app.waitFor("id:task:t1");
  // Only the rows near the visible part are made.
  expect(app.shows("id:task:t30")).toBe(false);
  await app.scroll("id:tasks-scroll", 10_000);
  await app.waitUntil(() => app.layout("id:task:t30")?.clipped === false);
  const at = app.layout("id:task:t30")?.y;
  w.tasks = [...many, task("t31", "pending", { title: "item 31" })];
  await app.clock?.runFor(10_000);
  await app.waitFor("id:task:t31");
  expect(app.layout("id:task:t30")?.y).toBe(at);
  expect(app.shows("id:group:pending >> text:31")).toBe(true);
});

test("an answer of the Inbox page that comes after the page is gone is shown nowhere", async () => {
  const w = running();
  const one = [{ kind: "task", task: task("t1", "pending") }];
  const five = Array.from({ length: 5 }, (_, index) => ({ kind: "task", task: task(`t${index + 1}`, "pending") }));
  w.inbox = one;
  let late = false;
  w.inboxResponse = () => {
    if (!late) return { body: { items: one } };
    late = false;
    return { body: "", parts: [{ delay: 5_000, body: JSON.stringify({ items: five }) }] };
  };
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("t1") }, { after: 2_000, event: taskChange("t1") })];
  const app = await openApp(w);
  await app.waitFor("id:row:task:t1");
  await app.waitUntil(() => w.trays.at(-1) === "1");
  late = true;
  await app.clock?.runFor(10_000);
  await app.press("id:nav:tasks");
  await app.waitFor("id:filter:active");
  await app.clock?.runFor(2_000);
  for (let step = 0; step < 12; step += 1) await app.clock?.runFor(500);
  expect(w.trays.at(-1)).toBe("1");
  expect(app.shows("id:nav:inbox >> text:5")).toBe(false);
});

// A read of the inbox that answers late with what was true when it began; the next ones answer at once.
function lateInbox(w: World, items: () => unknown[], when: { late: boolean }, delay = 5_000) {
  w.inboxResponse = () => {
    const body = { items: items() };
    if (!when.late) return { body };
    when.late = false;
    return { body: "", parts: [{ delay, body: JSON.stringify(body) }] };
  };
}

async function openAskedChat(app: Awaited<ReturnType<typeof openApp>>) {
  await app.press("id:nav:tasks");
  await app.waitFor("id:open:t2");
  await app.press("id:open:t2");
  await app.waitFor("id:question-card:q1");
}

for (const { read, stream, after } of [
  { read: "held", stream: true, after: 10_000 },
  // With no stream the menu bar reads every 30 seconds.
  { read: "menu bar", stream: false, after: 30_000 },
]) {
  test(`a ${read} read that finishes after an answer does not bring the question back`, async () => {
    const w = askedWorld();
    const when = { late: false };
    lateInbox(w, () => w.inbox, when);
    if (stream) w.changeStreams = [changesAt({ after, event: { type: "question", chat: "chat-t2" } })];
    const app = await openApp(w);
    await app.waitUntil(() => w.trays.at(-1) === "1");
    await openAskedChat(app);
    when.late = true;
    await app.clock?.runFor(after);
    await app.press("id:yes:q1");
    await app.waitUntil(() => w.answers.length === 1);
    await app.waitUntil(() => w.trays.at(-1) === "");
    await app.clock?.runFor(6_000);
    expect(w.trays.at(-1)).toBe("");
    expect(app.shows("id:nav:inbox >> text:1")).toBe(false);
  });
}

test("the first read that finishes after an answer does not bring the question back", async () => {
  const w = askedWorld();
  const when = { late: true };
  w.inboxResponse = () => (when.late ? { body: "", parts: [{ delay: 5_000, body: JSON.stringify({ items: w.inbox }) }] } : { body: { items: w.inbox } });
  const app = await openApp(w);
  await openAskedChat(app);
  await app.press("id:yes:q1");
  await app.waitUntil(() => w.answers.length === 1);
  await app.clock?.runFor(6_000);
  when.late = false;
  await app.clock?.runFor(1_000);
  expect(w.trays.at(-1)).not.toBe("1");
  expect(app.shows("id:nav:inbox >> text:1")).toBe(false);
});

test("a held read that finishes after the Inbox page's newer read is dropped", async () => {
  const w = running();
  const both = [{ kind: "task", task: task("t1", "pending") }, { kind: "task", task: task("t2", "pending") }];
  w.inbox = both;
  const when = { late: false };
  lateInbox(w, () => w.inbox, when);
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("t2") })];
  const app = await openApp(w);
  await app.waitUntil(() => w.trays.at(-1) === "2");
  await app.press("id:nav:tasks");
  await app.waitFor("id:filter:active");
  when.late = true;
  await app.clock?.runFor(10_000);
  // The held read is on its way with both; the inbox changes and the Inbox page reads it.
  w.inbox = [both[0]];
  await app.press("id:nav:inbox");
  await app.waitFor("id:row:task:t2", { state: "gone" });
  await app.waitUntil(() => w.trays.at(-1) === "1");
  await app.clock?.runFor(6_000);
  expect(w.trays.at(-1)).toBe("1");
  expect(app.shows("id:row:task:t2")).toBe(false);
});

test("a change between the first reads and the stream going live is read when it does", async () => {
  const w = running();
  w.inbox = [{ kind: "task", task: task("t1", "pending") }];
  w.tasks = [task("t1", "pending", { title: "before" })];
  // The stream answers only after ten seconds; nothing it says could tell of what changed before.
  w.changeStreams = [{ body: "", open: true, delay: 10_000 }];
  const app = await openApp(w);
  await app.waitUntil(() => w.trays.at(-1) === "1");
  await app.press("id:nav:tasks");
  await app.waitFor("text:before");
  w.inbox = [...w.inbox, { kind: "task", task: task("t2", "pending") }];
  w.tasks = [task("t1", "pending", { title: "after" })];
  await app.clock?.runFor(10_000);
  await app.waitFor("text:after");
  await app.waitFor("id:nav:inbox >> text:2");
  await app.waitUntil(() => w.trays.at(-1) === "2");
});

test("an open Inbox page takes what a newer read of the menu bar showed while its own read was on its way", async () => {
  const w = running();
  const one = { kind: "task", task: task("t1", "pending", { title: "first one" }) };
  const two = { kind: "task", task: task("t2", "pending", { title: "second one" }) };
  w.inbox = [one];
  const when = { late: false };
  lateInbox(w, () => w.inbox, when, 40_000);
  const app = await openApp(w);
  await app.waitFor("id:row:task:t1");
  await app.waitUntil(() => w.trays.at(-1) === "1");
  await app.press("id:nav:tasks");
  await app.waitFor("id:filter:active");
  // The page's own read begins with one item and is slow; the menu bar's read, every 30 seconds while the stream is away,
  // comes later, answers first and has two.
  when.late = true;
  await app.press("id:nav:inbox");
  w.inbox = [one, two];
  for (let step = 0; step < 100 && w.trays.at(-1) !== "2"; step += 1) await app.clock?.runFor(500);
  expect(w.trays.at(-1)).toBe("2");
  // The page's own read has not answered yet; the page shows what the app holds.
  expect(app.shows("id:row:task:t2")).toBe(true);
  await app.clock?.runFor(45_000);
  expect(app.shows("id:row:task:t2")).toBe(true);
  expect(app.shows("id:row:task:t1")).toBe(true);
});

for (const { list, page, row, made } of [
  // One row is made again; the 29 others made again would be some thousands of items.
  { list: "a project's page", page: "project:p1", row: "task", made: 250 },
  { list: "the Tasks list", page: "tasks", row: "task", made: 250 },
]) {
  test(`${list} keeps the rows of the tasks that did not change when another task changes`, async () => {
    const w = running();
    const many = Array.from({ length: 30 }, (_, index) => task(`t${index + 1}`, "pending", { title: `item ${index + 1}` }));
    w.tasks = many;
    w.changeStreams = [changesAt({ after: 10_000, event: taskChange("t7") })];
    const app = await openOn(page, w);
    await app.waitFor(`id:${row}:t1`);
    w.tasks = many.map((one) => (one.id === "t7" ? task("t7", "pending", { title: "item seven, renamed" }) : one));
    const before = app.workCounts();
    await app.clock?.runFor(10_000);
    await app.waitFor("text:item seven, renamed");
    expect(app.workCounts().mountItems - before.mountItems).toBeLessThan(made);
  });
}

test("a change of the chosen item itself leaves its sheet: the opened confirmation and the list's scroll stay", async () => {
  const w = running();
  const first = task("t1", "pending", { title: "chosen", reason: "Waiting for acceptance", createdAt: 1, updatedAt: 1 });
  const rest = Array.from({ length: 40 }, (_, index) => task(`i${index + 1}`, "pending", { title: `other ${index + 1}`, createdAt: 2 + index, updatedAt: 2 + index }));
  w.inbox = [first, ...rest].map((entry) => ({ kind: "task", task: entry }));
  w.taskDetails.set("t1", taskDetail(first, { checks: ["bun test"], check: { passed: false, current: true, reason: "a test failed" } }));
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("t1") })];
  const app = await openApp(w);
  await app.waitFor("id:row:task:t1");
  await app.waitFor("id:done:t1");
  await app.press("id:done:t1");
  await app.waitFor("id:risk-done:t1");
  await app.scroll("id:list-scroll", 10_000);
  await app.waitUntil(() => app.layout("id:row:task:i40")?.clipped === false);
  const at = app.layout("id:row:task:i40")?.y;
  // The chosen task itself changes: its title and its time.
  w.inbox = [task("t1", "pending", { title: "chosen, renamed", reason: "Waiting for acceptance", createdAt: 1, updatedAt: 1 }), ...rest].map((entry) => ({ kind: "task", task: entry }));
  await app.clock?.runFor(10_000);
  await app.waitFor("text:chosen, renamed");
  expect(app.shows("id:risk-done:t1")).toBe(true);
  expect(app.layout("id:row:task:i40")?.y).toBe(at);
});

test("a change of the chosen question's task leaves its answer field with what was typed; another question makes the sheet again", async () => {
  const w = running();
  const asked = (title: string) => task("t2", "working", { title });
  const ask = (id: string, text: string, title = "asks") => ({ kind: "question", chat: "chat-t2", question: { id, text, askedAt: 1, freeText: true }, task: asked(title) });
  w.inbox = [ask("q1", "Which one?")];
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("t2") }, { after: 5_000, event: taskChange("t2") })];
  const app = await openApp(w);
  await app.waitFor("id:answer:q1");
  await app.press("id:answer:q1");
  await app.keyboard.press("h");
  await app.keyboard.press("a");
  w.inbox = [ask("q1", "Which one?", "asks, renamed")];
  await app.clock?.runFor(10_000);
  await app.waitFor("text:asks, renamed");
  await app.keyboard.press("l");
  await app.keyboard.press("f");
  expect(app.shows("text:half")).toBe(true);
  // Another question: the sheet is its own, and the old field is gone.
  w.inbox = [ask("q2", "And this one?")];
  await app.clock?.runFor(10_000);
  await app.waitFor("id:answer:q2");
  expect(app.shows("id:answer:q1")).toBe(false);
  expect(app.shows("text:half")).toBe(false);
});

const botList = (name: string) => ({ body: { bots: [bot({ name })] } });
const slowBotList = (name: string, delay: number): StubResponse => ({ body: "", parts: [{ delay, body: JSON.stringify({ bots: [bot({ name })] }) }] });

test("the first read of the bots that ends after a later one is not shown", async () => {
  const w = running();
  let reads = 0;
  w.botsResponse = () => {
    reads += 1;
    return reads === 1 ? slowBotList("Old bot", 20_000) : botList("Newer bot");
  };
  w.changeStreams = [changesAt({ after: 5_000, event: { type: "bot", bot: "b1" } })];
  const app = await openApp(w);
  await app.waitFor("id:nav:inbox");
  await app.clock?.runFor(6_000);
  await app.waitFor("text:Newer bot");
  await app.clock?.runFor(20_000);
  expect(app.shows("text:Newer bot")).toBe(true);
  expect(app.shows("text:Old bot")).toBe(false);
});

test("a list of bots or projects of the server before, read when the server changed, is not shown", async () => {
  const w = running();
  w.files.set(SERVE, JSON.stringify({ url: LOCAL }));
  w.takes.set(REMOTE, "good");
  w.botsResponse = (origin) => (origin === LOCAL ? slowBotList("Old server bot", 20_000) : botList("Remote bot"));
  // The first read of a server is the pairing's own check; the list read after it is the slow one.
  const projectReads = new Map<string, number>();
  w.projectsResponse = (origin) =>
    origin === LOCAL && (projectReads.set(origin, (projectReads.get(origin) ?? 0) + 1), (projectReads.get(origin) ?? 0) > 1)
      ? { body: "", parts: [{ delay: 20_000, body: JSON.stringify({ projects: [{ id: "p9", name: "Old server project", chat: "chat-p9", queues: ["default"], defaultQueue: "default", doneBy: "accept" }] }) }] }
      : { body: { projects: [{ id: "p8", name: "Remote project", chat: "chat-p8", queues: ["default"], defaultQueue: "default", doneBy: "accept" }] } };
  const app = await openApp(w);
  await app.waitFor("id:nav:inbox");
  await app.press("id:nav:server");
  await app.waitFor("id:link");
  await app.type("id:link", `operad://pair?url=${encodeURIComponent(REMOTE)}&token=good`);
  await app.press("id:pair-button");
  await app.waitFor("text:Remote bot");
  await app.waitFor("text:Remote project");
  await app.clock?.runFor(25_000);
  expect(app.shows("text:Old server bot")).toBe(false);
  expect(app.shows("text:Old server project")).toBe(false);
  expect(app.shows("text:Remote bot")).toBe(true);
  expect(app.shows("text:Remote project")).toBe(true);
});

test("the login sheet follows its item: another prompt and a link that appears while it is open", async () => {
  const w = running();
  w.inbox = [{ kind: "login", prompt: "Log in to the tailnet", url: "http://login.example/a/1" }];
  w.changeStreams = [changesAt({ after: 10_000, event: { type: "login" } })];
  const app = await openApp(w);
  await app.waitFor("text:Log in to the tailnet");
  expect(app.shows("text:Open the link")).toBe(false);
  expect(box(app, "id:sheet-scroll >> text:Log in to the tailnet").y - box(app, "id:sheet-scroll").y).toBe(16);
  w.inbox = [{ kind: "login", prompt: "Log in to the tailnet again", url: "https://login.tailscale.com/a/2" }];
  await app.clock?.runFor(10_000);
  await app.waitFor("text:Open the link");
  expect(app.shows("text:Log in to the tailnet again")).toBe(true);
});

// --- The pill in rows and sheets that stay while their items are read again (261219-q4hg) ---

test("a list read again keeps the check mark of a pill on its own row, copies the id the row shows now, and the sheet's pill keeps its mark", async () => {
  const w = running();
  const waiting = (id: string, title: string, on: string) => ({ kind: "task", task: task(id, "pending", { title, reason: `waiting for ${on}` }) });
  w.inbox = [waiting("261217-r7hb", "Row A", "261217-ndk3"), waiting("261217-xpwm", "Row B", "261217-ndk3")];
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("261217-r7hb") }, { after: 5_000, event: taskChange("261217-r7hb") }, ...Array.from({ length: 40 }, () => ({ after: 400, event: taskChange("261217-r7hb") })))];
  const app = await openApp(w);
  await app.waitFor("id:row:task:261217-r7hb");
  const inA = "id:row:task:261217-r7hb >> id:copied:261217-ndk3";
  const inB = "id:row:task:261217-xpwm >> id:copied:261217-ndk3";
  // A click on A's pill, then the lists are read again within the second.
  await app.clock?.runFor(9_300);
  await app.press("id:row:task:261217-r7hb >> id:id:261217-ndk3");
  expect(app.clipboard()).toBe("261217-ndk3");
  expect(app.count(inA)).toBe(1);
  w.inbox = [waiting("261217-r7hb", "Row A changed", "261217-ndk3"), waiting("261217-xpwm", "Row B changed", "261217-ndk3")];
  await app.clock?.runFor(500);
  await app.waitFor("text:Row A changed");
  // The rows were built again, and the mark of A's pill stands on A's new pill, never on B's.
  expect(app.count(inA)).toBe(1);
  expect(app.count(inB)).toBe(0);
  await app.clock?.runFor(1_500);
  expect(app.count(inA)).toBe(0);
  // The row now says it waits for another task: its pill copies that id.
  w.inbox = [waiting("261217-r7hb", "Row A changed", "261217-ab12"), waiting("261217-xpwm", "Row B changed", "261217-ndk3")];
  await app.clock?.runFor(5_000);
  await app.waitFor("id:row:task:261217-r7hb >> id:id:261217-ab12");
  expect(app.shows("id:row:task:261217-r7hb >> id:id:261217-ndk3")).toBe(false);
  await app.press("id:row:task:261217-r7hb >> id:id:261217-ab12");
  expect(app.clipboard()).toBe("261217-ab12");
  expect(app.count("id:row:task:261217-r7hb >> id:copied:261217-ab12")).toBe(1);
  expect(app.count(inB)).toBe(0);
  await app.clock?.runFor(1_100);
  // The sheet's own pill copies the task's id, and keeps its mark through the next read.
  await app.press("id:row:task:261217-r7hb", { position: { x: 10, y: 10 } });
  await app.waitFor("id:id:261217-r7hb");
  await app.press("id:id:261217-r7hb");
  expect(app.clipboard()).toBe("261217-r7hb");
  expect(app.count("id:copied:261217-r7hb")).toBe(1);
  w.inbox = [waiting("261217-r7hb", "Row A once more", "261217-ab12"), waiting("261217-xpwm", "Row B changed", "261217-ndk3")];
  await app.waitFor("text:Row A once more");
  expect(app.count("id:copied:261217-r7hb")).toBe(1);
  await app.clock?.runFor(1_000);
  expect(app.count("id:copied:261217-r7hb")).toBe(0);
});

test("a second copy of a pill whose first mark ended keeps its mark when the list is read again within the second", async () => {
  const w = running();
  const waiting = (title: string) => ({ kind: "task", task: task("261217-r7hb", "pending", { title, reason: "waiting for 261217-ndk3" }) });
  w.inbox = [waiting("Row A")];
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("261217-r7hb") })];
  const app = await openApp(w);
  const pill = "id:row:task:261217-r7hb >> id:id:261217-ndk3";
  const marked = "id:row:task:261217-r7hb >> id:copied:261217-ndk3";
  await app.waitFor(pill);
  await app.clock?.runFor(1_000);
  await app.press(pill);
  expect(app.count(marked)).toBe(1);
  await app.clock?.runFor(1_100);
  expect(app.count(marked)).toBe(0);
  await app.clock?.runFor(7_200);
  await app.press(pill);
  expect(app.count(marked)).toBe(1);
  w.inbox = [waiting("Row A changed")];
  await app.clock?.runFor(500);
  await app.waitFor("text:Row A changed");
  expect(app.count(marked)).toBe(1);
  await app.clock?.runFor(1_000);
  expect(app.count(marked)).toBe(0);
});

test("scale: at 90 and 125 percent the pill and the id in a line grow with the scale, nothing of an id is cut, and rows keep one height", async () => {
  const heights: number[] = [];
  for (const scale of [90, 100, 125]) {
    const w = pillWorld();
    w.files.set(SETTINGS, JSON.stringify({ askedService: true, unknown: [1], scale }));
    const app = await openOn("tasks", w);
    await app.waitFor("id:col-id:261217-xpwm");
    const pill = app.layout("id:col-id:261217-xpwm");
    const column = app.layout("id:col-id:261217-xpwm >> text:261217-xpwm");
    expect(Math.abs((pill?.height ?? 0) - (20 * scale) / 100) <= 1).toBe(true);
    expect((column?.x ?? 0) + (column?.width ?? 0) <= (pill?.x ?? 0) + (pill?.width ?? 0)).toBe(true);
    heights.push(app.layout("id:open:261217-xpwm")?.height ?? 0);
    await app.press("id:col-id:261217-xpwm");
    expect(app.count("id:copied:261217-xpwm")).toBe(1);
    const marked = app.layout("id:col-id:261217-xpwm");
    expect((marked?.width ?? 999) <= (108 * scale) / 100 + 1).toBe(true);
    // the same id as the second line of an Inbox row, which keeps the height of every row there
    await app.press("id:nav:inbox");
    await app.waitFor("id:row:task:261217-xpwm");
    const row = app.layout("id:row:task:261217-xpwm");
    const line = app.layout("id:row:task:261217-xpwm >> id:row-line");
    const inLine = app.layout("id:row:task:261217-xpwm >> id:id:261217-ndk3");
    expect(Math.abs((inLine?.height ?? 0) - (18 * scale) / 100) <= 1).toBe(true);
    expect(inside(inLine, line)).toBe(true);
    expect(Math.abs(Number(app.viewStyle("id:row:task:261217-xpwm >> id:id:261217-ndk3")?.cornerRadii?.[0]) - (5 * scale) / 100) <= 0.1).toBe(true);
    const plain = running();
    const bare = task("261217-xpwm", "pending", { title: LONG_TITLE, reason: "waiting for review" });
    plain.tasks = [bare];
    plain.inbox = [{ kind: "task", task: bare }];
    plain.files.set(SETTINGS, JSON.stringify({ askedService: true, unknown: [1], scale }));
    const other = await openApp(plain);
    await other.press("id:nav:inbox");
    await other.waitFor("id:row:task:261217-xpwm");
    expect(row?.height).toBe(other.layout("id:row:task:261217-xpwm")?.height);
  }
  expect(heights.length).toBe(3);
});

for (const scale of [100, 125]) {
  for (const [language, word] of [["en", "Copied"], ["zh-Hans", "已复制"]] as const) {
    test(`${scale}% ${language}: copying a pill keeps the pill, its row and its neighbour's frames before, during and after the second, in a table row, a line of text and the opened task's bar`, async () => {
      const w = scrolledWorld();
      w.files.set(SETTINGS, JSON.stringify({ askedService: true, unknown: [1], scale, language }));
      const app = await openOn("tasks", w);
      await app.waitFor("id:col-id:261217-xpwm");
      const copied = async (pill: string, id: string, frames: () => unknown): Promise<void> => {
        const before = frames();
        await app.press(pill);
        expect(app.clipboard()).toBe(id);
        expect(app.count(`id:copied-word:${id}`)).toBe(1);
        expect(app.texts()).toContain(word);
        expect(frames()).toEqual(before);
        await app.wait(1100);
        expect(app.count(`id:copied-word:${id}`)).toBe(0);
        expect(frames()).toEqual(before);
      };
      await copied("id:col-id:261217-xpwm", "261217-xpwm", () => ({
        pill: app.layout("id:col-id:261217-xpwm"),
        row: app.layout("id:task:261217-xpwm"),
        next: app.layout("id:col-model:261217-xpwm"),
      }));
      await app.press("id:nav:inbox");
      await app.waitFor("id:row:task:261217-xpwm >> id:id:261217-ndk3");
      await copied("id:row:task:261217-xpwm >> id:id:261217-ndk3", "261217-ndk3", () => ({
        pill: app.layout("id:row:task:261217-xpwm >> id:id:261217-ndk3"),
        row: app.layout("id:row:task:261217-xpwm"),
        next: app.layout("id:row:task:261217-xpwm >> text:waiting for "),
      }));
      await app.press("id:nav:tasks");
      await app.waitFor("id:col-id:261217-xpwm");
      await app.press("id:open:261217-xpwm", { position: { x: 20, y: 10 } });
      await app.waitFor("id:toolbar-task >> id:id:261217-xpwm");
      await copied("id:toolbar-task >> id:id:261217-xpwm", "261217-xpwm", () => ({
        pill: app.layout("id:toolbar-task >> id:id:261217-xpwm"),
        row: app.layout("id:toolbar-task"),
        next: app.layout("id:toolbar-task >> id:steps:261217-xpwm"),
      }));
    });
  }
}

test("a running link's time follows the manual clock in the closed row, the opened row and the opened task, and a tick redraws only its text", async () => {
  const t0 = 1_000_000;
  const started = t0 - 30_000;
  const progress = [link("Image", "agent", "running", { startedAt: started }), link("Test", "exec", "later")];
  const links = [{ number: 1, kind: "Image", state: "open", startedAt: started }];
  const { w } = chainWorld("working", progress, links, { step: "work" });
  const app = await openApp(w, { time: t0 });
  await app.press("id:nav:tasks");
  await app.waitFor("id:task:t1");
  expect(says(app, "subline:t1", "Image · 30s")).toBe(true);
  const rowFrame = app.layout("id:task:t1");
  const rows = builds.rows;
  const list = builds.list;
  const before = app.workCounts();
  await app.clock?.runFor(500);
  expect(says(app, "subline:t1", "Image · 31s")).toBe(true);
  expect(app.layout("id:task:t1")).toEqual(rowFrame);
  expect(builds.rows).toBe(rows);
  expect(builds.list).toBe(list);
  const after = app.workCounts();
  expect(after.commits - before.commits).toBe(1);
  expect(after.ops - before.ops).toBeLessThanOrEqual(2);
  // The expanded row's running link time also follows the clock, drawing only its text.
  await app.press("id:fold:t1");
  await app.waitFor("id:link-text:t1:1");
  expect(says(app, "link-text:t1:1", "31s")).toBe(true);
  const linkRow = app.layout("id:link-row:t1:1");
  const rows2 = builds.rows;
  const list2 = builds.list;
  const rowBefore = app.workCounts();
  await app.clock?.runFor(1_000);
  expect(says(app, "link-text:t1:1", "32s")).toBe(true);
  expect(app.layout("id:link-row:t1:1")).toEqual(linkRow);
  expect(builds.rows).toBe(rows2);
  expect(builds.list).toBe(list2);
  expect(app.workCounts().commits - rowBefore.commits).toBe(1);
  // The opened task's chain line and working line follow the same clock.
  await app.press("id:open:t1");
  await app.waitFor("id:link-note");
  expect(says(app, "link-note", "32s")).toBe(true);
  const linkLine = app.layout("id:link-line");
  const chatBefore = app.workCounts();
  await app.clock?.runFor(1_000);
  expect(says(app, "link-note", "33s")).toBe(true);
  expect(app.layout("id:link-line")).toEqual(linkLine);
  expect(app.workCounts().commits - chatBefore.commits).toBe(1);
});

test("a running link whose row shows whole minutes ticks only when the minute changes; no clock runs without a running link or off the page", async () => {
  const t0 = 1_000_000;
  const progress = [link("Image", "agent", "running", { startedAt: t0 - 100_000 })];
  const { w } = chainWorld("working", progress, [], { step: "work" });
  const app = await openApp(w, { time: t0 });
  await app.press("id:nav:tasks");
  await app.waitFor("id:task:t1");
  expect(says(app, "subline:t1", "Image · 1m")).toBe(true);
  const before = app.workCounts();
  await app.clock?.runFor(1_000);
  expect(says(app, "subline:t1", "Image · 1m")).toBe(true);
  expect(app.workCounts().commits).toBe(before.commits);
  await app.clock?.runFor(19_000);
  expect(says(app, "subline:t1", "Image · 2m")).toBe(true);
  expect(app.workCounts().commits).toBe(before.commits + 1);
  // Leaving the page stops its clock; returning shows the time that passed meanwhile.
  await app.press("id:nav:settings");
  await app.waitFor("id:section:theme:item");
  const away = app.workCounts();
  await app.clock?.runFor(5_000);
  expect(app.workCounts().commits).toBe(away.commits);
  await app.press("id:nav:tasks");
  await app.waitFor("id:task:t1");
  expect(says(app, "subline:t1", "Image · 2m")).toBe(true);
  // A chain with no running link has no clock at all.
  const idle = chainWorld("pending", [link("Image", "agent", "passed", { startedAt: 0, endedAt: 1_000 }), link("Look", "person", "waiting")], [], { reason: "waiting for acceptance" });
  const calm = await openApp(idle.w, { time: 0 });
  await calm.press("id:nav:tasks");
  await calm.waitFor("id:task:t1");
  const idleBefore = calm.workCounts();
  await calm.clock?.runFor(10_000);
  expect(calm.workCounts().commits).toBe(idleBefore.commits);
});

test("done and closed rows take the present time when drawn again, after a task ends with the page open and in lists opened an hour later", async () => {
  const t0 = 1_000_000;
  const runningTask = task("t1", "working", {
    title: "Running",
    step: "work",
    progress: [{ kind: "Image", doer: "agent", state: "running", runs: 1, failures: 0, sentBack: 0, startedAt: t0 - 30_000 }],
    updatedAt: t0,
  });
  const done = task("t1", "done", { title: "Running", updatedAt: t0 + 10_000 });
  const w = running();
  w.tasks = [runningTask, task("d1", "done", { title: "Old done", updatedAt: t0 - 60_000 }), task("c1", "closed", { title: "Old closed", updatedAt: t0 - 2 * 3_600_000 })];
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("t1") })];
  const app = await openApp(w, { time: t0 });
  await app.press("id:nav:tasks");
  await app.waitFor("id:task:t1");
  w.tasks = [done, task("d1", "done", { title: "Old done", updatedAt: t0 - 60_000 }), task("c1", "closed", { title: "Old closed", updatedAt: t0 - 2 * 3_600_000 })];
  await app.clock?.runFor(10_000);
  await app.press("id:filter:done");
  await app.waitFor("id:task:t1");
  // The task ended at this moment, never before its own end.
  expect(says(app, "subline:t1", "0m ago")).toBe(true);
  await app.clock?.runFor(15 * 60_000);
  await app.press("id:filter:active");
  await app.press("id:filter:done");
  await app.waitFor("id:task:t1");
  expect(says(app, "subline:t1", "15m ago")).toBe(true);

  // A Done or Closed list opened an hour after the page did shows the present age.
  const later = running();
  later.tasks = [task("d1", "done", { title: "Old done", updatedAt: t0 - 60_000 }), task("c1", "closed", { title: "Old closed", updatedAt: t0 - 2 * 3_600_000 })];
  const opened = await openApp(later, { time: t0 });
  await opened.press("id:nav:tasks");
  await opened.waitFor("id:filter:done");
  await opened.clock?.runFor(3_600_000);
  await opened.press("id:filter:done");
  await opened.waitFor("id:task:d1");
  expect(says(opened, "subline:d1", "1h ago")).toBe(true);
  await opened.press("id:filter:closed");
  await opened.waitFor("id:task:c1");
  expect(says(opened, "subline:c1", "3h ago")).toBe(true);
});

test("an ended link's record time takes the present time when its row is drawn again", async () => {
  const t0 = 1_000_000;
  const endedAt = t0 - 60_000;
  const progress = [link("Look", "person", "passed", { startedAt: endedAt - 60_000, endedAt }), link("Page", "agent", "passed", { startedAt: endedAt - 60_000, endedAt })];
  const links = [
    { number: 1, kind: "Look", state: "passed", startedAt: endedAt - 60_000, endedAt },
    { number: 2, kind: "Page", state: "passed", startedAt: endedAt - 60_000, endedAt },
  ];
  const { w } = chainWorld("working", progress, links, { step: "work" });
  const app = await openApp(w, { time: t0 });
  await app.press("id:nav:tasks");
  await app.press("id:open:t1");
  await app.waitFor("id:link-panel:agent");
  expect(says(app, "record-when", "1m ago")).toBe(true);
  await app.clock?.runFor(10 * 60_000);
  await app.press("id:link:1");
  await app.waitFor("id:link-panel:person");
  await app.press("id:link:2");
  await app.waitFor("id:link-panel:agent");
  expect(says(app, "record-when", "11m ago")).toBe(true);
});

test("a running link's time in an Inbox row follows the manual clock", async () => {
  const t0 = 1_000_000;
  const runningTask = task("t1", "working", {
    title: "Running chain",
    step: "work",
    progress: [{ kind: "Image", doer: "agent", state: "running", runs: 1, failures: 0, sentBack: 0, startedAt: t0 - 30_000 }],
    updatedAt: t0,
  });
  const w = running();
  w.tasks = [runningTask];
  w.inbox = [{ kind: "task", task: runningTask }];
  const app = await openApp(w, { time: t0 });
  await app.waitFor("id:row:task:t1");
  expect(app.shows("id:row:task:t1 >> text:Image · 30s")).toBe(true);
  await app.clock?.runFor(500);
  expect(app.shows("id:row:task:t1 >> text:Image · 31s")).toBe(true);
});

test("a running link's time in a project's list row follows the manual clock", async () => {
  const t0 = 1_000_000;
  const runningTask = task("t1", "working", {
    title: "Running chain",
    step: "work",
    progress: [{ kind: "Image", doer: "agent", state: "running", runs: 1, failures: 0, sentBack: 0, startedAt: t0 - 30_000 }],
    updatedAt: t0,
  });
  const w = running();
  w.tasks = [runningTask];
  const app = await openApp(w, { time: t0 });
  await app.press("id:nav:project:p1");
  await app.waitFor("id:task:t1");
  expect(app.shows("id:task:t1 >> text:Image · 30s")).toBe(true);
  await app.clock?.runFor(500);
  expect(app.shows("id:task:t1 >> text:Image · 31s")).toBe(true);
});

test("After it: the check mark of an id in the line belongs to the task whose view shows it, not to the next task's view of the same id", async () => {
  const w = running();
  const t1 = task("t1", "pending", { title: "Native module", reason: "Waiting for acceptance" });
  const t2 = task("t2", "pending", { title: "Desktop shell", reason: "Waiting for acceptance" });
  const dep = task("261217-xpwm", "queued", { reason: "waiting for tasks: t1, t2" });
  w.inbox = [
    { kind: "task", task: t1 },
    { kind: "task", task: t2 },
  ];
  w.tasks = [t1, t2, dep];
  for (const t of [t1, t2]) {
    w.taskDetails.set(t.id, taskDetail(t));
  }
  const app = await openApp(w);
  await app.waitFor("id:row:task:t1");
  await app.press("id:row:task:t1");
  await app.waitFor("id:meta-after >> id:id:261217-xpwm");
  await app.press("id:meta-after >> id:id:261217-xpwm");
  expect(app.count("id:meta-after >> id:copied:261217-xpwm")).toBe(1);
  await app.press("id:row:task:t2");
  await app.waitFor("id:meta-after >> id:id:261217-xpwm");
  expect(app.count("id:copied:261217-xpwm")).toBe(0);
});

test("scale: a chain's row, its links and its opened page hold what they draw, and rows keep one height, at 90, 100 and 125 percent", async () => {
  for (const scale of [90, 100, 125]) {
    const times = (size: number) => (size * scale) / 100;
    const progress = [
      link("Image", "agent", "passed", { startedAt: 0, endedAt: 112_000 }),
      link("Look", "person", "passed"),
      link("Page", "agent", "passed", { startedAt: 0, endedAt: 60_000, sentBack: 2, runs: 3 }),
      link("Test", "exec", "running", { startedAt: 112_000 }),
      link("Review", "agent", "later"),
    ];
    const links = [
      { number: 1, kind: "Image", state: "passed", startedAt: 0, endedAt: 112_000, commit: "0123456789" },
      { number: 2, kind: "Look", state: "passed", startedAt: 0, endedAt: 112_000, commit: "0123456789" },
      { number: 4, kind: "Test", state: "open", startedAt: 112_000 },
    ];
    const { w, t1 } = chainWorld("working", progress, links, { step: "check" });
    const other = task("t2", "working", { title: "Two links", step: "work", progress: progress.slice(3) });
    const plain = task("t3", "working", { title: "No chain", step: "work" });
    w.tasks = [t1, other, plain];
    w.files.set(SETTINGS, JSON.stringify({ askedService: true, unknown: [1], scale, fonts: { code: { family: "system-ui", weight: 600 } } }));
    w.chainReads.set("t1/links/4/output", () => ({ body: { number: 4, kind: "Test", state: "open", output: "line 1\nline 2" } }));
    const app = await openApp(w, { time: 200_000 });
    const whole = (id: string) => {
      const box = app.layout(`id:${id}`);
      expect([id, scale, box === null, box?.clipped]).toEqual([id, scale, false, false]);
      return box;
    };
    await app.press("id:nav:tasks");
    await app.waitFor("id:fold:t1");
    // Folded, a chain's row is as high as any other, to the pixel it is drawn on; its bar stays in its column, before the id.
    // A group's last row ends exactly on its list's edge, where a sum of fractions (at 90%) can read as cut by less than a
    // thousandth of a point: the row is checked by what is in it, not by its own `clipped`.
    const rows = ["t1", "t2", "t3"].map((id) => app.layout(`id:task:${id}`));
    for (const row of rows) expect(near(row?.height ?? 0, rows[2]?.height ?? 0)).toBe(true);
    for (const part of ["title:t3", "steps:t3"]) whole(part);
    for (const id of ["t1", "t2"]) {
      for (const part of [`title:${id}`, `subline:${id}`, `steps:${id}`]) expect(inside(whole(part), whole(`open:${id}`))).toBe(true);
      expect(inside(whole(`fold:${id}`), whole(`open:${id}`))).toBe(true);
      const bar = whole(`steps:${id}`);
      expect(near(bar?.width ?? 0, Math.min(times(100), 104))).toBe(true);
      expect((bar?.x ?? 0) + (bar?.width ?? 0)).toBeLessThan(whole(`col-id:${id}`)?.x ?? 0);
    }
    // Opened, its links are rows of one height, under the title, with their words whole.
    await app.press("id:fold:t1");
    await app.waitFor("id:links:t1");
    const title = whole("title:t1");
    const steps = [1, 2, 3, 4, 5].map((at) => whole(`link-row:t1:${at}`));
    for (const row of steps) {
      expect(near(row?.height ?? 0, times(30))).toBe(true);
      expect(near(row?.height ?? 0, steps[0]?.height ?? 0)).toBe(true);
      expect(row?.x).toBe(title?.x);
    }
    expect(app.spanStyle("id:link-text:t1:3 >> text:sent back 2 times").fontSize).toBe(app.spanStyle("id:subline:t1 >> text:Test").fontSize);
    for (const at of [1, 2, 3, 4, 5]) {
      const row = whole(`link-row:t1:${at}`);
      expect(inside(whole(`link-kind:t1:${at}`), row)).toBe(true);
      expect(inside(app.layout(`id:link-text:t1:${at}`), row)).toBe(true);
    }
    // The opened chain: its pills, the line under them, and the log.
    await app.press("id:open:t1");
    await app.waitUntil(() => says(app, "link-log", "line 2"));
    const well = whole("links");
    const pills = ["link:1", "link:2", "link:4", "link-later:Review"].map((id) => ({ id, box: whole(id) }));
    for (const { id, box } of pills) {
      expect(near(box?.height ?? 0, times(28))).toBe(true);
      expect(inside(box, well)).toBe(true);
      const word = id === "link:1" ? "Image" : id === "link:2" ? "Look" : id === "link:4" ? "Test" : "Review";
      expect(inside(app.layout(`id:${id} >> text:${word}`), box)).toBe(true);
    }
    for (const id of ["link-id", "link-command", "link-note"]) expect(inside(whole(id), whole("link-line"))).toBe(true);
    expect(inside(whole("link-log"), whole("link-output"))).toBe(true);
    // The id, the commands and the log are in the Code font, in the weight chosen for it.
    expect(app.spanStyle("id:link-id >> text:t1-4").fontWeight).toBe(600);
    expect(app.spanStyle("id:link-command >> text:bun test").fontWeight).toBe(600);
    expect(app.spanStyle("id:link-log >> text:line 2").fontWeight).toBe(600);
    // A link with nothing but its record.
    await app.press("id:link:2");
    await app.waitFor("id:link-record");
    for (const id of ["record-state", "record-commit", "record-when"]) expect(inside(whole(id), whole("link-record"))).toBe(true);
  }
});

test("scale: what a chain asks approval of lies whole in the Inbox and in the opened link, at 90, 100 and 125 percent", async () => {
  for (const scale of [90, 100, 125]) {
    const progress = [link("Image", "agent", "passed"), link("Look", "person", "waiting")];
    const asks = { commit: "c1", result: "Two drafts.", files: ["one.txt", "two.txt"] };
    const { w, t1 } = chainWorld("pending", progress, [{ number: 2, kind: "Look", state: "open", startedAt: 0, asks }], { reason: "waiting for acceptance" });
    w.inbox = [{ kind: "task", task: t1 }];
    w.files.set(SETTINGS, JSON.stringify({ askedService: true, unknown: [1], scale }));
    const app = await openApp(w, { time: 100_000 });
    const holds = async () => {
      await app.waitFor("id:file:two.txt");
      const [box, files, one, two] = ["approval", "link-files", "file:one.txt", "file:two.txt"].map((id) => app.layout(`id:${id}`));
      for (const part of [box, files, one, two]) expect([scale, part?.clipped]).toEqual([scale, false]);
      expect(inside(files ?? null, box ?? null)).toBe(true);
      for (const name of [one, two]) expect(inside(name ?? null, files ?? null)).toBe(true);
      // The names are lines of one height, the scaled gap between them.
      expect(near(one?.height ?? 0, two?.height ?? 0)).toBe(true);
      expect(near((two?.y ?? 0) - (one?.y ?? 0) - (one?.height ?? 0), (10 * scale) / 100)).toBe(true);
    };
    await holds();
    await app.press("id:nav:tasks");
    await app.press("id:open:t1");
    await app.waitFor("id:link-panel:person");
    await holds();
  }
});

for (const scale of [100, 125]) {
  test(`${scale}%: Done with 450 tasks makes only the rows near the visible part, and its last row is reached by the scroll`, async () => {
    const w = running();
    w.files.set(SETTINGS, JSON.stringify({ askedService: true, scale }));
    w.tasks = Array.from({ length: 450 }, (_, index) => task(`t${String(index).padStart(3, "0")}`, "done", { title: `done item ${index}` }));
    const app = await openOn("tasks", w);
    await app.press("id:filter:done");
    await app.waitFor("id:task:t000");
    expect(app.count("id:task:t000") + app.texts().filter((line) => /^done item \d+$/.test(line)).length).toBeLessThan(45);
    expect(app.shows("id:task:t449")).toBe(false);
    await app.scroll("id:tasks-scroll", 100_000);
    await app.waitFor("id:task:t449");
    expect(app.texts().filter((line) => /^done item \d+$/.test(line)).length).toBeLessThan(45);
  });
}

for (const scale of [100, 125]) {
  test(`${scale}%: a chain far down the Tasks list opens and closes without a jump, takes the room of its links, and is still open after it was scrolled away`, async () => {
    const times = (size: number) => (size * scale) / 100;
    const w = running();
    w.files.set(SETTINGS, JSON.stringify({ askedService: true, scale }));
    const progress = [link("Image", "agent", "passed"), link("Look", "person", "passed"), link("Page", "agent", "passed"), link("Test", "exec", "passed"), link("Review", "agent", "passed")];
    const name = (index: number) => `t${String(index).padStart(3, "0")}`;
    w.tasks = Array.from({ length: 300 }, (_, index) => task(name(index), "done", { title: `done item ${index}`, updatedAt: 1_000_000 - index, ...(index === 150 ? { progress } : {}) }));
    const app = await openOn("tasks", w);
    await app.press("id:filter:done");
    await app.waitFor("id:task:t000");
    for (let turns = 0; turns < 60 && !app.shows("id:task:t150"); turns += 1) await app.scroll("id:tasks-scroll", 300);
    await app.waitFor("id:fold:t150");
    const y = (index: number) => app.layout(`id:task:${name(index)}`)?.y ?? -1;
    const bring = async () => {
      // The chain's row stands 200 under the top of the page, with rows on both sides of it.
      await app.scroll("id:tasks-scroll", y(150) - 200);
      await app.waitUntil(() => near(y(150), 200));
    };
    await bring();
    const before = [149, 150, 151].map(y);
    await app.press("id:fold:t150");
    await app.waitFor("id:links:t150");
    const links = app.layout("id:links:t150");
    expect(near(links?.height ?? 0, times(5 * 30 + 6))).toBe(true);
    // The rows above and the chain's own stay; the one under it makes room for the links, and no more.
    expect([149, 150].map(y)).toEqual(before.slice(0, 2));
    expect(near(y(151) - (before[2] ?? 0), links?.height ?? 0)).toBe(true);
    expect(inside(links, app.layout("id:task:t150"))).toBe(true);
    // Out of sight its row is not made; on the way back it is open, and the rows around it lie where they lay.
    const open = [149, 150, 151].map(y);
    await app.scroll("id:tasks-scroll", 4000);
    await app.waitUntil(() => !app.shows("id:task:t150"));
    await app.scroll("id:tasks-scroll", -4000);
    await app.waitFor("id:links:t150");
    [149, 150, 151].forEach((index, at) => expect(near(y(index), open[at] ?? 0)).toBe(true));
    await app.press("id:fold:t150");
    await app.waitFor("id:links:t150", { state: "gone" });
    [149, 150, 151].forEach((index, at) => expect(near(y(index), before[at] ?? 0)).toBe(true));
  });
}

// A link in a message to a page of the app (261223-zyde).
test("a press on a link in a message opens the page with the way back; a link to a page that is not there is its words", async () => {
  const w = running();
  const own = task("261223-aaaa", "working", { title: "Own task", step: "work", updatedAt: 2 });
  const text = [
    "[your agents](operad://open/settings/agents)",
    "[that project](operad://open/projects/p1)",
    "[what waits](operad://open/inbox)",
    "[ask it](operad://open/bots/b1)",
    "[Gone](operad://open/projects/none), [Odd](operad://open/settings/odd) and [Send](operad://send?text=hi)",
  ].join("\n\n");
  w.tasks = [own];
  w.chats.set("chat-261223-aaaa", chat({ id: "chat-261223-aaaa", kind: "task", owner: own.id, agent: "pi", task: own, messages: [message("m1", text, { time: 1_000_000 })], lastEventId: "2" }));
  const app = await openApp(w, {
    time: 2_000_000,
    network: { [`GET ${LOCAL}/v1/settings/agents`]: () => ({ body: { agents: [{ name: "claude", sessions: 1, state: "logged-in" }] } }) },
  });
  await app.waitFor("id:nav:tasks");
  await app.press("id:nav:tasks");
  await app.waitFor(`id:open:${own.id}`);
  await app.press(`id:open:${own.id}`);
  await app.waitFor("text:Gone, Odd and Send");
  // Those that open nothing are words, drawn as the words beside them; the others are drawn as links.
  const drawn = (words: string): string => JSON.stringify(app.spanStyle(`text:${words}`));
  expect(drawn("Gone")).toBe(drawn("and"));
  expect(drawn("Send")).toBe(drawn("and"));
  expect(drawn("your agents")).not.toBe(drawn("and"));

  await app.press("text:your agents");
  await app.waitFor("id:settings-bar");
  await app.waitFor("id:section:agents");
  expect(app.shows(`id:back >> text:Own task`)).toBe(true);
  await app.press("id:back");

  await app.waitFor("text:that project");
  await app.press("text:that project");
  await app.waitFor("id:tasks-scroll");
  expect(app.shows(`id:back >> text:Own task`)).toBe(true);
  // A task opened from that page comes back to it, and the way to the chat is still there.
  await app.press(`id:open:${own.id}`);
  await app.waitFor("id:back >> text:Alpha");
  await app.press("id:back");
  await app.waitFor("id:tasks-scroll");
  expect(app.shows(`id:back >> text:Own task`)).toBe(true);
  await app.press("id:back");

  await app.waitFor("text:what waits");
  await app.press("text:what waits");
  await app.waitFor("id:back");
  await app.press("id:back");
  await app.waitFor("text:that project");
  await app.waitFor("text:ask it");
  await app.press("text:ask it");
  await app.waitFor("id:bot-chat:b1");
  expect(app.shows("id:back >> text:Own task")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("text:that project");
  // The sidebar's own way to a page has no way back, also from the page a link opened.
  await app.press("text:your agents");
  await app.waitFor("id:back");
  await app.press("id:nav:settings");
  await app.waitFor("id:settings-bar");
  expect(app.shows("id:back")).toBe(false);
});

// A link to a section of Settings that depends on the server (261223-zyde).
async function openLinkToAgents(agents: () => StubResponse, width?: number) {
  const w = running();
  const own = task("261223-aaaa", "working", { title: "Own task", step: "work", updatedAt: 2 });
  w.tasks = [own];
  w.chats.set("chat-261223-aaaa", chat({ id: "chat-261223-aaaa", kind: "task", owner: own.id, agent: "pi", task: own, messages: [message("m1", "[your agents](operad://open/settings/agents)\n\nand then", { time: 1_000_000 })], lastEventId: "2" }));
  const app = await openApp(w, { time: 2_000_000, ...(width === undefined ? {} : { width }), network: { [`GET ${LOCAL}/v1/settings/agents`]: agents } });
  await app.waitFor("id:nav:tasks");
  await app.press("id:nav:tasks");
  await app.waitFor(`id:open:${own.id}`);
  await app.press(`id:open:${own.id}`);
  await app.waitFor("text:your agents");
  return app;
}

const TOLD = { agents: [{ name: "claude", sessions: 1, state: "logged-in" }] };

test("a link to a section the app has not asked the server about is a link; Settings waits for the answer and shows the section, never Theme", async () => {
  const app = await openLinkToAgents(() => ({ delay: 3_000, body: TOLD }));
  await app.press("text:your agents");
  await app.waitFor("id:settings-bar");
  expect(app.shows("id:section:agents")).toBe(false);
  expect(app.shows("id:section:theme")).toBe(false);
  expect(app.shows("id:section:agents:item")).toBe(false);
  await app.clock?.runFor(3_000);
  await app.waitFor("id:section:agents");
  expect(app.shows("id:section:agents:item")).toBe(true);
});

test("a section that turns out to be absent leaves the list of Settings as without a link, and from then on its link is words", async () => {
  const app = await openLinkToAgents(() => ({ body: { agents: [{ name: "claude", sessions: 1 }] } }), 800);
  const drawn = (words: string): string => JSON.stringify(app.spanStyle(`text:${words}`));
  expect(drawn("your agents")).not.toBe(drawn("and then"));
  await app.press("text:your agents");
  // The narrow window: the list, and no section open.
  await app.waitFor("id:settings-list");
  expect(app.shows("id:section:agents:item")).toBe(false);
  expect(app.shows("id:section:theme")).toBe(false);
  await app.press("id:back");
  await app.waitFor("text:your agents");
  expect(drawn("your agents")).toBe(drawn("and then"));
});

test("in a narrow window one press on Back leads from a linked section to the chat, and the list of sections is within reach", async () => {
  const app = await openLinkToAgents(() => ({ body: TOLD }), 800);
  await app.press("text:your agents");
  await app.waitFor("id:section:agents");
  await app.press("id:settings-sections");
  await app.waitFor("id:settings-list");
  await app.press("id:section:agents:item");
  await app.waitFor("id:section:agents");
  await app.press("id:back");
  await app.waitFor("text:your agents");
  expect(app.shows("id:settings-bar")).toBe(false);
});

// A task's id in a chat's text is a chip of the task the app holds (261219-7tv3).
{
  const A = "261219-aaaa";
  const B = "261219-bbbb";
  const D = "261219-dddd";
  const opened = (id: string, text: string, state: TaskState = "working") => {
    const own = task(id, state, { title: `Task ${id}`, step: "work", updatedAt: 2 });
    return {
      own,
      chat: chat({
        id: `chat-${id}`,
        kind: "task",
        owner: id,
        agent: "pi",
        task: own,
        messages: [message("m1", text, { time: 1_000_000 })],
        lastEventId: "2",
      }),
    };
  };

  test("a chip in an opened chat shows a task the lists held, follows it when the server says it changed, and opens it with the way back", async () => {
    const w = running();
    const first = opened(A, `After ${B} and ${D}.`);
    const second = opened(B, "Nothing here.");
    const ended = task(D, "done", { updatedAt: 2 });
    w.tasks = [first.own, second.own, ended];
    w.chats.set(`chat-${A}`, first.chat);
    w.chats.set(`chat-${B}`, second.chat);
    w.changeStreams = [changesAt({ after: 10_000, event: taskChange(B) })];
    const app = await openOn("tasks", w);
    await app.waitFor(`id:open:${A}`);
    await app.press(`id:open:${A}`);
    await app.waitFor(`id:chip:${B}`);
    expect(app.count(`id:chip:${B} >> id:bar:now`)).toBe(1);
    // An ended task is held after the one read of the ended tasks.
    await app.waitFor(`id:chip:${D}`);
    // The server says B changed: the chip shows it, with no press and no page open but the chat.
    w.tasks = [first.own, task(B, "done", { title: `Task ${B}`, updatedAt: 3 }), ended];
    await app.clock?.runFor(10_000);
    await app.waitUntil(() => app.count(`id:chip:${B} >> id:bar:done`) === 4);
    expect(app.accessibility(`id:chip:${B}`)?.children[0]?.label).toBe(`${B}, Done`);
    // A click opens the task, and the way back is this task.
    await app.press(`id:chip-id:${B}`);
    await app.waitFor(`id:back`);
    expect(app.shows(`id:back >> text:Task ${A}`)).toBe(true);
    await app.press("id:back");
    await app.waitFor(`id:chip:${B}`);
  });

  test("a chip keeps the server's steps when the task is read again, and follows a change of the steps alone", async () => {
    const w = running();
    const first = opened(A, `After ${B}.`);
    const bot = (state: TaskState, steps: TaskBarStep[], updatedAt: number) => task(B, state, { title: `Task ${B}`, steps, updatedAt });
    const detail = (summary: ReturnType<typeof bot>) => taskDetail(summary);
    w.tasks = [first.own, bot("queued", ["work"], 2)];
    w.chats.set(`chat-${A}`, first.chat);
    w.changeStreams = [changesAt({ after: 10_000, event: taskChange(B) }, { after: 10_000, event: taskChange(B) })];
    const app = await openOn("tasks", w);
    await app.waitFor(`id:open:${A}`);
    await app.press(`id:open:${A}`);
    await app.waitFor(`id:chip:${B}`);
    const bars = (bar: string): number => app.count(`id:chip:${B} >> id:bar:${bar}`);
    expect(bars("todo")).toBe(1);
    w.taskDetails.set(B, detail(bot("done", ["work"], 3)));
    await app.clock?.runFor(10_000);
    await app.waitUntil(() => bars("done") > 0);
    expect(bars("done")).toBe(1);
    // Nothing but the steps differs, as when the project's settings changed.
    w.taskDetails.set(B, detail(bot("done", ["work", "merge"], 3)));
    await app.clock?.runFor(10_000);
    await app.waitUntil(() => bars("done") === 2);
  });

  test("a chip keeps the new steps of a detail that also brings a check result, at the same time of change", async () => {
    const w = running();
    const first = opened(A, `After ${B}.`);
    const waiting = task(B, "pending", { title: `Task ${B}`, steps: ["work"], updatedAt: 2 });
    w.tasks = [first.own, waiting];
    w.chats.set(`chat-${A}`, first.chat);
    w.changeStreams = [changesAt({ after: 10_000, event: taskChange(B) })];
    const app = await openOn("tasks", w);
    await app.waitFor(`id:open:${A}`);
    await app.press(`id:open:${A}`);
    await app.waitFor(`id:chip:${B}`);
    const bars = (bar: string): number => app.count(`id:chip:${B} >> id:bar:${bar}`);
    expect(bars("done")).toBe(1);
    w.taskDetails.set(B, taskDetail(waiting, { steps: ["work", "check"], check: { passed: false, current: true } }));
    await app.clock?.runFor(10_000);
    await app.waitUntil(() => bars("bad") === 1);
    expect(bars("done")).toBe(1);
  });

  test("a chip shows the broken bar of a task whose check failed, as the lists do", async () => {
    const w = running();
    const first = opened(A, `After ${B}.`);
    const waiting = task(B, "pending", { title: `Task ${B}`, updatedAt: 2 });
    w.tasks = [first.own, waiting];
    w.chats.set(`chat-${A}`, first.chat);
    w.taskDetails.set(B, taskDetail(waiting, { check: { passed: false, current: true } }));
    const app = await openOn("tasks", w);
    await app.waitFor(`id:open:${A}`);
    await app.press(`id:open:${A}`);
    await app.waitFor(`id:chip:${B}`);
    await app.waitUntil(() => app.count(`id:chip:${B} >> id:bar:bad`) === 1);
    expect(app.count(`id:chip:${B} >> id:bar:todo`)).toBe(1);
  });

  test("a task that changes before its id is written in a streaming reply is a chip with the new state when the id comes", async () => {
    const w = running();
    const first = opened(A, "Nothing here yet.");
    w.tasks = [first.own, task(B, "working", { title: `Task ${B}`, step: "work", updatedAt: 2 })];
    w.chats.set(`chat-${A}`, first.chat);
    // The reply that writes the id comes after the change.
    const reply = message("m2", `Waiting for ${B}.`, { time: 2_000_000 });
    w.chatStreams.set(`chat-${A}`, { body: "", open: true, parts: [{ delay: 20_000, body: `id: 3\ndata: ${JSON.stringify({ type: "message", message: reply })}\n\n` }] });
    w.changeStreams = [changesAt({ after: 10_000, event: taskChange(B) })];
    const app = await openOn("tasks", w);
    await app.waitFor(`id:open:${A}`);
    await app.press(`id:open:${A}`);
    await app.waitFor("id:message:m1");
    expect(app.count(`id:chip:${B}`)).toBe(0);
    w.tasks = [first.own, task(B, "done", { title: `Task ${B}`, updatedAt: 3 })];
    await app.clock?.runFor(10_000);
    await app.clock?.runFor(10_000);
    await app.waitFor(`id:chip:${B}`);
    await app.waitUntil(() => app.count(`id:chip:${B} >> id:bar:done`) === 4);
  });

  test("an ended task's id is a chip after one read of the ended tasks for the app: not one per id, not one per chat, and an id still unknown stays text", async () => {
    const w = running();
    const Z = "261219-zzzz";
    const first = opened(A, `Earlier ${D}, and ${Z}.`);
    const second = opened(B, `Also ${D}, and ${Z}.`);
    w.tasks = [first.own, second.own, task(D, "done", { updatedAt: 2 })];
    w.chats.set(`chat-${A}`, first.chat);
    w.chats.set(`chat-${B}`, second.chat);
    const app = await openOn("tasks", w);
    await app.waitFor(`id:open:${A}`);
    await app.press(`id:open:${A}`);
    // The text is drawn first; the chip takes its place when the list has come.
    await app.waitFor("id:message:m1");
    await app.waitFor(`id:chip:${D}`);
    expect(app.accessibility(`id:chip:${D}`)?.children[0]?.label).toBe(`${D}, Done`);
    expect(app.count(`id:chip:${Z}`)).toBe(0);
    expect(app.texts().some((line) => line.includes(Z))).toBe(true);
    expect(tasksReads(app, "state=done")).toBe(1);
    // Another chat with the same ids: no read.
    await app.press("id:back");
    await app.waitFor(`id:open:${B}`);
    await app.press(`id:open:${B}`);
    await app.waitFor(`id:chip:${D}`);
    expect(tasksReads(app, "state=done")).toBe(1);
  });

  test("after a reconnect an open chat asks for the ended tasks once more for an id still unknown", async () => {
    const w = running();
    const Z = "261219-zzzz";
    const first = opened(A, `Earlier ${D}, and ${Z}.`);
    w.tasks = [first.own, task(D, "done", { updatedAt: 2 })];
    w.chats.set(`chat-${A}`, first.chat);
    w.changeStreams = [
      { body: "", parts: [{ delay: 10_000, body: changeFrame(1, { type: "question", chat: "chat-x" }) }] },
      { body: "", open: true, parts: [{ delay: 100_000_000, body: ": ping\n\n" }] },
    ];
    const app = await openOn("tasks", w);
    await app.waitFor(`id:open:${A}`);
    await app.press(`id:open:${A}`);
    await app.waitFor("id:message:m1");
    await app.waitFor(`id:chip:${D}`);
    expect(tasksReads(app, "state=done")).toBe(1);
    expect(app.count(`id:chip:${Z}`)).toBe(0);
    // The text does not change: the reconnection makes it ask once more, and the new answer makes Z a chip.
    w.tasks = [first.own, task(D, "done", { updatedAt: 2 }), task(Z, "done", { updatedAt: 2 })];
    await app.clock?.runFor(10_000);
    await app.waitUntil(() => tasksReads(app, "state=done") === 2);
    await app.waitFor(`id:chip:${Z}`);
    expect(tasksReads(app, "state=done")).toBe(2);
  });

  test("only an id that could become a chip starts the read of the ended tasks", async () => {
    const w = running();
    const Z = "261219-zzzz";
    const first = opened(
      A,
      `work/${Z}, ${Z}-M24, ${Z}.ts, \`work/${Z}\`, \`${Z}-M24\`, [link ${Z}](https://example.com)\n\n\`\`\`\n${Z}\n\`\`\``,
    );
    w.tasks = [first.own];
    w.chats.set(`chat-${A}`, first.chat);
    const app = await openOn("tasks", w);
    await app.waitFor(`id:open:${A}`);
    await app.press(`id:open:${A}`);
    await app.waitFor("id:message:m1");
    await app.wait(100);
    expect(tasksReads(app, "state=done")).toBe(0);
  });

  test("an id in a finding's summary or fix under the header, and an id in the result an approval asks about, are chips", async () => {
    const w = running();
    const own = task("t1", "pending", { title: "Reviewed task", reason: "Waiting for acceptance" });
    w.tasks = [own, task(B, "working", { title: `Task ${B}`, step: "work", updatedAt: 2 })];
    w.taskDetails.set("t1", taskDetail(own, { review: { id: "t-rev", state: "done", commit: "abc123", findings: [{ severity: "major", file: "a.ts", line: 4, summary: `Breaks ${B}`, fix: "Wait." }] } }));
    w.chats.set("chat-t1", chat({ id: "chat-t1", kind: "task", owner: "t1", task: own, lastEventId: "1", messages: [message("m1", "Go", { from: "person" })] }));
    const app = await openOn("tasks", w);
    await app.press("id:open:t1");
    await app.waitFor("id:finding:0");
    await app.waitFor(`id:chip:${B}`);
    expect(app.shows("id:finding:0 >> text:desktop/app")).toBe(false);
  });

  test("an id in a finding of a review link's panel is a chip", async () => {
    const findings = [{ severity: "major" as const, file: "src/a.ts", line: 3, summary: `Breaks ${B}`, fix: "Wrap in Scroll." }];
    const progress = [link("Page", "agent", "passed"), link("Review", "agent", "failed", { runs: 3, failures: 3 })];
    const links = [
      { number: 1, kind: "Page", state: "passed", startedAt: 0, endedAt: 60_000 },
      { number: 2, kind: "Review", state: "failed", startedAt: 60_000, endedAt: 80_000, reviewTaskId: "t1-2", commit: "c1", findings },
    ];
    const { w, t1 } = chainWorld("pending", progress, links, { reason: "the review has findings" });
    w.tasks = [t1, task(B, "working", { title: `Task ${B}`, step: "work", updatedAt: 2 })];
    const app = await openApp(w, { time: 100_000 });
    await app.press("id:nav:tasks");
    await app.press("id:open:t1");
    await app.waitFor("id:links");
    await app.press("id:link:2");
    await app.waitFor("id:link-panel:review");
    await app.waitFor(`id:chip:${B}`);
  });

  test("an id in the result of an approval's panel is a chip", async () => {
    const progress = [link("Image", "agent", "passed"), link("Look", "person", "waiting")];
    const asks = { result: `Drawn after ${B}.`, commit: "c1", files: ["notes.txt"] };
    const links = [
      { number: 1, kind: "Image", state: "passed", startedAt: 0, endedAt: 60_000, commit: "c1" },
      { number: 2, kind: "Look", state: "open", startedAt: 60_000, asks },
    ];
    const { w, t1 } = chainWorld("pending", progress, links, { reason: "waiting for acceptance" });
    w.tasks = [t1, task(B, "working", { title: `Task ${B}`, step: "work", updatedAt: 2 })];
    const app = await openApp(w, { time: 100_000 });
    await app.press("id:nav:tasks");
    await app.press("id:open:t1");
    await app.waitFor("id:link-panel:person");
    await app.waitFor(`id:chip:${B}`);
    expect(app.count(`id:chip:${B} >> id:bar:now`)).toBe(1);
  });
}

// --- The settings page: the Worker nodes section (261220-h85e) ---------------

test("Worker nodes lists each node online or when it was last seen, and Remove takes it away", async () => {
  const w = themed(undefined);
  w.workerNodes = [
    { name: "linux", fingerprint: "SHA256:a", joinedAt: 1, online: true, ready: true, version: "a".repeat(40), lastSeenAt: Date.now() },
    { name: "mini", fingerprint: "SHA256:b", joinedAt: 1, online: false, ready: false, lastSeenAt: Date.now() - 5 * 60_000 },
  ];
  const app = await openOn("settings", w);
  await app.waitFor("id:section:nodes:item");
  expect(app.shows("id:section:nodes:item >> text:Worker nodes")).toBe(true);
  await app.press("id:section:nodes:item");
  await app.waitFor("id:node:linux");
  expect(app.shows("id:node:linux >> text:Online")).toBe(true);
  expect(app.shows("id:node:mini >> text:Last seen 5m ago")).toBe(true);
  expect(app.accessibility("id:node:mini:remove")?.label).toBe("Remove mini");
  await app.press("id:node:mini:remove");
  await app.waitUntil(() => !app.shows("id:node:mini"));
  expect(w.removedNodes).toEqual(["mini"]);
  expect(app.shows("id:node:linux")).toBe(true);
});

test("Worker nodes is not listed when no node joined, nor by a server from before these routes", async () => {
  const none = themed(undefined);
  none.workerNodes = [];
  for (const w of [none, themed(undefined)]) {
    const app = await openOn("settings", w);
    await app.waitFor("id:section:fonts:item");
    expect(app.shows("id:section:nodes:item")).toBe(false);
  }
});

// --- The settings page: the Tailnet section (261219-32f2) --------------------

const NODE = { hostname: "operad-studio", address: "100.101.14.7" };
const LOGIN_LINK = "https://login.example.test/a/secret-link-1";

// The settings page of a server with this tailnet node, on the Tailnet section.
async function tailnetPage(w: World, options: { readonly width?: number; readonly languages?: string[]; readonly colorScheme?: "light" | "dark" } = {}) {
  const app = await openApp(w, options);
  await app.waitFor("id:nav:settings");
  await app.press("id:nav:settings");
  await app.waitFor("id:section:tailnet:item");
  await app.press("id:section:tailnet:item");
  await app.waitFor("id:tailnet-switch");
  // The switch takes presses once the server has told its setting.
  await app.waitUntil(() => app.accessibility("id:tailnet-switch")?.disabled === false);
  return app;
}

function withNode(node: World["tailnet"]): World {
  const w = themed(undefined);
  w.tailnet = node;
  return w;
}

test("Tailnet is listed after the other sections, and a server from before these routes lists none and says nothing wrong", async () => {
  const w = withNode({ enabled: false, state: "stopped" });
  const app = await openOn("settings", w);
  await app.waitFor("id:section:tailnet:item");
  const at = (section: string) => app.layout(`id:section:${section}:item`)?.y ?? -1;
  expect(at("tailnet")).toBeGreaterThan(at("fonts"));
  expect(at("fonts")).toBeGreaterThan(at("theme"));
  expect(app.shows("id:section:tailnet:item >> text:Tailnet")).toBe(true);

  const older = await openApp(withNode(undefined));
  await older.waitFor("id:nav:settings");
  await older.press("id:nav:settings");
  await older.waitFor("id:section:fonts:item");
  expect(older.shows("id:section:tailnet:item")).toBe(false);
  expect(older.shows("id:tailnet-refused")).toBe(false);
});

test("off: only the first row, with the label, the caption and the switch, as the board draws it", async () => {
  const app = await tailnetPage(withNode({ enabled: false, state: "stopped" }));
  expect(app.shows("id:section:tailnet >> text:Tailnet node")).toBe(true);
  expect(app.shows("text:This computer joins your tailnet as a device of its own, so the phone reaches it away from home.")).toBe(true);
  expect(app.accessibility("id:tailnet-switch")).toMatchObject({ role: "switch", label: "Tailnet node", checked: "false", disabled: false });
  expect(app.layout("id:tailnet-switch")).toMatchObject({ width: 38, height: 22 });
  expect(app.shows("id:tailnet-state")).toBe(false);
  expect(app.shows("id:tailnet-refused")).toBe(false);
});

test("needs login: the Log in button opens the login page in the browser, and the link is never shown", async () => {
  const w = withNode({ enabled: true, state: "needs login", loginUrl: LOGIN_LINK });
  const app = await tailnetPage(w);
  await app.waitFor("id:tailnet-login");
  expect(app.accessibility("id:tailnet-switch")?.checked).toBe("true");
  expect(app.shows("id:tailnet-state >> text:Needs login")).toBe(true);
  expect(app.shows("id:tailnet-state >> text:The login page opens in the browser.")).toBe(true);
  expect(app.shows("id:tailnet-logout")).toBe(false);
  expect(app.texts().some((text) => text.includes("secret-link-1"))).toBe(false);
  await app.press("id:tailnet-login");
  await app.waitUntil(() => app.openedUrls().length === 1);
  expect(app.openedUrls()).toEqual([LOGIN_LINK]);
  expect(app.texts().some((text) => text.includes("secret-link-1"))).toBe(false);
  expect(JSON.stringify([...w.files])).not.toContain("secret-link-1");
});

test("needs login: a link that is not https opens nothing", async () => {
  const app = await tailnetPage(withNode({ enabled: true, state: "needs login", loginUrl: "http://login.example.test/a/1" }));
  await app.press("id:tailnet-login");
  expect(app.openedUrls()).toEqual([]);
});

test("running: Log out, and the name and the address as pills that copy", async () => {
  const w = withNode({ enabled: true, state: "running", ...NODE });
  const app = await tailnetPage(w);
  await app.waitFor("id:tailnet-logout");
  expect(app.shows("id:tailnet-state >> text:Running")).toBe(true);
  // The start time is not given by the server, so no "Since" line stands.
  expect(app.texts().some((text) => text.startsWith("Since"))).toBe(false);
  expect(app.shows("id:tailnet-name >> text:Name")).toBe(true);
  expect(app.shows("id:tailnet-address >> text:Address")).toBe(true);
  expect(app.accessibility("id:tailnet-name:pill")?.label).toBe("Copy operad-studio");
  expect(app.accessibility("id:tailnet-address:pill")?.label).toBe("Copy 100.101.14.7");
  expect(app.layout("id:tailnet-name:pill")?.height).toBe(20);
  await app.press("id:tailnet-name:pill");
  expect(app.clipboard()).toBe("operad-studio");
  await app.press("id:tailnet-address:pill");
  expect(app.clipboard()).toBe("100.101.14.7");
  await app.press("id:tailnet-logout");
  await app.waitFor("id:tailnet-logout", { state: "gone" });
  expect(w.tailnetLogOuts).toBe(1);
  expect(app.accessibility("id:tailnet-switch")?.checked).toBe("false");
  expect(app.shows("id:tailnet-state")).toBe(false);
});

test("stopped while on: the server's line in the error colour and no button", async () => {
  const line = "The settings file is not valid: tailnet.hostname must be a string.";
  const app = await tailnetPage(withNode({ enabled: true, state: "stopped", note: line }));
  await app.waitFor("id:tailnet-state");
  expect(app.shows("id:tailnet-state >> text:Stopped")).toBe(true);
  expect(app.shows(`id:tailnet-state >> text:${line}`)).toBe(true);
  expect(app.spanStyle(`id:tailnet-state >> text:${line}`).color).toBe("#c3242cff");
  expect(app.shows("id:tailnet-login")).toBe(false);
  expect(app.shows("id:tailnet-logout")).toBe(false);
});

test("dark: the running rows take the dark theme's colours", async () => {
  const app = await tailnetPage(withNode({ enabled: true, state: "running", ...NODE }), { colorScheme: "dark" });
  await app.waitFor("id:tailnet-name:pill");
  expect(app.spanStyle("id:tailnet-name:pill >> text:operad-studio").color).toBe("#bebec7ff");
  expect(app.spanStyle("id:tailnet-state >> text:Running").color).toBe("#ededf0ff");
});

test("the switch asks the server and shows its answer; while the change is on its way a second press does nothing", async () => {
  const w = withNode({ enabled: false, state: "stopped", ...NODE });
  w.tailnetDelay = 2_000;
  const app = await tailnetPage(w);
  await app.press("id:tailnet-switch");
  await app.waitUntil(() => w.tailnetPuts.length === 1);
  // The switch still shows the server's setting, and takes no press.
  expect(app.accessibility("id:tailnet-switch")).toMatchObject({ checked: "false", disabled: false });
  await app.press("id:tailnet-switch");
  expect(w.tailnetPuts).toEqual([JSON.stringify({ enabled: true })]);
  await app.wait(2_000);
  await app.waitFor("id:tailnet-logout");
  expect(app.accessibility("id:tailnet-switch")).toMatchObject({ checked: "true", disabled: false });
  expect(w.tailnetPuts).toHaveLength(1);
  // Off again.
  w.tailnetDelay = 0;
  await app.press("id:tailnet-switch");
  await app.waitFor("id:tailnet-state", { state: "gone" });
  expect(w.tailnetPuts).toEqual([JSON.stringify({ enabled: true }), JSON.stringify({ enabled: false })]);
});

test("a refused change puts the switch back and shows the server's line where the page shows refusals; the line is shown as it comes", async () => {
  const w = withNode({ enabled: false, state: "stopped" });
  w.tailnetRefusal = "Tailnet changes can only be made on the local network.";
  const app = await tailnetPage(w);
  await app.press("id:tailnet-switch");
  await app.waitFor("id:tailnet-refused");
  expect(app.shows("text:Tailnet changes can only be made on the local network.")).toBe(true);
  expect(app.spanStyle("text:Tailnet changes can only be made on the local network.").color).toBe("#c3242cff");
  expect(app.accessibility("id:tailnet-switch")).toMatchObject({ checked: "false", disabled: false });
  // Any other line comes as the server sent it.
  w.tailnetRefusal = "a line this app has never seen";
  await app.press("id:tailnet-switch");
  await app.waitFor("text:a line this app has never seen");
  expect(app.shows("text:Tailnet changes can only be made on the local network.")).toBe(false);
  // A change that goes through takes the line away.
  delete w.tailnetRefusal;
  await app.press("id:tailnet-switch");
  await app.waitFor("id:tailnet-refused", { state: "gone" });
});

test("a login finished in the browser shows by itself: the stream says the link went away, and nothing asks on a timer", async () => {
  const w = withNode({ enabled: true, state: "needs login", loginUrl: LOGIN_LINK });
  w.changeStreams = [changesAt({ after: 60_000, event: { type: "login" } })];
  const app = await tailnetPage(w);
  await app.waitFor("id:tailnet-login");
  const reads = w.tailnetReads;
  await app.wait(30_000);
  expect(w.tailnetReads).toBe(reads);
  // The person finishes the login in the browser; the server's link goes away and says so.
  w.tailnet = { enabled: true, state: "running", ...NODE };
  await app.wait(30_000);
  await app.waitFor("id:tailnet-logout");
  expect(app.shows("id:tailnet-name:pill")).toBe(true);
  expect(app.shows("id:tailnet-login")).toBe(false);
  expect(w.tailnetReads).toBe(reads + 1);
});

test("the section is not followed once it is closed", async () => {
  const w = withNode({ enabled: true, state: "needs login", loginUrl: LOGIN_LINK });
  w.changeStreams = [changesAt({ after: 60_000, event: { type: "login" } })];
  const app = await tailnetPage(w);
  await app.waitFor("id:tailnet-login");
  await app.press("id:section:theme:item");
  await app.waitFor("id:section:theme");
  const reads = w.tailnetReads;
  await app.wait(60_000);
  expect(w.tailnetReads).toBe(reads);
});

test("the switch is a tab stop that Space turns, and the name a screen reader hears says on or off", async () => {
  const w = withNode({ enabled: false, state: "stopped" });
  const app = await tailnetPage(w);
  expect(app.accessibility("id:tailnet-switch")).toMatchObject({ role: "switch", label: "Tailnet node", checked: "false" });
  // Tab until the switch shows its focus ring, with a limit.
  let steps = 0;
  while (app.viewStyle("id:tailnet-switch")?.boxShadow === undefined && steps < 40) {
    await app.keyboard.press("tab");
    steps += 1;
  }
  expect(steps).toBeLessThan(40);
  await app.keyboard.press("space");
  await app.waitFor("id:tailnet-state");
  expect(app.accessibility("id:tailnet-switch")?.checked).toBe("true");
  await app.keyboard.press("space");
  await app.waitFor("id:tailnet-state", { state: "gone" });
  expect(w.tailnetPuts).toEqual([JSON.stringify({ enabled: true }), JSON.stringify({ enabled: false })]);
  expect(app.accessibility("id:tailnet-switch")?.checked).toBe("false");
});

test("on a server paired from another computer the caption names that computer as the app shows it elsewhere", async () => {
  const w = withNode({ enabled: false, state: "stopped" });
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, address: REMOTE }));
  w.items.set(REMOTE, "good");
  w.takes.set(REMOTE, "good");
  const app = await tailnetPage(w);
  expect(app.shows(`text:${REMOTE} joins your tailnet as a device of its own, so the phone reaches it away from home.`)).toBe(true);
});

test("the Chinese page: the section shows no English but Tailnet and the node's own name and address", async () => {
  const w = withNode({ enabled: true, state: "needs login", loginUrl: LOGIN_LINK });
  const app = await tailnetPage(w, { languages: ["zh-CN"] });
  await app.waitFor("id:tailnet-login");
  expect(app.shows("id:section:tailnet:item >> text:Tailnet")).toBe(true);
  expect(app.shows("id:section:tailnet >> text:Tailnet 节点")).toBe(true);
  expect(app.shows("text:这台电脑作为一台独立设备加入你的 tailnet，手机不在家时也能连上它。")).toBe(true);
  expect(app.shows("text:登录页会在浏览器里打开。")).toBe(true);
  expect(app.accessibility("id:tailnet-switch")?.label).toBe("Tailnet 节点");
  expect(app.shows("id:tailnet-state >> text:需要登录")).toBe(true);
  expect(app.shows("id:tailnet-login >> text:登录")).toBe(true);
  const english = (): string[] =>
    app.texts().filter((text) => /[A-Za-z]/.test(text) && !["Alpha", "Bot", "Scout", "operad", "Tailnet", "Tailnet 节点"].includes(text) && !text.includes("tailnet，"));
  expect(english()).toEqual([]);
  w.tailnet = { enabled: true, state: "running", ...NODE };
  await app.press("id:section:theme:item");
  await app.press("id:section:tailnet:item");
  await app.waitFor("id:tailnet-name");
  expect(app.shows("id:tailnet-state >> text:运行中")).toBe(true);
  expect(app.shows("id:tailnet-logout >> text:退出登录")).toBe(true);
  expect(app.shows("id:tailnet-name >> text:名称")).toBe(true);
  expect(app.shows("id:tailnet-address >> text:地址")).toBe(true);
  expect(app.accessibility("id:tailnet-name:pill")?.label).toBe("复制 operad-studio");
  // The node's name and address are the server's: they are the only English left (the address has no letters).
  expect(english()).toEqual(["operad-studio"]);
  w.tailnet = { enabled: true, state: "stopped", note: "设置文件无效。" };
  await app.press("id:section:theme:item");
  await app.press("id:section:tailnet:item");
  await app.waitFor("id:tailnet-state >> text:已停止");
  expect(english()).toEqual([]);
});

test("a long host name is drawn shortened and the pill copies it whole", async () => {
  const long = `${"studio".repeat(12)}.tailnet.example`;
  const app = await tailnetPage(withNode({ enabled: true, state: "running", hostname: long, address: "100.101.14.7" }));
  await app.waitFor("id:tailnet-name:pill");
  expect(app.shows(`id:tailnet-name:pill >> text:${long}`)).toBe(false);
  expect(app.accessibility("id:tailnet-name:pill")?.label).toBe(`Copy ${long}`);
  await app.press("id:tailnet-name:pill");
  expect(app.clipboard()).toBe(long);
});

test("a read that failed with a 503 lists the section when Settings is opened again", async () => {
  const w = withNode({ enabled: false, state: "stopped" });
  w.tailnetFailReads = 1;
  const app = await openOn("settings", w);
  await app.waitFor("id:section:fonts:item");
  expect(app.shows("id:section:tailnet:item")).toBe(false);
  await app.press("id:nav:inbox");
  await app.press("id:nav:settings");
  await app.waitFor("id:section:tailnet:item");
});

const chainOf = (kinds: readonly string[]) => kinds.map((kind) => ({ kind, doer: "agent", changes: false, reviews: false }));

/** The frames of a chain's link well: every pill inside the well, all on one line, and the line below it under the well. */
function oneLine(app: Awaited<ReturnType<typeof openApp>>, scale: number, ids: readonly string[]): void {
  const well = app.layout("id:links");
  expect(well === null).toBe(false);
  if (well === null) return;
  const boxes = ids.map((id) => ({ id, box: app.layout(`id:${id}`) }));
  for (const { id, box } of boxes) {
    const at = `scale ${scale}, ${id}`;
    expect([at, box === null]).toEqual([at, false]);
    if (box === null) continue;
    expect([at, inside(box, well)]).toEqual([at, true]);
    expect([at, Math.round(box.y * 2) / 2]).toEqual([at, Math.round((boxes[0]?.box?.y ?? 0) * 2) / 2]);
  }
  expect(near(well.height, (32 * scale) / 100)).toBe(true);
  // The line of the run stands 12 under the pills, and the line of the link 12 under it.
  const run = app.layout("id:runs");
  const line = app.layout("id:link-line");
  expect(run === null || line === null).toBe(false);
  if (run === null || line === null) return;
  expect(near(run.y - (well.y + well.height), (12 * scale) / 100)).toBe(true);
  expect(near(line.y - (run.y + run.height), (12 * scale) / 100)).toBe(true);
}

test("a chain's link well has a radius of 17 and its raised pill stands 2 under its top", async () => {
  const progress = [link("code", "agent", "running", { startedAt: 0 }), link("check", "exec", "later")];
  const { w } = chainWorld("working", progress, [{ number: 1, kind: "code", state: "open", startedAt: 0 }], { step: "work" });
  const app = await openApp(w, { time: 100_000 });
  await app.press("id:nav:tasks");
  await app.press("id:open:t1");
  await app.waitFor("id:link:1");
  expect(app.viewStyle("id:links")?.cornerRadii).toEqual([17, 17, 17, 17]);
  await app.waitUntil(() => indicatorOf(app, "links") !== undefined);
  expect((indicatorOf(app, "links")?.y ?? 0) - box(app, "id:links").y).toBe(2);
});

test("a chain's link pills stay on one line inside the well with room, at 90, 100, 110 and 125 percent, and when a link starts", async () => {
  for (const scale of [90, 100, 110, 125]) {
    const chain = [
      { kind: "code", doer: "agent", changes: true, reviews: false },
      { kind: "check", doer: "exec", changes: false, reviews: false, commands: ["bun test"] },
      { kind: "review", doer: "agent", changes: false, reviews: true },
    ];
    const progress = [link("code", "agent", "running", { startedAt: 0 }), link("check", "exec", "later"), link("review", "agent", "later")];
    const links = [{ number: 1, kind: "code", state: "open", startedAt: 0 }];
    const { w, t1 } = chainWorld("working", progress, links, { step: "work" }, { chain });
    w.files.set(SETTINGS, JSON.stringify({ askedService: true, scale, language: "zh-Hans" }));
    const after = {
      ...t1,
      step: "check" as const,
      progress: [
        link("code", "agent", "passed", { startedAt: 0, endedAt: 60_000 }),
        link("check", "exec", "running", { startedAt: 60_000 }),
        link("review", "agent", "later"),
      ],
    };
    w.chatStreams.set("chat-t1", {
      body: "",
      open: true,
      parts: [{ delay: 1_000, body: `id: 2\ndata: ${JSON.stringify({ type: "task", task: after })}\n\n` }],
    });
    const app = await openApp(w, { time: 100_000, languages: ["zh-CN"] });
    await app.press("id:nav:tasks");
    await app.press("id:open:t1");
    await app.waitFor("id:links");
    expect(app.count("id:link-dot:1:now")).toBe(1);
    oneLine(app, scale, ["link:1", "link-later:check", "link-later:review"]);
    // A link starts while the page is open: its number and its dot appear.
    w.taskDetails.set("t1", {
      ...detailOf(after, { check: undefined }),
      chain,
      links: [
        { number: 1, kind: "code", state: "passed", startedAt: 0, endedAt: 60_000 },
        { number: 2, kind: "check", state: "open", startedAt: 60_000 },
      ],
    });
    await app.clock?.runFor(1_000);
    await app.waitFor("id:link:2");
    expect(app.count("id:link-dot:2:now")).toBe(1);
    expect(app.shows("id:link-later:check")).toBe(false);
    oneLine(app, scale, ["link:1", "link:2", "link-later:review"]);
  }
});

test("a chain's twelve steps stay in one line in the narrowest sheet: the pills scroll sideways under a fade, the well does not grow and what follows stays", async () => {
  const kinds = ["code", "check", "review", "lint", "docs", "build", "test", "ship", "package", "deploy", "verify", "merge"];
  const chain = chainOf(kinds);
  const progress = kinds.map((kind) => link(kind, "agent", "passed", { startedAt: 0, endedAt: 1_000 }));
  const links = kinds.map((kind, index) => ({ number: index + 1, kind, state: "passed", startedAt: 0, endedAt: 1_000 }));
  const { w } = chainWorld("pending", progress, links, { reason: "waiting for acceptance" }, { chain });
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, unknown: [1], language: "zh-Hans" }));
  // A window 640 wide, the narrowest the design draws (the Narrow board): the sheet alone.
  const app = await openApp(w, { time: 100_000, width: 640, languages: ["zh-CN"] });
  await app.press("id:nav:tasks");
  await app.press("id:open:t1");
  await app.waitFor("id:links");
  const well = app.layout("id:links");
  const line = app.layout("id:link-line");
  expect(well === null || line === null).toBe(false);
  if (well === null || line === null) return;
  const boxes = kinds.map((_, index) => app.layout(`id:link:${index + 1}`));
  for (const box of boxes) {
    expect(box === null).toBe(false);
    if (box !== null) expect(inside(box, well)).toBe(true);
  }
  const rows = new Set(boxes.map((box) => Math.round(box?.y ?? -1)));
  expect(rows.size).toBe(1);
  expect(near(well.height, 32)).toBe(true);
  // The well is wider than the column, which holds it in one scrolling line.
  expect(well.width).toBeGreaterThan(app.layout("id:link-line")?.width ?? 0);
  const run = app.layout("id:runs");
  expect(run !== null && near(run.y - (well.y + well.height), 12) && near(line.y - (run.y + run.height), 12)).toBe(true);
});

test("the terminal's tabs and the fonts page's controls and scale choices stay on one line with room at 90, 100, 110 and 125 percent", async () => {
  for (const scale of [90, 100, 110, 125]) {
    const w = running();
    w.files.set(SETTINGS, JSON.stringify({ askedService: true, scale }));
    w.terminals = ["alpha", "bravo", "charlie", "delta"].map((name, index) => terminal(`x${index}`, { project: "p1", command: name }));
    for (let index = 0; index < 4; index += 1) w.streams.set(`x${index}`, { body: "", open: true });
    const terminalApp = await openApp(w);
    await terminalApp.press("id:nav:terminal");
    await terminalApp.waitFor("id:tabcell:x0");
    const tabYs = [0, 1, 2, 3].map((index) => Math.round((terminalApp.layout(`id:tabcell:x${index}`)?.y ?? -1) * 2) / 2);
    expect([scale, new Set(tabYs).size]).toEqual([scale, 1]);

    const fonts = await openFonts(fontsFile({ scale }));
    await fonts.waitFor("id:scale-rows");
    const choiceYs = ["scale:90", "scale:100", "scale:110", "scale:125"].map((id) => Math.round((fonts.layout(`id:${id}`)?.y ?? -1) * 2) / 2);
    expect([scale, new Set(choiceYs).size]).toEqual([scale, 1]);
    const well = fonts.layout("id:scale-rows");
    for (const id of ["scale:90", "scale:125"]) {
      const box = fonts.layout(`id:${id}`);
      expect(box !== null && inside(box, well)).toBe(true);
    }
    for (const part of ["reading", "code"]) {
      const family = fonts.layout(`id:family:${part}`);
      const weight = fonts.layout(`id:weight:${part}`);
      const row = fonts.layout(`id:font-row:${part}`);
      expect(family !== null && weight !== null && row !== null).toBe(true);
      if (family !== null && weight !== null && row !== null) {
        expect([scale, part, Math.abs(family.y - weight.y) <= 0.5]).toEqual([scale, part, true]);
        expect(inside(family, row) && inside(weight, row)).toBe(true);
      }
    }
  }
});

// --- The sidebar's groups: Bots then Projects, opening and closing, branch lines ---

const listOf = (kind: "bots" | "projects", names: readonly string[]): ((origin: string) => StubResponse) => {
  return () =>
    kind === "bots"
      ? { body: { bots: names.map((name, at) => ({ id: `b${at + 1}`, name, agent: "claude", chat: `chat-b${at + 1}` })) } }
      : { body: { projects: names.map((name, at) => ({ id: `p${at + 1}`, name, chat: `chat-p${at + 1}`, queues: ["default"], defaultQueue: "default", doneBy: "accept" })) } };
};

const NAMES = ["Assistant", "Research", "Scout"];
const PROJECT_NAMES = ["operad", "atlas", "harbor"];

// A server with `count` bots and `count` projects (none, one or many).
function withLists(w: World, count: number): World {
  w.botsResponse = listOf("bots", NAMES.slice(0, count));
  w.projectsResponse = listOf("projects", PROJECT_NAMES.slice(0, count));
  return w;
}

type Opened = Awaited<ReturnType<typeof openApp>>;

const frame = (app: Opened, id: string) => {
  const box = app.layout(id);
  if (box === null) throw new Error(`no view ${id}`);
  return box;
};

for (const theme of [FOUR[0], FOUR[1]]) {
  for (const count of [0, 1, 3]) {
    test(`${theme.id}: with ${count} bots and ${count} projects the groups stand Bots then Projects, with a 1.5 branch line into each item`, async () => {
      const w = withLists(themed(theme.choice), count);
      const app = await openApp(w, { colorScheme: theme.scheme });
      await app.waitFor("id:group-heading:projects");
      if (count > 0) await app.waitFor(`id:nav:project:p${count}`);
      const sidebar = frame(app, "id:sidebar");
      const bots = frame(app, "id:group-heading:bots");
      const projects = frame(app, "id:group-heading:projects");
      // The heading: its icon, its name and a 12px arrow, down while open; 30 high.
      expect(bots.height).toBe(30);
      expect(bots.x - sidebar.x).toBe(12);
      expect(app.accessibility("id:group-heading:bots")).toMatchObject({ expanded: true, label: "Bots" });
      expect(app.accessibility("id:group-heading:projects")).toMatchObject({ expanded: true, label: "Projects" });
      expect(frame(app, "id:group-heading:bots >> id:icon:bot").width).toBe(16);
      expect(frame(app, "id:group-heading:projects >> id:icon:stack").width).toBe(16);
      expect(frame(app, "id:group-heading:bots >> id:icon:down").width).toBe(12);
      expect(app.shows("id:group-heading:bots >> id:icon:right")).toBe(false);
      expect(app.spanStyle("id:group-heading:bots >> text:Bots").color).toBe(theme.weak);
      // The plus stands at the right of the Bots heading, 22 wide and outside the heading's press area; Projects has none.
      const plus = frame(app, "id:new-bot");
      expect(plus).toMatchObject({ width: 22, height: 22 });
      expect(plus.x).toBeGreaterThanOrEqual(bots.x + bots.width);
      expect(plus.y + plus.height / 2).toBe(bots.y + bots.height / 2);
      expect(app.count("id:new-bot")).toBe(1);
      // Bots above Projects.
      expect(bots.y).toBeLessThan(projects.y);
      for (const kind of ["bot", "project"] as const) {
        const heading = kind === "bot" ? bots : projects;
        const ids = Array.from({ length: count }, (_, at) => `nav:${kind}:${kind === "bot" ? "b" : "p"}${at + 1}`);
        if (count === 0) {
          // An empty group draws no line.
          expect(app.shows(`id:group-items:${kind}s`)).toBe(false);
          continue;
        }
        // 1px between the heading and the first item, and the line goes on through it: it starts at the heading.
        let top = heading.y + heading.height + 1;
        const lead = frame(app, `id:branch-lead:${kind}s`);
        expect(lead).toMatchObject({ x: sidebar.x + 12, y: heading.y + heading.height, width: 32, height: 1 });
        for (const [at, id] of ids.entries()) {
          const item = frame(app, `id:${id}`);
          const last = at === ids.length - 1;
          const branch = frame(app, `id:branch:${id}`);
          // The items have no icon, stand 32 in and are 30 high, 1 apart.
          expect(item.x - sidebar.x).toBe(12 + 32);
          expect(item.height).toBe(30);
          expect(item.y).toBe(top);
          expect(app.shows(`id:${id} >> id:icon:bot`)).toBe(false);
          expect(app.shows(`id:${id} >> id:icon:stack`)).toBe(false);
          // The piece of the line: 32 wide from the heading's column, 31 high, and for the last only down to it: no line past it.
          expect(branch).toMatchObject({ x: sidebar.x + 12, y: item.y, width: 32, height: last ? 30 : 31 });
          top = item.y + 31;
        }
        if (kind === "bot") expect(top - 1).toBeLessThanOrEqual(projects.y);
      }
    });
  }
}

const itemsShown = (app: Opened, group: "bots" | "projects"): boolean => app.shows(`id:group-items:${group}`);

test("a click on a heading closes and opens its group; the arrow turns, the items go and come, and the choice is kept beside the other settings", async () => {
  const w = withLists(themed({ light: "paper" }), 2);
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, theme: { light: "paper" }, listWidth: 300 }));
  const app = await openApp(w);
  await app.waitFor("id:nav:project:p2");
  // Both are open at first, and nothing is written for it.
  expect(settingsOf(w).sidebarGroups).toBeUndefined();
  await app.press("id:group-heading:bots");
  expect(itemsShown(app, "bots")).toBe(false);
  expect(app.shows("id:nav:bot:b1")).toBe(false);
  expect(app.shows("id:branch:nav:bot:b1")).toBe(false);
  expect(app.accessibility("id:group-heading:bots")?.expanded).toBe(false);
  expect(frame(app, "id:group-heading:bots >> id:icon:right").width).toBe(12);
  expect(app.shows("id:group-heading:bots >> id:icon:down")).toBe(false);
  // The other group does not move its state, and the Projects heading moved up under the closed Bots heading.
  expect(itemsShown(app, "projects")).toBe(true);
  expect(frame(app, "id:group-heading:projects").y).toBe(frame(app, "id:group-heading:bots").y + 30 + 16 + 1);
  await app.waitUntil(() => settingsOf(w).sidebarGroups !== undefined);
  expect(settingsOf(w)).toEqual({ setupDone: ["local"], askedService: true, theme: { light: "paper" }, listWidth: 300, sidebarGroups: { bots: false } });
  await app.press("id:group-heading:projects");
  await app.waitUntil(() => JSON.stringify(settingsOf(w).sidebarGroups) === JSON.stringify({ bots: false, projects: false }));
  expect(settingsOf(w).listWidth).toBe(300);
  // The next start keeps both closed.
  const again = await openApp(w);
  await again.waitFor("id:group-heading:bots");
  await again.waitUntil(() => !again.shows("id:nav:project:p1"));
  expect(again.shows("id:nav:bot:b1")).toBe(false);
  expect(again.accessibility("id:group-heading:projects")?.expanded).toBe(false);
  // Opened again, it is open again: the other group stays closed in the file.
  await again.press("id:group-heading:bots");
  await again.waitFor("id:nav:bot:b1");
  await again.waitUntil(() => JSON.stringify(settingsOf(w).sidebarGroups) === JSON.stringify({ bots: true, projects: false }));
  expect(again.shows("id:nav:project:p1")).toBe(false);
});

test("a missing or unknown value of a group is open", async () => {
  for (const saved of [undefined, "closed", 0, null, { bots: "no", projects: 3 }, { bots: false }, []]) {
    const w = withLists(themed(undefined), 1);
    w.files.set(SETTINGS, JSON.stringify({ askedService: true, ...(saved === undefined ? {} : { sidebarGroups: saved }) }));
    const app = await openApp(w);
    await app.waitFor("id:group-heading:projects");
    const closed = typeof saved === "object" && saved !== null && !Array.isArray(saved) && (saved as { bots?: unknown }).bots === false;
    if (closed) await app.waitUntil(() => !app.shows("id:nav:bot:b1"));
    else await app.waitFor("id:nav:bot:b1");
    expect(app.shows("id:nav:project:p1")).toBe(true);
  }
});

test("a heading is a Tab stop that Return and Space toggle, and a closed group's items are out of the Tab order", async () => {
  const w = withLists(themed(undefined), 2);
  const app = await openApp(w);
  await app.waitFor("id:nav:project:p2");
  // Toggle, Inbox, Tasks, Terminal, Wiki, then the Bots heading.
  for (let i = 0; i < 6; i += 1) await app.keyboard.press("tab");
  expect(app.viewStyle("id:group-heading:bots")?.boxShadow?.length ?? 0).toBeGreaterThan(0);
  await app.keyboard.press("enter");
  expect(itemsShown(app, "bots")).toBe(false);
  expect(app.accessibility("id:group-heading:bots")?.expanded).toBe(false);
  // The next stop is the plus, which stays whether the group is open or closed, then the Projects heading, not a bot.
  await app.keyboard.press("tab");
  expect(app.viewStyle("id:new-bot")?.boxShadow?.length ?? 0).toBeGreaterThan(0);
  await app.keyboard.press("tab");
  expect(app.viewStyle("id:group-heading:projects")?.boxShadow?.length ?? 0).toBeGreaterThan(0);
  await app.keyboard.press("shift+tab");
  await app.keyboard.press("shift+tab");
  await app.keyboard.press("space");
  expect(itemsShown(app, "bots")).toBe(true);
  expect(app.accessibility("id:group-heading:bots")?.expanded).toBe(true);
  // Open again: the next stop is the plus, then the first bot.
  await app.keyboard.press("tab");
  await app.keyboard.press("tab");
  expect(app.viewStyle("id:nav:bot:b1")?.boxShadow?.length ?? 0).toBeGreaterThan(0);
});

test("when the focus is on an item as its group closes, it goes to the heading", async () => {
  const w = withLists(themed(undefined), 2);
  const app = await openApp(w);
  await app.waitFor("id:nav:project:p2");
  // Toggle, Inbox, Tasks, Terminal, Wiki, Bots heading, its plus, Assistant, Research, Projects heading, operad.
  for (let i = 0; i < 8; i += 1) await app.keyboard.press("tab");
  expect(app.viewStyle("id:nav:bot:b1")?.boxShadow?.length ?? 0).toBeGreaterThan(0);
  await app.press("id:group-heading:bots");
  expect(itemsShown(app, "bots")).toBe(false);
  // Return on the heading opens it again: the focus is there.
  await app.keyboard.press("enter");
  expect(itemsShown(app, "bots")).toBe(true);
});

for (const theme of [FOUR[0], FOUR[1]]) {
  test(`${theme.id}: a closed group whose page is open takes the current item's fill, and opening the page another way does not open the group`, async () => {
    const w = withLists(themed(theme.choice), 2);
    w.tasks = [task("t2", "working", { title: "In Alpha" })];
    w.inbox = [{ kind: "task", task: task("t2", "pending", { title: "In Alpha" }) }];
    const app = await openOn("project:p1", w, { colorScheme: theme.scheme });
    await app.waitFor("id:tasks-filter");
    // Open, the heading is plain: the item is the current one.
    expect(app.viewStyle("id:nav:project:p1")?.backgroundColor).toBe(theme.hov);
    expect(app.viewStyle("id:group-heading:projects")?.backgroundColor).not.toBe(theme.hov);
    await app.press("id:group-heading:projects");
    expect(itemsShown(app, "projects")).toBe(false);
    // The heading takes hov, ink and weight 500; the other heading stays plain.
    expect(app.viewStyle("id:group-heading:projects")?.backgroundColor).toBe(theme.hov);
    expect(app.spanStyle("id:group-heading:projects >> text:Projects").fontWeight).toBe(500);
    expect(app.spanStyle("id:group-heading:projects >> text:Projects").color).toBe(theme.ink);
    expect(app.viewStyle("id:group-heading:bots")?.backgroundColor).not.toBe(theme.hov);
    // A page of the project opened from its list leaves the group closed and the heading marked.
    await app.press("id:open:t2");
    await app.waitFor("id:messages");
    expect(itemsShown(app, "projects")).toBe(false);
    expect(app.viewStyle("id:group-heading:projects")?.backgroundColor).toBe(theme.hov);
    // Another page (the Inbox) takes the mark off; the group stays closed.
    await app.press("id:nav:inbox");
    await app.waitFor("id:done:t2");
    expect(app.viewStyle("id:group-heading:projects")?.backgroundColor).not.toBe(theme.hov);
    expect(itemsShown(app, "projects")).toBe(false);
    // Opened again, the item is the current one and the heading is plain.
    await app.press("id:nav:inbox");
    await app.press("id:group-heading:projects");
    expect(app.viewStyle("id:group-heading:projects")?.backgroundColor).not.toBe(theme.hov);
  });
}

test("the 72px sidebar has no lines and no closing: every item is shown, Bots first, whatever the groups saved", async () => {
  const w = withLists(themed(undefined), 2);
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, sidebarClosed: true, sidebarGroups: { bots: false, projects: false } }));
  const app = await openApp(w);
  await app.waitFor("id:nav:project:p2");
  expect(app.layout("id:sidebar")?.width).toBe(72);
  for (const id of ["b1", "b2"]) expect(app.shows(`id:nav:bot:${id}`)).toBe(true);
  expect(app.shows("id:group-heading:bots")).toBe(false);
  expect(app.shows("id:group-heading:projects")).toBe(false);
  expect(app.shows("id:branch:nav:bot:b1")).toBe(false);
  expect(app.shows("id:branch:nav:project:p1")).toBe(false);
  expect(frame(app, "id:nav:bot:b2").y).toBeLessThan(frame(app, "id:nav:project:p1").y);
  expect(app.shows("id:initial:nav:project:p1 >> text:O")).toBe(true);
});

test("a long list and a changing list keep a line piece beside each item, and Settings stays in view while the groups scroll", async () => {
  const w = themed(undefined);
  w.botsResponse = listOf("bots", ["Assistant", "Research"]);
  w.projectsResponse = listOf("projects", Array.from({ length: 40 }, (_, at) => `project ${at + 1}`));
  w.changeStreams = [changesAt({ after: 5_000, event: { type: "bot", bot: "b3" } }, { after: 10_000, event: { type: "bot", bot: "b3" } })];
  const app = await openApp(w);
  await app.waitFor("id:nav:project:p40");
  // Every item has its piece, level with it, whether it is in view or not; the last of the list has the short one.
  for (let at = 1; at <= 40; at += 1) {
    const item = frame(app, `id:nav:project:p${at}`);
    expect(frame(app, `id:branch:nav:project:p${at}`)).toMatchObject({ y: item.y, height: at === 40 ? 30 : 31 });
  }
  expect(frame(app, "id:nav:settings").y).toBeLessThan(800);
  expect(frame(app, "id:nav:server").y).toBeLessThan(800);
  // A scrolled sidebar moves the items and their pieces together.
  const before = frame(app, "id:nav:project:p40").y;
  await app.scroll("id:sidebar-scroll", 10_000);
  const after = frame(app, "id:nav:project:p40").y;
  expect(after).toBeLessThan(before);
  expect(frame(app, "id:branch:nav:project:p40").y).toBe(after);
  expect(frame(app, "id:branch:nav:project:p39").y).toBe(frame(app, "id:nav:project:p39").y);
  // A bot that arrives makes the one before it no longer the last: its piece runs on to the new one.
  expect(frame(app, "id:branch:nav:bot:b2").height).toBe(30);
  w.botsResponse = listOf("bots", ["Assistant", "Research", "Scout"]);
  await app.clock?.runFor(6_000);
  await app.waitFor("id:nav:bot:b3");
  expect(frame(app, "id:branch:nav:bot:b2").height).toBe(31);
  expect(frame(app, "id:branch:nav:bot:b3").height).toBe(30);
  // And one that goes leaves the line ending at the one before it.
  w.botsResponse = listOf("bots", ["Assistant", "Research"]);
  await app.clock?.runFor(10_000);
  await app.waitUntil(() => !app.shows("id:nav:bot:b3"));
  expect(app.shows("id:branch:nav:bot:b3")).toBe(false);
  expect(frame(app, "id:branch:nav:bot:b2").height).toBe(30);
});

/** A chain of a code link, a check and a review, and a long chat for its code link: the page opens at the chat's end. */
function stripWorld(kinds: readonly string[] = ["code", "check", "review"], messageCount = 40, ran = kinds.length, runsSaid: Readonly<Record<string, number>> = {}) {
  const chain = kinds.map((kind, index) => ({ kind, doer: index === 0 || index === 2 ? "agent" : "exec", changes: index === 0, reviews: index === 2, ...(index === 0 || index === 2 ? {} : { commands: ["bun test"] }) }));
  const progress = kinds.map((kind, index) => link(kind, index === 0 || index === 2 ? "agent" : "exec", index < ran ? "passed" : "later", { startedAt: 0, endedAt: 1_000, ...(runsSaid[kind] === undefined ? {} : { runs: runsSaid[kind] }) }));
  const links = kinds.slice(0, ran).map((kind, index) => ({ number: index + 1, kind, state: "passed", startedAt: 0, endedAt: 1_000, commit: "c" }));
  const made = chainWorld("pending", progress, links, { reason: "waiting for acceptance" }, { chain });
  const t1 = made.t1;
  made.w.chats.set("chat-t1", chat({
    id: "chat-t1",
    kind: "task",
    owner: "t1",
    task: t1,
    lastEventId: "1",
    messages: Array.from({ length: messageCount }, (_, index) => message(`m${index + 1}`, `Message ${index + 1}: a long chat page.`, { from: index % 2 === 0 ? "person" : "agent", time: 1_000_000 + index * 60_000 })),
  }));
  made.w.chainReads.set("t1/links/1/files", () => ({ body: { files: [] } }));
  for (let number = 2; number <= kinds.length; number += 1) made.w.chainReads.set(`t1/links/${number}/output`, () => ({ body: { number, kind: "check", state: "passed", output: "all passed" } }));
  return { ...made, kinds };
}

/** Whether the header's pills show in the list's view, and whether the strip stands under the toolbar. */
function stripState(app: Awaited<ReturnType<typeof openApp>>): { readonly strip: boolean; readonly pills: boolean } {
  const list = app.layout("id:messages") ?? app.layout("id:link-scroll");
  const pills = app.layout("id:links");
  return { strip: app.shows("id:link-strip"), pills: list !== null && pills !== null && pills.y + pills.height > list.y + 0.5 };
}

async function openStripWorld(
  made: ReturnType<typeof stripWorld>,
  options: Parameters<typeof openApp>[1] = { time: 100_000 },
) {
  const app = await openApp(made.w, options);
  await app.press("id:nav:tasks");
  await app.press("id:open:t1");
  await app.waitFor("id:message:m40");
  await app.waitFor("id:link-strip");
  return app;
}

test("the strip of the steps: absent at the top, present at the end of a long chat, never both, and it comes when the pills leave, not the title", async () => {
  const app = await openStripWorld(stripWorld());
  expect(stripState(app)).toEqual({ strip: true, pills: false });
  // The strip stands under the toolbar, over the list, on the text column's left edge, with the hairline below it.
  const bar = app.layout("id:toolbar");
  const strip = app.layout("id:link-strip");
  const list = app.layout("id:messages");
  const column = app.layout("id:link-strip >> id:links:strip");
  expect(bar !== null && strip !== null && list !== null && column !== null).toBe(true);
  if (bar === null || strip === null || list === null || column === null) return;
  expect(near(strip.y, bar.y + bar.height)).toBe(true);
  expect(near(list.y, strip.y)).toBe(true);
  expect(near(strip.height, 6 + 32 + 6 + 1)).toBe(true);
  expect(near(column.x, app.layout("id:message:m40")?.x ?? -1)).toBe(true);
  expect(app.viewStyle("id:link-strip")?.borderWidths).toEqual([0, 0, 1, 0]);
  expect(app.viewStyle("id:toolbar")?.borderWidths).toBeUndefined();
  // No four bars and no state word in the toolbar of a chain.
  expect(app.shows("id:toolbar-task")).toBe(true);
  expect(app.shows("id:toolbar-state")).toBe(false);
  expect(app.shows("id:toolbar >> id:steps:t1")).toBe(false);
  // Going up, by steps: the strip goes as the pills come in view, and never both are in view.
  let titleGoneWithPills = false;
  let seen = stripState(app);
  for (let step = 0; step < 400 && (seen.strip || !seen.pills); step += 1) {
    await app.scroll("id:messages", -60);
    seen = stripState(app);
    expect(seen.strip && seen.pills).toBe(false);
    if (app.shows("id:toolbar-title") && seen.pills && !seen.strip) titleGoneWithPills = true;
  }
  expect(seen).toEqual({ strip: false, pills: true });
  expect(titleGoneWithPills).toBe(true);
  await toTop(app);
  expect(stripState(app)).toEqual({ strip: false, pills: true });
  await app.scroll("id:messages", 100_000);
  await app.waitFor("id:link-strip");
  expect(stripState(app)).toEqual({ strip: true, pills: false });
});

test("the strip does not move the text: the list's offset is the same when it comes and when it goes, and the strip is the same one after it", async () => {
  const made = stripWorld();
  const app = await openStripWorld(made);
  const seen = (): Map<string, number> => {
    const found = new Map<string, number>();
    for (let index = 1; index <= 40; index += 1) {
      const box = app.layout(`id:message:m${index}`);
      if (box !== null && !box.clipped) found.set(`m${index}`, box.y);
    }
    return found;
  };
  const list = app.layout("id:messages");
  const sizeBefore = list === null ? "" : `${list.y}:${list.height}`;
  // Scrolling by equal steps moves every message by the same step whether or not the strip stands. The strip goes
  // near the top of the page, so the step is small enough not to reach the list's end as it does.
  const places = [seen()];
  const strips = [app.shows("id:link-strip")];
  for (let step = 0; step < 200 && strips.at(-1) === true; step += 1) {
    await app.scroll("id:messages", -50);
    places.push(seen());
    strips.push(app.shows("id:link-strip"));
  }
  expect(strips.includes(true) && strips.includes(false)).toBe(true);
  // The two steps over the strip's going (it stands before the first, not after the second): each message moves by the whole step.
  const crossing = places.slice(-3);
  const moved: number[] = [];
  crossing.slice(1).forEach((now, index) => {
    const before = crossing[index] ?? new Map<string, number>();
    for (const [id, y] of now) {
      const earlier = before.get(id);
      if (earlier !== undefined) moved.push(Math.round(y - earlier));
    }
  });
  expect(moved.length).toBeGreaterThan(5);
  expect(moved.every((step) => step === 50)).toBe(true);
  expect(strips.slice(-3)).toEqual([true, true, false]);
  const nowList = app.layout("id:messages");
  expect(nowList === null ? "" : `${nowList.y}:${nowList.height}`).toBe(sizeBefore);
  await app.scroll("id:messages", 100_000);
  await app.waitFor("id:link-strip");
});

test("a press on Review in the strip shows the review at its top, and Code returns to the place in the chat where the person was, from the header's pills too", async () => {
  const app = await openStripWorld(stripWorld());
  await app.scroll("id:messages", -700);
  await app.waitFor("id:link-strip");
  const place = app.layout("id:message:m30")?.y ?? Number.NaN;
  expect(Number.isNaN(place)).toBe(false);
  await app.press("id:link-strip >> id:link:3");
  await app.waitFor("id:link-panel:review");
  // The page of the link starts at its top: the header's pills are in view and the strip is gone.
  await app.waitUntil(() => !app.shows("id:link-strip"));
  expect(stripState(app)).toEqual({ strip: false, pills: true });
  expect(app.layout("id:chat-header")?.y).toBeLessThan(120);
  expect(app.shows("id:message:m30")).toBe(false);
  await app.press("id:chat-header >> id:link:1");
  await app.waitFor("id:message:m30");
  await app.waitFor("id:link-strip");
  await app.waitUntil(() => near(app.layout("id:message:m30")?.y ?? -1000, place));
  // Again, from the strip over the review's own page: a second place.
  await app.scroll("id:messages", -300);
  const second = app.layout("id:message:m30")?.y ?? Number.NaN;
  await app.press("id:link-strip >> id:link:2");
  await app.waitUntil(() => !app.shows("id:message:m30"));
  await app.press("id:chat-header >> id:link:1");
  await app.waitUntil(() => near(app.layout("id:message:m30")?.y ?? -1000, second));
});

test("a chain of eight links in a narrow window and at the largest scale: the strip is one line that scrolls sideways, with the shown link in view", async () => {
  for (const scale of [100, 125]) {
    const kinds = ["code", "check", "review", "lint", "docs", "build", "test", "ship"];
    const made = stripWorld(kinds);
    // The last link is an agent's, with a chat of its own: it is the one shown, in the strip's far end.
    const detail = servedDetail(made.w, "t1");
    made.w.taskDetails.set("t1", taskDetail(detail, {
      chain: (detail.chain ?? []).map((one, at) => (at === 7 ? { kind: "ship", doer: "agent", changes: true, reviews: false } : one)),
      links: (detail.links ?? []).map((one, at) => (at === 7 ? { ...one, taskId: "t1-8" } : one)),
    }));
    made.w.chats.set("t1-8", chat({
      id: "t1-8",
      kind: "task",
      owner: "t1-8",
      task: task("t1-8", "working", { title: "Ship", step: "work", chat: "t1-8" }),
      lastEventId: "1",
      messages: Array.from({ length: 40 }, (_, index) => message(`m${index + 1}`, `Message ${index + 1}: a long chat page.`, { time: 1_000_000 + index * 60_000 })),
    }));
    made.w.files.set(SETTINGS, JSON.stringify({ askedService: true, scale }));
    const app = await openStripWorld(made, { time: 100_000, width: 640 });
    const strip = app.layout("id:link-strip");
    expect(strip === null).toBe(false);
    if (strip === null) return;
    // One line: every pill on the same row, the strip as high as with one pill.
    const rows = new Set(kinds.map((_, index) => Math.round(app.layout(`id:link-strip >> id:link:${index + 1}`)?.y ?? -1)));
    expect([scale, rows.size]).toEqual([scale, 1]);
    expect(near(strip.height, (6 + 32 + 6) * (scale / 100) + 1)).toBe(true);
    // The shown link (the last one, the chain being done) is in view in the strip, and the first is beyond its left edge or in view.
    expect(app.accessibility("id:link-strip >> id:link:8")?.selected).toBe(true);
    const shown = app.layout("id:link-strip >> id:link:8");
    expect(shown !== null && !shown.clipped && shown.x + shown.width <= strip.x + strip.width + 0.5).toBe(true);
    expect(near(strip.y, (app.layout("id:toolbar")?.y ?? -1) + (app.layout("id:toolbar")?.height ?? 0))).toBe(true);
    // The chat is the link's own, under the chain's header: its scrolling brings the strip and takes it away.
    await toTop(app);
    await app.waitUntil(() => !app.shows("id:link-strip"));
    await app.scroll("id:messages", 100_000);
    await app.waitFor("id:link-strip");
  }
});

test("a change of the chain by an event while the strip stands: the new link is in it, the strip stays and is not made again", async () => {
  const made = stripWorld(["code", "check", "review"], 40, 2);
  const { w, t1 } = made;
  const after = {
    ...t1,
    progress: [
      link("code", "agent", "passed", { startedAt: 0, endedAt: 1_000 }),
      link("check", "exec", "passed", { startedAt: 0, endedAt: 1_000 }),
      link("review", "agent", "passed", { startedAt: 1_000, endedAt: 2_000 }),
    ],
  };
  w.chatStreams.set("chat-t1", { body: "", open: true, parts: [{ delay: 2_000, body: `id: 2\ndata: ${JSON.stringify({ type: "task", task: after })}\n\n` }] });
  const app = await openStripWorld(made);
  expect(app.count("id:link-strip >> id:link:3")).toBe(0);
  expect(app.count("id:link-strip >> id:link-later:review")).toBe(1);
  const detail = servedDetail(w, "t1");
  w.taskDetails.set("t1", {
    ...detailOf(after, { check: undefined }),
    chain: detail.chain,
    links: [
      { number: 1, kind: "code", state: "passed", startedAt: 0, endedAt: 1_000, commit: "c" },
      { number: 2, kind: "check", state: "passed", startedAt: 0, endedAt: 1_000, commit: "c" },
      { number: 3, kind: "review", state: "passed", startedAt: 1_000, endedAt: 2_000, commit: "c" },
    ],
  });
  await app.clock?.runFor(2_000);
  await app.waitFor("id:link-strip >> id:link:3");
  expect(app.count("id:link-strip >> id:link-later:review")).toBe(0);
  expect(app.shows("id:link-strip")).toBe(true);
  expect(stripState(app).pills).toBe(false);
});

test("the strip is reached by Tab right after the toolbar's own stops, before the list, and its pills take the keys as the header's do", async () => {
  const app = await openStripWorld(stripWorld());
  // The toolbar's stops (back, the id, the actions) come first: Enter on any of them acts. The fifth stop is the strip's tab list; the sixth is past it.
  for (let step = 0; step < 6; step += 1) await app.keyboard.press("tab");
  await app.keyboard.press("enter");
  expect(app.shows("id:link-strip")).toBe(true);
  expect(app.shows("id:message:m40")).toBe(true);
  // The arrows go to the pills as they go to the header's, which are the same component: the shown link stays when nothing is pressed.
  await app.keyboard.press("right");
  expect(app.count("id:link-strip >> id:link:1")).toBe(1);
  expect(app.accessibility("id:link-strip >> id:link:1")?.selected).toBe(true);
  expect(app.accessibility("id:link-strip >> id:link:2")?.selected).toBe(false);
  await app.keyboard.press("tab");
  await app.keyboard.press("enter");
  // The next stop is not in the strip: the page of the task went on.
  expect(app.shows("id:link-strip")).toBe(false);
});

/** The steps of a chain that ran again: code in two rounds, a check that failed, passed and failed again, a review of four runs. */
function runsWorld(reviewRuns = 4) {
  const links: TaskLink[] = [
    { number: 1, kind: "code", state: "passed", startedAt: 1_000_000, endedAt: 5_000_000, reenteredAt: [1_000_000 + 20 * 60_000], commit: "c" },
    { number: 2, kind: "check", state: "returned", returnedBy: "failure", startedAt: 5_000_000, endedAt: 5_010_000 },
    { number: 3, kind: "check", state: "passed", startedAt: 5_010_000, endedAt: 5_020_000 },
    { number: 4, kind: "check", state: "failed", startedAt: 5_020_000, endedAt: 5_030_000 },
  ];
  const counts = [2, 3, 5, 0, 1, 4, 6, 2];
  for (let run = 0; run < reviewRuns; run += 1) {
    const last = run === reviewRuns - 1;
    links.push({
      number: 5 + run,
      kind: "review",
      state: last ? "passed" : "returned",
      ...(last ? {} : { returnedBy: "failure" }),
      startedAt: 6_000_000 + run * 100_000,
      endedAt: 6_000_000 + run * 100_000 + 80_000,
      reviewTaskId: `t1-${5 + run}`,
      commit: "c",
      findings: Array.from({ length: last ? 0 : (counts[run] ?? 1) }, () => ({ severity: "major", file: "a.ts", line: 1, summary: "s", fix: "f" })),
    });
  }
  const made = stripWorld(["code", "check", "review"], 40, 3, { code: 2, check: 3, review: reviewRuns });
  const detail = servedDetail(made.w, "t1");
  made.w.taskDetails.set("t1", taskDetail(detail, { links }));
  made.w.chainReads.set("t1/links/1/files", () => ({ body: { files: [] } }));
  for (let number = 2; number <= 4; number += 1) made.w.chainReads.set(`t1/links/${number}/output`, () => ({ body: { number, kind: "check", state: "passed", output: `output ${number}` } }));
  return { ...made, links };
}

test("one pill for each step: a step that failed, passed and failed again is one pill with its count in weak and the cross of its latest run, in the header and in the strip", async () => {
  const made = runsWorld();
  const app = await openStripWorld(made);
  // Three pills for twelve runs' worth of links: code, the check (3), the review (4); no number before a name.
  for (const where of ["id:link-strip", "id:chat-header"]) {
    expect(app.count(`${where} >> id:link:1`)).toBe(1);
    expect(app.count(`${where} >> id:link:4`)).toBe(1);
    expect(app.count(`${where} >> id:link:8`)).toBe(1);
    expect(app.count(`${where} >> id:link:2`)).toBe(0);
    expect(app.spanStyle(`${where} >> id:link-count:4 >> text:3`).color).toBe("#5b5b65ff");
    expect(app.spanStyle(`${where} >> id:link-count:8 >> text:4`).color).toBe("#5b5b65ff");
    // Code ran in two rounds, as the server says with a time it was gone back into: it has a count too.
    expect(app.spanStyle(`${where} >> id:link-count:1 >> text:2`).color).toBe("#5b5b65ff");
    // A failed step has a cross of 10 in err, not a dot; the review's latest run passed, so it has none.
    const cross = app.layout(`${where} >> id:link-dot:4:failed`);
    expect(cross?.width).toBe(10);
    expect(cross?.height).toBe(10);
    // The dot's place is 8 after the text before it.
    const count = box(app, `${where} >> id:link-count:4`);
    expect((cross?.x ?? 0) - (count.x + count.width)).toBe(8);
    expect(app.count(`${where} >> id:link-dot:8:failed`)).toBe(0);
  }
  expect(app.accessibility("id:link-strip >> id:link:8")?.label).toBe("Review 4");
});

test("the runs of the shown step stand under the pills, closed at first with one line and a chevron of 14, open as all of them newest first, each 30 high; a press on a row shows that run", async () => {
  const app = await openStripWorld(runsWorld());
  await toTop(app);
  await app.waitUntil(() => !app.shows("id:link-strip"));
  await app.press("id:chat-header >> id:link:8");
  await app.waitFor("id:link-panel:review");
  // Closed: the shown run alone, with the chevron; the strip does not carry rows.
  expect(app.count("id:run:8")).toBe(1);
  expect(app.count("id:run:7")).toBe(0);
  expect(app.layout("id:run:8")?.height).toBe(30);
  expect(app.layout("id:runs-chevron")?.width).toBe(14);
  const pills = app.layout("id:chat-header >> id:links");
  const row = app.layout("id:run:8");
  expect(pills !== null && row !== null && near(row.y - (pills.y + pills.height), 12)).toBe(true);
  await app.press("id:run:8");
  expect(app.count("id:run:5")).toBe(1);
  const ys = [8, 7, 6, 5].map((number) => app.layout(`id:run:${number}`)?.y ?? Number.NaN);
  expect(ys[1] ?? 0).toBeGreaterThan(ys[0] ?? 0);
  expect(ys.every((y, index) => index === 0 || near(y - (ys[index - 1] ?? 0), 30))).toBe(true);
  expect([8, 7, 6, 5].every((number) => app.layout(`id:run:${number}`)?.height === 30)).toBe(true);
  // The shown run is ink at 500, the others mid; the findings of the others are counted, the latest says none.
  expect(app.spanStyle("id:run-result:8 >> text:no findings").color).toBe("#1a1a1eff");
  expect(app.spanStyle("id:run-result:7 >> text:5").color).toBe("#c3242cff");
    // A press on a row shows that run on the same page.
  await app.press("id:run:6");
  await app.waitUntil(() => says(app, "link-id", "t1-6"));
  expect(app.spanStyle("id:run-result:6 >> text:3").color).toBe("#c3242cff");
  // Open stays open for the step while the task is open: another step and back.
  await app.press("id:chat-header >> id:link:4");
  await app.waitUntil(() => says(app, "link-id", "t1-4"));
  expect(app.count("id:run:4")).toBe(1);
  expect(app.count("id:run:3")).toBe(0);
  await app.press("id:chat-header >> id:link:8");
  await app.waitFor("id:run:5");
  expect(app.count("id:run:7")).toBe(1);
});

test("more than five runs: the latest five and a line that says how many there are in all", async () => {
  const app = await openStripWorld(runsWorld(8));
  await toTop(app);
  await app.waitUntil(() => !app.shows("id:link-strip"));
  await app.press("id:chat-header >> id:link:12");
  await app.waitFor("id:run:12");
  await app.press("id:run:12");
  expect([12, 11, 10, 9, 8].every((number) => app.count(`id:run:${number}`) === 1)).toBe(true);
  expect(app.count("id:run:7")).toBe(0);
  expect(says(app, "runs-all", "All 8 runs")).toBe(true);
});

test("a run that begins while the runs are open leaves them open and the shown run where it is", async () => {
  const made = runsWorld();
  const after = { ...made.t1, progress: [link("code", "agent", "passed"), link("check", "exec", "passed"), link("review", "agent", "running", { runs: 5 })] };
  made.w.chatStreams.set("chat-t1", { body: "", open: true, parts: [{ delay: 60_000, body: `id: 2\ndata: ${JSON.stringify({ type: "task", task: after })}\n\n` }] });
  const app = await openStripWorld(made);
  await toTop(app);
  await app.waitUntil(() => !app.shows("id:link-strip"));
  await app.press("id:chat-header >> id:link:8");
  await app.press("id:run:8");
  await app.press("id:run:6");
  await app.waitUntil(() => says(app, "link-id", "t1-6"));
  const before = app.layout("id:run:6")?.y;
  const detail = servedDetail(made.w, "t1");
  made.w.taskDetails.set("t1", taskDetail(detail, { ...detailOf(after, { check: undefined }), chain: detail.chain, links: [...made.links, { number: 9, kind: "review", state: "open", startedAt: 7_000_000, reviewTaskId: "t1-9" }] }));
  await app.clock?.runFor(61_000);
  await app.waitUntil(() => app.count("id:run:9") === 1);
  expect(says(app, "link-count:9", "5")).toBe(true);
  expect(app.count("id:run:5")).toBe(1);
  expect(says(app, "link-id", "t1-6")).toBe(true);
  // The new run is a row at the top of the list; the shown run stays in it, one row lower, and the page is not scrolled.
  expect(app.layout("id:run:6")?.y).toBe((before ?? 0) + 30);
});

test("the rows of the Code step are its rounds: a press on the first goes to the start of that round in the chat", async () => {
  const app = await openStripWorld(runsWorld());
  await toTop(app);
  await app.waitUntil(() => !app.shows("id:link-strip"));
  // Code is shown: two rounds, the newest as the line, the first beneath it.
  expect(app.count("id:run:1:2")).toBe(1);
  await app.press("id:run:1:2");
  expect(app.count("id:run:1:1")).toBe(1);
  expect(app.layout("id:run:1:1")?.height).toBe(30);
  await app.scroll("id:messages", 100_000);
  await app.waitFor("id:link-strip");
  expect(app.count("id:link-strip >> id:runs")).toBe(0);
  expect(app.shows("id:message:m1")).toBe(false);
  await toTop(app);
  await app.press("id:run:1:1");
  await app.waitUntil(() => app.shows("id:message:m1"));
});

test("the strip's spacing and its state: nothing above the pills, 12 below, then the hairline; the state at the right end on the column's edge, its word gone when there is no room", async () => {
  const app = await openStripWorld(stripWorld());
  const strip = app.layout("id:link-strip");
  const well = app.layout("id:link-strip >> id:links:strip");
  expect(strip !== null && well !== null).toBe(true);
  if (strip === null || well === null) return;
  expect(near(well.y, strip.y)).toBe(true);
  expect(near(strip.y + strip.height - 1 - (well.y + well.height), 12)).toBe(true);
  const column = app.layout("id:message:m40");
  const icon = app.layout("id:strip-state >> id:icon:state-pending");
  const word = app.layout("id:strip-state-word");
  expect(column !== null && icon !== null && word !== null).toBe(true);
  if (column === null || icon === null || word === null) return;
  expect(near(word.x + word.width, column.x + column.width)).toBe(true);
  expect(icon.width).toBe(16);
  expect(near(well.x, column.x)).toBe(true);
  expect(app.spanStyle("id:strip-state-word >> text:Pending").color).toBe("#4d4d56ff");
  expect(app.spanStyle("id:strip-state-word >> text:Pending").fontSize).toBe(13);
  // The header: 24 above the pills, as above every block under the state line, and 12 below, before the line of the shown link.
  await toTop(app);
  await app.waitUntil(() => !app.shows("id:link-strip"));
  const top = app.layout("id:chat-header >> id:links");
  const task = app.layout("id:task");
  const line = app.layout("id:link-line");
  expect(top !== null && task !== null && line !== null).toBe(true);
  if (top === null || task === null || line === null) return;
  expect(top.y - (task.y + task.height)).toBe(24);
  const runs = app.layout("id:runs");
  expect(runs !== null && near(runs.y - (top.y + top.height), 12) && near(line.y - (runs.y + runs.height), 12)).toBe(true);
  // A narrow window with many steps: the word goes, the icon stays and the state is its name.
  const kinds = ["code", "check", "review", "lint", "docs", "build", "test", "ship"];
  const narrow = await openStripWorld(stripWorld(kinds), { time: 100_000, width: 640 });
  expect(narrow.count("id:strip-state-word")).toBe(0);
  expect(narrow.count("id:strip-state >> id:icon:state-pending")).toBe(1);
  expect(narrow.accessibility("id:strip-state")?.label).toBe("Pending");
});

test("the steps are one tab list for the keyboard (Tab enters at the shown step; the arrows, Home and End are the list's own), and a step to come is weak", async () => {
  const app = await openStripWorld(stripWorld());
  for (const where of ["id:link-strip >> id:links:strip", "id:chat-header >> id:links"]) {
    const list = app.accessibility(where);
    expect(list?.role).toBe("tablist");
    expect(list?.children?.map((tab) => [tab.role, tab.label, tab.selected])).toEqual([
      ["tab", "Code", true],
      ["tab", "Checks", false],
      ["tab", "Review", false],
    ]);
  }
  const later = await openStripWorld(stripWorld(["code", "check", "review"], 40, 2));
  expect(later.spanStyle("id:link-strip >> id:link-later:review >> text:Review").color).toBe("#5b5b65ff");
});

test("a step that ran once has its line too, without a chevron or a toggle; one that ran more than once has the chevron", async () => {
  const single = await openStripWorld(stripWorld());
  await toTop(single);
  await single.waitUntil(() => !single.shows("id:link-strip"));
  expect(single.count("id:runs >> id:run:1")).toBe(1);
  expect(single.layout("id:run:1")?.height).toBe(30);
  expect(single.count("id:runs-chevron")).toBe(0);
  await single.press("id:run:1");
  expect(single.count("id:runs-chevron")).toBe(0);
  expect(single.count("id:run:1")).toBe(1);
  const many = await openStripWorld(runsWorld());
  await toTop(many);
  await many.waitUntil(() => !many.shows("id:link-strip"));
  await many.press("id:chat-header >> id:link:8");
  await many.waitFor("id:run:8");
  expect(many.count("id:runs-chevron")).toBe(1);
});

test("a run that begins while the page is read further down moves nothing the person reads: the page goes down with the new row", async () => {
  const made = runsWorld();
  // The review the person reads is a long one.
  const links = made.links;
  const many = Array.from({ length: 40 }, () => ({ severity: "major" as const, file: "a.ts", line: 1, summary: "s", fix: "f" }));
  for (const [at, item] of links.entries()) if (item.number === 7) links[at] = { ...item, findings: many };
  const after = { ...made.t1, progress: [link("code", "agent", "passed"), link("check", "exec", "passed"), link("review", "agent", "running", { runs: 5 })] };
  made.w.chatStreams.set("chat-t1", { body: "", open: true, parts: [{ delay: 60_000, body: `id: 2\ndata: ${JSON.stringify({ type: "task", task: after })}\n\n` }] });
  const app = await openStripWorld(made);
  await toTop(app);
  await app.waitUntil(() => !app.shows("id:link-strip"));
  await app.press("id:chat-header >> id:link:8");
  await app.press("id:run:8");
  await app.press("id:run:7");
  await app.waitUntil(() => says(app, "link-id", "t1-7"));
  expect(box(app, "id:link-scroll >> id:title").y - box(app, "id:link-scroll").y).toBe(16);
  await app.scroll("id:link-scroll", 300);
  const before = app.layout("id:link-line")?.y;
  const detail = servedDetail(made.w, "t1");
  made.w.taskDetails.set("t1", taskDetail(detail, { ...detailOf(after, { check: undefined }), chain: detail.chain, links: [...links, { number: 9, kind: "review", state: "open", startedAt: 7_000_000, reviewTaskId: "t1-9" }] }));
  await app.clock?.runFor(61_000);
  await app.waitUntil(() => app.count("id:run:9") === 1);
  expect(before).toBeLessThan(65);
  expect(app.layout("id:link-line")?.y).toBe(before);
});

test("the shown step is brought into view in a narrow strip whichever way it changes: pressing the last step scrolls it into the well's view", async () => {
  const kinds = ["code", "check", "review", "lint", "docs", "build", "test", "ship", "package", "deploy", "verify", "merge"];
  const app = await openStripWorld(stripWorld(kinds), { time: 100_000, width: 640 });
  await toTop(app);
  await app.waitUntil(() => !app.shows("id:link-strip"));
  const view = app.layout("id:links-scroll");
  expect(view === null).toBe(false);
  await app.press("id:chat-header >> id:link:12");
  await app.waitUntil(() => {
    const pill = app.layout("id:chat-header >> id:link:12");
    const box = app.layout("id:links-scroll");
    return pill !== null && box !== null && pill.x + pill.width <= box.x + box.width + 0.5 && pill.x >= box.x - 0.5;
  });
  await app.press("id:chat-header >> id:link:1");
  await app.waitUntil(() => {
    const pill = app.layout("id:chat-header >> id:link:1");
    const box = app.layout("id:links-scroll");
    return pill !== null && box !== null && pill.x >= box.x - 0.5;
  });
});

test("a chain with a person's approval: the approval is one pill with its count, its rows say nothing of a result while it waits or was sent back", async () => {
  const progress = [link("Image", "agent", "passed"), link("Look", "person", "waiting", { runs: 2 })];
  const links = [
    { number: 1, kind: "Image", state: "passed", startedAt: 0, endedAt: 60_000, commit: "c1" },
    { number: 2, kind: "Look", state: "returned", returnedBy: "person", startedAt: 60_000, endedAt: 70_000 },
    { number: 3, kind: "Look", state: "open", startedAt: 70_000, asks: { result: "Two drafts.", commit: "c1", files: [] } },
  ];
  const { w } = chainWorld("pending", progress, links, { reason: "waiting for acceptance" });
  w.chainReads.set("t1/links/1/files", () => ({ body: { files: [] } }));
  const app = await openApp(w, { time: 100_000 });
  await app.press("id:nav:tasks");
  await app.press("id:open:t1");
  await app.waitFor("id:link-panel:person");
  expect(app.count("id:chat-header >> id:link:3")).toBe(1);
  expect(app.count("id:chat-header >> id:link:2")).toBe(0);
  expect(says(app, "link-count:3", "2")).toBe(true);
  expect(app.count("id:chat-header >> id:link-dot:3:now")).toBe(1);
  await app.press("id:run:3");
  expect(app.count("id:run:2")).toBe(1);
  expect(app.count("id:run-result:2")).toBe(0);
  expect(app.count("id:run-result:3")).toBe(0);
  expect(app.count("id:link-dot:2:failed")).toBe(0);
});

test("a run is red when its state says it failed and only then, for the shown run and for the others: passed with minor findings is not red and its pill has no cross", async () => {
  const minor: readonly Finding[] = [{ severity: "minor", file: "a.ts", line: 1, summary: "s", fix: "f" }, { severity: "minor", file: "a.ts", line: 2, summary: "s", fix: "f" }];
  const made = stripWorld(["code", "check", "review"], 40, 3);
  const links: TaskLink[] = [
    { number: 1, kind: "code", state: "passed", startedAt: 1_000_000, endedAt: 2_000_000, commit: "c" },
    { number: 2, kind: "review", state: "returned", returnedBy: "failure", startedAt: 3_000_000, endedAt: 3_100_000, reviewTaskId: "t1-2", commit: "c", findings: minor },
    { number: 3, kind: "review", state: "passed", startedAt: 4_000_000, endedAt: 4_100_000, reviewTaskId: "t1-3", commit: "c", findings: minor },
    { number: 4, kind: "review", state: "failed", startedAt: 5_000_000, endedAt: 5_100_000, reviewTaskId: "t1-4", commit: "c", findings: minor },
    { number: 5, kind: "review", state: "passed", startedAt: 6_000_000, endedAt: 6_100_000, reviewTaskId: "t1-5", commit: "c", findings: minor },
  ];
  made.w.taskDetails.set("t1", taskDetail(servedDetail(made.w, "t1"), { links }));
  const app = await openStripWorld(made);
  await toTop(app);
  await app.waitUntil(() => !app.shows("id:link-strip"));
  await app.press("id:chat-header >> id:link:5");
  await app.waitFor("id:run:5");
  await app.press("id:run:5");
  const red = "#c3242cff";
  const colour = (number: number): string | undefined => app.spanStyle(`id:run-result:${number} >> text:2`).color;
  // Shown, passed with findings: ink, no cross on the pill; the earlier ones by their own states.
  expect(colour(5)).toBe("#1a1a1eff");
  expect(colour(4)).toBe(red);
  expect(colour(3)).toBe("#4d4d56ff");
  expect(colour(2)).toBe(red);
  expect(app.count("id:chat-header >> id:link-dot:5:failed")).toBe(0);
  // Shown, failed with findings: red, as a shown run, and the pill shows the cross once its latest run failed.
  await app.press("id:run:4");
  await app.waitUntil(() => says(app, "link-id", "t1-4"));
  expect(colour(4)).toBe(red);
  expect(colour(3)).toBe("#4d4d56ff");
  // Shown earlier run that passed with findings: not red.
  await app.press("id:run:3");
  await app.waitUntil(() => says(app, "link-id", "t1-3"));
  expect(colour(3)).toBe("#1a1a1eff");
  expect(colour(2)).toBe(red);
});

test("the strip's state follows the task's state: a change while the strip stands in a narrow window is said in the label", async () => {
  const kinds = ["code", "check", "review", "lint", "docs", "build", "test", "ship"];
  const made = stripWorld(kinds);
  const after = { ...made.t1, state: "working", step: "work", reason: undefined };
  made.w.chatStreams.set("chat-t1", { body: "", open: true, parts: [{ delay: 60_000, body: `id: 2\ndata: ${JSON.stringify({ type: "task", task: after })}\n\n` }] });
  const app = await openStripWorld(made, { time: 100_000, width: 640 });
  expect(app.count("id:strip-state-word")).toBe(0);
  expect(app.accessibility("id:strip-state")?.label).toBe("Pending");
  await app.clock?.runFor(61_000);
  await app.waitUntil(() => app.accessibility("id:strip-state")?.label === "Working");
  expect(app.shows("id:link-strip")).toBe(true);
  expect(app.count("id:strip-state-word")).toBe(0);
  expect(app.count("id:strip-state >> id:icon:state-working")).toBe(1);
});

test("the steps still to come are tabs of the list, disabled: there for a screen reader as dimmed, a press does nothing", async () => {
  const app = await openStripWorld(stripWorld(["code", "check", "review"], 40, 1));
  for (const where of ["id:link-strip", "id:chat-header"]) {
    for (const [kind, name] of [["check", "Checks"], ["review", "Review"]] as const) {
      const later = app.accessibility(`${where} >> id:link-later:${kind}`);
      expect(later?.role).toBe("tab");
      expect(later?.disabled).toBe(true);
      expect(later?.selected).toBe(false);
      expect(later?.label).toBe(name);
    }
    expect(app.accessibility(`${where} >> id:link:1`)?.disabled).toBe(false);
  }
  const before = app.layout("id:message:m40")?.y;
  await expect(app.press("id:link-strip >> id:link-later:review")).rejects.toThrow();
  expect(app.shows("id:link-strip")).toBe(true);
  expect(app.layout("id:message:m40")?.y).toBe(before);
  expect(app.shows("id:link-panel:review")).toBe(false);
});

test("a press on the pill that is already shown changes nothing: at the end of a long chat the strip stays and the text does not move; Review and back on Code return to the place", async () => {
  const app = await openStripWorld(stripWorld());
  const at = (): number => app.layout("id:message:m40")?.y ?? Number.NaN;
  const before = at();
  expect(Number.isNaN(before)).toBe(false);
  await app.press("id:link-strip >> id:link:1");
  expect(app.shows("id:link-strip")).toBe(true);
  expect(at()).toBe(before);
  await app.press("id:link-strip >> id:link:1");
  expect(app.shows("id:link-strip")).toBe(true);
  expect(at()).toBe(before);
  await app.press("id:link-strip >> id:link:3");
  await app.waitFor("id:link-panel:review");
  await app.waitUntil(() => !app.shows("id:link-strip"));
  await app.press("id:chat-header >> id:link:1");
  await app.waitFor("id:message:m40");
  await app.waitFor("id:link-strip");
  await app.waitUntil(() => near(at(), before));
});

test("a queued task shows its steps, all still to come, and no bars; a chain is there when the task has progress, before its first link", async () => {
  const progress = [link("code", "agent", "later"), link("check", "exec", "later"), link("review", "agent", "later")];
  const { w } = chainWorld("queued", progress, [], { reason: 'queue "default" is full' });
  const app = await openApp(w, { time: 100_000 });
  await app.press("id:nav:tasks");
  await app.press("id:open:t1");
  await app.waitFor("id:chat-header");
  for (const kind of ["code", "check", "review"]) {
    expect(app.count(`id:chat-header >> id:link-later:${kind}`)).toBe(1);
    expect(app.accessibility(`id:chat-header >> id:link-later:${kind}`)?.disabled).toBe(true);
  }
  expect(app.count("id:chat-header >> id:link:1")).toBe(0);
  expect(app.count("id:chat-header >> id:link-panel:review")).toBe(0);
});

test("the cross has the word for failed as its name, and the pill's name says it: a count, then failed", async () => {
  const app = await openStripWorld(runsWorld());
  expect(app.accessibility("id:link-strip >> id:link:4")?.label).toBe("Checks 3 failed");
  expect(app.accessibility("id:link-strip >> id:link-dot:4:failed")?.label).toBe("failed");
  expect(app.accessibility("id:link-strip >> id:link:8")?.label).toBe("Review 4");
});

test("a restart of the server, then a new record: the count is the server's number, the cut-off run keeps its row with the neutral icon and no result", async () => {
  const made = stripWorld(["code", "check", "review"], 40, 3, { review: 2 });
  const detail = servedDetail(made.w, "t1");
  made.w.taskDetails.set("t1", taskDetail(detail, { links: [
    { number: 1, kind: "code", state: "passed", startedAt: 1_000_000, endedAt: 2_000_000, commit: "c" },
    { number: 2, kind: "check", state: "passed", startedAt: 2_000_000, endedAt: 2_010_000 },
    { number: 3, kind: "review", state: "returned", returnedBy: "failure", startedAt: 3_000_000, endedAt: 3_080_000, reviewTaskId: "t1-3", findings: [] },
    { number: 4, kind: "review", state: "stoppedByRestart", startedAt: 4_000_000, endedAt: 4_050_000, reviewTaskId: "t1-4" },
    { number: 5, kind: "review", state: "passed", startedAt: 5_000_000, endedAt: 5_080_000, reviewTaskId: "t1-5", findings: [] },
  ] }));
  const app = await openStripWorld(made);
  expect(app.accessibility("id:link-strip >> id:link:5")?.label).toBe("Review 2");
  expect(app.spanStyle("id:link-strip >> id:link-count:5 >> text:2").color).toBe("#5b5b65ff");
  await toTop(app);
  await app.waitUntil(() => !app.shows("id:link-strip"));
  await app.press("id:chat-header >> id:link:5");
  await app.waitFor("id:link-panel:review");
  await app.press("id:runs-chevron");
  expect(app.count("id:run:4")).toBe(1);
  expect(app.count("id:run-result:4")).toBe(0);
  expect(app.count("id:run-result:5")).toBe(1);
});

test("a task in prepare: its first step already runs in the progress but has no record, so every step is a disabled pill, in the progress's order", async () => {
  const progress = [link("code", "agent", "running", { runs: 0, failures: 0 }), link("check", "exec", "later"), link("review", "agent", "later")];
  const { w } = chainWorld("working", progress, [], { step: "prepare" });
  const app = await openApp(w, { time: 100_000 });
  await app.press("id:nav:tasks");
  await app.press("id:open:t1");
  await app.waitFor("id:chat-header");
  for (const kind of ["code", "check", "review"]) {
    expect(app.accessibility(`id:chat-header >> id:link-later:${kind}`)?.disabled).toBe(true);
  }
  expect(app.count("id:chat-header >> id:link:1")).toBe(0);
});

// --- A bot's chat is the bot's: its field and its replies carry the bot's name, not the agent's ------------------

const namedBot = (name: string) => ({ body: { bots: [bot({ name, agent: "pi" })] } });
const agentReply = message("m2", "On it.", { time: 2_000 });
const botChat = () => chat({
  agent: "pi",
  messages: [message("m1", "Status?", { from: "person", time: 1_000 }), agentReply],
  waiting: [],
});

async function openBotChat(w: World, options: { readonly languages?: string[] } = {}) {
  const app = await openApp(w, options);
  await app.waitFor("id:nav:bot:b1");
  await app.press("id:nav:bot:b1");
  await app.waitFor("id:who:m2");
  return app;
}

for (const [language, field, other] of [
  ["en-US", "Message Tech Lead…", "Message pi…"],
  ["zh-CN", "给 Tech Lead 发消息…", "给 pi 发消息…"],
] as const) {
  test(`${language}: a bot's chat names the bot in its message field, and signs its replies with its agent's mark and the bot's name`, async () => {
    const w = running();
    w.botsResponse = () => namedBot("Tech Lead");
    w.chats.set("chat-b1", botChat());
    const app = await openBotChat(w, { languages: [language] });
    expect(app.shows(`id:message-field >> text:${field}`)).toBe(true);
    expect(app.shows(`text:${other}`)).toBe(false);
    expect(app.shows("id:who:m2 >> text:Tech Lead")).toBe(true);
    expect(app.shows("id:mark:m2 >> id:agent-mark:pi")).toBe(true);
    expect(app.shows("id:mark:m2 >> text:T")).toBe(false);
    // Beside the bot's name the circle is decoration: it is not in the accessibility tree.
    expect(app.accessibility("id:mark:m2")).toBeNull();
    expect(app.shows("id:who:m2 >> text:pi")).toBe(false);
  });

  test(`${language}: a task's chat still names its agent in the field and the reply`, async () => {
    const w = running();
    const own = task("t9", "working", { title: "Agent task", owner: { type: "bot", id: "b1" } });
    w.botsResponse = () => namedBot("Tech Lead");
    w.tasks = [own];
    w.chats.set("chat-t9", { ...botChat(), id: "chat-t9", kind: "task", owner: "t9", task: own });
    const app = await openOn("tasks", w, { languages: [language] });
    await app.waitFor("id:open:t9");
    await app.press("id:open:t9");
    await app.waitFor("id:who:m2");
    expect(app.shows("id:mark:m2 >> id:agent-mark:pi")).toBe(true);
    expect(app.accessibility("id:mark:m2")).toMatchObject({ role: "image", label: "pi" });
    expect(app.shows("id:who:m2 >> text:pi")).toBe(false);
    expect(app.shows("id:who:m2 >> text:Tech Lead")).toBe(false);
    expect(app.shows(`text:${other}`)).toBe(true);
    expect(app.shows(`text:${field}`)).toBe(false);
  });
}

test("a bot renamed while its chat is open shows the new name in the field and on its replies, without a reload", async () => {
  const w = running();
  let renamed = false;
  w.botsResponse = () => namedBot(renamed ? "Architect" : "Tech Lead");
  w.chats.set("chat-b1", botChat());
  w.changeStreams = [changesAt({ after: 5_000, event: { type: "bot", bot: "b1" } })];
  const app = await openBotChat(w);
  expect(app.shows("id:who:m2 >> text:Tech Lead")).toBe(true);
  renamed = true;
  await app.clock?.runFor(6_000);
  await app.waitFor("id:who:m2 >> text:Architect");
  expect(app.shows("id:message-field >> text:Message Architect…")).toBe(true);
  expect(app.shows("id:mark:m2 >> id:agent-mark:pi")).toBe(true);
});

test("the names of the steps: the built-in kinds in the strip, the header and a later step, a project's own kind as it named it", async () => {
  const app = await openStripWorld(stripWorld(["code", "check", "review"], 40, 2));
  for (const where of ["id:link-strip", "id:chat-header"]) {
    expect(app.accessibility(`${where} >> id:link:1`)?.label).toBe("Code");
    expect(app.accessibility(`${where} >> id:link:2`)?.label).toBe("Checks");
    expect(app.accessibility(`${where} >> id:link-later:review`)?.label).toBe("Review");
    expect(app.shows(`${where} >> text:Checks`)).toBe(true);
  }
  const own = await openStripWorld(stripWorld(["code", "image", "look"], 40, 2));
  expect(own.accessibility("id:link-strip >> id:link:2")?.label).toBe("image");
  expect(own.shows("id:link-strip >> text:image")).toBe(true);
  expect(own.accessibility("id:link-strip >> id:link-later:look")?.label).toBe("look");
});

test("the names of the steps in Chinese", async () => {
  const made = stripWorld(["code", "check", "review"], 40, 3);
  made.w.files.set(SETTINGS, JSON.stringify({ askedService: true, unknown: [1], language: "zh-Hans" }));
  const app = await openStripWorld(made);
  expect([1, 2, 3].map((number) => app.accessibility(`id:link-strip >> id:link:${number}`)?.label)).toEqual(["代码", "测试", "审查"]);
});

test("in Chinese merge is 合并, and a project's own step spelled like a built-in one keeps its own spelling", async () => {
  const made = stripWorld(["code", "Review", "merge", "Merge", "look"], 40);
  made.w.files.set(SETTINGS, JSON.stringify({ askedService: true, unknown: [1], language: "zh-Hans" }));
  const app = await openStripWorld(made);
  expect([1, 2, 3, 4, 5].map((number) => app.accessibility(`id:link-strip >> id:link:${number}`)?.label)).toEqual(["代码", "Review", "合并", "Merge", "look"]);
});

test("the opened row of a chain on the Tasks page has the names of the built-in steps, merge too, and a project's own as it named it", async () => {
  const progress = [
    link("code", "agent", "passed", { startedAt: 0, endedAt: 1_000 }),
    link("check", "exec", "passed", { startedAt: 0, endedAt: 1_000 }),
    link("review", "agent", "passed", { startedAt: 0, endedAt: 1_000 }),
    link("merge", "exec", "running", { startedAt: 1_000 }),
    link("image", "agent", "later"),
  ];
  const merging = chainWorld("working", progress, [], { step: "merge" });
  const rows = await openApp(merging.w, { time: 200_000 });
  await rows.press("id:nav:tasks");
  await rows.waitFor("id:fold:t1");
  await rows.press("id:fold:t1");
  await rows.waitFor("id:links:t1");
  const names = ["Code", "Checks", "Review", "Merge", "image"];
  expect([1, 2, 3, 4, 5].map((at) => says(rows, `link-kind:t1:${at}`, names[at - 1] ?? ""))).toEqual([true, true, true, true, true]);
});

for (const language of ["en", "zh-Hans"] as const) {
  test(`a review's runs say their findings as a count: 1 finding, 2 findings, no findings, in ${language}`, async () => {
    const made = runsWorld();
    // The first review run found one thing; the others keep their counts of 3, 5 and none.
    for (const [at, one] of made.links.entries()) if (one.number === 5) made.links[at] = { ...one, findings: (one.findings ?? []).slice(0, 1) };
    if (language === "zh-Hans") made.w.files.set(SETTINGS, JSON.stringify({ askedService: true, unknown: [1], language }));
    const app = await openStripWorld(made);
    await toTop(app);
    await app.waitUntil(() => !app.shows("id:link-strip"));
    await app.press("id:chat-header >> id:link:8");
    await app.waitFor("id:run:8");
    await app.press("id:run:8");
    const words = language === "en" ? ["no findings", "5 findings", "3 findings", "1 finding"] : ["没有发现问题", "5 个问题", "3 个问题", "1 个问题"];
    for (const [number, text] of [8, 7, 6, 5].map((number, at) => [number, words[at]] as const)) {
      expect(says(app, `run-result:${number}`, text)).toBe(true);
    }
    // Red is the run's own state: the latest passed, so it stays ink.
    expect(app.spanStyle(`id:run-result:8 >> text:${words[0] ?? ""}`).color).toBe("#1a1a1eff");
  });
}

test("a bot's chat opened again from its settings keeps the bot's name, and a session's message there is signed with it, never the id", async () => {
  const w = running();
  w.botsResponse = () => namedBot("写作助手");
  const report = message("m3", "Done.", { from: "person", time: 3_000, sender: { type: "session", id: "s1" } });
  w.chats.set("chat-b1", { ...botChat(), messages: [...botChat().messages, report] });
  const app = await openOn("bot:b1", w, { width: 700 });
  await app.waitFor("id:settings:b1");
  await app.press("id:settings:b1");
  await app.waitFor("id:back");
  await app.press("id:back");
  await app.waitFor("id:message:m3");
  expect(app.shows("id:message:m3 >> text:写作助手")).toBe(true);
  expect(app.texts()).not.toContain("Bot · b1");
  expect(app.shows("id:message:m3 >> text:b1")).toBe(false);
});

test("a long bot name signs a reply on one line, cut, with the time still beside it", async () => {
  const w = running();
  w.botsResponse = () => namedBot("A very long bot name that goes on and on and on and on and on and on and on and on and on and on and on and on and on and on");
  w.chats.set("chat-b1", botChat());
  const app = await openBotChat(w);
  const name = app.layout("id:who:m2 >> text:A very long bot name that goes on and on and on and on and on and on and on and on and on and on and on and on and on and on");
  const row = app.layout("id:who:m2");
  expect(name?.height).toBe(18);
  expect((name?.x ?? 0) + (name?.width ?? 0)).toBeLessThanOrEqual((row?.x ?? 0) + (row?.width ?? 0));
  const at = new Date(2_000);
  const shown = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  expect(app.shows(`id:who:m2 >> text:${shown}`)).toBe(true);
});

// --- A turn that runs in a chat with no task shows the working line, as a task's chat does ---------------------

const turnChat = () => ({ ...botChat(), messages: [message("m1", "Status?", { from: "person", time: 1_000 })] });
const turnFrame = (id: number, data: unknown) => `id: ${id}\ndata: ${JSON.stringify(data)}\n\n`;
const readStep = { type: "item", index: 0, at: 0, item: { kind: "tool", name: "read_file", summary: "a.ts", result: "running" } };

async function openRunningBot(w: World, options: { readonly languages?: string[]; readonly reducedMotion?: boolean } = {}) {
  const app = await openOn("bot:b1", w, { time: 0, ...options });
  await app.waitFor("id:message:m1");
  return app;
}

for (const [language, thinking, reading, five, eight] of [
  ["en-US", "Thinking", "Reading", "5s", "8s"],
  ["zh-CN", "思考中", "读取", "5 秒", "8 秒"],
] as const) {
  test(`${language}: a bot's chat shows the working line while a turn runs, with the latest step's word and the turn's time`, async () => {
    const w = running();
    w.botsResponse = () => namedBot("Tech Lead");
    w.chats.set("chat-b1", turnChat());
    w.chatStreams.set("chat-b1", { body: "", open: true, parts: [{ delay: 5_000, body: turnFrame(6, readStep) }] });
    const app = await openRunningBot(w, { languages: [language] });
    await app.waitFor("id:working-line");
    expect(says(app, "working-word", thinking)).toBe(true);
    expect(says(app, "working-time", "0")).toBe(true);
    await app.clock?.runFor(5_000);
    await app.waitUntil(() => says(app, "working-word", reading));
    expect(says(app, "working-object", "a.ts")).toBe(true);
    expect(says(app, "working-time", five)).toBe(true);
    // Nothing arrives, the time goes on.
    await app.clock?.runFor(3_000);
    await app.waitUntil(() => says(app, "working-time", eight));
  });
}

test("the working dot of a turn is there, and its pulse is low in the middle of a round but stands at full with reduced motion", async () => {
  const w = running();
  w.chats.set("chat-b1", turnChat());
  const app = await openRunningBot(w);
  await app.waitFor("id:working-dot");
  // The harness shows only an animation's end, which for a round is full: the pulse the dot is bound to is read where it moves.
  for (const reducedMotion of [false, true]) {
    const pulse = await open("./pulse-check.tsx", { platform: "macos", clock: {}, reducedMotion });
    // A round is 1600 ms.
    await pulse.clock?.runFor(800);
    await pulse.press("id:read");
    await pulse.waitFor("id:value");
    const value = Number(pulse.texts().find((text) => text !== "read"));
    if (reducedMotion) expect(value).toBe(1);
    else expect(value).toBeLessThan(1);
  }
});

test("the busy Yes dot is low in the middle of a round while the dialog waits, but stands at full with reduced motion", async () => {
  for (const reducedMotion of [false, true]) {
    const app = await open("./keeprunning-check.tsx", { platform: "macos", clock: {}, reducedMotion });
    await app.press("id:keep-yes");
    await app.waitFor("id:value");
    const value = Number(app.texts().find((text) => /^\d\.\d\d$/.test(text)));
    expect(app.shows("id:keep-dot")).toBe(true);
    if (reducedMotion) expect(value).toBe(1);
    else expect(value).toBeLessThan(1);
  }
});

// The sidebar's transparency (Settings > Theme): the slider, and the ground it draws.
function withTransparency(choice: unknown, transparency: number): World {
  const w = running();
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, ...(choice === undefined ? {} : { theme: choice }), transparency }));
  return w;
}

const SLIDER = "id:transparency";

// Tab stops from the window's start to the slider's thumb on the Theme page: the sidebar's buttons, the list's items, the versions, the swatches.
const TABS_TO_TRANSPARENCY = 28;

async function toTransparency(app: Awaited<ReturnType<typeof openApp>>): Promise<void> {
  await app.press("id:nav:settings");
  await app.waitFor(SLIDER);
  for (let i = 0; i < TABS_TO_TRANSPARENCY; i++) await app.keyboard.press("tab");
}

const sliderValue = (app: Awaited<ReturnType<typeof openApp>>): string | null | undefined => app.accessibility(SLIDER)?.value;
const savedTransparency = (w: World): unknown => (JSON.parse(w.files.get(SETTINGS) ?? "{}") as { transparency?: unknown }).transparency;

test("the Transparency slider sits under the two rows of themes, with its name and its line, at 50 until the person moves it", async () => {
  const app = await openApp(themed(undefined));
  await app.press("id:nav:settings");
  await app.waitFor(SLIDER);
  const dark = app.layout("id:theme-row:dark");
  const row = app.layout("id:transparency-row");
  expect((row?.y ?? 0) >= (dark?.y ?? 0) + (dark?.height ?? 0)).toBe(true);
  expect(app.shows("id:transparency-row >> text:Transparency")).toBe(true);
  expect(app.shows("id:transparency-row >> text:How much of what is behind the window shows through the sidebar.")).toBe(true);
  expect(app.accessibility(SLIDER)?.label).toBe("Transparency");
  expect(sliderValue(app)).toBe("50%");
  // The value is not shown as text.
  expect(app.texts().some((line) => /^\d+%?$/.test(line))).toBe(false);
});

test("the Transparency slider's words in Chinese", async () => {
  const app = await openApp(themed(undefined), { languages: ["zh-CN"] });
  await app.press("id:nav:settings");
  await app.waitFor(SLIDER);
  expect(app.shows("id:transparency-row >> text:透明度")).toBe(true);
  expect(app.shows("id:transparency-row >> text:侧栏透出多少窗口后面的内容。")).toBe(true);
  expect(app.accessibility(SLIDER)?.label).toBe("透明度");
  expect(sliderValue(app)).toBe("50%");
});

for (const theme of FOUR) {
  test(`${theme.id}: with nothing saved the window's ground is the glass of today, 68% of the ground`, async () => {
    const app = await openApp(themed(theme.choice), { colorScheme: theme.scheme });
    await app.waitFor("id:nav:inbox");
    expect(app.viewStyle("id:root")?.backgroundColor).toBe(theme.glass);
    expect(app.viewStyle("id:sheet")?.backgroundColor).toBe(theme.sheet);
  });

  test(`${theme.id}: at the left end the ground is opaque, at the right end it is the wash of look C, and the sheet is the same at both`, async () => {
    const left = await openApp(withTransparency(theme.choice, 0), { colorScheme: theme.scheme });
    await left.waitFor("id:nav:inbox");
    expect(left.viewStyle("id:root")?.backgroundColor).toBe(theme.ground);
    expect(left.viewStyle("id:sheet")?.backgroundColor).toBe(theme.sheet);
    const right = await openApp(withTransparency(theme.choice, 100), { colorScheme: theme.scheme });
    await right.waitFor("id:nav:inbox");
    expect(right.viewStyle("id:root")?.backgroundColor).toBe(theme.wash);
    expect(right.viewStyle("id:sheet")?.backgroundColor).toBe(theme.sheet);
  });
}

test("the arrows move the slider by one and Home and End to its ends, the window follows at once and desktop.json keeps the value", async () => {
  const w = themed(undefined);
  const app = await openApp(w);
  await toTransparency(app);
  await app.keyboard.press("right");
  expect(sliderValue(app)).toBe("51%");
  for (let i = 0; i < 9; i++) await app.keyboard.press("right");
  expect(sliderValue(app)).toBe("60%");
  // Right of the default the wash thins at once: its alpha falls under today's 68%.
  expect(app.viewStyle("id:root")?.backgroundColor).toBe("#eaeaeea7");
  for (let i = 0; i < 11; i++) await app.keyboard.press("left");
  expect(sliderValue(app)).toBe("49%");
  // Left of the default the ground only gets more opaque.
  expect(app.viewStyle("id:root")?.backgroundColor).toBe("#e7e7ecb0");
  await app.keyboard.press("home");
  expect(app.viewStyle("id:root")?.backgroundColor).toBe(FOUR[0].ground);
  await app.waitUntil(() => savedTransparency(w) === 0);
  await app.keyboard.press("end");
  expect(app.viewStyle("id:root")?.backgroundColor).toBe(FOUR[0].wash);
  await app.waitUntil(() => savedTransparency(w) === 100);
  // desktop.json keeps what else it holds.
  expect(JSON.parse(w.files.get(SETTINGS) ?? "{}")).toMatchObject({ askedService: true, transparency: 100 });
});

test("a saved transparency is read before the window draws, and a broken one is the default", async () => {
  const saved = await openApp(withTransparency(undefined, 100));
  expect(saved.viewStyle("id:root")?.backgroundColor).toBe(FOUR[0].wash);
  const broken = await openApp(withTransparency(undefined, 250));
  expect(broken.viewStyle("id:root")?.backgroundColor).toBe(FOUR[0].glass);
});

// --- The app's icon (Settings > App icon) ------------------------------------

const LOOKS = ["light", "dark", "paper", "paper-dark"] as const;
type Look = (typeof LOOKS)[number];

const PICTURES = { light: lightIcon, dark: darkIcon, paper: paperIcon, "paper-dark": paperDarkIcon };

/** The look whose file a picture is, told by the file's own bytes. */
async function lookOf(picture: readonly number[] | undefined): Promise<Look | undefined> {
  for (const look of LOOKS) {
    const file = new Uint8Array(await (await fetch(PICTURES[look].url)).arrayBuffer());
    if (picture !== undefined && file.length === picture.length && file.every((byte, at) => byte === picture[at])) return look;
  }
  return undefined;
}

function withAppIcon(appIcon: unknown): World {
  const w = running();
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, unknown: [1], ...(appIcon === undefined ? {} : { appIcon }) }));
  return w;
}

async function toAppIcons(app: Awaited<ReturnType<typeof openApp>>): Promise<void> {
  await app.press("id:nav:settings");
  await app.press("id:section:appIcon:item");
  await app.waitFor("id:app-icons");
}

const chosenLooks = (app: Awaited<ReturnType<typeof openApp>>): readonly Look[] => LOOKS.filter((look) => app.accessibility(`id:app-icon:${look}`)?.checked === "true");

test("Settings > App icon offers Light, Dark, Paper and Paper dark, each with its picture, and Dark is chosen at first", async () => {
  const app = await openApp(withAppIcon(undefined));
  await toAppIcons(app);
  expect(app.shows("id:section:appIcon:item >> text:App icon")).toBe(true);
  expect(app.shows("id:section:app-icon >> text:App icon")).toBe(true);
  expect(app.accessibility("id:app-icons")?.label).toBe("App icon");
  const names = ["Light", "Dark", "Paper", "Paper dark"];
  for (const [at, look] of LOOKS.entries()) {
    expect(app.accessibility(`id:app-icon:${look}`)?.label).toBe(names[at]);
    expect(app.shows(`id:app-icon:${look} >> text:${names[at] ?? ""}`)).toBe(true);
    expect(app.layout(`id:app-icon-picture:${look}`)?.width).toBe(72);
  }
  expect(chosenLooks(app)).toEqual(["dark"]);
  expect(app.texts().some((text) => text.includes("Follow the theme"))).toBe(false);
});

test("the words of App icon in Chinese", async () => {
  const app = await openApp(withAppIcon(undefined), { languages: ["zh-CN"] });
  await toAppIcons(app);
  expect(app.shows("id:section:app-icon >> text:应用图标")).toBe(true);
  expect(LOOKS.map((look) => app.accessibility(`id:app-icon:${look}`)?.label)).toEqual(["浅色", "深色", "纸张", "纸张深色"]);
});

test("choosing a look changes the running app's icon at once and desktop.json keeps it with every other key", async () => {
  const w = withAppIcon(undefined);
  const app = await openApp(w);
  await app.waitUntil(() => w.icons.length === 1);
  expect(await lookOf(w.icons[0])).toBe("dark");
  await toAppIcons(app);
  for (const look of ["light", "paper", "paper-dark", "dark"] as const) {
    const before = w.icons.length;
    await app.press(`id:app-icon:${look}`);
    expect(chosenLooks(app)).toEqual([look]);
    await app.waitUntil(() => w.icons.length === before + 1);
    expect(await lookOf(w.icons.at(-1))).toBe(look);
    await app.waitUntil(() => JSON.parse(w.files.get(SETTINGS) ?? "{}").appIcon === look);
  }
  expect(JSON.parse(w.files.get(SETTINGS) ?? "{}")).toEqual({ setupDone: ["local"], askedService: true, unknown: [1], appIcon: "dark" });
});

test("the saved look is the running app's icon from every start, and an unknown one is dark", async () => {
  for (const [saved, shown] of [["paper", "paper"], ["theme", "dark"]] as const) {
    const w = withAppIcon(saved);
    const app = await openApp(w);
    await app.waitUntil(() => w.icons.length === 1);
    expect(await lookOf(w.icons[0])).toBe(shown);
    await toAppIcons(app);
    expect(chosenLooks(app)).toEqual([shown]);
  }
});

test("an icon the system refuses keeps the choice and the app goes on", async () => {
  const w = withAppIcon("light");
  w.iconFails = true;
  const app = await openApp(w);
  await toAppIcons(app);
  await app.press("id:app-icon:paper");
  await app.waitUntil(() => JSON.parse(w.files.get(SETTINGS) ?? "{}").appIcon === "paper");
  expect(chosenLooks(app)).toEqual(["paper"]);
});

test("App icon is for macOS: on another system Settings has no such section and no icon is set", async () => {
  const w = withAppIcon("light");
  const app = await openApp(w, { platform: "linux" });
  await app.press("id:nav:settings");
  await app.waitFor("id:section:theme:item");
  expect(app.shows("id:section:appIcon:item")).toBe(false);
  expect(w.icons).toEqual([]);
});

// --- Motion: a menu that closes ------------------------------------------------------------------------------------------------
// (The other rows of the table are in motion.test.tsx, on the Tasks page, and in the chat page's tests.)

for (const reducedMotion of [false, true]) {
  test(`motion, a menu that closes (reduced motion ${reducedMotion ? "on" : "off"}): the choice is made at once; the list goes with its fade (100 ms) and takes no press, and with reduced motion nsh lets it go at once`, async () => {
    const w = fontsFile();
    const app = await openFonts(w, { reducedMotion });
    await app.press("id:family:reading");
    await app.press("role:option[Newsreader]");
    await app.waitUntil(() => JSON.stringify(saved(w).fonts) === JSON.stringify({ reading: { family: "Newsreader" } }));
    // Reduced motion: nsh runs no transition, so the list is gone as it is chosen; else it stays for its fade.
    expect(app.shows("role:option[Newsreader]")).toBe(!reducedMotion);
    if (!reducedMotion) {
      // During the fade the list takes no press: a press on an option (or on the row behind it) is refused, no choice is made, and the
      // control behind it opens nothing and takes no focus. (The headless harness has no `focused` for a view: what a press that reached it would do is read instead.)
      await expect(app.press("role:option[Geist]")).rejects.toMatchObject({ code: "ERR_NSH_TEST_COVERED" });
      expect(saved(w).fonts).toEqual({ reading: { family: "Newsreader" } });
      expect(app.accessibility("id:family:code")?.expanded).toBe(false);
      expect(app.accessibility("id:family:reading")?.expanded).toBe(false);
      await app.clock?.runFor(MOTION_MS.popupOut);
    } else {
      // Reduced motion: the list is gone at once, so the next control takes a press at once.
      await app.press("id:family:code");
      expect(app.accessibility("id:family:code")?.expanded).toBe(true);
    }
    if (!reducedMotion) expect(app.shows("role:option[Newsreader]")).toBe(false);
    if (!reducedMotion) {
      await app.press("id:family:code");
      expect(app.accessibility("id:family:code")?.expanded).toBe(true);
    }
  });
}

// 261220-npfg: the toolbar of the chat-style pages stands on the text's 32 edge, by what is seen at each end.
// The board's numbers, written out here and not read from the code that draws them.
const TOOLBAR_SIDE = 32;
const ICON_END_SHIFT = -10;
const toolbarLeft = (): number => 32;
type TestApp = Awaited<ReturnType<typeof openApp>>;

/** A task with a short chat, open from the Tasks page. */
function chatOfTask(state: TaskState, extra: Partial<TaskSummary> = {}): World {
  const w = running();
  const opened = task("t1", state, { title: "Short title", reason: "waiting for acceptance", ...extra });
  w.tasks = [opened];
  w.chats.set("chat-t1", chat({
    id: "chat-t1",
    kind: "task",
    owner: "t1",
    task: opened,
    messages: [message("m1", "Start.", { from: "person", time: 1_000_000 })],
    lastEventId: "1",
  }));
  w.taskDetails.set("t1", taskDetail(opened));
  return w;
}

/** A box's left x from the left edge of the pane, and its right end from the pane's right edge (negative inside). */
function inPane(app: TestApp, pane: string, id: string): { readonly x: number; readonly right: number } {
  const box = app.layout(id);
  const area = app.layout(pane);
  if (box === null || area === null) throw new Error(`no layout for ${id} in ${pane}`);
  const border = pane === "id:sheet" ? 1 : 0;
  return { x: box.x - area.x - border, right: box.x + box.width - (area.x + area.width - border) };
}

async function openTaskPage(state: TaskState, width: number, extra: Partial<TaskSummary> = {}): Promise<TestApp> {
  const app = await openApp(chatOfTask(state, extra), { width });
  await app.waitFor("id:nav:tasks");
  await app.press("id:nav:tasks");
  await app.waitFor("id:open:t1");
  await app.press("id:open:t1");
  await app.waitFor("id:toolbar");
  return app;
}

test("Inbox right pane: the breadcrumb starts at 32 and the Done pill ends at 32, narrower and wider than 824", async () => {
  for (const [width, under] of [[1100, true], [1500, false]] as const) {
    const app = await openApp(inboxDetail(), { width });
    await app.waitFor("id:done:t1");
    expect((app.layout("id:detail")?.width ?? 0) < 824).toBe(under);
    expect(inPane(app, "id:detail", "id:crumb").x).toBe(toolbarLeft());
    expect(inPane(app, "id:detail", "id:done:t1").right).toBe(-TOOLBAR_SIDE);
  }
});

const centreY = (box: { readonly y: number; readonly height: number } | null): number => {
  if (box === null) throw new Error("no layout");
  return box.y + box.height / 2;
};

test("the list column's name row is the toolbar's 56 high and its text is centred on the breadcrumb's, in the Inbox", async () => {
  const app = await openApp(inboxDetail(), { width: 1500 });
  await app.waitFor("id:done:t1");
  expect(app.layout("id:list-head")?.height).toBe(56);
  expect(app.layout("id:list-head")?.y).toBe(app.layout("id:list")?.y);
  expect(centreY(app.layout("id:list >> text:Inbox"))).toBe(centreY(app.layout("id:crumb")));
  expect(centreY(app.layout("id:list-head"))).toBe(centreY(app.layout("id:crumb")));
});

test("a list row has 12 on all four sides, and its steps line stands 8 under the line above; the row title is 14", async () => {
  const id = "id:row:question:chat-t1:q1";
  const app = await openApp(inboxDetail(), { width: 1500 });
  await app.waitFor(id);
  const row = app.layout(id);
  const title = app.layout(`${id} >> id:row-title-line`);
  const line = app.layout(`${id} >> id:row-line`);
  const foot = app.layout(`${id} >> id:row-foot`);
  if (row === null || title === null || line === null || foot === null) throw new Error("no layout");
  expect(title.x - row.x).toBe(12);
  expect(title.y - row.y).toBe(12);
  expect(row.x + row.width - (title.x + title.width)).toBe(12);
  expect(row.y + row.height - (foot.y + foot.height)).toBe(12);
  expect(foot.y - (line.y + line.height)).toBe(8);
  expect(app.layout(`${id} >> id:row-title-line >> text:A task with a long reason`)?.height).toBe(20);
  expect(app.spanStyle(`${id} >> id:row-title-line >> text:A task with a long reason`).fontSize).toBe(14);
});

test("the Tasks page's content starts 32 from the sheet's left edge and a group heading has 24 above it", async () => {
  for (const width of [1000, 1250]) {
    const w = running();
    w.tasks = [task("t1", "pending"), task("t3", "working", { step: "check" })];
    const app = await openOn("tasks", w, { width });
    await app.waitFor("id:task:t3");
    expect(inPane(app, "id:sheet", "id:title").x).toBe(32);
    expect(inPane(app, "id:sheet", "id:group:pending >> text:Pending").x).toBe(32 + 4);
    const well = app.layout("id:well:group:pending");
    const group = app.layout("id:group:working");
    const heading = app.layout("id:group:working >> text:Working");
    if (well === null || group === null || heading === null) throw new Error("no layout");
    expect(group.y).toBe(well.y + well.height);
    // The heading's row has 24 above it: the higher of its two texts (the words, the count) starts there.
    const count = app.layout("id:group:working >> text:1");
    if (count === null) throw new Error("no layout");
    expect(Math.min(heading.y, count.y) - group.y).toBe(24);
  }
});

test("Inbox right pane in the narrow layout is not changed: the back button at 13, the Done pill 12 from the edge", async () => {
  const app = await openApp(inboxDetail(), { width: 640 });
  await app.waitFor("id:row:question:chat-t1:q1");
  await app.press("id:row:question:chat-t1:q1");
  await app.waitFor("id:back");
  expect(inPane(app, "id:detail", "id:back").x).toBe(13);
  expect(inPane(app, "id:detail", "id:done:t1").right).toBe(-12);
});

test("an opened task and Chat: the back chevron's box starts at 32, the three dots and the Done pill end at 32, narrower and wider than 824", async () => {
  for (const [width, under] of [[1000, true], [1500, false]] as const) {
    const working = await openTaskPage("working", width);
    await working.waitFor("id:more:t1");
    expect((((working.layout("id:sheet")?.width ?? 0) - 2) < 824)).toBe(under);
    expect(inPane(working, "id:sheet", "id:back >> id:icon:left").x).toBe(TOOLBAR_SIDE);
    expect(inPane(working, "id:sheet", "id:more:t1").right).toBe(-TOOLBAR_SIDE - ICON_END_SHIFT);
    // The 16 point icon stands 7 inside the 30 wide circle: its box ends 29 from the edge, the dots in it a little short of 32.
    expect(inPane(working, "id:sheet", "id:more:t1 >> id:icon:more").right).toBe(-TOOLBAR_SIDE - ICON_END_SHIFT - 7);
    const pending = await openTaskPage("pending", width);
    await pending.waitFor("id:done:t1");
    expect(inPane(pending, "id:sheet", "id:done:t1").right).toBe(-TOOLBAR_SIDE);
    // The dots are shifted only when they stand last: with Done after them (a task at its review) they sit the 6 point gap left of it.
    const review = await openTaskPage("working", width, { step: "review" });
    await review.waitFor("id:toolbar >> id:done:t1");
    const dots = review.layout("id:toolbar >> id:more:t1");
    const done = review.layout("id:toolbar >> id:done:t1");
    if (dots === null || done === null) throw new Error("no layout");
    expect(done.x - (dots.x + dots.width)).toBe(6);
  }
});

test("an opened task in the narrow layout: the back button's box at 13, the Done pill 12 from the edge", async () => {
  const app = await openTaskPage("pending", 640);
  await app.waitFor("id:back");
  expect(inPane(app, "id:sheet", "id:back").x).toBe(13);
  expect(inPane(app, "id:sheet", "id:done:t1").right).toBe(-12);
});

test("a bot's chat: the name starts at 32 and its menu ends at 32, as the task's menu, narrower and wider than 824", async () => {
  for (const width of [1000, 1500]) {
    const app = await openApp(running(), { width });
    await app.waitFor("id:nav:bot:b1");
    await app.press("id:nav:bot:b1");
    await app.waitFor("id:bot-menu:b1");
    expect(inPane(app, "id:detail", "id:crumb").x).toBe(TOOLBAR_SIDE);
    expect(inPane(app, "id:detail", "id:bot-menu:b1").right).toBe(-TOOLBAR_SIDE - ICON_END_SHIFT);
  }
});

test("the scrolled top bar of a task with the steps strip pages: the chevron's box starts at 32 and the Done pill ends at 32, narrower and wider than 824", async () => {
  for (const [width, under] of [[1000, true], [1500, false]] as const) {
    const { app } = await openScrolled(width);
    expect((((app.layout("id:sheet")?.width ?? 0) - 2) < 824)).toBe(under);
    expect(inPane(app, "id:sheet", "id:toolbar >> id:back >> id:icon:left").x).toBe(TOOLBAR_SIDE);
    expect(inPane(app, "id:sheet", "id:toolbar >> id:done:261217-xpwm").right).toBe(-TOOLBAR_SIDE);
  }
});

test("the Tasks table drops its model column exactly when the room beside the 32 padding is under 756: the window is 1058 wide, not 1057", async () => {
  for (const [width, shown] of [[1058, true], [1057, false]] as const) {
    const w = running();
    w.tasks = [task("t1", "pending", { model: "anthropic/claude-sonnet-4" })];
    const app = await openOn("tasks", w, { width });
    await app.waitFor("id:task:t1");
    expect(app.shows("id:col-model:t1")).toBe(shown);
    expect(app.shows("id:col-id:t1")).toBe(true);
  }
});

test("the Tasks page and the empty Inbox have 24 above their title and 32 at the sides", async () => {
  const w = running();
  w.tasks = [task("t1", "pending")];
  const app = await openApp(w, { width: 1250 });
  await app.waitFor("id:inbox-empty");
  const top = (page: string): number => {
    const scroll = app.layout(page);
    const title = app.layout("id:title");
    if (scroll === null || title === null) throw new Error("no layout");
    return title.y - scroll.y;
  };
  expect(top("id:inbox-empty-scroll")).toBe(24);
  expect(inPane(app, "id:sheet", "id:title").x).toBe(32);
  await app.press("id:nav:tasks");
  await app.waitFor("id:task:t1");
  // The title is centred in a row with the filter, which is the taller: the row's top is the higher of the two.
  const filter = app.layout("id:tasks-filter");
  const scroll = app.layout("id:tasks-scroll");
  if (filter === null || scroll === null) throw new Error("no layout");
  expect(Math.min(filter.y, scroll.y + top("id:tasks-scroll")) - scroll.y).toBe(24);
  expect(inPane(app, "id:sheet", "id:title").x).toBe(32);
});

test("the Transparency slider is for macOS: on another system the Theme page has none and the ground stays solid", async () => {
  const app = await openApp(themed(undefined), { platform: "linux" });
  await app.press("id:nav:settings");
  await app.waitFor("id:theme-row:dark");
  expect(app.shows(SLIDER)).toBe(false);
  expect(app.shows("id:transparency-row")).toBe(false);
  expect(app.viewStyle("id:root")?.backgroundColor).toBe(FOUR[0].ground);
});

// A bot's page and its topics (boards BotColumn and its kin; BotTopic, BotTopicNew, BotTopicsAll).
const topic = (n: number, title: string | undefined, lastAt: number, extra: Record<string, unknown> = {}) => ({
  chat: `bot-b1.topic-${n}`,
  bot: "b1",
  ...(title === undefined ? {} : { title }),
  lastLine: `last of ${n}`,
  lastAt,
  fromTelegram: false,
  closed: false,
  ...extra,
});

function topicWorld(): World {
  const w = running();
  w.topics = [
    topic(4, "Tea", 20),
    topic(1, "Release notes", 50),
    topic(2, "Morning merges", 40, { fromTelegram: true, chat: "bot-b1.telegram-555-7" }),
    topic(5, "Old laptop", 60, { closed: true }),
    topic(3, "Reading list", 30),
  ];
  for (const id of ["bot-b1.topic-1", "bot-b1.telegram-555-7", "bot-b1.topic-3", "bot-b1.topic-4", "bot-b1.topic-5", "bot-b1.topic-6"]) {
    w.chats.set(id, chat({ id, lastEventId: "1" }));
  }
  return w;
}

const yOf = (app: { layout(selector: string): { y: number } | null }, id: string): number => app.layout(`id:${id}`)?.y ?? -1;

const T1 = "bot-row:topic:bot-b1.topic-1";
const TG = "bot-row:topic:bot-b1.telegram-555-7";

/** Whether the rows stand one under another, in this order. */
function expectInOrder(app: { layout(selector: string): { y: number } | null }, rows: readonly string[]): void {
  const at = rows.map((row) => yOf(app, row));
  expect(at.every((y) => y >= 0)).toBe(true);
  expect(at).toEqual([...at].sort((a, b) => a - b));
}

/** A repeating task of bot b1 as the list of scheduled tasks and the bot's page hold it. */
const repeating = (extra: Record<string, unknown> = {}) => ({
  id: "s1",
  title: "Morning merges check",
  owner: { type: "bot", id: "b1" },
  start: { type: "every", everyMs: 86_400_000 },
  paused: true,
  confirmed: true,
  runCount: 0,
  failedCount: 0,
  runs: [],
  ...extra,
});

/** The server's page of the bot with this repeating task and, if given, its run that waits. */
function withScheduled(w: World, waiting?: unknown): World {
  w.scheduled = [repeating()];
  w.botPage = () => ({ body: { ...botPageOf(w), scheduled: [{ scheduled: repeating(), ...(waiting === undefined ? {} : { waiting }) }] } });
  return w;
}

test("a bot's page is a column beside its chat: Main, Tasks, Topics, Scheduled; the sidebar holds no topic", async () => {
  const w = withScheduled(topicWorld());
  w.tasks = [task("t2", "working", { title: "Keep going", owner: { type: "bot", id: "b1" } })];
  const app = await openOn("bot:b1", w);
  await app.waitFor("id:bot-column >> id:bot-row:scheduled:s1");
  const rows = ["bot-row:main", "group:tasks", "bot-row:task:t2", "group:topics", T1, TG, "bot-row:topic:bot-b1.topic-3", "bot-row:topic:bot-b1.topic-4", "bot-row:all-topics", "group:scheduled", "bot-row:scheduled:s1"];
  expectInOrder(app, rows);
  expect(app.shows("id:bot-row:main >> text:Main")).toBe(true);
  expect(app.accessibility("id:bot-row:main")?.selected).toBe(true);
  expect(app.shows("id:group:topics >> text:4")).toBe(true);
  expect(app.shows("id:bot-row:topic:bot-b1.topic-5")).toBe(false);
  // The topic that came from Telegram has the paper plane, named for a screen reader.
  expect(app.accessibility(`id:telegram:${TG}`)?.label).toBe("From Telegram");
  expect(app.shows(`id:telegram:${T1}`)).toBe(false);
  expect(app.shows("id:sidebar >> text:Release notes")).toBe(false);
  expect(app.shows("id:sidebar >> text:All topics")).toBe(false);
});

test("a bot's page gives the first row room for its selected border", async () => {
  const w = topicWorld();
  const app = await openOn("bot:b1", w);
  await app.waitFor("id:bot-column >> id:bot-row:main");
  const scroll = app.layout("id:bot-column-scroll");
  const first = app.layout("id:bot-row:main");
  expect(scroll !== null && first !== null).toBe(true);
  if (scroll === null || first === null) return;
  expect(first.y - scroll.y).toBeGreaterThanOrEqual(2);
});

test("a bot with no task and no repeating task shows Main and Topics only, with the plus and the line of what a topic is", async () => {
  const w = running();
  const app = await openOn("bot:b1", w);
  await app.waitFor("id:topics-none");
  expect(app.texts()).toContain("A topic is a chat of its own. Scout keeps the same memory and tools in every topic.");
  expect(app.shows("id:new-topic")).toBe(true);
  expect(app.shows("id:group:tasks")).toBe(false);
  expect(app.shows("id:group:scheduled")).toBe(false);
  expect(app.shows("id:bot-row:all-topics")).toBe(false);
});

test("three tasks are shown, the ones that wait for the person first, and the rest open in place behind one row", async () => {
  const w = topicWorld();
  const own = (id: string, state: TaskState, at: number) => task(id, state, { title: `task ${id}`, updatedAt: at, owner: { type: "bot", id: "b1" } });
  w.tasks = [own("a", "working", 5), own("b", "queued", 4), own("c", "pending", 1), own("d", "working", 3), own("e", "working", 2), own("f", "done", 9)];
  const app = await openOn("bot:b1", w);
  await app.waitFor("id:bot-row:more >> text:+2");
  expectInOrder(app, ["bot-row:task:c", "bot-row:task:a", "bot-row:task:b", "bot-row:more", "group:topics"]);
  expect(app.shows("id:bot-row:task:d")).toBe(false);
  expect(app.shows("id:bot-row:task:f")).toBe(false);
  expect(app.shows("id:group:tasks >> text:5")).toBe(true);
  await app.press("id:bot-row:more");
  await app.waitFor("id:bot-row:task:e");
  expect(app.shows("id:bot-row:more")).toBe(false);
  expectInOrder(app, ["bot-row:task:b", "bot-row:task:d", "bot-row:task:e", "group:topics"]);
});

test("a press on a row changes what is beside the column, which keeps its place", async () => {
  const w = topicWorld();
  w.topics = Array.from({ length: 20 }, (_, index) => topic(index + 10, `topic ${index + 10}`, 100 - index));
  for (let n = 10; n < 30; n += 1) w.chats.set(`bot-b1.topic-${n}`, { id: `bot-b1.topic-${n}`, kind: "bot", owner: "b1", agent: "claude", messages: [], questions: [], answered: [], lastEventId: "1" });
  const app = await openApp(w);
  await app.press("id:nav:bot:b1");
  await app.waitFor("id:bot-row:all-topics");
  await app.scroll("id:bot-column-scroll", 400);
  await app.waitUntil(() => yOf(app, "bot-row:main") < 0);
  const before = yOf(app, "bot-row:topic:bot-b1.topic-20");
  await app.press("id:bot-row:topic:bot-b1.topic-20");
  await app.waitFor("id:topic:bot-b1.topic-20");
  expect(app.accessibility("id:bot-row:topic:bot-b1.topic-20")?.selected).toBe(true);
  expect(yOf(app, "bot-row:topic:bot-b1.topic-20")).toBe(before);
  expect(app.shows("id:bot-column")).toBe(true);
});

test("a task's row opens its chat beside the column, and the bot's name goes back", async () => {
  const w = topicWorld();
  const own = task("t2", "working", { title: "Keep going", owner: { type: "bot", id: "b1" } });
  w.tasks = [own];
  w.chats.set("chat-t2", { id: "chat-t2", kind: "task", owner: "t2", agent: "claude", task: own, messages: [{ id: "m1", from: "person", text: "Go", attachments: [], time: 1 }], questions: [], answered: [], lastEventId: "1" });
  const app = await openOn("bot:b1", w);
  await app.press("id:bot-row:task:t2");
  await app.waitFor("id:detail >> id:message:m1");
  expect(app.shows("id:bot-column")).toBe(true);
  expect(app.accessibility("id:bot-row:task:t2")?.selected).toBe(true);
  expect(app.shows("id:back")).toBe(false);
  await app.press("id:crumb-bot");
  await app.waitFor("id:bot-menu:b1");
  expect(app.accessibility("id:bot-row:main")?.selected).toBe(true);
});

test("a repeating task's row says Paused and the run that waits, and opens its page beside the column", async () => {
  const w = withScheduled(topicWorld(), task("r1", "pending", { owner: { type: "bot", id: "b1" } }));
  const app = await openOn("bot:b1", w);
  await app.waitFor("id:bot-row:scheduled:s1");
  expect(app.shows("id:bot-row:scheduled:s1 >> text:Paused")).toBe(true);
  expect(app.shows("id:result:s1 >> text:waiting for you")).toBe(true);
  expect(app.shows("id:bot-row:task:r1")).toBe(false);
  await app.press("id:bot-row:scheduled:s1");
  await app.waitFor("id:detail >> id:crumb-bot");
  expect(app.shows("id:bot-column")).toBe(true);
  expect(app.accessibility("id:bot-row:scheduled:s1")?.selected).toBe(true);
  // The bot's name stands where it does over its other pages: the page draws no sheet of its own in the bot's.
  expect(inPane(app, "id:detail", "id:crumb").x).toBe(TOOLBAR_SIDE);
});

test("the plus of Topics makes a topic and opens it: the bot, New topic, and what a topic is", async () => {
  const w = topicWorld();
  const app = await openOn("bot:b1", w);
  await app.waitFor("id:new-topic");
  expect(app.accessibility("id:new-topic")?.label).toBe("New topic");
  await app.press("id:new-topic");
  await app.waitFor("id:topic:bot-b1.topic-6");
  expect(w.topicCalls).toEqual(["make b1 {}"]);
  await app.waitFor("id:topic-empty");
  expect(app.texts()).toContain("A topic is a chat of its own. Scout keeps the same memory and tools in every topic.");
  expect(app.shows("id:topic-empty >> text:New topic")).toBe(true);
  expect(app.accessibility("id:crumb-bot")?.label).toBe("Scout");
  expect(app.accessibility("id:topic-title")?.name).toBe("New topic");
  // The new topic is the most recently used: it stands first, and it is the open page.
  await app.waitFor("id:bot-row:topic:bot-b1.topic-6");
  expectInOrder(app, ["bot-row:topic:bot-b1.topic-6", T1]);
  expect(app.accessibility("id:bot-row:topic:bot-b1.topic-6")?.selected).toBe(true);
});

test("a topic's page: the bot and the topic in the toolbar, From Telegram, and the menu's Rename in place and Close topic", async () => {
  const w = topicWorld();
  const app = await openOn("bot:b1", w);
  await app.press(`id:${TG}`);
  await app.waitFor("id:topic:bot-b1.telegram-555-7");
  expect(app.accessibility("id:crumb-bot")?.label).toBe("Scout");
  expect(app.accessibility("id:topic-title")?.name).toBe("Morning merges");
  expect(app.shows("id:topic-from-telegram >> text:From Telegram")).toBe(true);
  // Rename edits the title in place, with Cancel and Save; Cancel leaves it as it was.
  await app.press("id:topic-menu:bot-b1.telegram-555-7");
  await app.press("id:topic-menu:bot-b1.telegram-555-7:rename");
  await app.waitFor("id:rename-input");
  expect(app.value("id:rename-input")).toBe("Morning merges");
  expect(app.texts()).toContain("Cancel");
  expect(app.texts()).toContain("Save");
  await app.press("id:rename-cancel");
  await app.waitFor("id:rename-input", { state: "gone" });
  expect(w.topicCalls).toEqual([]);
  await app.press("id:topic-menu:bot-b1.telegram-555-7");
  await app.press("id:topic-menu:bot-b1.telegram-555-7:rename");
  await app.waitFor("id:rename-input");
  await app.clear("id:rename-input");
  await app.type("id:rename-input", "Merges");
  await app.press("id:rename-save");
  await app.waitFor("id:rename-input", { state: "gone" });
  expect(w.topicCalls).toEqual(['rename bot-b1.telegram-555-7 {"title":"Merges"}']);
  await app.waitFor("id:toolbar >> text:Merges");
  await app.waitFor(`id:${TG} >> text:Merges`);
  // Close topic: it leaves the list, and the bot's own chat opens.
  await app.press("id:topic-menu:bot-b1.telegram-555-7");
  await app.press("id:topic-menu:bot-b1.telegram-555-7:close");
  await app.waitFor(`id:${TG}`, { state: "gone" });
  expect(w.topicCalls.at(-1)).toBe("close bot-b1.telegram-555-7");
  await app.waitFor("id:settings:b1");
});

test("a topic's row has its menu under the pointer: Rename opens the title in edit, and Close topic takes the row away", async () => {
  const w = topicWorld();
  const app = await openOn("bot:b1", w);
  await app.waitFor(`id:${TG}`);
  expect(app.shows(`id:menu:${TG}`)).toBe(false);
  await app.hover(`id:${TG}`);
  await app.waitFor(`id:menu:${TG}`);
  await app.press(`id:menu:${TG}`);
  await app.waitFor(`id:menu:${TG}:rename`);
  expect(app.texts()).toContain("Rename");
  expect(app.texts()).toContain("Close topic");
  await app.press(`id:menu:${TG}:rename`);
  await app.waitFor("id:rename-input");
  expect(app.value("id:rename-input")).toBe("Morning merges");
  await app.press("id:rename-cancel");
  await app.hover(`id:${T1}`);
  await app.press(`id:menu:${T1}`);
  await app.press(`id:menu:${T1}:close`);
  await app.waitFor(`id:${T1}`, { state: "gone" });
  expect(w.topicCalls).toEqual(["close bot-b1.topic-1"]);
  // The open page is another topic: it stays.
  expect(app.shows("id:topic:bot-b1.telegram-555-7")).toBe(true);
});

for (const end of ["rename-cancel", "rename-save"]) {
  test(`Rename from a row's menu opens the field again on the same topic after ${end}, and it stays shut until asked`, async () => {
    const w = topicWorld();
    w.changeStreams = [changesAt({ after: 5_000, event: { type: "bot", bot: "b1" } })];
    const app = await openOn("bot:b1", w);
    await app.waitFor(`id:${T1}`);
    const rename = async (): Promise<void> => {
      await app.hover(`id:${T1}`);
      await app.press(`id:menu:${T1}`);
      await app.press(`id:menu:${T1}:rename`);
      await app.waitFor("id:rename-input");
      // The topic's page is read after the press: the field holds the title once it is.
      await app.waitUntil(() => app.value("id:rename-input") === "Release notes");
    };
    await rename();
    await app.press(`id:${end}`);
    await app.waitFor("id:rename-input", { state: "gone" });
    // The bots are read again, which draws the page again: the ended rename does not come back.
    w.botsResponse = () => botList("Ranger");
    await app.clock?.runFor(6_000);
    await app.waitFor("id:crumb-bot >> text:Ranger");
    expect(app.shows("id:rename-input")).toBe(false);
    await rename();
    expect(app.value("id:rename-input")).toBe("Release notes");
  });
}

test("a closed topic opened from All topics is not in the column", async () => {
  const w = topicWorld();
  const app = await openOn("bot:b1", w);
  await app.press("id:bot-row:all-topics");
  await app.press("id:open-topic:bot-b1.topic-5");
  await app.waitFor("id:topic:bot-b1.topic-5");
  expect(app.shows(`id:${T1}`)).toBe(true);
  expect(app.shows("id:bot-row:topic:bot-b1.topic-5")).toBe(false);
});

test("a topic's page tells the app when its stream is reconnecting, as a bot's chat does", async () => {
  const w = topicWorld();
  w.chatStreams.set("bot-b1.topic-1", { body: "" });
  const app = await openOn("bot:b1", w);
  await app.press(`id:${T1}`);
  await app.waitFor("id:nav:server >> text:Reconnecting…");
});

test("All topics: Topics, New topic, the groups Open and Closed, and Open again", async () => {
  const w = topicWorld();
  const app = await openOn("bot:b1", w);
  await app.press("id:bot-row:all-topics");
  await app.waitFor("id:topics:b1");
  expect(app.accessibility("id:bot-row:all-topics")?.selected).toBe(true);
  expect(app.shows("id:topics-new >> text:New topic")).toBe(true);
  expect(app.shows("id:topics-open >> text:Open")).toBe(true);
  expect(app.shows("id:topics-closed >> text:Closed")).toBe(true);
  expectInOrder(app, ["topic-1", "telegram-555-7", "topic-3", "topic-4", "topic-5"].map((id) => `topic-row:bot-b1.${id}`));
  // Each row: its title, its last line, the mark, the time and its menu; a closed one has Open again.
  expect(app.shows("id:topic-row:bot-b1.topic-1 >> text:Release notes")).toBe(true);
  expect(app.shows("id:topic-row:bot-b1.topic-1 >> text:last of 1")).toBe(true);
  expect(app.shows("id:row-from-telegram:bot-b1.telegram-555-7")).toBe(true);
  expect(app.shows("id:row-from-telegram:bot-b1.topic-1")).toBe(false);
  expect(app.shows("id:topic-menu:bot-b1.topic-1")).toBe(true);
  expect(app.shows("id:open-again:bot-b1.topic-5 >> text:Open again")).toBe(true);
  await app.press("id:open-again:bot-b1.topic-5");
  await app.waitFor("id:open-again:bot-b1.topic-5", { state: "gone" });
  expect(w.topicCalls).toEqual(["open bot-b1.topic-5"]);
  // Opened again it is back in the column.
  await app.waitFor("id:bot-row:topic:bot-b1.topic-5");
  await app.press("id:topics-new");
  await app.waitFor("id:topic:bot-b1.topic-6");
  expect(w.topicCalls.at(-1)).toBe("make b1 {}");
});

test("the menu of the bot's chat holds Tasks; New topic is not in it, and Start a new chat is gone", async () => {
  const w = topicWorld();
  const app = await openOn("bot:b1", w);
  await app.press("id:bot-menu:b1");
  await app.waitFor("id:bot-menu:b1:tasks");
  expect(app.shows("id:bot-menu:b1:new")).toBe(false);
  expect(app.texts()).not.toContain("Start a new chat");
});

test("a server that does not know a bot's page gives the chat alone with New topic, a missing bot keeps its error, and the page comes back after a reconnect", async () => {
  const w = topicWorld();
  w.chats.set("chat-b1", chat({ id: "chat-b1", messages: [message("m1", "Hello", { from: "agent", time: 1 })] }));
  w.botPage = () => ({ status: 404, body: { message: "there is nothing at this address" } });
  w.changeStreams = [
    { body: "", parts: [{ delay: 10_000, body: changeFrame(1, taskChange("t9", { type: "project", id: "p2" })) }] },
    { body: "", open: true, parts: [{ delay: 100_000_000, body: ": ping\n\n" }] },
  ];
  const app = await openOn("bot:b1", w);
  await app.waitFor("id:bot-chat:b1 >> id:message:m1");
  expect(app.shows("id:bot-column")).toBe(false);
  expect(app.shows("id:load-error")).toBe(false);
  expect(app.shows("id:retry-load")).toBe(false);
  const sheet = box(app, "id:sheet");
  const detail = box(app, "id:detail");
  expect(detail.x - sheet.x).toBe(1);
  expect(sheet.x + sheet.width - (detail.x + detail.width)).toBe(1);
  await app.press("id:bot-menu:b1");
  await app.waitFor("id:bot-menu:b1:new");
  expect(app.texts()).toContain("New topic");
  expect(app.shows("id:bot-menu:b1:tasks")).toBe(true);
  await app.keyboard.press("escape");
  // The server is updated and has the read: a reconnect brings the column without a press.
  w.botPage = undefined;
  await app.clock?.runFor(10_000);
  await app.clock?.runFor(1_000);
  await app.waitFor("id:bot-column >> id:bot-row:main");

  // A bot that is gone keeps its error and Retry.
  const gone = topicWorld();
  gone.botPage = () => ({ status: 404, body: { message: 'there is no bot "b1"' } });
  const missing = await openOn("bot:b1", gone);
  await missing.waitFor("id:load-error");
  expect(missing.texts()).toContain('there is no bot "b1"');
  expect(missing.shows("id:retry-load >> text:Try again")).toBe(true);
  expect(missing.shows("id:bot-column")).toBe(true);
});

test("a change of the open bot's topics is read again at once", async () => {
  const w = topicWorld();
  w.changeStreams = [changesAt({ after: 5_000, event: { type: "topics", bot: "b1" } })];
  const app = await openOn("bot:b1", w);
  await app.waitFor(`id:${T1}`);
  w.topics = [topic(7, "From the phone", 900, { chat: "bot-b1.telegram-555-9", fromTelegram: true }), ...w.topics];
  await app.clock?.runFor(6_000);
  await app.waitFor("id:bot-row:topic:bot-b1.telegram-555-9");
  expectInOrder(app, ["bot-row:topic:bot-b1.telegram-555-9", T1]);
});

test("in a narrow window there is no column: the bot's name opens the same list, and a press on a row closes it", async () => {
  const w = topicWorld();
  const app = await openApp(w, { width: 640 });
  await app.press("id:nav:bot:b1");
  await app.waitFor("id:bot-name");
  expect(app.shows("id:bot-column")).toBe(false);
  expect(app.shows("id:bot-popover")).toBe(false);
  await app.press("id:bot-name");
  await app.waitFor("id:bot-popover >> id:bot-row:main");
  expect(app.accessibility("id:bot-popover")?.role).toBe("dialog");
  await app.press(`id:bot-popover >> id:${T1}`);
  await app.waitFor("id:topic:bot-b1.topic-1");
  await app.waitFor("id:bot-popover", { state: "gone" });
  await app.press("id:bot-name");
  await app.waitFor("id:bot-popover >> id:bot-row:main");
  expect(app.accessibility(`id:bot-popover >> id:${T1}`)?.selected).toBe(true);
  // The popover is a menu's ground: the open row has ink at 10%, a row under the mouse at 6%.
  const alpha = (row: string) => app.viewStyle(`id:bot-popover >> id:${row}`)?.backgroundColor?.slice(7);
  expect(alpha(T1)).toBe("1a");
  await app.hover("id:bot-popover >> id:bot-row:main");
  expect(alpha("bot-row:main")).toBe("0f");
  // The open row too.
  await app.press(`id:bot-popover >> id:${T1}`);
  await app.waitFor("id:bot-popover", { state: "gone" });
});

test("in the narrow window's list, the ground under a row's dots has the row's colour, under the mouse and with the keyboard", async () => {
  const app = await openApp(topicWorld(), { width: 640 });
  await app.press("id:nav:bot:b1");
  await app.waitFor("id:bot-name");
  await app.press("id:bot-name");
  await app.waitFor(`id:bot-popover >> id:${TG}`);
  const alpha = (id: string) => app.viewStyle(`id:bot-popover >> id:${id}`)?.backgroundColor?.slice(7);
  const both = () => [alpha(TG), alpha(`ground:${TG}`)];
  await app.hover(`id:bot-popover >> id:${TG}`);
  expect(both()).toEqual(["0f", "0f"]);
  // The pointer on the dots has left the row's button, not the row.
  await app.hover(`id:bot-popover >> id:menu:${TG}`);
  expect(both()).toEqual(["0f", "0f"]);
  await app.hover("id:bot-popover >> id:bot-row:main");
  expect(alpha(TG)).toBeUndefined();
  for (let at = 0; at < 30 && alpha(TG) !== "1a"; at += 1) await app.keyboard.press("Tab");
  expect(both()).toEqual(["1a", "1a"]);
  // Tab again goes to the dots: the row keeps its highlight.
  await app.keyboard.press("Tab");
  expect(both()).toEqual(["1a", "1a"]);
});

test("a refused New topic in a narrow window says why in the list", async () => {
  const w = topicWorld();
  const refused = { [`POST ${LOCAL}/v1/bots/*/topics`]: () => ({ status: 409, body: { message: "no more topics" } }) };
  const app = await openApp(w, { width: 640, network: refused });
  await app.press("id:nav:bot:b1");
  await app.press("id:bot-name");
  await app.press("id:bot-popover >> id:new-topic");
  await app.waitFor("id:bot-popover >> text:no more topics");
});

test("a bot's row has the dot while a chat of it waits for the person, and says so", async () => {
  const w = topicWorld();
  w.inbox = [{ kind: "question", chat: "bot-b1.topic-1", question: { id: "q1", text: "Which one?", askedAt: 1 } }];
  w.changeStreams = [changesAt({ after: 5_000, event: { type: "question", chat: "bot-b1.topic-1", question: "q1" } })];
  const app = await openApp(w);
  await app.waitFor("id:dot:nav:bot:b1");
  expect(app.accessibility("id:nav:bot:b1")?.label).toBe("Scout, waiting for you");
  // The narrow sidebar says it too.
  await app.press("id:sidebar-toggle");
  await app.waitUntil(() => app.layout("id:sidebar")?.width === 72);
  expect(app.shows("id:dot:nav:bot:b1")).toBe(true);
  expect(app.accessibility("id:nav:bot:b1")?.label).toBe("Scout, waiting for you");
  w.inbox = [];
  await app.clock?.runFor(6_000);
  await app.waitFor("id:dot:nav:bot:b1", { state: "gone" });
  expect(app.accessibility("id:nav:bot:b1")?.label).toBe("Scout");
});

test("the topics in Chinese", async () => {
  const w = topicWorld();
  w.topics = [topic(1, undefined, 50), ...w.topics.filter((one) => one["chat"] !== "bot-b1.topic-1")];
  const app = await openApp(w, { languages: ["zh-CN"] });
  await app.press("id:nav:bot:b1");
  await app.waitFor("id:bot-row:all-topics >> text:全部话题");
  expect(app.shows(`id:${T1} >> text:新话题`)).toBe(true);
  expect(app.accessibility(`id:telegram:${TG}`)?.label).toBe("来自 Telegram");
  await app.press(`id:${T1}`);
  await app.waitFor("id:topic-empty");
  expect(app.texts()).toContain("每个话题是一段独立的对话。Scout 在所有话题里使用同样的记忆和工具。");
  await app.press("id:topic-menu:bot-b1.topic-1");
  await app.waitFor("id:topic-menu:bot-b1.topic-1:rename");
  expect(app.texts()).toContain("重命名");
  expect(app.texts()).toContain("关闭话题");
  await app.keyboard.press("escape");
  await app.press("id:bot-row:all-topics");
  await app.waitFor("id:topics:b1");
  expect(app.shows("id:topics-new >> text:新话题")).toBe(true);
  expect(app.shows("id:topics-open >> text:进行中")).toBe(true);
  expect(app.shows("id:topics-closed >> text:已关闭")).toBe(true);
  expect(app.shows("id:open-again:bot-b1.topic-5 >> text:重新打开")).toBe(true);
  expect(app.shows("id:row-from-telegram:bot-b1.telegram-555-7 >> text:来自 Telegram")).toBe(true);
});

const box = (app: TestApp, id: string) => {
  const found = app.layout(id);
  if (found === null) throw new Error(`no layout for ${id}`);
  return found;
};

test("the facts table is set in 14, its title stands 12 over the steps line, and it stands 24 under them", async () => {
  const app = await openApp(inboxDetail(), { width: 1500 });
  await app.waitFor("id:task-card");
  expect(app.spanStyle("id:meta-review >> text:Review").fontSize).toBe(14);
  const title = box(app, "id:sheet-scroll >> id:title");
  // The page's column starts 16 under the toolbar.
  expect(title.y - box(app, "id:sheet-scroll").y).toBe(16);
  const state = box(app, "id:state-line:t1");
  expect(state.y - (title.y + title.height)).toBe(12);
  expect(box(app, "id:task-metadata").y - (state.y + state.height)).toBe(24);
});

test("the failed check's card has 12 above its reason and 16 at its side, and the More menu's item 8 above its word and 10 at its side", async () => {
  const w = running();
  const pending = task("t1", "pending", { reason: "Waiting for acceptance" });
  w.inbox = [{ kind: "task", task: pending }];
  w.taskDetails.set("t1", taskDetail(pending, { checks: ["bun test"], check: { passed: false, current: true, reason: "a test failed", logTail: "expected 2, received 3" } }));
  const app = await openApp(w);
  await app.waitFor("id:check-failure");
  expect(app.spanStyle("id:meta-checks >> text:Checks").fontSize).toBe(14);
  expect(app.spanStyle("id:meta-checks >> text:failed").fontSize).toBe(14);
  const card = box(app, "id:check-failure");
  const reason = box(app, "id:check-reason");
  expect(reason.y - card.y).toBe(12);
  expect(reason.x - card.x).toBe(16);
  const log = box(app, "id:check-log-scroll");
  expect(card.x + card.width - (log.x + log.width)).toBe(16);
  expect(card.y + card.height - (log.y + log.height)).toBe(12);
  await app.press("id:more:t1");
  await app.waitFor("id:close:t1");
  const item = box(app, "id:close:t1");
  const word = box(app, "id:close:t1 >> text:Close");
  expect(word.y - item.y).toBe(8);
  expect(word.x - item.x).toBe(10);
  expect(item.height).toBe(34);
});

test("the question card has 16 above its question, an option 8 and 12 inside, and its rows 12 and its answer field 16 at their left", async () => {
  const w = running();
  w.inbox = [{ kind: "question", chat: "bot-ada", question: ADD_QUESTION }];
  const app = await openApp(w);
  await app.waitFor("id:question-card:q1");
  const card = box(app, "id:question-card:q1");
  expect(box(app, "id:question-card:q1 >> text:Add this project?").y - card.y).toBe(16);
  expect(box(app, "id:question-row:q1:0 >> text:Folder").x - box(app, "id:question-rows:q1").x).toBe(12);
  const option = box(app, "id:choice:q1:0");
  const number = box(app, "id:choice:q1:0 >> text:1");
  const label = box(app, "id:choice:q1:0 >> text:Add");
  expect(label.y - option.y).toBe(8);
  expect(option.height).toBe(36);
  expect(number.x - option.x).toBe(12);
  expect(label.x - (number.x + number.width)).toBe(12);
  expect(box(app, "id:answer:q1").x - box(app, "id:answer-box:q1").x).toBe(16);
});

test("the rows of the fonts section are set in 14, and the list of a font's choices has menu items of 8 and 10", async () => {
  const app = await openFonts(fontsFile());
  expect(app.spanStyle("id:font-row:interface >> text:Interface").fontSize).toBe(14);
  expect(app.spanStyle("id:section:fonts >> text:Interface scale >> nth=1").fontSize).toBe(14);
  await app.press("id:weight:reading");
  const list = box(app, "role:listbox");
  const item = box(app, "role:option >> nth=0");
  expect(item.height).toBe(34);
  // The popup starts where its trigger does, so the list stands the popup's padding in from it.
  expect(list.x - box(app, "id:weight:reading").x).toBe(6);
  expect(box(app, "role:option >> nth=0 >> text:Regular").x - item.x).toBe(10);
});

test("the status line on a task's sheet stands 24 under the state line", async () => {
  const w = running();
  const t1 = task("t1", "pending", { title: "Native module", reason: "Waiting for acceptance" });
  w.inbox = [{ kind: "task", task: t1 }];
  w.tasks = [t1, task("t2", "queued", { title: "Desktop shell", reason: "waiting for tasks: t1" })];
  // The task comes back still waiting, so its sheet stays and carries the line.
  w.done = () => ({ body: task("t1", "pending", { step: "merge" }) });
  const app = await openApp(w);
  await app.waitFor("id:meta-after");
  await app.press("id:done:t1");
  await app.waitFor("id:status-notice");
  const line = box(app, "id:state-line:t1");
  expect(box(app, "id:status-notice").y - (line.y + line.height)).toBe(24);
});

// 261220-pefe: forms, settings, buttons and the sidebar on the spacing table (boards Settings, SettingsFonts, BotNew,
// BotSettings, Tasks, SidebarTree, Pair). Lengths are from the sheet's edge, inside its 1px border.

// The distance from the bottom of `above` to the top of `below`.
const under = (app: TestApp, above: string, below: string): number => box(app, below).y - (box(app, above).y + box(app, above).height);
// The room at each side of the words in a pill.
const sides = (app: TestApp, pill: string, word: string): number => (box(app, pill).width - box(app, `${pill} >> text:${word}`).width) / 2;

function spacedSettings(): World {
  const w = themed(undefined);
  w.files.set(`${THEMES}/dawn.tokens`, JSON.stringify({ $extensions: { "io.operad.desktop": { extends: "light" } }, color: { sheet: { $value: "#FFFDF8" } } }));
  return w;
}

async function settingsPage(width: number): Promise<TestApp> {
  const app = await openApp(spacedSettings(), { width });
  await app.waitFor("id:nav:settings");
  await app.press("id:nav:settings");
  await app.waitFor("id:settings-bar");
  return app;
}

test("the settings page: the header's title and the words of the list of sections stand on one 32 edge, the list 16 under the header", async () => {
  const app = await settingsPage(1280);
  await app.waitFor("id:section:theme");
  expect(inPane(app, "id:sheet", "id:settings-bar >> text:Settings").x).toBe(32);
  expect(inPane(app, "id:sheet", "id:section:theme:item >> text:Theme").x).toBe(32);
  expect(inPane(app, "id:sheet", "id:section:fonts:item >> text:Fonts").x).toBe(32);
  expect(under(app, "id:settings-bar", "id:section:language:item")).toBe(16);
});

test("the settings column has 32 at its sides and 24 above it; a card's row 12, a note 12 under its card, a select 12 at its left, the small button 10 and the pill 12 at their sides", async () => {
  const app = await settingsPage(760);
  await app.press("id:section:theme:item");
  await app.waitFor("id:section:theme-files");
  const column = inPane(app, "id:sheet", "id:settings-column");
  expect(column.x).toBe(32);
  expect(column.right).toBe(-32);
  expect(under(app, "id:settings-bar", "id:settings-column")).toBe(24);
  // The row of swatches has 12 above its label and 12 under its swatches.
  const row = box(app, "id:theme-row:light");
  expect(box(app, "id:theme-row:light >> text:When the system is light").y - row.y).toBe(12);
  const swatch = box(app, "id:swatch:light:light");
  expect(row.y + row.height - (swatch.y + swatch.height)).toBe(12);
  // The heading of Theme files is 24 under the card above it (the box of the words holds the 24).
  const above = box(app, "id:pixel-rooms-row");
  expect(box(app, "id:section:theme-files >> text:Theme files >> nth=0").y - (above.y + above.height)).toBe(0);
  expect(box(app, "id:section:theme-files >> text:Theme files >> nth=0").height).toBe(24 + 18 + 8);
  // The hint beside the button takes two lines here, so it is the taller of the row and starts where the row does.
  expect(under(app, "id:theme-files", "id:section:theme-files >> text:A .tokens file or a VS Code theme. It is checked before it is used.")).toBe(12);
  expect(sides(app, "id:import-theme", "Import a theme…")).toBe(12);
  expect(sides(app, "id:remove:dawn.tokens", "Remove")).toBe(10);
});

test("the fonts section: 16 inside the sample, 12 above the note under the card, 24 above each later group, 12 at a select's left", async () => {
  const app = await settingsPage(760);
  await app.press("id:section:fonts:item");
  await app.waitFor("id:section:fonts");
  const note = box(app, "id:use-theme-fonts");
  const last = box(app, "id:font-row:code");
  // The card ends 2 under its last row.
  expect(note.y - (last.y + last.height + 2)).toBe(12);
  const scaleHeading = box(app, "id:section:fonts >> text:Interface scale >> nth=0");
  expect(scaleHeading.y - (note.y + note.height)).toBe(0);
  expect(scaleHeading.height).toBe(24 + 18 + 8);
  expect(box(app, "id:section:fonts >> text:Sample >> nth=0").height).toBe(24 + 18 + 8);
  expect(box(app, "id:sample-reading").x - box(app, "id:sample").x).toBe(16);
  expect(box(app, "id:family:code >> text:JetBrains Mono").x - box(app, "id:family:code").x).toBe(12);
  expect(sides(app, "id:use-theme-fonts", "Use the theme's fonts")).toBe(12);
});

test("in a narrow window the settings header and its back button keep the 32 edge", async () => {
  const app = await settingsPage(760);
  expect(inPane(app, "id:sheet", "id:settings-bar >> text:Settings").x).toBe(32);
  expect(inPane(app, "id:sheet", "id:section:theme:item >> text:Theme").x).toBe(32);
  await app.press("id:section:theme:item");
  await app.waitFor("id:section:theme");
  expect(inPane(app, "id:sheet", "id:settings-bar >> id:back >> id:icon:left").x).toBe(32);
});

const BOT_OPTIONS = {
  agents: [{ name: "claude", access: ["plan", "edits", "full"], efforts: ["low"], skills: true, models: ["opus"], typed: false }],
  folder: `${HOME}/.operad/bots`,
  skills: [{ name: "writing", description: "Writes copy", path: `${HOME}/.agents/skills/writing` }],
};

for (const width of [1280, 760]) {
  // BotNewNarrow draws 18 above and 20 at the sides; 18 is off the spacing table, so a narrow window has 16.
  const [top, side] = width === 760 ? [16, 20] : [24, 32];
  test(`the New bot page at ${width}: the header and the footer are 32 in, the column ${top} under the header, a group's heading has 24 above it, a row's top 12 and a select 12 at its left`, async () => {
    const w = running();
    w.botOptions = BOT_OPTIONS;
    const app = await openApp(w, { width });
    await app.waitFor("id:new-bot");
    await app.press("id:new-bot");
    await app.waitFor("id:bot-fields");
    expect(inPane(app, "id:bot-new", "id:bot-new >> text:New bot >> nth=0").x).toBe(33);
    expect(inPane(app, "id:bot-new", "id:create").right).toBe(-33);
    // The header is 56 and the column begins under it (inside the sheet's 1px border).
    expect(box(app, "id:bot-column").y - box(app, "id:bot-new").y).toBe(1 + 56 + top);
    if (width === 760) {
      expect(inPane(app, "id:bot-new", "id:bot-column").x).toBe(1 + side);
      expect(inPane(app, "id:bot-new", "id:bot-column").right).toBe(-(1 + side));
    }
    // The box of a heading's words holds the 24 above them and the 8 under them.
    expect(box(app, "id:section:access >> text:Access >> nth=0").height).toBe(24 + 18 + 8);
    // The Skills card starts under its heading; its first row is 12 under the card's top.
    expect(box(app, "id:field:find-skill").y - box(app, "id:section:skills").y).toBe(24 + 18 + 8 + 12);
    expect(box(app, "id:agent >> id:agent-mark:claude").x - box(app, "id:agent").x).toBe(12);
    expect(sides(app, "id:cancel", "Cancel")).toBe(12);
    expect(sides(app, "id:change-folder", "Change…")).toBe(10);
  });
}

test("a bot's settings: the header is 32 in and its back button's chevron is on that edge", async () => {
  const w = running();
  w.botOptions = BOT_OPTIONS;
  const app = await openOn("bot:b1", w);
  await app.waitFor("id:settings:b1");
  await app.press("id:settings:b1");
  await app.waitFor("id:bot-fields");
  expect(inPane(app, "id:bot-settings", "id:bot-settings >> id:back >> id:icon:left").x).toBe(33);
  expect(inPane(app, "id:bot-settings", "id:bot-settings >> id:back").x).toBe(27);
});

test("the filter's track is 2 around its pills, which have 12 at their sides, and a task's step bars are 4 apart", async () => {
  const w = running();
  w.tasks = [task("t1", "working", { title: "One", step: "check" })];
  const app = await openApp(w);
  await app.press("id:nav:tasks");
  await app.waitFor("id:task:t1");
  const track = box(app, "id:tasks-filter");
  const pill = box(app, "id:filter:active");
  expect([pill.x - track.x, pill.y - track.y, track.height]).toEqual([2, 2, 34]);
  expect(sides(app, "id:filter:active", "Active")).toBe(12);
  const first = box(app, "id:task:t1 >> id:bar:done >> nth=0");
  const next = box(app, "id:task:t1 >> id:bar:done >> nth=1");
  expect(next.x - (first.x + first.width)).toBe(4);
});

test("the Terminal page's New terminal pill has 12 at its sides", async () => {
  const app = await openApp(running());
  await app.press("id:nav:terminal");
  await app.waitFor("id:new-terminal");
  expect(sides(app, "id:new-terminal", "New terminal")).toBe(12);
});

test("the sidebar's group headings have 16 above them", async () => {
  const app = await openApp(running());
  await app.waitFor("id:nav:bot:b1");
  // Each group, and the list of groups, stands 1 under what is before it.
  expect(under(app, "id:nav:wiki", "id:group-heading:bots")).toBe(1 + 16);
  expect(under(app, "id:nav:bot:b1", "id:group-heading:projects")).toBe(1 + 16);
});

test("the Pair page's title is 16 under the mark and the line 6 under the title", async () => {
  const w = world();
  w.answer = "no";
  const app = await openApp(w);
  await app.waitFor("id:pair-button");
  expect(under(app, "id:mark", "id:title")).toBe(16);
  expect(under(app, "id:title", "id:pair-line")).toBe(6);
});

// --- Each agent's mark (boards AgentIcons, TaskReview, BotAccess, Tasks) ----------------------------------

const MARKED = ["claude", "codex", "gemini", "agy", "grok", "pi"] as const;

async function openAgentTaskChat(agent: string, languages?: readonly string[]) {
  const w = running();
  const own = task("t9", "working", { title: "Agent task", agent });
  w.tasks = [own];
  w.chats.set("chat-t9", { ...botChat(), id: "chat-t9", kind: "task", owner: "t9", agent, task: own });
  const app = await openApp(w, languages === undefined ? {} : { languages: [...languages] });
  await app.waitFor("id:nav:tasks");
  await app.press("id:nav:tasks");
  await app.waitFor("id:open:t9");
  await app.press("id:open:t9");
  await app.waitFor("id:who:m2");
  return app;
}

for (const agent of MARKED) {
  test(`a task's reply line has ${agent}'s mark alone, 13 in a circle of 22, and its name for a screen reader`, async () => {
    const app = await openAgentTaskChat(agent);
    expect(app.layout("id:mark:m2")).toMatchObject({ width: 22, height: 22 });
    expect(app.layout(`id:mark:m2 >> id:agent-mark:${agent}`)).toMatchObject({ width: 13, height: 13 });
    expect(app.accessibility("id:mark:m2")).toMatchObject({ role: "image", label: agent });
    expect(app.shows(`id:who:m2 >> text:${agent}`)).toBe(false);
    expect(app.shows(`id:mark:m2 >> text:${agent.slice(0, 1).toUpperCase()}`)).toBe(false);
  });
}

// --- The server's lines in the app's language (261221-qhd6) ---------------------------------

test("language: a task's waiting reason comes from its server code, and an unknown code shows the server's English", async () => {
  const w = speaking("zh-Hans");
  const failed = task("t1", "pending", {
    title: "Failed",
    reason: "check failed 3 times: boom",
    reasonLine: { code: "check-failed", text: "check failed 3 times: boom", times: 3, detail: "boom" },
  });
  const future = task("t2", "queued", {
    title: "Future",
    reason: "a future reason",
    reasonLine: { code: "future-reason", text: "a future reason" },
  });
  const conflict = task("t3", "pending", {
    title: "Conflict",
    reason: "The task conflicts with the latest main. Merge the latest main into the task branch, resolve the conflict, and continue.",
    reasonLine: {
      code: "task-conflicts",
      text: "The task conflicts with the latest main. Merge the latest main into the task branch, resolve the conflict, and continue.",
      branch: "main",
    },
  });
  w.inbox = [
    { kind: "task", task: failed },
    { kind: "task", task: future },
    { kind: "task", task: conflict },
  ];
  w.tasks = [failed, future, conflict];
  const app = await openApp(w);
  await app.waitFor("id:row:task:t1");
  expect(app.shows("text:失败 3 次：boom")).toBe(true);
  expect(app.shows("text:a future reason")).toBe(true);
  expect(app.shows("text:任务与最新的 main 冲突。把最新的 main 合并进任务分支，解决冲突，然后继续。")).toBe(true);
  expect(app.shows("text:check failed 3 times: boom")).toBe(false);
});

test("language: a note in a chat comes from its server code, and an unknown code shows the server's English", async () => {
  const w = speaking("zh-Hans");
  w.chats.set("chat-b1", chat({
    id: "chat-b1",
    kind: "bot",
    owner: "b1",
    messages: [
      message("m1", "Accepted after review r1.", { from: "note", line: { code: "accepted-after-review", text: "Accepted after review r1.", id: "r1" }, time: 1_000 }),
      message("m2", "A future line.", { from: "note", line: { code: "future-note", text: "A future line." }, time: 2_000 }),
      message("m3", "The task conflicts with the latest main. Merge the latest main into the task branch, resolve the conflict, and continue.", { from: "note", line: {
          code: "task-conflicts",
          text: "The task conflicts with the latest main. Merge the latest main into the task branch, resolve the conflict, and continue.",
          branch: "main",
        }, time: 3_000 }),
    ],
    lastEventId: "2",
  }));
  const app = await openOn("bot:b1", w);
  await app.waitFor("text:已按审查 r1 验收。");
  expect(app.shows("text:A future line.")).toBe(true);
  expect(app.shows("text:任务与最新的 main 冲突。把最新的 main 合并进任务分支，解决冲突，然后继续。")).toBe(true);
  expect(app.shows("text:Accepted after review r1.")).toBe(false);
});

test("language: a person's message sent by the server uses its line code in Chinese, falls back to English, and stays English in English", async () => {
  for (const [language, known] of [
    ["zh-Hans", "已按审查 r1 验收。"],
    ["en", "Accepted after review r1."],
  ] as const) {
    const w = speaking(language);
    w.chats.set("chat-b1", chat({
      id: "chat-b1",
      kind: "bot",
      owner: "b1",
      messages: [
        message("m1", "Accepted after review r1.", { from: "person", sender: { type: "server" }, line: { code: "accepted-after-review", text: "Accepted after review r1.", id: "r1" }, time: 1_000 }),
        message("m2", "A future line.", { from: "person", sender: { type: "server" }, line: { code: "future-note", text: "A future line." }, time: 2_000 }),
        message("m3", 't1 "one" is closed', { from: "person", sender: { type: "server" }, line: { code: "task-status", text: 't1 "one" is closed', id: "t1", title: "one", state: "closed" }, time: 3_000 }),
      ],
      lastEventId: "2",
    }));
    const app = await openOn("bot:b1", w);
    await app.waitFor(`text:${known}`);
    expect(app.shows("text:A future line.")).toBe(true);
    expect(app.shows("text:t1 “one” 已关闭")).toBe(language === "zh-Hans");
    expect(app.shows("text:t1 \"one\" is closed")).toBe(language === "en");
    if (language === "zh-Hans") expect(app.shows("text:Accepted after review r1.")).toBe(false);
    else expect(app.shows("text:已按审查 r1 验收。")).toBe(false);
  }
});

test("language: Chinese titles fall back to the system font in the paper theme too", async () => {
  const w = themed({ light: "paper", dark: "paper-dark" });
  openedTask(w);
  const app = await openOn("tasks", w, { colorScheme: "light" });
  await app.press("id:open:t-one");
  await app.waitFor("id:title");
  const title = app.spanStyle("id:title >> text:Plan the release");
  expect(title.fontFamily?.startsWith("Newsreader")).toBe(true);
  expect(title.fontFamily).toContain("PingFang SC");
  expect(title.fontFamily).toContain("Microsoft YaHei");
  expect(title.fontFamily).not.toContain("Songti");
});

for (const language of ["en-US", "zh-CN"] as const) {
  test(`${language}: an agent with no mark keeps the circle with its first letter, under its name for a screen reader`, async () => {
    const app = await openAgentTaskChat("newcomer", [language]);
    expect(app.shows("id:mark:m2 >> text:N")).toBe(true);
    expect(app.accessibility("id:mark:m2")).toMatchObject({ role: "image", label: "newcomer" });
    expect(app.layout("id:mark:m2")).toMatchObject({ width: 22, height: 22 });
    expect(app.shows("id:who:m2 >> text:newcomer")).toBe(false);
  });

  test(`${language}: a task row's agent column has the agent's mark 14 and 8 before the model's word, read by no screen reader; no mark keeps the room`, async () => {
    const w = running();
    w.tasks = [
      task("t1", "pending", { agent: "codex", model: "deepseek-v4.1-flash" }),
      task("t2", "pending", { agent: "newcomer", model: "opus" }),
    ];
    const app = await openOn("tasks", w, { width: 1280, languages: [language] });
    await app.waitFor("id:task:t1");
    const column = app.layout("id:col-model:t1");
    const mark = app.layout("id:col-model:t1 >> id:agent-mark:codex");
    const word = app.layout("id:col-model:t1 >> text:deepseek-v4.1-flash");
    expect(column?.width).toBe(156);
    expect([mark?.width, mark?.height, (mark?.x ?? 0) - (column?.x ?? 0)]).toEqual([14, 14, 0]);
    expect((word?.x ?? 0) - (mark?.x ?? 0)).toBe(14 + 8);
    expect(app.accessibility("id:col-model:t1 >> id:agent-mark:codex")?.label ?? "").toBe("");
    expect(app.shows("id:col-model:t2 >> id:agent-mark:newcomer")).toBe(false);
    expect((app.layout("id:col-model:t2 >> text:opus")?.x ?? 0) - (app.layout("id:col-model:t2")?.x ?? 0)).toBe(14 + 8);
  });
}

// --- The Mac's notifications (261221-fmgg) -----------------------------------

const waits = (id: string, extra: Record<string, unknown> = {}) => ({ kind: "task", task: task(id, "pending", { reason: `why ${id}`, ...extra }) });

/** An app with the switch on whose server says at 10 seconds, and again at 20, that the inbox changed. */
function noticing(): World {
  const w = running();
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, notifications: true }));
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("t1") }, { after: 10_000, event: taskChange("t1") })];
  return w;
}

test("a new item in the inbox is a notification while another page is shown, one that was there is not, and one handled elsewhere goes", async () => {
  const w = noticing();
  w.inbox = [waits("t1")];
  const app = await openOn("tasks", w);
  await app.waitUntil(() => w.notices.badges.at(-1) === 1);
  expect(w.notices.shown).toEqual([]);
  w.inbox = [waits("t1"), waits("t2")];
  await app.clock?.runFor(10_000);
  await app.waitUntil(() => w.notices.badges.at(-1) === 2);
  expect(w.notices.shown).toEqual([{ id: "chat:chat-t2|task:t2", title: "task t2", body: "why t2" }]);
  w.inbox = [waits("t1")];
  await app.clock?.runFor(10_000);
  await app.waitUntil(() => w.notices.badges.at(-1) === 1);
  expect(w.notices.closed).toEqual(["chat:chat-t2|task:t2"]);
  expect(w.notices.shown.length).toBe(1);
});

test("a question of a bot's topic is a notification under the bot's name", async () => {
  const w = noticing();
  const app = await openApp(w);
  await app.waitFor("id:nav:bot:b1");
  await app.press("id:nav:tasks");
  await app.waitUntil(() => inboxReads(app) > 0);
  w.inbox = [{ kind: "question", chat: "chat-b1.topic-2", question: { id: "q1", text: "Which city?\nParis or Rome.", askedAt: 1 } }];
  await app.clock?.runFor(10_000);
  await app.waitUntil(() => w.notices.shown.length === 1);
  expect(w.notices.shown[0]).toMatchObject({ title: "Scout", body: "Which city?" });
});

test("the inbox or the item's chat in front keeps its notification away; the app behind another does not", async () => {
  const w = noticing();
  const app = await openApp(w);
  await app.waitFor("text:Nothing waits for you");
  w.inbox = [waits("t1")];
  await app.clock?.runFor(10_000);
  await app.waitUntil(() => w.notices.badges.at(-1) === 1);
  expect(w.notices.shown).toEqual([]);
  await app.setLifecycle("inactive");
  w.inbox = [waits("t1"), waits("t2")];
  await app.clock?.runFor(10_000);
  await app.waitUntil(() => w.notices.badges.at(-1) === 2);
  expect(w.notices.shown.map((notice) => notice.title)).toEqual(["task t2"]);

  const chat = noticing();
  const other = await openApp(chat);
  await other.waitFor("id:nav:tasks");
  await other.host.send("tray-choose", { action: "open-chat", data: { chat: "chat-t1" } });
  await other.waitFor("id:state-line:t1");
  chat.inbox = [waits("t1"), waits("t2")];
  await other.clock?.runFor(10_000);
  await other.waitUntil(() => chat.notices.badges.at(-1) === 2);
  expect(chat.notices.shown.map((notice) => notice.title)).toEqual(["task t2"]);
});

test("many at once are three notifications and one line for the rest", async () => {
  const w = noticing();
  const app = await openOn("tasks", w);
  await app.waitUntil(() => inboxReads(app) > 0);
  w.inbox = ["t1", "t2", "t3", "t4", "t5"].map((id) => waits(id));
  await app.clock?.runFor(10_000);
  await app.waitUntil(() => w.notices.badges.at(-1) === 5);
  expect(w.notices.shown.map((notice) => notice.title)).toEqual(["task t1", "task t2", "task t3", "2 more are waiting for you"]);
});

test("a closed window is hidden on a Mac: the inbox is still followed, and a pressed notification brings it back at the item's chat", async () => {
  const w = noticing();
  const app = await openApp(w);
  await app.waitFor("text:Nothing waits for you");
  await app.window("main").pressClose();
  expect(app.window("main").state()?.visible).toBe(false);
  w.inbox = [waits("t1")];
  await app.clock?.runFor(10_000);
  await app.waitUntil(() => w.notices.shown.length === 1);
  await app.host.send("notification-press", { id: w.notices.shown[0]?.id });
  await app.waitFor("id:state-line:t1");
  expect(app.window("main").state()).toMatchObject({ visible: true, focused: true });
  await app.press("id:back");
  await app.waitFor("id:row:task:t1");
});

test("the Dock brings a closed window back", async () => {
  const app = await openApp(running());
  await app.waitFor("id:nav:inbox");
  await app.window("main").pressClose();
  await app.reopen();
  expect(app.window("main").state()).toMatchObject({ visible: true, focused: true });
});

test("a closed window closes on another system", async () => {
  const app = await openApp(running(), { platform: "linux" });
  await app.waitFor("id:nav:inbox");
  await app.window("main").pressClose();
  expect(app.window("main").state()).toBe(null);
});

test("the press that starts the app opens its chat once the server answered", async () => {
  const w = noticing();
  w.inbox = [waits("t1")];
  const app = await openApp(w);
  await app.host.send("notification-press", { id: "chat:chat-t1|task:t1" });
  await app.waitFor("id:state-line:t1");
  expect(w.notices.shown).toEqual([]);
});

/** The settings page on its Notifications section. */
async function noticesPage(w: World, options: Parameters<typeof openApp>[1] = {}) {
  const app = await openApp(w, options);
  await app.waitFor("id:nav:settings");
  await app.press("id:nav:settings");
  await app.waitFor("id:section:notifications:item");
  await app.press("id:section:notifications:item");
  await app.waitFor("id:notifications-switch");
  return app;
}

test("the Notifications switch is off at first; turned on, the system asks once, the count shows and desktop.json keeps it; turned off, the count goes", async () => {
  const w = themed(undefined);
  w.inbox = [waits("t1")];
  w.notices.permission = "default";
  const app = await noticesPage(w);
  expect(app.shows("text:Show a notification when something waits for you.")).toBe(true);
  expect(app.accessibility("id:notifications-switch")).toMatchObject({ role: "switch", label: "Notifications", checked: "false", disabled: false });
  expect(w.notices).toMatchObject({ asked: 0, badges: [] });
  await app.press("id:notifications-switch");
  await app.waitUntil(() => w.notices.asked === 1);
  expect(app.accessibility("id:notifications-switch")?.checked).toBe("true");
  expect(JSON.parse(w.files.get(SETTINGS) ?? "{}")).toEqual({ setupDone: ["local"], askedService: true, notifications: true });
  expect(w.notices.badges).toEqual([1]);
  expect(w.notices.shown).toEqual([]);
  expect(app.shows("id:notifications-refused")).toBe(false);
  await app.press("id:notifications-switch");
  await app.waitUntil(() => w.notices.badges.at(-1) === 0);
  await app.press("id:notifications-switch");
  await app.waitUntil(() => w.notices.badges.at(-1) === 1);
  expect(w.notices.asked).toBe(1);
});

test("refused by the system, a line under the switch says so, until System Settings allows them and the app is in front again", async () => {
  const w = themed(undefined);
  w.notices.permission = "default";
  w.notices.answer = "denied";
  const app = await noticesPage(w);
  await app.press("id:notifications-switch");
  await app.waitFor("id:notifications-refused");
  expect(app.shows("text:Notifications are off in System Settings.")).toBe(true);
  await app.setLifecycle("inactive");
  w.notices.permission = "granted";
  await app.setLifecycle("active");
  await app.waitUntil(() => !app.shows("id:notifications-refused"));
  expect(app.accessibility("id:notifications-switch")?.checked).toBe("true");
});

test("where the system never shows notifications the switch cannot be turned on, and another system has no such section", async () => {
  const w = themed(undefined);
  w.notices.permission = "unavailable";
  const app = await noticesPage(w);
  await app.waitUntil(() => app.accessibility("id:notifications-switch")?.disabled === true);
  const linux = await openApp(running(), { platform: "linux" });
  await linux.waitFor("id:nav:settings");
  await linux.press("id:nav:settings");
  await linux.waitFor("id:section:fonts:item");
  expect(linux.shows("id:section:notifications:item")).toBe(false);
});

test("the Notifications section in Chinese", async () => {
  const app = await noticesPage(themed(undefined), { languages: ["zh-Hans-CN"] });
  expect(app.shows("text:有事情等你处理时弹出通知。")).toBe(true);
  expect(app.accessibility("id:notifications-switch")?.label).toBe("通知");
});

// --- A bot's skills in the list "/" ------------------------------------------

const skillChat = () => ({
  ...botChat(),
  settings: { model: { isDefault: true }, effort: { isDefault: true }, access: { isDefault: true }, options: { models: ["a/one"], typed: false, efforts: ["low"], access: ["plan" as const] } },
});

test("a task that changed files only the person accepts is short in the Inbox and Tasks, and names the files when opened", async () => {
  const reason = "changes files only the person accepts: docs/adr/0002-core-boundary.md";
  const short = "waiting for you to accept the task";
  const w = running();
  const waiting = task("t1", "pending", { title: "Keep the core fixed", reason });
  w.inbox = [{ kind: "task", task: waiting }];
  w.tasks = [waiting];
  w.taskDetails.set("t1", detailOf(waiting, {}));
  const app = await openApp(w, { width: 1500 });
  await app.waitFor("id:row:task:t1");
  expect(says(app, "row:task:t1", short)).toBe(true);
  expect(says(app, "row:task:t1", reason)).toBe(false);
  await app.press("id:row:task:t1");
  await app.waitFor("id:state-line:t1");
  expect(says(app, "state-line:t1", `Pending, ${reason}`)).toBe(true);
  await app.press("id:nav:tasks");
  await app.waitFor("id:subline:t1");
  expect(says(app, "subline:t1", short)).toBe(true);
  expect(says(app, "subline:t1", reason)).toBe(false);
});

test("leaving a bot's chat while its turn runs and coming back keeps the turn's time", async () => {
  const w = running();
  w.chats.set("chat-b1", turnChat());
  const app = await openRunningBot(w);
  await app.waitFor("id:working-line");
  await app.clock?.runFor(5_000);
  await app.waitUntil(() => says(app, "working-time", "5s"));
  await app.press("id:nav:tasks");
  await app.waitFor("id:working-line", { state: "gone" });
  await app.clock?.runFor(3_000);
  await app.press("id:nav:bot:b1");
  await app.waitFor("id:working-line");
  await app.waitUntil(() => says(app, "working-time", "8s"));
});

test("a task event read with its detail keeps a held review task's chip at one bar", async () => {
  const w = running();
  const own = task("t9", "working", { title: "Own task", step: "work" });
  const B = "261219-bbbb";
  const review =task(B, "working", { title: "Review of Own task", step: "work", reviewOf: "t9", updatedAt: 2 });
  w.tasks = [own, review];
  w.chats.set("chat-t9", chat({ id: "chat-t9", kind: "task", owner: "t9", task: own, lastEventId: "1", messages: [message("m1", `See ${B}.`, { from: "person" })] }));
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange(B) })];
  const app = await openOn("tasks", w, { time: 0 });
  await app.press("id:open:t9");
  await app.waitFor(`id:chip:${B} >> id:bar:now`);
  expect(app.count(`id:chip:${B} >> id:bar:todo`)).toBe(0);
  w.taskDetails.set(B, taskDetail(review, { state: "pending", updatedAt: 3 }));
  await app.clock?.runFor(10_000);
  await app.waitUntil(() => app.accessibility(`id:chip-id:${B}`)?.label?.includes("Pending") === true);
  expect(app.count(`id:chip:${B} >> id:bar:todo`)).toBe(0);
  expect(app.count(`id:chip:${B} >> id:bar:done`)).toBe(0);
});

// --- The skills menu (board ComposerSkills) ----------------------------------

const SKILLS = [
  { name: "review", description: "Read the recent chats and propose what to remember." },
  { name: "learn-link", description: "Fetch a page, a post or a video, write a summary in two languages and file it in the wiki with its tags and the notes it relates to." },
  { name: "weread" },
];
const SERVERS = [
  { name: "wiki", state: "on" },
  { name: "calendar", state: "waiting" },
  { name: "linear", state: "off" },
];

/** A claude bot whose chat has the skills and tool servers given; `takes` is what the server's options say of claude. */
function skillWorld(skills: { name: string; description?: string }[] | null = SKILLS, servers = SERVERS, takes = true): World {
  const w = running();
  w.botsResponse = () => namedBot("Tech Lead");
  w.chats.set("chat-b1", { ...skillChat(), agent: "claude" });
  if (skills !== null) w.skills = skills;
  w.toolServers = servers;
  w.botOptions = { ...BOT_OPTIONS, agents: BOT_OPTIONS.agents.map((agent) => ({ ...agent, skills: takes })) };
  return w;
}

async function openSkills(w: World, options: Parameters<typeof openBotChat>[1] = {}) {
  const app = await openBotChat(w, options);
  await app.waitFor("id:skills-menu");
  await app.press("id:skills-menu");
  await app.waitFor("id:skills-popup");
  return app;
}

for (const [language, on, off, waiting, manage] of [
  ["en-US", "On", "Off", "Waiting for you", "Manage skills"],
  ["zh-CN", "开", "关", "等你确认", "管理技能"],
] as const) {
  test(`${language}: each tool server's state is said in words, and only a waiting one has a dot`, async () => {
    const app = await openSkills(skillWorld(), { languages: [language] });
    expect(app.shows(`id:tool-server:wiki >> text:${on}`)).toBe(true);
    expect(app.shows(`id:tool-server:linear >> text:${off}`)).toBe(true);
    expect(app.shows(`id:tool-server:calendar >> text:${waiting}`)).toBe(true);
    expect(app.accessibility("id:tool-server:calendar")?.name).toContain(waiting);
    expect(app.shows("id:tool-server-dot:calendar")).toBe(true);
    expect(app.shows("id:tool-server-dot:wiki")).toBe(false);
    expect(app.shows(`id:manage-skills >> text:${manage}`)).toBe(true);
  });
}

for (const [row, part] of [
  ["id:manage-skills", "id:section:skills"],
  ["id:tool-server:linear", "id:section:servers"],
] as const) {
  test(`${row} opens the bot's settings at ${part}`, async () => {
    const w = skillWorld();
    // Enough tool servers that the page is long enough to bring either part to its top.
    w.botServers = Array.from({ length: 14 }, (_, index) => ({ name: `server-${index}`, command: "true", args: [], envNames: [] }));
    const app = await openSkills(w);
    await app.press(row);
    await app.waitFor("id:bot-settings");
    await app.waitFor(part);
    // The part stands at the top of the page's scrolling area.
    await app.waitUntil(() => Math.abs(box(app, part).y - box(app, "id:bot-scroll").y) <= 1);
  });
}

test("Back from the settings opened in a topic goes to the bot's own chat, not the topic", async () => {
  const w = topicWorld();
  w.chats.set("chat-b1", botChat());
  w.skills = SKILLS;
  const app = await openOn("bot:b1", w);
  await app.press("id:bot-row:topic:bot-b1.topic-1");
  await app.waitFor("id:skills-menu");
  await app.press("id:skills-menu");
  await app.waitFor("id:manage-skills");
  await app.press("id:manage-skills");
  await app.waitFor("id:bot-settings");
  await app.press("id:back");
  // The bot's page, with the bot's own chat beside its tasks.
  await app.waitFor("id:who:m2");
});

// The button that jumps to the end of a chat or a running output (boards ChatJump).

/** A task chat of 40 messages; `after` are what the chat's stream sends, each this long after the one before. */
function jumpWorld(after: readonly (readonly [number, unknown])[] = []) {
  const made = stripWorld();
  made.w.chatStreams.set("chat-t1", { body: "", open: true, parts: after.map(([delay, event], index) => ({ delay, body: turnFrame(index + 2, event) })) });
  return made;
}
const laterMessage = (id: string, text = `A later message ${id}.`) => ({ type: "message", message: message(id, text, { time: 9_000_000 }) });

for (const [id, ground] of [["light", "#f9f9fbff"], ["dark", "#2d2d32ff"], ["paper", "#fbf8f2ff"], ["paper-dark", "#332e28ff"]] as const) {
  test(`jump: ${id}: the button's face has the ground the board draws`, async () => {
    const theme = FOUR.find((one) => one.id === id);
    const made = jumpWorld();
    made.w.files.set(SETTINGS, JSON.stringify({ askedService: true, ...(theme?.choice === undefined ? {} : { theme: theme.choice }) }));
    const app = await openStripWorld(made, { time: 100_000, colorScheme: theme?.scheme ?? "light" });
    await toTop(app);
    await app.waitFor("id:jump");
    expect(app.viewStyle("id:jump-face")?.backgroundColor).toBe(ground);
  });
}

test("jump: with a question docked the button stands above the dock, and in Chinese its name is Chinese", async () => {
  const made = jumpWorld([[5_000, laterMessage("m41")]]);
  made.w.chats.set("chat-t1", { ...chatIn(made.w, "chat-t1"), questions: [{ id: "q1", text: "Keep old chats?", askedAt: 1, freeText: true }] });
  const app = await openApp(made.w, { time: 100_000, languages: ["zh-CN"] });
  await app.press("id:nav:tasks");
  await app.press("id:open:t1");
  await app.waitFor("id:question-dock");
  await app.scroll("id:messages", -1_500);
  await app.waitFor("id:jump");
  const button = app.layout("id:jump");
  const dock = app.layout("id:question-dock");
  expect(button !== null && dock !== null && near(dock.y + 8 - (button.y + button.height), 12)).toBe(true);
  expect(app.accessibility("id:jump")?.label).toBe("跳到最新");
  await app.clock?.runFor(6_000);
  await app.waitFor("id:jump-dot");
  expect(app.accessibility("id:jump")?.label).toBe("跳到最新，下面有新消息");
});

const FOLDER = "/Users/p/code/alpha/.operad-worktrees/t3 with space";
const opens = (w: World): string[][] => w.ran.filter((line) => line[0] === "/usr/bin/open");

/** The app on the Tasks page with task t3 working; `folder` is what its detail says. */
function withFolder(folder: string | undefined): World {
  const w = running();
  const summary = task("t3", "working", { step: "work" });
  w.tasks = [summary];
  w.taskDetails.set("t3", taskDetail(summary, folder === undefined ? {} : { folder }));
  w.apps = ["dev.zed.Zed", "com.apple.dt.Xcode"];
  return w;
}

async function editorTask(w: World) {
  const app = await openOn("tasks", w);
  await app.waitFor("id:open:t3");
  // The button is the opened task's alone: the rows have none.
  expect(app.shows("id:editor:t3")).toBe(false);
  await app.press("id:open:t3");
  await app.waitFor("id:more:t3");
  return app;
}

test("an opened task whose folder the server names has the editor button, left of More actions", async () => {
  const app = await editorTask(withFolder(FOLDER));
  await app.waitFor("id:editor:t3");
  expect(app.accessibility("id:editor:t3")?.label).toBe("Open in editor");
  const button = app.layout("id:editor:t3");
  const more = app.layout("id:more:t3");
  if (button === null || more === null) throw new Error("no bounds");
  expect([button.width, button.height]).toEqual([30, 30]);
  expect(button.x + button.width).toBeLessThanOrEqual(more.x);
});

test("the editor button standing last is not shifted in a narrow window", async () => {
  const w = withFolder(FOLDER);
  const finished = task("t3", "done");
  w.tasks = [finished];
  w.taskDetails.set("t3", taskDetail(finished, { folder: FOLDER }));
  const app = await openOn("tasks", w, { width: 640 });
  await app.waitFor("id:filter:done");
  await app.press("id:filter:done");
  await app.waitFor("id:open:t3");
  await app.press("id:open:t3");
  await app.waitFor("id:editor:t3");
  expect(app.count("id:more:t3")).toBe(0);
  expect(inPane(app, "id:sheet", "id:editor:t3").right).toBe(-12);
});

test("the editor button's icon is mid with the keyboard's focus", async () => {
  const app = await editorTask(withFolder(FOLDER));
  await app.waitFor("id:editor:t3 >> id:tone:weak");
  const ringed = (): boolean => (app.viewStyle("id:editor:t3")?.boxShadow ?? []).some((layer) => layer.color === "#35569eff");
  for (let tabs = 0; tabs < 80 && !ringed(); tabs += 1) await app.keyboard.press("Tab");
  expect(ringed()).toBe(true);
  expect(app.count("id:editor:t3 >> id:tone:mid")).toBe(1);
});

test("a folder on another machine shows the button disabled, which says why and opens nothing", async () => {
  const w = withFolder(undefined);
  w.taskDetails.set("t3", taskDetail(task("t3", "working", { step: "work" }), { folderElsewhere: true }));
  w.files.set(SETTINGS, JSON.stringify({ editor: { id: "dev.zed.Zed", name: "Zed" } }));
  const app = await editorTask(w);
  await app.waitFor("id:editor:t3");
  const node = app.accessibility("id:editor:t3");
  expect(node?.label).toBe("Open in editor");
  expect(node?.description).toBe("The folder is on another machine");
  expect(app.viewStyle("id:editor:t3")?.opacity).toBeCloseTo(0.45);
  await app.hover("id:editor:t3");
  await app.clock?.runFor(1_000);
  await app.waitFor("text:The folder is on another machine");
  expect(app.enabled("id:editor:t3")).toBe(false);
  // A click where it stands: `press` takes no disabled control.
  await app.drag("id:editor:t3", { x: 0 });
  await app.waitFor("id:state-line:t3");
  expect(opens(w)).toEqual([]);
  expect(app.shows("id:section:editor:item")).toBe(false);
});

test("an opened task with no folder in its detail has no button and no gap for it", async () => {
  const without = await editorTask(withFolder(undefined));
  await without.waitFor("id:state-line:t3");
  expect(without.shows("id:editor:t3")).toBe(false);
  const plain = without.layout("id:more:t3");
  const withIt = await editorTask(withFolder(FOLDER));
  await withIt.waitFor("id:editor:t3");
  // More stands at the toolbar's end either way.
  expect(withIt.layout("id:more:t3")?.x).toBe(plain?.x);
});

test("a press with no editor opens Settings at Editor; a row chosen there is stored, and the press then opens the folder", async () => {
  const w = withFolder(FOLDER);
  const app = await editorTask(w);
  await app.waitFor("id:editor:t3");
  await app.press("id:editor:t3");
  await app.waitFor("id:editor-row:dev.zed.Zed");
  expect(opens(w)).toEqual([]);
  expect(app.shows("text:A task's folder opens in this app.")).toBe(true);
  expect(app.accessibility("id:section:editor:item")?.selected).toBe(true);
  // None chosen: the editors found, and no others, none checked.
  expect(app.shows("id:editor-row:com.microsoft.VSCode")).toBe(false);
  for (const id of ["dev.zed.Zed", "com.apple.dt.Xcode"]) expect(app.accessibility(`id:editor-row:${id}`)?.checked).toBe("false");
  expect(app.shows("id:editor-other")).toBe(true);
  await app.press("id:editor-row:dev.zed.Zed");
  await app.waitUntil(() => app.accessibility("id:editor-row:dev.zed.Zed")?.checked === "true");
  expect(app.accessibility("id:editor-row:com.apple.dt.Xcode")?.checked).toBe("false");
  expect(JSON.parse(w.files.get(SETTINGS) ?? "{}").editor).toEqual({ id: "dev.zed.Zed", name: "Zed" });
  await app.press("id:nav:tasks");
  await app.press("id:open:t3");
  await app.waitFor("id:editor:t3");
  await app.press("id:editor:t3");
  await app.waitUntil(() => opens(w).length === 1);
  expect(opens(w)).toEqual([["/usr/bin/open", "-b", "dev.zed.Zed", FOLDER]]);
});

test("a folder that cannot be opened is said under the toolbar", async () => {
  const w = withFolder(FOLDER);
  w.files.set(SETTINGS, JSON.stringify({ editor: { id: "dev.zed.Zed", name: "Zed" } }));
  w.openFails = `The file ${FOLDER} does not exist.`;
  const app = await editorTask(w);
  await app.waitFor("id:editor:t3");
  await app.press("id:editor:t3");
  await app.waitFor(`text:The file ${FOLDER} does not exist.`);
});

test("Settings > Editor is the last section; Other app… adds the chosen app, and one removed since is none chosen", async () => {
  const w = running();
  w.apps = ["dev.zed.Zed", "com.example.edit"];
  w.appChosen = ["com.example.edit", "My Edit"];
  const app = await openOn("settings", w);
  await app.waitFor("id:section:editor:item");
  const above = app.layout("id:section:language:item");
  const last = app.layout("id:section:editor:item");
  expect((last?.y ?? 0) > (above?.y ?? 0)).toBe(true);
  await app.press("id:section:editor:item");
  await app.waitFor("id:editor-other");
  await app.press("id:editor-other");
  await app.waitFor("id:editor-row:com.example.edit");
  expect(app.accessibility("id:editor-row:com.example.edit")?.checked).toBe("true");
  expect(app.shows("text:My Edit")).toBe(true);
  // The app is removed: the list read again when the section opens has no row for it and nothing checked.
  w.apps = ["dev.zed.Zed"];
  await app.press("id:section:language:item");
  await app.press("id:section:editor:item");
  await app.waitUntil(() => !app.shows("id:editor-row:com.example.edit"));
  expect(app.accessibility("id:editor-row:dev.zed.Zed")?.checked).toBe("false");
});

test("the sheet beside the Inbox list is an opened task too: it has the button", async () => {
  const w = withFolder(FOLDER);
  const summary = task("t3", "pending", { reason: "waiting" });
  w.taskDetails.set("t3", taskDetail(summary, { folder: FOLDER }));
  w.inbox = [{ kind: "task", task: summary }];
  const app = await openOn("inbox", w);
  await app.waitFor("id:editor:t3");
});

test("the Inbox sheet drops the editor button when the task changes and its new detail names no folder", async () => {
  const w = running();
  const first = task("t3", "working", { title: "First", step: "work" });
  w.inbox = [{ kind: "task", task: first }];
  w.tasks = [first];
  w.taskDetails.set("t3", taskDetail(first, { folder: FOLDER }));
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("t3") })];
  const app = await openOn("inbox", w);
  await app.waitFor("id:editor:t3");
  const changed = task("t3", "working", { title: "First, changed", step: "work", updatedAt: 2 });
  w.inbox = [{ kind: "task", task: changed }];
  w.tasks = [changed];
  w.taskDetails.set("t3", taskDetail(changed));
  await app.clock?.runFor(10_000);
  await app.waitFor("text:First, changed");
  await app.waitFor("id:editor:t3", { state: "gone" });
  expect(app.shows("id:editor:t3")).toBe(false);
});

test("the Inbox sheet drops the editor button when the task changes and its new detail read fails", async () => {
  const w = running();
  const first = task("t3", "working", { title: "First", step: "work" });
  w.inbox = [{ kind: "task", task: first }];
  w.tasks = [first];
  w.taskDetails.set("t3", taskDetail(first, { folder: FOLDER }));
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("t3") })];
  const app = await openOn("inbox", w);
  await app.waitFor("id:editor:t3");
  const changed = task("t3", "working", { title: "First, changed", step: "work", updatedAt: 2 });
  w.inbox = [{ kind: "task", task: changed }];
  w.tasks = [changed];
  w.taskDetailResponses.set("t3", () => ({ status: 503, body: { message: "unavailable" } }));
  await app.clock?.runFor(10_000);
  await app.waitFor("text:First, changed");
  await app.waitFor("id:editor:t3", { state: "gone" });
  expect(app.shows("id:editor:t3")).toBe(false);
});

test("the Inbox sheet drops the editor button when another task is shown while the first task's read is unanswered", async () => {
  const w = running();
  const first = task("t3", "working", { title: "First", step: "work", updatedAt: 1 });
  const second = task("t4", "working", { title: "Second", step: "work", updatedAt: 1 });
  const ask = (attached: TaskSummary) => ({ kind: "question" as const, chat: "chat-t3", question: { id: "q1", text: "Which one?", askedAt: 1 }, task: attached });
  w.inbox = [ask(first)];
  w.tasks = [first, second];
  w.taskDetails.set("t3", taskDetail(first, { folder: FOLDER }));
  w.taskDetails.set("t4", taskDetail(second, { folder: FOLDER }));
  w.changeStreams = [changesAt({ after: 10_000, event: { type: "question", chat: "chat-t3" } }, { after: 10_000, event: { type: "question", chat: "chat-t3" } })];
  const app = await openOn("inbox", w);
  await app.waitFor("id:editor:t3");
  const changed = task("t3", "working", { title: "First, changed", step: "work", updatedAt: 2 });
  w.inbox = [ask(changed)];
  w.taskDetailResponses.set("t3", () => ({ body: "", parts: [{ delay: 60_000, body: JSON.stringify(taskDetail(changed, { folder: FOLDER })) }] }));
  await app.clock?.runFor(10_000);
  await app.waitFor("text:First, changed");
  // The same task is only read again: its button stays until the answer.
  expect(app.shows("id:editor:t3")).toBe(true);
  // Another task is shown while that read is still unanswered.
  w.inbox = [ask(second)];
  w.taskDetailResponses.set("t4", () => ({ body: "", parts: [{ delay: 60_000, body: JSON.stringify(taskDetail(second, { folder: FOLDER })) }] }));
  await app.clock?.runFor(10_000);
  await app.waitFor("text:Second");
  expect(app.shows("id:editor:t4")).toBe(false);
  expect(app.shows("id:editor:t3")).toBe(false);
});

/** The server's read of the queues, with one task in one queue of the project p1. */
function queueRoutes(): Record<string, (request: StubRequest) => StubResponse> {
  const read = (): StubResponse => ({
    body: {
      projects: [{ project: "p1", queues: [{ name: "claude", places: 1, used: 1, tasks: [{ id: "t1", title: "In the queue", state: "working", queue: "claude", since: 1, waitsFor: [], held: true }] }] }],
      agents: [],
      nodes: [],
    },
  });
  return Object.fromEntries(["", "?*"].map((query) => [`GET ${LOCAL}/v1/queues${query}`, read]));
}

async function openQueuesCard(app: Awaited<ReturnType<typeof openApp>>): Promise<void> {
  await app.type("id:draft", "/queues");
  await app.press("id:command:/queues");
  await app.waitFor("id:card-row:p1/claude:t1");
}

/** A world whose bot's chat holds one message. */
function releaseChat(): World {
  const w = running();
  w.chats.set("chat-b1", chat({ id: "chat-b1", kind: "bot", owner: "b1", messages: [message("m1", "Plan the release", { from: "person" })] }));
  return w;
}

test("the card of /queues is gone after another chat is opened, from its line or from the sidebar", async () => {
  const app = await openOn("bot:b1", releaseChat(), { network: queueRoutes() });
  await app.waitFor("text:Plan the release");
  await openQueuesCard(app);
  await app.press("id:card-row:p1/claude:t1");
  await app.waitFor("text:Do the work");
  await app.press("id:nav:bot:b1");
  await app.waitFor("text:Plan the release");
  expect(app.shows("id:command-card")).toBe(false);

  await openQueuesCard(app);
  await app.press("id:nav:inbox");
  await app.waitFor("id:command-card", { state: "gone" });
  await app.press("id:nav:bot:b1");
  await app.waitFor("text:Plan the release");
  expect(app.shows("id:command-card")).toBe(false);
});

test("the card of a bot's chat is gone after one of its topics is opened", async () => {
  const w = topicWorld();
  const app = await openOn("bot:b1", w, { network: queueRoutes() });
  await app.waitFor("id:draft");
  await openQueuesCard(app);
  await app.press(`id:${T1}`);
  await app.waitFor("id:topic:bot-b1.topic-1");
  expect(app.shows("id:command-card")).toBe(false);
  await app.press("id:bot-row:main");
  await app.waitFor("id:bot-chat:b1");
  expect(app.shows("id:command-card")).toBe(false);
});

test("the card of /usage shows at once what the menu bar last read, also when its own read fails", async () => {
  const w = releaseChat();
  w.usage = [CLAUDE];
  let away = false;
  const usage: StubResponse = { status: 500, body: { message: "the providers are away" } };
  const app = await openOn("bot:b1", w, {
    network: { [`GET ${LOCAL}/v1/settings/agents/usage`]: () => (away ? usage : { body: { usage: w.usage } }) },
  });
  await app.waitFor("text:Plan the release");
  await app.waitUntil(() => w.trays.at(-1) === "20%");
  away = true;
  await app.type("id:draft", "/usage");
  await app.press("id:command:/usage");
  await app.waitFor("id:card-failed");
  expect(app.shows("id:usage-row:claude:0")).toBe(true);
});

// A project's page: its tasks, and the one button that asks a bot about it (boards ProjectTasks, ProjectAsk, ProjectTasksEmpty, ProjectNoBot).
const sentBy = (app: TestApp): number => app.requests().filter((request) => request.method === "POST" && request.url.endsWith("/messages")).length;
const draftText = (app: TestApp): string | null => app.value("id:draft");

test("a project's page with tasks and one bot: Ask {bot} opens the bot's chat with the text in the field, before the draft and once, and sends nothing", async () => {
  const w = running();
  w.chats.set("chat-b1", chat({ id: "chat-b1", kind: "bot", owner: "b1", messages: [message("m1", "Hello", { from: "agent" })] }));
  // A draft already written in the bot's field.
  const app = await openOn("bot:b1", w);
  await app.waitFor("id:draft");
  await app.type("id:draft", "is it red?");
  await app.press("id:nav:project:p1");
  await app.waitFor("id:ask-bot >> text:Ask Scout");
  expect(app.shows("id:group:pending")).toBe(true);
  expect(app.shows("id:no-task")).toBe(false);
  await app.press("id:ask-bot");
  await app.waitFor("id:draft");
  expect(draftText(app)).toBe("About Alpha: is it red?");
  // The cursor is after the text, not at the draft's end.
  await app.type("id:draft", "the build: ");
  await app.waitUntil(() => draftText(app) === "About Alpha: the build: is it red?");
  // The text goes in once.
  await app.press("id:nav:project:p1");
  await app.press("id:ask-bot");
  await app.waitFor("id:draft");
  expect(draftText(app)).toBe("About Alpha: the build: is it red?");
  expect(sentBy(app)).toBe(0);
});

test("a project's page with several bots: Ask a bot lists them, and the one chosen is asked", async () => {
  const w = running();
  w.botsResponse = () => ({ body: { bots: [bot(), bot({ id: "b2", name: "Lint", chat: "chat-b2" })] } });
  w.chats.set("chat-b2", chat({ id: "chat-b2", kind: "bot", owner: "b2", messages: [] }));
  const app = await openOn("project:p1", w);
  await app.waitFor("id:ask-bot >> text:Ask a bot");
  expect(app.shows("id:ask-bot >> id:icon:down")).toBe(true);
  await app.press("id:ask-bot");
  await app.waitFor("id:ask:b2 >> text:Lint");
  await app.press("id:ask:b2");
  await app.waitFor("id:draft");
  expect(draftText(app)).toBe("About Alpha: ");
  expect(app.accessibility("id:nav:bot:b2")?.selected).toBe(true);
});

test("a project's page with tasks and no bot has no button", async () => {
  const w = running();
  w.botsResponse = () => ({ body: { bots: [] } });
  const app = await openOn("project:p1", w);
  await app.waitFor("id:group:pending");
  expect(app.shows("id:tasks-filter")).toBe(true);
  expect(app.shows("id:ask-bot")).toBe(false);
  expect(app.shows("id:ask-new-bot")).toBe(false);
});

test("a project with no task, and a bot: No task yet, one line and one button, with no filters", async () => {
  const w = running();
  w.tasks = [];
  w.chats.set("chat-b1", chat({ id: "chat-b1", kind: "bot", owner: "b1", messages: [] }));
  const app = await openOn("project:p1", w);
  await app.waitFor("id:no-task >> text:No task yet");
  expect(app.shows("text:Tasks are opened by your bots. Ask one to open the first task.")).toBe(true);
  expect(app.shows("id:tasks-filter")).toBe(false);
  expect(app.count("id:ask-bot")).toBe(1);
  await app.press("id:no-task >> id:ask-bot");
  await app.waitFor("id:draft");
  expect(draftText(app)).toBe("About Alpha: ");
});

test("a project with no task and no bot: the line says to make a bot, and the button is New bot", async () => {
  const w = running();
  w.tasks = [];
  w.botsResponse = () => ({ body: { bots: [] } });
  const app = await openOn("project:p1", w);
  await app.waitFor("id:no-task >> text:No task yet");
  expect(app.shows("text:Tasks are opened by your bots. Make a bot first.")).toBe(true);
  await app.press("id:no-task >> id:ask-new-bot >> text:New bot");
  await app.waitFor("id:no-task", { state: "gone" });
  expect(app.accessibility("id:nav:bot:b1")).toBeNull();
});

test("Back from a scheduled task of a project's page leads to that page, with its button, and the sidebar keeps the project marked", async () => {
  const w = running();
  w.scheduled = [repeating({ owner: { type: "project", id: "p1" } })];
  const app = await openOn("project:p1", w);
  await app.press("id:filter:scheduled");
  await app.waitFor("id:open:s1");
  await app.press("id:open:s1");
  await app.waitFor("id:back");
  expect(app.accessibility("id:nav:project:p1")?.selected).toBe(true);
  await app.press("id:back");
  await app.waitFor("id:ask-bot");
  expect(app.spanStyle("id:title >> text:Alpha").fontSize).toBe(26);
  expect(app.accessibility("id:nav:project:p1")?.selected).toBe(true);
});

test("an empty Main chat says the bot is ready with three rows; a press starts a message and sends nothing, and the rows go with the first one", async () => {
  const w = running();
  w.botsResponse = () => namedBot("Assistant");
  w.chats.set("chat-b1", chat({ lastEventId: "1" }));
  const app = await openOn("inbox", w);
  await app.waitFor("id:nav:bot:b1");
  await app.press("id:nav:bot:b1");
  await app.waitFor("id:first-chat >> text:Assistant is ready");
  for (const word of ["Write to it below, or start with one of these.", "Make something new", "Add a project", "Do something on a schedule"]) {
    expect(app.shows(`id:first-chat >> text:${word}`)).toBe(true);
  }
  await app.waitFor("id:bot-row:main >> text:No message yet");
  await app.press("id:first:project");
  expect(draftText(app)).toBe("Add the project in the folder ");
  await app.press("id:first:make");
  expect(draftText(app)).toBe("I want to make ");
  // The field has the keyboard, with the cursor after the start.
  for (const key of ["a", "Space", "g", "a", "m", "e"]) await app.keyboard.press(key);
  expect(draftText(app)).toBe("I want to make a game");
  expect(w.sent.get("chat-b1")).toBeUndefined();
  await app.press("id:send");
  await app.waitFor("id:first-chat", { state: "gone" });
});

const SMALL = { width: 900, height: 500 };

const changed = (sign: string): string => Array.from({ length: 40 }, (_, at) => `${sign}   "line-${at}": true,`).join("\n");

/** The longest questions the server asks, each with the ids of what answers it. */
const LONG_QUESTIONS = [
  {
    name: "a settings change with 40 lines of each side",
    question: {
      id: "q1",
      text: `Change .operad/project.json of alpha?\n\n${changed("-")}\n${changed("+")}`,
      askedAt: 1,
      choices: [{ label: "Apply" }, { label: "Do not apply" }],
    },
    answers: ["id:choice:q1:0", "id:choice:q1:1"],
  },
  {
    name: "an add_project question with a long settings file",
    question: {
      ...ADD_QUESTION,
      details: [...ADD_QUESTION.details.slice(0, 3), { label: ".operad/project.json", value: changed(" ") }],
    },
    answers: ["id:choice:q1:0", "id:choice:q1:1", "id:answer:q1", "id:submit-answer:q1"],
  },
  {
    name: "a command question with its three choices",
    question: {
      id: "q1",
      text: `Run this command?\n\n${changed("")}`,
      askedAt: 1,
      freeText: true,
      choices: [{ label: "allow_once" }, { label: "Allow all in this chat" }, { label: "reject_once" }],
    },
    answers: ["id:choice:q1:0", "id:choice:q1:1", "id:choice:q1:2", "id:answer:q1", "id:submit-answer:q1"],
  },
];

/** The Inbox of `askedWorld` asks `question` instead. */
function askInstead(w: World, question: unknown): void {
  w.inbox = [{ kind: "question", chat: "chat-t2", question, task: task("t2", "working", { title: "Keep going", step: "work" }) }];
}

/** The two places a question stands at the foot: under an Inbox item, and in the opened chat. */
const FEET = ["the Inbox", "a chat"] as const;

for (const foot of FEET) {
  for (const long of LONG_QUESTIONS) {
    test(`${long.name} leaves every answer inside a small window, at the foot of ${foot}`, async () => {
      const w = askedWorld();
      askInstead(w, long.question);
      w.chats.set("chat-t2", { ...chatIn(w, "chat-t2"), questions: [long.question] });
      const app = await openApp(w, SMALL);
      if (foot === "a chat") {
        await app.press("id:nav:tasks");
        await app.press("id:open:t2");
      }
      await app.waitFor("id:question-card:q1");
      for (const answer of long.answers) {
        const place = box(app, answer);
        expect(place.y >= 0 && place.y + place.height <= SMALL.height).toBe(true);
      }
      // Tab comes to the last choice, and Return answers with it.
      const last = long.question.choices.length - 1;
      const onIt = (): boolean => (app.viewStyle(`id:choice:q1:${last}`)?.boxShadow ?? []).some((layer) => layer.color === "#35569eff");
      for (let tabs = 0; tabs < 60 && !onIt(); tabs += 1) await app.keyboard.press("Tab");
      expect(onIt()).toBe(true);
      await app.keyboard.press("Enter");
      await app.waitUntil(() => w.answers.length === 1);
      expect(JSON.parse(w.answers[0] ?? "{}")).toEqual({ choice: long.question.choices[last]?.label });
    });
  }
}

test("a long question's text scrolls inside its own height, to its last row", async () => {
  const w = askedWorld();
  const question = LONG_QUESTIONS[1]?.question;
  askInstead(w, question);
  const app = await openApp(w, SMALL);
  await app.waitFor("id:question-card:q1");
  const room = box(app, "id:question-text:q1");
  expect(room.height).toBe(175);
  await app.scroll("id:question-text:q1", 10_000);
  const rows = box(app, "id:question-rows:q1");
  expect(rows.height).toBeGreaterThan(room.height);
  expect(rows.y + rows.height <= room.y + room.height).toBe(true);
});

test("a short question's text is as tall as what it says, with nothing to scroll", async () => {
  const w = askedWorld();
  askInstead(w, ADD_QUESTION);
  const app = await openApp(w);
  await app.waitFor("id:question-card:q1");
  const text = box(app, "id:question-text:q1");
  const rows = box(app, "id:question-rows:q1");
  // The rows keep their 4 points below, and the choices follow 8 points after that.
  expect(text.y + text.height).toBe(rows.y + rows.height + 4);
  expect(box(app, "id:choice:q1:0").y).toBe(text.y + text.height + 8);
});

test("two long questions in one chat share the height of their texts", async () => {
  const w = askedWorld();
  const long = LONG_QUESTIONS[0]?.question;
  if (long === undefined) throw new Error("no question");
  w.chats.set("chat-t2", { ...chatIn(w, "chat-t2"), questions: [long, { ...long, id: "q2" }] });
  w.inbox = [];
  const app = await openApp(w);
  await app.press("id:nav:tasks");
  await app.press("id:open:t2");
  await app.waitFor("id:question-card:q2");
  expect(box(app, "id:question-text:q1").height).toBe(140);
  expect(box(app, "id:question-text:q2").height).toBe(140);
  const low = box(app, "id:choice:q2:1");
  expect(low.y + low.height <= 800).toBe(true);
});

// The pixel pictures of bots (Settings > Theme > Bot Avatar, board PixelGameApp).
const BOT_SWITCH = "id:bot-avatar-switch";

/** Two bots and a project; `kept` is what desktop.json holds of the switch. */
function pictured(kept?: unknown): World {
  const w = running();
  w.botsResponse = () => ({ body: { bots: [bot({ name: "Assistant" }), bot({ id: "b2", name: "Research", chat: "chat-b2" })] } });
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, ...(kept === undefined ? {} : { botAvatar: kept }) }));
  return w;
}

const savedSwitch = (w: World): unknown => (JSON.parse(w.files.get(SETTINGS) ?? "{}") as { botAvatar?: unknown }).botAvatar;

const anyPicture = (app: Opened): boolean => ["b1", "b2"].some((id) => app.shows(`id:avatar-head:${id}`) || app.shows(`id:avatar-bust:${id}`));

async function openBot(app: Opened, id: string): Promise<void> {
  await app.press(`id:nav:bot:${id}`);
  await app.waitFor(`id:bot-chat:${id}`);
}

async function turnBotAvatar(app: Opened): Promise<void> {
  await app.press("id:nav:settings");
  await app.waitFor(BOT_SWITCH);
  await app.press(BOT_SWITCH);
}

test("Bot Avatar is off until the person turns it on: no picture in the sidebar or in the title, and its switch is in the Theme card", async () => {
  for (const kept of [undefined, "yes"]) {
    const app = await openApp(pictured(kept));
    await app.waitFor("id:nav:bot:b2");
    await openBot(app, "b1");
    expect(anyPicture(app)).toBe(false);
    await app.press("id:nav:settings");
    await app.waitFor(BOT_SWITCH);
    expect(app.shows("id:bot-avatar-row >> text:Bot Avatar")).toBe(true);
    expect(app.accessibility(BOT_SWITCH)?.label).toBe("Bot Avatar");
    expect(app.accessibility(BOT_SWITCH)?.checked).toBe("false");
    expect(anyPicture(app)).toBe(false);
  }
});

test("turned on, each bot has its head in the sidebar and the chat's title its upper body, at once; turned off, both go", async () => {
  const w = pictured();
  const app = await openApp(w);
  await app.waitFor("id:nav:bot:b2");
  const project = app.layout("id:nav:project:operad >> text:operad");
  const plain = app.layout("id:nav:bot:b1 >> text:Assistant");
  await turnBotAvatar(app);
  // At once, with no restart and no other page opened.
  expect(app.accessibility(BOT_SWITCH)?.checked).toBe("true");
  expect(app.shows("id:avatar-head:b1")).toBe(true);
  expect(app.shows("id:avatar-head:b2")).toBe(true);
  await app.waitUntil(() => savedSwitch(w) === true);
  const head = frame(app, "id:avatar-head:b1");
  expect([head.width, head.height]).toEqual([20, 18]);
  // The name stands 8 after the head (the board); a project's row, with no picture, is where it was.
  const named = frame(app, "id:nav:bot:b1 >> text:Assistant");
  expect(named.x - (head.x + head.width)).toBe(8);
  expect(named.x - (plain?.x ?? 0)).toBe(28);
  expect(app.layout("id:nav:project:operad >> text:operad")).toEqual(project);
  // Decoration: the screen reader hears the row's name alone.
  expect(app.accessibility("id:avatar-head:b1")).toBeNull();
  expect(app.accessibility("id:nav:bot:b1")?.label).toBe("Assistant");

  await openBot(app, "b1");
  const bust = frame(app, "id:avatar-bust:b1");
  expect([bust.width, bust.height]).toEqual([24, 26]);
  expect(frame(app, "id:toolbar >> id:crumb").x - (bust.x + bust.width)).toBe(12);
  expect(app.accessibility("id:avatar-bust:b1")).toBeNull();

  await turnBotAvatar(app);
  expect(anyPicture(app)).toBe(false);
  await app.waitUntil(() => savedSwitch(w) === false);
  await openBot(app, "b1");
  expect(anyPicture(app)).toBe(false);
});

test("a switch kept on shows the pictures at the start, at their own size at 110 % too, and in the 72px sidebar and a narrow window", async () => {
  const w = pictured(true);
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, botAvatar: true, scale: 110 }));
  const app = await openApp(w);
  await app.waitFor("id:avatar-head:b2");
  const head = frame(app, "id:avatar-head:b1");
  expect([head.width, head.height]).toEqual([20, 18]);
  await openBot(app, "b2");
  const bust = frame(app, "id:avatar-bust:b2");
  expect([bust.width, bust.height]).toEqual([24, 26]);

  await app.press("id:sidebar-toggle");
  await app.waitUntil(() => app.accessibility("id:sidebar-toggle")?.label === "Show sidebar");
  expect(app.shows("id:nav:bot:b1 >> id:avatar-head:b1")).toBe(true);

  const narrow = await openApp(pictured(true), { width: 760 });
  await narrow.waitFor("id:nav:bot:b2");
  await openBot(narrow, "b1");
  expect(narrow.shows("id:bot-name >> id:avatar-bust:b1")).toBe(true);
});

// The pixel rooms of projects (Settings > Theme > Pixel rooms, board PixelGameProject).
const ROOM_SWITCH = "id:pixel-rooms-switch";

/** A project with one of each thing; `kept` is what desktop.json holds of the switch. */
function roomed(kept?: unknown, tasks?: TaskSummary[]): World {
  const w = running();
  w.tasks = tasks ?? [
    task("t1", "queued"),
    task("t2", "working", { step: "work", agent: "codex", title: "Make the icons" }),
    task("t3", "working", { step: "check" }),
    task("t4", "pending"),
  ];
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, ...(kept === undefined ? {} : { pixelRooms: kept }) }));
  return w;
}

async function openProject(app: Opened): Promise<void> {
  await app.waitFor("id:nav:project:p1");
  await app.press("id:nav:project:p1");
  await app.waitFor("id:title");
}

/** A project's page, then its button to the room page. */
async function openRoom(app: Opened): Promise<void> {
  await openProject(app);
  await app.press("id:open-room");
  await app.waitFor("id:room-picture");
}

const ringed = (app: Opened, id: string): boolean => (app.viewStyle(id)?.boxShadow ?? []).some((layer) => layer.color === "#35569eff");
const size = (app: Opened, id: string): number[] => {
  const found = frame(app, id);
  return [found.width, found.height];
};

test("Pixel rooms is off until the person turns it on: no button on the project's page; on, one, and the page has no room", async () => {
  const w = roomed();
  const app = await openApp(w);
  await openProject(app);
  await app.waitFor("id:task:t2");
  expect(app.shows("id:open-room")).toBe(false);
  const list = app.layout("id:task:t2");

  await app.press("id:nav:settings");
  await app.waitFor(ROOM_SWITCH);
  expect(app.shows("id:pixel-rooms-row >> text:Pixel rooms")).toBe(true);
  expect(app.accessibility(ROOM_SWITCH)?.checked).toBe("false");
  await app.press(ROOM_SWITCH);
  await app.waitUntil(() => (JSON.parse(w.files.get(SETTINGS) ?? "{}") as { pixelRooms?: unknown }).pixelRooms === true);

  await openProject(app);
  await app.waitFor("id:task:t2");
  expect(app.accessibility("id:open-room")?.label).toBe("Pixel rooms");
  expect(app.shows("id:pixel-room")).toBe(false);
  // The page is as with the switch off.
  expect(app.layout("id:task:t2")).toEqual(list);
  expect(app.texts()).not.toContain("Pixel rooms");
  await app.hover("id:open-room");
  await app.clock?.runFor(1_000);
  expect(app.texts()).toContain("Pixel rooms");
});

test("the button opens the project's room page: its name, the room and its line; Back returns to the project's page", async () => {
  const app = await openApp(roomed(true));
  await openRoom(app);
  await app.waitFor("id:room:desk-0");
  expect(app.texts("id:title")).toContain("Alpha");
  expect(app.shows("id:tasks-filter")).toBe(false);
  // The sidebar still marks the project the page was opened from.
  expect(app.accessibility("id:nav:project:p1")?.selected).toBe(true);
  expect(app.shows("id:room-sign >> text:Alpha")).toBe(true);
  for (const line of ["Queued 1", "Working 2", "Pending 1"]) expect(app.texts()).toContain(line);
  expect(app.accessibility("id:room-count:queued")?.name).toBe("Queued 1");
  for (const thing of ["bell", "folder-0", "pile-0", "machine", "desk-0"]) expect(app.shows(`id:room:${thing}`)).toBe(true);
  // One pixel per point: whole steps, here 3 times, and a person 60 and 71 of the room's pixels from its corner.
  const picture = frame(app, "id:room-picture");
  expect([picture.width, picture.height]).toEqual([960, 540]);
  const person = frame(app, "id:room:desk-0");
  expect([person.x - picture.x, person.y - picture.y, person.width]).toEqual([180, 213, 192]);
  // In the middle of the space that is left, with its line.
  const space = frame(app, "id:room-space");
  const line = frame(app, "id:room-line");
  expect(Math.abs(picture.x - space.x - (space.x + space.width - picture.x - picture.width)) <= 1).toBe(true);
  expect(Math.abs(picture.y - space.y - (space.y + space.height - line.y - line.height)) <= 1).toBe(true);
  expect(line.y + line.height <= 800).toBe(true);
  // The person is a button named by the task; the rest of the picture says nothing, and the sign is a button.
  expect(app.accessibility("id:room:desk-0")?.label).toBe("Make the icons");
  for (const thing of ["bell", "machine", "pile-0"]) expect(app.accessibility(`id:room:${thing}`)).toBeNull();
  expect(app.accessibility("id:room-sign")?.label).toBe("Alpha");
  expect(app.accessibility("id:back")?.label).toBe("Back: Alpha");
  await app.press("id:back");
  await app.waitFor("id:tasks-filter");
  expect(app.shows("id:pixel-room")).toBe(false);
  // Back, not one more page on top of the room: the project's page has no way back.
  expect(app.shows("id:back")).toBe(false);
});

test("a press on a person or on the machine desk opens its task, and Back returns to the room", async () => {
  for (const [thing, id] of [["desk-0", "t2"], ["machine", "t3"]] as const) {
    const app = await openApp(roomed(true));
    await openRoom(app);
    await app.waitFor(`id:room:${thing}`);
    await app.press(`id:room:${thing}`);
    await app.waitUntil(() => app.requests().some((request) => request.url.includes(`/v1/chats/chat-${id}`)));
    await app.waitFor("id:pixel-room", { state: "gone" });
    expect(app.accessibility("id:back")?.label).toBe("Back: Alpha");
    await app.press("id:back");
    await app.waitFor("id:room-picture");
  }
});

test("the sign and the things that are no task's open the project's page, and the way back and the button lead to the room again", async () => {
  const things = [
    task("t1", "working", { step: "work", agent: "codex" }),
    task("t2", "queued"),
    task("t3", "pending"),
    task("t4", "pending", { reasonLine: { code: "step-failed", text: "step failed" }, reason: "step failed" }),
  ];
  const app = await openApp(roomed(true, things));
  await openRoom(app);
  for (const thing of ["id:room-sign", "id:room:pile-0", "id:room:folder-0", "id:room:bell", "id:room:failed"]) {
    await app.press(thing);
    await app.waitFor("id:tasks-filter");
    expect(app.texts("id:title")).toContain("Alpha");
    // The page the room was opened from, not one more on top of it.
    expect(app.shows("id:back")).toBe(false);
    await app.press("id:open-room");
    await app.waitFor("id:room-picture");
  }
});

test("from the page Projects the sign opens the room page, whose sign opens the project's page; each Back goes one page", async () => {
  const app = await openApp(roomed(true));
  await openRooms(app);
  await app.press("id:room-sign");
  await app.waitFor("id:room-space");
  expect(app.accessibility("id:back")?.label).toBe("Back: Projects");
  expect(app.accessibility("id:group-heading:projects")?.selected).toBe(true);
  await app.press("id:room-sign");
  await app.waitFor("id:tasks-filter");
  await app.press("id:back");
  await app.waitFor("id:room-space");
  await app.press("id:back");
  await app.waitFor("id:rooms-grid");
});

test("Tab reaches the sign and each person in the room, and Enter and Space open them; the things are not reached", async () => {
  for (const key of ["Enter", "Space"] as const) {
    const app = await openApp(roomed(true));
    await openRoom(app);
    await app.waitFor("id:room:desk-0");
    expect(ringed(app, "id:room-sign")).toBe(false);
    for (let tabs = 0; tabs < 40 && !ringed(app, "id:room-sign"); tabs += 1) await app.keyboard.press("Tab");
    expect(ringed(app, "id:room-sign")).toBe(true);
    // The next stop is the person: the bell, the folder, the pile and the machine desk drawn between them are none.
    await app.keyboard.press("Tab");
    expect(ringed(app, "id:room:desk-0")).toBe(true);
    await app.keyboard.press(key);
    await app.waitUntil(() => app.requests().some((request) => request.url.includes("/v1/chats/chat-t2")));
    await app.waitFor("id:pixel-room", { state: "gone" });
  }
});

/** A view's place and size in points: with several screen pixels per point, `layout` answers in pixels. */
const inPoints = (app: Opened, id: string, pixels: number) => {
  const found = frame(app, id);
  return { x: found.x / pixels, y: found.y / pixels, width: found.width / pixels, height: found.height / pixels };
};

test("the room follows the window in half steps on a screen with 2 pixels per point, and a task keeps its desk", async () => {
  const w = roomed(true, [
    task("t1", "working", { step: "work", agent: "claude", title: "older", createdAt: 1 }),
    task("t2", "working", { step: "work", agent: "claude", title: "newer", createdAt: 2 }),
  ]);
  w.changeStreams = [changesAt({ after: 10_000, event: taskChange("t1") })];
  const app = await openApp(w, { pixels: 2 });
  await openRoom(app);
  await app.waitFor("id:room:desk-1");
  w.tasks = [task("t2", "working", { step: "work", agent: "claude", title: "newer", createdAt: 2 })];
  await app.clock?.runFor(10_000);
  await app.waitFor("id:room:desk-0", { state: "gone" });
  const at = (): number[] => {
    const picture = inPoints(app, "id:room-picture", 2);
    const person = inPoints(app, "id:room:desk-1", 2);
    return [picture.width, picture.height, person.x - picture.x, person.y - picture.y];
  };
  expect(at()).toEqual([960, 540, 288, 267]);
  // Narrow in height first, then in width: the height and the width each decide.
  for (const [width, height, times] of [[1280, 650, 2.5], [1280, 600, 2], [1280, 500, 1.5], [900, 800, 1.5], [1700, 1000, 4]] as const) {
    await app.setViewport(width * 2, height * 2);
    await app.waitUntil(() => inPoints(app, "id:room-picture", 2).width === 320 * times);
    expect(at()).toEqual([320 * times, 180 * times, 96 * times, 89 * times]);
    const picture = frame(app, "id:room-picture");
    const line = inPoints(app, "id:room-line", 2);
    expect(line.y + line.height <= height).toBe(true);
    // The room, and so each thing in it, is on whole screen pixels.
    expect([picture.x, picture.y].every(Number.isInteger)).toBe(true);
    expect(app.accessibility("id:room:desk-1")?.label).toBe("newer");
    expect(app.shows("id:room:desk-0")).toBe(false);
  }
});

test("a screen with 1 pixel per point has whole steps only, and a window too small scrolls at 1 time", async () => {
  const app = await openApp(roomed(true));
  await openRoom(app);
  await app.waitFor("id:room:desk-0");
  await app.setViewport(1280, 600);
  await app.waitUntil(() => frame(app, "id:room-picture").width === 640);
  await app.setViewport(1280, 500);
  await app.waitUntil(() => frame(app, "id:room-picture").width === 320);
  await app.setViewport(1280, 240);
  await app.waitUntil(() => frame(app, "id:room-line").y + frame(app, "id:room-line").height > 240);
  expect(size(app, "id:room-picture")).toEqual([320, 180]);
  const before = frame(app, "id:room-picture").y;
  await app.scroll("id:room-scroll", 200);
  expect(frame(app, "id:room-picture").y).toBeLessThan(before);
});

test("the sign grows with the room, its text 13 at 2 times and never under 12, and neither follows the interface scale", async () => {
  for (const [height, times, font] of [[500, 1.5, 12], [600, 2, 13], [650, 2.5, 16]] as const) {
    const drawn: unknown[] = [];
    for (const scale of [100, 125]) {
      const w = roomed(true);
      w.files.set(SETTINGS, JSON.stringify({ askedService: true, pixelRooms: true, scale }));
      // Wide enough that the height alone decides, at either scale.
      const app = await openApp(w, { width: 1600, height: scale === 100 ? height : height + 30, pixels: 2 });
      await openRoom(app);
      await app.waitUntil(() => inPoints(app, "id:room-picture", 2).width === 320 * times);
      expect(app.spanStyle("id:room-sign >> text:Alpha").fontSize / 2).toBe(font);
      drawn.push([size(app, "id:room-picture"), size(app, "id:room-sign >> id:room-board")[1], size(app, "id:room-name")[1]]);
    }
    expect(drawn[1]).toEqual(drawn[0]);
  }
});

test("the switch turned off while the room page is open leads to the project's page", async () => {
  const app = await openApp(roomed(true), { entry: "./roomsoff-check.tsx", time: 10_000 });
  await openRoom(app);
  await app.clock?.runFor(60_000);
  await app.waitFor("id:room-scroll", { state: "gone" });
  expect(app.shows("id:tasks-filter")).toBe(true);
  expect(app.texts("id:title")).toContain("Alpha");
  expect(app.shows("id:open-room")).toBe(false);
});

test("the frames of the room turn, a person's in 0.8 s and the machine desk's in 1.6 s, and stand at the first one with less motion", async () => {
  for (const reducedMotion of [false, true]) {
    const app = await open("./roomframes-check.tsx", { platform: "macos", clock: {}, reducedMotion });
    const places: string[] = [];
    // Looked at in the middle of each 200 ms, a person's frame.
    await app.clock?.runFor(100);
    for (let frame = 0; frame < 5; frame += 1) {
      await app.press("id:read");
      await app.waitFor("id:value");
      places.push(app.texts().find((text) => text !== "read") ?? "");
      await app.clock?.runFor(200);
    }
    // A step is one frame of 128 to the left; after four a person's turn begins again, the machine desk is at its third frame.
    expect(places).toEqual(reducedMotion ? ["0 0", "0 0", "0 0", "0 0", "0 0"] : ["0 0", "-128 0", "-256 -128", "-384 -128", "0 -256"]);
  }
});

test("the frames of the room stand while the app is not seen, and turn again when it is", async () => {
  const app = await open("./roomframes-check.tsx", { platform: "macos", clock: {} });
  const places = async (): Promise<string> => {
    await app.press("id:read");
    await app.waitFor("id:value");
    return app.texts().find((text) => text !== "read") ?? "";
  };
  await app.setLifecycle("background");
  await app.clock?.runFor(300);
  expect(await places()).toBe("0 0");
  await app.setLifecycle("active");
  await app.clock?.runFor(300);
  // 300 ms after it began again: a person is at its second frame, the machine desk still at its first.
  expect(await places()).toBe("-128 0");
});

test("a project with no task keeps its page's words, and its room page says so under the room", async () => {
  const app = await openApp(roomed(true, []), { width: 760 });
  await openProject(app);
  await app.waitFor("id:no-task");
  expect(app.shows("id:no-task >> text:No task yet")).toBe(true);
  await app.press("id:open-room");
  await app.waitFor("id:room-picture");
  expect(size(app, "id:room-picture")).toEqual([320, 180]);
  expect(app.shows("id:room-line >> text:No task yet")).toBe(true);
});

// The page Projects (board PixelGameRooms): the rooms of all projects, opened by the word Projects in the sidebar
// while the Pixel rooms switch is on.

/** Projects in the sidebar's order, each with `people` agents writing; `kept` as `roomed` has it. */
function manyRooms(count: number, people: number, kept: unknown = true): World {
  const ids = Array.from({ length: count }, (_, at) => `p${at + 1}`);
  const w = roomed(
    kept,
    ids.flatMap((project, at) =>
      Array.from({ length: people }, (_, one) =>
        task(`t${at + 1}-${one + 1}`, "working", { step: "work", agent: "claude", owner: { type: "project", id: project }, title: `work ${at + 1}-${one + 1}` }),
      ),
    ),
  );
  w.projectsResponse = () => ({
    body: { projects: ids.map((id, at) => ({ id, name: at === 0 ? "Zeta" : `Room ${at + 1}`, chat: `chat-${id}`, queues: ["default"], defaultQueue: "default", doneBy: "accept" })) },
  });
  return w;
}

async function openRooms(app: Opened): Promise<void> {
  await app.waitFor("id:group-arrow:projects");
  await app.press("id:group-heading:projects");
  await app.waitFor("id:room-picture");
}

test("switch off: a press on the word Projects folds the group, and there is no page of rooms", async () => {
  const app = await openApp(roomed());
  await app.waitFor("id:nav:project:p1");
  expect(app.shows("id:group-arrow:projects")).toBe(false);
  await app.press("id:group-heading:projects");
  expect(app.shows("id:nav:project:p1")).toBe(false);
  expect(app.shows("id:rooms-scroll")).toBe(false);
  expect(app.shows("id:inbox-list") || app.texts().includes("Inbox")).toBe(true);
});

test("switch on: the word Projects opens the page and is marked; the arrow still folds and unfolds the group", async () => {
  const app = await openApp(manyRooms(2, 1));
  await app.waitFor("id:nav:project:p1");
  expect(app.accessibility("id:group-heading:projects")?.selected).not.toBe(true);
  await openRooms(app);
  expect(app.shows("id:nav:project:p1")).toBe(true);
  expect(app.shows("id:title >> text:Projects") || app.texts("id:title").includes("Projects")).toBe(true);
  expect(app.accessibility("id:group-heading:projects")?.selected).toBe(true);
  // What is seen of the chosen row, with the pointer elsewhere: its fill and its label.
  const seenRow = () => {
    const label = app.spanStyle("id:group-heading:projects >> text:Projects");
    return [app.viewStyle("id:group-row:projects")?.backgroundColor, label.color, label.fontWeight];
  };
  await app.hover("id:nav:inbox");
  expect(seenRow()).toEqual(["#dadae1ff", "#1a1a1eff", 500]);
  await app.press("id:nav:inbox");
  const [fill, color, weight] = seenRow();
  expect([fill === "#dadae1ff", color, weight]).toEqual([false, "#5b5b65ff", 400]);
  await openRooms(app);

  await app.press("id:group-arrow:projects");
  expect(app.shows("id:nav:project:p1")).toBe(false);
  expect(app.accessibility("id:group-arrow:projects")?.expanded).toBe(false);
  expect(app.shows("id:rooms-grid")).toBe(true);
  await app.press("id:group-arrow:projects");
  expect(app.shows("id:nav:project:p1")).toBe(true);

  // The arrow alone does not open the page from another one, and the rest of the row is the word's.
  await app.press("id:nav:inbox");
  await app.press("id:group-arrow:projects");
  expect(app.shows("id:rooms-grid")).toBe(false);
  await app.press("id:group-rest:projects");
  await app.waitFor("id:rooms-grid");
});

test("the rooms stand in the sidebar's order, as many columns as fit, each a group named by its project; one read of the tasks fills them all", async () => {
  // One pixel per point: 2 times or 1. Two: 1.5 where its columns fill more of the width.
  for (const [width, pixels, columns, roomWidth] of [[1700, 1, 2, 640], [1280, 1, 1, 640], [760, 1, 1, 320], [1400, 2, 2, 480]] as const) {
    const w = manyRooms(10, 4);
    const app = await openApp(w, { width, pixels });
    await app.waitFor("id:nav:inbox");
    if (width < 900) await app.press("id:sidebar-toggle");
    await app.waitFor("id:group-arrow:projects");
    const reads = (): number => app.requests().filter((request) => /\/v1\/tasks(\?|$)/.test(request.url)).length;
    const before = reads();
    await openRooms(app);
    await app.waitFor("id:rooms:p10 >> id:room-picture");
    expect(reads() - before).toBe(1);
    const first = inPoints(app, "id:rooms:p1", pixels);
    const second = inPoints(app, "id:rooms:p2", pixels);
    expect(first.width).toBe(roomWidth);
    expect(inPoints(app, "id:rooms:p1 >> id:room-picture", pixels).width).toBe(roomWidth);
    if (columns === 2) expect([second.y, second.x - first.x]).toEqual([first.y, roomWidth + 40]);
    else expect([second.x, second.y > first.y]).toEqual([first.x, true]);
    expect(inPoints(app, "id:rooms:p3", pixels).y).toBeGreaterThan(first.y);
    const group = app.accessibility("id:rooms:p1");
    expect([group?.role, group?.label]).toEqual(["group", "Zeta"]);
    expect(app.shows("id:rooms:p1 >> id:room-sign >> text:Zeta")).toBe(true);
    expect(app.accessibility("id:rooms:p1 >> id:room-sign")?.label).toBe("Zeta");
    expect(app.accessibility("id:rooms:p1 >> id:room:desk-0")?.label).toBe("work 1-1");
    expect(app.shows("id:rooms:p1 >> text:Working 4")).toBe(true);
  }
});

test("a person opens its task and Back returns to the page; the sign and a thing open that project's room page", async () => {
  const things = [
    task("t1", "working", { step: "work", agent: "codex", title: "Make the icons" }),
    task("t2", "queued"),
    task("t3", "pending"),
    task("t4", "pending", { reasonLine: { code: "step-failed", text: "step failed" }, reason: "step failed" }),
  ];
  const app = await openApp(roomed(true, things));
  await openRooms(app);
  await app.press("id:room:desk-0");
  await app.waitUntil(() => app.requests().some((request) => request.url.includes("/v1/chats/chat-t1")));
  await app.waitFor("id:rooms-grid", { state: "gone" });
  // The row stays marked, as the page the task was opened from.
  expect(app.accessibility("id:group-heading:projects")?.selected).toBe(true);
  expect(app.accessibility("id:back")?.label).toBe("Back: Projects");
  await app.press("id:back");
  await app.waitFor("id:room-picture");

  for (const thing of ["id:room-sign", "id:room:pile-0", "id:room:folder-0", "id:room:bell", "id:room:failed"]) {
    await app.press(thing);
    await app.waitFor("id:room-space");
    expect(app.texts("id:title")).toContain("Alpha");
    expect(app.shows("id:tasks-filter")).toBe(false);
    await app.press("id:back");
    await app.waitFor("id:rooms-grid");
  }
});

test("Back from a room page comes to Projects scrolled where it was", async () => {
  const app = await openApp(manyRooms(10, 1));
  await openRooms(app);
  await app.waitFor("id:rooms:p10 >> id:room-picture");
  await app.scroll("id:rooms-scroll", 700);
  const at = frame(app, "id:rooms:p3").y;
  await app.press("id:rooms:p3 >> id:room-sign");
  await app.waitFor("id:room-space");
  expect(app.texts("id:title")).toContain("Room 3");
  await app.press("id:back");
  await app.waitFor("id:rooms:p3 >> id:room-picture");
  await app.waitUntil(() => frame(app, "id:rooms:p3").y === at);
});

test("the sign and each person of the page Projects are reached from the keyboard, and the things are not", async () => {
  const app = await openApp(roomed(true));
  await openRooms(app);
  for (const thing of ["pile-0", "bell", "machine", "folder-0"]) expect(app.accessibility(`id:room:${thing}`)).toBeNull();
  for (let tabs = 0; tabs < 40 && !ringed(app, "id:room-sign"); tabs += 1) await app.keyboard.press("Tab");
  expect(ringed(app, "id:room-sign")).toBe(true);
  // The next stop is the person: the bell, the folder, the pile and the machine desk drawn between them are none.
  await app.keyboard.press("Tab");
  expect(ringed(app, "id:room:desk-0")).toBe(true);
  await app.keyboard.press("shift+Tab");
  await app.keyboard.press("Enter");
  await app.waitFor("id:room-space");
});

test("only the rooms in view turn their frames, and none while the app is not seen", async () => {
  const app = await open("./rooms-check.tsx", { platform: "macos", width: 900, height: 800, clock: {} });
  await app.waitFor("id:rooms:p10 >> id:room-picture");
  const counted = async (): Promise<number> => {
    await app.press("id:count");
    await app.waitFor("id:counted");
    return Number(app.texts("id:counted")[0]);
  };
  /** The projects whose room has any part in the page's visible height. */
  const seen = (): number => {
    const view = frame(app, "id:rooms-scroll");
    return Array.from({ length: 10 }, (_, at) => frame(app, `id:rooms:p${at + 1}`)).filter((room) => room.y < view.y + view.height && room.y + room.height > view.y).length;
  };
  // Four people a room.
  const top = seen();
  expect(top).toBeLessThan(10);
  expect(await counted()).toBe(top * 4);
  await app.scroll("id:rooms-scroll", 1_000);
  expect(await counted()).toBe(seen() * 4);
  await app.setLifecycle("background");
  expect(await counted()).toBe(0);
});

test("the four people of a room page turn their frames, and none while the app is not seen", async () => {
  const app = await open("./roompage-check.tsx", { platform: "macos", width: 1280, height: 800, clock: {} });
  await app.waitFor("id:room:desk-3");
  const counted = async (): Promise<number> => {
    await app.press("id:count");
    await app.waitFor("id:counted");
    return Number(app.texts("id:counted")[0]);
  };
  expect(await counted()).toBe(4);
  await app.setLifecycle("background");
  expect(await counted()).toBe(0);
});

test("with no project the page says what a list with nothing says", async () => {
  const w = roomed(true, []);
  w.projectsResponse = () => ({ body: { projects: [] } });
  const app = await openApp(w);
  await app.waitFor("id:group-arrow:projects");
  await app.press("id:group-heading:projects");
  await app.waitFor("text:Nothing here");
  expect(app.shows("id:rooms-grid")).toBe(false);
});

test("the switch turned off while the page is open leads to the Inbox", async () => {
  const app = await openApp(roomed(true), { entry: "./roomsoff-check.tsx", time: 10_000 });
  await openRooms(app);
  await app.clock?.runFor(60_000);
  await app.waitFor("id:rooms-scroll", { state: "gone" });
  expect(app.shows("id:group-arrow:projects")).toBe(false);
  expect(app.texts()).toContain("Inbox");
  expect(app.shows("id:room-picture")).toBe(false);
});
