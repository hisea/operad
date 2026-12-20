# Minor findings kept from reviews

Minor and nit findings from reviews of merged tasks, copied from the inbox on 2026-12-18. One section per task whose review found them. A cleanup task names the sections it fixes and deletes them from this file in the same change. Line numbers are from the time of the review: find the code by the summary when the line has moved.

## 261217-ujhf iPhone app on the new server: pairing, fixed pages, inbox, chat (review 261217-efnq)
- minor `ios/OperadTests/PairingTests.swift:83` No test shows the pages use the server object the pairing checked. The held-request test only asserts one request and one makeServer call. Fix: Assert that model.server is the FakeServer instance that answered listProjects, and add a mutation row for it.
- minor `ios/OperadTests/PairingTests.swift:223` The refused list has the mapped forms but not [::ffff:0:8.8.8.8], [::8.8.8.8] or [64:ff9b::808:808]. The code refuses them, but nothing pins that. Fix: Add the three addresses to the https-required list in PairingAddressTests.

## 261217-xpwm Desktop on nsh: the native module (keychain, mermaid) (review 261217-mxpf)
- minor `desktop/native/src/lib.rs:27` The `Keychain` wrappers (the `SystemKeychain` wiring, the fallback when the blocking task fails, and `String` mapping) are never tested for real. The nsh test fakes `Keychain` entirely, and the cargo tests call `keychain::*` directly. Only `Mermaid.render` has a mutation (M11) at this layer. Fix: Add a test that goes through the module's real `Keychain.get/set/delete` exports, for example a macOS-only round trip, and a mutation row for the wrapper.
- minor `desktop/native/src/mermaid.rs:60` When a drawing times out, its thread is left running with no bound on CPU or memory use. Repeated slow or hostile sources (up to 64 KiB each) can pile up threads that never stop. Fix: Cap the number of drawings in flight, for example by refusing a new one with `TOO_SLOW` while a timed-out thread is still alive, or run the drawing in a killable child process. Record the limit for a later task.

## Checks queue (reviews 261218-7g6p of task 261218-3rkr, 2026-12-18)

- ADR 0002 D3 wording about a check waiting for a place.
  Waits for the owner's decision and a task that may change `docs/adr/`.

## A failed check on an untouched test (review of task 261218-x5vj, 2026-12-18)

- `src/tasks/tasks.ts:183`: a task waiting for a quiet machine still holds its queue place (`holdsPlace` is true at the check step); ADR 0002 D3 says the wait holds no queue place. Make the stored wait not hold a place, or say "checks queue place" in D3.
- Wording the task wanted and did not ship (a new line a person sees, owner to decide): "the task did not touch it".

## Work trees removed when a task ends (task 261218-57mw, 2026-12-19)

- Closing a task does not stop its running prepare command; the command runs to its end (found by 57mw's held-command test).

## Task kinds, step 2b-1 (review 261219-venk of task 261218-9w9c, 2026-12-19)

- `src/tasks/links.ts:149`: a check link ended by the person or by a restart carries no commit; pass the work link's commit on.
- `MUTATIONS.md`: no mutation row names the test of a review's major returning to the same code link.

## 261219-fucu (nsh-tailnet as a package)

- minor `scripts/verify-ios-nsh.sh:32` The phone check runs the probe but never the package's own `check/` app (`cd ios/native/nsh-tailnet/check && nsh check && nsh test`), so the example can break unnoticed.
- minor `ios/native/nsh-tailnet/tests/build_rs.rs` No test covers the `nsh-source-dir` layout, where the manifest lies elsewhere than the package (a module installed from GitHub).
- before it is public: an options object for `start`, error texts that tell "not linked" from "start failed", the header names as exports, and a clearer name for `dropSession`.

## 261219-ctzb (a task that changed nothing, 2026-12-19)

- `src/tasks/tasks.ts` `applyCheckPassed`: with the fixed steps and done by acceptance, a task that changed nothing runs the whole check and then waits for acceptance. ADR 0002 says it is done with its last message as the result, and a chain from `kinds` does that. It should also skip the check.

## 261219-cek7 (chains in the desktop, 2026-12-19)

- `desktop/app/menubar.ts` `Tray.set`: while the machine is busy `nsh test` can log "unhandled rejection: Error: host.call("nsh/desktop#Tray.set"): the embedding app did not answer", with every test passing; nothing catches the call's failure.
