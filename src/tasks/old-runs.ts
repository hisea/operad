/**
 * Keeping and removing the ended runs of repeating tasks (ADR 0002 D7): which
 * are due is `retention.ts`; here each one, with the tasks it ran, is taken out
 * of the store in one transaction and its files are deleted after. The only
 * place that purges a task and what is stored for it, whoever wrote it, and the
 * only writer of `task-expired`, the note of files still to go.
 */

import { basename, join } from "node:path";
import { CHAT_OBJECT_TYPE } from "../chats/types.ts";
import type { Chats } from "../chats/types.ts";
import { archivePath } from "../platform/home.ts";
import { isRecord, messageOf } from "../platform/support.ts";
import { KEPT_TREE_TYPE } from "../projects/cleanup.ts";
import { EXEC_RUN_TYPE } from "../projects/exec-record.ts";
import { BATCH_LOG_TYPE, compressEndedLogs, projectLogDirectory, removeBatchLogs, removeTaskLogs } from "../projects/log.ts";
import { CHECK_RECORD_TYPE, CHECK_RUN_TYPE, taskRecordRefs } from "../projects/state.ts";
import { expiredFamily, KEEP_RUNS_DAYS, runTaskIds } from "./retention.ts";
import { CHECK_WAIT_TYPE } from "./check-wait.ts";
import { existsSync } from "node:fs";
import {
  ARCHIVE_AFTER_MS,
  archiveFacts,
  TASK_MESSAGE_OBJECT_TYPE,
  TASK_RETURN_OBJECT_TYPE,
  TASK_TEXT_OBJECT_TYPE,
  TOLD_OBJECT_TYPE,
  type ArchivableFact,
  type Store,
} from "../store/index.ts";
import { TASK_OBJECT_TYPE, taskRowRefs } from "./persistence.ts";
import { toldRefs } from "./told.ts";
import type { Task, Tasks } from "./types.ts";
import { RUN_OBJECT_TYPE, RUN_STOP_OBJECT_TYPE } from "./run-record.ts";
import type { BotSessions } from "./bot-sessions.ts";
import type { ServedProjects } from "./served-projects.ts";
import { TREE_CLEANUP_TYPE, type EndedTrees } from "./ended-trees.ts";

/** A removed run whose files are still to be deleted. */
const EXPIRED_TYPE = "task-expired";

/** How often old runs are looked for. */
const EXPIRY_EVERY_MS = 3_600_000;

/** What is stored for a task under its own id, beside its row, messages and texts. */
const TASK_KEYED_TYPES = [CHAT_OBJECT_TYPE, RUN_OBJECT_TYPE, RUN_STOP_OBJECT_TYPE, CHECK_WAIT_TYPE, TREE_CLEANUP_TYPE, KEPT_TREE_TYPE];

/** Whether a stored content is of one of these tasks, by what an expired run takes with it. */
function ofRun(fact: ArchivableFact, runs: ReadonlySet<string>): boolean {
  const { type, id } = fact.object;
  if (TASK_KEYED_TYPES.includes(type)) return runs.has(id);
  // `<task>` or `<task>/<which>`.
  if ([TASK_OBJECT_TYPE, TASK_TEXT_OBJECT_TYPE, TASK_MESSAGE_OBJECT_TYPE, TASK_RETURN_OBJECT_TYPE].includes(type)) {
    return runs.has(id.split("/", 1)[0] ?? id);
  }
  // `<folder or session>/<task>`.
  if ([TOLD_OBJECT_TYPE, CHECK_RECORD_TYPE, CHECK_RUN_TYPE, EXEC_RUN_TYPE].includes(type)) {
    return runs.has(id.slice(id.lastIndexOf("/") + 1));
  }
  if (type !== BATCH_LOG_TYPE) return false;
  // A shared merge log's record names its tasks.
  const payload: unknown = JSON.parse(fact.payload);
  const data = isRecord(payload) ? payload["data"] : undefined;
  const tasks = isRecord(data) ? data["tasks"] : undefined;
  return Array.isArray(tasks) && tasks.some((task) => typeof task === "string" && runs.has(task));
}

export class OldRuns {
  expiry: Promise<void> | undefined;
  nextExpiry = 0;

  constructor(
    private readonly store: Store,
    private readonly tasks: Tasks,
    private readonly chats: Chats,
    private readonly projects: ServedProjects,
    private readonly log: (message: string) => void,
    private readonly isClosed: () => boolean,
    private readonly nowMs: () => number,
    private readonly home: string,
    private readonly bots: BotSessions,
    private readonly trees: EndedTrees,
    private readonly drives: (id: string) => boolean,
  ) {}

  /** Removes the runs of repeating tasks kept long enough (ADR 0002 D7); one pass at a time. */
  expireRuns(): Promise<void> {
    if (this.isClosed()) return Promise.resolve();
    if (this.expiry !== undefined) return this.expiry;
    this.nextExpiry = this.nowMs() + EXPIRY_EVERY_MS;
    this.expiry = this.removeExpired()
      .catch((error: unknown) => this.log(`removing old runs failed: ${messageOf(error)}`))
      // After the removal, so that nothing of a run that just expired is archived or compressed.
      .then(() => this.putAway())
      .finally(() => {
        this.expiry = undefined;
      });
    return this.expiry;
  }

