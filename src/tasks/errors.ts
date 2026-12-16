/** Errors the tasks module reports to its callers. */

export class TaskError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class TaskNotFoundError extends TaskError {
  readonly taskId: string;

  constructor(taskId: string) {
    super(`there is no task "${taskId}"`);
    this.taskId = taskId;
  }
}

export class TaskRuleError extends TaskError {}

export class UnknownAfterTaskError extends TaskRuleError {
  readonly taskId: string;

  constructor(taskId: string) {
    super(`a task cannot come after unknown task "${taskId}"`);
    this.taskId = taskId;
  }
}

export class TaskCycleError extends TaskRuleError {
  readonly cycle: readonly string[];

  constructor(cycle: readonly string[]) {
    super(`changing after would make a cycle: ${cycle.join(" → ")}`);
    this.cycle = [...cycle];
  }
}

export class TaskStateError extends TaskError {}

export class TaskStartRefusedError extends TaskStateError {
  readonly reason: string;
  readonly blockedBy: string;

  constructor(reason: string, blockedBy: string) {
    super(`the task cannot start: ${reason}`);
    this.reason = reason;
    this.blockedBy = blockedBy;
  }
}

export class TaskAuthorisationError extends TaskError {}

export class TaskClosedError extends TaskStateError {}

export class MergeCancelledError extends TaskStateError {}
