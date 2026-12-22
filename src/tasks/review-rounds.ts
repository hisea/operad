/**
 * The review of a task (ADR 0002 D6): when it is opened, what its findings mean
 * for the task it read, and the end of a chain that a clean review may merge.
 * It reads the review's result and decides; each change of a task goes through
 * the tasks module, so it stores nothing itself.
 */

import type { Chats } from "../chats/types.ts";
import { messageOf } from "../platform/support.ts";
import type { Projects } from "../projects/projects.ts";
import {
  acceptProjectTask,
  filesOnlyPersonAccepts,
  latestReview,
  reviewInstructionsText,
  reviewRangeText,
  sameTaskChange,
  taskChangedFiles,
  taskCommit,
  taskReviewRange,
} from "../projects/review.ts";
import { openReviewLink } from "../projects/review-link.ts";
import { parseFindingsBlock } from "./findings.ts";
import {
  atChainEnd,
  chainFailed,
  currentLink,
  endsByItself,
  hasReviewLink,
  linkPassed,
  returnLimit,
} from "./chain-run.ts";
import { reviewLinkToOpen, waitsForReview } from "./links.ts";
import type { Task, Tasks } from "./types.ts";
import { isWaitingReason, WAITING_FOR_ACCEPTANCE } from "./waiting.ts";
import type { ServedProjects } from "./served-projects.ts";
import { oneLine } from "./one-line.ts";

/** How many findings one review reply names. */
export const MAX_FINDINGS_PER_REPLY = 20;

export const MAX_FINDING_FIELD_CHARS = 200;

function newerReviewTask(candidate: Task, latest: Task): boolean {
  if (candidate.createdOrder !== undefined && latest.createdOrder !== undefined) {
    return candidate.createdOrder > latest.createdOrder;
  }
  if (candidate.createdAt !== latest.createdAt) {
    return candidate.createdAt > latest.createdAt;
  }
  return candidate.createdOrder !== undefined && latest.createdOrder === undefined;
}

function findingField(text: string): string {
  const line = oneLine(text);
  if (line.length <= MAX_FINDING_FIELD_CHARS) return line;
  return `${line.slice(0, MAX_FINDING_FIELD_CHARS - 1)}…`;
}

export class ReviewRounds {
  constructor(
    private readonly tasks: Tasks,
    private readonly chats: Chats,
    private readonly projects: ServedProjects,
    private readonly log: (message: string) => void,
    private readonly schedule: () => void,
  ) {}

  advanceReview(task: Task): void {
    try {
      if (task.review !== undefined) this.reviewChanged(task);
      else this.maybeOpenReview(task);
    } catch (error) {
      this.log(`review of task ${task.id} failed: ${messageOf(error)}`);
      if (task.reviewAutomatic === true) {
        this.releaseReviewed(task, `review failed: ${oneLine(messageOf(error))}`);
      }
    }
  }

  private reviewChanged(task: Task): void {
    if (task.review === undefined) return;
    if (task.state === "done") {
      this.finishReview(task);
      return;
    }
    if (task.reviewAutomatic !== true || task.reviewCancelled === true) return;
    if (task.state === "closed") {
      this.releaseReviewed(task, "the review was closed");
      return;
    }
    if (task.state === "pending") {
      const why = task.reason === undefined ? "the review stopped" : oneLine(task.reason);
      this.releaseReviewed(task, `review failed: ${why}`);
    }
  }

  private latestAutomaticReview(reviewed: Task): Task | undefined {
    let latest: Task | undefined;
    for (const candidate of this.tasks.list({ owner: reviewed.owner })) {
      if (candidate.review?.of !== reviewed.id || candidate.reviewAutomatic !== true) continue;
      if (latest === undefined || newerReviewTask(candidate, latest)) latest = candidate;
    }
    return latest;
  }

  private releaseReviewed(reviewTask: Task, reason: string): void {
    const of = reviewTask.review?.of;
    if (of === undefined) return;
    const reviewed = this.tasks.get(of);
    if (reviewed === undefined || reviewed.state !== "working" || reviewed.step !== "review") {
      return;
    }
    if (!waitsForReview(reviewed, reviewTask.id)) return;
    const latest = this.latestAutomaticReview(reviewed);
    if (latest !== undefined && latest.id !== reviewTask.id) return;
    this.tasks.reviewWait(reviewed.id, reason);
    this.schedule();
  }

