# Minor findings kept from reviews

Minor and nit findings from reviews of merged tasks, copied from the inbox on 2026-12-18. One section per task whose review found them. A cleanup task names the sections it fixes and deletes them from this file in the same change. Line numbers are from the time of the review: find the code by the summary when the line has moved.

## 261217-5fb8 Desktop on nsh: the chat page (review 261217-pazf)
- minor `desktop/app/chat.tsx:128` The new `if (!stop.signal.aborted)` guard in the send `catch` has no test or mutation row. The tests only cover a send that succeeds after the page is left (M15). Fix: Add a nsh test where the page is left and the server then refuses the send, and assert no refusal is shown. Record a mutation row for removing the guard.

## 261217-c6v6 Remove the Electrobun desktop app (review 261217-y8as)
- minor `desktop/src/logic/host.ts:66` Unused Electrobun-era shell protocol types (`UpdateState`, `HostFetch`, `HostAnswer`, `HostEvent`, `ShellRequests`, and `Host`) remain after the old app was removed; nothing outside this file references them, and the file's top comment still describes the removed window/shell fetch bridge. Fix: Delete the unused shell-protocol types and update the file comment to describe only what the Native Shell app actually uses (host types such as `Choice`, `ServerState`, `OpenTarget`, `PairInput`, and `messageOf`).
- minor `desktop/src/logic/tray.ts:69` `MenuConfig`, `menuConfig`, and `trayClick` existed only for the Electrobun tray and are now dead production code kept alive only by `tray.test.ts`. Fix: Remove these Electrobun-only tray helpers and their test, or replace the surrounding comment so no retired-shell scaffolding remains.
- nit `desktop/README.md:152` The `cd app && nsh run App.tsx` command is documented twice (lines 118 and 152). Fix: Remove the duplicate command from one of the two sections.

## 261217-k5ny Automatic reviews read the whole change (review 261217-zjvw)
- nit `MUTATIONS.md:1013` The 261217-k5ny-M1 row is inserted mid-file, apart from M2-M5 at the end; rows should only be appended. Fix: Leave as is, since the union merge keeps it. In later tasks, append every row at the end of the file.

## 261217-ndk3 Desktop on nsh: shell, pairing, service, fixed pages, inbox (review 261217-qrph)
- minor `docs/adr/0002-core.md:35` ADR 0002 D2 names `desktop/src/shared/words.ts` as the apps' word list, but this change moved the file to `desktop/src/logic/words.ts`, so the ADR now points at a path that does not exist. Fix: In a later docs-only commit merged with the code, update the path in D2. The ADR was left alone here, so this does not break the rule on ADR changes.
- minor `desktop/app/ports.ts:85` `local`, `mayAsk`, `askToRegister` and the settings read and write are wired to the real `fs`, `AlertDialog` and `fetch` and have no test of their own. `App.test.tsx` replaces these modules, and M8 covers only the asked-once flag. Fix: Later, add a `nsh test` that runs `ports.ts` against a temporary home folder. It should check the written `desktop.json`, and that `askedService` is recorded before the question is shown.

## 261217-s76j HTTP interface: fixed resources, one description, generated TypeScript and Swift types (review 261217-4j2m)
- minor `src/connection/stream.ts:112` All pieces of one output event are enqueued at once, and the backlog is checked once per write(...frames), not before each piece. A large reply puts the whole of it in the queue, so a slower reader is closed at the next heartbeat or event unless it has read it all by then. Fix: Later task: send the pieces as the reader pulls, or allow the backlog to include the output in flight. The test reads at once, so it does not show this.

## 261217-tpmt Desktop on nsh: menu bar usage, Terminal page, Electrobun removed (review 261217-8kzc)
- minor `desktop/src/mainview/pages/terminal.tsx:12` The old Electrobun Terminal page still has its own `START_SIZE`, and the new `Terminals` class has another one in `terminals.ts`. Only `terminalName` was moved to the shared file, so the two pages can drift apart. Fix: Import `START_SIZE` from `../../logic/terminals` here, or remove the Electrobun page in the task that retires it.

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

## 261217-yyvz Desktop app on the new server: shell, pairing, fixed pages, inbox, chat (review 261217-c46p)
- minor `desktop/test/bun/tray.test.ts:62` No test asserts the tray's login menu entry holds no URL. The test only checks labels, and it feeds `choose` a hostile `{url}` payload, which the code ignores. Fix: Assert that the login entry from `itemEntry` equals `{ type: "normal", label, action: "open-login" }` with no `data`. Add a tray test where the read fails or the server is absent, so choosing the entry opens nothing.

## 261218-wh54 Minor findings in files the person accepts (review 261218-6ye4)
- minor `src/platform/watch.ts` The `watch` option's doc comment now says "Parent mode only", but the option replaces the platform watch in either mode; only `clock` and `pollMs` are parent-mode only.
- minor `src/agents/claude/worker.ts:918` Only `followReportedMode` strips control characters and caps the reported mode; the first-init path still writes the raw `message.permissionMode` into the log line. One helper for both, with a test of the first-init path.
- minor `src/agents/access/command.ts:346` A redirection between a find primary and its operand (`find . -path 2>/dev/null '*/node_modules/*'`) is taken as the operand, so the pattern is judged as a path and the command is refused though it is harmless; `<<< word` is read as a glued redirection. Parse find positions over the words with redirections and their targets removed.
