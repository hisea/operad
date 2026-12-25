# Project settings

Answers: every setting of `.operad/project.json`: checks, queues, reviews, who accepts, access rules and steps; and what an agent may not propose.

In the lists, a name in angle brackets stands for a chosen one, and `[]` for each entry of a list.

## .operad/project.json

In the project's repository. No page of the apps shows it. To change it, a person asks their bot in the app, in its chat: for example, "run two tasks of greeter at once". The bot proposes the change with `propose_settings_change`, the person is asked in that chat and the inbox with the changed lines, and **Apply** writes it. The bot never writes the file itself. The person can also edit the file. A change counts at once; work that is running goes on as it began, and `kinds` count for tasks opened after it. `queues` is the only setting a file must have. A file with a mistake is not used: the settings before stay, and `operad doctor` names the mistake.

An agent's proposal that loosens a limit is refused. Only the person, in the file, can:

- take a pattern out of `acceptByPerson`, or turn `openerMayAccept` on;
- take a refusal out of `access`, or allow more there;
- remove or change a check, raise `check.rerun`, or change which queue a check names;
- set `doneBy` to `checks`;
- remove `review`, raise its `rounds`, or add it where tasks wait for the person;
- take a step of the person or a review out of a chain;
- change a queue's `workerNode`.

`<check command>` stands for an entry of `checks`, of `mergedCheck.commands` or of a kind's `run`. It is a command line, or a group with the fields under that name.

More: [Agents and queues](queues.md), [Checks](checks.md), [Review](review.md), [Acceptance](acceptance.md), [Kinds and chains](chains.md), [What an agent may do](access.md), [Worker nodes](worker-nodes.md), [Triggers](triggers.md).

<!-- settings: src/tasks/project.schema.json -->

