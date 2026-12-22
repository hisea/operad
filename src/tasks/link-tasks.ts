/**
 * The separate task a chain's agent link runs as (docs/backlog/task-kinds.md):
 * opening it, a reply given on to it, what its end means for the chain, what it
 * may write and who commits it, and the text a failure is told with. It stores
 * nothing itself: each change of a task goes through the tasks module.
 */

import type { Chats } from "../chats/types.ts";
import { messageOf } from "../platform/support.ts";
import { headOf } from "../projects/git.ts";
import type { Projects } from "../projects/projects.ts";
import { taskChangedTree } from "../projects/review.ts";
import { failedExecLink } from "./exec-link.ts";
import { filesExecMade } from "../projects/exec-record.ts";
import { commitLeftWork } from "../projects/server-commit.ts";
import { latestCheck } from "../projects/work.ts";
import type { Store } from "../store/index.ts";
import { linkTaskAgain, linkTaskMayChange, linkTaskText } from "./chain-run.ts";
import { nextLinkToRun, taskLinks } from "./links.ts";
import { serverCommitLink, serverCommitMessage } from "./server-commit.ts";
import type { Task, TaskMessage, Tasks } from "./types.ts";
import type { ServedProjects, Site } from "./served-projects.ts";
import { oneVisibleLine } from "./one-line.ts";

/** How much of the end of a check log the agent gets with a failure. */
const FAILURE_LOG_CHARS = 2000;

/** Whether a task's agent may write in the work tree it has: not a review, nor a read-only link. */
export function mayWrite(tasks: Tasks, task: Task): boolean {
  if (task.treeOf !== undefined) return linkTaskMayChange(tasks.get(task.treeOf), task.id);
  return task.review === undefined;
}

/** Whether the server commits what a task's agent leaves, so the agent is not told to. */
export function serverCommits(tasks: Tasks, task: Task): boolean {
  const chain = task.treeOf === undefined ? task : tasks.get(task.treeOf);
  return chain !== undefined && serverCommitLink(chain) !== undefined;
}

export class LinkTasks {
  constructor(
    private readonly store: Store,
    private readonly tasks: Tasks,
    private readonly chats: Chats,
    private readonly projects: ServedProjects,
    private readonly schedule: () => void,
  ) {}

  agentLinkChanged(child: Task): void {
    if (child.treeOf === undefined) return;
    const task = this.tasks.get(child.treeOf);
    if (task?.state !== "working" || task.step !== "work") return;
    const open = taskLinks(task).find((link) => link.state === "open" && link.taskId === child.id);
    if (open === undefined) return;
    if (child.state !== "done" && child.state !== "pending" && child.state !== "closed") return;
    const site = this.projects.siteFor(task);
    if (site?.kind !== "project") return;
    const path = site.projects.worktreePath(task.id);
    if (child.state === "done") {
      try {
        this.commitForAgent(task, site.projects);
      } catch (error) {
        this.tasks.agentLinkFinished(task.id, "failed", headOf(path), `${open.kind} failed: ${oneVisibleLine(messageOf(error))}`);
        return;
      }
    }
    const commit = headOf(path);
    if (child.state === "closed") this.tasks.agentLinkFinished(task.id, "stoppedByPerson", commit, `the ${open.kind} was closed`);
    else if (child.state === "pending") this.tasks.agentLinkFinished(task.id, "failed", commit, `${open.kind} failed: ${oneVisibleLine(child.reason ?? "the agent stopped")}`);
    else if (commit !== open.commit && !linkTaskMayChange(task, child.id)) this.tasks.agentLinkFinished(task.id, "failed", commit, `${open.kind} changed files`);
    else this.tasks.agentLinkFinished(task.id, "passed", commit, undefined, { result: child.result, changed: this.changedTree(task.id, site.projects) });
    this.schedule();
  }

