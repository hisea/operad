# nsh-appicon

A Native Shell module (nshm) that changes the running app's icon on macOS: the
Dock and the app switcher show the image it is given until the app quits. nsh
0.10.1 sets that icon once, from `nsh.json`, and has no call that changes it.
It exports `AppIcon.set(image)`; TSX imports it from `nsh-appicon`.

It also exports `AppBundle.resources()`: the `Contents/Resources` folder of the
app's bundle, or an empty text for an app that does not run from one. nsh does
not tell it, and a release build of the desktop app finds its server there.

```tsx
import { AppIcon } from "nsh-appicon";
import light from "./light.png";

const image = new Uint8Array(await (await fetch(light.url)).arrayBuffer());
await AppIcon.set(image);
```

macOS draws the image as it is, so it needs Apple's icon shape and margin
itself. The app's own icon, which the Dock shows while the app does not run,
stays the one it was packaged with.

A failure leaves the icon shown and rejects with one of these fixed texts:

- `the icon is not an image`
- `the app's icon cannot be changed here` (not macOS, or not the main thread)

## Checks

```sh
cargo test                 # on macOS: sets the test process's own icon and reads it back
cd check && nsh test       # a small TSX use of the module, with a stand-in for it
```

`cargo test --locked` also works with the committed `Cargo.lock`.

## Dependencies

| Crate | Licence |
|---|---|
| `nsh-core` 0.10 | Apache-2.0 |
| `objc2`, `objc2-app-kit`, `objc2-foundation` (macOS) | MIT, or Zlib OR Apache-2.0 OR MIT |

## Licence

MIT; see `LICENSE`.
