/**
 * /queues, /today, /doctor and /usage typed in Telegram: the same reads as the card the apps show for these commands, as text.
 * Nothing of it goes to a bot or is stored in a chat. The words are the ones the apps show (ADR 0002 D2), in English,
 * as everything the server says is.
 */

import type { SubscriptionUsage, SubscriptionUsageWindow } from "../../agents/index.ts";
import { queueStatus, type QueueStatusOptions } from "../queues.ts";
import { todayStatus, type TodayOptions } from "../today.ts";
import type { TaskState, TaskStep } from "../../tasks/index.ts";
import type { DoctorAnswer, DoctorCheck } from "../doctor.ts";

export type TelegramCommand = "queues" | "today" | "doctor" | "usage";

/** The command a whole message is, with or without the bot's name after it; undefined for any other text. */
export function telegramCommandOf(text: string): TelegramCommand | undefined {
  const found = /^\/(queues|today|doctor|usage)(?:@\w+)?$/.exec(text.trim());
  const name = found?.[1];
  return name === "queues" || name === "today" || name === "doctor" || name === "usage" ? name : undefined;
}

/** What `queueStatus` says, as far as the text uses it. */
export interface QueuesRead {
  readonly projects: readonly {
    readonly project: string;
    readonly queues: readonly {
      readonly name: string;
      readonly places: number;
      readonly used: number;
      readonly workerNode?: string;
      readonly tasks: readonly QueueTaskRead[];
    }[];
  }[];
  readonly agents: readonly { readonly name: string; readonly used: number }[];
  readonly nodes: readonly { readonly name: string; readonly online: boolean; readonly lastSeenAt?: number }[];
}

interface QueueTaskRead {
  readonly id: string;
  readonly title?: string;
  readonly state: TaskState;
  readonly step?: TaskStep;
  readonly queue: string;
  readonly since: number;
  readonly reason?: string;
  readonly reasonLine?: { readonly code: string };
  readonly held: boolean;
  readonly checks?: readonly string[];
}

/** What `todayStatus` says, as far as the text uses it. */
export interface TodayRead {
  readonly projects: readonly {
    readonly project: string;
    readonly working: number;
    readonly opened: number;
    readonly waiting: readonly {
      readonly kind: string;
      readonly chat?: string;
      readonly task?: { readonly id: string; readonly title?: string; readonly reason?: string };
      readonly question?: { readonly text: string; readonly details?: readonly unknown[] };
    }[];
    readonly waitingCount: number;
    readonly merged: readonly { readonly id: string; readonly title?: string; readonly endedAt: number; readonly tookMs: number }[];
    readonly mergedCount: number;
    readonly sentBack: readonly { readonly id: string; readonly title?: string; readonly times: number }[];
    readonly sentBackCount: number;
  }[];
}

const STATES: Readonly<Record<TaskState, string>> = { queued: "Queued", working: "Working", pending: "Pending", done: "Done", closed: "Closed" };
const STEPS: Readonly<Record<TaskStep, string>> = { prepare: "Preparing", work: "Working", check: "Running checks", merge: "Merging", review: "in review" };
const AGENTS: Readonly<Record<string, string>> = { claude: "Claude", codex: "Codex" };
const EMPTY = "Nothing here";
const WAITING_SHOWN = 3;
/** The waiting codes said as waiting for a place, as the apps' card says them; any other reason is said as it is. */
const PLACE_WAITS: ReadonlySet<string> = new Set(["waiting-for-place", "queue-full"]);

function span(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? `${days}d` : `${days}d ${hours % 24}h`;
}

function clockTime(at: number): string {
  const time = new Date(at);
  return `${String(time.getHours()).padStart(2, "0")}:${String(time.getMinutes()).padStart(2, "0")}`;
}

