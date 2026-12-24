# Bots

Answers: how a bot is made, changed and removed, what it can and cannot do, how it links a page of the apps, how topics work, and where it keeps things.

## Make, change or remove one

In the desktop app, the plus beside **Bots** in the sidebar opens **New bot**; it needs a name and an agent, then **Create**. The iPhone has the same page only while there is no bot, from a project with no task ([Projects](projects.md)). Changing and removing a bot is only in the desktop app, but for **Memory**, which the iPhone has too. **Settings** on the bot's page changes these later. A change counts at once; a reply being written goes on as it began.

- **Name**: 1 to 60 characters, in any language. The bot's id is made from its first name and never changes.
- **Agent**, **Model** and, for an agent that has it, **Effort**. Changing the agent keeps the chat going: the bot keeps its memory and is given the recent messages. A model is stored and sent as its value; the apps show the name its agent gives it, such as Opus 5.6 for claude's opus, which is the newest Opus.
- **Access**: how far it may act without asking. See [What an agent may do](access.md).
- **Folder**: where it works. Without one, it works in the folder that all such bots share.
- **Skills**: folders of instructions. claude and pi load them. A bot on codex, grok or agy is told each skill's name, description and SKILL.md file at the start of a chat, and reads the file when what the person asks fits the description or names the skill. In the bot's chat, or in a reply to one of its tasks, the person can use one by starting a message with `/name`, the skill's name, then what they ask; the list that `/` opens in the bot chat's message field shows the bot's skills after the field's own commands. In the desktop app, the Skills button beside the plus lists the skills with a search, and the tool servers with how each stands. `/model`, `/effort`, `/new` and `/reflect` stay the field's commands, so a skill with one of those names cannot be typed this way.

  One skill comes with operad and takes a person from an idea to something that works: ask a bot "I want to make …", or start the message with `/start-project`. It is for someone who may not program. A new bot has it ticked, and it can be unticked. A bot made before has it only once it is ticked in its **Settings**. It is found in whatever version of operad runs; `bots.json` names it `operad:skills/start-project`. A server older than this skill starts all the same and leaves it out; to change the bot's other skills there, untick it first.
- **Tool servers**, only after it was made: see [Tool servers](tool-servers.md). Only bots on claude and pi take them.
- **Memory**, only after it was made: **Reflect automatically**, **Reflect now**, **Dreaming** and **Dream now**. See [Memory and reflecting](memory.md).
- **Remove**, the last row, takes the bot out of the list. Its folder stays.

For one chat only, the agent, the model, the effort and the access are chosen in the desktop app from the model's name in the message field. On the iPhone they open from the ring beside **Add a file**, or from the chevron that stands there when the agent does not say how much of its room is used.

The agents offered are those installed on this computer, and one that cannot work with the bot's access is dimmed. A chat on another agent starts on that agent's own model and effort, at the bot's access, and is given the recent messages; the change holds from the next message. It keeps its agent when the bot's agent is changed later, until **Default** is chosen.

The settings are in `bots.json`, which no agent may write: see [Bots settings](settings-bots.md).

## A chat with nothing in it

Before its first message, a bot's Main chat says that the bot is ready and offers three rows, on the computer and on the iPhone: **Make something new**, **Add a project** and **Do something on a schedule**. A press puts the start of a message in the field, with the cursor after it, and sends nothing. The rows go with the first message. A topic does not show them.

## Ask it about a project

A project's page has a button that opens the bot's Main chat with the project's name in the message field: see [Projects](projects.md).

## What a bot can do

Besides its agent's own tools:

- read and open tasks in the projects, reply to them, rename them and close them;
- list the inbox;
- check the server with the read-only `doctor` tool, the same answer as `GET /v1/doctor` and `operad doctor` (a task's agent does not get it);
- manage its scheduled tasks;
- search its own chats and memory, search and read the wiki, and add notes to it;
- search and read this manual;
- propose changes to its memory and skills, a tool server, adding or removing a project, or a change to a project's settings ([Project settings](settings-project.md)). The person decides each.

It cannot accept a task, answer a question for the person, or change its own settings.

## Link a page of the apps

A bot sends the person to a page with an ordinary Markdown link whose address is one of those below:

```markdown
[Settings > Agents](operad://open/settings/agents)
```

A press goes to that page, with the way back to the chat. It does nothing else there, and an address takes nothing more than what is written here.

| Address | Page | On the iPhone |
| --- | --- | --- |
| `operad://open/settings` | **Settings** | yes |
| `operad://open/settings/agents` | **Settings** > **Agents** | no |
| `operad://open/settings/language` | **Settings** > **Language** | yes |
| `operad://open/settings/theme` | **Settings** > **Theme** | yes |
| `operad://open/settings/app-icon` | **Settings** > **App icon** | yes |
| `operad://open/settings/fonts` | **Settings** > **Fonts** | yes |
| `operad://open/settings/notifications` | **Settings** > **Notifications** | no |
| `operad://open/settings/tailnet` | **Settings** > **Tailnet** | yes |
| `operad://open/settings/worker-nodes` | **Settings** > **Worker nodes** | no |
| `operad://open/settings/editor` | **Settings** > **Editor** | no |
| `operad://open/inbox` | **Inbox** | yes |
| `operad://open/wiki` | **Wiki** | yes |
| `operad://open/projects/<id>` | the project's page, with its tasks | yes |
| `operad://open/bots/<id>` | the bot's page | yes |

Where an app has no such page, the address is not in this list, or the project or the bot is gone, the person sees the link's words as plain text. In Telegram it is always the words alone. **Agents**, **Tailnet** and **Worker nodes** depend on the server: until the computer has asked it, their links are links, and pressing one shows the section once the server answers, or the list of **Settings** when the server has no such section. From then on the words are plain text. A link from outside the apps opens nothing.

A task needs no link: its id in a message is shown as a chip that opens it.

## A bot's page

The list on a bot's page has, from the top:

- **Main**: the bot's own chat. Before its first message it says **No message yet**.
- **Tasks**: the open tasks that do not repeat. Three show, those waiting for you first; a row under them says how many more there are and shows them.
- **Topics**: the open topics, and **All topics**. What a topic is, is said under Topics below.
- **Scheduled**: each [repeating task](scheduled.md), with its next time or **Paused** and how it went last. Its runs are on its own page; a run that waits for you is said on its row.

On the computer the list stands beside what is open. In a narrow window, press the bot's name in the toolbar to open it. **Tasks** in the `⋯` menu of the bot's chat lists every task of the bot, done ones too.

## Topics

A topic is another chat of the same bot. It has the bot's memory, but not what was said in its other chats.

- **New topic**, the plus beside **Topics** (on the iPhone, the plus at the top), or `/new` in the message field, opens one. **Rename** gives it a title.
- **All topics** lists the open and the closed ones. On the iPhone the closed ones are under **Closed** at the foot of the bot's page.
- **Close topic** puts one away and keeps what was said. **Open again** brings it back.

A topic made in [Telegram](telegram.md) is a topic here too.

## Where it keeps things

In the home (`~/.operad`): `bots/` is the folder bots share for their work, `bots/<bot>/memory/` a bot's memory and `bots/<bot>/skills/` its skills. A bot with a folder of its own works there and keeps its `memory/` and `skills/` there.

When a file of a bot's memory or skills changed in another way than through its proposals or its memory tools, a line in the chat names the file.
