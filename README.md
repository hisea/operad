<p align="center"><b>English</b> · <a href="README.zh-CN.md">中文</a></p>

<p align="center">
<img alt="operad" src="docs/assets/logo-light.png#gh-light-mode-only" width="320">
<img alt="operad" src="docs/assets/logo-dark.png#gh-dark-mode-only" width="320">
</p>

<p align="center"><b>Your bots and your coding agents, from your desktop and your phone.</b><br>
A server on your own computer keeps bots that remember, and gets tasks in your projects coded, checked and merged.</p>

<p align="center"><a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue"></a></p>

<p align="center"><img alt="The operad desktop app: a project with three tasks that wait for you, each coded, checked and reviewed" src="docs/assets/desktop.png" width="820"></p>

---

operad does four things for one person:

- **Bots.** A bot is a chat that does not end. It has its own memory, shares a wiki (the knowledge base) with your other bots, and can run work on a schedule.
- **Tasks in a project.** You tell a bot what you want in a project; it splits the work into tasks, follows them and gets them merged.
- **Any coding agent.** Claude Code, Codex, pi, Grok and Antigravity (agy). A chat, a bot or a task names the agent it runs on.
- **Desktop and phone.** Both are apps for the one server on your computer. No cloud service sits between them.

There is no command line for daily work ([ADR 0001](docs/adr/0001-direction.md), [ADR 0002](docs/adr/0002-core-boundary.md)).

## Install

On a Mac with Apple Silicon and macOS 14 or newer, download the disk image from the [latest release](https://github.com/hisea/operad/releases/latest) and move operad to Applications, or:

```sh
brew install --cask hisea/tap/operad
```

Open the app: it brings its server. You also need git and at least one of the agents above, installed and signed in: operad uses your own agents and logins. `brew uninstall` removes the app and the service it installed, and leaves your data in `~/.operad`.

### From source

For Linux and Intel Macs, or to work on operad. You need [Bun](https://bun.com) too; the desktop app needs macOS and [Native Shell](https://nsh.dev) (`nsh`) with Rust to package it. From a clone of this repository:

```sh
bun install
bun link                          # puts `operad` on your PATH
operad serve install              # runs the server as your user's service
bun scripts/desktop-package.ts --sign "Developer ID Application: <name> (<team>)"   # into dist/desktop/
```

Move `operad.app` to `/Applications`. The app is signed with your own Developer ID and updates itself from your server; before you package it for the first time, follow [Install and update the desktop app](docs/dogfood.md#install-and-update-the-desktop-app) to make your updater key and turn updates on.

If the server does not start or answer, `operad doctor` says why. A `~/.operad` left by the earlier operad is refused; move it aside first.

**Phone.** Build the iPhone app on a Mac with Xcode and Native Shell (`nsh`), by the steps in [`ios/`](ios/README.md), then run `operad pair --url <address the phone reaches>` and scan the code. By default the server answers only on its own computer: for the home network, [give it an address](CONTRIBUTING.md#addresses); away from home, build its library once with `bash scripts/build-libtailscale.sh` (Go needed), turn on the server's Tailnet node ([Tailscale](https://tailscale.com)) and pair with its `https://…ts.net` address.

## Quickstart

1. **Open the desktop app.** If no server is running it asks to keep operad running on this computer.
2. **Make a bot** with **New bot**: give it a name and pick its agent.
3. **Add a project.** Ask the bot to add your repository. It proposes the folder, the test command and the agent; nothing changes until you choose **Add**.
4. **Say what you want done.** Open the project, press the button that asks your bot, and write it. The bot opens the tasks.
5. **Accept the result.** When a task waits for you it is in the inbox: read it, reply with changes, or press **Done**.

## How it works

A task is a chat with an end:

1. **Code.** The agent works in the task's own git worktree and commits there.
2. **Checks.** The project's check commands run. A failure sends the task back to work.
3. **Review.** If the project has a review setting, an agent reads the change. Major findings send the task back, up to a limit. Any of the agents can review.
4. **Merge.** You accept the task and it is merged. Nothing merges with failing checks unless you say so yourself. If you authorised it beforehand, the agent that opened the task may accept it, and in a project with a review setting a clean review merges by itself.

Each task is in a queue. A queue names the agents that work on it and how many of its tasks run at once; a task that cannot start yet says why. A task can also start at a set time or repeat.

## Where you use it

- **Desktop app.** The inbox, tasks, bots, projects, the wiki and a terminal.
- **iPhone app.** The inbox, tasks, bots and projects, with the same chats.
- **Telegram.** Talk to a bot and answer what is in the inbox.
- **Claude Code.** Any agent session with operad's MCP tools can lead a project's tasks, with the [lead skill](skills/lead/SKILL.md). See [how to connect it](docs/dogfood.md#make-a-token-and-add-the-mcp-server-to-claude-code).

## Documentation

- [User manual](https://operad.io/docs/)
- [Reference for agents](docs/user/index.md): every setting and rule, which bots and leads look up.
- [Architecture decision records](docs/adr/): the decisions in force.
- [docs/backlog/](docs/backlog/): intended work and open questions.
- [docs/dogfood.md](docs/dogfood.md): running this repository's own development on operad.
- [CONTRIBUTING.md](CONTRIBUTING.md): layout, project settings, the check, addresses.

## Status

operad is in development. It is a rewrite of [operad-io/operad](https://github.com/operad-io/operad) and has replaced it for its own daily work ([plan](docs/backlog/rewrite.md)). Expect rough edges and changes.

## License

MIT, see [LICENSE](LICENSE).
