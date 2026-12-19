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
export * from "./render.ts";
export { platformCommandRunner } from "./runner.ts";
export { parseAgyUsage } from "./sources/agy.ts";
export { createClaudeSource, parseClaudeUsage } from "./sources/claude.ts";
export {
  ClaudeAskError,
  CLAUDE_SDK_PACKAGE,
  CLAUDE_SESSION_MARKER,
  askClaudeUsage,
  claudeSdkEntry,
  createClaudeAsk,
  spawnClaudeInJob,
  startClaudeSession,
  stopClaudeSession,
  type ClaudeAskFailure,
  type ClaudeQuery,
  type ClaudeSession,
  type ClaudeSpawned,
  type ClaudeSpawnEnvironment,
  type ClaudeStart,
  type ClaudeUsageAsk,
} from "./sources/claude-sdk.ts";
export { parseCodexRateLimits } from "./sources/codex.ts";
export { parseGrokUsage } from "./sources/grok.ts";
export { opencodeGoKey, parseOpencodeGoUsage } from "./sources/opencode-go.ts";

export const USAGE_PROVIDERS: readonly string[] = ["claude", "codex", "opencode-go", "agy", "grok"];

export const SOURCES: readonly Source[] = [agy, codex, grok, opencodeGo, claude];

/** What `/usage` used to say when this machine has no subscription at all. */
export const NO_SUBSCRIPTION = "No model subscription is set up on this machine.";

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

/** The source an agent uses, if the module has one. */
export function sourceForAgent(
  agent: string,
  model?: string,
  sources: readonly Source[] = SOURCES,
): Source | undefined {
  return sourceForProvider(providerOfAgent(agent, model), sources);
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

function textSetting(settings: Readonly<Record<string, unknown>>, name: string, fallback: string): string {
  const value = settings[name];
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

/** The machine as older settings describe it, with the home whose claude install may hold the SDK. */
export function envOf(settings: Readonly<Record<string, unknown>> = {}, home?: string): SourceEnv {
  return usageEnv({
    ...(home === undefined ? {} : { home }),
    agyCommand: textSetting(settings, "agyCommand", "agy"),
    codexCommand: textSetting(settings, "codexCommand", "codex"),
    grokCommand: textSetting(settings, "grokCommand", "grok"),
    claudeCommand: textSetting(settings, "claudeCommand", "claude"),
    piAuthFile: textSetting(settings, "piAuthFile", "~/.pi/agent/auth.json"),
  });
}

interface CachedReading {
  readonly snapshot: Snapshot;
  readonly checkedAt: number;
}

interface UsageCache {
  readonly lastKnown: Map<string, CachedReading>;
  readonly inFlight: Map<string, Promise<Snapshot>>;
}

function emptyCache(): UsageCache {
  return { lastKnown: new Map(), inFlight: new Map() };
}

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
}

export interface UsageReaderOptions {
  readonly env?: SourceEnv | undefined;
  readonly sources?: readonly Source[] | undefined;
  readonly now?: (() => number) | undefined;
}

/** Reads the providers of a set of agents, keeping the last known reading for stale rows. */
export interface UsageReader {
  read(request?: UsageReadRequest): Promise<readonly SubscriptionUsage[]>;
  /** Forgets what this reader kept; the next failure has no last known numbers. */
  forget(): void;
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
    const at = now();
    let snapshot: Snapshot;
    try {
      const running = cache.inFlight.get(provider);
      if (running !== undefined) {
        snapshot = await running;
      } else {
        const started = source.read(env);
        cache.inFlight.set(provider, started);
        try {
          snapshot = await started;
        } finally {
          cache.inFlight.delete(provider);
        }
      }
    } catch (error) {
      snapshot = { windows: [], error: messageOf(error) };
    }
    const errorText = snapshot.error?.trim();
    const error = errorText !== undefined && errorText.length > 0 ? errorText : undefined;
    if (error !== undefined) {
      const previous = cache.lastKnown.get(provider);
      if (previous !== undefined) {
        return rowOf(source, previous.snapshot, previous.checkedAt, true, error);
      }
      return {
        id: source.id,
        title: source.title,
        windows: [],
        stale: true,
        error,
      };
    }
    cache.lastKnown.set(provider, { snapshot, checkedAt: at });
    return rowOf(source, snapshot, at, false, undefined);
  };

  return await Promise.all(providers.map(readOne));
}

const sharedCache = emptyCache();

/**
 * Reads the usage of the agents' providers through the agents module. The
 * module keeps each provider's last known reading for the next call, so a
 * later failure keeps those numbers marked stale. A test starts from nothing
 * with `forgetUsageReadings`.
 */
export function readAgentUsage(request: UsageReadRequest = {}): Promise<readonly SubscriptionUsage[]> {
  return readUsage(sharedCache, request);
}

/** Forgets the last known readings of `readAgentUsage`; a test starts from nothing. */
export function forgetUsageReadings(): void {
  sharedCache.lastKnown.clear();
  sharedCache.inFlight.clear();
}

/**
 * A usage reader of its own, so one caller (or one test) has its own last
 * known readings and a failed refresh keeps them marked stale.
 */
export function createUsageReader(options: UsageReaderOptions = {}): UsageReader {
  const cache = emptyCache();
  return {
    read: (request = {}) =>
      readUsage(cache, {
        ...request,
        ...(request.env === undefined && options.env !== undefined ? { env: options.env } : {}),
        ...(request.sources === undefined && options.sources !== undefined ? { sources: options.sources } : {}),
        ...(request.now === undefined && options.now !== undefined ? { now: options.now } : {}),
      }),
    forget: () => {
      cache.lastKnown.clear();
      cache.inFlight.clear();
    },
  };
}

/** The old name for forgetting this process's cached readings. */
export const forgetReadings = forgetUsageReadings;
