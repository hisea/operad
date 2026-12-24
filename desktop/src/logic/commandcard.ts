/**
 * The card of /queues, /today, /doctor and /usage, for both apps and free of any view (boards Command* and Phone*):
 * which of them a server offers, what each card says of the server's answers, and the reads of the card that is open. The card
 * is the app's own: nothing of it is sent to an agent or stored in the chat.
 */
import {
  OperadApiError,
  type DoctorCheck,
  type InboxItem,
  type OperadClient,
  type Queue,
  type QueuesAnswer,
  type QueueTask,
  type TaskState,
  type TaskStep,
  type TodayAnswer,
  type TodayProject,
  type Usage,
  type DoctorAnswer,
  type WorkerNode,
} from "../api/operad-api";
import { Answers, CoalescedRead, touchesTasks, type Change, type ReadClock } from "./changes";
import type { Cell, Cells } from "./chatsession";
import { messageOf } from "./host";
import { computerZone, timeOfDay } from "./scheduled";
import { taskReasonText } from "./serverlines";
import { stateIcon, type StateIcon } from "./stateicon";
import { agoChangeDelay, span } from "./steps";
import { taskNote } from "./tasks";
import { questionHeading } from "./serverquestion";
import { knownUsage, readUsage, shareLeft, tightestOf, usageChangeIn } from "./usage";
import { STATE_WORDS, STEP_WORDS, WORDS } from "./words";

export type CardName = "/queues" | "/today" | "/doctor" | "/usage";

export const CARD_NAMES: readonly CardName[] = ["/queues", "/today", "/doctor", "/usage"];

/** The line after each command's name in the list "/". */
export function cardCommandLine(name: CardName): string {
  const lines: Readonly<Record<CardName, string>> = {
    "/queues": WORDS.queuesCommandLine,
    "/today": WORDS.todayCommandLine,
    "/doctor": WORDS.doctorCommandLine,
    "/usage": WORDS.usageCommandLine,
  };
  return lines[name];
}

/** What a card is about: one project, or all of them. */
export interface CardScope {
  readonly project?: string;
}

/** A project's chat and a task's chat are about that project; a bot's chat, and a bot's task, about all of them. */
export function cardScope(chat: { readonly kind: string; readonly owner: string; readonly task?: { readonly owner: { readonly type: string; readonly id: string } } } | undefined): CardScope {
  if (chat === undefined) return {};
  if (chat.kind === "project") return { project: chat.owner };
  return chat.task?.owner.type === "project" ? { project: chat.task.owner.id } : {};
}

const found = new WeakMap<OperadClient, Promise<readonly CardName[]>>();

/** A server that does not know a read answers 404, and one that cannot check itself answers 503: its command is not listed. */
function lacks(error: unknown): boolean {
  return error instanceof OperadApiError && (error.status === 404 || error.status === 503);
}

/**
 * The commands whose reads the server has, asked once for a client. A read that failed for another reason (the server
 * is away) keeps its command, so that the card says the failure, and the next ask reads again. /usage is not asked
 * for: its read asks every provider, and the route is older than the others.
 */
export function cardsOf(client: OperadClient): Promise<readonly CardName[]> {
  const kept = found.get(client);
  if (kept !== undefined) return kept;
  let sure = true;
  const has = (read: Promise<unknown>): Promise<boolean> =>
    read.then(
      () => true,
      (error: unknown) => {
        if (lacks(error)) return false;
        sure = false;
        return true;
      },
    );
  const asked = Promise.all([has(client.listQueues({})), has(client.listToday({})), has(client.readDoctor())]).then((present) => {
    if (!sure) found.delete(client);
    return CARD_NAMES.filter((name, index) => name === "/usage" || present[index] === true);
  });
  found.set(client, asked);
  return asked;
}

/**
 * The open card as the last row of a chat's list. It is a row and not the list's footer: a list keeps a footer's place,
 * with the gap before it, also while there is nothing in it.
 */
export const CARD_ROW = { kind: "card", key: "card" } as const;

export function withCardRow<T>(rows: readonly T[], there: boolean): readonly (T | typeof CARD_ROW)[] {
  return there ? [...rows, CARD_ROW] : rows;
}

