// A stand-in for the server, for the app's tests: the answers of the few
// requests the Inbox makes, by `"<METHOD> <URL>"` for `nsh/test`'s `network`.
// It is never the real server, and the token it accepts is a made-up word.
import type { StubRequest, StubResponse } from "nsh/test";
import type { Bot, Chat, Project, TaskSummary, Topic } from "../../desktop/src/api/operad-api";
import { bot } from "../../desktop/test/fixtures";
import { partOf } from "../../desktop/test/partof";

export const SERVER = "http://stand-in.local:8766";
/** A second stand-in, for a test that changes server. */
export const OTHER_SERVER = "http://other-stand-in.local:8766";
/** The made-up token the stand-in accepts. */
export const TOKEN = "stand-in-token";

type Answer = StubResponse | Promise<StubResponse>;

export interface StandIn {
  /** The items of the inbox, or a whole answer. */
  inbox: () => Answer;
  projects: Pick<Project, "id" | "name" | "chat">[];
  bots: Bot[];
  working: TaskSummary[];
  /** The topics of each bot, by bot id, as the list answers them. */
  topics: Record<string, Topic[]>;
  /** An answer of its own for a read of a bot's topics. */
  topicsHook?: () => Answer | undefined;
  /** An answer of its own for a read of a bot's page; undefined leaves the read to what is held. */
  pageHook?: () => Answer | undefined;
  /** The tasks of the Tasks page: a read answers those in the states it names (and of the project or bot it names). */
  tasks: TaskSummary[];
  /** The query of each read of the tasks, as the URL has it. */
  taskQueries: string[];
  /** An answer of its own for a read of the tasks, by its query; undefined leaves the read to the list. */
  tasksHook?: (query: URLSearchParams) => Answer | undefined;
  queued: TaskSummary[];
  /** The scheduled tasks as the list answers them; undefined is a server that has no such list (it answers 404). */
  scheduled?: Record<string, unknown>[];
  /** An answer of its own for a read of the scheduled tasks; undefined leaves the read to the list. */
  scheduledHook?: () => Answer | undefined;
  /** The runs of each scheduled task, newest first, by task id: a read answers a page of `limit` after the run `after`. */
  scheduledRuns: Record<string, Record<string, unknown>[]>;
  /** The query of each read of the runs, as the URL has it. */
  runQueries: string[];
  /** The wiki: its notes, what a note reads as (none is a 404), and what finding by name and searching the text answer. */
  wiki: {
    notes: { path: string; name: string }[];
    details: Record<string, Record<string, unknown>>;
    found: Record<string, unknown[]>;
    hits: Record<string, unknown[]>;
    /** Every read, as the URL has it. */
    reads: string[];
    /** Every read is refused with this line while it is set. */
    broken?: string;
    /** Only the search of the text is refused with this line while it is set. */
    unsearchable?: string;
    /** An answer of its own for a read of the wiki, by URL; undefined leaves the read to the list. */
    hook?: (url: URL) => Answer | undefined;
  };
  /** Details of tasks by id (for the check of a pending task). */
  details: Record<string, unknown>;
  /** Chats by id, as a read of a chat answers them. */
  chats: Record<string, Chat>;
  /** How long the read of a chat takes, in milliseconds, and how many reads were made. */
  chatDelay: number;
  /** The skills `GET /v1/chats/<id>/tools` says; none set answers as an older server does. */
  skills: { name: string; description?: string }[] | undefined;
  chatReads: number;
  /** What each open of a chat's stream sends, by chat id; it then stays open unless `end`. */
  chatStreams: Record<string, { body: string; parts?: { body: string; delay: number }[]; end?: boolean }>;
  /** The `Last-Event-ID` of each open of a chat's stream. */
  chatOpened: string[];
  /** The query of each open of a chat's stream (`?include=waiting` when the page asks for waiting messages). */
  chatQueries: string[];
  /** The reads of the card of /queues, /today and /doctor, by path; a path without one is a server that has no such read (404). */
  card: Record<string, () => Answer>;
  /** The path and query of each of those reads. */
  cardReads: string[];
  /** The calls a person's action made: the path and the body. */
  posts: { path: string; body: string }[];
  /** Every call of a person's action with its method and query, in order (the body of a file is not read). */
  calls: { method: string; path: string; search: string }[];
  /** What the server offers for a new bot, when a test sets it. */
  botOptions?: unknown;
  /** How often the options of a bot's form were read. */
  optionsReads: number;
  /** How a call is answered, by path; a path without an answer is refused as unknown. */
  answers: Record<string, (body: string) => Answer>;
  /** What `GET /v1/version` says; without it the server is one that has no such route. */
  version?: string;
  /** What each next open of the change stream sends, in order, and what follows it after a time; the stream then stays open. */
  streams: { body: string; parts?: { body: string; delay: number }[]; end?: boolean }[];
  /** The `Last-Event-ID` of each open of the stream. */
  opened: string[];
  inboxReads: number;
  /** How long the answers to the list of projects take, in milliseconds, after the first (the one pairing makes). */
  projectsDelay: number;
  /** How long the first answer to the list of projects takes, in milliseconds. */
  projectsFirstDelay: number;
  projectsReads: number;
  /** Every request is refused with 401 while true. */
  refuse: boolean;
  /** The authorization headers seen, to check that the token goes only to this server. */
  seen: string[];
}