  /** Commits what the agent of a chain's open link left, when the server commits that link's work. */
  commitForAgent(task: Task, projects: Projects): void {
    const link = serverCommitLink(task);
    if (link !== undefined) commitLeftWork(projects, this.store, task.id, serverCommitMessage(task, link));
  }

  async forwardAgentReply(id: string, message: TaskMessage): Promise<void> {
    const child = this.tasks.get(id);
    if (child === undefined || child.state === "done" || child.state === "closed") return;
    const offered = child.state === "working" && child.step === "work" && (await this.chats.get(id)) !== undefined;
    // Stored on the link before its agent is waited for: the person was already told the reply is in.
    const replied = this.tasks.reply(id, message.text, { offered, sender: message.sender });
    // A task's messages only grow, so the index stays this message's.
    const at = replied.messages.length - 1;
    if (replied.messages[at]?.offered !== true) return;
    let taken = false;
    try {
      taken = await this.chats.deliver(id, message.text, { sender: message.sender });
    } finally {
      this.tasks.settleOffer(id, at, taken);
    }
  }

  changedTree(id: string, projects: Projects): boolean {
    const made = filesExecMade(this.store, projects.projectPath, id);
    return taskChangedTree(projects.projectPath, projects.settings(), id, made);
  }

  openAgentLink(task: Task, projects: Projects): void {
    const link = taskLinks(task).find((item) => item.state === "open");
    const next = nextLinkToRun(task);
    if (link === undefined || next?.ownTask !== true || link.taskId !== undefined) return;
    try {
      this.tasks.closeLinkTasks(task.id, link.id);
      const commit = headOf(projects.worktreePath(task.id));
      if (commit === undefined || next.link.queue === undefined || next.link.brief === undefined) throw new Error("missing link settings");
      const previous = taskLinks(task).findLast((item) => item.state === "passed" && item.taskId !== undefined);
      const result = previous?.taskId === undefined ? undefined : this.tasks.get(previous.taskId)?.result;
      const existing = this.tasks.get(link.id);
      if (existing !== undefined && existing.treeOf !== task.id) throw new Error("task id already exists");
      const failure = task.lastFailure === undefined ? undefined : this.failureText(task, { kind: "project", projects });
      const message = task.chainRun !== undefined
        ? linkTaskText(task, { again: existing !== undefined, commit, failure })
        : [task.openerText ?? task.messages[0]?.text ?? "", result, `Commit: ${commit}`].filter((part) => part !== undefined && part.length > 0).join("\n\n");
      // A link entered again goes on in its own chat. One that is not done got its message before a restart.
      const again = existing?.state === "done" ? this.tasks.moveChain(existing.id, "tasks:link-again", (at, now) => linkTaskAgain(at, message, now)) : existing;
      const child = again ?? projects.openTask({ id: link.id, owner: task.owner, opener: task.opener, title: `${link.kind} of ${task.title ?? task.id}`, message, sender: { type: "server" }, treeOf: task.id, brief: next.link.brief, rules: { queue: next.link.queue } });
      this.tasks.agentLinkStarted(task.id, child.id, commit);
      this.schedule();
    } catch {
      this.tasks.agentLinkFinished(task.id, "failed", undefined, `${link.kind} could not be opened`);
    }
  }

  failureText(task: Task, site: Site): string {
    const exec = failedExecLink(task);
    const tail =
      site.kind !== "project"
        ? undefined
        : exec === undefined
          ? latestCheck(this.store, site.projects.projectPath, task.id)?.logTail
          : site.projects.linkOutput(task, exec);
    const log =
      tail === undefined || tail.length === 0
        ? ""
        : `\n\nThe end of the log:\n${tail.slice(-FAILURE_LOG_CHARS)}`;
    const failure = task.lastFailure ?? "no reason";
    return `${exec === undefined ? `The checks failed: ${failure}` : failure}. ${serverCommits(this.tasks, task) ? "Fix it." : "Fix it and commit."}${log}`;
  }
}
