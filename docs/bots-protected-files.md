# How a bot's memory and skills are kept to proposals

A bot's memory and skills, its own or another bot's, change only through a
proposal the person accepts (ADR 0001 D6, ADR 0002 D12), or, for the bot's own
main memory and topics, through the server's `write_memory` tool when the person
clearly told the bot to in its chat (`src/connection/bot-memory-tools.ts`). The
agent itself never writes them. Bots share one working
folder, `<home>/bots/`, and each keeps its memory and skills in its own
subfolder `<home>/bots/<bot>/` (a bot that names a folder keeps them in that
folder), so every bot's memory is within reach of every bot. Three things hold
this, and only the first two can stop a write:

1. **The access profile.** `botAccessProfile` (`src/bots/chat.ts`) puts the
   bot's own `memory/` and `skills/` and each skill folder the bot was given,
   and the same folders of every other bot in the list of bots, wherever its
   own folder is (`everyBotProtectedFolders`, the folders the check after a
   round watches), in `denyPaths` (a write there is refused) and in
   `readPaths` (the agent still reads them), in the chat and in the bot's tasks.
   The list is read when the chat is opened or brought in line with the bot's
   settings, at each message, and when a task's chat is opened. A skill folder
   that is a symbolic link is held under the link and where it leads.
2. **The proposal's own paths.** A bot proposes changes to its own memory and
   skills only. A path a bot gives a proposal stays inside the bot's own
   folder, symbolic links included: a link that leads out, a file that is a
   link, and a `memory/` or skill folder that is a link out of the bot's own
   folder are refused when the proposal is made and again when it is written. A
   proposal writes only when every file is still as it was when the proposal was
   made; otherwise nothing is written and the bot is told.
3. **The check after a round** (`src/connection/bot-files.ts`), which stops
   nothing: when a round of a bot ends and a file of any bot's memory or skills,
   its own or another's, differs from what was accepted, one line in the chat of
   that round says which files (by path from the folder the bot works in, so
   `<bot>/memory/…`, or whole when the file is outside it). It changes nothing
   back. "Accepted" is the state when the server first saw the bot's chat speak
   (for a bot made later, when the round first saw it), and after each proposal
   the person accepted and each direct write the server made. A change is told once, in the first round that ends
   after it.

## What the profile does, for each agent and level

The levels a bot can have are `plan` (read only), `edits` (the default) and
`full`. Each agent below either carries a level (and then judges calls) or
refuses to start at it.

