// What a person may do with an opened task, on the phone's signals: the rules and the calls are the apps' shared ones
// (desktop/src/logic/taskcontrols.ts); here is what the phone's page reads of them.
import { computed, signal } from "nsh";
import type { CheckResult, TaskSummary } from "../../desktop/src/api/operad-api";
import { taskControls, type DoneAsk } from "../../desktop/src/logic/taskcontrols";
import type { TaskAction } from "../../desktop/src/logic/tasks";
import type { ChatSession } from "./chat";

export function phoneTaskControls(session: ChatSession) {
  const holds = { refusal: signal<string | undefined>(undefined), confirmDone: signal<DoneAsk | undefined>(undefined), confirmClose: signal(false) };
  const task = computed((): TaskSummary | undefined => session.view()?.task);
  const loaded = () => {
    const now = session.detail();
    return now.state === "loaded" ? now.value : undefined;
  };
  const check = computed((): CheckResult | undefined => loaded()?.check);
  const calls = taskControls({
    client: session.client,
    task,
    check,
    mayAccept: () => loaded()?.mayAccept === true,
    dependents: () => session.dependents(),
    holds,
    busy: signal(false),
    gone: () => session.aborted,
    done: (changed, merging) => {
      session.taskChanged(changed);
      if (merging !== undefined) session.status.set(merging);
    },
  });
  /** The actions the task offers now. */
  const actions = computed((): readonly TaskAction[] => {
    const now = task();
    return now === undefined ? [] : calls.actionsOf(now);
  });
  const doneIsPrimary = computed((): boolean => {
    const now = task();
    return now !== undefined && calls.doneIsPrimary(now);
  });
  /** A filled Done is on the page: the send button is quiet then. */
  const hasPrimary = computed((): boolean => task()?.state === "pending" && actions().includes("done") && doneIsPrimary() && !calls.asking());
  return { ...calls, ...holds, task, actions, doneIsPrimary, asking: computed(calls.asking), hasPrimary };
}

export type TaskControls = ReturnType<typeof phoneTaskControls>;