// ---------------------------------------------------------------- /queues

export interface AgentLine {
  readonly agent: string;
  readonly name: string;
  readonly used: number;
  /** `62% left`; absent for an agent with no plan to read, or not read yet. */
  readonly left?: string;
  /** The widest `left` can be: the view keeps this much for it, so that a number that comes later moves nothing. */
  readonly room?: string;
}

export interface QueueRow {
  readonly task: string;
  readonly title: string;
  readonly icon: StateIcon;
  readonly iconLabel: string;
  /** `Queue pi`, for a task that stands in another queue than its own. */
  readonly own?: string;
  /** The commands this queue runs for it, shown when the task stands in more than one queue. */
  readonly commands: readonly string[];
  /** What it does or what it waits for; a task id in it is drawn as a pill. */
  readonly status: string;
  readonly since: number;
}

export interface NodeLine {
  readonly name: string;
  readonly online: boolean;
  readonly line: string;
}

export interface QueueBlock {
  readonly key: string;
  readonly name: string;
  readonly used: number;
  readonly places: number;
  readonly label: string;
  readonly node?: NodeLine;
  readonly rows: readonly QueueRow[];
  /** How many waiting tasks are behind the row "N more"; 0 when none is. */
  readonly more: number;
}

export interface QueuesGroup {
  readonly key: string;
  /** The project's name over its queues; absent where the chat is of one project. */
  readonly heading?: string;
  readonly queues: readonly QueueBlock[];
}

export interface QueuesView {
  readonly agents: readonly AgentLine[];
  readonly groups: readonly QueuesGroup[];
}

/** How many of the tasks that wait are shown before "N more". */
export const WAITING_SHOWN = 3;

const AGENT_NAMES: Readonly<Record<string, string>> = { claude: "Claude", codex: "Codex" };

/** A length of time in whole minutes: `0m`, `12m`, `1h 20m`. */
export function elapsedText(ms: number): string {
  return span(Math.floor(Math.max(0, ms) / 60_000) * 60_000);
}

function stateWord(state: TaskState, step: TaskStep | undefined): string {
  return state === "working" && step !== undefined && step !== "work" ? STEP_WORDS[step] : STATE_WORDS[state];
}

/** An older server does not say `held`: a queued task waits, the others hold. */
function holds(task: QueueTask): boolean {
  return task.held ?? task.state !== "queued";
}

/**
 * The waiting codes the card words itself: a place that is not free yet, whether the queue is full or the server says
 * only that the task waits for one. A queued task with any other code shows the server's own line.
 */
const PLACE_WAITS: ReadonlySet<string> = new Set(["waiting-for-place", "queue-full"]);

function queueRow(task: QueueTask, queue: string, shared: ReadonlySet<string>): QueueRow {
  const held = holds(task);
  const own = task.queue === queue ? undefined : WORDS.queueNamed(task.queue);
  const waitingPlace = task.reasonLine === undefined ? task.reason === undefined : PLACE_WAITS.has(task.reasonLine.code);
  const status = held ? stateWord(task.state, task.step) : waitingPlace ? WORDS.waitingForPlace : (taskReasonText(task) ?? WORDS.waitingForPlace);
  const step = task.step === undefined ? {} : { step: task.step };
  return {
    task: task.id,
    title: task.title ?? task.id,
    icon: held ? stateIcon({ state: task.state, ...step }) : stateIcon({ state: "queued", reason: status }),
    iconLabel: held ? stateWord(task.state, task.step) : WORDS.queuedWaiting,
    ...(own === undefined ? {} : { own }),
    commands: shared.has(task.id) ? (task.checks ?? []) : [],
    status,
    since: task.since,
  };
}

/** The tasks that stand in more than one of a project's queues. */
function sharedTasks(queues: readonly Queue[]): ReadonlySet<string> {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const queue of queues) {
    for (const task of queue.tasks) (seen.has(task.id) ? shared : seen).add(task.id);
  }
  return shared;
}

