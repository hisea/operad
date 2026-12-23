/**
 * The worktree and branch of an ended task (ADR 0002 D5): removed once nothing
 * works in it, tried once for each task while the server runs, and looked at
 * again for every ended task after a start. The only writer of
 * `task-tree-cleanup`, how the last try ended.
 */

import type { Chats } from "../chats/types.ts";
import { messageOf } from "../platform/support.ts";
import { cleanupEndedTask, nothingLeftIn, sweepCleanup, type NothingLeft, type RemovalResult } from "../projects/cleanup.ts";
import { git } from "../projects/git.ts";
import type { Store } from "../store/index.ts";
import type { Tasks } from "./types.ts";
import type { ServedProjects } from "./served-projects.ts";

export const TREE_CLEANUP_TYPE = "task-tree-cleanup";

export class EndedTrees {
  readonly cleanupTried = new Set<string>();
  cleanupSweep: Promise<void> | undefined;

  constructor(
    private readonly store: Store,
    private readonly tasks: Tasks,
    private readonly chats: Chats,
    private readonly projects: ServedProjects,
    private readonly log: (message: string) => void,
    private readonly isClosed: () => boolean,
    private readonly drives: (id: string) => boolean,
  ) {}

  sweepEnded(): Promise<void> {
    if (this.isClosed()) return Promise.resolve();
    if (this.cleanupSweep !== undefined) return this.cleanupSweep;
    // What git says of each project, asked at its first ended task.
    const projects = new Map<string, NothingLeft | undefined>();
    this.cleanupSweep = sweepCleanup(
      this.tasks.list(),
      async (task) => {
        if (this.isClosed() || task.owner.type !== "project" || (task.state !== "done" && task.state !== "closed")) return "nothing";
        const project = this.projects.byId.get(task.owner.id);
        const path = project?.projects.projectPath;
        if (path !== undefined && !projects.has(path)) projects.set(path, nothingLeftIn(path));
        return this.cleanupTask(task.id, false, path === undefined ? undefined : projects.get(path));
      },
      () => { for (const project of projects.keys()) git(project, ["worktree", "prune"]); },
      this.log,
    );
    return this.cleanupSweep;
  }

  cleanupTask(id: string, prune = true, nothingLeft?: NothingLeft): RemovalResult | "wait" | "nothing" {
    if (this.isClosed() || this.cleanupTried.has(id)) return "nothing";
    const task = this.tasks.get(id);
    if (task === undefined || task.owner.type !== "project" || (task.state !== "done" && task.state !== "closed")) return "nothing";
    if (task.treeOf !== undefined) return "nothing";
    if (this.tasks.view().namersOf(task.id).some((child) => child.treeOf === task.id && (child.state !== "done" && child.state !== "closed" || this.drives(child.id)))) return "wait";
    const served = this.projects.of(task);
    if (served === undefined) return "nothing";
    try {
      const result = cleanupEndedTask({
        task, tasks: this.tasks, project: served.projects, store: this.store, chats: this.chats,
        inUse: (candidate) => this.drives(candidate), log: this.log, nothingLeft,
      });
      if (result !== "wait") {
        this.cleanupTried.add(id);
        // Every start looks at every ended task again; most have the result they had.
        if (result !== "nothing" && this.store.get(TREE_CLEANUP_TYPE, id)?.data["result"] !== result) {
          this.store.put(TREE_CLEANUP_TYPE, id, { result }, "tasks:tree-cleanup");
        }
      }
      if (prune && (result === "removed" || result === "branch-failed")) git(served.projects.projectPath, ["worktree", "prune"]);
      return result;
    } catch (error) {
      this.cleanupTried.add(id);
      this.log(`task ${id}: ${messageOf(error)}`);
      return "failed";
    }
  }
}
