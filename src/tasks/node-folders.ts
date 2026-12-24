/**
 * A task's work on a worker node (ADR 0002 D8): which node its agent runs on,
 * bringing the work there, waiting for a node that does not answer, and which
 * folders a node keeps. The only writer of `worker-node-project`, the projects
 * a node has had work of, and of `worker-node-folder`, the folders a node has
 * made and was not told to drop; the rounds and waits on a node are in memory here.
 */

import type { AgentNode } from "../agents/index.ts";
import type { Clock } from "../platform/process-group.ts";
import { messageOf } from "../platform/support.ts";
import { git } from "../projects/git.ts";
import type { Projects } from "../projects/projects.ts";
import type { WorkerNodeHost } from "../projects/node-session.ts";
import {
  agentQueueNode,
  keepOnNodes,
  keptWorkRef,
  openTaskOnNode,
  type QueueNode,
} from "../projects/node-agent.ts";
import { nodeTaskKey, nodeTasksKey } from "../projects/node-session.ts";
import { workBranch } from "../projects/worktree.ts";
import type { Store } from "../store/index.ts";
import type { Task, Tasks } from "./types.ts";
import type { ServedProjects } from "./served-projects.ts";
import { mayWrite } from "./link-tasks.ts";

/** A project that has had work on a worker node: its id and folder, and the node's name. */
const NODE_PROJECT_TYPE = "worker-node-project";

/** A folder a worker node has made, by the id of the task it is named for: its project's id and folder. */
const NODE_FOLDER_TYPE = "worker-node-folder";

/** Whether a worker node has made the folder named for this task and was not told to drop it. The node is not asked. */
export function nodeFolderMade(store: Store, folder: string): boolean {
  return store.get(NODE_FOLDER_TYPE, folder) !== undefined;
}

export class NodeFolders {
  /** The git refs of work from a node that the log named already. */
  private readonly saidKeptRefs = new Set<string>();
  /** The worker node the running round of a task works on, by task id. */
  readonly nodeRounds = new Map<string, AgentNode>();
  /** Ends a task's wait for its worker node, by task id. */
  readonly nodeWaits = new Map<string, AbortController>();

  constructor(
    private readonly store: Store,
    private readonly tasks: Tasks,
    private readonly projects: ServedProjects,
    private readonly log: (message: string) => void,
    private readonly isClosed: () => boolean,
    private readonly timerClock: Clock | undefined,
    private readonly stopSignal: AbortSignal,
    private readonly nodes: WorkerNodeHost | undefined,
  ) {}

  /** The worker node a task's agent runs on, when its queue names one. */
  agentNodeOf(task: Task, projects: Projects): QueueNode | undefined {
    return agentQueueNode(projects.settings(), task.rules.queue);
  }

  /**
   * The tasks of a project whose folders a worker node keeps: those that have
   * not ended, those whose round still ends, and those whose work from a node
   * is still under its git ref here.
   */
  private keptOnNodes(owner: Task["owner"], projectPath: string): readonly string[] {
    // One whose round still ends has work there to bring back.
    const open = this.tasks
      .list({ owner })
      .filter((task) => (task.state !== "done" && task.state !== "closed") || this.nodeRounds.has(task.id));
    // A chain's link that writes works in the chain's own folder; a review or a link that only reads has one of its own.
    const kept = new Set(open.flatMap((task) => (task.treeOf !== undefined && mayWrite(this.tasks, task) ? [task.id, task.treeOf] : [task.id])));
    const prefix = keptWorkRef("");
    const refs = git(projectPath, ["for-each-ref", "--format=%(refname)", prefix]);
    for (const ref of refs.ok ? refs.out.split("\n").filter((line) => line.startsWith(prefix)) : []) {
      const id = ref.slice(prefix.length);
      if (kept.has(id)) continue;
      kept.add(id);
      if (this.saidKeptRefs.has(ref)) continue;
      this.saidKeptRefs.add(ref);
      this.log(`task ${id}: its folder on a worker node stays, as ${ref} still holds work from there`);
    }
    // A node drops every folder of the owner that this list leaves out.
    for (const id of this.foldersMade(owner.id, projectPath)) if (!kept.has(id)) this.store.remove(NODE_FOLDER_TYPE, id, "tasks:node-folder");
    return [...kept];
  }

  /** The tasks of a project whose folders a node is known to have made. */
  private foldersMade(project: string, path: string): readonly string[] {
    const made: string[] = [];
    let cursor: string | undefined;
    do {
      const page = this.store.list(NODE_FOLDER_TYPE, { ...(cursor === undefined ? {} : { cursor }), limit: 1000 });
      for (const { id, data } of page.objects) if (data["project"] === project && data["path"] === path) made.push(id);
      cursor = page.next;
    } while (cursor !== undefined);
    return made;
  }

