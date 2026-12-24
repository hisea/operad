# Review

Answers: how automatic reviews of a project's tasks are turned on, what each result leads to, and when a review counts no more.

This is the review of a task's change by an agent. What a bot does with its own chats is [reflecting](memory.md).

## Turn it on

`review` in `.operad/project.json`. It counts at once. Only the person adds it where tasks wait for them, removes it or raises `rounds`.

```json .operad/project.json
{
  "checks": ["bun test"],
  "queues": {
    "default": { "agents": ["pi"], "places": 2 },
    "review": { "agents": ["claude"] }
  },
  "review": { "queue": "review", "rounds": 2 }
}
```

- `queue`: the queue whose agent reviews. It can be on [a worker node](worker-nodes.md), with claude or pi.
- `rounds`: how many times a review sends the task back before it waits for the person, default `2`.

What the reviewer looks at is in the project's `.operad/brief/review.md`. Without the setting no review starts by itself; `open_review` starts one from [an agent session](lead.md).

## What the result leads to

The review starts after the checks passed. It is a task of its own that can be opened and read, and ends with findings, each critical, major, minor or a nit.

- No critical or major finding: the server accepts the task and merges it, without asking the person. Files named in `acceptByPerson` still wait for them: see [Acceptance](acceptance.md). The small findings stay with the review and are shown to the session that leads the tasks.
- A critical or major finding: the task goes back to work with the findings and is reviewed again. After `rounds` times it waits for the person.
- The review's answer could not be read, or the review failed: the task waits for the person.

## While it runs

The task is working, in review, and not in the inbox. A reply sends it back to work and starts the count of rounds again. Accepting and closing work at any time.

A review counts for the change it read. When the task's own change is different afterwards, it needs a new one; joining in what is new on main does not matter.

The person may accept past a major finding and is asked to confirm. An agent may not.
