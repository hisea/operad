# What an agent may do

Answers: what each access level allows, which agents can be held at which, what is refused at every level and what always asks.

## A bot's access

**Access** in a bot's settings in the desktop app has three levels. In `bots.json` it is `bots.<bot>.access`:

- **Ask first** (`plan`): reads files and runs read-only commands. Asks before a write or another command.
- **Edit its folder** (`edits`): reads and writes files in its own folder. Asks before a command. A bot has this level unless another is chosen.
- **Full access** (`full`): does everything that is not forbidden, without asking.

A question is asked in the bot's chat and in the inbox. A bot that asks too often needs a higher level; a change counts from its next reply.

A question about a command ("Run this command?") in a bot's chat also offers **Allow all in this chat**, in the desktop app and on the iPhone, not in Telegram. The command runs, and this one chat gets Full access: the reply that is running and the later ones run commands without asking. The bot's own access and its other chats stay as they are. The chat shows its access where it is chosen for one chat (see [Bots](bots.md)): in the menu on the model's name in the desktop app, from the ring beside **Add a file** on the iPhone. Change it back there: it counts for the reply that is running too. Whatever Full access still asks about is still asked.

Not every agent can be held at every level:

- claude and pi take all three.
- agy takes Ask first and Full access.
- codex and grok take only Full access.

At Full access codex works in its own sandbox and does not ask operad about files in the folder it works in, so there it can write what the next section forbids. agy can start some of its own helpers without asking.

## Always refused

At every level:

- Files: keys and logins (such as `~/.ssh`, `~/.gnupg`, `~/.aws` and `~/.config/gh`), the system's keychains, the profiles of browsers, and a repository's `.git/config` and `.git/hooks`.
- Commands: becoming another user (`sudo`, `su`), wiping a disk or the home folder, shutting the computer down, force pushes, piping a download into a shell, and stopping programs by name (`pkill`, `killall`).
- Writing the memory and skills of any bot, or the wiki, with the agent's own tools. The folders of the wiki listed in `knowledgeBase.writable` of `bots.json` are open to bots: see [The wiki](wiki.md). Memory changes through proposals: see [Memory and reflecting](memory.md).
- Writing `bots.json`, and reading or writing the secrets of tool servers.

## Always asked

Below Full access: commands that reach outside, such as `git push`, installing packages for the whole computer, or `open`; and writing the shell's start files.

The rules look at what an agent asks to do. They do not follow what a script does once it runs.

## The agents of a project's tasks

A task's agent works in the task's own folder under the same refusals. A project adds rules under `access` in `.operad/project.json`; a change counts at once, and a session that is running goes on as it began:

```json .operad/project.json
{
  "queues": { "default": { "agents": ["claude"] } },
  "access": { "denyPaths": ["secrets"], "askCommands": ["bun publish"] }
}
```

The fields are `denyPaths`, `denyCommands`, `askCommands`, `askPaths`, `readPaths` and `allowMcp`: see [Project settings](settings-project.md). Only the person can loosen them, by editing the file.
