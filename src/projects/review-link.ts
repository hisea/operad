/**
 * Opens the review of a chain's review link as a task of its own: read-only, a
 * new agent each time, with the link's id (ADR 0002 D6, D9).
 */

import { attachReview, linkChainOf, reviewLinkToOpen, taskLinks } from "../tasks/links.ts";
import { TaskStateError } from "../tasks/errors.ts";
import type { Task, TaskMessageSender, TaskOpener } from "../tasks/types.ts";
import type { Projects } from "./projects.ts";
import { latestReview, reviewInstructionsText, reviewRangeText, taskReviewRange } from "./review.ts";

/** What a session that asks for a review by hand may say about it. */
export interface ReviewRequest {
  readonly opener: TaskOpener;
  readonly sender: TaskMessageSender;
  readonly text: string;
  readonly title?: string | undefined;
  readonly queue?: string | undefined;
  readonly model?: string | undefined;
}

/**
 * Opens the review task of the review link `at` has open, and stores the link
 * with it. `at` is the stored task, or the task as `enter` is about to make it:
 * nothing is stored when the review cannot be opened.
 */
export function openReviewLink(
  projects: Projects,
  at: Task,
  enter: (task: Task, now: number) => Task = (task) => task,
  request?: ReviewRequest,
): Task {
  const link = reviewLinkToOpen(at);
  const queue = request?.queue ?? linkChainOf(at).find((item) => item.kind === link?.kind)?.queue;
  if (link === undefined || queue === undefined) {
    throw new TaskStateError(`task "${at.id}" has no review to open`);
  }
  const tasks = projects.tasks;
  const found = taskReviewRange(projects.projectPath, projects.settings(), at.id);
  if (found.kind !== "ready") {
    throw new TaskStateError(
      found.kind === "no-commit"
        ? `task "${at.id}" has no commit to review yet`
        : `task "${at.id}" has no merge base with ${projects.settings().mainBranch ?? "main"}: ${found.detail}`,
    );
  }
  const { range } = found;
  // A server that died before it stored the link left the review it had opened.
  const existing = tasks.get(link.id);
  if (existing !== undefined && existing.review?.of !== at.id) {
    throw new TaskStateError(`task id "${link.id}" already exists`);
  }
  const review =
    existing ??
    projects.openTask({
      id: link.id,
      owner: at.owner,
      opener: request?.opener ?? at.opener,
      title: request?.title ?? `Review of ${at.title ?? at.id}`,
      message: [
        `Please review this task's whole change against its brief and messages (task ${at.id}).`,
        reviewRangeText(range, latestReview(tasks, at)?.review?.commit),
        reviewInstructionsText(at),
        ...(request === undefined ? [] : [request.text]),
      ].join("\n\n"),
      sender: request?.sender ?? { type: "server" },
      review: { of: at.id, commit: range.commit },
      reviewAutomatic: true,
      reviewSeries: at.reviewSeries ?? 0,
      ...(request?.model === undefined ? {} : { model: request.model }),
      rules: { queue },
    });
  const commit = review.review?.commit ?? range.commit;
  tasks.moveChain(at.id, "tasks:review-started", (task, now) =>
    attachReview(enter(task, now), review.id, commit),
  );
  return review;
}

/** The id of the review a chain is at: a chain runs one link at a time. */
export function runningReviewId(task: Task): string | undefined {
  if (task.chainRun === undefined || task.state !== "working" || task.step !== "review") {
    return undefined;
  }
  const link = taskLinks(task).find((item) => item.state === "open");
  return link?.reviewTaskId ?? link?.id;
}
