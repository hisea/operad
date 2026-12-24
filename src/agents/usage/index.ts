/**
 * Subscription usage, built into the agents module. One row per provider the
 * home's agents use, from each agent's configured model and the models project
 * queues allow for them: its metered windows as share left, the reset time,
 * when the numbers were last read, whether they are stale, and the tightest
 * window. When a source cannot answer, its row keeps the last known numbers
 * marked stale and says why in one line; it is never left out.
 *
 * No model is called and no credential is stored. The login of agy, codex,
 * grok and claude stays their own: a Claude reading asks the Agent SDK's usage
 * control request without reading a credential or `~/.claude` file, and a Grok
 * reading runs `grok usage --json` without reading `~/.grok/auth.json`. The
 * OpenCode Go key is read from pi's file for the request and is never stored,
 * logged or put in an error.
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { systemClock, type Clock } from "../../platform/index.ts";
import { messageOf } from "../../platform/support.ts";
import type { AgentsSettings } from "../settings.ts";
import { defaultAgentNames } from "../settings.ts";
import {
  leftPercentOf,
  type CommandRunner,
  type Snapshot,
  type Source,
  type SourceEnv,
  type SubscriptionUsage,
  type SubscriptionUsageWindow,
} from "./model.ts";
import { platformCommandRunner } from "./runner.ts";
import { agy } from "./sources/agy.ts";
import { claude } from "./sources/claude.ts";
import { codex } from "./sources/codex.ts";
import { grok } from "./sources/grok.ts";
import { opencodeGo } from "./sources/opencode-go.ts";

export * from "./model.ts";
export { platformCommandRunner } from "./runner.ts";
export { parseAgyUsage } from "./sources/agy.ts";
export { createClaudeSource, parseClaudeUsage } from "./sources/claude.ts";
export {
  ClaudeAskError,
  CLAUDE_SDK_INTEGRITY,
  CLAUDE_SDK_PACKAGE,
  CLAUDE_SDK_VERSION,
  CLAUDE_SESSION_MARKER,
  askClaudeUsage,
  checkoutClaudeSdkEntry,
  claudeSdkEntry,
  createClaudeAsk,
  ensureClaudeSdk,
  homeClaudeSdkDir,
  importClaudeSdk,
  installedClaudeSdkEntry,
  loadClaudeSdk,
  readClaudeSdkFailure,
  spawnClaudeInJob,
  startClaudeSession,
  stopClaudeSession,
  type ClaudeAskFailure,
  type ClaudeQuery,
  type ClaudeSession,
  type ClaudeSdkModule,
  type ClaudeSdkQuery,
  type ClaudeSpawned,
  type ClaudeSpawnEnvironment,
  type ClaudeStart,
  type ClaudeUsageAsk,
} from "./sources/claude-sdk.ts";
export { parseCodexRateLimits } from "./sources/codex.ts";
export { parseGrokUsage } from "./sources/grok.ts";
export { opencodeGoKey, parseOpencodeGoUsage } from "./sources/opencode-go.ts";

export const SOURCES: readonly Source[] = [agy, codex, grok, opencodeGo, claude];

const OPENCODE_GO_URL = "https://opencode.ai/zen/go/v1/usage";

/** The model's provider word before `/`, when the model names one. */
function modelProvider(model: string | undefined): string | undefined {
  if (model === undefined) return undefined;
  const slash = model.indexOf("/");
  return slash > 0 ? model.slice(0, slash) : undefined;
}

const AGENT_PROVIDERS: Readonly<Record<string, string>> = {
  claude: "claude",
  codex: "codex",
  grok: "grok",
  agy: "agy",
  pi: "opencode-go",
  radian: "opencode-go",
};

const MODEL_PROVIDERS: Readonly<Record<string, string>> = {
  claude: "claude",
  anthropic: "claude",
  codex: "codex",
  "openai-codex": "codex",
  grok: "grok",
  xai: "grok",
  agy: "agy",
  antigravity: "agy",
  "opencode-go": "opencode-go",
};

