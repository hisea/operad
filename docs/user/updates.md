# Updates

Answers: how the desktop app, the server, worker nodes and the iPhone app get a new version.

## The desktop app

The downloaded app (the disk image, or `brew install`) takes new versions from the releases of operad on GitHub. An app packaged from source takes them from the person's own server. Both download what is new by themselves.

With an update downloaded, a row **Restart to update** stands at the bottom of the sidebar, above **Settings**; in the narrow sidebar it is an arrow pointing up in a circle. The menu bar's menu (a secondary click on the icon) has it too. A press restarts the app at once into the update.

The app never restarts or quits by itself. Without a press, the update is there the next time the app is quit and opened again. A newer one that comes meanwhile takes its place.

The new app brings its server: when it opens it puts the server in place and restarts the service. Tasks that were running are taken up again, as after any restart.

The versions that run stand at the bottom of **Settings**, on the desktop and on the iPhone: the app's on one line and the server's under it. A press copies both. A server from source shows the first letters of the commit it runs.

`brew upgrade` leaves the app alone, since it updates itself, so brew may name an older version than the one that runs. `brew uninstall` removes it all the same.

### What the downloaded app asks GitHub

It asks GitHub for a public file, `https://github.com/hisea/operad/releases/latest/download/latest.json`, and its signature beside it: when the app starts and then every hour. When that names a newer version, it downloads the app's archive from the same release. It takes only a file signed with the key the app was built with.

No account, token or identifier is sent, nothing about you, your computer's files, projects or chats, and no cookie: the app keeps none that GitHub sets. GitHub, and the servers it sends the download from, see what any web request shows: your computer's internet address, and the lines macOS adds to it, which name the app and its version, the version of macOS's network software and the languages set on the computer.

With no network, when GitHub cannot be reached or limits how often it answers, or when there is no release yet, nothing is shown. The app writes one line to its log and looks again an hour later. An app that asks GitHub asks no server for updates, and you cannot choose another source.

## An app packaged from source

It looks when it starts, when it connects and every hour. An app that is far behind can need two restarts: **Restart to update** appears once more after the first.

The server builds an update from the operad repository on its computer each time a task that changed the app is merged there. That needs:

- the operad repository as a [project](projects.md);
- an updater key. An app takes only updates signed with the key it was built with;
- `desktop-updates.json` in the home (`~/.operad`), with the project's name and the signing identity. Without it nothing is published. A change counts at the next merge or start of the server:

```json desktop-updates.json
{ "project": "operad", "sign": "Developer ID Application: <name> (<team>)" }
```

Make the key once, before the app is packaged for the first time:

```sh
mkdir -p ~/.operad/secrets && chmod 700 ~/.operad/secrets
nsh keygen ~/.operad/secrets/desktop-updater
chmod 600 ~/.operad/secrets/desktop-updater.secret
bun scripts/desktop-package.ts set-key ~/.operad/secrets/desktop-updater.pub
```

The last command writes the public key into the app's project; that change must be committed. The person should keep a copy of the secret key: without it, an installed app must be replaced by hand.

When no update comes, look at `logs/<project>/desktop-updates.log` in the home.

## The server

A server installed by the app publishes no updates of the desktop app, whatever `desktop-updates.json` says. It is updated with the app: a newer app copies its server and restarts it when it is opened, or at the next `operad` command.

A server from source runs from a clone of the repository. Pull the new version there, then:

```sh
bun install
operad serve restart
```

The service was renamed on 2026-12-22. A server from source keeps running under the earlier name after the pull, and `serve restart` restarts it there. Run `operad serve install` once from a terminal where the agents work: it removes the earlier service and installs the new one.

This manual comes with the server, so it is always about the version that runs.

## The others

Worker nodes take the server's version by themselves. A node whose service has the earlier name also moves to the new one by itself. When it cannot, it stays on the earlier service, and its log says the command that moves it; see [Worker nodes](worker-nodes.md).

The iPhone app is built and installed again by hand. The app of 2026-12-22 is a new app to iOS: an app installed before it stays on the phone until you delete it, and the new one is paired again.
