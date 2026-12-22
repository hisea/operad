# Lead tasks from your own agent session

A bot can open tasks and follow them. An agent session of your own, for example Claude Code in your terminal, can do more through operad's MCP tools: open reviews, accept tasks and dismiss findings.

## Connect it

Make a token for the session. It is shown once and works for the projects you name:

```sh
operad serve token --project greeter
```

The session is called `greeter-lead` unless you give `--session <name>`. Then add the server to Claude Code:

```sh
claude mcp add --transport http operad http://127.0.0.1:8766/mcp --header "Authorization: Bearer <token>"
```

An agent that cannot use MCP over HTTP starts a small bridge instead. Put the token in a file only you can read:

```sh
operad mcp --url http://127.0.0.1:8766/mcp --token-file <file>
```

Instead of a file, the token can be in `OPERAD_TOKEN` and the address in `OPERAD_MCP_URL`.

The repository's `skills/lead` folder is a skill that tells the agent how to lead: how to split work, when to review and when to ask you. Link it into the agent's skills folder.

## Its tools

- `list_projects`, `list_tasks`, `read_task` and `list_inbox` read.
- `open_task` opens a task: what to do, what it comes after, when it starts, its queue, model and checks. `open_review` opens a review of one.
- `reply_to_task`, `rename_task`, `move_task_to_front`, `run_checks_again` and `close_task` steer it.
- `accept_task` accepts one, when the project's `openerMayAccept` allows it, or when it passes on your own words.
- `answer_question` passes on your answer to a question a task asked.
- `report_on_task` sends a report of progress, and `dismiss_findings` puts small findings of a review aside.
- `list_scheduled`, `pause_scheduled`, `resume_scheduled`, `run_scheduled_now` and `change_schedule` are for [scheduled tasks](scheduled.md).

The session is told when a task it opened waits, ends or reports.

## Its settings tools

A session named after the project's chat gets two tools more, to explain the project's settings and to propose a change:

```sh
operad serve token --project greeter --session project-greeter
```

- `read_project_settings` gives the settings in force.
- `propose_settings_change` asks you, in the project's chat and the inbox, with the changed lines. **Apply** writes them. A change that loosens a limit is refused.

The agent cannot do what only you may: go past a failed check, accept files under `acceptByPerson`, or write settings without your answer. See [Acceptance](acceptance.md).
