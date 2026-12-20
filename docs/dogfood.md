# Dogfooding this repository on operad

This is how to run this repository's own development on the new server, beside
the old system, until the switch is complete. The old system keeps its home in
`~/.operad` on port `8765`; the new server defaults to `~/.operad-next` on port
`8766`, so both can run at once without sharing a store.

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
  once; this repository sets it to `checks`. A queue may also name a `workerNode`. The name is one the home
  knows in `worker-nodes.json` (schema: `src/projects/worker-nodes.schema.json`),
  which holds the ssh destination, the folder the node may use, and the path of
  bun there when bun is not on the PATH. A queue that names one runs the
  checks that use it on that worker node; a queue that names none runs on the
  server's machine. An entry of `checks` may also name its own queue, one with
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

Make the new home and register this repository in `$HOME/.operad-next`:

```sh
mkdir -p ~/.operad-next
cat > ~/.operad-next/projects.json <<'JSON'
{
  "projects": {
    "operad-next": { "path": "<path to this repository>" }
  }
}
JSON
```

Give the home its agents and their models. This is the new form of the old
`workers` and `reviewer` settings: `sessions` is the machine-wide limit,
`model` is what every session of that agent runs:

```sh
cat > ~/.operad-next/agents.json <<'JSON'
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
bun bin/operad.ts serve --home ~/.operad-next --port 8766
```

Or set the same values in the environment:

```sh
OPERAD_HOME=~/.operad-next OPERAD_PORT=8766 bun bin/operad.ts serve
```

Check the home before or while it runs:

```sh
OPERAD_HOME=~/.operad-next OPERAD_PORT=8766 bun bin/operad.ts doctor
```

For a server that outlives the terminal, install it as the user's service:

```sh
bun bin/operad.ts serve install --home ~/.operad-next --port 8766
```

`serve stop` stops that server; `doctor` says which setting or port stopped it
from starting.

## Reach the server from a phone on the home network

By default the server answers only on 127.0.0.1, this computer. To test the
iPhone app over the home network, write the addresses the server listens on in
`~/.operad-next/listen.json` (its schema is `src/connection/listen.schema.json`):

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
only its hash is stored. Make one for the lead session of `operad-next`:

```sh
TOKEN=$(bun bin/operad.ts serve token --home ~/.operad-next --project operad-next --session lead)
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
printf '%s\n' "$TOKEN" > ~/.operad-next/lead.token
chmod 600 ~/.operad-next/lead.token
claude mcp add operad -- \
  bun "$PWD/bin/operad.ts" mcp \
  --url http://127.0.0.1:8766/mcp --token-file ~/.operad-next/lead.token
```

Make the lead skill available to that Claude Code session by linking the
repository's skill into the session's skills folder:

```sh
mkdir -p ~/.claude/skills
ln -sfn "$PWD/skills/lead" ~/.claude/skills/lead
```

Then start a Claude Code session in `~/Code/operad-next`. Ask it to use the
`lead` skill, list the project's tasks and inbox items, and lead the work
through the operad tools. The server also opens an event stream on the same
URL: tasks the session opened report pending, done, closed and reports as
channel messages.

## Ask about and change the project's settings

There is no settings page. Ask the project's own chat, or a bot that works on
the project, and it answers from the settings in force ("how does an image task
go now?", "which queues are there?"); ask it to change one and it proposes the
change. Give the agent of that chat a token whose session is the chat's id, so
the server offers it the two settings tools (`read_project_settings` and
`propose_settings_change`) and no other session gets them:

```sh
TOKEN=$(bun bin/operad.ts serve token --home ~/.operad-next --project operad-next --session project-operad-next)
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
   server with `open_task`: use project `operad-next`, copy the title and the
   full brief into `text`, and give any tasks it must wait for in `after`.
   Omit `queue` for the default queue; use `"review"` for a review. A project
   whose settings set `checksQueue` runs each check entry that names no queue of
   its own in that queue's places (an entry that names a queue runs in that
   queue's) and shows `queue "checks" is full` while a check waits for a place. A queue that names a worker node shows `worker node "linux" does not answer` (or that it has no folder, or no bun) while that node does not answer, and does not run that entry on the server's machine; the other entries of the check go on.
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

## What is not there yet

- Desktop and iPhone apps: the new server has MCP and no fixed pages client
  yet, so daily work goes through an agent session over MCP.
- Telegram is built in: put the bot token in `~/.operad-next/secrets/telegram.json` and the allowed chat ids and default bot in `~/.operad-next/telegram.json`; with no token it stays off, and `doctor` says whether it is on and connected. The tailnet node is built in and off by default; build its library with `bash scripts/build-libtailscale.sh` (Go and git needed) and turn it on in the home's `tailnet.json`. A local process that names a listed tailnet address in a single `X-Forwarded-For` header passes the tailnet address check; the token is still required.
- Usage and the menu bar's share-left: usage data is not read or shown yet.
- A command line for daily work: `operad` only has `serve`, `doctor`, `pair`
  (not yet in this build) and the `mcp` bridge; daily work is through the apps,
  MCP tools and skills.
- The old home's data and the switch itself: the two stores are separate and
  nothing is copied from `~/.operad`.
