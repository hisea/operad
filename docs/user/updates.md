# Updates

Answers: how the desktop app, the server, worker nodes and the iPhone app get a new version.

## The desktop app

An app packaged from source takes updates from the person's own server. A release of the app whose server publishes none is offered nothing: it is updated by putting a newer app in its place. It looks when it starts, when it connects and every hour, and downloads what is new by itself.

With an update downloaded, a row **Restart to update** stands at the bottom of the sidebar, above **Settings**; in the narrow sidebar it is an arrow pointing down. The menu bar's menu (a secondary click on the icon) has it too. A press restarts the app at once into the update.

The app never restarts or quits by itself. Without a press, the update is there the next time the app is quit and opened again. A newer one that comes meanwhile takes its place.

An app that is far behind can need two restarts: **Restart to update** appears once more after the first.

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
