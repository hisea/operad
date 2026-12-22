# Acceptance

Answers: who may say that a task is done, which settings let that happen without the person, and how an accepted task is merged.

Accepting a task says that it is done. When it changed code, that merges it; there is no separate step.

## The person accepts

A task whose checks passed is **Pending** in the inbox, `waiting for you to accept the task`. **Done** accepts it; a message sends it back to work. **Done** asks to confirm when the checks failed or a review found a critical or major problem.

## Others accept

These settings in `.operad/project.json` let a task be done without the person. Only the person turns them on, by editing the file; a proposal of an agent for it is refused. A change counts at once.

- `review`: a [clean review](review.md) accepts the task.
- `openerMayAccept`, default `false`: the [agent session](lead.md) that opened a task may accept it once its checks passed. A bot never accepts a task.
- `doneBy`, default `accept`; `checks` makes a task done by itself once its checks pass.

An agent never goes past a failed check.

## Files only the person accepts

`acceptByPerson` lists files whose changes always wait for the person, whatever the other settings say:

```json .operad/project.json
{
  "acceptByPerson": ["docs/decisions/**", ".operad/**", "package.json"],
  "openerMayAccept": true,
  "queues": { "default": { "agents": ["claude"] } }
}
```

Paths are from the top of the repository; `**` matches any depth and `*` matches one name. When the person tells the agent that opened the task, in their own words, to accept it, the agent may pass that on, and the chat records it.

## The merge

Accepted tasks are merged one after another, on the server's computer. The checks run on the main branch with the change in it before main is written, unless exactly that was checked already. When they fail there, or the change cannot be joined with main, the task goes back to work.

- `mainBranch`, default `main`: the branch a task starts from and is merged into.
- `remote`: the git remote main is taken from and pushed to. Unset uses `origin` when there is one; `null` keeps everything on this computer.

See [Project settings](settings-project.md).
