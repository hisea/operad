# Lead tasks from an agent session

Answers: how an agent session of the person's own, such as Claude Code in a terminal, is connected to operad, which tools it gets, and what it may not do.

It can do more than a bot: open reviews, accept tasks and dismiss findings.

## Connect it

1. Make a token. It is shown once and works for the projects it names. The session is called `greeter-lead` unless `--session <name>` is given:

   ```sh
   operad serve token --project greeter
   ```

2. Add the server to Claude Code:

   ```sh
   claude mcp add --transport http operad http://127.0.0.1:8766/mcp --header "Authorization: Bearer <token>"
   ```

An agent that cannot use MCP over HTTP starts a bridge instead, with the token in a file only the person can read:

```sh
operad mcp --url http://127.0.0.1:8766/mcp --token-file <file>
```

`OPERAD_TOKEN` can hold the token instead of a file, and `OPERAD_MCP_URL` the address.

The `skills/lead` folder is a skill that says how to lead. From a clone of the repository, link it into the agent's skills folder. With the app, it is under `~/Library/Application Support/io.operad.desktop/server/<version>/`; the version changes with the app, so copy the folder, and copy it again after an update.

## Its tools

- `list_projects`, `list_tasks`, `read_task`, `queue_status`, `doctor`, `today` and `list_inbox` read. `list_tasks` names each task's queue; `doctor` gives the same checks as `GET /v1/doctor` and `operad doctor`, and `today` gives the day as `GET /v1/today` does.
- `open_task` opens a task: what to do, what it comes after, when it starts, its queue, model and checks. `open_review` opens a review of one.
- `reply_to_task`, `rename_task`, `move_task_to_front`, `run_checks_again` and `close_task` steer it.
- `accept_task` accepts one, when `openerMayAccept` of the project allows it, or passes on the person's own words.
- `answer_question` passes on the person's answer to a question a task asked.
- `report_on_task` sends a report of progress, and `dismiss_findings` puts small findings of a review aside.
- `list_scheduled`, `pause_scheduled`, `resume_scheduled`, `run_scheduled_now` and `change_schedule` are for [scheduled tasks](scheduled.md).
- `search_manual` and `read_manual` read this manual.

The session is told when a task it opened waits, ends or reports.

## Change a project's settings

To change a project's settings, a person asks their bot in the app: see [Project settings](settings-project.md). A session you make yourself gets the same two tools only when it is named after a bot's chat, `bot-` and the bot's id:

```sh
operad serve token --project greeter --session bot-helper
```

- `read_project_settings` gives the settings in force.
- `propose_settings_change` asks the person, in that bot's chat and the inbox, with the changed lines. **Apply** writes them. A change that loosens a limit is refused: the list is in [Project settings](settings-project.md).

## What it may not do

Go past a failed check, accept files under `acceptByPerson` without the person's words, or write settings without their answer. See [Acceptance](acceptance.md).
