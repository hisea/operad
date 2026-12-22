# Acceptance

Accepting a task says that it is done. When it changed code, that merges it. There is no separate step for merging.

## You accept

A task whose checks passed waits in the inbox, **Pending**, `waiting for acceptance`. Read what changed and:

- press **Done** to accept it;
- or send a message with what should be different, and it goes back to work.

**Done** asks you to confirm when the checks failed, or when a review found a critical or major problem.

## Others accept

These settings in `.operad/project.json` let a task be done without you:

- `review`: a [clean review](review.md) accepts the task.
- `openerMayAccept`: the [agent session](lead.md) that opened a task may accept it once its checks passed. A bot never accepts a task.
- `doneBy` set to `checks`: a task is done by itself once its checks pass.

An agent can never go past a failed check, and it cannot propose to turn on any of these. You change them in the file.

## Files only you accept

`acceptByPerson` lists files whose changes always wait for you, whatever the other settings say:

```json .operad/project.json
{
  "acceptByPerson": ["docs/decisions/**", ".operad/**", "package.json"],
  "openerMayAccept": true,
  "queues": { "default": { "agents": ["claude"] } }
}
```

Paths are from the top of the repository; `**` matches any depth and `*` matches one name. When you tell the agent that opened the task, in your own words, to accept it, the agent may pass that on, and the chat records it.

## The merge

Accepted tasks are merged one after another. The checks run on the main branch with the change in it before main is written, unless exactly that was checked already. When they fail there, or the change cannot be joined with main, the task goes back to work.

By default a task's branch is based on, and merged into, `main`; `mainBranch` names another. With a git remote called `origin`, main is taken from there and pushed there; `remote` names another, and `null` keeps everything on your computer. See [Project settings](settings-project.md).
