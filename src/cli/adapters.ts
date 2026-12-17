/** The agents of a home as adapters, and the programs each one needs. */

import {
  agentSettingsFor,
  createAgyAdapter,
  createClaudeAdapter,
  createCodexAdapter,
  createGrokAdapter,
  createPiAdapter,
  createRadianAdapter,
  type AgentAdapter,
  type AgentsSettings,
} from "../agents/index.ts";
import { ScriptedFakeAdapter } from "./fake-agent.ts";

/** The program an agent starts; undefined for one that runs inside the server. */
export const AGENT_PROGRAMS: Readonly<Record<string, string | undefined>> = {
  claude: "claude",
  codex: "codex",
  grok: "grok",
  agy: "agy",
  radian: "radian",
  pi: undefined,
  fake: undefined,
};

/** What the home's settings configure for one agent's adapter. */
export interface AdapterConfig {
  /** The home that owns the agent's sessions and installed agent copy. */
  readonly home?: string | undefined;
  /** The model sessions use; unset uses the agent's own default. */
  readonly model?: string | undefined;
  /** agy only: the person's narrower tool list for read-only runs. */
  readonly readOnlyTools?: readonly string[] | undefined;
}

/** Makes the adapter of a name; throws for a name no adapter has. */
export function makeAdapter(name: string, config: AdapterConfig = {}): AgentAdapter {
  const model = config.model === undefined ? {} : { model: config.model };
  switch (name) {
    case "claude":
      return createClaudeAdapter(model);
    case "codex":
      return createCodexAdapter(model);
    case "grok":
      return createGrokAdapter(model);
    case "agy":
      return createAgyAdapter({
        ...model,
        ...(config.readOnlyTools === undefined ? {} : { readOnlyTools: config.readOnlyTools }),
      });
    case "radian":
      return createRadianAdapter(model);
    case "pi":
      if (config.home === undefined) throw new Error("the pi adapter needs the home");
      return createPiAdapter({
        home: config.home,
        ...model,
      });
    case "fake":
      return new ScriptedFakeAdapter();
    default:
      throw new Error(`no agent is named "${name}"`);
  }
}

/** Makes the home's named adapters with each agent's configured model. */
export function makeHomeAdapters(
  names: readonly string[],
  settings: AgentsSettings,
  home: string,
): AgentAdapter[] {
  return names.map((name) => {
    const configured = agentSettingsFor(settings, name);
    return makeAdapter(name, {
      home,
      ...(configured.model === undefined ? {} : { model: configured.model }),
      ...(configured.readOnlyTools === undefined ? {} : { readOnlyTools: configured.readOnlyTools }),
    });
  });
}