| Agent | `plan` | `edits` | `full` |
|---|---|---|---|
| claude | enforced: Bash, Read, Write, Edit, MultiEdit, NotebookEdit, Grep and Glob are each judged before they run; a tool of another MCP server is judged by the profile's `allowMcp` list (a bot given tool servers has an empty one: it asks first at `plan` and `edits` and goes at `full`; with no list it is refused while the profile has rules), and a tool in neither the judged nor the inert list (a tool added later) is refused while the profile has rules | enforced, same | enforced, same (a deny holds at `full`) |
| pi | enforced, in pi's own `tool_call` hook; a tool of another MCP server is judged by the profile's `allowMcp` list (for a bot given tool servers, empty: it asks first at `plan` and `edits` and goes at `full`) and refused while the profile has rules and no list; an unknown tool of an extension is refused only when the person's own settings are on | enforced, same | enforced, same |
| radian | enforced: shell, patch (every path it names), read, glob, grep, list and MCP calls are judged; its own tools that run no command and write no file (`ask_user`, `skill`, `subagent`, `goal`, `job`, `memory_search`) are not | enforced, same | enforced, same |
| codex | does not start | does not start | **not enforced** for the `memory/` and `skills/` of every bot in the folder it works in, its own included |
| grok | does not start | does not start | enforced for what grok asks about: its writes, edits, commands that write and MCP tools are judged by the profile. Its read-only tools never ask and are held by grok's own `--deny` rules |
| agy | the whole folder is read only | does not start | `write_file`, `edit_file` and `run_command` ask operad and are judged by the profile (an artifact `write_file` may not ask, and agy's own write deny stops it); `read_file` does not ask and is held by agy's own deny rules only; `invoke_subagent`, `swarm`, `define_subagent`, `manage_task` and `schedule` are neither asked nor judged |

- **codex at `full`.** Codex runs in its own `workspace-write` sandbox over the
  folder the bot works in and its write approvals are asked only for what leaves
  that workspace. In the shared folder every bot's `memory/` and `skills/` are
  inside it, so codex writes them with no question and the profile is never
  asked. A skill folder the bot was *given* outside that folder is outside the
  workspace and is protected. This is not
  fixed: codex 0.177 has permission profiles with a `deny` or `read` mode for a
  path (`FileSystemSandboxEntry` in its app-server protocol) that might make a
  folder inside the workspace read only, but they are chosen through codex's
  configuration, this needs a real codex session to try, and nothing here has
  run one. Until it is tried, the check after a round is the only guard for
  codex.
- **grok at `full`.** Every call grok asks about, a shell command too, is mapped to the profile's own `bash` and path tools and judged like claude's. Its read-only tools do not ask; the profile's denies reach them as grok's own `--deny` rules (`Read`, `Edit`, `Grep`). A deny path that holds `(` or `)` is left out of grok's own rules, so for such a path only the judging of the asked calls holds.
- **agy at `full`.** Read from `src/agents/agy/agy-tools.json` and `refusal.ts`, call by call:
  - `write_file`, `edit_file` and `run_command` ask operad and are judged by the profile. A `write_file` that makes an artifact does not ask; agy's own write deny, which operad writes into the run's temporary settings, stops it.
  - `read_file` does not ask operad. Only agy's own read deny rules hold it, and memory and skills are readable anyway.
  - `invoke_subagent`, `swarm`, `define_subagent`, `manage_task` and `schedule` are neither asked nor judged: agy runs them without asking, and no deny rule, plan mode or sandbox stops them. Only the check after a round shows what they changed.
  - `search_web`, `read_url_content`, `send_message`, `update_steps`, `ask_question`, `manage_subagents` and `read_board` name no file and run no command. Operad's own MCP tools are allowed. Any other tool the profile cannot judge is refused.
  - Whether a deny rule on a folder covers a file made below it later has not been tried here.
  So for `invoke_subagent`, `swarm`, `define_subagent`, `manage_task` and `schedule` the check after a round is the only guard.
- **Every agent.** The profile reads a call, not what a program does: a script
  or interpreter one-liner that writes a file itself is not seen at `full`. At
  `edits` a command not known to only read asks the person first. A symbolic
  link the agent makes inside its folder that leads to `memory/` or `skills/` is
  not followed by the matcher. The check after a round names what these leave.

## The knowledge base

The knowledge base (the wiki) is shared by every bot and changes only by the
person, but for new notes in its inbox and the folders the person lists in
`knowledgeBase.writable` of `bots.json` (ADR 0002 D12). `botAccessProfile` puts
its folder, and the folder it really is when a link leads to it, in `denyPaths`
and `readPaths`: a bot's session reads it and no file tool or command of it
writes there, the inbox included. The one way into the inbox is
`add_knowledge_note`, which creates a new file and never opens one that is
there.

The listed folders are in the profile's `writePaths`, which lifts the deny of
the folder that holds them and no other rule: a deny inside one (a bot's memory)
still holds. The file tools write there without asking at `edits` and `full` and
ask first at `plan`. A shell command is judged as anywhere else: at `edits` one
that does more than read asks, at `full` it runs. Deleting has no rule of its
own: a deletion is a command, so `rm` goes where a command that writes goes. A
listed folder with `..`, a part that starts with a dot, or a symbolic link on
its path (one that stays inside the knowledge base too) is refused when the
settings are read; while the file is refused, bots write in no folder of the
knowledge base. The limits below the table hold here too: a program started in a
listed folder is not seen to change files outside it (`git` there can change the
whole repository), and a link made later inside a listed folder is not followed.

The table above holds for what each agent enforces; codex at `full` asks before
it writes a knowledge base outside the folder it works in, and the profile
answers. The check after a round does not watch the knowledge
base.

## The tool servers of other makers

A bot's tool servers (owner, 2026-12-20) and the secrets they need are kept in
`bots.json` and `mcp-secrets.json` in the operad home. `protectedHomeFiles`
(`src/bots/home-files.ts`) is the one function that names them, and every session
operad starts takes its rule from it:

- A bot's session, in its chat or in a task (`botAccessProfile`): both files are
  in `denyPaths`, so a read or a write of either is refused at every level.
- A session of a project's task or review (`taskAccess` through
  `withHomeFilesProtected`, in the runner's `ensureChat`), and a project's own
  chat (opened with it, and a chat opened before takes it at its next message):
  both files are in `denyPaths` and `bots.json` is in `readPaths`, so neither is
  written and the secrets are not read; the list of bots is. Nothing that was
  denied before is let go: the rule only adds to the profile.

The same function names `archive/`, the compressed old versions of the store
(ADR 0002 D1): every session above is refused a read or a write of anything in
it. `store.sqlite` itself is not on the list: no rule of the profile keeps a
session from it.

This holds for the agents that enforce the profile (the table above). For
codex, which is not enforced at `full`, and for agy's `invoke_subagent`,
`swarm`, `define_subagent`, `manage_task` and `schedule`, nothing but the
person's own account's file mode (600 for the secrets) stands in the way, as for
`memory/`; that holds for every kind of session above, not only a bot's. The
list changes only through a person's client, which is the person's consent; a
bot can only propose a server, and the proposal is a question in its chat that
only the person's answer settles.

## What the mask of secret values covers, and what it does not

The values of the secrets of a bot's tool servers are in one file, `mcp-secrets.json`, mode 600, which no
session operad starts may read (above). That is the first guard. The mask is a second one, against showing a
value by accident: operad holds one set of the values (those on file and those a running session started with)
and replaces each with `***` in the texts below. It is not a promise that no value can ever leave.

Masked:

- What a tool server sends and what is made of it: the names, descriptions and schemas of its tools, its
  results and errors, the pins and the questions kept of them.
- What an agent writes in a chat: its messages, its steps, its questions and its errors.
- The text a person types in a message or in an answer to a question.
- Operad's own log lines about all of these.

Not masked:

- The names, types and paths of the files a person attaches, and the content of any file.
- A value that is encoded, split or paraphrased, and a value that was never given as a secret.
- What is written outside operad: a file an agent writes, a command it runs, what a server does with a value.
- What was stored before the value was a secret.
- The command line of the claude process on this computer, where the servers' secrets are handed over and
  other processes of the same user can read them.
