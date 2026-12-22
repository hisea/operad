# Kinds and chains

Most projects need nothing from this page. Without it a task goes: code, checks, and a review when the project has a review setting.

When your work has other steps, such as a plan you approve first, a project can name its own **kinds**. Each kind is one step, and `then` says which follows. The steps of a task are its chain, and the task's page shows them.

```json .operad/project.json
{
  "checks": ["bun test"],
  "queues": {
    "default": { "agents": ["claude"] },
    "checks": { "places": 1 }
  },
  "checksQueue": "checks",
  "kinds": {
    "plan": { "queue": "default", "brief": "plan.md", "changes": false, "then": "approve" },
    "approve": { "person": true, "then": "code" },
    "code": { "queue": "default", "brief": "work.md", "then": "check" },
    "check": { "queue": "checks", "run": ["bun test"] }
  },
  "defaultKind": "plan"
}
```

Here an agent writes a plan and changes nothing, you approve it, an agent writes the code, and the checks run.

## Who does a step

- **An agent**: a `queue` with agents and a `brief`, a file in the project's `.operad/brief/` folder. With `changes` false it only reads. With `reviews` true it is the review. With `commit` set to `server`, operad commits what the agent left.
- **Commands**: `run`, and a `queue` without agents. Such a step may run again after a restart, so do not publish or send anything in one.
- **You**: `person` true. The task waits in the inbox, and **Done** approves this step and starts the next.

`defaultKind` is the kind a task starts with. A task can also be opened with a chain of its own.

## When a step fails

A failed command, a failed check, a review with major findings and a failed merge each send the task back to the nearest earlier agent step that changes files. The steps after it run again, your approval included. After as many returns as `review.rounds` allows, or two without a review setting, the task waits for you.

A message to the task goes to the agent that is working. When a command, a review or you are next, it goes back to the agent step before.

## What is refused

A chain cannot contain a kind twice, needs at least one agent step, and cannot change files after its review. A change to the settings counts for tasks opened after it.

Merging is never a kind. A chain that ends with changes is accepted and merged as any task: see [Acceptance](acceptance.md).

The fields are under `kinds` in [Project settings](settings-project.md).