/**
 * The usage provider an agent uses. A direct agent (`claude`, `codex`, `grok`,
 * `agy`) names its provider; an agent that runs another provider's models
 * (`pi`, `radian`) takes the provider from its configured model, or OpenCode Go
 * when the model names none of the known subscriptions. An unknown agent keeps
 * its own name, so a missing source is reported instead of omitted.
 */
export function providerOfAgent(agent: string, model?: string): string {
  const direct = AGENT_PROVIDERS[agent];
  if (direct === undefined) {
    const prefix = modelProvider(model);
    return (prefix === undefined ? undefined : MODEL_PROVIDERS[prefix]) ?? agent;
  }
  if (agent === "pi" || agent === "radian") {
    const prefix = modelProvider(model);
    const mapped = prefix === undefined ? undefined : MODEL_PROVIDERS[prefix];
    if (mapped !== undefined) return mapped;
  }
  return direct;
}

/** The source of one provider id, if the module has one. */
export function sourceForProvider(
  provider: string,
  sources: readonly Source[] = SOURCES,
): Source | undefined {
  return sources.find((source) => source.id === provider);
}

/** One agent entry of a project queue: the agent and the models its queue allows it. */
export interface UsageQueueAgent {
  readonly agent: string;
  readonly models?: readonly string[] | undefined;
}

/** A project queue's agents, for the models that add subscriptions to the home's agents. */
export interface UsageQueue {
  readonly agents: readonly (string | UsageQueueAgent)[];
}

/** A served project whose queues are read at the moment of a usage reading. */
export interface UsageProject {
  settings(): { readonly queues: Readonly<Record<string, UsageQueue>> };
}

/** A project's queues, or the queues of several projects, as one list. */
export type UsageQueues = readonly UsageQueue[] | Readonly<Record<string, UsageQueue>>;

function queuesOf(source: UsageQueues | undefined): readonly UsageQueue[] {
  if (source === undefined) return [];
  return Array.isArray(source) ? source : Object.values(source);
}

function allQueues(request: {
  readonly queues?: UsageQueues | undefined;
  readonly projects?: readonly UsageProject[] | undefined;
}): readonly UsageQueue[] {
  const collected = [...queuesOf(request.queues)];
  for (const project of request.projects ?? []) collected.push(...Object.values(project.settings().queues));
  return collected;
}

function addProvider(providers: string[], provider: string): void {
  if (!providers.includes(provider)) providers.push(provider);
}

/**
 * The usage providers one agent uses: the provider of its configured model,
 * then the providers of the models project queues allow for it, in the order
 * they first appear.
 */
export function providersOfAgent(
  agent: string,
  model?: string,
  queues: UsageQueues = [],
): readonly string[] {
  const providers: string[] = [];
  addProvider(providers, providerOfAgent(agent, model));
  for (const queue of queuesOf(queues)) {
    for (const entry of queue.agents) {
      if (typeof entry === "string" || entry.agent !== agent) continue;
      for (const allowed of entry.models ?? []) addProvider(providers, providerOfAgent(agent, allowed));
    }
  }
  return providers;
}

export interface UsageEnvOptions {
  readonly home?: string | undefined;
  readonly agyCommand?: string | undefined;
  readonly codexCommand?: string | undefined;
  readonly grokCommand?: string | undefined;
  readonly claudeCommand?: string | undefined;
  readonly piAuthFile?: string | undefined;
  readonly opencodeGoUrl?: string | undefined;
  readonly fetch?: typeof fetch | undefined;
  readonly runner?: CommandRunner | undefined;
  readonly clock?: Clock | undefined;
  readonly timeoutMs?: number | undefined;
}

