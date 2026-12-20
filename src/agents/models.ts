/**
 * The models each agent says it has, asked of the agent's own program in the
 * background and kept in memory. Nothing waits for an answer: a reader gets
 * what is known now and the question goes on by itself. An agent is asked once
 * at a time, asked again after `refreshMs` and when its program is not the file
 * it was asked of (a new version). A question that fails leaves one line in the
 * log and no error for anyone; the agent then has no list of its own.
 *
 * Where each list comes from is in the agent's folder (`models.ts`): claude and
 * codex are asked through their protocols, pi, agy and grok through a command
 * that prints their models. radian has no way, so it has no list.
 */

import { statSync } from "node:fs";
import { tmpdir } from "node:os";
import { findProgram, type Clock } from "../platform/index.ts";
import { messageOf } from "../platform/support.ts";
import { askAgyModels } from "./agy/models.ts";
import { askClaudeModels } from "./claude/models.ts";
import { askCodexModels } from "./codex/models.ts";
import { askGrokModels } from "./grok/models.ts";
import type { AskModels } from "./model-ask.ts";
import { askPiModels } from "./pi/models.ts";
import { platformCommandRunner } from "./usage/runner.ts";
import type { CommandRunner } from "./usage/model.ts";

/** How long one question may take. */
export const MODEL_QUESTION_MS = 30_000;

/** How long an answer is kept before the agent is asked again. */
export const MODEL_REFRESH_MS = 3_600_000;

/** What is known of an agent's models. */
export type ModelAnswer =
  /** The agent named them. */
  | { readonly kind: "listed"; readonly models: readonly string[] }
  /** The first question has not been answered yet. */
  | { readonly kind: "waiting" }
  /** The agent has no way to say, or its program is not there, or it did not answer. */
  | { readonly kind: "none" };

/** What a reader asks. */
export interface ModelCatalog {
  /** What is known of an agent's models now; starts a question when one is due and never waits for it. */
  read(agent: string): ModelAnswer;
}

/** A catalog with no answer yet that starts nothing: the list of every agent is what the settings name. */
export const NO_MODEL_CATALOG: ModelCatalog = { read: () => ({ kind: "waiting" }) };

export interface ModelCatalogOptions {
  readonly log: (message: string) => void;
  /** The clock a question's time limit runs on. */
  readonly clock: Clock;
  /** The time an answer is dated by; defaults to `Date.now`. */
  readonly now?: (() => number) | undefined;
  readonly timeoutMs?: number | undefined;
  readonly refreshMs?: number | undefined;
  /** The runner that starts the agents' programs; a test injects one that starts no real program. */
  readonly runner?: CommandRunner | undefined;
  /** The folder a program is started in; defaults to the machine's temporary folder. */
  readonly cwd?: string | undefined;
  /** What the program of an agent is now (a path with its size and time), undefined when it is not there. */
  readonly program?: ((agent: string) => string | undefined) | undefined;
  /** The agents' questions; a test replaces them. */
  readonly asks?: Readonly<Record<string, AskModels>> | undefined;
}

/** The question of each agent that has a way to say its models. */
const ASKS: Readonly<Record<string, AskModels>> = {
  claude: (env) => askClaudeModels(env),
  codex: (env) => askCodexModels(env),
  pi: (env) => askPiModels(env),
  agy: (env) => askAgyModels(env),
  grok: (env) => askGrokModels(env),
};

/** The file the agent's program is, with its size and time: another one means another version. */
function programOf(agent: string): string | undefined {
  const found = findProgram(agent);
  if (found === undefined) return undefined;
  try {
    const stat = statSync(found.path);
    return `${found.path}:${stat.size}:${stat.mtimeMs}`;
  } catch {
    return found.path;
  }
}

interface AgentState {
  models?: readonly string[] | undefined;
  /** The program the models were read from. */
  modelsFor?: string | undefined;
  /** When the last question ended. */
  at?: number | undefined;
  /** The program the last question was asked of. */
  program?: string | undefined;
  running: boolean;
}

/** The catalog of this machine's agents. */
export function createModelCatalog(options: ModelCatalogOptions): ModelCatalog {
  const asks = options.asks ?? ASKS;
  const now = options.now ?? Date.now;
  const refreshMs = options.refreshMs ?? MODEL_REFRESH_MS;
  const programFor = options.program ?? programOf;
  const env = {
    runner: options.runner ?? platformCommandRunner,
    clock: options.clock,
    timeoutMs: options.timeoutMs ?? MODEL_QUESTION_MS,
    cwd: options.cwd ?? tmpdir(),
  };
  const states = new Map<string, AgentState>();

  const ask = async (agent: string, question: AskModels, state: AgentState, program: string): Promise<void> => {
    state.running = true;
    state.program = program;
    try {
      const models = await question(env);
      if (models.length === 0) throw new Error("it named no model");
      state.models = models;
      state.modelsFor = program;
    } catch (error) {
      options.log(`the models of ${agent} could not be read: ${messageOf(error)}`);
    } finally {
      state.at = now();
      state.running = false;
    }
  };

  return {
    read: (agent) => {
      const question = asks[agent];
      if (question === undefined) return { kind: "none" };
      const program = programFor(agent);
      if (program === undefined) return { kind: "none" };
      let state = states.get(agent);
      if (state === undefined) {
        state = { running: false };
        states.set(agent, state);
      }
      if (!state.running && (state.at === undefined || state.program !== program || now() - state.at >= refreshMs)) {
        void ask(agent, question, state, program);
      }
      // A list read from another program is not this one's.
      if (state.models !== undefined && state.modelsFor === program) return { kind: "listed", models: state.models };
      return state.running || state.at === undefined ? { kind: "waiting" } : { kind: "none" };
    },
  };
}
