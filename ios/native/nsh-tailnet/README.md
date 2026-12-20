# nsh-tailnet

A Native Shell module (nshm) for iOS apps: it embeds a Tailscale userspace
node (libtailscale) in the app and runs an authenticated loopback HTTP/1.1 and
event-stream forwarder for requests the app sends through the tailnet. TSX
imports it from `nsh-tailnet`:

```tsx
import { Tailnet } from "nsh-tailnet";
```

It is experimental. It has been tried on one iPhone: a real login, then a
request to a server on the tailnet over the cellular network. It is not a
product of Tailscale.

```sh
nsh add github:hisea/nsh-tailnet
# or, in an app while developing:
nsh add --path ../nsh-tailnet
```

## Building libtailscale's archives

The static archives for the iOS device and the arm64 iOS Simulator are about
25 MB each and are not committed. Build them with the script in this package
(needs Go, git, make and Xcode):

```sh
bash scripts/build-libtailscale.sh ios-sim-arm64   # simulator arm64
bash scripts/build-libtailscale.sh ios-arm64       # device arm64
bash scripts/build-libtailscale.sh                  # both
```

The script builds the pinned libtailscale commit with
`scripts/libtailscale-userlog.patch`, caches the archives under
`$NSH_TAILNET_CACHE` (default `~/Library/Caches/nsh-tailnet`) in
`libtailscale-ios/<commit>/`, and links them into `vendor/` beside the
package. Set `NSH_TAILNET_FORCE=1` to rebuild cached archives. The script works
from any working directory and from a copy of this folder with no git
repository.

`nsh add --path` reads this folder where it is, so its `vendor/` links are
used. A module added from GitHub is copied by nsh into `~/.nsh/nshms/...`
without untracked archives. `build.rs` reads the package folder through
`nsh-source-dir` when nsh builds a retargeted manifest, and otherwise finds
the pinned commit's archives in the shared cache; build the archive once on
the machine in a copy of the package (with the same `NSH_TAILNET_CACHE` if
you changed it) and both `--path` and GitHub-added apps find it.

With no archive, an iOS build still succeeds and prints the warning naming the
command to run in the package:

```
libtailscale_ios_sim_arm64.a is missing in ...; run `bash scripts/build-libtailscale.sh` in ...
```

`Tailnet.isLinked()` is `false` when the static archive was not linked, and
`true` when it was.

## Interface

`Tailnet` exports:

- `Tailnet.isLinked(): boolean` — whether libtailscale's static archive is
  linked into this build.
- `await Tailnet.start(hostname, controlUrl): Promise<ProxyInfo>` — starts the
  node with its state directory inside the app's persistent data directory
  and returns `{ proxyUrl, secret }`. `hostname` is the node's name;
  `controlUrl` is the Tailscale control URL, or an empty string to leave
  libtailscale's default. Starting again stops the previous node first.
- `await Tailnet.status(): Promise<NodeStatus>` — reads the node's backend
  status: `backendState`, optional `authUrl` while it waits for interactive
  sign-in, optional `tailnet` when running, and optional `error` when the
  asynchronous bring-up failed. With no running node it reports `Stopped`.
- `await Tailnet.stop(): Promise<void>` — stops the node and closes its
  loopback forwarder, keeping stored state.
- `await Tailnet.logOut(): Promise<void>` — asks the local API to log out,
  stops the node, and deletes its state directory.
- `await Tailnet.dropSession(): Promise<void>` — drops open event-stream
  connections on the loopback forwarder so they reconnect on the current
  network path; ordinary in-flight requests are left alone.

The only error text the module returns is:

- `the tailnet node is not running` — returned by `start` when the node cannot
  start, including when the archive is not linked; reported in
  `NodeStatus.error` when the node's asynchronous bring-up fails; and any
  async call rejects with it when the node's work cannot be run.

## Example: start a node, show the login URL and make one request

```tsx
import { Tailnet } from "nsh-tailnet";

const proxy = await Tailnet.start("my-iphone", "https://controlplane.tailscale.com");
const status = await Tailnet.status();
if (status.authUrl) {
  // Show the Tailscale login URL to the person.
  console.log(status.authUrl);
}

const response = await fetch(`${proxy.proxyUrl}/api/hello`, {
  headers: {
    "X-Nsh-Tailnet-Secret": proxy.secret,
    "X-Nsh-Tailnet-Target": "https://server.example.ts.net",
  },
});
console.log(response.status, await response.text());
```

