/** What the parts of one pi run share. */

import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { AccessProfile } from "../access/index.ts";
import type { WorkerIo as SharedWorkerIo } from "../worker/io.ts";
import type { PiLibrary } from "./pi-install.ts";
import type { WorkerInput, WorkerLine } from "./protocol.ts";

/** Where the program writes. Lines are written whole, in order. */
export type WorkerIo = SharedWorkerIo<WorkerLine>;

/** What a run gives pi's settings and resource loader; the tests inspect it. */
export interface SeenResources {
  readonly settings: {
    readonly compaction: boolean;
    readonly retry: boolean;
  };
  readonly loader: {
    readonly cwd: string;
    readonly agentDir: string;
    readonly noExtensions: boolean | undefined;
    readonly noSkills: boolean | undefined;
    readonly noPromptTemplates: boolean | undefined;
    readonly noThemes: boolean | undefined;
    readonly noContextFiles: boolean | undefined;
    readonly additionalSkillPaths: readonly string[] | undefined;
    readonly hasSkillsOverride: boolean;
    readonly extensions: readonly string[];
  };
}

export interface WorkerHooks {
  /** Replaces the loaded pi library; the tests use it for a fake runtime. */
  pi?: PiLibrary | undefined;
  /** Registers extra model providers; the tests use it for the fake model. */
  registerProviders?(runtime: ModelRuntime): void | Promise<void>;
  /** The clock for tool call times, in epoch milliseconds; the tests inject one. */
  now?: () => number;
  /** The clock for the prune decision, apart from `now` so a reading here does not move the tool call times. */
  pruneNow?: () => number;
  /** Sees the settings and loader options of one run; the tests use it. */
  observeResources?(seen: SeenResources): void;
}

/** The session pi runs its turns in. */
export type PiSession = Awaited<ReturnType<PiLibrary["createAgentSession"]>>["session"];

export type PiModel = NonNullable<ReturnType<ModelRuntime["getModel"]>>;

export interface PiRun {
  readonly input: WorkerInput;
  readonly io: WorkerIo;
  /** The SIGTERM signal. */
  readonly cancel: AbortSignal;
  readonly hooks: WorkerHooks;
  readonly secrets: readonly string[];
  /**
   * The access profile now. A chat writes its live level beside the profile;
   * reading it per call lets a change reach a reply that is already running,
   * including a lowering.
   */
  readonly profile: () => AccessProfile;
  /** The calls that were refused, by id: their end line says so. */
  readonly blocked: Set<string>;
  /** What a late answer continues; null until the session exists. */
  sessionFile: string | null;
  /** True while the silent save turn runs: its words are not the reply's. */
  quiet: boolean;
}

/** Whether the run was cancelled; a function, since it changes while the caller waits. */
export function isCancelled(run: PiRun): boolean {
  return run.cancel.aborted;
}

/** Holds a call whose wait for a person ended: the host ends this program next. */
export function untilCancelled(run: PiRun): Promise<void> {
  return new Promise<void>((resolve) => {
    if (run.cancel.aborted) resolve();
    run.cancel.addEventListener("abort", () => resolve(), { once: true });
  });
}

/** A line for the step log and for the free-text stderr. */
export function note(io: WorkerIo, text: string): void {
  io.log(text);
  io.line({ type: "log", text });
}
