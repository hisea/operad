// What a project's page needs beside the Tasks page's own logic: which tasks a list asks for, and the text the ask
// button puts into a bot's message field. Pure; both apps draw from it.
import type { TaskState } from "../api/operad-api";
import type { TasksFilter } from "./steps";

/** Active asks for the tasks that are open only. */
const ACTIVE_STATES: readonly TaskState[] = ["pending", "working", "queued"];

/** What a Tasks list asks the server for: the filter's states, of the project or the bot the list is of. */
export function tasksQuery(
  scope: { readonly project?: string; readonly bot?: string },
  filter: TasksFilter,
): { project?: string; bot?: string; state: readonly TaskState[] } {
  return {
    ...(scope.project === undefined ? {} : { project: scope.project }),
    ...(scope.bot === undefined ? {} : { bot: scope.bot }),
    state: filter === "active" ? ACTIVE_STATES : [filter],
  };
}

/** A draft with `about` before it, once: a draft that already begins with it is left as it is. */
export function withAbout(draft: string, about: string): string {
  return draft.startsWith(about) ? draft : about + draft;
}
