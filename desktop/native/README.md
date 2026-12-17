# operad-desktop-native

The desktop app's own Native Shell module (an nshm): what nsh lacks. TSX
imports it as `operad-desktop-native`; nsh generates its TypeScript
declarations from the Rust signatures into `.nsh/types/operad-desktop-native.d.ts`.

- `Keychain.get(server)`, `Keychain.set(server, token)`, `Keychain.delete(server)`:
  a server's token in the macOS Keychain or the Windows Credential Manager,
  through the `keyring` crate, under the service `io.operad.desktop` and the
  server's address, the same keys as the earlier app's `security` calls
  (`desktop/src/bun/secrets.ts`). A failure rejects with a fixed text that
  carries neither the token nor the platform's message.
- `Mermaid.render(source)`: the SVG of a mermaid diagram from merman in its
  resvg-safe mode (`desktop/research/mermaid/`). The source is at most
  64 KiB, a drawing at most 5 seconds and the SVG at most 16 MiB; past a bound,
  on bad source and on a panic it rejects with a short fixed text.

## Checks

```sh
cargo test                 # here: the Rust side, the keychain against an in-memory fake,
                           # and one real round trip on macOS (skipped with no keychain)
cd check && nsh test       # a small TSX use of each module, headless
```

`scripts/verify-desktop.sh` runs both, and skips each with a line when
`cargo` or `nsh` is missing.

## Dependencies

| Crate | Licence |
|---|---|
| `nsh-core` 0.10 | Apache-2.0 |
| `keyring` 4.2.0 | MIT OR Apache-2.0 |
| `merman` 0.12.5 (`all-diagrams`, `svg`, `layout-dagre`, `layout-cytoscape`, `layout-elk`) | MIT OR Apache-2.0; brings in `merman-elk-layered` (EPL-2.0) and `cssparser`, `cssparser-macros`, `dtoa-short` (MPL-2.0) |
