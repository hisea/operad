# nsh-apps

A Native Shell module (nshm) for the apps of this Mac. nsh 0.10.1 opens a path
with its default app only (`openPath`), cannot say whether an app is installed,
and its file picker gives no path. TSX imports `Apps` from `nsh-apps`.

- `Apps.installed(ids)`: those of the bundle identifiers that an app of this Mac
  has. `NSWorkspace` answers from the system's register; no folder is searched.
- `Apps.choose()`: the system's open panel, limited to apps. `[id, name]` of the
  app chosen, or `[]` when the person chose none.

Neither starts an app. A failure rejects with one of these fixed texts:

- `what was chosen is not an app`
- `apps cannot be chosen here` (not macOS, or not the main thread)

## Checks

```sh
cargo test                 # on macOS
cd check && nsh test       # a small TSX use of the module, with a stand-in for it
```

`cargo test --locked` also works with the committed `Cargo.lock`.

## Dependencies

| Crate | Licence |
|---|---|
| `nsh-core` 0.11 | Apache-2.0 |
| `tokio` | MIT |
| `block2`, `objc2`, `objc2-app-kit`, `objc2-foundation`, `objc2-uniform-type-identifiers` (macOS) | MIT, or Zlib OR Apache-2.0 OR MIT |

## Licence

MIT; see `LICENSE`.
