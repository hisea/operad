# Minor findings kept from reviews

Minor and nit findings from reviews of merged tasks, copied from the inbox on 2026-12-18. One section per task whose review found them. A cleanup task names the sections it fixes and deletes them from this file in the same change. Line numbers are from the time of the review: find the code by the summary when the line has moved.

## 261217-ujhf iPhone app on the new server: pairing, fixed pages, inbox, chat (review 261217-efnq)
- minor `ios/OperadTests/PairingTests.swift:83` No test shows the pages use the server object the pairing checked. The held-request test only asserts one request and one makeServer call. Fix: Assert that model.server is the FakeServer instance that answered listProjects, and add a mutation row for it.

## 261217-xpwm Desktop on nsh: the native module (keychain, mermaid) (review 261217-mxpf)
- minor `desktop/native/src/lib.rs:27` The `Keychain` wrappers (the `SystemKeychain` wiring, the fallback when the blocking task fails, and `String` mapping) are never tested for real. The nsh test fakes `Keychain` entirely, and the cargo tests call `keychain::*` directly. Only `Mermaid.render` has a mutation (M11) at this layer. Fix: Add a test that goes through the module's real `Keychain.get/set/delete` exports, for example a macOS-only round trip, and a mutation row for the wrapper.

## Checks queue (reviews 261218-7g6p of task 261218-3rkr, 2026-12-18)

- ADR 0002 D3 wording about a check waiting for a place.
  Waits for the owner's decision and a task that may change `docs/adr/`.

## A failed check on an untouched test (review of task 261218-x5vj, 2026-12-18)

- Wording the task wanted and did not ship (a new line a person sees, owner to decide): "the task did not touch it".

## 261219-fucu (nsh-tailnet as a package)

- before it is public: an options object for `start`, error texts that tell "not linked" from "start failed", the header names as exports, and a clearer name for `dropSession`.

## 261221-385f (review 261221-wkqf, 2026-12-21)

- `src/tasks/tasks.ts:2831`: the test for a check waiting for a quiet machine starts tasks by hand and has no queued rival, so it does not cover the scheduler starting a queued task when a check enters the quiet wait, nor the returning check taking a freed place before a queued task. Add a runner-driven test and a mutation row.
