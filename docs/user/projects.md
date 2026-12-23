# Projects

Answers: how a git repository is added to operad, removed, renamed or moved, where its settings and its brief are, and what its chat can do.

## Add or remove one

Ask a bot: "add my repository in `~/Code/greeter`". It proposes the folder, the test command and the agent that writes the code. Nothing happens until the person chooses **Add**. The folder must be the top of a git repository with at least one commit. A settings file that is already there is kept.

Adding writes the name and folder in `projects.json` in the home (`~/.operad`) and the settings in `.operad/project.json` in the repository. operad does not commit that file.

To remove one, ask a bot too. The folder and its files stay. A project with a task that has not ended is not removed.

## Its settings

`.operad/project.json` in the repository; no page of the apps shows it. The server takes a change at once, without a restart:

```json .operad/project.json
{
  "prepare": ["bun install"],
  "checks": ["bun test"],
  "queues": {
    "default": { "agents": ["claude"], "places": 2 }
  }
}
```

With no file, a project has one queue, `default`, that runs one task at a time, with the agents named in `agents.json`; a file that names none means claude, pi and codex. With no `agents.json`, those of claude, pi, codex, grok and agy that are installed and logged in work on it; see [Agents and queues](queues.md). It has no checks, and each task waits for the person to accept it.

Every field is in [Project settings](settings-project.md), with what only the person may change. A session with the settings tools can propose the rest: see [Lead tasks from an agent session](lead.md).

## Its chat

A chat with an agent that works in the repository's folder: the first agent of the default [queue](queues.md). It has no tools for tasks and opens none. Tasks are opened by a [bot](bots.md) or by [an agent session](lead.md).

## The brief

What every agent of the project is told first: `work.md` for work and `review.md` for reviews, in the project's `.operad/brief/` folder. operad writes a first version when there is none. A change counts for tasks opened after it.

## Rename or move one

Not by hand in `projects.json`: tasks and chats would stay behind. Run `operad serve stop`, and before the folder is moved:

```sh
operad serve rename-project <old name> <new name> --path <new folder>
```

It copies the data first, and prints the steps that are left, such as moving the folder itself.
