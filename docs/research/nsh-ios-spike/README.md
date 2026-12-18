# operad on Native Shell for iOS: a spike

Copied into this repository on 2026-12-18 so tasks can read it. It is not built, tested or linted here. Left out: the copies of `desktop/` (use the repository's own), `ext/nsh-mermaid` (unchanged), `ext/nsh-keychain` (its change against `desktop/native/nsh-keychain` is `nsh-keychain-ios.patch`), the libtailscale archive in `ext/tailnet-probe/vendor/`, and the screenshots.

A research spike (2026-12-17, nsh 0.10.0), not the product. The report is
`docs/research/2026-12-17-nsh-ios.md` in operad's repository.

## What is here

| Path | What it is |
|---|---|
| `App.tsx`, `ports.ts` | The phone app: pairing by a typed address and token, the Inbox, the tasks, one chat page. Phone-specific: the system's navigation stack and tab bar, the pairing page, the list rows. |
| `desktop/` | Copies, without a change, of operad's `desktop/src/api`, `desktop/src/logic`, `desktop/app/chat.tsx` and `desktop/app/pages.tsx`. |
| `ext/nsh-keychain` | operad's keychain module with one change: on iOS it uses the Security framework (the `keyring` crate's default store does not compile for iOS). |
| `ext/nsh-mermaid` | operad's mermaid module, unchanged. |
| `ext/tailnet-probe`, `tailnet-probe-app/` | A probe: libtailscale's static archive linked into a Native Shell app, a node started without a login. The archive in `vendor/` is built from libtailscale at the commit operad pins (BSD-3-Clause). |
| `screenshots/` | The pairing page, the Inbox and a task's chat in the simulator, from the test's stand-in server. |

## Run

```sh
nsh run --target ios --device "iPhone 18 Pro"   # the app in the simulator; pair by hand
nsh test App.test.tsx                            # headless, stand-ins for the keychain and the server
nsh test simulator.test.tsx --target ios --device "iPhone 18 Pro"
                                                 # in the simulator, the real keychain; its last test asks
                                                 # the real server on 127.0.0.1:8766 with a token it does not know
(cd tailnet-probe-app && nsh test probe.test.tsx --target ios --device "iPhone 18 Pro")
nsh package --target ios                         # an unsigned .app for devices
```

Pair with the address `127.0.0.1:8766` and a token of the server. The token
is kept in the simulator's keychain (service `io.operad.ios.spike`), never in
a file. iOS offers to save the token as a password after pairing: answer Not
Now.

`nsh test` without a file also runs `simulator.test.tsx` headless, where the
real keychain module writes a test item into the Mac's login keychain: name
the file.
