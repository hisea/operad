/** A task record for tests of the pure decisions: no store opens it. */

import { TaskIndex, type TaskView } from "../../src/tasks/task-index.ts";
import type { Task } from "../../src/tasks/types.ts";

export type TaskFields = Partial<Omit<Task, "rules">> & { readonly rules?: Partial<Task["rules"]> };

/** Project work that was opened and has not started, with the given fields. */
export function taskRecord(fields: TaskFields = {}): Task {
  const { rules, ...rest } = fields;
  return {
    id: "t",
    title: "a task",
    owner: { type: "project", id: "p" },
    opener: { type: "chat", id: "c" },
    state: "queued",
    messages: [{ text: "do it", time: 1 }],
    head: 0,
    checked: -1,
    merged: -1,
    fails: 0,
    waived: [],
    accepted: false,
    prepareRun: 0,
    createdAt: 1,
    updatedAt: 1,
    ...rest,
    rules: { after: [], queue: "default", checks: ["test"], doneBy: "checks", openerAuthorised: false, ...rules },
  };
}

export function byId(...tasks: readonly Task[]): TaskView {
  return new TaskIndex(tasks);
}
