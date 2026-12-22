# Updates

## The desktop app

The desktop app takes its updates from your own server, not from a website. It looks at its start, when it connects and every hour. When it has a new version, the menu bar's menu (a secondary click on the icon) offers **Restart to update**. It restarts only when you choose it.

The server builds these updates from the operad repository on your computer, each time a task that changed the app is merged there. For this you need:

- the operad repository as a [project](projects.md);
- an updater key, which signs the updates. An app takes only updates signed with the key it was built with;
- a file `desktop-updates.json` in [the home](server.md), with the project's name and the identity that signs the app:

```json desktop-updates.json
{ "project": "operad", "sign": "Developer ID Application: <name> (<team>)" }
```

Make the key once, before you package the app for the first time:

```sh
mkdir -p ~/.operad/secrets && chmod 700 ~/.operad/secrets
nsh keygen ~/.operad/secrets/desktop-updater
chmod 600 ~/.operad/secrets/desktop-updater.secret
bun scripts/desktop-package.ts set-key ~/.operad/secrets/desktop-updater.pub
```

The last command writes the public key into the app's project; commit that change. Keep a copy of the secret key somewhere safe: without it, an installed app cannot be updated and must be replaced by hand.

Without `desktop-updates.json` the server publishes no update. The output of the last build is in `logs/<project>/desktop-updates.log` in the home.

## The server

The server runs from your copy of the repository. To take a new version, pull it, then:

```sh
bun install
operad serve restart
```

## The others

Worker nodes take the server's version by themselves. The iPhone app is built and installed again by hand.

This manual comes with the app and with the server, so each shows the pages of its own version.