function nodeLine(name: string, nodes: readonly WorkerNode[], now: number): NodeLine {
  const node = nodes.find((one) => one.name === name);
  const line = node?.online === true ? WORDS.online : node?.lastSeenAt === undefined ? WORDS.offline : WORDS.lastSeen(span(Math.max(0, now - node.lastSeenAt)));
  return { name, online: node?.online === true, line };
}

function agentLines(answer: QueuesAnswer, usage: readonly Usage[], plansRead: boolean): readonly AgentLine[] {
  const widest = shareLeft({ label: "", leftPercent: 100 });
  return answer.agents.map((agent) => {
    const row = usage.find((one) => one.id === agent.name);
    const window = row === undefined ? undefined : tightestOf(row);
    return {
      agent: agent.name,
      name: AGENT_NAMES[agent.name] ?? agent.name,
      used: agent.used,
      // A number may be replaced by a later read's, of another width. An agent with no plan has no place once that is known.
      ...(window === undefined && plansRead ? {} : { room: widest }),
      ...(window === undefined ? {} : { left: shareLeft(window) }),
    };
  });
}

/**
 * The card of /queues. What holds a place is shown; of what waits, the first three, and the rest behind "N more" until
 * the queue's key is in `opened`.
 */
export function queuesView(answer: QueuesAnswer, usage: readonly Usage[], scope: CardScope, opened: ReadonlySet<string>, now: number, plansRead = true): QueuesView {
  const groups = answer.projects.map((project): QueuesGroup => {
    const shared = sharedTasks(project.queues);
    return {
      key: project.project,
      ...(scope.project === undefined ? { heading: project.project } : {}),
      queues: project.queues.map((queue): QueueBlock => {
        const key = `${project.project}/${queue.name}`;
        const held = queue.tasks.filter(holds);
        const waiting = queue.tasks.filter((task) => !holds(task));
        const shown = opened.has(key) ? waiting : waiting.slice(0, WAITING_SHOWN);
        return {
          key,
          name: queue.name,
          used: queue.used,
          places: queue.places,
          label: WORDS.placesTaken(queue.used, queue.places),
          ...(queue.workerNode === undefined ? {} : { node: nodeLine(queue.workerNode, answer.nodes, now) }),
          rows: [...held, ...shown].map((task) => queueRow(task, queue.name, shared)),
          more: waiting.length - shown.length,
        };
      }),
    };
  });
  return { agents: agentLines(answer, usage, plansRead), groups };
}

// ---------------------------------------------------------------- /today

export interface TodayRow {
  readonly key: string;
  readonly task: string;
  /** The chat a press opens: a task's chat has the task's id. */
  readonly chat: string;
  readonly title: string;
  readonly icon: StateIcon;
  readonly iconLabel: string;
  /** Why it waits, or how often it was sent back. */
  readonly note?: string;
  /** When it was merged, and how long it took. */
  readonly time?: string;
  readonly took?: string;
}

export interface TodaySection {
  readonly key: "waiting" | "merged" | "sentBack";
  readonly heading: string;
  readonly count: number;
  readonly rows: readonly TodayRow[];
}

export interface TodayGroup {
  readonly key: string;
  readonly heading?: string;
  readonly counts: readonly { readonly label: string; readonly value: number }[];
  /** The lists that have something. */
  readonly sections: readonly TodaySection[];
}

function waitingRow(item: InboxItem, index: number): TodayRow | undefined {
  if (item.kind === "login") return undefined;
  if (item.kind === "task") {
    const task = item.task;
    const note = taskNote(task);
    const icon = stateIcon(task);
    return { key: `waiting:${task.id}`, task: task.id, chat: task.chat, title: task.title ?? task.id, icon, iconLabel: STATE_WORDS[task.state], ...(note === undefined ? {} : { note }) };
  }
  const task = item.task;
  const id = task?.id ?? item.chat;
  return {
    key: `waiting:${id}:${index}`,
    task: id,
    chat: item.chat,
    title: task?.title ?? (task === undefined ? questionHeading(item.question) : id),
    icon: stateIcon({ state: "working" }, { asking: true }),
    iconLabel: WORDS.asksQuestion,
    note: WORDS.asksQuestion,
  };
}

