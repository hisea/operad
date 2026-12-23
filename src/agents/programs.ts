/** The program each agent starts; undefined for one that runs inside the server. */

export const AGENT_PROGRAMS: Readonly<Record<string, string | undefined>> = {
  claude: "claude",
  codex: "codex",
  grok: "grok",
  agy: "agy",
  radian: "radian",
  pi: undefined,
  fake: undefined,
};
