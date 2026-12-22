/**
 * What a session's event feed remembers of each task it was told of, one object
 * a session (`connection/events.ts`). The runner takes a removed task out of it.
 */

import { isRecord } from "../platform/support.ts";
import type { JsonValue, Store } from "../store/index.ts";

export const TOLD_OBJECT_TYPE = "mcp-told";

/** Takes these tasks out of what every session was told. */
export function forgetTold(store: Store, tasks: ReadonlySet<string>): void {
  let cursor: string | undefined;
  do {
    const page = store.list(TOLD_OBJECT_TYPE, { ...(cursor === undefined ? {} : { cursor }), limit: 1000 });
    for (const { id, data } of page.objects) {
      const told = data["tasks"];
      if (!isRecord(told) || !Object.keys(told).some((task) => tasks.has(task))) continue;
      const kept: { [task: string]: JsonValue } = {};
      for (const [task, value] of Object.entries(told)) if (!tasks.has(task)) kept[task] = value as JsonValue;
      store.put(TOLD_OBJECT_TYPE, id, { ...data, tasks: kept }, "tasks:expired");
    }
    cursor = page.next;
  } while (cursor !== undefined);
}
