/** The inbox item of a tailnet node that waits for a person to log in. */

import type { Store } from "../../store/index.ts";
import { NODE_ID, NODE_TYPE, nodeDataOf } from "./status.ts";

/** The login link waiting in the inbox. */
export interface TailnetLoginItem {
  readonly prompt: string;
  readonly url: string;
  readonly checkedAt: number;
}

/** The login link when the node waits for a login, or undefined when it does not. */
export function tailnetLoginItem(store: Store): TailnetLoginItem | undefined {
  const stored = store.get(NODE_TYPE, NODE_ID);
  if (stored === undefined) return undefined;
  const data = nodeDataOf(stored.data);
  if (data.state !== "needs login" || data.authUrl === undefined) return undefined;
  return {
    prompt: `Open this link to log in to Tailscale: ${data.authUrl}`,
    url: data.authUrl,
    checkedAt: data.checkedAt ?? stored.time,
  };
}
