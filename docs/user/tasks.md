# Tasks

A task is a chat with an end. Its first message says what to do. An agent works on it in a copy of the repository of its own (a git worktree), so tasks do not disturb each other or your own work.

## Open one

Ask a bot, and name the project. It opens the task, or several, and says which one must wait for which; what happens to them is told in its chat. An agent session of your own can do it too: see [Lead tasks from your own agent session](lead.md).

## Its state

- **Queued**: not started. The reason is beside it: it waits for another task, for a time, or for a place in its [queue](queues.md).
- **Working**: the step it is at is beside it.
- **Pending**: it waits for you, and is in the inbox with the reason.
- **Done**: finished. A task that changed code is merged.
- **Closed**: stopped before it was done. A closed task cannot be opened again; its branch is kept.

## Its steps

A task that changes code goes through these:

1. **Preparing**: the project's prepare commands run, such as installing packages.
2. **Code**: the agent works and commits.
3. **Checks**: the project's [checks](checks.md) run. When they fail, the task goes back to work with what failed.
4. **Review**: when the project asks for one, [another agent reads the change](review.md).
5. **Merge**: once the task is [accepted](acceptance.md), its change is merged into the main branch. When main changed so that both cannot be joined, the task goes back to work to settle it.

A project can name other steps: see [Kinds and chains](chains.md).

A task that changed nothing, such as a question or a report, is done with its last message as the result.

## What you can do

- **Send a message**, at any point before it is done. It changes what the task does. A task that is being checked, reviewed or merged goes back to work.
- **Done**: accept it. If something stands against it, such as failed checks, you are asked to confirm with **Done anyway**.
- **Close**: stop it for good.
- **Move to front**: let it go next in its queue.
- **Run checks again**: on the same change.

An action is shown only when the task can take it. **Move to front** and **Close** are in the `⋯` menu.

A message to a task that is done opens a new task that follows it.

When a task that others wait for is closed, those become pending. A message to one of them means: go on without it.

## Its files

When a task ends, its worktree is removed. One with changes that were not committed is kept. The output of prepare, checks and merges is in the home's `logs/<project>/` folder.
