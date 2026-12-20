/**
 * What one subscription's usage looks like, whatever provider it came from.
 * Every value here is JSON, so a snapshot is stored as an object's data as it is.
 */

import type { Clock } from "../../platform/index.ts";

/** One metered window of a subscription, such as the five-hour one. */
export interface UsageWindow {
  /** A short name: `5h`, `7d`, `30d`, or the provider's own words. */
  readonly label: string;
  /** What the window meters when a subscription has several, such as a model family. */
  readonly group?: string;
  /** The share of the window already spent, 0 to 100. */
  readonly usedPercent: number;
  /** When the window starts over, in milliseconds since the epoch. */
  readonly resetsAt?: number;
  /** The provider says this window is exhausted. */
  readonly limited?: boolean;
}

/** One reading of a subscription. */
export interface Snapshot {
  /** The plan's name when the provider gives one. */
  readonly plan?: string;
  readonly windows: readonly UsageWindow[];
  /** Why there are no numbers, in one line a person reads. Never holds a credential. */
  readonly error?: string;
}

/** The result of a command that ran: its output, or the reason it gave none. */
export type CommandResult =
  | { readonly ok: true; readonly stdout: string }
  | { readonly ok: false; readonly reason: string };

/** How a started command ended. */
export interface CommandClose {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  /** Why the program could not be started or read, when it could not. */
  readonly error?: string;
}

/** What one started interactive command lets its caller do. */
export interface StartedCommand {
  /** Writes one line to the command's stdin. */
  writeLine(line: string): void;
  /** Stops the command and what it started, and resolves once it is gone. */
  stop(): Promise<void>;
}

export interface StartCommandOptions {
  /** The program and its words; the program is found through the platform finder. */
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly clock: Clock;
  /** Called once for each complete line the command printed on stdout. */
  readonly onLine: (line: string) => void;
  /** Called once when the command ends, closes its output, or fails to start. */
  readonly onClose: (close: CommandClose) => void;
}

/**
 * Runs commands for the usage sources. Production uses the platform runner; a
 * test injects its own so no provider is called and no real credential is read.
 */
export interface CommandRunner {
  /** Whether a program name is on PATH, or a path names a program that can run. */
  exists(command: string): boolean;
  /** Runs `argv` to its end and gives its output; a slow one is stopped. */
  run(argv: readonly string[], timeoutMs: number, clock: Clock, cwd?: string): Promise<CommandResult>;
  /** Starts a command that speaks lines on stdin and stdout, such as `codex app-server`. */
  start(options: StartCommandOptions): StartedCommand;
}

/** What a source needs from the machine; a test replaces each part. */
export interface SourceEnv {
  /** The program names or paths of the agents' own commands. */
  readonly agyCommand: string;
  readonly codexCommand: string;
  readonly grokCommand: string;
  readonly claudeCommand: string;
  /** The operad home, where the claude Agent SDK may be installed; undefined when it has none. */
  readonly claudeSdkHome: string | undefined;
  /** pi's credentials file, where the OpenCode Go key lives. */
  readonly piAuthFile: string;
  readonly opencodeGoUrl: string;
  readonly fetch: typeof fetch;
  /** The command runner; a test injects one that calls no provider. */
  readonly runner: CommandRunner;
  /** The clock timeouts and grace waits read. */
  readonly clock: Clock;
  /** How long one reading may take, in milliseconds. */
  readonly timeoutMs: number;
}

/** What one reading says for the menu bar: one metered window as share left. */
export interface SubscriptionUsageWindow {
  /** The window's period, such as `5h`, `7d` or `30d`, or the provider's own words. */
  readonly label: string;
  /** What the window meters, such as a model family, when it names one. */
  readonly group?: string;
  /** The share left in the window, 0 to 100. An exhausted window has 0. */
  readonly leftPercent: number;
  /** When the window starts over, in milliseconds since the epoch. */
  readonly resetsAt?: number;
  /** The provider says this window is exhausted. */
  readonly limited?: boolean;
}

/**
 * One agent's subscription usage row. When the latest reading failed, the row
 * keeps the last known windows and plan, marks them stale, and says why in one
 * line; it is never left out.
 */
export interface SubscriptionUsage {
  /** The source/provider id: `claude`, `codex`, `opencode-go`, `agy` or `grok`. */
  readonly id: string;
  /** The name a person reads, including the plan when the provider gives one. */
  readonly title: string;
  /** The plan's name when the provider gives one. */
  readonly plan?: string;
  readonly windows: readonly SubscriptionUsageWindow[];
  /** The window with the least share left; undefined when there are no windows. */
  readonly tightest?: SubscriptionUsageWindow;
  /** When the numbers were last read, in milliseconds since the epoch. */
  readonly checkedAt?: number;
  /** True when the latest reading failed; any numbers kept are the last known ones. */
  readonly stale: boolean;
  /** Why the numbers could not be refreshed, in one line. Never holds a credential. */
  readonly error?: string;
}

/** One place usage is read from. */
export interface Source {
  /** The object id, stable across versions. */
  readonly id: string;
  /** The name a person reads, before anything was read. */
  readonly title: string;
  /**
   * The title for a reading, when it says more than the name: Claude's plan, for
   * one. The static `title` stands when it is absent or gives nothing.
   */
  readonly titleOf?: (snapshot: Snapshot) => string;
  /** Whether this machine has the subscription set up at all. Cheap: no network, no model. */
  available(env: SourceEnv): Promise<boolean>;
  /** Reads the usage now. Never throws: a failure is a snapshot with `error`. */
  read(env: SourceEnv): Promise<Snapshot>;
}

export function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

/** A window's label from its length in minutes: `5h`, `7d`, `30d`, else the minutes. */
export function labelOfMinutes(minutes: number): string {
  if (minutes > 0 && minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes > 0 && minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

/** Whether a snapshot says the subscription cannot be used right now. */
export function isLimited(snapshot: Snapshot): boolean {
  return snapshot.windows.some((window) => window.limited === true || window.usedPercent >= 100);
}

/** What is left of a window, 0 to 100; a window the provider calls exhausted is empty. */
export function leftPercentOf(window: UsageWindow): number {
  return window.limited === true ? 0 : Math.max(0, Math.min(100, 100 - window.usedPercent));
}
