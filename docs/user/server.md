# The server

Answers: how the server is started, stopped and looked at, what each `operad` command does, and what is in the home folder.

The server keeps the bots, tasks and chats and runs the agents. The apps only show what it does.

## Start and stop

- `operad serve install` runs it as the user's service, which starts again at login. This is the usual way.
- `operad serve uninstall` removes that service.
- `operad serve restart` restarts the installed service. Tasks that were running go on.
- `operad serve stop` stops the server.
- `operad serve` runs it in the terminal, until Ctrl+C.

## Other commands

- `operad doctor` says why the server does not start or answer. `/doctor` in a chat asks the running server for the same checks.
- `operad pair` shows the code for a phone: see [Pair a phone or another computer](pairing.md).
- `operad serve token` makes a token for an agent session, and `operad mcp` connects one that cannot use MCP over HTTP: see [Lead tasks from an agent session](lead.md).
- `operad serve join-code` and `operad node` are for [worker nodes](worker-nodes.md).
- `operad serve rename-project` renames or moves a [project](projects.md).

## The home

Everything is in one folder, the home: `~/.operad`, and the server answers on port 8766. `--home <folder>` and `--port <number>` choose others for one command; `OPERAD_HOME` and `OPERAD_PORT` do the same from the environment. In it are the [settings files](settings.md) and:

- `store.sqlite`: tasks, chats and their history. Never edit it.
- `bots/`, `profile.md` and `memory-backups/`: see [Memory and reflecting](memory.md).
- `wiki/`: see [The wiki](wiki.md).
- `attachments/`: files sent in chats.
- `logs/<project>/`: the output of prepare, checks and merges.
- `secrets/`: the Telegram token and the updater key. Only the person's account may read it.
- `serve.log`: what the installed server says.

A backup is a copy of the whole folder, made while the server is stopped. A `~/.operad` left by the earlier operad is refused: move it aside first.

## doctor

`operad doctor` prints one line for each thing it looks at, `ok` or `FAIL`, and exits 1 when one fails. It changes nothing, and works whether the server runs or not. It looks at the home and its data, each settings file, the Tailnet node, Telegram, each bot's folder and memory, each agent's program, each project's folder, settings, steps and brief, the port and the service, the version that runs and since when, and the disk taken by the store, the logs and kept work trees with the free space of that disk. Paths under the home are shown with `~`. What to do about a line is in [When something does not work](troubleshooting.md).

`GET /v1/doctor` gives the same checks from the same functions, and the read-only tool `doctor` gives bots and sessions that lead tasks the same answer (a task's agent has no `doctor` tool). Each check has a stable code, its state (`ok`, `off` or `failed`), the line the command prints, its English detail and its values as fields, so an app can word it in the person's language. Inside the running server the port and that a server runs are answered by the server itself. Checks that start a program have a time limit and run side by side, the last answer is kept for a short time and says `ageMs`, and two requests at once make one run. Sizes are kept for a short time, so a request does not walk big folders each time. No check asks a model or spends allowance, and an answer or log never holds a token, a key, an account's address or the content of a settings file.
