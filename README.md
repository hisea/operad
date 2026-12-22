# operad

operad does four things for one person: it keeps bots, it gets tasks done in a
project, it works with any coding agent, and it is used from a desktop and a
phone (ADR 0001). This repository is the rewrite of
[operad-io/operad](https://github.com/operad-io/operad) around chats; the old
system keeps doing the daily work until this one replaces it
(`docs/backlog/rewrite.md`).

## Layout

| Path | What |
|---|---|
| `src/<module>/` | the seven modules of ADR 0002 D1: store, agents, chats, bots, projects, tasks, connection |
| `desktop/` | the desktop app on Native Shell (nsh), from step 7 |
| `ios/` | the iPhone app (Swift), from step 7 |
| `src/platform/` | process groups, file locks, directory watches, pseudo terminals, sqlite open settings |
| `test/` | tests, `test/heavy/` for tests that start real processes |
| `docs/adr/` | the decisions in force |
| `docs/backlog/` | intended work |
| `docs/tla/` | a TLA+ model of the task rules |

## Project settings

A project's settings are in `.operad/project.json` (schema:
`src/projects/project.schema.json`): `prepare`, `checks`, `mergedCheck`,
`queues` (each with `agents` and `places`; a queue may list no agents, and
may name a `workerNode`), `defaultQueue`, `checksQueue`, `review`, `doneBy`,
`openerMayAccept`, `acceptByPerson`, `access`, `commandTimeoutSecs` and
`stallSecs`. `checksQueue` names the queue whose places the project's check
runs take while they run; absent, check runs are not bounded. A queue's
`workerNode` names a worker node that joined the server (`operad serve
join-code --node <name>`, then `operad node join` on the node). A checks
queue that names one runs its checks there, through the node's daemon, and a
queue with agents runs its tasks' agents and reviews there, with pi and the
node's own sign-in; what an agent commits comes back to the task's branch. The
merge stays on the server's machine, and so does a queue that names none.

## Check

```sh
bash scripts/verify.sh
```

The check runs only the parts the change touches (documents, desktop, phone or
server) against the merge base of the main branch: every run installs, type
checks and lints; server changes run the server tests (and the client checks
for shared or generated files), desktop changes run the desktop check, phone
changes run the phone check and documents alone run no test suite. If the base
cannot be found or the change cannot be read, it runs everything; set
`OPERAD_CHECK_ALL=1` to run everything by hand.

## Addresses

The server listens on 127.0.0.1 and nowhere else unless the home has a
`listen.json` (schema: `src/connection/listen.schema.json`) with the addresses
the server listens on:

```json
{ "addresses": ["192.168.1.20"] }
```

127.0.0.1 is always kept. Each other address must be a loopback or private
address of this computer (loopback, 10/8, 172.16/12, 192.168/16 or fc00::/7);
`0.0.0.0`, `::`, a public address and an address this computer lacks stop the
server from starting, with one line naming the address. Every address takes
the same port. A request that arrives on one of them is not from this
computer: terminals refuse it and every other request needs its token.
`operad pair` with no `--url` uses the first private address (or 127.0.0.1 when
there is none).
