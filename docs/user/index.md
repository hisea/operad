# operad user manual

Answers: which page holds what. Bots, and sessions that lead tasks, find pages with `search_manual` and read them with `read_manual`; no app shows them.

"The person" is the one operad works for. Names in bold are written in the apps exactly so. Names in code marks are files, settings, commands or texts.

## The apps

- [Install operad](quickstart.md): what is needed, the install commands, and the way to a first task.
- [The desktop app](desktop.md): what each page, menu and button of it does.
- [The iPhone app](iphone.md): what it can do, what only the desktop app can, and its settings.
- [Notifications](notifications.md): when the Mac shows one, and why one may not come.
- [Telegram](telegram.md): connect it, who may write, and what comes there.
- [Updates](updates.md): how the desktop app, the server and the others get a new version.

## Bots

- [Bots](bots.md): make one, what it can do, its topics and its folders.
- [What an agent may do](access.md): the three access levels, what is always refused and what always asks.
- [Memory and reflecting](memory.md): what a bot remembers, how that changes, `/reflect`, and Dreaming, which tidies it at night.
- [The wiki](wiki.md): the notes all bots share, and who may write where.
- [Scheduled tasks](scheduled.md): make, change, pause and end work that repeats or starts at a time.
- [Tool servers](tool-servers.md): give a bot tools of other makers, and their secrets.

## Projects and tasks

- [Projects](projects.md): add, remove, rename or move a repository, and its brief.
- [Tasks](tasks.md): the states, the steps, the buttons and what a message does.
- [Today](today.md): what happened today in each project, what waits for the person, and what a check or a review sent back.
- [Agents and queues](queues.md): which agents work, how many at once, and why a task waits.
- [Checks](checks.md): the commands a task must pass, and what happens when one fails.
- [Review](review.md): turn on automatic reviews, and what each result leads to.
- [Acceptance](acceptance.md): who may say that a task is done, and how it is merged.
- [Kinds and chains](chains.md): tasks that go through steps the project names.
- [Triggers](triggers.md): a command run by the clock opens a task for each new thing it lists, such as a new issue.
- [Worker nodes](worker-nodes.md): run checks and the agents claude and pi on another machine.
- [Lead tasks from an agent session](lead.md): connect one, and its tools.

## The server

- [The server](server.md): start, stop, its commands, its folder and its files.
- [Pair a phone or another computer](pairing.md): addresses, tokens and Tailscale.
- [When something does not work](troubleshooting.md): what a message means and what to do.

## Every setting

- [Settings: where each one is](settings.md): the files, who changes them and when a change counts.
- [Bots settings](settings-bots.md): `bots.json` and `mcp-secrets.json`.
- [Agents settings](settings-agents.md): `agents.json`, and the tools of agy.
- [Project settings](settings-project.md): `.operad/project.json`, and what an agent may not propose.
- [Server settings](settings-server.md): `projects.json`, `listen.json`, `tailnet.json`, `telegram.json`, `desktop-updates.json`, `access-grants.json`, `node.json` and the environment.
- [Desktop app settings](settings-desktop.md): `desktop.json` and what in the app changes it.
- [Theme files](settings-theme.md): write a theme, and every token with the values it takes.
