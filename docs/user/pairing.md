# Pair a phone or another computer

Answers: how another device reaches the server and gets its token, at home and through Tailscale, and what does not work from elsewhere.

At first the server answers only on its own computer, at `127.0.0.1`. Give it an address the other device can reach, then pair.

## Pair

On the server's computer:

```sh
operad pair --url <address>
```

It shows a code to scan with the iPhone app. `operad pair --show-token` prints the address, the token and a link to paste, for the desktop app on another computer. Anyone with the token can use this operad: it is a password.

Each device has a token of its own, called `operad app` unless `--name` is given. On the iPhone, **Unpair** in the app's settings deletes its copy. The desktop app has no such button: press the server at the foot of its sidebar to choose another one.

## On the home network

Write the computer's address in `listen.json` in the home (`~/.operad`), then run `operad serve restart`; a change counts only after that:

```json listen.json
{ "addresses": ["192.168.1.20"] }
```

`127.0.0.1` always stays. Only private addresses this computer has are taken. With `0.0.0.0`, a public one or one it does not have, the server does not start and says which address it was. Without `--url`, `operad pair` uses the first of these addresses.

The traffic is plain http there, so only on a network the person trusts. The phone takes plain http only for addresses on the local network.

## From anywhere, with Tailscale

[Tailscale](https://tailscale.com) joins the person's devices into one private network. The server can be a member by itself, on macOS and Linux, without the Tailscale app.

1. Build the library once, on the server's computer: `bash scripts/build-libtailscale.sh`. It needs Go.
2. Turn on **Tailnet node** in the desktop app, in **Settings** under **Tailnet**, or write `tailnet.json` in the home. It counts without a restart:

   ```json tailnet.json
   { "enabled": true }
   ```

3. Log in when it asks: **Log in** in the settings, or the link in the inbox.
4. Pair with its address, which the desktop app shows under the switch: `operad pair --url https://<name>.<tailnet>.ts.net`.
5. On the iPhone, scan the code on **Pair**, or type the `.ts.net` address and the token. **Tailnet node** then shows on that page: switch it on, press **Log in**, log in in the browser and come back. The app pairs by itself once the node runs, if it had already tried (a scan tries at once); otherwise press **Pair**. Or run the Tailscale app on the iPhone instead.

Only the person's own devices get through. `allowUsers` lets others of the tailnet reach the server; they still need a token. `hostname` changes the name, and `controlUrl` uses a Headscale server: see [Server settings](settings-server.md). **Log out** takes the server out of the tailnet.

## What does not work from elsewhere

Terminals work only on the server's own computer. The Tailnet node's settings change only from the local network, so that nobody locks themselves out.

When a device does not reach the server, see [When something does not work](troubleshooting.md).
