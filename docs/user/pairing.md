# Pair a phone or another computer

By default the server answers only on its own computer. To use operad from a phone or another computer, give the server an address the other device can reach, then pair.

## Pair

On the server's computer:

```sh
operad pair --url <address>
```

It shows a code to scan with the iPhone app. For the desktop app on another computer, or when there is no camera, `operad pair --show-token` prints the address, the token and a link to paste. Anyone with the token can use your operad, so treat it as a password.

Each device has a token of its own, called `operad app` unless you give `--name`. On the iPhone, **Unpair** in the app's settings deletes its copy. The desktop app has no such button: press the server at the foot of its sidebar to choose another one.

## On the home network

Write your computer's address in `listen.json` in [the home](server.md), and restart the server with `operad serve restart`:

```json listen.json
{ "addresses": ["192.168.1.20"] }
```

`127.0.0.1` always stays. Only private addresses this computer has are taken; `0.0.0.0` and public ones are refused, and the server then does not start and says which address it was. Without `--url`, `operad pair` uses the first of these addresses.

On this path the traffic is plain http, so use it only on a network you trust. The phone takes plain http only for addresses on the local network.

## From anywhere, with Tailscale

[Tailscale](https://tailscale.com) joins your own devices into one private network. The server can be a member of it by itself, without the Tailscale app. This works on macOS and Linux.

1. Build the library once, on the server's computer: `bash scripts/build-libtailscale.sh`. It needs Go.
2. Turn on **Tailnet node** in the desktop app, in **Settings** under **Tailnet**, on the server's own computer or network, or write `tailnet.json`:

   ```json tailnet.json
   { "enabled": true }
   ```

3. Log in when it asks: **Log in** in the settings, or the link in the inbox.
4. Pair with its address: `operad pair --url https://<name>.<tailnet>.ts.net`. The desktop app shows the address under the switch.
5. On the iPhone, switch **Tailnet node** on and log in there too, or run the Tailscale app.

Only your own devices get through. To let another person of your tailnet reach the server, add them to `allowUsers`; they still need a token. `hostname` changes the name, and `controlUrl` uses a Headscale server. See [Server settings](settings-server.md).

Changes to `tailnet.json` take effect without a restart. **Log out** takes the server out of the tailnet.

## What works from elsewhere

Everything except terminals, which work only on the server's own computer. The Tailnet node's own settings can be changed only from the local network, so that you cannot lock yourself out.
