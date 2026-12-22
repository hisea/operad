# Projects

A project is a git repository on your computer that operad may work in.

## Add one

Ask a bot: "add my repository in `~/Code/greeter`". The bot looks at the folder and proposes the folder, the test command and the agent that writes the code. You see exactly what will be written, and nothing happens until you choose **Add**.

The folder must be the top of a git repository with at least one commit. When it already has a settings file, that file is kept.

A project you add this way has two things:

- its name and folder in `projects.json` in [the home](server.md);
- its own settings in `.operad/project.json` inside the repository. operad does not commit that file; do it yourself if you want it in the history.

To take a project out of the list, ask a bot too. The folder and its files stay. A project with a task that has not ended is not removed.

## Its chat

Each project has a chat with an agent that works in the repository's folder, the first agent of the project's default [queue](queues.md). Use it to ask about the code or to plan. It has no tools for tasks, so it opens none. To get work done as [tasks](tasks.md), ask a [bot](bots.md), or [an agent session of your own](lead.md).

## Its settings

A project's settings have no page in the apps. They are in `.operad/project.json` in the repository. Edit the file, and the server takes the change without a restart. A small one:

```json .operad/project.json
{
  "prepare": ["bun install"],
  "checks": ["bun test"],
  "queues": {
    "default": { "agents": ["claude"], "places": 2 }
  }
}
```

An agent session you connect for it can also explain the settings and propose a change, which you then apply or not: see [Lead tasks from your own agent session](lead.md).

Every setting is in [Project settings](settings-project.md). With no file at all, a project has one queue that tries claude, pi and codex and runs one task at a time, no checks, and waits for you to accept each task.

## The brief

Each task's first message begins with the project's brief: what every agent here should know. It is in the project's `.operad/brief/` folder, `work.md` for work and `review.md` for reviews. operad writes a first version when there is none. Edit it as you like; it counts for the tasks opened after that.

## Rename or move one

Do not change the name or folder in `projects.json` by hand: tasks and chats would stay behind. Stop the server, and before you move the folder run:

```sh
operad serve rename-project <old name> <new name> --path <new folder>
```

It makes a copy of the data first, and at the end prints the steps left for you, such as moving the folder itself.
