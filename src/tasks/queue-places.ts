/**
 * Queue places (ADR 0002 D8): which working tasks hold a place of their queue
 * and a session claim, whether a task that wants one can have it, who is next, and
 * the line a task waits with. The one owner of the queue settings and of the
 * session claims held now; both are in memory, so it writes no stored object. A place
 * is counted from the stored tasks each time, never kept beside them.
 */

import {
  DEFAULT_AGENT_NAMES,
  createSessionClaim,
  agentSettingsFor,
  defaultAgentNames,
  defaultAgentUse,
  sessionClaimTaken,
  stopClaimedSession,
  type SessionClaim,
  type AgentState,
  type AgentsSettings,
} from "../agents/index.ts";
import { isRecord } from "../platform/support.ts";
import type { Store } from "../store/index.ts";
import { TaskRuleError, TaskStartRefusedError } from "./errors.ts";
import { startsWithoutPlace } from "./links.ts";
import { personLinkAt, waitForPerson } from "./person-link.ts";
import { checksHavePlaces } from "./project-settings.ts";
import { readCheckWait } from "./check-wait.ts";
import { assertName, fullQueueReason } from "./rules.ts";
import type { TaskLookup, TaskView } from "./task-index.ts";
import {
  DEFAULT_PROJECT_QUEUE,
  queueAgentEntries,
  queueAllowedModels,
  type ProjectSettings,
  type QueueAgent,
  type QueueSettings,
} from "./project-settings.ts";
import type { ProjectSettingsSource, Task, TaskOwner, TasksOptions } from "./types.ts";
import { changeTask, listTasks } from "./task-record.ts";
import { closedReason, mergesOnStart, queuedReason, unwaivedClosedAfter } from "./task-waits.ts";

/** Working holds a queue place, and so does a check whose commands have no place of their own; a merge and a review do not (D8). */
export function holdsPlace(task: Task): boolean {
  if (task.state !== "working" || task.step === "merge" || task.step === "review") return false;
  if (task.step === "check" && task.checkUnplaced === true) return false;
  return !startsWithoutPlace(task);
}

function isProjectSettings(value: unknown): value is ProjectSettings {
  return isRecord(value) && isRecord(value.queues);
}

export function queueOrderKey(task: Task): string {
  return `${task.owner.type}:${task.owner.id}\u0000${task.rules.queue}`;
}

/** Whether an agent has had the task: it has finished work, or an agent took it. */
function hasBegun(task: Task): boolean {
  return task.head > 0 || task.lastAgent !== undefined;
}