function bytesText(bytes: number): string {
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

const named = (task: { readonly id: string; readonly title?: string }): string => (task.title === undefined ? task.id : `${task.id} ${task.title}`);

function shareLeft(usage: readonly SubscriptionUsage[], agent: string): string {
  const row = usage.find((one) => one.id === agent);
  const windows = row?.windows ?? [];
  const tightest = row?.tightest ?? [...windows].sort((left, right) => left.leftPercent - right.leftPercent)[0];
  return tightest === undefined ? "" : ` · ${Math.round(Math.min(100, Math.max(0, tightest.leftPercent)))}% left`;
}

export function queuesText(read: QueuesRead, usage: readonly SubscriptionUsage[], now: number): string {
  const lines: string[] = ["/queues"];
  for (const agent of read.agents) lines.push(`${AGENTS[agent.name] ?? agent.name} ${agent.used}${shareLeft(usage, agent.name)}`);
  if (read.projects.length === 0) lines.push("", EMPTY);
  for (const project of read.projects) {
    lines.push("", project.project);
    const shared = new Set<string>();
    const seen = new Set<string>();
    for (const queue of project.queues) for (const task of queue.tasks) (seen.has(task.id) ? shared : seen).add(task.id);
    for (const queue of project.queues) {
      const node = read.nodes.find((one) => one.name === queue.workerNode);
      const state = node?.online === true ? "Online" : node?.lastSeenAt === undefined ? "Offline" : `Last seen ${span(now - node.lastSeenAt)} ago`;
      lines.push(`${queue.name} ${queue.used}/${queue.places}${queue.workerNode === undefined ? "" : ` · ${queue.workerNode}: ${state}`}`);
      const waiting = queue.tasks.filter((task) => !task.held);
      for (const task of [...queue.tasks.filter((one) => one.held), ...waiting.slice(0, WAITING_SHOWN)]) {
        const word = task.state === "working" && task.step !== undefined && task.step !== "work" ? STEPS[task.step] : STATES[task.state];
        const place = task.reason === undefined || PLACE_WAITS.has(task.reasonLine?.code ?? "");
        const status = task.held ? word : place ? "waiting for a place" : task.reason;
        const own = task.queue === queue.name ? "" : ` (Queue ${task.queue})`;
        lines.push(`- ${named(task)}${own} — ${status}, ${span(now - task.since)}`);
        if (shared.has(task.id)) for (const command of task.checks ?? []) lines.push(`    ${command}`);
      }
      if (waiting.length > WAITING_SHOWN) lines.push(`${waiting.length - WAITING_SHOWN} more`);
    }
  }
  return lines.join("\n");
}

/** The heading of a question without a task, as the apps' card heads it: with details, only the first line of its text. */
function headingOf(question: { readonly text: string; readonly details?: readonly unknown[] }): string {
  if (question.details === undefined || question.details.length === 0) return question.text;
  return question.text.split("\n")[0] ?? question.text;
}

export function todayText(read: TodayRead): string {
  const lines: string[] = ["/today"];
  if (read.projects.length === 0) lines.push("", EMPTY);
  for (const project of read.projects) {
    lines.push("", project.project, `Working ${project.working} · Opened today ${project.opened}`);
    const before = lines.length;
    if (project.waiting.length > 0) {
      lines.push(`Waiting for you ${project.waitingCount}`);
      for (const item of project.waiting) {
        if (item.kind === "login") continue;
        const about = item.task === undefined ? (item.question === undefined ? undefined : headingOf(item.question)) : named(item.task);
        const why = item.kind === "question" ? "asks a question" : item.task?.reason;
        // A chat's id is nothing to read: a line with no task and no question says only why.
        lines.push(`- ${[about, why].filter((part) => part !== undefined).join(" — ")}`);
      }
    }
    if (project.merged.length > 0) {
      lines.push(`Merged today ${project.mergedCount}`);
      for (const task of project.merged) lines.push(`- ${named(task)} — ${clockTime(task.endedAt)}, ${span(task.tookMs)}`);
    }
    if (project.sentBack.length > 0) {
      lines.push(`Sent back most ${project.sentBackCount}`);
      for (const task of project.sentBack) lines.push(`- ${named(task)} — sent back ${task.times} ${task.times === 1 ? "time" : "times"}`);
    }
    if (lines.length === before) lines.push(EMPTY);
  }
  return lines.join("\n");
}

type Area = "Server" | "Database" | "Agents" | "Bots" | "Telegram" | "Tailscale" | "Projects" | "Disk";

const AREAS: readonly Area[] = ["Server", "Database", "Agents", "Bots", "Telegram", "Tailscale", "Projects", "Disk"];

const AREA_OF: Readonly<Record<string, Area>> = {
  home: "Server",
  "listen-settings": "Server",
  port: "Server",
  service: "Server",
  server: "Server",
  store: "Database",
  tasks: "Database",
  "agents-settings": "Agents",
  agent: "Agents",
  "bots-settings": "Bots",
  bot: "Bots",
  telegram: "Telegram",
  tailnet: "Tailscale",
  "projects-settings": "Projects",
  project: "Projects",
  "project-brief": "Projects",
  "project-logs": "Projects",
  trigger: "Projects",
  disk: "Disk",
};

function problemText(check: DoctorCheck): string {
  const area = AREA_OF[check.code] ?? check.check;
  if (check.problem === "token-refused" && check.bot !== undefined) return `Problem · ${area}: Telegram refuses the token of the bot ${check.bot}\n    Paste a new token in Settings, Telegram.`;
  if (check.problem === "no-folder" && check.project !== undefined && check.path !== undefined) {
    return `Problem · ${area}: The folder of ${check.project} is missing\n    It was at ${check.path}. Put the folder back, or remove the project.`;
  }
  return AREA_OF[check.code] === undefined ? `Problem · ${check.line}` : `Problem · ${area}: ${check.check}: ${check.text}`;
}

/** The line of one area from its checks that did not fail; none when it has nothing to say. */
function areaText(area: Area, checks: readonly DoctorCheck[], disk: DoctorCheck | undefined, now: number): string | undefined {
  const first = (code: string): DoctorCheck | undefined => checks.find((check) => check.code === code);
  const names = (code: string, of: (check: DoctorCheck) => string | undefined): readonly string[] => checks.filter((check) => check.code === code).flatMap((check) => of(check) ?? []);
  const off = (code: string): string | undefined => first(code)?.text;
  switch (area) {
    case "Server": {
      const server = first("server");
      if (server?.state !== "ok" || server.version === undefined) return off("server");
      return `${server.version.slice(0, 12)}${server.since === undefined ? "" : `, up ${span(now - server.since)}`}`;
    }
    case "Database": {
      if (first("store")?.state !== "ok") return off("store");
      return `No errors${disk?.storeBytes === undefined ? "" : `, ${bytesText(disk.storeBytes)}`}`;
    }
    case "Agents": {
      // As the card: only an agent that is ok is ready, and with none the server says why.
      const agents = names("agent", (check) => check.agent);
      const ready = checks.filter((check) => check.code === "agent" && check.state === "ok").flatMap((check) => check.agent ?? []);
      if (ready.length > 0) return `${ready.join(", ")} — ${ready.length} ready`;
      return agents.length === 0 ? undefined : `${agents.join(", ")} — ${off("agent") ?? ""}`;
    }
    case "Bots": {
      const bots = names("bot", (check) => check.bot);
      return bots.length === 0 ? undefined : `${bots.join(", ")} — ${bots.length} running`;
    }
    case "Telegram":
      return first("telegram")?.connected === true ? "Connected" : off("telegram");
    case "Tailscale": {
      const tailnet = first("tailnet");
      if (tailnet?.connected !== true) return off("tailnet");
      return `Running${tailnet.address === undefined ? "" : `, ${tailnet.address}`}`;
    }
    case "Projects": {
      const projects = names("project", (check) => check.project);
      return projects.length === 0 ? undefined : `${projects.join(", ")} — ${projects.length} ${projects.length === 1 ? "folder" : "folders"} found`;
    }
    case "Disk": {
      const found = first("disk");
      if (found?.usedBytes === undefined || found.freeBytes === undefined) return off("disk");
      return `${bytesText(found.usedBytes)} used by operad, ${bytesText(found.freeBytes)} free`;
    }
  }
}

export function doctorText(answer: DoctorAnswer, now: number): string {
  const failed = answer.checks.filter((check) => check.state === "failed");
  const fine = answer.checks.filter((check) => check.state !== "failed");
  const disk = answer.checks.find((check) => check.code === "disk");
  const head = failed.length === 0 ? "No problems" : failed.length === 1 ? "1 problem" : `${failed.length} problems`;
  const lines: string[] = [`/doctor — ${head}`, "", ...failed.map(problemText)];
  if (failed.length > 0) lines.push("");
  for (const area of AREAS) {
    const text = areaText(area, fine.filter((check) => AREA_OF[check.code] === area), disk, now);
    if (text !== undefined) lines.push(`OK · ${area}: ${text}`);
  }
  for (const check of fine) if (AREA_OF[check.code] === undefined) lines.push(check.line);
  return lines.join("\n");
}

const windowName = (window: SubscriptionUsageWindow): string => (window.group === undefined ? window.label : `${window.label}, ${window.group}`);
const atLimit = (window: SubscriptionUsageWindow): boolean => window.limited === true || window.leftPercent <= 0;
const percentLeft = (window: SubscriptionUsageWindow): number => Math.round(Math.min(100, Math.max(0, window.leftPercent)));
/** A time to or since, to the nearest minute, as the apps' rows say it. */
const nearest = (ms: number): string => span(Math.round(Math.max(0, ms) / 60_000) * 60_000);
/** The subscription's name, without the plan the server put at the end of its title. */
const planless = (row: SubscriptionUsage): string =>
  row.plan !== undefined && row.title.endsWith(` ${row.plan}`) ? row.title.slice(0, -row.plan.length - 1) : row.title;
const isOld = (row: SubscriptionUsage): boolean => row.stale || row.error !== undefined;

/** The line beside the command: the tightest window of all whose numbers are current; the first of equals. */
function tightestLine(usage: readonly SubscriptionUsage[]): string | undefined {
  let found: { readonly row: SubscriptionUsage; readonly window: SubscriptionUsageWindow; readonly left: number } | undefined;
  for (const row of usage) {
    if (isOld(row)) continue;
    for (const window of row.windows) {
      const left = atLimit(window) ? 0 : window.leftPercent;
      if (found === undefined || left < found.left) found = { row, window, left };
    }
  }
  if (found === undefined) return undefined;
  const what = `${planless(found.row)} ${windowName(found.window)}`;
  return atLimit(found.window) ? `${what} limit reached` : `${what} ${percentLeft(found.window)}% left`;
}

/** Why a plan's numbers are old or missing, as the card's line says it. */
function usageNote(row: SubscriptionUsage, now: number): string | undefined {
  if (row.windows.length > 0 && isOld(row) && row.checkedAt !== undefined) return `Not current, read ${nearest(now - row.checkedAt)} ago`;
  if (row.error !== undefined) return `Not current: ${row.error}`;
  return row.windows.length === 0 ? "no numbers yet" : undefined;
}

/** /usage as text: every plan and every one of its windows; the state is in the words. */
export function usageText(usage: readonly SubscriptionUsage[], now: number): string {
  const head = tightestLine(usage);
  const lines: string[] = [head === undefined ? "/usage" : `/usage — ${head}`];
  if (usage.length === 0) lines.push("", EMPTY);
  for (const row of usage) {
    lines.push("", row.plan === undefined ? planless(row) : `${planless(row)} · ${row.plan}`);
    const note = usageNote(row, now);
    if (note !== undefined) lines.push(note);
    for (const window of row.windows) {
      const left = atLimit(window) ? "Limit reached" : `${percentLeft(window)}% left`;
      const reset = window.resetsAt === undefined ? "" : ` · resets in ${nearest(window.resetsAt - now)}`;
      lines.push(`${windowName(window)}: ${left}${reset}`);
    }
  }
  return lines.join("\n");
}

/** The reads the answers come from: the ones the HTTP routes of the same names use, asked at each command. */
export interface CommandReads {
  readonly queues: () => QueueStatusOptions;
  readonly today: () => Omit<TodayOptions, "now" | "zone">;
  readonly doctor: () => Promise<DoctorAnswer>;
  /** With `wait`, the readings that are due are waited for; without, the last ones are answered at once. */
  readonly usage: (wait: boolean) => Promise<readonly SubscriptionUsage[]>;
  readonly now: () => number;
}

/** What the server answers a command typed in Telegram with: all projects, apart, as in a bot's chat. */
export function commandAnswers(reads: CommandReads): (command: TelegramCommand) => Promise<string> {
  return async (command) => {
    if (command === "queues") {
      // What is left of a plan is beside the queues: they are told at once, with what was read before.
      const usage = await reads.usage(false).catch(() => []);
      return queuesText(queueStatus(reads.queues()) as unknown as QueuesRead, usage, reads.now());
    }
    // A message cannot be brought up to date later, and the plans are all this one says.
    if (command === "usage") return usageText(await reads.usage(true), reads.now());
    if (command === "today") return todayText((await todayStatus({ ...reads.today(), now: reads.now() })) as unknown as TodayRead);
    return doctorText(await reads.doctor(), reads.now());
  };
}

/** The text in messages Telegram takes, cut between lines; a line longer than one message is cut where it is full. */
export function messagesOf(text: string, limit: number): readonly string[] {
  const parts: string[] = [];
  let part = "";
  for (const line of text.split("\n")) {
    let rest = line;
    if (part !== "" && part.length + 1 + rest.length > limit) {
      parts.push(part);
      part = "";
    }
    while (rest.length > limit) {
      parts.push(rest.slice(0, limit));
      rest = rest.slice(limit);
    }
    part = part === "" ? rest : `${part}\n${rest}`;
  }
  if (part.trim() !== "") parts.push(part);
  return parts;
}
