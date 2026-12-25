/**
 * What the doctor says of one trigger: when it last ran and what it opened,
 * that it is off or waits for the person's yes, or what failed last. Read from
 * the store alone, so it answers with no server running.
 */

import { existsSync } from "node:fs";
import { messageOf } from "../platform/support.ts";
import { openStoreReadOnly } from "../store/index.ts";
import { allowed, commandHash, readConsent, triggerId } from "../tasks/trigger-consent.ts";
import { readTriggerState } from "../tasks/trigger-intake.ts";
import type { TriggerSettings } from "../tasks/trigger-settings.ts";

export interface TriggerLine {
  readonly state: "ok" | "off" | "failed";
  readonly detail: string;
}

export interface TriggerLineInput {
  readonly storePath: string;
  readonly project: string;
  readonly projectPath: string;
  readonly name: string;
  readonly trigger: TriggerSettings;
  /** Whether there is a bot in whose chat the question can be asked. */
  readonly hasBot: boolean;
  /** How long ago a stored time was, in words. */
  readonly ago: (time: number) => string;
}

const count = (value: number, one: string): string => `${value} ${one}${value === 1 ? "" : "s"}`;

export function triggerLine(input: TriggerLineInput): TriggerLine {
  const { project, name, trigger } = input;
  if (trigger.off === true) return { state: "off", detail: "off" };
  let store: ReturnType<typeof openStoreReadOnly> | undefined;
  try {
    if (existsSync(input.storePath)) store = openStoreReadOnly({ path: input.storePath });
    const consent = store === undefined ? undefined : readConsent(store, triggerId(project, name));
    const answer = consent === undefined ? "unanswered" : allowed(consent, commandHash(input.projectPath, trigger.run));
    if (answer === "no") {
      return { state: "off", detail: "you said no to its command; you are asked again when the command changes" };
    }
    if (answer === "unanswered") {
      return input.hasBot
        ? { state: "off", detail: "needs your yes: answer in the inbox" }
        : { state: "failed", detail: "needs your yes, and there is no bot to ask it in: add a bot" };
    }
    const state = store === undefined ? undefined : readTriggerState(store, project, name);
    if (state?.lastRanAt === undefined) return { state: "ok", detail: "not run yet" };
    const opened = `opened ${count(state.opened, "task")}`;
    if (state.failure !== undefined) {
      return { state: "failed", detail: `failed ${input.ago(state.lastRanAt)} ago: ${state.failure}; ${opened}` };
    }
    const parts = [`last ran ${input.ago(state.lastRanAt)} ago`, opened];
    if (state.waiting > 0) parts.push(`${state.waiting} waiting for the hourly limit`);
    if (state.refusedLines > 0) parts.push(`${count(state.refusedLines, "line")} of the last run no event`);
    return { state: "ok", detail: parts.join(", ") };
  } catch (error) {
    return { state: "off", detail: `cannot be read: ${messageOf(error)}` };
  } finally {
    store?.close();
  }
}