  /** The end of a chain: it merges by itself when its rules say so, or waits to be accepted. */
  private endChain(task: Task, projects: Projects): void {
    const settings = projects.settings();
    const reviewed = hasReviewLink(task);
    if (!endsByItself(task, settings)) {
      if (reviewed) this.tasks.reviewWait(task.id, "review is clean");
      return;
    }
    const listed = filesOnlyPersonAccepts(
      settings,
      taskChangedFiles(projects.projectPath, settings, task.id),
    );
    if (listed.length > 0) {
      this.tasks.reviewWait(
        task.id,
        `changes files only the person accepts: ${listed.slice(0, 3).join(", ")}`,
      );
      return;
    }
    try {
      acceptProjectTask(this.tasks, projects.projectPath, task.id, "server");
    } catch (error) {
      const why = oneLine(messageOf(error));
      this.tasks.reviewWait(task.id, reviewed ? `could not accept after review: ${why}` : `waiting for review: ${why}`);
      return;
    }
    const review = reviewed ? this.latestAutomaticReview(task) : undefined;
    if (review !== undefined) this.chats.note(task.id, `Accepted after review ${review.id}.`);
    this.schedule();
  }

  /** Opens the review of a chain's review link; one that cannot be opened waits for the person. */
  private openReview(task: Task): void {
    const projects = this.projects.of(task)?.projects;
    if (projects === undefined) return;
    try {
      this.reviewChanged(openReviewLink(projects, task));
    } catch (error) {
      this.log(`review of task ${task.id} failed: ${messageOf(error)}`);
      this.tasks.reviewWait(task.id, "review could not be opened");
    }
    this.schedule();
  }

  private maybeOpenReview(task: Task): void {
    if (reviewLinkToOpen(task) !== undefined) {
      this.openReview(task);
      return;
    }
    if (task.state !== "pending" || !isWaitingReason(task.reason)) return;
    if (task.owner.type !== "project") return;
    const served = this.projects.of(task);
    if (served === undefined) return;
    if (task.chainRun !== undefined && task.proposed !== true && atChainEnd(task)) {
      this.endChain(task, served.projects);
      return;
    }
    // The fixed steps open their review once the check passed. So does a chain stored
    // waiting at its review, from before a chain began its review link itself.
    const link = currentLink(task);
    if (task.chainRun !== undefined ? link?.reviews !== true : task.changed === false || task.head < 1 || task.checked !== task.head) return;
    const settings = served.projects.settings();
    const queue = link?.queue ?? settings.review?.queue;
    if (queue === undefined) return;
    const rangeResult = taskReviewRange(served.projects.projectPath, settings, task.id);
    if (rangeResult.kind === "no-commit") return;
    if (rangeResult.kind === "no-merge-base") {
      this.log(
        `review of task ${task.id} has no merge base with ${settings.mainBranch}: ${rangeResult.detail}`,
      );
      return;
    }
    const range = rangeResult.range;
    const commit = range.commit;
    const opened = task.chainRun === undefined && this.tasks.list({ owner: task.owner }).some(
      (candidate) =>
        candidate.review?.of === task.id &&
        (candidate.review.commit === commit ||
          sameTaskChange(
            served.projects.projectPath,
            settings,
            candidate.review.commit,
            commit,
          )),
    );
    if (opened) return;
    const previous = latestReview(this.tasks, task)?.review?.commit;
    const reviewTask = served.projects.openTask({
      owner: task.owner,
      opener: task.opener,
      title: `Review of ${task.title ?? task.id}`,
      message: `Please review this task's whole change against its brief and messages (task ${task.id}).\n\n${reviewRangeText(range, previous)}\n\n${reviewInstructionsText(task)}`,
      sender: { type: "server" },
      review: { of: task.id, commit },
      reviewAutomatic: true,
      reviewSeries: task.reviewSeries ?? 0,
      rules: { queue },
    });
    try {
      this.tasks.reviewStarted(task.id, reviewTask.id);
    } catch (error) {
      try {
        this.tasks.close(reviewTask.id);
      } catch {
        // The task was never left in review; the failed review is harmless.
      }
      throw error;
    }
    this.schedule();
  }