- `access` (group; no default): Rules added to the access rules of every task agent of the project. A project can add rules here and cannot take away the ones that always hold.
- `access.denyPaths` (list of text; no default): Files and folders the agents may neither read nor write: absolute, relative to the task's folder, or starting with ~. Added to the paths that are always refused.
- `access.denyCommands` (list of text; no default): Commands that are always refused, as a command line starts, such as git push --force. Added to the ones that are always refused.
- `access.askCommands` (list of text; no default): Commands that wait for the person's answer, written as in denyCommands.
- `access.askPaths` (list of text; no default): Files and folders a write to waits for the person's answer; * matches within one name.
- `access.readPaths` (list of text; no default): Folders the agents may read although denyPaths covers them. A write there waits for the person's answer.
- `access.allowMcp` (list of text; no default): Tools of tool servers that run without asking, as `<server>.<tool>` or `<server>.*`. Once this list is given, any other tool of a tool server waits for the person's answer.
- `$schema` (text; no default): The address of this file's JSON Schema, for an editor. It changes nothing in operad.
- `name` (text; no default; not empty): A name for the project in this file. The project is known by its name in projects.json, which this does not change.
- `remote` (text or null; no default): The git remote task branches are fetched from and pushed to. Null means the local main branch only; unset tries origin when the project has one.
- `mainBranch` (text; default `main`; not empty): The branch a task branch starts from and merges into.
- `worktreeRoot` (text; default `.operad-worktrees`; not empty): The directory task worktrees are kept in, relative to the project folder and inside it.
- `prepare` (list of text; default `[]`): Commands run in each checkout before it is used. A prepare command that exits 10 (or prints NOTHING_TO_DO: `<answer>` or NOTHING_TO_DO and exits 0) says there is nothing to do; the task then ends with that last line as its answer and its agent does not start.
- `checks` (list of check commands; default `[]`): The checks a task gets when it names none. A project may have none; its tasks then merge once accepted.
- `mergedCheck` (group; default `{"commands":[],"batch":1}`): The check of the merged main branch: what runs on main with the task's changes in it, before main is written.
- `mergedCheck.commands` (list of check commands; default `[]`): The check commands run on the merged main branch before it is written.
- `mergedCheck.batch` (whole number; default `1`; 1 or more): How many tasks one merged-branch check covers at once. When it fails, each task is checked alone again and only a task that fails alone goes back to work.
- `review` (group; no default): Automatic reviews: when a task that changed code passes its checks, the server opens its review in this queue, and merges the task when the review has no critical or major finding and no changed file matches acceptByPerson.
- `review.queue` (text; required; not empty): The queue that reviews tasks for this project.
- `review.rounds` (whole number; default `2`; 1 or more): How many rounds with major findings the server sends back before the task waits in the inbox.
- `queues` (group; default `{"default":{"agents":["claude","pi","codex","grok","agy"],"places":1}}`; at least 1): The project's queues by name. A task waits in one queue until a place in it is free. A project with no settings file has one, named default; the agents that agents.json names work on it. With no agents.json, those of claude, pi, codex, grok and agy that are installed and logged in do; with a file that names none, claude, pi and codex.
- `queues.<queue>.agents` (list of text or groups; default `[]`; each once): The agents that work on this queue, in the order they are tried; empty or omitted means no agent works on this queue. An entry is an agent name or an object with the agent's name and the models it may run in this queue; the first model is its default for the queue and all are models a task may name. An agent may appear only once.
- `queues.<queue>.agents[].agent` (text; required; not empty): The agent's name.
- `queues.<queue>.agents[].models` (list of text; required; at least 1; each once): The models the agent may run in this queue. The first is used when a task names none.
- `queues.<queue>.places` (whole number; default `1`; 1 or more): How many tasks of this queue run at once.
- `queues.<queue>.workerNode` (text; no default; not empty): The worker node this queue's checks, command steps and agents run on, by the name it joined with. Its agents may only be claude and pi, installed and signed in on that machine. Absent means the server's machine.
- `defaultQueue` (text; default `default`; not empty): The queue a task belongs to when it names none.
- `checksQueue` (text; no default; not empty): The queue the project's check commands that name no queue of their own take a place in while they run. Absent means those check runs take no place and are not bounded.
- `openerMayAccept` (true or false; default `false`): Whether the chat or session that opened a task may accept it as done once its checks passed.
- `acceptByPerson` (list of text; default `[]`): Glob patterns of files, from the project root, whose changes only the person accepts; ** matches any depth and * matches one name.
- `kinds` (group; no default; at least 1): The task kinds of the project, keyed by the project's own kind names; each names its doer and optionally the kind that follows it.
- `kinds.<kind>.queue` (text; required; not empty): The queue of agents that work on this kind.
- `kinds.<kind>.brief` (text; required; not empty): A brief file under the project's .operad/brief/ folder.
- `kinds.<kind>.changes` (true or false; default `true`): False when the agent reads only; a review (reviews true) is told to change nothing and is not held to it by its access.
- `kinds.<kind>.reviews` (true or false; default `false`): True when the agent reads only and its result is a findings list.
- `kinds.<kind>.commit` (text; no default; only `server`): The server commits the changes the agent leaves.
- `kinds.<kind>.then` (text; no default; not empty): The kind that follows this one in a chain.
- `kinds.<kind>.queue` (text; required; not empty): A queue with no agents, where the server runs these commands.
- `kinds.<kind>.run` (list of check commands; required; at least 1): The commands the server runs; each may name how a failed test is found and run again alone.
- `kinds.<kind>.person` (true or false; required; only `true`): This kind waits for the person.
- `triggers` (group; no default; names of small letters, digits and `-`, at most 64): Commands the server runs by the clock, keyed by name (small letters, digits and -): every line a command writes is one event, and each new event opens a task. The person is asked before a command first runs. Needs kinds.
- `triggers.<trigger>.run` (text; required; not empty): The shell line, run in the project's main checkout. Each line of its output is one event, a JSON object.
- `triggers.<trigger>.everyMinutes` (whole number; default `10`; 1 to 1440): How often it runs, in minutes.
- `triggers.<trigger>.kind` (text; required; not empty): The kind of the tasks it opens. Its chain begins with a link that may change no file, and a person link stands before the first that may.
- `triggers.<trigger>.queue` (text; no default; not empty): The queue of its tasks, as when a task is opened; the default queue without it.
- `triggers.<trigger>.mostPerHour` (whole number; default `5`; 1 to 60): The most tasks it opens in an hour; the rest wait.
- `triggers.<trigger>.off` (true or false; no default): Stops it and keeps what it has seen.
- `defaultKind` (text; no default; not empty): The kind a task starts with when it names none.
- `doneBy` (text; default `accept`; `checks`, `accept`): Whether a task becomes done by itself once its checks pass (checks) or waits to be accepted (accept).
- `keepRunsDays` (whole number; default `14`; 7 to 14): How many days the ended runs of a repeating task are kept; then each is removed with its chat and logs. The last run is always kept.
- `commandTimeoutSecs` (number; default `1800`; more than 0): The longest one check or prepare command may run.
- `stallSecs` (number; no default; more than 0): How long a command may write nothing before it is stopped; unset turns it off.
- `check` (group; no default): How a failed check is run again, and when a test counts as flaky.
- `check.rerun` (whole number; default `0`; 0 or more): How many times a plain failed check command runs again; 0 turns it off.
- `check.flakyTask` (whole number; default `2`; 0 or more): How many passes on rerun make a test flaky; 0 turns tracking off.
- `check.loadLimit` (number; no default; more than 0): The machine's load average below which a failed check is trusted. A check that ran out of time waits until the load is below it and runs once more. Unset uses the number of processor cores.
- `check.flakyLoadLimit` (number; no default; more than 0): The machine's load average from which a failure that later passed does not count a test as flaky. Unset uses twice the number of processor cores.
- `<check command>` (text or group): A check command: a shell line, or an object with how a failed test is found and run again alone.
- `<check command>.run` (text; required; not empty): The shell line, run in the task's folder. It passes when it exits 0.
- `<check command>.queue` (text; no default; not empty): The queue this check runs in, one of the project's queues without agents. It decides the machine the check runs on (the queue's workerNode). Absent means the checks queue.
- `<check command>.failed` (group; no default): How the failed tests are found in this check's log and run again alone. Without it a failed check names no tests.
- `<check command>.failed.match` (text; required; not empty): A regular expression with exactly one capture group, matched per log line: the failed test's name.
- `<check command>.failed.rerun` (text; required; not empty): The command that runs one failed test alone; {name} is replaced by the shell-quoted name and {pattern} by the shell-quoted anchored pattern.
- `<check command>.failed.max` (whole number; default `10`; 1 or more): The most failed tests run again alone; more fails the check.
- `<check command>.failed.stress` (text; no default; not empty): The command that reproduces a flaky test; {name}, {pattern} and {file} are replaced.
- `<check command>.failed.rule` (text; no default; not empty): A path inside the project to its rule for flaky tests.

<!-- /settings -->
