# nsh-keychain

A Native Shell module (nshm) that keeps secrets in the system keychain: the
macOS Keychain or the Windows Credential Manager, through the `keyring` crate,
and on iOS the app's own keychain, through the Security framework.
It exports `Keychain.get(service, account)`, `Keychain.set(service, account,
secret)` and `Keychain.delete(service, account)`; TSX imports it from
`nsh-keychain`. The service and account belong to the caller.

```sh
nsh add github:hisea/nsh-keychain
# or, in an app while developing:
nsh add --path ../nsh-keychain
```

```tsx
import { Keychain } from "nsh-keychain";

const kept = await Keychain.get("com.example.app", "https://example.com");
await Keychain.set("com.example.app", "https://example.com", "secret");
await Keychain.delete("com.example.app", "https://example.com");
```

- `get(service, account)` resolves with the secret, or `null` when there is
  none.
- `set(service, account, secret)` keeps the secret, replacing one kept before.
- `delete(service, account)` removes the secret; a missing one is not an error.
- An empty service or account is refused.

A failure rejects with one of these fixed texts, which never include the
secret or the platform's own message:

- `the keychain could not be read`
- `the keychain could not be written`
- `the keychain item could not be removed`

## Platforms

- macOS, and iOS (device and arm64 simulator).
- Windows through `keyring`; not tried there by this package's checks.
- On iOS the items are generic passwords in the app's own keychain access
  group. iOS keeps them when the app is deleted.

## Checks

```sh
cargo test                 # the Rust side, against an in-memory fake and through
                           # the module's exports; on macOS one real round trip
                           # is skipped with a line when there is no keychain
cd check && nsh test       # a small TSX use of the module with a faked keychain
```

`cargo test --locked` also works with the committed `Cargo.lock`.

## Dependencies

| Crate | Licence |
|---|---|
| `nsh-core` 0.10 | Apache-2.0 |
| `keyring` 4.2.0 (not on iOS) | MIT OR Apache-2.0 |
| `security-framework` 3 (iOS) | MIT OR Apache-2.0 |

## Licence

MIT; see `LICENSE`.
