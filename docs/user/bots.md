# Bots

A bot is a chat that does not end. It has its own [memory](memory.md), shares [the wiki](wiki.md) with your other bots, can open tasks in your projects, and can run work [on a schedule](scheduled.md).

## Make a bot

Press **New bot**. Give it a name and choose its agent; everything else can wait.

- **Name**: what you see, in any language, 1 to 60 characters. You can change it later. The bot also has an id made from its first name, which never changes.
- **Agent**, **Model** and **Effort**: what the bot runs on. Changing the agent starts a new chat; the bot keeps its memory.
- **Access**: how far it may act without asking. See [What an agent may do](access.md).
- **Folder**: where the bot works. Without one, it works in the folder that all such bots share, and sees the files the others left there.
- **Skills**: folders of instructions the bot can use. Only bots on claude and pi take them.
- **Tool servers**: tools of other makers. See [Tool servers](tool-servers.md).
- **Memory**: **Review automatically** and **Review now**. See [Memory and its review](memory.md).

The same settings are in the file `bots.json`: see [Bots settings](settings-bots.md).

**Remove** takes the bot out of the list. Its folder stays on your computer.

## What a bot can do

Besides its agent's own tools, a bot can:

- read and open tasks in your projects, reply to them, rename them and close them;
- list your inbox;
- manage its scheduled tasks;
- search its own chats and memory, and search and read the wiki;
- search and read this manual;
- propose changes to its memory and skills, and propose a tool server;
- propose to add a project or to take one out of the list.

A bot cannot accept a task, or answer a question for you.

## Topics

A topic is another chat of the same bot, for one subject. It has the bot's memory, but not what was said in its other chats.

- **New topic**, or `/new` in the message field, opens one. It may have a title or none.
- **All topics** lists the open and the closed ones. The sidebar shows the three used last.
- **Close topic** puts a topic away and keeps what was said. **Open again** brings it back.

A topic you make in [Telegram](telegram.md) is a topic here too.

## Where a bot keeps things

In [the home](server.md), usually `~/.operad`:

- `bots/` is the folder bots share for their work: notes, research and downloads.
- `bots/<bot>/memory/` is the bot's memory, and `bots/<bot>/skills/` its skills.

A bot with a folder of its own works there, and keeps its `memory/` and `skills/` there.

A bot never changes its memory or skills by writing the files. It proposes the change and you answer, except when you clearly tell it to remember something. If a file of a bot's memory or skills changed another way, a line in the chat says which one.