export function compareQueueTasks(left: Task, right: Task): number {
  const leftFront = left.queueFront;
  const rightFront = right.queueFront;
  if (leftFront !== undefined || rightFront !== undefined) {
    if (leftFront === undefined) return 1;
    if (rightFront === undefined) return -1;
    if (leftFront !== rightFront) return rightFront - leftFront;
  }
  // Work that goes back to work is finished before new work starts.
  const leftBegun = hasBegun(left);
  if (leftBegun !== hasBegun(right)) return leftBegun ? -1 : 1;
  if (left.createdAt !== right.createdAt) return left.createdAt - right.createdAt;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

export class QueuePlaces {
  private readonly store: Store;
  private readonly queueCapacities: Readonly<Record<string, number>>;
  private homeAgents: AgentsSettings;
  private readonly claims = new Map<string, SessionClaim>();
  private readonly installed: (agent: string) => boolean;
  private readonly agentState: ((agent: string) => AgentState) | undefined;
  private readonly projectSettingsByOwner = new Map<string, ProjectSettings>();
  private readonly unservedProjects = new Set<string>();
  private globalProjectSettings: ProjectSettings | undefined;
  /** Checks that took a queue place again after waiting for a quiet machine. */
  readonly placedAgain = new Set<string>();

  constructor(store: Store, options: TasksOptions) {
    this.store = store;
    this.queueCapacities = options.queuePlaces ?? {};
    if (options.projectSettings !== undefined) this.applyProjectSource(options.projectSettings);
    const { servedProjects } = options;
    if (servedProjects !== undefined) {
      for (const { owner } of listTasks(store)) {
        if (owner.type === "project" && !servedProjects.includes(owner.id)) this.unservedProjects.add(owner.id);
      }
    }
    this.homeAgents = options.agents ?? { agents: {} };
    this.installed = options.installed ?? (() => true);
    this.agentState = options.agentState;
  }

  setProjectSettings(projectId: string | undefined, settings: ProjectSettings): void {
    if (projectId === undefined) {
      this.globalProjectSettings = settings;
    } else {
      this.unservedProjects.delete(projectId);
      this.projectSettingsByOwner.set(projectId, settings);
    }
  }

  unserveProject(projectId: string): void {
    this.projectSettingsByOwner.delete(projectId);
    this.unservedProjects.add(projectId);
  }

  // Gives a task its claim on a session of its agent: at its start, and again after a restart.
  claim(id: string, agent: string): void {
    this.claims.set(id, createSessionClaim(agent));
  }

  private applyProjectSource(source: ProjectSettingsSource): void {
    if (isProjectSettings(source)) {
      this.globalProjectSettings = source;
      return;
    }
    for (const [id, value] of Object.entries(source)) this.projectSettingsByOwner.set(id, value);
  }

  settingsForOwner(owner: TaskOwner): ProjectSettings | undefined {
    const byId =
      this.projectSettingsByOwner.get(owner.id) ??
      this.projectSettingsByOwner.get(`${owner.type}:${owner.id}`);
    if (byId !== undefined) return byId;
    return this.globalProjectSettings;
  }

  settingsFor(task: Task): ProjectSettings | undefined {
    return this.settingsForOwner(task.owner);
  }

  unservedReason(task: Task): string | undefined {
    return task.owner.type === "project" && this.unservedProjects.has(task.owner.id)
      ? `project "${task.owner.id}" is not served`
      : undefined;
  }

  queuedReasonFor(
    task: Task,
    map: TaskLookup,
    now: number,
  ): string {
    return this.unservedReason(task) ?? queuedReason(task, map, now);
  }

  queueConfigForOwner(owner: TaskOwner, queue: string): QueueSettings | undefined {
    const settings = this.settingsForOwner(owner);
    const configured = settings?.queues[queue];
    if (configured !== undefined) {
      if (
        configured.agents === DEFAULT_AGENT_NAMES &&
        owner.type === "project" &&
        queue === settings?.defaultQueue
      ) {
        return { ...configured, agents: defaultAgentNames(this.homeAgents) };
      }
      return configured;
    }
    const noQueues =
      settings === undefined || Object.keys(settings.queues).length === 0;
    if (
      noQueues &&
      owner.type === "project" &&
      queue === DEFAULT_PROJECT_QUEUE
    ) {
      return { agents: defaultAgentNames(this.homeAgents), places: 1 };
    }
    return undefined;
  }

  private queueConfigFor(task: Task): QueueSettings | undefined {
    return this.queueConfigForOwner(task.owner, task.rules.queue);
  }

  /** The queue's agents with their models, or undefined when it names no agents. */
  private queueAgentsOf(task: Task): readonly QueueAgent[] | undefined {
    const queue = this.queueConfigFor(task);
    if (queue === undefined || queue.agents.length === 0) return undefined;
    return queueAgentEntries(queue);
  }

  /** The agents that may run this task, narrowed to those whose models hold its named model. */
  private agentEntriesFor(task: Task): readonly QueueAgent[] | undefined {
    const entries = this.queueAgentsOf(task);
    if (entries === undefined) return undefined;
    const wanted = task.model;
    if (wanted === undefined) return entries;
    return entries.filter((entry) => entry.models?.includes(wanted) === true);
  }

  private modelForAgent(
    task: Task,
    agent: string,
    entries?: readonly QueueAgent[],
  ): string | undefined {
    if (task.model !== undefined) return task.model;
    const all = entries ?? this.queueAgentsOf(task);
    const entry = all?.find((item) => item.agent === agent);
    if (entry?.models !== undefined && entry.models.length > 0) return entry.models[0];
    return agentSettingsFor(this.homeAgents, agent).model;
  }

  /**
   * The reader of the agents' states where the task's queue passes over those that cannot be used: a project's queue
   * of the home's default agents, on this computer. Agents a file names are the person's choice.
   */
  private passingStates(task: Task): ((agent: string) => AgentState) | undefined {
    if (task.owner.type !== "project" || this.homeAgents.noFile !== true || this.queueConfigFor(task)?.workerNode !== undefined) return undefined;
    const own = this.settingsFor(task)?.queues[task.rules.queue]?.agents;
    return own === undefined || own === DEFAULT_AGENT_NAMES ? this.agentState : undefined;
  }

  /**
   * The entry that would take the task now: the first whose program is here, else the first. In a project's queue of
   * the home's default agents, one not installed or not logged in is passed over, and `held` says that none can
   * take work now.
   */
  private nextEntry(task: Task, entries: readonly QueueAgent[]): { readonly entry: QueueAgent | undefined; readonly held: boolean } {
    // What a worker node's queue can run is the node's to say, so this computer's programs pass over nothing there.
    if (this.queueConfigFor(task)?.workerNode !== undefined) return { entry: entries[0], held: false };
    const here = entries.find((item) => this.installed(item.agent)) ?? entries[0];
    const read = this.passingStates(task);
    if (read === undefined) return { entry: here, held: false };
    for (const entry of entries) {
      const use = defaultAgentUse(this.homeAgents, entry.agent, read);
      // The one before in line is waited for, so a later one does not take its task while it is being asked.
      if (use !== "leave") return { entry, held: use === "wait" };
    }
    return { entry: here, held: entries.length > 0 };
  }

  agentOf(task: Task): string | undefined {
    const had = task.agent ?? task.lastAgent;
    if (had !== undefined) return had;
    const entries = this.agentEntriesFor(task);
    if (entries === undefined) return undefined;
    // Where nothing is passed over, a waiting task names the first listed, whatever is installed.
    return (this.passingStates(task) === undefined ? entries[0] : this.nextEntry(task, entries).entry)?.agent;
  }

  modelOf(task: Task): string | undefined {
    if (task.model !== undefined) return task.model;
    if (task.agentModel !== undefined) return task.agentModel;
    const agent = this.agentOf(task);
    return agent === undefined ? undefined : this.modelForAgent(task, agent);
  }

  sessionClaim(id: string): SessionClaim | undefined {
    const claim = this.claims.get(id);
    return claim !== undefined && claim.held ? claim : undefined;
  }

  /** Whether every check command of the task runs in a place of its own queue. */
  checksTakePlaces(task: Task): boolean {
    const settings = this.settingsFor(task);
    return settings !== undefined && checksHavePlaces(task, settings);
  }

  /** Whether a queued task goes straight to a check that takes no place of its queue. */
  startsAtUnplacedCheck(task: Task): boolean {
    return task.step === "check" && this.checksTakePlaces(task);
  }

  /** A task at its check step: it holds no place when its commands have places of their own. */
  enterCheck(task: Task): Task {
    if (!this.checksTakePlaces(task)) return { ...task, checkUnplaced: undefined };
    return { ...task, checkUnplaced: true, agent: undefined, agentModel: undefined };
  }

  queuePlacesUsed(queue: string): number {
    assertName(queue, "queue");
    // Only a working task holds a place.
    return listTasks(this.store, { queue, state: "working" }).filter((task) => this.takesPlace(task)).length;
  }

  /** The tasks of one owner that hold a place of their own queue now. */
  activeTaskPlaces(owner: TaskOwner): readonly { readonly queue: string; readonly taskId: string }[] {
    return listTasks(this.store, { owner }).filter((task) => this.takesPlace(task)).map((task) => ({
      queue: task.rules.queue,
      taskId: task.id,
    }));
  }

  /** How many sessions of each agent the tasks run now, on every machine, for the owners named. */
  runningAgentCounts(owners?: readonly TaskOwner[]): Readonly<Record<string, number>> {
    const allowed = owners === undefined
      ? undefined
      : new Set(owners.map((owner) => `${owner.type}:${owner.id}`));
    const taskOwners = allowed === undefined
      ? undefined
      : new Map(listTasks(this.store).map((task) => [task.id, task.owner]));
    const counts: Record<string, number> = {};
    for (const [id, claim] of this.claims) {
      if (!claim.held) continue;
      if (allowed !== undefined && taskOwners !== undefined) {
        const owner = taskOwners.get(id);
        if (owner === undefined || !allowed.has(`${owner.type}:${owner.id}`)) continue;
      }
      counts[claim.agent] = (counts[claim.agent] ?? 0) + 1;
    }
    return counts;
  }

  setAgentsSettings(settings: AgentsSettings): void {
    this.homeAgents = settings;
  }

  refreshDependencyState(
    task: Task,
    map: TaskLookup,
    now: number,
    afterChanged = false,
  ): Task {
    if (task.state === "queued") {
      const unserved = this.unservedReason(task);
      if (unserved !== undefined) {
        return changeTask(task, now, { reason: unserved });
      }
      const closed = unwaivedClosedAfter(task, map);
      if (closed.length > 0) {
        return changeTask(task, now, {
          state: "pending",
          step: undefined,
          reason: closedReason(task, closed),
          mergingRevision: undefined,
        });
      }
      return changeTask(task, now, { reason: queuedReason(task, map, now) });
    }
    if (task.state === "pending") {
      const closed = unwaivedClosedAfter(task, map);
      const closedReasonShown = task.reason?.startsWith("after task ") === true;
      if (closed.length > 0) {
        const reason = closedReason(task, closed);
        if (closedReasonShown && task.reason === reason) return task;
        return changeTask(task, now, {
          state: "pending",
          step: undefined,
          reason,
          mergingRevision: undefined,
        });
      }
      if (afterChanged && closedReasonShown) {
        // It had come to the person link: the person is asked again.
        if (personLinkAt(task) !== undefined && task.links !== undefined) return waitForPerson(task, now);
        return changeTask(task, now, {
          state: "queued",
          step: undefined,
          reason: this.queuedReasonFor(task, map, now),
          mergingRevision: undefined,
        });
      }
    }
    return task;
  }

  placesFor(queue: string, task?: Task): number | undefined {
    if (task !== undefined) {
      const configured = this.queueConfigFor(task);
      if (configured !== undefined) return configured.places;
    }
    const places = this.queueCapacities[queue];
    if (places === undefined) return undefined;
    if (!Number.isInteger(places) || places < 1) {
      throw new TaskRuleError(`queue "${queue}" places must be a positive integer`);
    }
    return places;
  }

  usedPlaces(
    queue: string,
    map?: TaskView,
    task?: Task,
  ): number {
    const tasks =
      map === undefined
        ? listTasks(this.store, { queue, state: "working" })
        : map.inState("working").filter((item) => item.rules.queue === queue);
    const scoped =
      task === undefined
        ? tasks
        : tasks.filter(
            (item) =>
              item.owner.type === task.owner.type && item.owner.id === task.owner.id,
          );
    return scoped.filter((item) => this.takesPlace(item)).length;
  }

  placementDecision(
    task: Task,
    map: TaskView,
  ):
    | { readonly ok: true }
    | {
        readonly ok: false;
        readonly reason: string;
        readonly blockedBy: "queue" | "agent";
      } {
    const unserved = this.unservedReason(task);
    if (unserved !== undefined) {
      return { ok: false, reason: unserved, blockedBy: "queue" };
    }
    if (mergesOnStart(task) || startsWithoutPlace(task) || this.startsAtUnplacedCheck(task)) return { ok: true };
    if (this.queueConfigFor(task) === undefined) {
      const settings = this.settingsFor(task);
      return {
        ok: false,
        reason:
          settings === undefined
            ? `queue "${task.rules.queue}" has no settings`
            : `queue "${task.rules.queue}" is not in the project settings`,
        blockedBy: "queue",
      };
    }
    const places = this.placesFor(task.rules.queue, task);
    if (places !== undefined && this.usedPlaces(task.rules.queue, map, task) >= places) {
      return { ok: false, reason: fullQueueReason(task.rules.queue), blockedBy: "queue" };
    }
    const configured = this.queueConfigFor(task);
    if (configured !== undefined && configured.agents.length === 0) {
      return {
        ok: false,
        reason: `queue "${task.rules.queue}" has no agents`,
        blockedBy: "queue",
      };
    }
    const entries = this.agentEntriesFor(task);
    if (entries === undefined ? task.model !== undefined : entries.length === 0) {
      return { ok: false, reason: this.noModelAgentReason(task), blockedBy: "agent" };
    }
    if (entries !== undefined && this.nextEntry(task, entries).held) {
      return { ok: false, reason: `queue "${task.rules.queue}" has no agents`, blockedBy: "agent" };
    }
    return { ok: true };
  }

  private noModelAgentReason(task: Task): string {
    const allowed = queueAllowedModels(this.queueConfigFor(task));
    const list = allowed.length === 0 ? "none" : allowed.join(", ");
    return `no agent in queue "${task.rules.queue}" allows model "${task.model ?? ""}"; allowed models: ${list}`;
  }

  // The agent next in line; when no program of the queue is here, the first, whose round then says why it cannot run.
  acquireAgent(
    task: Task,
  ): { readonly agent: string; readonly model?: string | undefined } | undefined {
    const entries = this.agentEntriesFor(task);
    if (entries === undefined) return undefined;
    const { entry } = this.nextEntry(task, entries);
    if (entry === undefined) throw new TaskStartRefusedError(this.noModelAgentReason(task), "agent");
    this.claim(task.id, entry.agent);
    const model = this.modelForAgent(task, entry.agent, this.queueAgentsOf(task));
    return { agent: entry.agent, ...(model === undefined ? {} : { model }) };
  }

  stopTaskSession(id: string): void {
    const claim = this.claims.get(id);
    if (claim === undefined) return;
    void stopClaimedSession(claim).catch(() => undefined);
  }

  /** Whether the task counts against its queue's places now: a wait for a quiet machine does not (D3). */
  takesPlace(task: Task): boolean {
    if (!holdsPlace(task)) return false;
    if (task.step !== "check" || this.placedAgain.has(task.id)) return true;
    return readCheckWait(this.store, task.id)?.revision !== task.head;
  }

  leaveWorking(id: string): void {
    const claim = this.claims.get(id);
    if (claim === undefined) return;
    this.stopTaskSession(id);
    if (sessionClaimTaken(claim)) {
      if (!claim.held) this.claims.delete(id);
      return;
    }
    claim.release();
    this.claims.delete(id);
  }
}
