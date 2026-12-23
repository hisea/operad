# Install operad

Answers: what operad needs, how it is installed, and how the person gets to a first task.

## Two ways to install

- The app (a Mac with Apple Silicon): one download that carries the server. No clone, Bun, `nsh` or Rust.
- From source: a clone of the repository, for Linux and Intel Macs, or to work on operad itself.

Both need git, and at least one coding agent signed in on the same computer: Claude Code, Codex, pi, Grok or Antigravity (agy). operad uses these logins and has none of its own. pi runs inside the server and needs no program of its own.

## Install the app

It needs macOS 14 or newer. Download the disk image from the [latest release](https://github.com/hisea/operad/releases/latest), or run `brew install --cask hisea/tap/operad`, which also puts `operad` on the PATH.

1. Move `operad.app` to the Applications folder and open it.
2. It asks once whether to keep operad running on this computer. Say yes.

The app copies its server to `~/Library/Application Support/io.operad.desktop/server/` and the server runs from there, so the app can be moved or replaced while the server runs. A newer app copies its newer server and restarts it. A server that was installed from source is never changed by the app.

The app [updates itself](updates.md), and `brew upgrade` leaves it alone. `brew uninstall` removes the app and the service it installed, and leaves `~/.operad`.

For `operad` in a terminal without brew, link the program the app holds into a folder the shell looks in:

```sh
ln -s /Applications/operad.app/Contents/Resources/bin/operad /usr/local/bin/operad
```

## Install from source

It needs [Bun](https://bun.com) too. From a clone of the repository:

```sh
bun install
bun link
operad serve install
```

`bun link` puts `operad` on the PATH. `operad serve install` runs [the server](server.md) as the user's service, which starts again at login.

The desktop app of this way runs that `operad`. It needs macOS, [Native Shell](https://nsh.dev) (`nsh`) and Rust to package it:

```sh
bun scripts/desktop-package.ts --sign "Developer ID Application: <name> (<team>)"
```

Then move `operad.app` from `dist/desktop/` to the Applications folder. `--sign -` signs it for this computer only. For an app that updates itself, make the updater key first: see [Updates](updates.md).

### Make a release of the app

On a Mac with Apple Silicon, with the tailscale library built (`bash scripts/build-libtailscale.sh darwin-arm64`, which needs Go):

```sh
bun scripts/desktop-package.ts --release --sign "Developer ID Application: <name> (<team>)"
```

The result in `dist/desktop/` carries the server and Bun. The published download is made and checked by `bun scripts/release.ts`, as the repository's contributing notes say.

## To a first task

1. Open the desktop app. When no server runs on this computer, it asks once whether to keep operad running here.
2. With no bot and no project yet, the app shows **Get started**. Its list **Agents** says of each agent the server uses whether it is **Logged in**, **Needs login** or **Not installed**. operad uses each agent's own login and keeps no password and no key.
   - **Log in** opens the **Terminal** page and runs the agent's own login command there. The row changes by itself once the login is done. When the server is on another computer there is no **Log in**: the row gives the command to copy and run there.
   - An agent that is not installed has its install command with **Copy**. Run it in Terminal, then come back. pi comes with operad.
   - When git is missing, the page says so, on a Mac with the command that installs it.
3. Make the first bot. Once an agent is logged in, **New bot** on the same page already holds a name, **Assistant**, and that agent: press **Create**, or change either first. The bot's chat opens. Its access, folder and the rest are those of a new bot that nothing was chosen for. **Skip** leaves the page instead; it does not come back once skipped, or once there is a bot or a project. The same list is in **Settings**, under **Agents**.
4. Ask the bot to add a project: give it the folder. It proposes the folder, the test command and the agent. Nothing changes until the person chooses **Add**. The new chat's row **Add a project** starts that message ([Bots](bots.md)).
5. Tell the bot which project and what should change. It opens the tasks.
6. A task that waits for the person is in the **Inbox**. **Done** accepts it; a message sends it back to work.

When the server does not start or answer, `operad doctor` says why: see [When something does not work](troubleshooting.md). A phone needs [an address and pairing](pairing.md).
