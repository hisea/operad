/**
 * Codex (a ChatGPT subscription): `codex app-server` answers
 * `account/rateLimits/read` with the two windows and the plan. The login stays
 * Codex's own; no token is read here.
 */

import { isRecord } from "../../../platform/support.ts";
import {
  clampPercent,
  labelOfMinutes,
  type Snapshot,
  type Source,
  type SourceEnv,
  type StartedCommand,
  type UsageWindow,
} from "../model.ts";

function windowOf(value: unknown, limited: boolean): UsageWindow | undefined {
  if (!isRecord(value)) return undefined;
  const { usedPercent, windowDurationMins, resetsAt } = value;
  if (typeof usedPercent !== "number") return undefined;
  return {
    label: typeof windowDurationMins === "number" ? labelOfMinutes(windowDurationMins) : "window",
    usedPercent: clampPercent(usedPercent),
    // The app-server gives seconds.
    ...(typeof resetsAt === "number" ? { resetsAt: resetsAt * 1000 } : {}),
    ...(limited && usedPercent >= 100 ? { limited: true } : {}),
  };
}

/** The snapshot in an `account/rateLimits/read` result. */
export function parseCodexRateLimits(result: unknown): Snapshot {
  const limits = isRecord(result) && isRecord(result.rateLimits) ? result.rateLimits : undefined;
  if (limits === undefined) return { windows: [], error: "codex gave no rate limits" };
  const reached = limits.rateLimitReachedType !== null && limits.rateLimitReachedType !== undefined;
  const windows = [windowOf(limits.primary, reached), windowOf(limits.secondary, reached)].filter(
    (window): window is UsageWindow => window !== undefined,
  );
  return {
    ...(typeof limits.planType === "string" ? { plan: limits.planType } : {}),
    windows,
    ...(windows.length === 0 ? { error: "codex gave no rate limit windows" } : {}),
  };
}

/** Asks one request of a fresh `codex app-server` and stops it. */
async function askAppServer(command: string, timeoutMs: number, env: SourceEnv): Promise<Snapshot> {
  return await new Promise<Snapshot>((resolve) => {
    let done = false;
    let timer: unknown;
    let started: StartedCommand | undefined;

    /** Stops what this reading started and resolves once it is gone. */
    const finish = (snapshot: Snapshot): void => {
      if (done) return;
      done = true;
      if (timer !== undefined) env.clock.clearTimeout(timer);
      const commandStarted = started;
      const stopped = commandStarted === undefined ? Promise.resolve() : commandStarted.stop();
      void stopped.then(
        () => resolve(snapshot),
        () => resolve(snapshot),
      );
    };

    const send = (message: unknown): void => {
      if (done || started === undefined) return;
      started.writeLine(JSON.stringify(message));
    };

    const handle = (message: unknown): void => {
      if (!isRecord(message)) return;
      if (message.id === 1) {
        if (isRecord(message.error)) {
          finish({ windows: [], error: "codex app-server refused to start a session" });
          return;
        }
        send({ method: "initialized" });
        send({ id: 2, method: "account/rateLimits/read" });
        return;
      }
      if (message.id !== 2) return;
      if (isRecord(message.error)) {
        const text = typeof message.error.message === "string" ? message.error.message.slice(0, 200) : "unknown error";
        finish({ windows: [], error: `codex: ${text}` });
        return;
      }
      finish(parseCodexRateLimits(message.result));
    };

    const consume = (line: string): void => {
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        // The app-server may print a warning; only JSON lines matter.
        return;
      }
      handle(message);
    };

    started = env.runner.start({
      argv: [command, "app-server"],
      cwd: process.cwd(),
      clock: env.clock,
      onLine: consume,
      onClose: (close) => {
        if (close.error !== undefined) {
          finish({ windows: [], error: "codex app-server could not be started" });
          return;
        }
        finish({ windows: [], error: "codex app-server ended without an answer" });
      },
    });
    timer = env.clock.setTimeout(() => finish({ windows: [], error: "codex app-server took too long" }), timeoutMs);
    send({
      id: 1,
      method: "initialize",
      params: { clientInfo: { name: "operad-usage", title: "operad usage", version: "0" } },
    });
  });
}

export const codex: Source = {
  id: "codex",
  title: "Codex",
  available: (env) => Promise.resolve(env.runner.exists(env.codexCommand)),
  read: async (env) => {
    if (!env.runner.exists(env.codexCommand)) return { windows: [], error: "codex command is missing" };
    return await askAppServer(env.codexCommand, env.timeoutMs, env);
  },
};
