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

`brew upgrade` keeps the service; the app gives it the newer server at its next start. `brew uninstall` removes the app and the service it installed, and leaves `~/.operad`.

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

1. Open the desktop app. When no server runs on this computer, it asks once whether to keep operad running here. The app's first page lists the agents and whether git is there; it checks each agent's own login and keeps no password or key. A program installed or logged in after the server started is found without restarting it.
2. Press the plus beside **Bots** in the sidebar, give a name, choose an agent and press **Create**.
3. Ask the bot to add a repository. It proposes the folder, the test command and the agent. Nothing changes until the person chooses **Add**.
4. Tell the bot which project and what should change. It opens the tasks.
5. A task that waits for the person is in the **Inbox**. **Done** accepts it; a message sends it back to work.

When the server does not start or answer, `operad doctor` says why: see [When something does not work](troubleshooting.md). A phone needs [an address and pairing](pairing.md).