  private finishReview(task: Task): void {
    if (task.review === undefined || task.state !== "done") return;
    const served = this.projects.of(task);
    if (served === undefined) return;
    const settings = served.projects.settings();
    const review = settings.review;
    const parsed = parseFindingsBlock(task.result ?? "");
    if (task.reviewHandled !== true) this.tasks.reviewFinished(task.id, parsed);
    const findings = task.reviewHandled === true ? task.findings : parsed;
    if (task.reviewAutomatic !== true) return;
    if (task.reviewCancelled === true) {
      this.releaseReviewed(task, WAITING_FOR_ACCEPTANCE);
      return;
    }
    const reviewed = this.tasks.get(task.review.of);
    if (reviewed === undefined) return;
    const inReview = reviewed.state === "working" && reviewed.step === "review";
    // A chain that waits has gone on from this review: its own end decides (`endChain`).
    const legacyPending =
      reviewed.chainRun === undefined &&
      reviewed.state === "pending" && isWaitingReason(reviewed.reason);
    if ((!inReview && !legacyPending) || !waitsForReview(reviewed, task.id)) return;
    const latest = this.latestAutomaticReview(reviewed);
    if (latest === undefined || latest.id !== task.id) return;
    if (findings === undefined) {
      this.tasks.reviewWait(reviewed.id, "review gave no findings");
      return;
    }
    const majors = findings.filter(
      (finding) => finding.severity === "critical" || finding.severity === "major",
    );
    if (majors.length === 0 && reviewed.chainRun !== undefined && inReview) {
      this.tasks.moveChain(reviewed.id, "tasks:review-passed", (at, now) => linkPassed(at, now));
      this.schedule();
      return;
    }
    if (majors.length === 0) {
      if (review === undefined) {
        this.tasks.reviewWait(reviewed.id, "review is clean");
        return;
      }
      const projectPath = served.projects.projectPath;
      const commit = taskCommit(projectPath, reviewed.id);
      if (
        reviewed.owner.type === "project" &&
        commit !== undefined &&
        sameTaskChange(projectPath, settings, task.review.commit, commit) &&
        reviewed.head > 0 &&
        reviewed.checked === reviewed.head
      ) {
        const listed = filesOnlyPersonAccepts(
          settings,
          taskChangedFiles(projectPath, settings, reviewed.id),
        );
        if (listed.length > 0) {
          this.tasks.reviewWait(
            reviewed.id,
            `changes files only the person accepts: ${listed.slice(0, 3).join(", ")}`,
          );
          return;
        }
        try {
          acceptProjectTask(this.tasks, projectPath, reviewed.id, "server");
        } catch (error) {
          this.tasks.reviewWait(
            reviewed.id,
            `could not accept after review: ${oneLine(messageOf(error))}`,
          );
          return;
        }
        this.chats.note(reviewed.id, `Accepted after review ${task.id}.`);
        this.schedule();
        return;
      }
      this.tasks.reviewWait(reviewed.id, "review is clean");
      return;
    }
    const majorRounds = this.tasks
      .list({ owner: task.owner })
      .filter(
        (candidate) =>
          candidate.review?.of === reviewed.id &&
          candidate.reviewAutomatic === true &&
          (candidate.reviewSeries ?? 0) === (reviewed.reviewSeries ?? 0) &&
          candidate.reviewCancelled !== true &&
          candidate.findings?.some(
            (finding) => finding.severity === "critical" || finding.severity === "major",
          ) === true,
      ).length;
    if (reviewed.chainRun === undefined && review === undefined) {
      this.tasks.reviewWait(
        reviewed.id,
        `review found major problems ${majorRounds} times`,
      );
      return;
    }
    if (reviewed.chainRun === undefined && majorRounds >= returnLimit(settings, 0)) {
      this.tasks.reviewWait(
        reviewed.id,
        `review found major problems ${majorRounds} times`,
      );
      return;
    }
    const lines = majors
      .slice(0, MAX_FINDINGS_PER_REPLY)
      .map(
        (finding) =>
          `${findingField(finding.severity)} ${findingField(finding.file)}:${findingField(String(finding.line))}: ${findingField(finding.summary)} Fix: ${findingField(finding.fix)}`,
      );
    const header = `These are findings from the review of task ${reviewed.id}:`;
    const text = `${header}\n${lines.join("\n")}`;
    if (reviewed.chainRun !== undefined && inReview) {
      const reason = `review found major problems ${majorRounds} times`;
      this.tasks.moveChain(reviewed.id, "tasks:review-returned", (at, now, limit) => chainFailed(at, { text, reason }, now, limit));
    } else {
      this.tasks.reply(reviewed.id, text, { sender: { type: "server" } });
    }
    this.schedule();
  }
}