## Example: read an event stream

With `proxy` from the example above:

```tsx
const controller = new AbortController();
const response = await fetch(`${proxy.proxyUrl}/api/events`, {
  headers: {
    Accept: "text/event-stream",
    "X-Nsh-Tailnet-Secret": proxy.secret,
    "X-Nsh-Tailnet-Target": "https://server.example.ts.net",
  },
  signal: controller.signal,
});

const body = response.body;
if (body !== null) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (!text.includes("\n\n")) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value !== undefined) text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  for (const line of text.split("\n")) {
    if (line.startsWith("data:")) console.log(line.slice(5).trim());
  }
}
controller.abort();
```

## What protects the local proxy

- The proxy listens only on `127.0.0.1` on an ephemeral port; it never binds
  another interface.
- Each `start` generates a fresh 256-bit secret (64 hexadecimal characters)
  from the OS CSPRNG. The secret is returned as `ProxyInfo.secret` and is
  required in the `X-Nsh-Tailnet-Secret` request header.
- The secret is compared in constant time before the target is parsed or any
  upstream dial happens. A missing or wrong secret gets `403 Forbidden` with
  the body `forbidden`.
- A request with no valid `X-Nsh-Tailnet-Target` gets `400 Bad Request` with
  `invalid target`. The target must be `http://` or `https://` with a host and
  an optional non-zero port; userinfo, paths, queries, fragments, whitespace,
  control characters and unbracketed IPv6 hosts are refused.
- Malformed HTTP gets `400 Bad Request` with `bad request`; a non-UTF-8 header
  gets `invalid header encoding`; a bad `Content-Length` gets
  `invalid content-length`; headers past 64 KiB get `431 Request Header Fields
  Too Large` with `headers too large`.
- Both `X-Nsh-Tailnet-Secret` and `X-Nsh-Tailnet-Target`, plus `Host`,
  `Connection`, `Keep-Alive`, `Proxy-Connection`, `Proxy-Authenticate` and
  `Proxy-Authorization`, are stripped and never forwarded. `Host` is rewritten
  to the target.
- An upstream dial or TLS failure closes the local socket without an HTTP
  status, so the client sees a transport error. Response bytes stream back
  immediately, and `dropSession` or a client disconnect closes only the
  affected stream.
- On iOS the node's state directory is created with `0700` permissions,
  excluded from backup, and protected with
  `NSFileProtectionCompleteUntilFirstUserAuthentication`.

## Limits

- iPhone (iOS arm64 device) and the arm64 iOS Simulator only. There is no
  Android, macOS, Linux or Windows build; on other targets `isLinked()` is `false` and
  `start` rejects with the fixed error text.
- Experimental: tried on one iPhone only, with a login and plain requests. An
  event stream over a real tailnet has not been tried on a device.
- Not a product of Tailscale. It embeds libtailscale at the commit pinned in
  `scripts/build-libtailscale.sh`; libtailscale's BSD 3-Clause licence is in
  `vendor/LICENSE-libtailscale`.

## Checks

```sh
cargo test --locked       # the Rust side
cd check && nsh test      # the TSX use with a faked module and proxy
```

The examples above are exercised by the `check/` app.

## Dependencies

Versions are those in `Cargo.lock`.

| Crate | Licence |
|---|---|
| `nsh-core` 0.10.0 | Apache-2.0 |
| `getrandom` 0.3.4 | MIT OR Apache-2.0 |
| `httparse` 1.10.1 | MIT OR Apache-2.0 |
| `libc` 0.2.191 | MIT OR Apache-2.0 |
| `rustls` 0.23.49 | Apache-2.0 OR ISC OR MIT |
| `rustls-pki-types` 1.16.0 | MIT OR Apache-2.0 |
| `serde` 1.0.230 | MIT OR Apache-2.0 |
| `serde_json` 1.0.157 | MIT OR Apache-2.0 |
| `webpki-roots` 1.0.12 | CDLA-Permissive-2.0 |
| `objc2` 0.6.5 | MIT |
| `objc2-foundation` 0.3.2 | MIT |

libtailscale (the pinned static archives) is BSD-3-Clause; see
`vendor/LICENSE-libtailscale`.

## Licence

MIT; see `LICENSE`.
