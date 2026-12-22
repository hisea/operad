/**
 * What a session's event feed remembers of the tasks it was told of, one object
 * for each session and task (`connection/events.ts`), as the runner removes it.
 */

import { TOLD_OBJECT_TYPE, type ObjectRef, type Store } from "../store/index.ts";

/** What any session was told of these tasks. */
export function toldRefs(store: Store, tasks: ReadonlySet<string>): readonly ObjectRef[] {
  return [...store.versions(TOLD_OBJECT_TYPE).keys()]
    .filter((id) => tasks.has(id.slice(id.lastIndexOf("/") + 1)))
    .map((id) => ({ type: TOLD_OBJECT_TYPE, id }));
}