function todayGroup(project: TodayProject, scope: CardScope): TodayGroup {
  const waiting: TodaySection = {
    key: "waiting",
    heading: WORDS.waitingHeading,
    count: project.waitingCount,
    rows: project.waiting.flatMap((item, index) => waitingRow(item, index) ?? []),
  };
  const merged: TodaySection = {
    key: "merged",
    heading: WORDS.mergedToday,
    count: project.mergedCount,
    rows: project.merged.map((done) => ({
      key: `merged:${done.id}`,
      task: done.id,
      chat: done.id,
      title: done.title ?? done.id,
      icon: stateIcon({ state: "done" }),
      iconLabel: STATE_WORDS.done,
      time: timeOfDay(done.endedAt),
      took: elapsedText(done.tookMs),
    })),
  };
  const sentBack: TodaySection = {
    key: "sentBack",
    heading: WORDS.sentBackMost,
    count: project.sentBackCount,
    rows: project.sentBack.map((task) => {
      // An older server does not say the task's state.
      const state = task.state ?? "working";
      return {
        key: `sentBack:${task.id}`,
        task: task.id,
        chat: task.id,
        title: task.title ?? task.id,
        icon: stateIcon({ state, ...(task.step === undefined ? {} : { step: task.step }) }),
        iconLabel: stateWord(state, task.step),
        note: WORDS.sentBackTimes(task.times),
      };
    }),
  };
  return {
    key: project.project,
    ...(scope.project === undefined ? { heading: project.project } : {}),
    counts: [
      { label: STATE_WORDS.working, value: project.working },
      { label: WORDS.openedToday, value: project.opened },
    ],
    sections: [waiting, merged, sentBack].filter((section) => section.rows.length > 0),
  };
}

export function todayView(answer: TodayAnswer, scope: CardScope): readonly TodayGroup[] {
  return answer.projects.map((project) => todayGroup(project, scope));
}

// ---------------------------------------------------------------- /doctor

export interface DoctorProblem {
  readonly key: string;
  /** The row it belongs to: `Telegram`, `Projects`, or the check's own label. */
  readonly area: string;
  readonly title: string;
  /** What to do, for the problems the app words. */
  readonly advice?: string;
}

export interface DoctorRow {
  readonly key: string;
  readonly name: string;
  readonly value: string;
  /** The short text at the row's end. */
  readonly side?: string;
}

export interface DoctorView {
  /** `No problems`, or `2 problems`. */
  readonly head: string;
  readonly bad: boolean;
  readonly problems: readonly DoctorProblem[];
  readonly rows: readonly DoctorRow[];
}

type Area = "server" | "database" | "agents" | "bots" | "telegram" | "tailscale" | "projects" | "disk";

const AREAS: readonly Area[] = ["server", "database", "agents", "bots", "telegram", "tailscale", "projects", "disk"];

const AREA_OF: Readonly<Record<string, Area>> = {
  home: "server",
  "listen-settings": "server",
  port: "server",
  service: "server",
  server: "server",
  store: "database",
  tasks: "database",
  "agents-settings": "agents",
  agent: "agents",
  "bots-settings": "bots",
  bot: "bots",
  telegram: "telegram",
  tailnet: "tailscale",
  "projects-settings": "projects",
  project: "projects",
  "project-brief": "projects",
  "project-logs": "projects",
  disk: "disk",
};

function areaName(area: Area): string {
  switch (area) {
    case "server":
      return WORDS.server;
    case "database":
      return WORDS.database;
    case "agents":
      return WORDS.agents;
    case "bots":
      return WORDS.bots;
    case "telegram":
      return WORDS.telegram;
    case "tailscale":
      return WORDS.tailscale;
    case "projects":
      return WORDS.projects;
    case "disk":
      return WORDS.disk;
  }
}

/** A size as `operad doctor` rounds it, without a needless `.0`: `48 MB`, `12.4 GB`. */
export function bytesText(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"] as const;
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const text = value >= 100 ? String(Math.round(value)) : String(Number(value.toFixed(1)));
  return `${text} ${units[unit] ?? "B"}`;
}

