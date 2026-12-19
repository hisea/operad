# Minor findings kept from reviews

Minor and nit findings from reviews of merged tasks, copied from the inbox on 2026-12-18. One section per task whose review found them. A cleanup task names the sections it fixes and deletes them from this file in the same change. Line numbers are from the time of the review: find the code by the summary when the line has moved.

## 261217-k5ny Automatic reviews read the whole change (review 261217-zjvw)
- nit `MUTATIONS.md:1013` The 261217-k5ny-M1 row is inserted mid-file, apart from M2-M5 at the end; rows should only be appended. Fix: Leave as is, since the union merge keeps it. In later tasks, append every row at the end of the file.

## 261217-s76j HTTP interface: fixed resources, one description, generated TypeScript and Swift types (review 261217-4j2m)
- minor `src/connection/stream.ts:112` All pieces of one output event are enqueued at once, and the backlog is checked once per write(...frames), not before each piece. A large reply puts the whole of it in the queue, so a slower reader is closed at the next heartbeat or event unless it has read it all by then. Fix: Later task: send the pieces as the reader pulls, or allow the backlog to include the output in flight. The test reads at once, so it does not show this.

## 261217-ujhf iPhone app on the new server: pairing, fixed pages, inbox, chat (review 261217-efnq)
- minor `ios/OperadTests/PairingTests.swift:83` No test shows the pages use the server object the pairing checked. The held-request test only asserts one request and one makeServer call. Fix: Assert that model.server is the FakeServer instance that answered listProjects, and add a mutation row for it.
- minor `ios/OperadTests/PairingTests.swift:223` The refused list has the mapped forms but not [::ffff:0:8.8.8.8], [::8.8.8.8] or [64:ff9b::808:808]. The code refuses them, but nothing pins that. Fix: Add the three addresses to the https-required list in PairingAddressTests.

## 261217-wzxp A task's chat shows its opener's messages as the opener's, not the person's (review 261217-przn)
- nit `MUTATIONS.md:607` Ids 261217-x5wp-M4 and 261217-x5wp-M5 appear twice, both in rows that come from main, not from this task. Fix: Leave them here and drop one pair in a later task on main.

## 261217-x2fz Keep task logs out of git status (review 261217-ewz7)
- minor `MUTATIONS.md:668` The x2fz-M1 to M7 rows are inserted between main's rows (M1 after vfrf-M8, M2 to M5 among the wzxp rows, M6 and M7 before g9ut) instead of being appended after the last row. Fix: Move the seven x2fz rows to the end of the file, after 261217-g9ut-M2, leaving main's rows in place.

## 261217-xpwm Desktop on nsh: the native module (keychain, mermaid) (review 261217-mxpf)
- minor `desktop/native/src/lib.rs:27` The `Keychain` wrappers (the `SystemKeychain` wiring, the fallback when the blocking task fails, and `String` mapping) are never tested for real. The nsh test fakes `Keychain` entirely, and the cargo tests call `keychain::*` directly. Only `Mermaid.render` has a mutation (M11) at this layer. Fix: Add a test that goes through the module's real `Keychain.get/set/delete` exports, for example a macOS-only round trip, and a mutation row for the wrapper.
- minor `desktop/native/src/mermaid.rs:60` When a drawing times out, its thread is left running with no bound on CPU or memory use. Repeated slow or hostile sources (up to 64 KiB each) can pile up threads that never stop. Fix: Cap the number of drawings in flight, for example by refusing a new one with `TOO_SLOW` while a timed-out thread is still alive, or run the drawing in a killable child process. Record the limit for a later task.

## 261218-wh54 Minor findings in files the person accepts (review 261218-6ye4)
- minor `src/platform/watch.ts` The `watch` option's doc comment now says "Parent mode only", but the option replaces the platform watch in either mode; only `clock` and `pollMs` are parent-mode only.
- minor `src/agents/claude/worker.ts:918` Only `followReportedMode` strips control characters and caps the reported mode; the first-init path still writes the raw `message.permissionMode` into the log line. One helper for both, with a test of the first-init path.
- minor `src/agents/access/command.ts:346` A redirection between a find primary and its operand (`find . -path 2>/dev/null '*/node_modules/*'`) is taken as the operand, so the pattern is judged as a path and the command is refused though it is harmless; `<<< word` is read as a glued redirection. Parse find positions over the words with redirections and their targets removed.

## Worker nodes, step 1 (review 261218-tc9f of task 261218-vrrg, 2026-12-18)

- `MUTATIONS.md`: rows 261218-vrrg-M1 to M12 were inserted in the middle; rows are appended only.

## Checks queue (reviews 261218-7g6p of task 261218-3rkr, 2026-12-18)

- ADR 0002 D3 wording about a check waiting for a place.
- `src/projects/check-queue.ts:85`: a capacity race when the queue's places change while runs wait.
- The `list_tasks` tool description does not mention the waiting reason on a working task.

## A failed check on an untouched test (review of task 261218-x5vj, 2026-12-18)

- `src/tasks/tasks.ts:183`: a task waiting for a quiet machine still holds its queue place (`holdsPlace` is true at the check step); ADR 0002 D3 says the wait holds no queue place. Make the stored wait not hold a place, or say "checks queue place" in D3.
- `src/projects/flaky.ts:229`: `isFlaky` compares the load with `cores * 2`, `judgeCheck` with `check.flakyLoadLimit`; use one.
- Wording the task wanted and did not ship (a new line a person sees, owner to decide): "the task did not touch it".

## Work trees removed when a task ends (task 261218-57mw, 2026-12-19)

- `src/projects/cleanup.ts:14`: a merged task's branch deletion is not tried again once its work tree is gone (review 261219-umw5).
- First start with the sweep on the owner's machine: 107 work trees removed, 2 kept with changes; the server printed `could not delete branch work/<id>` for several tasks and 14 `work/*` branches that are ancestors of main are still there. Find why `git branch -d` refused them.
- Closing a task does not stop its running prepare command; the command runs to its end (found by 57mw's held-command test).

## Task kinds, step 2b-1 (review 261219-venk of task 261218-9w9c, 2026-12-19)

- `src/cli/doctor.ts:188`: `checkTaskLinks` opens the store with `openStore()`, read-write, which can create or migrate the store `doctor` is diagnosing. Read through a read-only connection as `checkStore` does.
- `src/tasks/links.ts:149`: a check link ended by the person or by a restart carries no commit; pass the work link's commit on.
- `MUTATIONS.md`: no mutation row names the test of a review's major returning to the same code link.
