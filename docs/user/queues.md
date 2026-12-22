# Agents and queues

## Agents

operad runs the coding agents installed on the server's computer, with your own logins:

- `claude`: Claude Code
- `codex`: Codex
- `pi`: pi, which runs inside the server
- `grok`: Grok
- `agy`: Antigravity

Which ones it uses, and how many sessions of each may run at once, is in `agents.json` in [the home](server.md). These limits count for all projects together, because they are the limits of your computer and your subscriptions:

```json agents.json
{
  "agents": {
    "claude": { "sessions": 2, "model": "sonnet" },
    "pi": { "sessions": 3, "wallTimeSecs": 7200 }
  }
}
```

Only the agents named there are used. With no file, those are claude, pi and codex, one session each. Every name the file takes is in [Agents settings](settings-agents.md).

## Queues

Every task of a project is in one queue. A queue names the agents that work on it, in the order they are tried, and its **places**: how many of its tasks run at once.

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

- `hard` allows two models. A task that names none runs the first; a task may ask for the other when it is opened.
- `checks` has no agents. It is for commands: `checksQueue` puts the project's [checks](checks.md) there, so only one runs at a time.
- A task that names no queue goes to `defaultQueue`.

A task starts when the tasks it comes after are done, its time has come, and its queue has a free place with a free agent. Until then it is queued and says why, for example `queue "default" is full`.

A task holds its place while it is working or being checked. A task that waits for you, for a review or for its merge holds none.

There are no priorities. To let a task go first, use **Move to front**. To keep two kinds of work from running together, put them in one queue with one place.

Changes to either file take effect without a restart. All the fields are in [Project settings](settings-project.md).
