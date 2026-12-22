# Dogfooding this repository on operad

This is how to run this repository's own development on the server. The server
keeps its home in `~/.operad` on port `8766`. The earlier operad used the same
folder name (and port `8765`): a folder that still has its layout (a
`config.json` and none of this server's files) is refused by `serve` and
`doctor`. Move it aside first, for example `mv ~/.operad ~/.operad.backup-<date>`.

## What the repository already has

- `.operad/project.json` on the new format: prepare `bun install`, check
  `bash scripts/verify.sh` (which runs the checks of the parts the change
  touches; a server change runs light and heavy tests in parallel processes,
  with `test/heavy/serve-launchd.test.ts` in a serial step after them;
  `test/agents/*/real-*.test.ts` are not in the check, including with
  `OPERAD_CHECK_ALL=1`, and run by hand with `bun run test:real`; a change
  under `src/agents/<agent>/` should be followed by `bun run test:real` by the
  person or the lead, by hand), a `default` queue with `pi`,
  a `review` queue with `claude`, and `doneBy: "accept"` with
  `openerMayAccept: true` so a lead may accept after a clean review. `remote:
  null` keeps merges on the local `main`. A project may set `checksQueue` to a
  queue (one with no agents is valid, for example `"checks": { "places": 1 }`)
  to bound how many of its check commands that name no queue of their own run at
  once; this repository sets it to `checks`. A queue may also name a `workerNode`: the name a worker node
  joined the server with (`operad serve join-code --node <name>` on the
  server's machine, then `operad node join` on the node, whose daemon dials the
  server). A queue that names one runs the checks that use it on that worker
  node, through its daemon, in the daemon's folder (`~/.operad-node/work`);
  the agents of tasks and reviews in such a queue run there too, so it may list
  only the agent `pi`, which must be installed and signed in on the node; the node's tree is prepared
  with the project's `prepare`, and what an agent did comes back to the task's work tree on the server's machine;
  a queue that names none runs on the server's machine. An entry of `checks` may also name its own queue, one with
  no agents (`{ "run": "bash scripts/verify.sh server", "queue": "linux" }`);
  entries that name none use `checksQueue`. A check runs each entry on its own
  queue's machine, entries of different queues side by side except on the
  server's machine, where entries share the task's one tree and take turns; on a
  worker node each place has its own tree, so entries there run side by side. It
  passes only when every entry passed. `bash scripts/verify.sh server` runs the server part
  (install, type check, the lint of what needs no nsh, the server suite without the tests that need a
  Mac) and `bash scripts/verify.sh apps` runs install, the lint of the nsh folders, the desktop and phone
  checks and the tests that need a Mac; a missing nsh or cargo fails the apps
  part. With no part it runs both, as before. This repository runs the server
  part in its `linux` queue, on the worker node of that name, and the apps part
  in `checks` on the server's machine.
- `skills/lead/SKILL.md` for the session that leads tasks over MCP.
- `bun scripts/stress.ts <test files or folders...> [--times N] [--parallel P]`
  repeats test files (20 times by default) with `bun test --rerun-each` and
  prints each file's runs, failures and each failed test's first error. A test
  that failed once and passed on rerun is a bug until shown otherwise: run it
  here 50 times. It is not part of the check.
- `.operad/brief/work.md` and `.operad/brief/review.md` for this repository:
  the brief the server adds to each task's first message. A project with none
  gets the server's defaults, which are then committed with the project.
- The old `.operad/dev.json` is still there for the old system; the new server
  reads `.operad/project.json` and ignores `dev.json`.

## The home and the agents

Task prepare, check and merge logs are written under the server's home, in
`logs/<project>/`, where `<project>` is the name in `projects.json`; a project
checkout needs no ignore rule for them. Old `.operad/logs/` folders left in a
project checkout are no longer used and can be removed by hand.

Make the new home and register this repository in `$HOME/.operad`:

```sh
mkdir -p ~/.operad
cat > ~/.operad/projects.json <<'JSON'
{
  "projects": {
    "operad": { "path": "<path to this repository>" }
  }
}
JSON
```

Give the home its agents and their models. This is the new form of the old
`workers` and `reviewer` settings: `sessions` is the machine-wide limit,
`model` is what every session of that agent runs:

```sh
cat > ~/.operad/agents.json <<'JSON'
{
  "agents": {
    "pi": {
      "sessions": 3,
      "wallTimeSecs": 7200,
      "stallSecs": 900,
      "model": "opencode-go/deepseek-v4.1-flash"
    },
    "claude": {
      "sessions": 2,
      "wallTimeSecs": 7200,
      "stallSecs": 900,
      "model": "sonnet"
    }
  }
}
JSON
```

The models can instead be left out to use each agent's own default. Only the
agents named in `agents.json` are started; when the file is missing the server
uses `claude`, `pi` and `codex` with their defaults.

## Start the server beside the old one

Run it in the foreground for a first look (from the repository):

```sh
bun bin/operad.ts serve --home ~/.operad --port 8766
```

Or set the same values in the environment:

```sh
OPERAD_HOME=~/.operad OPERAD_PORT=8766 bun bin/operad.ts serve
```

Check the home before or while it runs:

```sh
OPERAD_HOME=~/.operad OPERAD_PORT=8766 bun bin/operad.ts doctor
```

For a server that outlives the terminal, install it as the user's service:

```sh
bun bin/operad.ts serve install --home ~/.operad --port 8766
```

`serve stop` stops that server; `doctor` says which setting or port stopped it
from starting.

## Reach the server from a phone on the home network

By default the server answers only on 127.0.0.1, this computer. To test the
iPhone app over the home network, write the addresses the server listens on in
`~/.operad/listen.json` (its schema is `src/connection/listen.schema.json`):

```json
{ "addresses": ["192.168.1.20"] }
```

The server always keeps 127.0.0.1. Any other address must be a loopback or
private address of this computer (loopback, 10.x.x.x, 172.16 to 172.31.x.x,
192.168.x.x or fc00::/7); the server refuses to start on `0.0.0.0`, `::`, a
public address or an address this computer does not have, and says which. Every
address uses the same port. Terminals work only from this computer, and every
other request needs its token as before. With a private address set,
`bun bin/operad.ts pair` shows a code for the first private address (when there
are several; it says which); `--url` still wins.

## Make a token and add the MCP server to Claude Code

A token belongs to one session and one or more projects, is shown once, and
only its hash is stored. Make one for the lead session of `operad`:

```sh
TOKEN=$(bun bin/operad.ts serve token --home ~/.operad --project operad --session lead)
```

The default session id is `<project>-lead`; pass `--session` to name another.
Give the token only to the session that needs it.

Add the server to a Claude Code session over HTTP:

```sh
claude mcp add --transport http operad http://127.0.0.1:8766/mcp \
  --header "Authorization: Bearer $TOKEN"
claude mcp get operad
```

Or, when the agent cannot reach MCP over HTTP, use the stdio bridge; put the
token in a file outside the repository with mode 600, never in the arguments:

```sh
printf '%s\n' "$TOKEN" > ~/.operad/lead.token
chmod 600 ~/.operad/lead.token
claude mcp add operad -- \
  bun "$PWD/bin/operad.ts" mcp \
  --url http://127.0.0.1:8766/mcp --token-file ~/.operad/lead.token
```

Make the lead skill available to that Claude Code session by linking the
repository's skill into the session's skills folder:

```sh
mkdir -p ~/.claude/skills
ln -sfn "$PWD/skills/lead" ~/.claude/skills/lead
```

Then start a Claude Code session in `~/Code/operad`. Ask it to use the
`lead` skill, list the project's tasks and inbox items, and lead the work
through the operad tools. The server also opens an event stream on the same
URL: tasks the session opened report pending, done, closed and reports as
channel messages.

## Rename the project or move its folder

The home keeps the project's id (its key in `projects.json`) and its folder in
many places: the tasks, the project's chat and its history, the chats and kept
work trees in the folder, the tokens, the check records, the log folder
`logs/<project>/`, the project chat's attached files and `worker-nodes.json`. Changing `projects.json` by hand leaves them behind. Stop
the server first (`serve uninstall` when it is installed, else `serve stop`);
the command refuses while one runs. Then, with the folder still where it was:

```sh
bun bin/operad.ts serve rename-project <old id> <new id> --path <new folder> --home ~/.operad
```

It copies `store.sqlite` beside it first and prints where, moves everything in
one go, and prints how many of each kind it moved. Run again, it changes
nothing. Without `--path` only the id moves; give the same id twice with
`--path` to move only the folder. It does not move the folder itself, git's
work trees, the GitHub remote, the lead skill's link or the MCP server in
Claude's settings: it prints those steps at the end (`mv`, `git worktree
repair`, `ln -sfn … ~/.claude/skills/lead`, a new token, `claude mcp remove`
and `claude mcp add`, and `serve install` from the new folder).

## Ask about and change the project's settings

There is no settings page. Ask the project's own chat, or a bot that works on
the project, and it answers from the settings in force ("how does an image task
go now?", "which queues are there?"); ask it to change one and it proposes the
change. Give the agent of that chat a token whose session is the chat's id, so
the server offers it the two settings tools (`read_project_settings` and
`propose_settings_change`) and no other session gets them:

```sh
TOKEN=$(bun bin/operad.ts serve token --home ~/.operad --project operad --session project-operad)
```

A bot's chat uses `--session bot-<name>`. A proposal writes nothing: the chat
shows a question with the changed lines (and, for a chain, the chain before and
after), and only your answer applies it. The file is changed line by line, so
its formatting and key order stay; the settings watcher takes the change into
force without a restart. If you edit the file between the proposal and your
answer, the proposal is out of date and nothing is written; ask again. A change
that would loosen a limit (`acceptByPerson`, `access`, `openerMayAccept`, the
checks and the merged check, the queue a check names, a person or review link in a chain, review
`rounds`, `doneBy`, a queue's worker node) is refused: edit the file yourself.

## Move a task over

1. Pick one task that is waiting in the old system and has no half-finished
   work running.
2. In the Claude Code session with the lead skill, call `list_projects` and
   `read_task` or read the old task's brief. Open the same task in the new
   server with `open_task`: use project `operad`, copy the title and the
   full brief into `text`, and give any tasks it must wait for in `after`.
   Omit `queue` for the default queue; use `"review"` for a review. A project
   whose settings set `checksQueue` runs each check entry that names no queue of
   its own in that queue's places (an entry that names a queue runs in that
   queue's) and shows `queue "checks" is full` while a check waits for a place. A queue that names a worker node shows `worker node "linux" does not answer` while that node's daemon is not connected, and does not run that entry on the server's machine; the other entries of the check go on.
3. Note the new task id and whether the receipt says it is working or queued.
   If the task needed to keep a dependency in the old system, finish that
   dependency first or open it too and put its new id in `after`.
4. Stop the old task so two workers cannot change the same branch: close it in
   the old system or pause it there. Do not run the old and new task on the
   same checkout at once.
5. Follow the new task with `read_task` and `list_inbox`. The server opens the
   review in the `review` queue itself after the checks pass; the task shows
   `working` at step `review` and stays out of the inbox while the review is
   queued or working. Read the review when it ends, then reply with what to
   change or accept the task when the review's change still matches the task's
   change against main and it has no open major finding. Merging main into the
   task's branch, rebasing it onto main or resolving a conflict without
   changing the task's own lines keeps the review; any other change makes it
   stale. Without a `review` setting, open a review yourself before accepting.

In the new server, a closed task keeps its `work/<id>` branch; continue its
work from that branch. Its clean folder is removed after the task ends; a folder
with uncommitted changes stays.

Move one task first and watch it reach `done`. Then open new work only in the
new server, and move the remaining tasks over one at a time. Keep the old
server untouched until no task is left in it.

## Install and update the desktop app

The desktop app is a packaged, signed `operad.app` in `/Applications`, not a
run from source (`nsh run App.tsx` stays for development only). It updates
itself from this server: after each merge into `main` that changes
`desktop/`, the server builds the update and serves it at
`/updates/desktop/latest.json`, on 127.0.0.1 and the tailnet name alike; the
app checks at its start, when it connects and every hour, downloads what it
finds, checks its signature and then offers "Restart to update" in the menu
bar's menu (a secondary click on the icon). A change to `desktop/native/`,
`desktop/app/nsh.json` or `nsh.lock`, or a new nsh, brings a new whole app;
any other change only the app's code. The app's version is `nsh.json`'s
major and minor with the commit count as its third part (`0.7.1432`).

Packaging by hand, from a commit (HEAD by default), into `dist/desktop/`
(ignored by git):

```sh
bun scripts/desktop-package.ts --sign "Developer ID Application: <name> (<team>)"
```

`--sign -` signs ad hoc, as the tests do. The script signs with the
Hardened Runtime, checks the signature (`codesign --verify --deep --strict`,
the runtime flag, no `get-task-allow`) and writes the update archive beside
the app. Notarization is only for giving the app to someone else and is not
done.

### The first time

1. The updater key, made once and kept only in the home (never printed,
   committed or pasted anywhere), and its public key in `nsh.json`:

   ```sh
   mkdir -p ~/.operad/secrets && chmod 700 ~/.operad/secrets
   nsh keygen ~/.operad/secrets/desktop-updater
   chmod 600 ~/.operad/secrets/desktop-updater.secret
   bun scripts/desktop-package.ts set-key ~/.operad/secrets/desktop-updater.pub
   git diff desktop/app/nsh.json
   ```

   Commit that change of `desktop/app/nsh.json` to `main` (a task, or by
   hand). Keep a copy of `desktop-updater.secret` somewhere safe and offline:
   an app built with this key accepts updates only signed with it.

2. The first package, from `main` with the key, signed with the Developer ID
   (its exact name: `security find-identity -v -p codesigning`):

   ```sh
   git switch main
   bun scripts/desktop-package.ts --sign "Developer ID Application: <name> (<team>)"
   codesign --verify --deep --strict --verbose=2 dist/desktop/operad.app
   codesign -dv dist/desktop/operad.app 2>&1 | grep -E "Authority=Developer ID|flags=.*runtime"
   ```

   macOS may ask once whether `codesign` may use the Developer ID key; choose
   Always Allow, so the server can sign later without asking.

3. Install it in place of the old app (0.6.0, the same id
   `io.operad.desktop`), keeping the old one in the Trash to go back:

   ```sh
   osascript -e 'quit app "operad"'
   mv /Applications/operad.app ~/.Trash/operad-0.6.0.app
   ditto dist/desktop/operad.app /Applications/operad.app
   open /Applications/operad.app
   ```

4. Let the server publish the updates:

   ```sh
   printf '{ "project": "operad", "sign": "Developer ID Application: <name> (<team>)" }\n' > ~/.operad/desktop-updates.json
   ```

   The server reads it at each merge; the next start of the server or the
   next merge publishes the first update. The schema is
   `src/connection/desktop-updates.schema.json`.

### What to check after

- The app opens from Finder and its first-open steps find `operad`: the
  package stored the PATH that found `operad` and `bun` when it was built
  (`launchpath.ts` in `dist/desktop/build/desktop/app/`, or under
  `~/.operad/updates/desktop/work/` for the server's builds), and the app runs
  `operad` with it.
- `curl -s http://127.0.0.1:8766/updates/desktop/latest.json` shows the
  manifest after the first publication; `~/.operad/logs/operad/desktop-updates.log`
  holds the output of the last run, and the server's log says when one failed
  or what is missing (the settings file, the key). The server's runs use the
  server's own PATH: `nsh`, `git`, `codesign` and `rsync` must be on it, and
  the PATH stored in its builds is the folders of `operad` and `bun` on it.
  Signing with the Developer ID asks Apple's timestamp service, so a build
  needs the network.
- After a merge that changes `desktop/`, within the hour (or at the app's
  next start), the menu bar's menu offers "Restart to update", and after it
  the app shows the new build.

## What is not there yet

- Desktop and iPhone apps: the new server has MCP and no fixed pages client
  yet, so daily work goes through an agent session over MCP.
- Telegram is built in: put the bot token in `~/.operad/secrets/telegram.json` and the allowed chat ids and default bot in `~/.operad/telegram.json`; with no token it stays off, and `doctor` says whether it is on and connected. The tailnet node is built in and off by default; build its library with `bash scripts/build-libtailscale.sh` (Go and git needed) and turn it on in the home's `tailnet.json`. A local process that names a listed tailnet address in a single `X-Forwarded-For` header passes the tailnet address check; the token is still required.
- Usage and the menu bar's share-left: usage data is not read or shown yet.
- A command line for daily work: `operad` only has `serve`, `doctor`, `pair`
  (not yet in this build) and the `mcp` bridge; daily work is through the apps,
  MCP tools and skills.
- The old home's data and the switch itself: the two stores are separate and
  nothing is copied from `~/.operad`.