function problemOf(check: DoctorCheck, area: Area | undefined, index: number): DoctorProblem {
  const at = { key: `${check.code}:${index}`, area: area === undefined ? check.check : areaName(area) };
  if (check.problem === "token-refused" && check.bot !== undefined) return { ...at, title: WORDS.telegramRefused(check.bot), advice: WORDS.telegramRefusedDo };
  if (check.problem === "no-folder" && check.project !== undefined && check.path !== undefined) {
    return { ...at, title: WORDS.folderMissing(check.project), advice: WORDS.folderMissingDo(check.path) };
  }
  // A failure the app has no words for is said by the server's own line.
  return { ...at, title: area === undefined ? check.line : `${check.check}: ${check.text}` };
}

function names(checks: readonly DoctorCheck[], of: (check: DoctorCheck) => string | undefined): readonly string[] {
  return checks.flatMap((check) => of(check) ?? []);
}

/** The row of one area from its checks that did not fail; none when it has nothing to say. */
function areaRow(area: Area, checks: readonly DoctorCheck[], disk: DoctorCheck | undefined, now: number): DoctorRow | undefined {
  const row = { key: area, name: areaName(area) };
  const of = (code: string): readonly DoctorCheck[] => checks.filter((check) => check.code === code);
  const first = (code: string): DoctorCheck | undefined => of(code)[0];
  /** An area that is off, in the server's own words. */
  const off = (code: string): DoctorRow | undefined => {
    const check = first(code);
    return check === undefined ? undefined : { ...row, value: check.text };
  };
  switch (area) {
    case "server": {
      const server = first("server");
      if (server === undefined) return undefined;
      if (server.state !== "ok" || server.version === undefined) return off("server");
      return { ...row, value: server.version.slice(0, 12), ...(server.since === undefined ? {} : { side: WORDS.upFor(span(Math.max(0, now - server.since))) }) };
    }
    case "database": {
      const store = first("store");
      if (store === undefined) return undefined;
      if (store.state !== "ok") return off("store");
      return { ...row, value: WORDS.noErrors, ...(disk?.storeBytes === undefined ? {} : { side: bytesText(disk.storeBytes) }) };
    }
    case "agents": {
      // An agent that is off (there by default and not installed) is not ready; with none ready, the row says what the server says of them.
      const ready = names(of("agent").filter((check) => check.state === "ok"), (check) => check.agent);
      if (ready.length > 0) return { ...row, value: ready.join(", "), side: WORDS.readyCount(ready.length) };
      const away = first("agent");
      return away === undefined ? undefined : { ...row, value: names(of("agent"), (check) => check.agent).join(", "), side: away.text };
    }
    case "bots": {
      const bots = names(of("bot"), (check) => check.bot);
      return bots.length === 0 ? undefined : { ...row, value: bots.join(", "), side: WORDS.runningCount(bots.length) };
    }
    case "telegram": {
      const telegram = first("telegram");
      return telegram?.connected === true ? { ...row, value: WORDS.connected } : off("telegram");
    }
    case "tailscale": {
      const tailnet = first("tailnet");
      if (tailnet?.connected !== true) return off("tailnet");
      return { ...row, value: WORDS.tailnetRunning, ...(tailnet.address === undefined ? {} : { side: tailnet.address }) };
    }
    case "projects": {
      const projects = names(of("project"), (check) => check.project);
      return projects.length === 0 ? undefined : { ...row, value: projects.join(", "), side: WORDS.foldersFound(projects.length) };
    }
    case "disk": {
      const found = first("disk");
      if (found?.usedBytes === undefined || found.freeBytes === undefined) return off("disk");
      return { ...row, value: WORDS.usedByOperad(bytesText(found.usedBytes)), side: WORDS.freeSpace(bytesText(found.freeBytes)) };
    }
  }
}

