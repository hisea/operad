# Bots settings

How to read these lists is in [Settings: where each one is](settings.md). What the settings are for is in [Bots](bots.md), [Memory and its review](memory.md), [The wiki](wiki.md) and [Tool servers](tool-servers.md).

## bots.json

In the home. The desktop app writes it; you can edit it too, and the server takes the change at once.

```json bots.json
{
  "bots": {
    "ada": {
      "name": "Ada",
      "agent": "claude",
      "model": "sonnet",
      "access": "edits",
      "autoReview": true
    }
  },
  "memoryCaps": { "mainMemory": 32768 }
}
```

In the desktop app, **Name**, **Agent**, **Model**, **Effort**, **Access**, **Folder**, **Skills**, **Tool servers** and **Review automatically** change the settings of one bot. `keepRunsDays`, `memoryCaps` and `knowledgeBase` are changed only here.

<!-- settings: src/bots/bots.schema.json -->

- `$schema` (text; no default): The address of this file's JSON Schema, for an editor. It changes nothing in operad.
- `memoryCaps` (group; default `{}`): The size caps of every bot's memory, in UTF-8 bytes. A layer over its cap is cut, and the cut text says so in one line.
- `memoryCaps.profile` (whole number; default `8192`; 256 to 1048576): The person's profile (profile.md in the home), shared by every bot, read at the start of a session.
- `memoryCaps.botText` (whole number; default `32768`; 256 to 1048576): The bot's own text (memory/instructions.md), read at the start of a session.
- `memoryCaps.mainMemory` (whole number; default `16384`; 256 to 1048576): The bot's main memory (memory/index.md), read at the start of a session.
- `memoryCaps.topicIndex` (whole number; default `2048`; 256 to 1048576): The index of the bot's topics, one line each, at most 32, the newest first, given at the start of a session.
- `memoryCaps.topic` (whole number; default `16384`; 256 to 1048576): One topic's whole text, read only when a message names it or the agent asks for it.
- `knowledgeBase` (group; default `{}`): The knowledge base (the wiki), shared by every bot. Bots read and search it and add new notes to its inbox, and write in the folders listed in writable; the rest only the person changes. operad never initialises or commits it.
- `knowledgeBase.directory` (text; default `wiki`; not empty): The folder of the notes: absolute, relative to the home, or starting with ~. Without it: `<home>/wiki`.
- `knowledgeBase.inbox` (text; default `Inbox`; not empty): The folder inside the knowledge base that bots add new notes to, made when missing. No part of it may start with a dot.
- `knowledgeBase.writable` (list of text; default `[]`): Folders inside the knowledge base, with / between their parts, in which bots may create, change and delete files with their own file tools. A bot with the access plan still asks first. A folder that does not exist yet is allowed. No part may start with a dot, and no part may be a symbolic link.
- `bots` (group; default `{}`; names of small letters, digits, `-` and `_`): The bots by id. The id is made of small letters, digits, - and _, and never changes.
- `bots.<bot>.name` (text; no default; 1 to 60 characters on one line): What a person sees: free text in any language, 1 to 60 characters on one line with no control characters, read without the spaces around it. No two bots are made or renamed to the same name. Without it the bot's key is its name. The key is the bot's id and does not change with the name.
- `bots.<bot>.access` (text; no default; `plan`, `edits`, `full`): How far the bot may act without asking: plan reads files and runs read-only commands, and asks before a write or another command; edits reads and writes files in its own folder, and asks before a command; full asks for nothing. Without it: edits.
- `bots.<bot>.folder` (text; no default; not empty): The folder the bot works in and keeps its memory and skills in; absolute, relative to the home, or starting with ~ (the server writes a folder under the home relative to it). Without it, or naming the shared folder `<home>/bots`: the bot works in `<home>/bots`, which every such bot shares, and keeps its memory and skills in `<home>/bots/<name>`.
- `bots.<bot>.path` (text; no default; not empty): The bot's folder, another name of folder.
- `bots.<bot>.cwd` (text; no default; not empty): The bot's folder, the older name of folder.
- `bots.<bot>.agent` (text; no default; not empty): The agent the bot runs on.
- `bots.<bot>.harness` (text; no default; not empty): The agent the bot runs on, the older name of agent.
- `bots.<bot>.model` (text; no default; not empty): The model the bot starts with; unset uses the agent's own default.
- `bots.<bot>.effort` (text; no default; not empty): How hard the agent thinks, as one of the words the agent takes, such as low or high; unset uses the agent's own default.
- `bots.<bot>.skillPaths` (list of text; no default): Extra skill directories given to the bot, besides its own skills folder. $OPERAD_HOME/ at the start of one means under the home.
- `bots.<bot>.skills` (list of text; no default): Extra skill directories, the older name of skillPaths.
- `bots.<bot>.keepRunsDays` (whole number; default `14`; 7 to 14): How many days the ended runs of the bot's repeating tasks are kept; then each is removed with its chat and logs. The last run is always kept.
- `bots.<bot>.autoReview` (true or false; default `false`): True when the bot reviews its recent chats by itself and proposes what to remember: at most every 6 hours and 4 times a day, once 10 new messages came (4 of them the person's) or a message of the person has waited 3 days, never while its chat writes a reply.
- `bots.<bot>.mcpServers` (group; no default): Servers of other makers given to the bot, by name. Each is a program that runs on this computer; a package runner needs the exact version of the package. The values of the secrets are not here: they are kept in mcp-secrets.json.
- `bots.<bot>.mcpServers.<server>.command` (text; required; not empty): The program, such as npx. $OPERAD_HOME/ at the start of it, or of an argument, means under the home.
- `bots.<bot>.mcpServers.<server>.args` (list of text; no default): Its arguments, such as ["-y", "some-server@1.2.3"].
- `bots.<bot>.mcpServers.<server>.envNames` (list of text; no default; each letters, digits and `_`, not starting with a digit): The names of the environment values the server is given; their values are kept apart.
- `bots.<bot>.mcpServers.<server>.off` (true or false; no default): True when the person turned the server off: no session is given it, and it keeps its secrets and the tools it first listed.

<!-- /settings -->

## mcp-secrets.json

In the home, readable only by your account. The app writes it when you give a tool server its secrets; no app and no bot is shown a value. Edit it only to change a value by hand.

<!-- settings: src/bots/mcp-secrets.schema.json -->

- `<bot>.<server>.<NAME>` (text; no default; 6 to 20000 characters): The value of one environment name of one tool server of one bot.

<!-- /settings -->
