# Agents settings

Answers: every setting of `agents.json`: which agents run, their models and time limits; and the list of agy's tools.

In the lists, a name in angle brackets stands for a chosen one, and `[]` for each entry of a list.

## The agents on this computer

`GET /v1/settings/agents` answers, for each agent in use: whether its program is there, whether it is logged in, the command that logs in, and the command that installs it on macOS with the page of its maker's instructions. Its state is logged in, needs login, not installed, checking, or unknown when the agent's own program cannot tell. The login check names the status command of the agent when it has one; it is absent when the agent cannot say. No credential file or key is read. The same answer says whether a git that runs is there; on a Mac the command is `xcode-select --install`, and `/usr/bin/git` alone is not a working git. pi comes with operad and is never not installed. While the settings page is visible, it holds the watch stream of the agents' settings; the states are checked again while it is open, and a change sends an agents event on the change stream.

## agents.json

In the home (`~/.operad`). It is edited by hand, and a change counts at once for new sessions. A file with a mistake is not used, and `operad doctor` names the mistake.

The names are `claude`, `codex`, `pi`, `grok`, `agy` and `radian`. Only the agents named in the file are used. With no file they are claude, pi, codex, grok and agy, of which those [installed and logged in are used](queues.md). A file that names none means claude, pi and codex. Either way they have the defaults below. What each agent may be allowed to do is in [What an agent may do](access.md); `radian` takes all three levels of access. A model is named by its value, the name its agent's program takes: for claude opus is the newest Opus.

```json agents.json
{
  "agents": {
    "claude": { "model": "sonnet" },
    "codex": {}
  }
}
```

<!-- settings: src/agents/agents.schema.json -->

- `agents` (group; default `{}`): Agents keyed by name, each with its time limits and model.
- `agents.<agent>.sessions` (whole number; no default): No longer used: operad sets no limit on how many sessions run at once. A file that has it is read, and it has no effect.
- `agents.<agent>.wallTimeSecs` (number; default `3600`; 1 to 28500): The longest one session of this agent may take, in seconds.
- `agents.<agent>.stallSecs` (number; default `600`; 1 or more): How long one session may go without an event while no tool call is open, in seconds.
- `agents.<agent>.model` (text; no default; not empty): The model every session of this agent uses, such as opencode-go/deepseek-v4.1-flash for pi or sonnet for claude. Unset uses the agent's own default.
- `agents.<agent>.readOnlyTools` (list of text; no default; at least 1; each once): agy only: the tools a read-only run's agent gets, narrowing the list shipped in src/agents/agy/agy-tools.json. Each must be held asks, settings or inert there; a tool agy runs without asking (unheld), or one the table does not know, fails the run before agy starts. Unset uses the shipped list.

<!-- /settings -->

## The tools of agy

operad comes with a list of the tools that agy has and of how each one is held back when agy may only read. It is part of the program, in `src/agents/agy/agy-tools.json` of the repository, and changes only when agy does. Do not edit it; `readOnlyTools` above gives a read-only run fewer tools.

<!-- settings: src/agents/agy/agy-tools.schema.json -->

- `$schema` (text; no default): The address of this file's JSON Schema, for an editor. It changes nothing in operad.
- `agyVersion` (text; required; three numbers, such as `1.2.3`): The agy version this table was read from.
- `tools` (group; required; at least 1): Every tool agy offers its default agent, keyed by name.
- `tools.<tool>.hold` (text; required; `asks`, `settings`, `unheld`, `inert`): asks: the call asks operad first, so the access rules judge it. settings: it does not ask, but the settings' deny rules stop it. unheld: nothing operad controls stops it. inert: it neither runs a command nor changes a file.
- `tools.<tool>.reason` (text; required; not empty): One line on why the tool is held as it is.
- `addedTools` (group; required): The tools agy gives an agent beside the list the agent names, keyed by name; each is also in tools.
- `addedTools.<tool>.reason` (text; required; not empty): One line on why the tool is held as it is.
- `readOnlyAgent` (group; required): The agent a read-only run starts.
- `readOnlyAgent.description` (text; required; not empty): The agent's description in its Markdown file.
- `readOnlyAgent.instructions` (text; required; not empty): The agent's system prompt.
- `readOnlyAgent.tools` (list of text; required; at least 1; each once; each small letters, digits and `_`): The agent's tools; each must be in tools and held asks, settings or inert.

<!-- /settings -->
