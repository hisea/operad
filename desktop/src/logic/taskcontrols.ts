/**
 * What a person may do with an opened task (Done, Run checks again, Move to front, Close) and what the page holds
 * while it asks again, for both apps: the server's refusal in its words, the confirmation of Done past failed checks
 * or past findings, and of Close. Each app gives the signals that hold these and draws them.
 */
import { OperadApiError, type CheckResult, type Done, type OperadClient, type TaskSummary } from "../api/operad-api";
import { chainFailed } from "./chain";
import type { Cell } from "./chatsession";
import { messageOf } from "./host";
import { taskReasonText } from "./serverlines";
import { checksFailed } from "./steps";
import { confirmationFor, taskActions, type TaskAction } from "./tasks";
import { WORDS } from "./words";

/** A Done the person is asked to confirm: why, and what to send once they do. */
export interface DoneAsk {
  readonly reason: string | undefined;
  readonly body: Done;
}

export interface TaskHolds {
  /** The server's refusal of the last call, in its words. */
  readonly refusal: Cell<string | undefined>;
  readonly confirmDone: Cell<DoneAsk | undefined>;
  readonly confirmClose: Cell<boolean>;
}

export interface TaskControlsOptions {
  readonly client: OperadClient;
  readonly task: () => TaskSummary | undefined;
  readonly check: () => CheckResult | undefined;
  /** Whether the person may end a working chain now, as its detail says. */
  readonly mayAccept: () => boolean;
  readonly dependents: () => readonly TaskSummary[];
  readonly holds: TaskHolds;
  /** A call ended well: the task as it is now, and after a Done the line that says what merges next. */
  readonly done: (task: TaskSummary, merging: string | undefined) => void;
  /** Another page asks the two questions in this one's place (a row of a list opens the task's page for them). */
  readonly onOpenRisk?: (risk: "close" | "failedChecks") => void;
  /** Whether the page was left: nothing of an answer is shown then. */
  readonly gone?: () => boolean;
  /** A call is being made now. */
  readonly onCall?: () => void;
  /** Set while a call is under way, where a second press must do nothing. */
  readonly busy?: Cell<boolean>;
}

export function taskControls(options: TaskControlsOptions) {
  const { client, holds, busy, onOpenRisk } = options;
  const actionsOf = (task: TaskSummary): readonly TaskAction[] =>
    taskActions(task.state, task.step, {
      ...(task.progress === undefined ? {} : { progress: task.progress }),
      mayAccept: options.mayAccept(),
    });
  /** Done is the one filled button only where the person's word is what the task waits for. */
  const doneIsPrimary = (task: TaskSummary): boolean => !(checksFailed(task, options.check()) || chainFailed(task) || task.state === "working");
  /** Why a Done goes past failed checks: a chain's own reason, as an older check may say another. */
  const knownReason = (task: TaskSummary): string | undefined => (task.progress === undefined ? options.check()?.reason : taskReasonText(task));
  /** A question is asked of the person about Done or Close: the buttons of the call stand aside. */
  const asking = (): boolean => holds.confirmClose() || holds.confirmDone() !== undefined;

  const act = async (call: () => Promise<TaskSummary>, sent?: Done): Promise<void> => {
    if (busy?.() === true) return;
    busy?.set(true);
    options.onCall?.();
    holds.refusal.set(undefined);
    holds.confirmDone.set(undefined);
    holds.confirmClose.set(false);
    try {
      const changed = await call();
      if (options.gone?.() === true) return;
      const next = sent === undefined ? undefined : options.dependents()[0];
      options.done(changed, next === undefined ? undefined : WORDS.mergingStarts(next.title ?? next.id));
    } catch (error) {
      if (options.gone?.() === true) return;
      const message = messageOf(error);
      if (sent !== undefined && error instanceof OperadApiError) {
        const next = confirmationFor(message, sent);
        if (next !== undefined) {
          holds.confirmDone.set({ reason: message, body: next });
          return;
        }
      }
      holds.refusal.set(message);
    } finally {
      busy?.set(false);
    }
  };
  /** A press on the open task, when there is one. */
  const press = (does: (task: TaskSummary) => void) => (): void => {
    const task = options.task();
    if (task !== undefined) does(task);
  };

  return {
    actionsOf,
    doneIsPrimary,
    knownReason,
    asking,
    requestDone: press((task) => {
      if (!checksFailed(task, options.check())) return void act(() => client.doneTask(task.id, {}), {});
      if (onOpenRisk !== undefined) return onOpenRisk("failedChecks");
      holds.refusal.set(undefined);
      holds.confirmClose.set(false);
      holds.confirmDone.set({ reason: knownReason(task), body: { pastFailedChecks: true } });
    }),
    /** The person confirmed a Done the server or the checks put in question. */
    confirmDoneAnyway: press((task) => {
      const ask = holds.confirmDone();
      if (ask !== undefined) void act(() => client.doneTask(task.id, ask.body), ask.body);
    }),
    cancelDone: (): void => holds.confirmDone.set(undefined),
    requestClose: (): void => {
      if (onOpenRisk !== undefined) return onOpenRisk("close");
      holds.refusal.set(undefined);
      holds.confirmDone.set(undefined);
      holds.confirmClose.set(true);
    },
    confirmCloseNow: press((task) => void act(() => client.closeTask(task.id))),
    cancelClose: (): void => holds.confirmClose.set(false),
    runChecksAgain: press((task) => void act(() => client.runChecksAgain(task.id))),
    moveToFront: press((task) => void act(() => client.moveTaskToFront(task.id))),
  };
}
