# Review

In a project with a review setting, an agent reads each task's change after its checks passed. Any agent can review, also another one than wrote the code.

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

## What happens

While the review runs, the task is working, in review. It is not in the inbox. The review is a task of its own, and you can open it and read it.

The review ends with a list of findings, each critical, major, minor or a nit:

- **No critical or major finding**: the server accepts the task and merges it. The small findings stay with the review. An [agent session that leads the tasks](lead.md) is shown them until it puts them aside or opens a task for them.
- **A critical or major finding**: the task goes back to work with the findings, and is reviewed again after that. After `rounds` times it waits for you in the inbox.
- **No findings that can be read, or the review failed**: the task waits for you.

So in a project with a review setting, a clean review merges without asking you. To keep the last word on some files, name them in `acceptByPerson`: see [Acceptance](acceptance.md).

## While it runs

You can reply to the task, accept it or close it at any time. A reply sends it back to work and starts the count of rounds again.

A review counts for the change it read. When the task's own change is different afterwards, it needs a new one; joining in what is new on main does not matter.

You may accept a task past a major finding: you are asked to confirm. An agent may not.

## Without the setting

No review starts by itself. You, or the agent that leads the work, can ask for one.

What the reviewer looks at is in the project's `.operad/brief/review.md`. The settings are `review.queue` and `review.rounds` in [Project settings](settings-project.md).
