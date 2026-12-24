# When something does not work

Answers: what a message of operad means and what to do about it. Search for the words of the message.

First run `operad doctor`, or `/doctor` in a chat while the server runs: it prints `FAIL` beside what is wrong. The server's own words are in `serve.log` in the home (`~/.operad`).

## The server does not start

- `… belongs to the earlier operad; move that folder aside before starting this one`: rename the folder, such as `mv ~/.operad ~/.operad.old`, and start again.
- `port: 8766 is held by another program`: stop that program, or use another port with `--port` or `OPERAD_PORT`.
- A line names a settings file and a field: correct that field. See [Settings: where each one is](settings.md).
- A line names an address: `listen.json` has one this computer does not have, or one that is not private. See [Pair a phone or another computer](pairing.md).
- `service: installed, not running`: read the end of `serve.log`, then `operad serve restart`.

## An app does not find the server

- An app packaged from source cannot find `operad`: package the app again from a terminal where `operad` works. It remembers where the program was then.
- On a phone at home: the phone must be on the same network, and `listen.json` must name the computer's present address.
- On a phone elsewhere: the Tailnet node must be running on both sides, and the address must be the `https://….ts.net` one.
- The app asks to pair again: its token is no longer valid. Run `operad pair` again.

## A task does not go on

The reason is beside the task's state.

- `queue "…" is full`: it waits for a place. Raise `places` of that queue in `.operad/project.json`. See [Agents and queues](queues.md).
- `queue "…" has no agents`: the queue is only for commands. Name another for the task.
- `queue "default" has no agents`: it also comes with no `agents.json`, when none of the agents is installed and logged in, or the server is still asking them. Install one or log in to it; the task then starts by itself.
- `waiting for tasks: …`: it comes after those. When one of them was closed, a message to the task means: go on without it.
- Paused: a scheduled task. Open it on the **Tasks** page, under **Scheduled**, and press **Resume**.
- `prepare failed: …`: a `prepare` command failed. Try it in a fresh clone of the repository.
- `waiting for you to accept the task`: the person reads it and presses **Done**. See [Acceptance](acceptance.md).
- `waiting for you to approve the … link`: the person approves that step with **Done**. See [Kinds and chains](chains.md).
- `waiting to merge`: another task is being merged.
- `worker node "…" does not answer`, or `… runs only the agents claude and pi`: see [Worker nodes](worker-nodes.md).
- Checks fail again and again, though the tests pass for the person: a check runs in a fresh copy of the repository. What is not committed, or missing from `prepare`, is not there.

## An agent does not work

- `agent …: … is not on the PATH` in `operad doctor`: install the program. The server looks on the PATH of its service and in the usual folders of your home, such as `~/.local/bin`, also for a program installed after it started. If the program is in another folder, run `operad serve install` again from a terminal where the agent works, so that the service finds it too.
- It asks to log in: start it once in a terminal on the server's computer and log in there.
- It never starts: with an `agents.json`, only the agents it names are used. See [Agents settings](settings-agents.md).
- `… did not continue the session …; it answered with …`: asked to go on in an earlier session, the agent opened another one. The run fails and nothing is sent to it. The chat keeps its session, and operad opens no new one in its place.
- A usage limit is used up: the panel of the desktop app's menu bar shows when it resets.

## A bot

- `Tool server "…" is off: …`: the line says why. When its tools changed, the inbox has a question about it. See [Tool servers](tool-servers.md).
- It does not remember something: its proposal may wait in the inbox. See [Memory and reflecting](memory.md).
- It asks too often: raise its **Access**. See [What an agent may do](access.md).

## Telegram

- `telegram: off; no token is set`: put the token in `secrets/telegram.json`.
- `telegram: on, not connected: …`: the words after it are Telegram's. A conflict means that another program uses the same token.
- The bot does not answer: the user id is not in `users`, or the server was not restarted after the change. See [Telegram](telegram.md).

## Tailscale

- The Tailnet node is stopped though the switch is on, with a line about a library: build it with `bash scripts/build-libtailscale.sh`.
- **Needs login**: press **Log in**.
- `the tailnet node is not running` on the phone: switch it on in the app's **Settings**, or on **Pair** when the phone is not paired.
