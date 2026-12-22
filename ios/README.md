# ios

The iPhone app (Swift, SwiftUI), rewritten for this repository's fixed HTTP
interface in step 7 of `docs/backlog/rewrite.md`. Parts of the old operad-ios
app were copied in (not imported): the XcodeGen project, pairing by QR code
with the token in the Keychain, the embedded TailscaleKit node and its tests,
the event stream's line parser, and the colours of its palette.

## What is here

- `project.yml`: the Xcode project, generated with XcodeGen
  (`xcodegen generate` in this folder); the generated project is not
  committed. iOS 17, bundle id `io.operad.ios`; no URL scheme: pairing comes only from the camera or the typed fields.
- `Operad/API/OperadAPI.swift`: the API generated from
  `src/connection/api.json` by `bun scripts/generate-api.ts`. Only it talks to
  the server: `Operad/Server/OperadServer.swift` is a protocol with the same
  methods, which the generated `OperadAPI` conforms to; the chat's event
  stream sends the request `OperadAPI.chatEventsRequest` builds.
  `RoutedServer` makes an `OperadAPI` per request on the session the address
  needs (the system network, or the tailnet node for a `.ts.net` or
  `100.64.0.0/10` address).
- `Operad/Pairing/`: the QR scanner and the pairing screen. `operad pair` shows
  `operad://pair?url=<url>&token=<token>`; the token goes into the Keychain
  (service `io.operad.ios.operad`, account `token`), the address into
  `UserDefaults`. A 401 from the server deletes both and returns to pairing.
- `Operad/Pages/`: one page per fixed resource (ADR 0002 D10): the inbox,
  projects, bots, tasks (a task's state with its reason or step, and Done,
  Close, Move to front, Run checks again), and one chat page shared by bots,
  projects and tasks, live from the chat's event stream. The inbox also shows
  the server's Tailscale login link when its node waits for one, and opens
  it only when it is https.
- `Operad/App/Words.swift`: every word a person sees. ADR 0002 D2's words
  first; the rest wait for the owner's agreement.
- `Operad/Tailscale/`: the app's own tailnet node (TailscaleKit), switched in
  Settings.

## Building and testing

```sh
bash scripts/verify-ios.sh   # from the repository root
```

The check never builds TailscaleKit or fetches anything. Run
`bash ios/scripts/build-tailscalekit.sh` once per machine (it needs git, Go
and a network); it keeps the framework in
`~/Library/Caches/operad-ios/tailscalekit/<commit>/`. The check links that
build into `Vendor/`, generates the project, and runs the unit tests on the
simulator `operad-slot-1` (or `iPhone 17`; set `OPERAD_IOS_DEVICE`) with only
the simulator's ad-hoc signature. Without Xcode, or without the built
framework, it says why it skipped and exits 0.

The tests use a fake of the API (`OperadTests/FakeServer.swift`) and, for the
generated requests themselves, a `URLProtocol` stub. None of them sleeps: a
chat stream's test sends events through the fake and waits for the app to
open its next stream.

## Dependencies

Only what the old app used: TailscaleKit (libtailscale's Swift package at the
commit in `Vendor/build.json`) and XcodeGen to generate the project. Apple's
frameworks otherwise (SwiftUI, Foundation, Security, AVFoundation, Network,
AuthenticationServices).

## Pairing a phone

On the computer that runs the server, `operad pair --url <address the phone
reaches>` (for example the tailnet's `https://<mac>.<tailnet>.ts.net`, or
`http://<LAN address>:<port>`) shows the QR code; scan it on the pairing
screen, or type the address and token below the camera. The app keeps
nothing until a request with that address and token answers.

Plain `http://` is taken only for an address on this network, where the token
does not leave it: loopback, a private or link-local IP address (10/8,
172.16/12, 192.168/16, 169.254/16, fc00::/7, fe80::/10), a `.local` name or a
name without a dot. Every other address needs `https://`, a public IP address
and a tailnet address (`*.ts.net`, 100.64/10) included.

Agents' messages show links as text with their address; nothing in a chat
opens a URL when tapped. The app's one intended link is the Tailscale login
link the server puts in its inbox when its node waits for a login: it opens
only when it is https, and the prompt beside it is plain text with no link of
its own.

## The Native Shell app (`ios/app`)

The app that replaces the Swift one (ADR 0001 D4): TSX on Native Shell, with
its own modules in `ios/native/` (`nsh-tailnet`, the app's tailnet node;
`nsh-qr`, the pairing page's camera). The Swift app above stays until the owner
has paired and logged in on a real iPhone with it.

Both apps' icon is the operad mark in its dark look: `icon/dark/`, named by
`icon` in `app/nsh.json`, and the same file in the Swift app's
`Operad/Assets.xcassets/AppIcon.appiconset/`. The other three looks wait in
`icon/`: a choice of the icon as on the desktop needs what nsh 0.10.1 lacks. It
packs one icon, refuses `CFBundleIcons` in `ios.infoPlist` (so an app has no
alternate icons), and has no call that sets the alternate icon's name.

In the simulator (`bun scripts/ios-stand-in.ts` prints a made-up address and
token to pair with; the simulator has no camera, so Pair shows only the fields):

```sh
cd ios/app && nsh run --target ios
```

On a real iPhone, the owner's own steps (nothing here signs or holds a
credential):

```sh
bash scripts/build-libtailscale-ios.sh       # once: libtailscale for the device and the simulator (needs Go)
cd ios/app
nsh package --target ios --sign "<identity>" --profile <profile.mobileprovision>
# install the .ipa it writes (Xcode's Devices window, or `xcrun devicectl device install app --device <id> <ipa>`)
```

Then on the phone: Settings, switch Tailnet node on, press Log in and log in to
Tailscale in the browser; pair with the server's `.ts.net` address from the
cellular network (type it, or scan `operad pair`'s code on Pair). The first
launch asks for the camera and for the local network (the sentences are in
`ios/app/nsh.json`, `ios.infoPlist` and `ios.infoPlistStrings`).