/** A bot's page: its chat's last words, its open topics, and the open and repeating tasks it owns. */
function botPageOf(w: StandIn, id: string): unknown {
  type Held = { readonly owner?: { readonly type?: string; readonly id?: string } };
  const mine = (held: unknown): boolean => (held as Held).owner?.type === "bot" && (held as Held).owner?.id === id;
  const bot = w.bots.find((one) => one.id === id);
  const chat = w.chats[bot?.chat ?? ""] as { readonly messages?: readonly { readonly from: string; readonly text: string; readonly time: number }[] } | undefined;
  const last = chat?.messages?.findLast((message) => message.from !== "note");
  const line = last?.text.trim().split(/\r?\n/, 1)[0]?.trim();
  const topics = w.topics[id] ?? [];
  const open = topics.filter((one) => !one.closed).sort((left, right) => right.lastAt - left.lastAt);
  return {
    main: { ...(line === undefined || line === "" ? {} : { lastLine: line }), ...(last === undefined ? {} : { lastAt: last.time }), working: false, waiting: false },
    topics: open.map((topic) => ({ topic, working: false, waiting: false })),
    closedTopics: topics.length - open.length,
    tasks: w.tasks.filter((task) => mine(task) && task.state !== "done" && task.state !== "closed").map((task) => ({ task, asking: false })),
    scheduled: (w.scheduled ?? []).filter(mine).map((scheduled) => ({ scheduled })),
  };
}

export function makeStandIn(): StandIn {
  return {
    inbox: () => ({ body: { items: [] } }),
    projects: [{ id: "p1", name: "operad", chat: "chat-p1" }],
    bots: [bot({ name: "Telegram" })],
    working: [],
    topics: {},
    tasks: [],
    taskQueries: [],
    queued: [],
    scheduledRuns: {},
    runQueries: [],
    details: {},
    wiki: { notes: [], details: {}, found: {}, hits: {}, reads: [] },
    chats: {},
    chatDelay: 0,
    skills: undefined,
    chatReads: 0,
    chatStreams: {},
    chatOpened: [],
    chatQueries: [],
    card: {},
    cardReads: [],
    posts: [],
    calls: [],
    optionsReads: 0,
    answers: {},
    streams: [],
    opened: [],
    inboxReads: 0,
    projectsDelay: 0,
    projectsFirstDelay: 0,
    projectsReads: 0,
    refuse: false,
    seen: [],
  };
}

function called(w: StandIn, request: StubRequest): Answer {
  const path = new URL(request.url).pathname;
  const body = request.body ?? "";
  w.posts.push({ path, body });
  w.calls.push({ method: request.method, path, search: new URL(request.url).search });
  const answer = w.answers[path];
  return answer === undefined ? { status: 404, body: { message: "no such call" } } : answer(body);
}

