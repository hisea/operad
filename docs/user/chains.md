# Kinds and chains

Answers: how a project gives its tasks steps of its own, such as a plan the person approves first, who does each step, and what happens when one fails.

Without these settings a task goes: code, checks, and a review when the project has a `review` setting.

In `.operad/project.json`, each entry of `kinds` is one step, and `then` names the next. `defaultKind` is the first step of a task. The steps of a task are its chain, shown on the task's page. A change counts for tasks opened after it.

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

Here an agent writes a plan and changes nothing, the person approves it, an agent writes the code, and the checks run.

## Who does a step

- An agent: a `queue` with agents and a `brief`, a file in the project's `.operad/brief/` folder. With `changes` false it only reads. With `reviews` true it is the review. With `commit` set to `server`, operad commits what the agent left.
- Commands: `run`, and a `queue` without agents. Such a step may run again after a restart, so it must not publish or send anything.
- The person: `person` true. The task waits in the inbox, here with `waiting for you to approve the approve link`, and **Done** approves the step and starts the next.

Agent steps and command steps run on the server's computer, or on the [worker node](worker-nodes.md) their queue names, where the agent must be `claude` or `pi`. Steps of one task may run on different machines: each finds the work of the one before.

## When a step fails

A failed command, a failed check, a review with major findings and a failed merge each send the task back to the nearest earlier agent step that changes files. The steps after it run again, the person's approval included. After as many returns as `review.rounds` allows, or two without a review setting, the task waits for the person.

A message to the task goes to the agent that is working. When a command, a review or the person is next, it goes back to the agent step before.

## What is refused

- A chain that has a kind twice, has no agent step, or changes files after its review.
- An agent's proposal to take a step of the person or a review out of a chain.

Merging is never a kind: a chain that ends with changes is accepted and merged as any task. See [Acceptance](acceptance.md), and `kinds` in [Project settings](settings-project.md) for every field.
