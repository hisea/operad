/**
 * A project's settings as a person or a chat reads them: what is in force, the
 * chain every kind expands to, the generated default chain when the project has
 * no kinds, and each queue's agents, models and places. Pure: it reads only the
 * validated settings, never a file of the home (agents, worker nodes, tokens).
 */

import { KEEP_RUNS_DAYS } from "./retention.ts";
import { expandChain, generatedDefaultChain, type ChainLink } from "./chain.ts";
import {
  PROJECT_SETTINGS_FILE,
  queueAgentEntries,
  type CheckCommand,
  type ProjectKind,
  type ProjectSettings,
} from "./project-settings.ts";
import type { TriggerSettings } from "./trigger-settings.ts";

/** One link of a chain as it is shown. */
export interface ChainLinkView {
  readonly kind: string;
  readonly doer: "agent" | "exec" | "person";
  readonly queue?: string;
  readonly brief?: string;
  readonly commands?: readonly CheckCommand[];
  readonly changes: boolean;
  readonly reviews: boolean;
  readonly commit?: "server";
}

/** One kind and the chain it starts. */
export interface KindView {
  readonly kind: string;
  readonly doer: "agent" | "exec" | "person";
  readonly then?: string;
  readonly chain: readonly ChainLinkView[];
}

/** One queue: its agents with their models, its places and the worker node it names. */
export interface QueueView {
  readonly queue: string;
  readonly agents: readonly { readonly agent: string; readonly models?: readonly string[] }[];
  readonly places: number;
  readonly worker_node?: string;
}

/** What `read_project_settings` returns, without the project's own id and path. */
export interface SettingsView {
  readonly file: string;
  readonly name?: string;
  readonly main_branch: string;
  readonly default_queue: string;
  readonly checks_queue?: string;
  readonly checks: readonly CheckCommand[];
  readonly merged_check: { readonly commands: readonly CheckCommand[]; readonly batch: number };
  readonly prepare: readonly string[];
  readonly review?: { readonly queue: string; readonly rounds: number };
  readonly done_by: string;
  readonly opener_may_accept: boolean;
  readonly accept_by_person: readonly string[];
  readonly access?: Readonly<Record<string, readonly string[]>>;
  readonly command_timeout_secs: number;
  readonly stall_secs?: number;
  readonly keep_runs_days: number;
  readonly check: Readonly<Record<string, number>>;
  readonly default_kind?: string;
  readonly kinds: readonly KindView[];
  /** The chain a task with no kind runs: the default kind's, or the generated default. */
  readonly default_chain: readonly ChainLinkView[];
  /** Present when the project has no kinds: where each part of the generated chain came from. */
  readonly generated_default_chain?: {
    readonly links: readonly ChainLinkView[];
    readonly sources: readonly { readonly part: string; readonly from: string }[];
  };
  readonly triggers?: readonly (TriggerSettings & { readonly trigger: string })[];
  readonly queues: readonly QueueView[];
}

function linkView(link: ChainLink): ChainLinkView {
  return {
    kind: link.kind,
    doer: link.doer,
    ...(link.queue === undefined ? {} : { queue: link.queue }),
    ...(link.brief === undefined ? {} : { brief: link.brief }),
    ...(link.commands === undefined ? {} : { commands: link.commands }),
    changes: link.changes,
    reviews: link.reviews,
    ...(link.commit === undefined ? {} : { commit: link.commit }),
  };
}

function kindView(settings: ProjectSettings, name: string, kind: ProjectKind): KindView {
  return {
    kind: name,
    doer: kind.doer,
    ...(kind.then === undefined ? {} : { then: kind.then }),
    chain: expandChain(settings, name).map(linkView),
  };
}

/** The settings in force, as the read tool returns them. */
export function projectSettingsView(settings: ProjectSettings): SettingsView {
  const kinds = settings.kinds;
  const generated = kinds === undefined ? generatedDefaultChain(settings) : undefined;
  const access = settings.access;
  const accessView: Record<string, readonly string[]> = {};
  for (const [key, list] of Object.entries(access ?? {})) {
    if (Array.isArray(list)) accessView[key] = list;
  }
  return {
    file: PROJECT_SETTINGS_FILE,
    ...(settings.name === undefined ? {} : { name: settings.name }),
    main_branch: settings.mainBranch ?? "main",
    default_queue: settings.defaultQueue,
    ...(settings.checksQueue === undefined ? {} : { checks_queue: settings.checksQueue }),
    checks: settings.checks ?? [],
    merged_check: settings.mergedCheck ?? { commands: [], batch: 1 },
    prepare: settings.prepare ?? [],
    ...(settings.review === undefined
      ? {}
      : {
          review: { queue: settings.review.queue, rounds: settings.review.rounds },
        }),
    done_by: settings.doneBy ?? "accept",
    opener_may_accept: settings.openerMayAccept === true,
    accept_by_person: settings.acceptByPerson ?? [],
    ...(access === undefined ? {} : { access: accessView }),
    command_timeout_secs: settings.commandTimeoutSecs ?? 0,
    ...(settings.stallSecs === undefined ? {} : { stall_secs: settings.stallSecs }),
    keep_runs_days: settings.keepRunsDays ?? KEEP_RUNS_DAYS.default,
    check: {
      ...(settings.check === undefined ? {} : checkNumbers(settings.check)),
    },
    ...(settings.defaultKind === undefined ? {} : { default_kind: settings.defaultKind }),
    kinds:
      kinds === undefined
        ? []
        : Object.entries(kinds).map(([name, kind]) => kindView(settings, name, kind)),
    default_chain: (generated?.links ?? expandChain(settings)).map(linkView),
    ...(generated === undefined
      ? {}
      : {
          generated_default_chain: {
            links: generated.links.map(linkView),
            sources: generated.sources,
          },
        }),
    ...(settings.triggers === undefined
      ? {}
      : { triggers: Object.entries(settings.triggers).map(([trigger, config]) => ({ trigger, ...config })) }),
    queues: Object.entries(settings.queues).map(([queue, config]) => ({
      queue,
      agents: queueAgentEntries(config).map((entry) => ({
        agent: entry.agent,
        ...(entry.models === undefined ? {} : { models: entry.models }),
      })),
      places: config.places,
      ...(config.workerNode === undefined ? {} : { worker_node: config.workerNode }),
    })),
  };
}

function checkNumbers(check: object): Record<string, number> {
  const numbers: Record<string, number> = {};
  for (const [key, value] of Object.entries(check)) {
    if (typeof value === "number") numbers[key] = value;
  }
  return numbers;
}
