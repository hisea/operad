# Quickstart

## What you need

- [Bun](https://bun.com) and git.
- At least one coding agent, installed and signed in: Claude Code, Codex, pi, Grok, Antigravity (agy) or radian. operad uses your own agents and logins. pi runs inside the server and needs no program of its own.
- For the desktop app: macOS, [Native Shell](https://nsh.dev) (`nsh`) and Rust, to package it. There is no download yet.

## Install

From a clone of the repository:

```sh
bun install
bun link
operad serve install
```

`bun link` puts `operad` on your PATH. `operad serve install` runs [the server](server.md) as your user's service, so it goes on after you close the terminal and starts again when you log in.

Package the desktop app and move `operad.app` from `dist/desktop/` to your Applications folder:

```sh
bun scripts/desktop-package.ts --sign "Developer ID Application: <name> (<team>)"
```

`--sign -` signs it for this computer only. To let the app update itself, make the updater key first: see [Updates](updates.md).

## First steps

1. **Open the desktop app.** When no server runs on this computer, it asks once whether to keep operad running here.
2. **Make a bot.** Press the plus beside **Bots** in the sidebar, give the bot a name, choose its agent and press **Create**. See [Bots](bots.md).
3. **Add a project.** Ask the bot to add your repository. It proposes the folder, the test command and the agent. Nothing changes until you choose **Add**. See [Projects](projects.md).
4. **Say what you want done.** Tell the bot which project and what should change. It opens the tasks. See [Tasks](tasks.md).
5. **Accept the result.** A task that waits for you is in the **Inbox**. Read it, reply with changes, or press **Done**. See [Acceptance](acceptance.md).

If the server does not start or answer, run `operad doctor`: it says why. See [When something does not work](troubleshooting.md).

To use operad from your phone, see [The iPhone app](iphone.md) and [Pair a phone or another computer](pairing.md).
