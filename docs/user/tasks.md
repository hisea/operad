# Tasks

Answers: how a task is opened, what its states and steps mean, which buttons it has, what a message to it does, and where its files are.

A task is a chat with an end. Its agent works in a copy of the repository of its own (a git worktree).

## Open one

Ask a bot and name the project, or use `open_task` from [an agent session](lead.md). The apps have no form for it.

## Its state

- **Queued**: not started. The reason is beside it: another task, a time, or a place in its [queue](queues.md).
- **Working**: the step it is at is beside it.
- **Pending**: it waits for the person, and is in the inbox with the reason.
- **Done**: finished. A task that changed code is merged.
- **Closed**: stopped before it was done. It cannot be opened again; its branch is kept.

What each reason means is in [When something does not work](troubleshooting.md).

## Its steps

1. **Preparing**: the project's `prepare` commands run.
2. **Code**: the agent works and commits.
3. **Checks**: the project's [checks](checks.md) run. When they fail, the task goes back to work with what failed.
4. **Review**: only when the project has a [review](review.md) setting.
5. **Merge**: once the task is [accepted](acceptance.md). When it cannot be joined with main, it goes back to work.

A project can name other steps: see [Kinds and chains](chains.md). A task that changed nothing is done with its last message as the result.

## Its buttons

A button is shown only when the task can take it.

- **Done** accepts it. When something stands against it, such as failed checks, **Done anyway** confirms.
- **Close**, in the `⋯` menu, stops it for good.
- **Move to front**, in the `⋯` menu, lets it go next in its queue.
- **Run checks again** runs them on the same change.

## A message to it

- Before it is done, a message changes what the task does. One that is being checked, reviewed or merged goes back to work.
- To a done task, it opens a new task that follows it.
- When a task that others wait for is closed, those become pending. A message to one of them means: go on without it.

## Its files

When it ends, its worktree is removed, but for one with changes that were not committed. The output of prepare, checks and merges is in `logs/<project>/` in the home (`~/.operad`).

## Open a task's folder

On a Mac, an opened task of a project has the button **Open in editor** on its bar. It opens the task's folder in the app chosen under **Settings**, **Editor**; with none chosen it opens that page. It works while an agent works in the folder.

The button works only when the folder is on this Mac. When the folder is on another machine, for a task on a [worker node](worker-nodes.md) or when the app is paired with another computer's server or reaches this one over the tailnet or the network, the button is dimmed, takes no press and its tooltip says **The folder is on another machine**. There is no button when there is no folder: before it is made, and once it is gone after the task ended.
