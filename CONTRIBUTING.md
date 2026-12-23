# Contributing

Notes for working on operad itself. The rules for changes are in
[AGENTS.md](AGENTS.md).

## Layout

| Path | What |
|---|---|
| `src/<module>/` | the seven modules of ADR 0002 D1: store, agents, chats, bots, projects, tasks, connection |
| `desktop/` | the desktop app on Native Shell (nsh), from step 7 |
| `ios/` | the iPhone app on Native Shell (nsh) |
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
changes run the phone check and documents alone run no test suite, but for the
user manual (`docs/user/`), which the server tests check. If the base
cannot be found or the change cannot be read, it runs everything; set
`OPERAD_CHECK_ALL=1` to run everything by hand.

## Release the app

A release is a signed, notarized disk image on the GitHub releases of
hisea/operad, the update installed apps take from there (`latest.json`, its
signature and the app's archive), and the `operad` cask in hisea/homebrew-tap.
An installed app looks at the newest release that is no draft and no
pre-release, so a release without these three files offers nobody anything.
Its version is
`0.7.<commit count>` and its tag `v<version>`. It is made on a Mac with Apple
Silicon from a commit that is on origin's main, in a clone with its whole
history.

Needed once: `nsh`, Rust, `gh` signed in, the tailscale library
(`bash scripts/build-libtailscale.sh darwin-arm64`, which needs Go), a
Developer ID Application identity, and a notary profile that `notarytool` keeps
in the keychain (`xcrun notarytool store-credentials <name>`). The release
takes the profile by its name only. It signs the update with the updater key,
`~/.operad/secrets/desktop-updater.secret` (`--key <file>` for another), whose
public key must be the one in `desktop/app/nsh.json`: keep a copy of the key,
for installed apps take no update signed with another.

1. Prepare. It runs the packaging test first, then builds the app, has Apple
   notarize the app and the image, checks a copy taken out of the image, and
   signs the update:

   ```sh
   bun scripts/release.ts prepare --sign "Developer ID Application: <name> (<team>)" --notary-profile <name>
   ```

   `--commit <rev>` picks another commit than HEAD and `--out <dir>` another
   folder than `dist/release`. It publishes nothing. When Apple rejects a file,
   Apple's log of it is printed.
2. Read what is in the out folder. Rewrite `release-notes.md` for the people who
   read it: it is a draft. Try the app from the `.dmg`.
3. Publish. Only the lead runs this, on the owner's word:

   ```sh
   bun scripts/release.ts publish --out dist/release
   ```

   It checks everything again and makes a draft release. Only when the draft
   holds every file under its name, unchanged, is it made public, which makes
   the tag. It then downloads the files back without a login and compares them.
   A release that fails a check stays a draft: remove it by hand.
4. Put the recipe it prints into `Casks/operad.rb` of hisea/homebrew-tap.

To try the steps without Apple, use `--sign - --skip-apple` in place of the
identity and the profile. What this makes is never published.

The packaging test takes many minutes and no check runs it. To run it alone:

```sh
OPERAD_PACKAGE_TEST=1 bun test --timeout 30000 test/heavy/desktop-package.test.ts
```

## The user manual

`docs/user/` says how operad works, for agents: a bot and a session that leads
tasks read it with `search_manual` and `read_manual`, to answer a person or to
change a setting. No app shows it. A page's first line says what it answers,
and each page can be read alone. The lists of settings in it are made from the JSON Schemas: change a setting's
`description` in its schema, not in the page. After a change to a schema or a
page, run

```sh
bun scripts/manual.ts --write
```

It writes the lists. Tests fail when a list is old, when a setting has no
description, and when a page names a setting that no schema has or a button
that no app has.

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
