/**
 * What the stored tasks need after the server started again (ADR 0002 D3), done
 * once when the tasks module opens and before anything starts: the link that ran
 * is ended and its next attempt opened, a task and its review agree again, and
 * a working task has its agent's place back. The runner starts their work again.
 */

import type { Store } from "../store/index.ts";
import {
  beginRestoredReviewLink,
  latestAutomaticReviewOf,
  restartedTaskLinks,
  reviewLinkToOpen,
  reviewRestoredWait,
} from "./links.ts";
import { isWaitingReason, WAITING_FOR_ACCEPTANCE } from "./waiting.ts";
import { saveTask, taskMap } from "./persistence.ts";
import type { Task } from "./types.ts";
import { listTasks } from "./task-record.ts";
import { oneLine } from "./one-line.ts";
import type { QueuePlaces } from "./queue-places.ts";

function isOpenReview(task: Task | undefined): boolean {
  return (
    task !== undefined &&
    task.review !== undefined &&
    (task.state === "queued" || task.state === "working") &&
    task.reviewCancelled !== true &&
    task.reviewHandled !== true
  );
}

function restoreReviewStates(store: Store, clock: () => number): void {
  const map = taskMap(store);
  const now = clock();
  const changed = new Map<string, Task>();
  for (const task of map.values()) {
    if (task.review !== undefined) continue;
    const latest = latestAutomaticReviewOf(map.values(), task.id);
    if (
      task.state === "pending" &&
      isWaitingReason(task.reason) &&
      isOpenReview(latest)
    ) {
      changed.set(task.id, beginRestoredReviewLink(task, now, latest));
      continue;
    }
    if (task.state !== "working" || task.step !== "review" || reviewLinkToOpen(task) !== undefined) continue;
    if (latest === undefined) {
      changed.set(task.id, reviewRestoredWait(task, now, "review could not be opened", latest));
      continue;
    }
    if (latest.state === "closed") {
      changed.set(task.id, reviewRestoredWait(task, now, "the review was closed", latest));
      continue;
    }
    if (latest.state === "pending") {
      const why = latest.reason === undefined ? "the review stopped" : oneLine(latest.reason);
      changed.set(task.id, reviewRestoredWait(task, now, `review failed: ${why}`, latest));
      continue;
    }
    if (latest.state === "done" && latest.reviewCancelled === true) {
      changed.set(task.id, reviewRestoredWait(task, now, WAITING_FOR_ACCEPTANCE, latest));
    }
  }
  for (const task of changed.values()) {
    saveTask(store, task, "tasks:review-restore");
  }
}

function reconcileWorkingAgents(store: Store, places: QueuePlaces): void {
  for (const task of listTasks(store, { state: "working" })) {
    if (task.agent === undefined || task.step === "merge" || task.step === "review") continue;
    places.restore(task.id, task.agent);
  }
}

/** Puts the stored tasks right after a restart, in this order. */
export function restoreTasks(store: Store, clock: () => number, places: QueuePlaces): void {
  for (const task of restartedTaskLinks(taskMap(store), clock)) {
    saveTask(store, task, "tasks:link-restart");
  }
  restoreReviewStates(store, clock);
  reconcileWorkingAgents(store, places);
}
