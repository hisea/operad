# Settings: where each one is

Answers: which file holds a setting, who may change it, when a change counts, and how the lists of settings are read.

A file that is not there means every default. A file with a mistake is not used: the server keeps the settings it had, and `operad doctor` says what is wrong and where.

## In the home

The home is `~/.operad`, or the folder `OPERAD_HOME` names.

- `bots.json`: the bots, the sizes of their memory, and the wiki's folders. The desktop app writes it from **New bot** and a bot's settings. No agent may write it. Counts at once. See [Bots settings](settings-bots.md).
- `mcp-secrets.json`: the secrets of tool servers. The desktop app writes it. No agent may read or write it. See [Bots settings](settings-bots.md).
- `agents.json`: the agents and their limits. Edited by hand. Counts at once. See [Agents settings](settings-agents.md).
- `projects.json`: the projects and their folders. A bot adds and removes them when the person agrees. Counts at once. See [Server settings](settings-server.md).
- `listen.json`: the addresses the server answers on. Edited by hand. Counts after `operad serve restart`. See [Server settings](settings-server.md).
- `tailnet.json`: the server's Tailnet node. The switch in the desktop app's **Settings** changes it. Counts at once. See [Server settings](settings-server.md).
- `telegram.json`: who may write from Telegram, and to which bot. Edited by hand. Counts after `operad serve restart`. See [Server settings](settings-server.md).
- `desktop-updates.json`: where the desktop app's updates come from. Edited by hand. Counts at the next merge or start of the server. See [Server settings](settings-server.md).

## In a project

`.operad/project.json` in the repository: checks, queues, review and acceptance. Edited by hand, or by a proposal the person applies. No page of the apps changes it. Counts at once; its kinds count for tasks opened after the change. See [Project settings](settings-project.md).

Work that is running goes on as it began.

## In the apps

- `desktop.json`: the desktop app's language, theme, fonts, notifications and window. Its **Settings** page writes it. After an edit by hand it counts at the next start of the app. See [Desktop app settings](settings-desktop.md) and [Theme files](settings-theme.md).
- The iPhone app has no file: see [The iPhone app](iphone.md).

## How to read the lists

Each setting is one line: its name, the kind of value, its default, what is allowed, and what it does. A name in angle brackets stands for a chosen one: `bots.<bot>.agent` is the `agent` of any bot. `[]` means each entry of a list. `$OPERAD_HOME` means the home.
