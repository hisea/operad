/**
 * Runs the triggers of the served projects by the clock: the server's one tick
 * (ADR 0002 D7) starts what is due, one run of a trigger at a time. Times
 * missed while the computer slept are made up with one run.
 */

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { SecretMask } from "../chats/secret-mask.ts";
import type { Clock } from "../platform/process-group.ts";
import { messageOf } from "../platform/support.ts";
import { projectLogDirectory } from "../projects/log.ts";
import type { Store } from "../store/index.ts";
import type { Served } from "./served-projects.ts";
import { runTriggerCommand } from "./trigger-command.ts";
import { allowed, commandHash, readConsent, triggerId } from "./trigger-consent.ts";
import { parseEvents } from "./trigger-events.ts";
import { readTriggerState, takeEvents, writeTriggerState } from "./trigger-intake.ts";
import type { TriggerSettings } from "./trigger-settings.ts";

export interface TriggerRunsOptions {
  readonly store: Store;
  readonly home: string;
  readonly served: () => readonly Served[];
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly clock?: (() => number) | undefined;
  readonly timerClock?: Clock | undefined;
  readonly mask?: SecretMask | undefined;
  readonly log: (message: string) => void;
}

/** A tick comes a little early or late, so a run is due this much before its time. */
const EARLY_MS = 1000;

export class TriggerRuns {
  private readonly running = new Map<string, Promise<void>>();
  private readonly stopping = new AbortController();

  constructor(private readonly options: TriggerRunsOptions) {}

  private now(): number {
    return this.options.clock?.() ?? Date.now();
  }

  /** Starts every run that is due. */
  tick(): void {
    if (this.stopping.signal.aborted) return;
    for (const served of this.options.served()) {
      for (const [name, trigger] of Object.entries(served.projects.settings().triggers ?? {})) {
        const key = triggerId(served.id, name);
        if (this.running.has(key) || !this.mayRun(served, name, trigger) || !this.due(served.id, name, trigger)) continue;
        const run = this.run(served, name, trigger)
          .catch((error: unknown) => this.options.log(`trigger ${key} failed: ${messageOf(error)}`))
          .finally(() => this.running.delete(key));
        this.running.set(key, run);
      }
    }
  }

  async settled(): Promise<void> {
    await Promise.all(this.running.values());
  }

  async stop(): Promise<void> {
    this.stopping.abort();
    await this.settled();
  }

  /** Whether the trigger is on and the person said yes to its command as it is now. */
  private mayRun(served: Served, name: string, trigger: TriggerSettings): boolean {
    if (trigger.off === true) return false;
    const consent = readConsent(this.options.store, triggerId(served.id, name));
    return allowed(consent, commandHash(served.projects.projectPath, trigger.run)) === "yes";
  }

  private due(project: string, name: string, trigger: TriggerSettings): boolean {
    const last = readTriggerState(this.options.store, project, name).lastStartedAt;
    const now = this.now();
    // A start after now is a clock that was set back.
    return last === undefined || last > now || now - last >= trigger.everyMinutes * 60_000 - EARLY_MS;
  }

  private async run(served: Served, name: string, trigger: TriggerSettings): Promise<void> {
    const { store, home, log } = this.options;
    const key = triggerId(served.id, name);
    writeTriggerState(store, served.id, name, { ...readTriggerState(store, served.id, name), lastStartedAt: this.now() });
    const outcome = await runTriggerCommand({
      run: trigger.run,
      cwd: served.projects.projectPath,
      errorFile: join(projectLogDirectory(home, served.id), `trigger-${name}.err`),
      signal: this.stopping.signal,
      ...(this.options.env === undefined ? {} : { env: this.options.env }),
      ...(this.options.timerClock === undefined ? {} : { clock: this.options.timerClock }),
    });
    if (this.stopping.signal.aborted) return;
    // The settings may have changed while it ran: then nothing of the run counts.
    const current = served.projects.settings().triggers?.[name];
    if (current === undefined || current.run !== trigger.run) return;
    if (!this.options.served().includes(served) || !this.mayRun(served, name, current)) return;
    if (!outcome.ok) {
      const failure = this.options.mask?.text(outcome.why) ?? outcome.why;
      writeTriggerState(store, served.id, name, {
        ...readTriggerState(store, served.id, name),
        lastRanAt: this.now(),
        refusedLines: 0,
        failure,
      });
      log(`trigger ${key} failed: ${failure}`);
      return;
    }
    const { events, refused } = parseEvents(outcome.output);
    const first = refused[0];
    if (first !== undefined) {
      log(`trigger ${key}: ${refused.length} lines are no event (line ${first.line}: ${first.why})`);
    }
    const failure = takeEvents(
      { store, open: (input, also) => served.projects.openTask(input, { also }), newId: randomUUID },
      { project: served.id, name, trigger: current, events, refusedLines: refused.length, now: this.now() },
    );
    if (failure !== undefined) log(`trigger ${key}: ${failure}`);
  }
}
