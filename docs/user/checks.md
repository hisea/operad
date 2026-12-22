# Checks

Answers: how a project's tests are set as checks, what happens when one fails, how long one may run, and where they run.

A check is a command; it passes when it exits 0. A task with failing checks is merged only when the person says so. The settings are in `.operad/project.json`; a change counts at once.

```json .operad/project.json
{
  "prepare": ["bun install"],
  "checks": [
    "bun run lint",
    {
      "run": "bun test",
      "failed": { "match": "^\\(fail\\) (.+?) \\[", "rerun": "bun test -t {name}" }
    }
  ],
  "mergedCheck": { "commands": ["bun test"] },
  "queues": { "default": { "agents": ["claude"] } }
}
```

- `prepare` runs first in each new copy of the repository.
- `checks` run on the task's change, default none. A task can name others when it is opened. A task without checks merges once it is accepted.
- `mergedCheck` runs once more on the main branch with the change in it, before main is written. With `batch` it covers several tasks at once.

An agent may add a check by a proposal, but not remove or change one.

## When a check fails

1. With `failed.match` (finds a failed test) and `failed.rerun` (runs it alone), the failed tests run alone first. If all pass, the check passes.
2. A failed test that has nothing to do with the change is not blamed on the task. The check runs once more when the computer is less busy; if it fails again, the task waits for the person and names the test.
3. A command that ran out of time while the computer was busy waits for a quieter moment and runs once more.
4. Otherwise the task goes back to work with what failed. After failing again and again it waits for the person.

**Run checks again** runs them on the same change. **Done** on a task with failed checks asks to confirm.

When checks fail in a task but pass for the person: a check runs in a fresh copy of the repository, so a file that is not committed, or a step missing from `prepare`, is not there.

## Limits

- `commandTimeoutSecs`: the longest one command may run, default `1800`.
- `stallSecs`: stops a command that printed nothing for that long. Off unless set.
- `check.rerun`: how often a failed command runs again, default `0`.
- `check.flakyTask`: how many passes on a rerun make a test count as flaky, default `2`.
- `check.loadLimit` and `check.flakyLoadLimit`: what counts as a busy computer.

## Where they run

On the server's computer, as many at once as there are tasks. `checksQueue` puts them in a [queue](queues.md) with a number of places. One check can name its own `queue`, and that queue can be on [a worker node](worker-nodes.md). When every check has such a queue, a task being checked holds no place in its agent's queue, so the next task may start: see [Agents and queues](queues.md).

The output is in the task's chat, and in full in `logs/<project>/` in the home (`~/.operad`). Every field is in [Project settings](settings-project.md).
