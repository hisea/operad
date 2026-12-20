// The result of each pending task's latest check, read once for each version of the task: a Tasks row and an Inbox row
// draw their state icon from it.
import { signal, type Signal } from "nsh";
import type { CheckResult, TaskSummary } from "../../desktop/src/api/operad-api";
import type { Connection } from "./connection";

export class Checks {
  private readonly results = new Map<string, Signal<CheckResult | undefined>>();

  constructor(private readonly connection: Connection) {}

  /** The result of a task's latest check as a signal; reads it when the task is pending and it is not known. */
  of(task: TaskSummary): () => CheckResult | undefined {
    const key = `${task.id}:${task.updatedAt}`;
    let held = this.results.get(key);
    if (held === undefined) {
      held = signal<CheckResult | undefined>(undefined);
      this.results.set(key, held);
      const client = this.connection.client();
      if (task.state === "pending" && client !== undefined) {
        const result = held;
        void client.readTask(task.id).then(
          (detail) => {
            // An answer of a server before is shown nowhere.
            if (this.connection.client() === client) result.set(detail.check);
          },
          () => undefined,
        );
      }
    }
    return held;
  }
}

