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
| `desktop/` | the desktop app (Electrobun + React), from step 7 |
| `ios/` | the iPhone app (Swift), from step 7 |
| `src/platform/` | process groups, file locks, directory watches, pseudo terminals, sqlite open settings |
| `test/` | tests, `test/heavy/` for tests that start real processes |
| `docs/adr/` | the decisions in force |
| `docs/backlog/` | intended work |
| `docs/tla/` | a TLA+ model of the task rules |

## Check

```sh
bash scripts/verify.sh
```