export function routes(w: StandIn, server: string = SERVER): Record<string, (request: StubRequest) => Answer> {
  const guard = (answer: (request: StubRequest) => Answer) => (request: StubRequest): Answer => {
    w.seen.push(request.headers["authorization"] ?? "");
    if (w.refuse || request.headers["authorization"] !== `Bearer ${TOKEN}`) return { status: 401, body: { message: "the token is not known" } };
    return answer(request);
  };
  const wiki = (answer: (url: URL) => Answer) =>
    guard((request) => {
      const url = new URL(request.url);
      w.wiki.reads.push(`${url.pathname}${url.search}`);
      if (w.wiki.broken !== undefined) return { status: 409, body: { message: w.wiki.broken } };
      return w.wiki.hook?.(url) ?? answer(url);
    });
  const card = guard((request) => {
    const url = new URL(request.url);
    w.cardReads.push(`${url.pathname}${url.search}`);
    return w.card[url.pathname]?.() ?? { status: 404, body: { message: "no such call" } };
  });
  return {
    [`GET ${server}/v1/queues*`]: card,
    [`GET ${server}/v1/today*`]: card,
    [`GET ${server}/v1/doctor`]: card,
    [`GET ${server}/v1/settings/agents/usage`]: card,
    [`GET ${server}/v1/wiki`]: wiki(() => ({ body: { notes: w.wiki.notes } })),
    [`GET ${server}/v1/wiki/note*`]: wiki((url) => {
      const note = w.wiki.details[url.searchParams.get("path") ?? ""];
      return note === undefined ? { status: 404, body: { message: "There is no such note on the server" } } : { body: note };
    }),
    [`GET ${server}/v1/wiki/find*`]: wiki((url) => ({ body: { notes: w.wiki.found[url.searchParams.get("q") ?? ""] ?? [] } })),
    [`GET ${server}/v1/wiki/search*`]: wiki((url) =>
      w.wiki.unsearchable === undefined ? { body: { notes: w.wiki.hits[url.searchParams.get("q") ?? ""] ?? [] } } : { status: 409, body: { message: w.wiki.unsearchable } },
    ),
    [`GET ${server}/v1/projects`]: guard(() => ({
      delay: (w.projectsReads += 1) === 1 ? w.projectsFirstDelay : w.projectsDelay,
      body: { projects: w.projects.map((project) => ({ ...project, queues: ["default"], defaultQueue: "default", doneBy: "person" })) },
    })),
    [`GET ${server}/v1/bots`]: guard(() => ({ body: { bots: w.bots } })),
    // A bot's page, made from what the stand-in holds, as the server makes it.
    [`GET ${server}/v1/bots/*/page`]: guard((request) => {
      const id = request.url.split("/").at(-2) ?? "";
      return w.pageHook?.() ?? { body: botPageOf(w, id) };
    }),
    [`GET ${server}/v1/bots/*/topics`]: guard((request) => w.topicsHook?.() ?? { body: { topics: w.topics[request.url.split("/").at(-2) ?? ""] ?? [] } }),
    [`GET ${server}/v1/bots/options`]: guard(() => ((w.optionsReads += 1), { body: w.botOptions ?? { agents: [{ name: "claude", models: [], typed: false, efforts: [], access: ["edits"], skills: true }], skills: [], folder: "" } })),
    [`GET ${server}/v1/bots/*`]: guard((request) => {
      const bot = w.bots.find((one) => one.id === request.url.split("/").at(-1));
      return bot === undefined ? { status: 404, body: { message: "no such bot" } } : { body: bot };
    }),
    [`PATCH ${server}/v1/bots/*`]: guard((request) => called(w, request)),
    [`POST ${server}/v1/bots/*/review`]: guard((request) => called(w, request)),
    [`POST ${server}/v1/bots`]: guard((request) => called(w, request)),
    [`POST ${server}/v1/bots/*`]: guard((request) => called(w, request)),
    [`GET ${server}/v1/inbox`]: guard(() => {
      w.inboxReads += 1;
      return w.inbox();
    }),
    [`GET ${server}/v1/version`]: guard(() => (w.version === undefined ? { status: 404, body: { message: "no such call" } } : { body: { version: w.version } })),
    [`GET ${server}/v1/events`]: guard((request) => {
      w.opened.push(request.headers["last-event-id"] ?? "");
      const next = w.streams.shift();
      return { body: next?.body ?? "", ...(next?.parts === undefined ? {} : { parts: next.parts }), open: next?.end !== true };
    }),
    [`GET ${server}/v1/chats/*/events*`]: guard((request) => {
      const id = request.url.split("?")[0]?.split("/").at(-2) ?? "";
      w.chatOpened.push(request.headers["last-event-id"] ?? "");
      w.chatQueries.push(new URL(request.url).search);
      const next = w.chatStreams[id];
      return { body: next?.body ?? "", ...(next?.parts === undefined ? {} : { parts: next.parts }), open: next?.end !== true };
    }),
    [`GET ${server}/v1/chats/*/tools`]: guard(() => (w.skills === undefined ? { status: 404, body: { message: "no such call" } } : { body: { skills: w.skills, toolServers: [] } })),
    // The read of a chat, whole or a part of it (`?limit=`).
    ...Object.fromEntries(["*", "*?*"].map((path) => [`GET ${server}/v1/chats/${path}`, guard((request) => {
      const id = new URL(request.url).pathname.split("/").at(-1) ?? "";
      const chat = w.chats[id];
      w.chatReads += 1;
      return chat === undefined ? { status: 404, body: { message: "no such chat" } } : { delay: w.chatDelay, ...partOf(chat, request) };
    })])),
    [`POST ${server}/v1/chats/*`]: guard((request) => called(w, request)),
    [`PATCH ${server}/v1/chats/*`]: guard((request) => called(w, request)),
    [`DELETE ${server}/v1/chats/*`]: guard((request) => called(w, request)),
    [`POST ${server}/v1/tasks/*`]: guard((request) => called(w, request)),
    [`GET ${server}/v1/scheduled`]: guard(() => w.scheduledHook?.() ?? (w.scheduled === undefined ? { status: 404, body: { message: "no such call" } } : { body: { scheduled: w.scheduled } })),
    [`GET ${server}/v1/scheduled/*/runs*`]: guard((request) => {
      const url = new URL(request.url);
      w.runQueries.push(url.search);
      const id = url.pathname.split("/").at(-2) ?? "";
      const all = w.scheduledRuns[id] ?? [];
      const limit = Number(url.searchParams.get("limit") ?? "50");
      const after = url.searchParams.get("after");
      const from = after === null ? 0 : all.findIndex((run) => run["id"] === after) + 1;
      const page = all.slice(from, from + limit);
      const last = page.at(-1);
      return { body: { runs: page, ...(from + limit < all.length && last !== undefined ? { next: String(last["id"]) } : {}) } };
    }),
    [`GET ${server}/v1/tasks*`]: guard((request) => {
      const url = new URL(request.url);
      if (url.pathname === "/v1/tasks") {
        const states = url.searchParams.getAll("state");
        w.taskQueries.push(url.search);
        const own = w.tasksHook?.(url.searchParams);
        if (own !== undefined) return own;
        const project = url.searchParams.get("project");
        const bot = url.searchParams.get("bot");
        const listed = w.tasks.filter((entry) => {
          const owner = entry.owner;
          if (states.length > 0 && !states.includes(entry.state)) return false;
          if (project !== null && !(owner.type === "project" && owner.id === project)) return false;
          return bot === null || (owner.type === "bot" && owner.id === bot);
        });
        const state = states.length === 1 ? states[0] : undefined;
        return { body: { tasks: [...(state === "working" ? w.working : state === "queued" ? w.queued : []), ...listed] } };
      }
      const id = url.pathname.slice("/v1/tasks/".length);
      const key = decodeURIComponent(`${id}${url.search}`);
      return w.details[key] === undefined ? (w.details[id] === undefined ? { status: 404, body: { message: "no such task" } } : { body: w.details[id] }) : { body: w.details[key] };
    }),
  };
}

/** The chat the stand-in has under `id`; a test that asks for one that is not there fails. */
export function chatIn(w: StandIn, id: string): Chat {
  const found = w.chats[id];
  if (found === undefined) throw new Error(`no chat: ${id}`);
  return found;
}

/** One event of the change stream as the server writes it. */
export function event(id: number, body: Record<string, unknown>): string {
  return `id: ${id}\ndata: ${JSON.stringify(body)}\n\n`;
}
