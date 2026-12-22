# Install operad

Answers: what operad needs, how it is installed, and how the person gets to a first task.

## What it needs

- [Bun](https://bun.com) and git.
- At least one coding agent, installed and signed in on the same computer: Claude Code, Codex, pi, Grok or Antigravity (agy). operad uses these logins and has none of its own. pi runs inside the server and needs no program of its own.
- For the desktop app: macOS, [Native Shell](https://nsh.dev) (`nsh`) and Rust, to package it. There is no download yet.

## Install the server

From a clone of the repository:

```sh
bun install
bun link
operad serve install
```

`bun link` puts `operad` on the PATH. `operad serve install` runs [the server](server.md) as the user's service, which starts again at login.

## Install the desktop app

```sh
bun scripts/desktop-package.ts --sign "Developer ID Application: <name> (<team>)"
```

Then move `operad.app` from `dist/desktop/` to the Applications folder. `--sign -` signs it for this computer only. For an app that updates itself, make the updater key first: see [Updates](updates.md).

## To a first task

1. Open the desktop app. When no server runs on this computer, it asks once whether to keep operad running here.
2. Press the plus beside **Bots** in the sidebar, give a name, choose an agent and press **Create**.
3. Ask the bot to add a repository. It proposes the folder, the test command and the agent. Nothing changes until the person chooses **Add**.
4. Tell the bot which project and what should change. It opens the tasks.
5. A task that waits for the person is in the **Inbox**. **Done** accepts it; a message sends it back to work.

When the server does not start or answer, `operad doctor` says why: see [When something does not work](troubleshooting.md). A phone needs [an address and pairing](pairing.md).
