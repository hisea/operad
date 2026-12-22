/** Shared helpers for the process adapter tests. */

import { existsSync } from "node:fs";
import { basename, dirname } from "node:path";
import { waitForChange } from "../../src/platform/index.ts";
import { waitingEnded } from "../fixtures/waiting.ts";
import type { AgentEvent, AgentSession } from "../../src/agents/index.ts";

export {
  alive,
  checkedPid,
  cleanupTempRoots,
  endEnvCarriers,
  manualClock,
  tempRoot,
  waitForFile,
  waitForGone,
  waitForPid,
  waitUntil,
  type ManualClock,
} from "../support.ts";

/** Resolves when a fake server's release file exists. */
export async function waitForRelease(path: string | undefined): Promise<void> {
  if (path === undefined || existsSync(path)) return;
  while (!existsSync(path)) {
    if (waitingEnded(path)) process.exit(0);
    await waitForChange(dirname(path), basename(path), 100);
  }
}

/** Drains one session and returns every event and its end event. */
export async function runSession(
  session: AgentSession,
  onEvent?: (event: AgentEvent) => void | Promise<void>,
): Promise<{
  readonly events: AgentEvent[];
  readonly end: Extract<AgentEvent, { type: "end" }>;
}> {
  const events: AgentEvent[] = [];
  let end: Extract<AgentEvent, { type: "end" }> | undefined;
  for await (const event of session.events) {
    events.push(event);
    await onEvent?.(event);
    if (event.type === "end") end = event;
  }
  if (end === undefined) throw new Error("the session ended without an end event");
  return { events, end };
}

const envRestores: (() => void)[] = [];

/** Sets a variable of this process until `restoreEnv`. */
export function setEnv(name: string, value: string): void {
  const previous = process.env[name];
  process.env[name] = value;
  envRestores.push(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
}

export function restoreEnv(): void {
  while (envRestores.length > 0) envRestores.pop()?.();
}