  /**
   * Puts away what is only kept for looking back: the store's replaced contents
   * that are three days old, but for those of repeating tasks' runs, and the
   * logs of tasks that ended that long ago.
   */
  private async putAway(): Promise<void> {
    if (this.isClosed()) return;
    try {
      const view = this.tasks.view();
      const runs = runTaskIds(view, view.keys());
      await archiveFacts({
        store: this.store,
        folder: join(archivePath(this.home), "store"),
        now: () => this.nowMs(),
        keep: (fact) => ofRun(fact, runs),
        isClosed: () => this.isClosed(),
      });
    } catch (error) {
      this.log(`archiving the store failed: ${messageOf(error)}`);
    }
    try {
      await compressEndedLogs({
        store: this.store,
        home: this.home,
        taskOf: (id) => {
          const task = this.tasks.view().get(id);
          if (task === undefined) return undefined;
          const ended = task.state === "done" || task.state === "closed";
          // `stepAt` is when it ended: a rename or a report moves only `updatedAt`, all an older record may have.
          return ended && this.nowMs() - (task.stepAt ?? task.updatedAt) >= ARCHIVE_AFTER_MS ? "ended" : "other";
        },
        isClosed: () => this.isClosed(),
        log: this.log,
      });
    } catch (error) {
      this.log(`compressing logs failed: ${messageOf(error)}`);
    }
  }

  /** How long an ended run is kept: the default once its project is not served or its bot is removed. */
  private keptDays(run: Task): number {
    const said =
      run.owner.type === "bot"
        ? this.bots.botOf(run.owner.id)?.keepRunsDays
        : this.projects.byId.get(run.owner.id)?.projects.settings().keepRunsDays;
    return said ?? KEEP_RUNS_DAYS.default;
  }

  private async removeExpired(): Promise<void> {
    const expired = (id: string) => expiredFamily(this.tasks.view(), id, (run) => this.keptDays(run), this.nowMs());
    const due = [...this.tasks.view().keys()].filter((id) => expired(id) !== undefined);
    for (const id of due) {
      if (this.isClosed()) return;
      try {
        // Looked at afresh, and nothing is awaited until it is gone from the store: no reply or new task comes between.
        const family = expired(id);
        if (family !== undefined && !this.inUse(family)) this.forgetRun(id, family);
      } catch (error) {
        this.log(`task ${id}: could not be removed: ${messageOf(error)}`);
      }
      await this.removeForgottenFiles();
    }
    // What a stop or a failure left of an earlier pass.
    await this.removeForgottenFiles();
  }

  /** Whether something still runs for one of these tasks, or its worktree is still there. */
  private inUse(family: readonly Task[]): boolean {
    for (const task of family) {
      if (this.drives(task.id) || this.chats.replying(task.id)) return true;
      if (task.owner.type !== "project" || task.treeOf !== undefined || task.review !== undefined) continue;
      this.trees.cleanupTask(task.id);
      const served = this.projects.byId.get(task.owner.id);
      if (served === undefined ? this.treeStored(task.id) : existsSync(served.projects.worktreePath(task.id))) return true;
    }
    return false;
  }

  /** Whether a worktree the store names is still there, for a project whose settings cannot say where it is. */
  private treeStored(id: string): boolean {
    const kept = this.store.get(KEPT_TREE_TYPE, id)?.data["path"];
    const folder = this.store.get(CHAT_OBJECT_TYPE, id)?.data["folder"];
    // A run's worktree is the folder named for it; a chat elsewhere works in no tree of its own.
    const tree = typeof folder === "string" && basename(folder) === id ? folder : undefined;
    return [kept, tree].some((path) => typeof path === "string" && existsSync(path));
  }

  /** Purges the tasks that go together, in one transaction, after noting whose files are to go. */
  private forgetRun(runId: string, family: readonly Task[]): void {
    this.store.put(
      EXPIRED_TYPE,
      runId,
      { tasks: family.map((task) => ({ id: task.id, logs: task.owner.type === "bot" ? `bot-${task.owner.id}` : task.owner.id })) },
      "tasks:expired",
    );
    const objects = family.flatMap((task) => [
      ...taskRowRefs(task),
      ...TASK_KEYED_TYPES.map((type) => ({ type, id: task.id })),
    ]);
    const ids = new Set(family.map((task) => task.id));
    this.store.purge([...objects, ...taskRecordRefs(this.store, ids), ...toldRefs(this.store, ids)], "tasks:expired");
    for (const task of family) {
      this.chats.forget(task.id);
      this.trees.cleanupTried.delete(task.id);
    }
  }

  /** Deletes the attached files and logs of tasks already purged; a note stays until all of its are gone. */
  private async removeForgottenFiles(): Promise<void> {
    for (const note of this.store.list(EXPIRED_TYPE, { limit: 1000 }).objects) {
      const listed = note.data["tasks"];
      try {
        for (const item of Array.isArray(listed) ? listed : []) {
          if (!isRecord(item) || typeof item["id"] !== "string" || typeof item["logs"] !== "string") continue;
          // Noted, but stopped before the purge: the task is whole and keeps its files.
          if (this.tasks.get(item["id"]) !== undefined) continue;
          const directory = projectLogDirectory(this.home, item["logs"]);
          await this.chats.removeFiles(item["id"]);
          await removeTaskLogs(directory, item["id"]);
          await removeBatchLogs(this.store, directory, item["id"]);
        }
        this.store.purge([{ type: EXPIRED_TYPE, id: note.id }], "tasks:expired");
      } catch (error) {
        this.log(`task ${note.id}: its files could not be removed: ${messageOf(error)}`);
      }
    }
  }
}
