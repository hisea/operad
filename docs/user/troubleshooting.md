# When something does not work

Run `operad doctor` first. It looks at everything the server needs and prints `FAIL` beside what is wrong. The server's own words are in `serve.log` in [the home](server.md).

## The server does not start

- **`… belongs to the earlier operad; move that folder aside before starting this one`**: the home is from the old version. Rename the folder, such as `mv ~/.operad ~/.operad.old`, and start again.
- **`port: 8766 is held by another program`**: stop that program, or use another port with `--port` or `OPERAD_PORT`.
- **A settings file is named**, with a field: correct that field. See [Settings: where each one is](settings.md).
- **An address is refused**: `listen.json` names an address this computer does not have, or one that is not private. See [Pair a phone or another computer](pairing.md).
- **`service: installed, not running`**: read the end of `serve.log`, then `operad serve restart`.

## The app does not find the server

- The desktop app says it cannot find `operad`: package the app again from a terminal where `operad` works. It remembers where the program was then.
- On a phone at home: the phone must be on the same network, and `listen.json` must name the computer's present address.
- On a phone elsewhere: the Tailnet node must be running on both sides, and the address must be the `https://….ts.net` one.
- The app asks to pair again: its token is no longer valid. Run `operad pair` again.

## A task does not go on

The reason is beside the task's state.

- **`queue "…" is full`**: it waits for a place. Raise `places` of that queue, or `sessions` of the agent. See [Agents and queues](queues.md).
- **`queue "…" has no agents`**: the queue is only for commands. Name another for the task.
- **`waiting for tasks: …`**: it comes after those. When one of them was closed, send a message to go on without it.
- **Paused**: a scheduled task. Open it on the **Tasks** page, under **Scheduled**, and press **Resume**.
- **`prepare failed: …`**: a `prepare` command failed. Try it in a fresh clone of the repository.
- **`waiting for acceptance`**: read it and press **Done**. See [Acceptance](acceptance.md).
- **`waiting to merge`**: another task is being merged.
- **`worker node "…" does not answer`**: see [Worker nodes](worker-nodes.md).
- **Checks fail again and again, though the tests pass for you**: a check runs in a fresh copy of the repository. Something that is not committed, or is missing from `prepare`, is not there.

## An agent does not work

- **`agent …: … is not on the PATH`** in `operad doctor`: install the program. If it is installed, run `operad serve install` again from a terminal where the agent works, so that the service finds it too.
- **The agent asks to log in**: start it once in a terminal on the server's computer and log in there.
- **It never starts**: only the agents in `agents.json` are used. See [Agents settings](settings-agents.md).
- **A limit is used up**: the menu bar's panel shows when it resets.

## A bot

- **`Tool server "…" is off: …`**: the line says why. When its tools changed, answer the question in the inbox. See [Tool servers](tool-servers.md).
- **It does not remember something**: it may have proposed it and be waiting for your answer. Look in the inbox. See [Memory and its review](memory.md).
- **It asks too often**: raise its **Access**. See [What an agent may do](access.md).

## Telegram

- **`telegram: off; no token is set`**: put the token in `secrets/telegram.json`.
- **`telegram: on, not connected: …`**: the words after it are Telegram's. A conflict means that another program uses the same token.
- **The bot does not answer you**: your number is not in `users`, or the server was not restarted after the change. See [Telegram](telegram.md).

## Tailscale

- **Stopped**, though the switch is on, with a line about a library: build it with `bash scripts/build-libtailscale.sh`.
- **Needs login**: press **Log in**.
- **`the tailnet node is not running`** on the phone: open the app's settings and switch it on.

## Ask a bot

A bot can read this manual and your tasks. "Why does this task not start?" is a good question.
