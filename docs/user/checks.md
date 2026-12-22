# Checks

A project's checks are commands, such as its tests. A task passes when each of them exits 0, and nothing is merged with failing checks unless you say so yourself.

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
- `checks` run on the task's change. A task can name other checks when it is opened.
- `mergedCheck` runs once more on the main branch with the change in it, before main is written. With `batch` it covers several tasks at once.

A project may have no checks. Its tasks then merge once you accept them.

## When a check fails

1. When the check says how to find a failed test (`failed.match`) and run it alone (`failed.rerun`), the failed tests run alone first. If all pass, the check passes.
2. A failed test that has nothing to do with the change is not blamed on the task. The check runs once more when the computer is less busy; if it fails again, the task waits for you and names the test.
3. A command that ran out of time while the computer was busy waits for a quieter moment and runs once more.
4. Otherwise the task goes back to work with what failed. After failing again and again it waits for you.

**Run checks again** runs them on the same change. **Done** on a task with failed checks asks you to confirm, and the chat records that it was merged without passing.

## Limits

- `commandTimeoutSecs` is the longest one command may run: 30 minutes unless you change it.
- `stallSecs` stops a command that has printed nothing for that long. It is off unless you set it.
- `check.loadLimit` and `check.flakyLoadLimit` say what counts as a busy computer.
- `check.rerun` runs a failed command again a number of times. It is off unless you set it.
- `check.flakyTask` says after how many failures that passed alone a test counts as flaky.

## Where they run

Checks run on the server's computer, as many at once as there are tasks. `checksQueue` puts them in a [queue](queues.md), so that only so many run at a time. One check can name its own `queue`, and that queue can be on [a worker node](worker-nodes.md).

The output is in the task's chat, and in full in the home's `logs/<project>/` folder. Every field is in [Project settings](settings-project.md).
