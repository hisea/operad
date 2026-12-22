# Agents and queues

Answers: which agents operad uses, how many run at once, which agent a task gets, how work is limited or put in order, and why a task waits.

## Agents

The agents are programs on the server's computer, with the person's own logins: `claude` (Claude Code), `codex` (Codex), `pi` (runs inside the server), `grok` (Grok) and `agy` (Antigravity). claude and pi can also run on [a worker node](worker-nodes.md).

`agents.json` in the home (`~/.operad`) names the ones to use and how many sessions of each the tasks may run at once, over all projects:

```json agents.json
{
  "agents": {
    "claude": { "sessions": 2, "model": "sonnet" },
    "pi": { "sessions": 3, "wallTimeSecs": 7200 }
  }
}
```

A message of the person in a chat of a bot or a project is not counted: it is answered at once, also while tasks use every session.

Only the agents named there are used. With no file, those are claude, pi and codex, one session each. Every field and name is in [Agents settings](settings-agents.md).

## Queues

Every task of a project is in one queue, set in `.operad/project.json`. `agents` are tried in their order; `places` is how many of its tasks run at once, default 1.

```json .operad/project.json
{
  "queues": {
    "default": { "agents": ["pi", "claude"], "places": 3 },
    "hard": { "agents": [{ "agent": "claude", "models": ["opus", "sonnet"] }] },
    "checks": { "places": 1 }
  },
  "defaultQueue": "default",
  "checksQueue": "checks"
}
```

- `hard` allows two models. A task that names none runs the first; it may ask for the other when it is opened. A model is named by its value, the name its agent's program takes: for claude opus is the newest Opus, and sonnet, fable and haiku are the other aliases. The apps show the name the agent gives the model, beside its value when the name repeats.
- `checks` has no agents: it is for commands. `checksQueue` puts the project's [checks](checks.md) there, so only one runs at a time.
- A task that names no queue goes to `defaultQueue`.
- `workerNode` in a queue runs its checks, command steps and agents on that [worker node](worker-nodes.md). Its agents may only be `claude` and `pi`. Only the person sets it.

A change to either file counts at once. Every field is in [Project settings](settings-project.md).

## Why a task waits

A task starts when the tasks it comes after are done, its time has come, and its queue has a free place with a free agent. Until then it is queued and says why:

- `queue "default" is full`: raise `places` of the queue, or `sessions` of the agent.
- `queue "checks" has no agents`: the queue is for commands. Name another for the task.

A task holds its place while its agent works, not while it waits for the person, for a review or for its merge. At its checks it depends on where they run:

- Every check command runs in a queue of its own, through `checksQueue` or the check's own `queue`: the task holds no place from the end of the agent's round, also while its checks wait for theirs, and the next task may start.
- Any check command has no such queue: the task keeps its place until its checks end.

A task that goes back to its agent, because a check failed or a message came, takes a place again. When none is free it waits, before the tasks that have not started.

There are no priorities. **Move to front** lets one task go first. Two kinds of work never run together when they are in one queue with one place.