/** The card of /doctor: the problems first, each with what to do, then one row for each thing that is well. */
export function doctorView(answer: DoctorAnswer, now: number): DoctorView {
  const fine = answer.checks.filter((check) => check.state !== "failed");
  const disk = answer.checks.find((check) => check.code === "disk");
  const problems = answer.checks.flatMap((check, index) => (check.state === "failed" ? [problemOf(check, AREA_OF[check.code], index)] : []));
  const rows = [
    ...AREAS.flatMap((area) => areaRow(area, fine.filter((check) => AREA_OF[check.code] === area), disk, now) ?? []),
    ...fine.flatMap((check, index): DoctorRow[] => (AREA_OF[check.code] === undefined ? [{ key: `${check.code}:${index}`, name: check.check, value: check.line }] : [])),
  ];
  return { head: problems.length === 0 ? WORDS.noProblems : WORDS.problemCount(problems.length), bad: problems.length > 0, problems, rows };
}

// ---------------------------------------------------------------- the open card

export type CardData =
  | { readonly name: "/queues"; readonly answer: QueuesAnswer; readonly usage: readonly Usage[]; readonly plansRead: boolean; readonly opening: number }
  | { readonly name: "/today"; readonly answer: TodayAnswer }
  | { readonly name: "/doctor"; readonly answer: DoctorAnswer }
  | { readonly name: "/usage"; readonly usage: readonly Usage[] };

export interface CardState {
  readonly name: CardName;
  /** What the last read that worked said; absent before the first. */
  readonly data?: CardData;
  /** Why the last read failed; what was shown stays. */
  readonly failure?: string;
}

/** Whether a change of the stream may change what the card shows. */
export function cardTouched(name: CardName, change: Change, scope: CardScope): boolean {
  if (change.reconnected) return true;
  const kinds: Readonly<Record<CardName, readonly string[]>> = {
    "/queues": ["queues", "agents", "projects"],
    "/today": ["question", "projects"],
    "/doctor": ["bot", "agents", "projects", "login"],
    // No event says that a plan's numbers moved, and a read asks every provider.
    "/usage": [],
  };
  if (change.events.some((event) => kinds[name].includes(event.type))) return true;
  return (name === "/queues" || name === "/today") && touchesTasks(change, scope);
}

/** The next moment a time the card shows changes, from `at`; undefined when it shows none that runs. */
export function cardChangeIn(state: CardState | undefined, at: number): number | undefined {
  const data = state?.data;
  if (data === undefined) return undefined;
  if (data.name === "/usage") return usageChangeIn(data.usage, at);
  const times =
    data.name === "/queues"
      ? [
          ...data.answer.projects.flatMap((project) => project.queues.flatMap((queue) => queue.tasks.map((task) => task.since))),
          ...data.answer.nodes.flatMap((node) => (node.online || node.lastSeenAt === undefined ? [] : [node.lastSeenAt])),
        ]
      : data.name === "/doctor"
        ? data.answer.checks.flatMap((check) => (check.since === undefined ? [] : [check.since]))
        : [];
  return times.length === 0 ? undefined : Math.min(...times.map((time) => agoChangeDelay(at - time)));
}

/** For this long after a read of the plans ends, a change of the queues reads no plan again. */
export const PLANS_RECENT_MS = 60_000;

/** The height the agents' line of /queues is never drawn under, for one opening of the card at one width. */
export interface HeldHeight {
  readonly opening: number;
  readonly width: number;
  readonly height: number;
}

/**
 * What is held after the line was laid out: the greatest height it had, so that a place given back does not draw the
 * rows up. Another width wraps the line anew, and nothing is held until it has been laid out again.
 */
export function heldAfter(held: HeldHeight, opening: number, width: number, height: number): HeldHeight {
  if (held.opening !== opening) return { opening, width, height };
  if (held.width !== width) return { opening, width, height: 0 };
  return height > held.height ? { opening, width, height } : held;
}

/** The one card of an open chat: another command takes its place, and it is read again as the change stream says. */
export class CommandCards {
  readonly state: Cell<CardState | undefined>;
  /** The queues whose "N more" was pressed. */
  readonly opened: Cell<ReadonlySet<string>>;
  private readonly answers = new Answers();
  private reads: CoalescedRead | undefined;
  private stop: AbortController | undefined;
  /** A read of the plans for the open card runs, or ended less than `PLANS_RECENT_MS` ago. */
  private plansRecent = false;
  private plansTimer: unknown;
  /** A read of the plans for the open card has ended and something is known: who has no plan is known. */
  private plansRead = false;
  /** Counts the openings. */
  private opening = 0;

