# Settings: where each one is

Settings are JSON files. The apps change the ones you need daily; the rest you edit by hand.

## In the home

These are in [the home](server.md), usually `~/.operad`. A file that is not there means every default.

- `bots.json`: your bots, the sizes of their memory, and the wiki's folder. The desktop app's **New bot** and each bot's settings change it. See [Bots settings](settings-bots.md).
- `mcp-secrets.json`: the secrets of tool servers. The app writes it when you add a tool server. See [Bots settings](settings-bots.md).
- `agents.json`: the agents and their limits. See [Agents settings](settings-agents.md).
- `projects.json`: your projects and their folders. A bot adds and removes them when you agree. See [Server settings](settings-server.md).
- `listen.json`: the addresses the server answers on.
- `tailnet.json`: the server's Tailnet node. The switch in the desktop app's **Settings** changes it.
- `telegram.json`: who may write from Telegram, and to which bot.
- `desktop-updates.json`: where the desktop app's updates come from.

The last four are in [Server settings](settings-server.md) too.

## In a project

`.operad/project.json` in the repository: checks, queues, review and acceptance. No page of the apps changes it. See [Project settings](settings-project.md).

## In the apps

- The desktop app keeps its own choices in `desktop.json`: language, theme, fonts, notifications and the look of the window. Its **Settings** page changes them. See [Desktop app settings](settings-desktop.md) and [Theme files](settings-theme.md).
- The iPhone app keeps its choices on the phone and has no file: see [The iPhone app](iphone.md).

## When a change counts

- `bots.json`, `agents.json`, `projects.json`, `tailnet.json` and each `.operad/project.json`: at once, without a restart. Work that is running goes on as it began.
- `listen.json` and `telegram.json`: after `operad serve restart`.
- `desktop-updates.json`: at the next merge or start of the server.
- `desktop.json`, when you edit it by hand: at the next start of the app.

A file with a mistake is not used: the server keeps the settings it had, and `operad doctor` says what is wrong and where.

## How to read the lists

Each setting is one line: its name, the kind of value, what counts when you leave it out, what is allowed, and what it does. A name in angle brackets is one you choose: `bots.<bot>.agent` is the `agent` of any bot. `[]` means each entry of a list.

`$OPERAD_HOME` in the lists means the home.
