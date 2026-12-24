# ios

The iPhone app: TSX on Native Shell (ADR 0001 D4). It shares the desktop's
logic in `desktop/src/logic` and the generated API in
`desktop/src/api/operad-api.ts`.

## What is here

- `app/`: the app and its headless and simulator tests.
- `chat-measure/`: how long a made chat of 30 and of 300 messages takes to open on the task page; prints, asserts
  nothing, run by hand.
- `native/`: its own modules for what nsh lacks on iOS: `nsh-tailnet`, the
  app's tailnet node, and `nsh-qr`, the pairing page's camera. The keychain
  module is the desktop's (`desktop/native/nsh-keychain`).
- `tailnet-probe/`: a small app that checks the tailnet module.
- `design/`: the boards the pages follow.
- `app/icons/`: the operad mark in its four looks, copies of `desktop/assets/icon/<look>/AppIcon-1024.png`.

## Building and testing

```sh
bash scripts/verify-ios-nsh.sh   # from the repository root
```

The script says what it runs and needs. Without cargo, nsh or Xcode it says what
it skipped; with `--require-tools`, a missing cargo or nsh fails it.
It runs every `app/*.test.tsx` headless. A test for the simulator says
`nsh test <its own name> --target ios` at its head and is left out.
`OPERAD_IOS_DEVICE` names the simulator to test on.

The app's own icon is the dark one (`icon` in `app/nsh.json`); the other three
looks are its alternate icons, chosen in Settings. nsh 0.11.0 packs one icon and
refuses `CFBundleIcons` in `ios.infoPlist`, so **package the app with
`bun ../../scripts/ios-nsh.ts`, not with `nsh package` alone**: it runs nsh with
an `xcrun` of its own first on `PATH`, which adds the three looks to the asset
catalog nsh compiles, before nsh signs. A package made by `nsh package` alone,
like the development host of `nsh run` and `nsh test`, has no alternate icons:
iOS refuses a choice there and Settings says so. A `package` through the script
fails when the app it made lacks one of the four: do not install that one.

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
bun ../../scripts/ios-nsh.ts package --target ios --sign "<identity>" --profile <profile.mobileprovision>
# install the .ipa it writes (Xcode's Devices window, or `xcrun devicectl device install app --device <id> <ipa>`)
```

Then on the phone, from the cellular network: on Pair, scan `operad pair`'s
code, or type the server's `.ts.net` address and the token. Tailnet node shows on
that page: switch it on, press Log in, log in to Tailscale in the browser and
come back. The app pairs by itself once the node runs if it had already tried
(a scan does); otherwise press Pair. The first launch asks for the camera and
for the local network (the sentences are in
`ios/app/nsh.json`, `ios.infoPlist` and `ios.infoPlistStrings`).

## Pairing a phone

On the computer that runs the server, `operad pair --url <address the phone
reaches>` (for example the tailnet's `https://<mac>.<tailnet>.ts.net`, or
`http://<LAN address>:<port>`) shows the QR code; scan it on the pairing
screen, or type the address and token below the camera. The token goes into the
iPhone's keychain and stays on this device.

Plain `http://` is taken only for an address on this network, where the token
does not leave it: loopback, a private or link-local IP address (10/8,
172.16/12, 192.168/16, 169.254/16, fc00::/7, fe80::/10), a `.local` name or a
name without a dot. Every other address needs `https://`, a public IP address
and a tailnet address (`*.ts.net`, 100.64/10) included.
