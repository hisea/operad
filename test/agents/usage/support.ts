/** Fakes for the subscription usage tests: a command runner, an environment and a clock. */

import { join } from "node:path";
import { manualClock, type ManualClock } from "../../support.ts";
import type {
  CommandClose,
  CommandResult,
  CommandRunner,
  SourceEnv,
  StartCommandOptions,
  StartedCommand,
} from "../../../src/agents/index.ts";

export interface FakeRunnerOptions {
  /** Commands `exists` reports missing; every other command exists. */
  readonly missing?: readonly string[];
  readonly run?: (
    argv: readonly string[],
    timeoutMs: number,
    clock: ManualClock,
  ) => Promise<CommandResult>;
  readonly start?: (
    options: StartCommandOptions,
  ) => {
    readonly writeLine?: (line: string) => void;
    readonly stop?: () => Promise<void>;
  };
}

export interface FakeRunner extends CommandRunner {
  readonly runCalls: { readonly argv: readonly string[]; readonly timeoutMs: number; readonly clock: ManualClock }[];
  readonly startCalls: { readonly argv: readonly string[]; readonly cwd: string; readonly clock: ManualClock }[];
  readonly lines: string[];
  readonly stops: number;
}

/** A command runner that calls no real program; each test gives its own answers. */
export function fakeRunner(options: FakeRunnerOptions = {}): FakeRunner {
  const missing = new Set(options.missing ?? []);
  const runCalls: FakeRunner["runCalls"] = [];
  const startCalls: FakeRunner["startCalls"] = [];
  const lines: string[] = [];
  let stops = 0;
  return {
    runCalls,
    startCalls,
    lines,
    get stops() {
      return stops;
    },
    exists: (command) => !missing.has(command),
    run: (argv, timeoutMs, clock) => {
      runCalls.push({ argv, timeoutMs, clock: clock as ManualClock });
      if (options.run !== undefined) return options.run(argv, timeoutMs, clock as ManualClock);
      return Promise.resolve({ ok: true, stdout: "" });
    },
    start: (startOptions) => {
      startCalls.push({ argv: startOptions.argv, cwd: startOptions.cwd, clock: startOptions.clock as ManualClock });
      const scripted = options.start?.(startOptions) ?? {};
      return {
        writeLine: (line) => {
          lines.push(line);
          scripted.writeLine?.(line);
        },
        stop: async () => {
          stops += 1;
          await scripted.stop?.();
        },
      };
    },
  };
}

export function testEnv(overrides: Partial<SourceEnv> = {}): SourceEnv {
  return {
    agyCommand: "agy",
    codexCommand: "codex",
    grokCommand: "grok",
    claudeCommand: "claude",
    claudeSdkHome: undefined,
    piAuthFile: join("/nonexistent", "auth.json"),
    opencodeGoUrl: "https://example.invalid/usage",
    fetch: (() => Promise.reject(new Error("no network in a test"))) as unknown as typeof fetch,
    runner: fakeRunner(),
    clock: manualClock(),
    timeoutMs: 10_000,
    ...overrides,
  };
}

/** A started command whose test controls its close and records each request line. */
export function scriptedStart(
  onLine: (line: string) => void,
  options: {
    readonly onRequest?: (message: Record<string, unknown>, close: (result: CommandClose) => void) => void;
  } = {},
): {
  readonly started: (startOptions: StartCommandOptions) => { readonly writeLine: (line: string) => void };
  readonly lines: string[];
  readonly stopped: () => number;
  readonly close: (result: CommandClose) => void;
  readonly emit: (line: string) => void;
} {
  const lines: string[] = [];
  let stopCount = 0;
  let closeOnce = (result: CommandClose): void => {
    void result;
  };
  return {
    lines,
    stopped: () => stopCount,
    close: (result) => closeOnce(result),
    emit: (line) => onLine(line),
    started: (startOptions) => {
      const closed = new Promise<void>((resolve) => {
        closeOnce = (result) => {
          resolve();
          startOptions.onClose(result);
        };
      });
      void closed;
      void options.onRequest;
      return {
        writeLine: (line) => {
          lines.push(line);
          const message = JSON.parse(line) as Record<string, unknown>;
          options.onRequest?.(message, closeOnce);
        },
      };
    },
  };
}
