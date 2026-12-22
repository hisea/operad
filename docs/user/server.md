# The server

The server keeps your bots, tasks and chats, and runs the agents. The apps only show what it does. There are no commands for daily work; `operad` has only what must work when no app is there.

## Start and stop

- `operad serve install` runs it as your user's service. It starts again when you log in. This is the usual way.
- `operad serve uninstall` removes that service.
- `operad serve restart` restarts the installed service.
- `operad serve stop` stops the server.
- `operad serve` runs it in the terminal, until you press Ctrl+C.

Tasks that were running go on after a restart.

## Other commands

- `operad doctor` says why the server does not start or answer.
- `operad pair` shows the code for a phone: see [Pair a phone or another computer](pairing.md).
- `operad serve token` makes a token for an agent session: see [Lead tasks from your own agent session](lead.md).
- `operad serve join-code` and `operad node` are for [worker nodes](worker-nodes.md).
- `operad serve rename-project` renames or moves a [project](projects.md).
- `operad mcp` connects an agent that cannot use MCP over HTTP: see [Lead tasks from your own agent session](lead.md).

## The home

The server keeps everything in one folder, the home: `~/.operad` unless you choose another. It answers on port 8766.

- `--home <folder>` and `--port <number>` choose others for one command.
- `OPERAD_HOME` and `OPERAD_PORT` do the same from the environment.

In the home are the [settings files](settings.md) and:

- `store.sqlite`: tasks, chats and their history. Do not edit it.
- `bots/`, `profile.md`, `wiki/` and `memory-backups/`: see [Bots](bots.md), [Memory and its review](memory.md) and [The wiki](wiki.md).
- `attachments/`: files sent in chats.
- `logs/<project>/`: the output of prepare, checks and merges.
- `secrets/`: the Telegram token and the updater key. Only your account may read it.
- `serve.log`: what the installed server says.

To back up operad, stop the server and copy the whole folder.

A `~/.operad` left by the earlier operad is refused. Move it aside first.

## doctor

`operad doctor` prints one line for each thing it looks at, `ok` or `FAIL`, and exits 1 when one fails. It changes nothing, and works whether the server runs or not. It looks at:

- the home, its data and the open tasks;
- each settings file, and names what is wrong in it;
- the Tailnet node and Telegram;
- each bot's folder and memory;
- each agent: whether its program is found;
- each project: its folder, its settings, its steps and its brief;
- the port, and whether the service is installed and running.

What to do about a line is in [When something does not work](troubleshooting.md).