  /** A node has the folder now; one brought for a task that ended meanwhile is not noted. */
  private noteNodeFolder(folder: string, task: Task, path: string): void {
    const state = this.tasks.get(task.id)?.state;
    if (state === "done" || state === "closed" || nodeFolderMade(this.store, folder)) return;
    this.store.put(NODE_FOLDER_TYPE, folder, { project: task.owner.id, path }, "tasks:node-folder");
  }

  /** Remembers that a project has had work on a node, so the node is told what to keep whenever it connects. */
  private noteNodeProject(node: string, project: string, path: string): void {
    const id = `${node}:${nodeTasksKey(path)}:${project}`;
    if (this.store.get(NODE_PROJECT_TYPE, id) === undefined) {
      this.store.put(NODE_PROJECT_TYPE, id, { node, project, path }, "tasks:node-project");
    }
  }

  /**
   * A node connected: tells it which folders stay, for each project that has
   * had work there or names it now, also one that is served no more.
   */
  keepOnConnected(node: string): void {
    if (this.isClosed()) return;
    // Two ids may share a folder on the node, which is named after the path: one list holds both.
    const projects = new Map<string, Set<string>>();
    const add = (path: string, id: string): void => {
      projects.set(path, (projects.get(path) ?? new Set()).add(id));
    };
    let cursor: string | undefined;
    do {
      const page = this.store.list(NODE_PROJECT_TYPE, { ...(cursor === undefined ? {} : { cursor }), limit: 1000 });
      for (const { data } of page.objects) {
        const { node: named, project, path } = data;
        if (named === node && typeof project === "string" && typeof path === "string") add(path, project);
      }
      cursor = page.next;
    } while (cursor !== undefined);
    for (const served of this.projects.served) {
      const queues = Object.values(served.projects.settings().queues);
      if (queues.some((queue) => queue.workerNode === node)) add(served.projects.projectPath, served.id);
    }
    for (const [path, ids] of projects) {
      try {
        const kept = [...ids].flatMap((id) => this.keptOnNodes({ type: "project", id }, path));
        this.nodes?.agents?.(node).keep(nodeTasksKey(path), kept.map(nodeTaskKey));
      } catch (error) {
        this.log(`worker node ${node}: could not say which folders of ${path} stay: ${messageOf(error)}`);
      }
    }
  }

  dropNodeFolders(task: Task): void {
    const site = this.projects.siteFor(task);
    if (site?.kind !== "project") return;
    keepOnNodes(this.nodes, site.projects.settings(), site.projects.projectPath, () => this.keptOnNodes(task.owner, site.projects.projectPath));
  }

  /** Waits for the worker node and brings it the task's work; undefined when the task no longer waits for it. */
  async openOnNode(
    task: Task,
    projects: Projects,
    at: QueueNode,
    commit: string | undefined,
    session: string | undefined,
  ): Promise<{ readonly node: AgentNode; readonly sessionLost: boolean } | undefined> {
    const folder = mayWrite(this.tasks, task) ? (task.treeOf ?? task.id) : undefined;
    const work = folder === undefined ? commit : { path: projects.worktreePath(folder), branch: workBranch(folder) };
    if (work === undefined) throw new Error("the task has no commit to work on");
    this.noteNodeProject(at.name, task.owner.id, projects.projectPath);
    const wait = new AbortController();
    this.nodeWaits.set(task.id, wait);
    try {
      const opened = await openTaskOnNode({
        at,
        projectPath: projects.projectPath,
        settings: projects.settings(),
        folder: folder ?? task.id,
        work,
        session,
        kept: () => this.keptOnNodes(task.owner, projects.projectPath),
        nodes: this.nodes,
        clock: this.timerClock,
        signal: AbortSignal.any([this.stopSignal, wait.signal]),
        onWait: (reason) => this.tasks.workWaits(task.id, reason),
        onStart: () => {
          this.noteNodeFolder(folder ?? task.id, task, projects.projectPath);
          this.tasks.workWaits(task.id, undefined);
        },
        prepare: (tree, run, signal) => projects.prepareOnNode(task.id, tree, run, signal),
      });
      if (opened.kind === "failed") throw new Error(opened.reason);
      const current = this.tasks.get(task.id);
      if (opened.kind === "cancelled" || this.isClosed() || current?.state !== "working" || current.step !== "work") return undefined;
      return opened;
    } finally {
      this.nodeWaits.delete(task.id);
    }
  }
}
