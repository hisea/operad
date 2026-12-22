// The skills menu of a bot's message field (board ComposerSkills): what its search leaves, how a tool server's state
// is said, and whether the field offers the menu at all. The rows come from `GET /v1/chats/<chat>/tools`.
import type { AgentOption, ChatSkill, ChatToolServerState, ChatTools } from "../api/operad-api";
import { WORDS } from "./words";

/** The skills a search leaves: those whose name or description holds the text, without regard to case. */
export function filterSkills(skills: readonly ChatSkill[], query: string): readonly ChatSkill[] {
  const wanted = query.trim().toLocaleLowerCase();
  if (wanted === "") return skills;
  return skills.filter((skill) => [skill.name, skill.description ?? ""].some((part) => part.toLocaleLowerCase().includes(wanted)));
}

/** A tool server's state in words: colour never says it alone. */
export function serverStateWord(state: ChatToolServerState): string {
  return state === "on" ? WORDS.serverOn : state === "off" ? WORDS.serverOff : WORDS.serverWaiting;
}

/** Whether the lists name something, which only an agent that takes skills or tool servers has. */
export function namesTools(tools: ChatTools): boolean {
  return tools.skills.length > 0 || tools.toolServers.length > 0;
}

/**
 * Whether the agent can take skills, by the server's options for a bot (the agents that take skills are the ones that
 * take tool servers). An empty list alone does not say it.
 */
export function agentTakesTools(agents: readonly AgentOption[], agent: string | undefined): boolean {
  return agents.some((one) => one.name === agent && one.skills);
}
