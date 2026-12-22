// What a person may do with an opened task (Done, Run checks again, Move to
// front, Close), with what the page must remember while it asks again: the
// refusal of the server in its words, the confirmation of Done past failed
// checks or past findings, and of Close. The rules are the logic's, as on the
// desktop (desktop/src/logic/tasks.ts and steps.ts).
import { computed, signal } from "nsh";
import { OperadApiError, type CheckResult, type Done, type TaskSummary } from "../../desktop/src/api/operad-api";
import { chainFailed } from "../../desktop/src/logic/chain";
import { messageOf } from "../../desktop/src/logic/host";
import { checksFailed } from "../../desktop/src/logic/steps";
import { taskReasonText } from "../../desktop/src/logic/serverlines";
import { confirmationFor, taskActions, type TaskAction } from "../../desktop/src/logic/tasks";
import { WORDS } from "../../desktop/src/logic/words";
import type { ChatSession } from "./chat";

/** A Done the person is asked to confirm: why, and what to send once they do. */
export interface DoneAsk {
  readonly reason: string | undefined;
  readonly body: Done;
}

export class TaskControls {
  /** The server's refusal of the last call, in its words. */
  readonly refusal = signal<string | undefined>(undefined);
  readonly confirmDone = signal<DoneAsk | undefined>(undefined);
  readonly confirmClose = signal(false);
  /** A call is under way: a second press does nothing. */
  readonly busy = signal(false);

  readonly task: () => TaskSummary | undefined;
  private readonly check: () => CheckResult | undefined;
  /** The actions the task offers now. */
  readonly actions: () => readonly TaskAction[];
  /** Done is the one filled button of the page only where the person's word is what the task waits for. */
  readonly doneIsPrimary: () => boolean;
  /** A question is asked of the person about Done or Close: the buttons of the call stand aside. */
  readonly asking: () => boolean;
  /** A filled Done is on the page: the send button is quiet then. */
  readonly hasPrimary: () => boolean;

  constructor(private readonly session: ChatSession) {
    this.task = computed((): TaskSummary | undefined => session.view()?.task);
    this.check = computed((): CheckResult | undefined => {
      const loaded = session.detail();
      return loaded.state === "loaded" ? loaded.value.check : undefined;
    });
    this.actions = computed((): readonly TaskAction[] => {
      const task = this.task();
      if (task === undefined) return [];
      const loaded = session.detail();
      return taskActions(task.state, task.step, {
        ...(task.progress === undefined ? {} : { progress: task.progress }),
        mayAccept: loaded.state === "loaded" && loaded.value.mayAccept === true,
      });
    });
    this.doneIsPrimary = computed((): boolean => {
      const task = this.task();
      if (task === undefined) return false;
      return !(checksFailed(task, this.check()) || chainFailed(task) || task.state === "working");
    });
    this.asking = computed((): boolean => this.confirmClose() || this.confirmDone() !== undefined);
    this.hasPrimary = computed((): boolean => this.task()?.state === "pending" && this.actions().includes("done") && this.doneIsPrimary() && !this.asking());
  }

  /** Why a Done goes past failed checks: a chain's own reason, as an older check may say another. */
  private knownReason(task: TaskSummary): string | undefined {
    return task.progress === undefined ? this.check()?.reason : taskReasonText(task);
  }

  private async act(call: () => Promise<TaskSummary>, sent?: Done): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.refusal.set(undefined);
    this.confirmDone.set(undefined);
    this.confirmClose.set(false);
    try {
      const changed = await call();
      if (this.session.aborted) return;
      this.session.taskChanged(changed);
      if (sent !== undefined) {
        const next = this.session.dependents()[0];
        if (next !== undefined) this.session.status.set(WORDS.mergingStarts(next.title ?? next.id));
      }
    } catch (error) {
      if (this.session.aborted) return;
      const message = messageOf(error);
      if (sent !== undefined && error instanceof OperadApiError) {
        const next = confirmationFor(message, sent);
        if (next !== undefined) {
          this.confirmDone.set({ reason: message, body: next });
          return;
        }
      }
      this.refusal.set(message);
    } finally {
      this.busy.set(false);
    }
  }

  requestDone(): void {
    const task = this.task();
    if (task === undefined) return;
    if (checksFailed(task, this.check())) {
      this.refusal.set(undefined);
      this.confirmClose.set(false);
      this.confirmDone.set({ reason: this.knownReason(task), body: { pastFailedChecks: true } });
      return;
    }
    void this.act(() => this.session.client.doneTask(task.id, {}), {});
  }

  /** The person confirmed a Done the server or the checks put in question. */
  confirmDoneAnyway(): void {
    const task = this.task();
    const ask = this.confirmDone();
    if (task === undefined || ask === undefined) return;
    void this.act(() => this.session.client.doneTask(task.id, ask.body), ask.body);
  }

  cancelDone(): void {
    this.confirmDone.set(undefined);
  }

  runChecksAgain(): void {
    const task = this.task();
    if (task !== undefined) void this.act(() => this.session.client.runChecksAgain(task.id));
  }

  moveToFront(): void {
    const task = this.task();
    if (task !== undefined) void this.act(() => this.session.client.moveTaskToFront(task.id));
  }

  requestClose(): void {
    this.refusal.set(undefined);
    this.confirmDone.set(undefined);
    this.confirmClose.set(true);
  }

  confirmCloseNow(): void {
    const task = this.task();
    if (task !== undefined) void this.act(() => this.session.client.closeTask(task.id));
  }

  cancelClose(): void {
    this.confirmClose.set(false);
  }
}