function expandHome(path: string): string {
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

/** The machine's usage environment, with the defaults filled and tests able to replace each part. */
export function usageEnv(options: UsageEnvOptions = {}): SourceEnv {
  return {
    agyCommand: options.agyCommand ?? "agy",
    codexCommand: options.codexCommand ?? "codex",
    grokCommand: options.grokCommand ?? "grok",
    claudeCommand: options.claudeCommand ?? "claude",
    claudeSdkHome: options.home,
    piAuthFile: expandHome(options.piAuthFile ?? "~/.pi/agent/auth.json"),
    opencodeGoUrl: options.opencodeGoUrl ?? OPENCODE_GO_URL,
    fetch: options.fetch ?? fetch,
    runner: options.runner ?? platformCommandRunner,
    clock: options.clock ?? systemClock,
    timeoutMs: options.timeoutMs ?? 20_000,
  };
}

interface CachedReading {
  readonly snapshot: Snapshot;
  readonly checkedAt: number;
}

/** What the last reading of a provider said, failed or not, and when it ended. */
interface EndedReading {
  readonly row: SubscriptionUsage;
  readonly endedAt: number;
}

interface UsageCache {
  readonly lastKnown: Map<string, CachedReading>;
  readonly latest: Map<string, EndedReading>;
  readonly inFlight: Map<string, Promise<SubscriptionUsage>>;
  readonly listeners: Set<() => void>;
}

function emptyCache(): UsageCache {
  return { lastKnown: new Map(), latest: new Map(), inFlight: new Map(), listeners: new Set() };
}

/** For this long after a reading of a provider ends, no request starts another. */
export const USAGE_FRESH_MS = 60_000;

function windowsOf(snapshot: Snapshot): readonly SubscriptionUsageWindow[] {
  return snapshot.windows.map((window) => ({
    label: window.label,
    ...(window.group === undefined ? {} : { group: window.group }),
    leftPercent: leftPercentOf(window),
    ...(window.resetsAt === undefined ? {} : { resetsAt: window.resetsAt }),
    ...(window.limited === undefined ? {} : { limited: window.limited }),
  }));
}

function tightestOf(windows: readonly SubscriptionUsageWindow[]): SubscriptionUsageWindow | undefined {
  let tightest: SubscriptionUsageWindow | undefined;
  for (const window of windows) {
    if (tightest === undefined || window.leftPercent < tightest.leftPercent) tightest = window;
  }
  return tightest;
}

function rowOf(
  source: Source,
  snapshot: Snapshot,
  checkedAt: number,
  stale: boolean,
  error: string | undefined,
): SubscriptionUsage {
  const windows = windowsOf(snapshot);
  const tightest = tightestOf(windows);
  return {
    id: source.id,
    title: source.titleOf?.(snapshot) ?? source.title,
    ...(snapshot.plan === undefined ? {} : { plan: snapshot.plan }),
    windows,
    ...(tightest === undefined ? {} : { tightest }),
    checkedAt,
    stale,
    ...(error === undefined ? {} : { error }),
  };
}

export interface UsageReadRequest {
  /** The agents the home uses; unset uses the settings' agents or the fixed default names. */
  readonly agents?: readonly string[] | undefined;
  readonly settings?: AgentsSettings | undefined;
  readonly env?: SourceEnv | undefined;
  readonly home?: string | undefined;
  readonly sources?: readonly Source[] | undefined;
  readonly now?: (() => number) | undefined;
  /** The queues whose allowed models add rows for the home's agents, read on each call. */
  readonly queues?: UsageQueues | undefined;
  /** The served projects whose queues add rows for the home's agents, read on each call. */
  readonly projects?: readonly UsageProject[] | undefined;
  /**
   * Wait for the readings this request finds due, for an answer that cannot be brought up to date later. Without it the
   * answer is what the last readings said, at once.
   */
  readonly wait?: boolean | undefined;
}

async function readUsage(cache: UsageCache, request: UsageReadRequest): Promise<readonly SubscriptionUsage[]> {
  const settings = request.settings;
  const agents = request.agents ?? defaultAgentNames(settings);
  const env =
    request.env ??
    usageEnv({
      ...(request.home === undefined ? {} : { home: request.home }),
    });
  const sources = request.sources ?? SOURCES;
  const now = request.now ?? Date.now;

  const providers: string[] = [];
  // Today's rows first, in today's order: each agent's configured model.
  for (const agent of agents) {
    const model = settings?.agents[agent]?.model;
    addProvider(providers, providerOfAgent(agent, model));
  }
  // Then every model a project queue allows for an agent the home uses.
  const used = new Set(agents);
  for (const queue of allQueues(request)) {
    for (const entry of queue.agents) {
      if (typeof entry === "string" || !used.has(entry.agent)) continue;
      for (const model of entry.models ?? []) {
        addProvider(providers, providerOfAgent(entry.agent, model));
      }
    }
  }

  /** Reads one provider, keeps what it said and tells the watchers; a reading that runs is joined, not started again. */
  const refresh = (source: Source): Promise<SubscriptionUsage> => {
    const running = cache.inFlight.get(source.id);
    if (running !== undefined) return running;
    const at = now();
    const reading: Promise<SubscriptionUsage> = Promise.resolve()
      .then(() => source.read(env))
      .catch((error: unknown): Snapshot => ({ windows: [], error: messageOf(error) }))
      .then((snapshot) => {
        // A reading that was forgotten while it ran is kept by nobody.
        if (cache.inFlight.get(source.id) !== reading) return rowFrom(emptyCache(), source, snapshot, at);
        const row = rowFrom(cache, source, snapshot, at);
        cache.inFlight.delete(source.id);
        cache.latest.set(source.id, { row, endedAt: now() });
        for (const listener of [...cache.listeners]) listener();
        return row;
      });
    cache.inFlight.set(source.id, reading);
    return reading;
  };

  const readOne = async (provider: string): Promise<SubscriptionUsage> => {
    const source = sourceForProvider(provider, sources);
    if (source === undefined) {
      return {
        id: provider,
        title: provider,
        windows: [],
        stale: true,
        error: `no usage source for ${provider}`,
      };
    }
    const latest = cache.latest.get(provider);
    if (latest !== undefined && now() - latest.endedAt < USAGE_FRESH_MS) return latest.row;
    const reading = refresh(source);
    if (request.wait === true) return await reading;
    // Not read yet: no numbers and no time of a reading, and nothing failed.
    return latest?.row ?? { id: source.id, title: source.title, windows: [], stale: false };
  };

  return await Promise.all(providers.map(readOne));
}

/** The row of a reading that ended; a failed one keeps the last known numbers, marked stale. */
function rowFrom(cache: UsageCache, source: Source, snapshot: Snapshot, at: number): SubscriptionUsage {
  const errorText = snapshot.error?.trim();
  const error = errorText !== undefined && errorText.length > 0 ? errorText : undefined;
  if (error === undefined) {
    cache.lastKnown.set(source.id, { snapshot, checkedAt: at });
    return rowOf(source, snapshot, at, false, undefined);
  }
  const previous = cache.lastKnown.get(source.id);
  if (previous !== undefined) return rowOf(source, previous.snapshot, previous.checkedAt, true, error);
  return { id: source.id, title: source.title, windows: [], stale: true, error };
}

const sharedCache = emptyCache();

/**
 * Reads the usage of the agents' providers through the agents module. It
 * answers from each provider's last reading and, for a provider with none
 * younger than `USAGE_FRESH_MS`, starts one that runs on after the answer;
 * `watchAgentUsage` tells when it ends. The readings are kept in memory only,
 * and nothing reads a provider unless this is called. A test starts from
 * nothing with `forgetUsageReadings`.
 */
export function readAgentUsage(request: UsageReadRequest = {}): Promise<readonly SubscriptionUsage[]> {
  return readUsage(sharedCache, request);
}

/** Calls `listener` when a reading of a provider ends, until the returned function is called. */
export function watchAgentUsage(listener: () => void): () => void {
  sharedCache.listeners.add(listener);
  return () => void sharedCache.listeners.delete(listener);
}

/** Forgets the last readings of `readAgentUsage` and who watches them; a test starts from nothing. */
export function forgetUsageReadings(): void {
  sharedCache.lastKnown.clear();
  sharedCache.latest.clear();
  sharedCache.inFlight.clear();
  sharedCache.listeners.clear();
}
