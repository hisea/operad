/**
 * The links whose work the server commits, `commit: "server"` on their kind
 * (docs/backlog/task-kinds.md, rule 11). Pure functions over a task record.
 */

import { currentLink } from "./chain-run.ts";
import { taskLinks, type TaskLink } from "./links.ts";
import type { Task } from "./types.ts";

/** The open link of a chain at work when the server commits what its agent leaves. */
export function serverCommitLink(task: Task): TaskLink | undefined {
  if (task.chainRun === undefined || task.state !== "working" || task.step !== "work") return undefined;
  if (currentLink(task)?.commit !== "server") return undefined;
  return taskLinks(task).find((link) => link.state === "open");
}

/** The message of the server's commit, one line: the link's kind, the task and the link's number. */
export function serverCommitMessage(task: Task, link: TaskLink): string {
  return `${link.kind} of ${task.title ?? task.id} (${link.id})`.replace(/\s+/g, " ");
}
