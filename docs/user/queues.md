# Agents and queues

Answers: which agents operad uses, how many tasks run at once, which agent a task gets, how work is limited or put in order, and why a task waits.

## Agents

The agents are programs on the server's computer, with the person's own logins: `claude` (Claude Code), `codex` (Codex), `pi` (runs inside the server), `grok` (Grok) and `agy` (Antigravity). claude and pi can also run on [a worker node](worker-nodes.md).

`agents.json` in the home (`~/.operad`) names the ones to use, with the model and the time limits of each:

```json agents.json
{
  "agents": {
    "claude": { "model": "sonnet" },
    "pi": { "wallTimeSecs": 7200 }
  }
}
```

An agent has no limit of its own on how many sessions of it run at once: the places of the queues limit the tasks, and a message in a chat is answered at once. The automatic reflections and the nightly Dreaming of the bots run one at a time.

Only the agents named there are used; a file that names none means claude, pi and codex. Every field and name is in [Agents settings](settings-agents.md).

With no file, operad offers claude, pi, codex, grok and agy, and uses those that are installed and logged in. A project's `default` queue gives a task to the first of them in that order, `operad doctor` does not fail for one that is not installed, and no usage or models are asked of one that is not installed or not logged in. One installed or logged in later is used without a restart. When none of them is, a task waits with `queue "default" has no agents`. A queue that names its agents in `.operad/project.json` is not changed by this.

## Queues

Every task of a project is in one queue, set in `.operad/project.json`. A task takes the first of its `agents` whose program is on the server's computer, and on a worker node the first of them; `places` is how many of its tasks run at once, default 1.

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

## Seeing the queues

`GET /v1/queues` reads them, and the read-only tool `queue_status` gives the same answer to an agent session, for only the projects its token may see. An optional `project` narrows it to one project.

For each project it lists the queues in the order of the settings, including empty ones: the queue's name, its places, how many are taken, and the [worker node](worker-nodes.md) it names, when it names one. Each queue lists its queued and working tasks in queue order, what holds a place first: id, title, state, step, model, the task's own queue, when it entered the step, the same reason and reason line a task shows in `GET /v1/tasks` while it waits, and the ids of the tasks it waits for. A task that waits for a person is in no queue: it takes no place and waits for none. A task whose check or review takes or waits for a place is listed in that queue, naming its own queue; at its review step the reviewed task is listed in place of its review task. A task whose checks run in two queues at once is listed in both, with the check that runs or waits in each; its places are still counted once in each queue. The same answer gives each agent how many sessions of tasks run now on every machine, and each worker node's state from `GET /v1/worker-nodes`.

A queue on a worker node lists its checks, command steps, reviews and agents. When the node does not answer the queue stays in the answer with its places, and its tasks say why they wait (`worker node "linux" does not answer`). A queue that names a node the server does not know keeps its name in the answer and its tasks say so. The change stream says `queues` when a place changes or a worker node connects or goes away, so a client reads this again.

## Why a task waits

A task starts when the tasks it comes after are done, its time has come, and its queue has a free place. Until then it is queued and says why:

- `queue "default" is full`: raise `places` of the queue.
- `queue "checks" has no agents`: the queue is for commands. Name another for the task.
- `queue "default" has no agents`: with no `agents.json`, none of the agents is installed and logged in, or the server is still asking them. Install one or log in to it; the task then starts by itself.

A task holds its place while its agent works, not while it waits for the person, for a review or for its merge. At its checks it depends on where they run:

- Every check command runs in a queue of its own, through `checksQueue` or the check's own `queue`: the task holds no place from the end of the agent's round, also while its checks wait for theirs, and the next task may start.
- Any check command has no such queue: the task keeps its place until its checks end.

A task that goes back to its agent, because a check failed or a message came, takes a place again. When none is free it waits, before the tasks that have not started.

There are no priorities. **Move to front** lets one task go first. Two kinds of work never run together when they are in one queue with one place.
