# What an agent may do

## A bot's access

**Access** in a bot's settings has three levels:

- **Ask first** (`plan`): reads files and runs read-only commands. Asks before a write or another command.
- **Edit its folder** (`edits`): reads and writes files in its own folder. Asks before a command. A bot has this level unless you choose another.
- **Full access** (`full`): does everything that is not forbidden, without asking.

When a bot asks, the question is in its chat and in the inbox.

Not every agent can be held at every level:

- claude and pi take all three.
- agy takes Ask first and Full access.
- codex and grok take only Full access.

At Full access codex works in its own sandbox and does not ask operad about files in the folder it works in, so there it can write what the next section forbids. agy can start some of its own helpers without asking.

## Always refused

Whatever the level, these are refused:

- **Files**: your keys and logins (such as `~/.ssh`, `~/.gnupg`, `~/.aws` and `~/.config/gh`), the system's keychains, the profiles of browsers, and a repository's `.git/config` and `.git/hooks`.
- **Commands**: becoming another user (`sudo`, `su`), wiping a disk or your home folder, shutting the computer down, force pushes, piping a download into a shell, and stopping programs by name (`pkill`, `killall`).
- **Memory and skills** of any bot, and the wiki, for writing by the agent itself. The folders of the wiki that you list under `knowledgeBase.writable` are open to it. See [Memory and its review](memory.md) and [The wiki](wiki.md).
- **The secrets** of tool servers.

## Always asked

Below Full access a bot asks before commands that reach outside, such as `git push`, installing packages for the whole computer, or `open`, and before writing your shell's start files.

These rules look at what an agent asks to do. They do not follow what a script does once it runs. Give Full access to a bot whose work you trust.

## The agents of a project's tasks

A task's agent works in the task's own folder under the same refusals. A project can add rules of its own: paths and commands to refuse or to ask about, folders to allow for reading, and tools of tool servers that run without asking. They are under `access` in [Project settings](settings-project.md):

```json .operad/project.json
{
  "access": {
    "denyPaths": ["secrets"],
    "askCommands": ["terraform apply"]
  },
  "queues": { "default": { "agents": ["claude"] } }
}
```

An agent cannot loosen these for itself. You change them by editing the file.
