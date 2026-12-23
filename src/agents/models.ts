/**
 * The models each agent says it has, asked of the agent's own program in the
 * background and kept in memory. Nothing waits for an answer: a reader gets
 * what is known now and the question goes on by itself. An agent is asked once
 * at a time, asked again after `refreshMs` and when its program is not the file
 * it was asked of (a new version). A question that fails leaves one line in the
 * log and no error for anyone; the agent then has no list of its own.
 *
 * Where each list comes from is in the agent's folder (`models.ts`): claude,
 * codex and pi are asked through their protocols, agy and grok through a command
 * that prints their models; pi asks that command too for what its answer lacks.
 * radian has no way, so it has no list.
 */

import { statSync } from "node:fs";
import { tmpdir } from "node:os";
import { type Clock } from "../platform/index.ts";
import { askAgyModels } from "./agy/models.ts";
import { askClaudeModels } from "./claude/models.ts";
import { askCodexModels } from "./codex/models.ts";
import { askGrokModels } from "./grok/models.ts";
import { AskFailed, type AskModels, type ModelOption } from "./model-ask.ts";
import { askPiModels, piInstallOf } from "./pi/models.ts";
import type { PiInstall } from "./pi/pi-install.ts";
import { findAgentProgram } from "./programs.ts";
import { platformCommandRunner } from "./usage/runner.ts";
import type { CommandRunner } from "./usage/model.ts";

/** How long one question may take. */
export const MODEL_QUESTION_MS = 30_000;

/** How long an answer is kept before the agent is asked again. */
export const MODEL_REFRESH_MS = 3_600_000;

/** What is known of an agent's models. */
export type ModelAnswer =
  /** The agent named them. */
  | { readonly kind: "listed"; readonly models: readonly ModelOption[] }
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

/** The name to show of one model value in an agent's answer, or undefined when the agent gave none or did not list it. */
export function modelDisplayNameOf(answer: ModelAnswer, value: string | undefined): string | undefined {
  if (value === undefined || answer.kind !== "listed") return undefined;
  return answer.models.find((model) => model.value === value)?.displayName;
}

/** The name to show of one model of an agent, reading what the catalog says now. */
export function catalogModelName(catalog: ModelCatalog | undefined, agent: string | undefined, value: string | undefined): string | undefined {
  return catalog === undefined || agent === undefined ? undefined : modelDisplayNameOf(catalog.read(agent), value);
}

/**
 * The catalog as one answer to many tasks reads it: each agent is asked for once, since a read looks its
 * program up on this computer. Made for one answer and dropped with it.
 */
export function readOnce(catalog: ModelCatalog | undefined): ModelCatalog | undefined {
  if (catalog === undefined) return undefined;
  const answers = new Map<string, ModelAnswer>();
  return {
    read: (agent) => {
      const answer = answers.get(agent) ?? catalog.read(agent);
      answers.set(agent, answer);
      return answer;
    },
  };
}

/** The model option of an agent's answer by value, or undefined when it does not list it. */
export function modelOptionOf(answer: ModelAnswer, value: string | undefined): ModelOption | undefined {
  if (value === undefined || answer.kind !== "listed") return undefined;
  return answer.models.find((model) => model.value === value);
}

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
  /** The operad home, where a pi of its own may be installed. */
  readonly home?: string | undefined;
  /** The pi the adapter would start; a test replaces it. */
  readonly findPi?: (() => PiInstall | undefined) | undefined;
  /** The folder a program is started in; defaults to the machine's temporary folder. */
  readonly cwd?: string | undefined;
  /** What the program of an agent is now (a path with its size and time), undefined when it is not there. */
  readonly program?: ((agent: string) => string | undefined) | undefined;
  /** The agents' questions; a test replaces them. */
  readonly asks?: Readonly<Record<string, AskModels>> | undefined;
}

/** The question of each agent that has a way to say its models; pi is looked for in the home too, as its adapter does. */
function asksOf(findPi: () => PiInstall | undefined): Readonly<Record<string, AskModels>> {
  return {
    claude: (env) => askClaudeModels(env),
    codex: (env) => askCodexModels(env),
    pi: (env) => askPiModels(env, findPi()),
    agy: (env) => askAgyModels(env),
    grok: (env) => askGrokModels(env),
  };
}

/** The file of a program with its size and time: another one means another version. */
function fileOf(path: string): string {
  try {
    const stat = statSync(path);
    return `${path}:${stat.size}:${stat.mtimeMs}`;
  } catch {
    return path;
  }
}

/** The program of an agent now; pi's is the one its adapter would start, the home's copy included. */
function programIn(findPi: () => PiInstall | undefined): (agent: string) => string | undefined {
  return (agent) => {
    if (agent === "pi") {
      const install = findPi();
      return install === undefined ? undefined : fileOf(install.entry);
    }
    const found = findAgentProgram(agent);
    return found === undefined ? undefined : fileOf(found.path);
  };
}

/** Whether the program of an agent is on this computer now; the scripted agent of the tests has none. */
export function agentProgramFound(agent: string, home: string | undefined): boolean {
  return agent === "fake" || programIn(() => piInstallOf(home))(agent) !== undefined;
}

interface AgentState {
  models?: readonly ModelOption[] | undefined;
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
  const findPi = options.findPi ?? (() => piInstallOf(options.home));
  const asks = options.asks ?? asksOf(findPi);
  const now = options.now ?? Date.now;
  const refreshMs = options.refreshMs ?? MODEL_REFRESH_MS;
  const programFor = options.program ?? programIn(findPi);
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
      if (models.length === 0) throw new AskFailed("it named no model");
      state.models = models;
      state.modelsFor = program;
    } catch (error) {
      // Only the fixed reasons of an AskFailed are logged: nothing a program printed.
      options.log(`the models of ${agent} could not be read: ${error instanceof AskFailed ? error.message : "its list could not be read"}`);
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
