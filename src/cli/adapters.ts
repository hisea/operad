/** The agents of a home as adapters, and the programs each one needs. */

import {
  createAgyAdapter,
  createClaudeAdapter,
  createCodexAdapter,
  createGrokAdapter,
  createPiAdapter,
  createRadianAdapter,
  type AgentAdapter,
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

/** Makes the adapter of a name; throws for a name no adapter has. */
export function makeAdapter(name: string): AgentAdapter {
  switch (name) {
    case "claude":
      return createClaudeAdapter();
    case "codex":
      return createCodexAdapter();
    case "grok":
      return createGrokAdapter();
    case "agy":
      return createAgyAdapter();
    case "radian":
      return createRadianAdapter();
    case "pi":
      return createPiAdapter();
    case "fake":
      return new ScriptedFakeAdapter();
    default:
      throw new Error(`no agent is named "${name}"`);
  }
}
