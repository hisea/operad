# How a bot's memory and skills are kept to proposals

A bot changes its memory and its skills only through a proposal the person
accepts (ADR 0001 D6, ADR 0002 D12). Three things hold this, and only the first
two can stop a write:

1. **The access profile.** `botAccessProfile` (`src/bots/chat.ts`) puts the
   folder's `memory/`, its own `skills/` and each skill folder the bot was given
   in `denyPaths` (a write there is refused) and in `readPaths` (the agent still
   reads them), in the chat and in the bot's tasks.
2. **The proposal's own paths.** A path a bot gives a proposal stays inside the
   bot's folder, symbolic links included: a link that leads out, a file that is
   a link, and a `memory/` or skill folder that is a link out of the bot folder
   are refused when the proposal is made and again when it is written. A
   proposal writes only when every file is still as it was when the proposal was
   made; otherwise nothing is written and the bot is told.
3. **The check after a round** (`src/connection/bot-files.ts`), which stops
   nothing: when a round of a bot ends and a file of its memory or skills
   differs from what was accepted, one line in the chat says which files. It
   changes nothing back. "Accepted" is the state when the server first saw the
   bot's chat speak, and after each proposal the person accepted.

## What the profile does, for each agent and level

The levels a bot can have are `plan` (read only), `edits` (the default) and
`full`. Each agent below either carries a level (and then judges calls) or
refuses to start at it.

| Agent | `plan` | `edits` | `full` |
|---|---|---|---|
| claude | enforced: each tool call is judged before it runs | enforced, same | enforced, same (a deny holds at `full`) |
| pi | enforced, in pi's own tool hook | enforced, same | enforced, same |
| radian | enforced on radian's calls | enforced, same | enforced, same |
| codex | does not start | does not start | **not enforced** for `memory/` and the bot's own `skills/` |
| grok | does not start | does not start | enforced: grok's permission requests, shell commands included, are judged by the profile, and its own `Edit` and `Read` rules say the same |
| agy | the whole folder is read only | does not start | shell commands (`run_command`) are judged by the profile; agy's own file tools are **not judged by operad** and are held only by agy's own rules (see below) |

- **codex at `full`.** Codex runs in its own `workspace-write` sandbox over the
  bot's folder and its write approvals are asked only for what leaves that
  workspace. `memory/` and `skills/` are inside it, so codex writes them with no
  question and the profile is never asked. A skill folder the bot was *given*
  outside its own folder is outside the workspace and is protected. This is not
  fixed: codex 0.177 has permission profiles with a `deny` or `read` mode for a
  path (`FileSystemSandboxEntry` in its app-server protocol) that might make a
  folder inside the workspace read only, but they are chosen through codex's
  configuration, this needs a real codex session to try, and nothing here has
  run one. Until it is tried, the check after a round is the only guard for
  codex.
- **grok at `full`.** Every call it asks about, a shell command too, is mapped to the profile's own `bash` and path tools and judged like claude's. A deny whose text holds `(`, `{`, `$`, a backtick or `|` is left out of grok's own rules, so for such a path only the judging of the call holds.
- **agy at `full`.** Antigravity's file tools (`write_file`, `edit_file`, `read_file`) do not ask operad: nothing of operad's judges them. What protects the folders from them is agy's own deny rules, which operad writes into a temporary settings folder for the run, one rule for each protected folder. Whether a rule on a folder covers a file made below it later has not been tried here. Its shell commands are asked about and judged by the profile. Three kinds of call are let through unjudged because they name no path: a subagent (its own calls are judged), agy's web tools, and operad's own tools. So for agy's file tools the rules of agy and the check after a round are the only guards.
- **Every agent.** The profile reads a call, not what a program does: a script
  or interpreter one-liner that writes a file itself is not seen at `full`. At
  `edits` a command not known to only read asks the person first. A symbolic
  link the agent makes inside its folder that leads to `memory/` or `skills/` is
  not followed by the matcher. The check after a round names what these leave.