  constructor(
    cells: Cells,
    private readonly client: OperadClient,
    private readonly scope: () => CardScope,
    private readonly clock: ReadClock,
  ) {
    this.state = cells.signal<CardState | undefined>(undefined);
    this.opened = cells.signal<ReadonlySet<string>>(new Set());
    this.untracked = cells.untracked.bind(cells);
  }

  private readonly untracked: Cells["untracked"];

  open(name: CardName): void {
    this.close();
    const stop = new AbortController();
    this.stop = stop;
    // What was read before of the plans is shown at once, and read afresh.
    const usage = name === "/usage" ? knownUsage(this.client) : undefined;
    this.opening += 1;
    this.state.set(usage === undefined ? { name } : { name: "/usage", data: { name: "/usage", usage } });
    this.reads = new CoalescedRead(() => this.read(name, stop.signal), this.clock);
    this.reads.request();
  }

  close(): void {
    this.stop?.abort();
    this.reads?.dispose();
    this.stop = undefined;
    this.reads = undefined;
    if (this.plansTimer !== undefined) this.clock.clearTimeout(this.plansTimer);
    this.plansTimer = undefined;
    this.plansRecent = false;
    this.plansRead = false;
    this.answers.clear();
    this.opened.set(new Set());
    this.state.set(undefined);
  }

  changed(change: Change): void {
    const now = this.untracked(this.state);
    if (now !== undefined && cardTouched(now.name, change, this.untracked(this.scope))) this.reads?.request();
  }

  /** "Try again". */
  retry(): void {
    this.reads?.request();
  }

  more(queue: string): void {
    this.opened.update((now) => new Set([...now, queue]));
  }

  private async read(name: CardName, signal: AbortSignal): Promise<void> {
    const ticket = this.answers.ticket();
    const scope = this.untracked(this.scope);
    const query = scope.project === undefined ? {} : { project: scope.project };
    let next: CardState;
    try {
      let data: CardData;
      if (name === "/queues") {
        // What is left of a plan is beside the queues and may take long to read: they are shown without waiting for it.
        this.readPlans(signal);
        const answer = await this.client.listQueues(query, signal);
        data = { name, answer, usage: knownUsage(this.client) ?? [], plansRead: this.plansRead, opening: this.opening };
      } else if (name === "/today") {
        data = { name, answer: await this.client.listToday({ ...query, zone: computerZone() }, signal) };
      } else if (name === "/doctor") {
        data = { name, answer: await this.client.readDoctor(signal) };
      } else {
        data = { name, usage: (await readUsage(this.client, signal)).usage };
      }
      next = { name, data };
    } catch (error) {
      // What is shown now, which may have the plans that came while this read ran.
      const before = this.untracked(this.state)?.data;
      next = { name, ...(before === undefined ? {} : { data: before }), failure: messageOf(error) };
    }
    if (!signal.aborted && this.answers.accept(ticket)) this.state.set(next);
  }

  /** Reads the plans for the card of /queues, unless a read runs or one ended a short while ago. */
  private readPlans(signal: AbortSignal): void {
    if (this.plansRecent) return;
    this.plansRecent = true;
    // After a read that failed, the queues take what was read before, if anything was.
    const ended = (): void => {
      if (signal.aborted) return;
      const usage = knownUsage(this.client);
      this.plansRead = usage !== undefined;
      const shown = this.untracked(this.state);
      // Into the queues that are shown; before the first are there, their read takes what is known.
      if (usage !== undefined && shown?.data?.name === "/queues") this.state.set({ ...shown, data: { ...shown.data, usage, plansRead: true } });
      this.plansTimer = this.clock.setTimeout(() => {
        this.plansTimer = undefined;
        this.plansRecent = false;
      }, PLANS_RECENT_MS);
    };
    void readUsage(this.client, signal).then(ended, ended);
  }
}
