# Minor findings kept from reviews

Minor and nit findings from reviews of merged tasks, copied from the inbox on 2026-12-18. One section per task whose review found them. A cleanup task names the sections it fixes and deletes them from this file in the same change. Line numbers are from the time of the review: find the code by the summary when the line has moved.

## 261217-255t Pairing a client: operad pair, client tokens, revoking them (review 261217-sqcv)
- minor `src/cli/main.ts:254` The pair retry loop for an auto-picked name is untested. test/cli/pair.test.ts covers only an explicit --name that already exists. Fix: Add a test where the name is taken between the lookup and the insert, for example by creating a client token in the same store at that moment. Expect `pair` to pick the next numbered name. Record a mutation row for it.
- minor `src/connection/tokens.ts:205` No test shows that `replaceClientToken` replaces an existing token. The only call outside the race test is `serveToken`, and test/heavy/serve.test.ts runs `serve token` only once, with no earlier token. Fix: Add a test where the second `replaceClientToken` call for one name makes the first token fail `verifyClientToken` and the new token pass.

## 261217-5fb8 Desktop on nsh: the chat page (review 261217-pazf)
- minor `desktop/app/chat.tsx:128` The new `if (!stop.signal.aborted)` guard in the send `catch` has no test or mutation row. The tests only cover a send that succeeds after the page is left (M15). Fix: Add a nsh test where the page is left and the server then refuses the send, and assert no refusal is shown. Record a mutation row for removing the guard.

## 261217-5n4w serve stop waits until the server is gone (review 261217-gmxj)
- minor `src/cli/main.ts:178` serveStopBound's fallback for a project with invalid or missing settings, or an unreadable project list, has no test. The only bound test uses a valid longer timeout. Fix: Add a test that serves one project with a malformed project.json and one with a missing project folder. It should check that serve stop still waits the default bound and does not throw. Record the mutation in MUTATIONS.md.

## 261217-84te The step-reap test times out under a full run (review 261217-8bh7)
- nit `src/platform/watch.ts:65` clock, pollMs and watch options are silently ignored when parent is not true; the doc comment says only that the clock schedules the parent mode fallback. Fix: Say 'parent mode only' on each of the three option docs, so a caller does not expect them to affect plain mode.

## 261217-84y6 Desktop: usage in the menu bar and the Terminal page (review 261217-p6wy)
- minor `test/connection/terminals.test.ts:351` The code closes a terminal's stream when its token is renamed away, but the test covers only a revoke, and no mutation row covers the rename branch in `terminalEventStream`. Fix: Add a test that renames the token and expects the stream to end. Add an M-row for the `CLIENT_TOKEN_RENAMED_CAUSE` branch.
- minor `src/platform/pty.ts:171` No test shows that `spawnPty` without `baseEnv` still passes the whole environment. Only the terminal's use of `baseEnv` is tested. Fix: Add a test in test/platform that spawns a pty with no `baseEnv` and checks that a variable set in the server's environment reaches the child. Do the same for the Windows path if it is testable.
- nit `test/connection/terminals.test.ts:303` The 413 test sends a body with a Content-Length but cannot tell a refusal made before reading from one made after reading the whole body. Mutation M12 does fail the no-length case, so the declared-length path is only half pinned. Fix: Check that the declared-length case refuses without reading the body, for example with a body stream that fails if it is read.

## 261217-azuv A model per queue, and per task from the queue's allowed models (review 261217-rmsz)
- minor `test/agents/radian/adapter.test.ts:196` The replace test never has a neighbouring argument, so it does not show other extra arguments are left as they were. Fix: Add arguments such as `--thinking off` before and after the model argument in each case. Assert the argv keeps them in order.
- nit `src/agents/radian/index.ts:286` A trailing `--model` is handled, but `--model --other` has its next flag overwritten with the model, and no test covers it. Fix: Replace the following entry only when it does not start with `-`. Otherwise insert the model after `--model`. Add a test for that case.
- nit `test/tasks/queues.test.ts:186` The schema test reads only `src/tasks/project.schema.json`, so nothing checks that the `src/projects` copy stays equal to it. Fix: Read both copies in the test and assert they are equal, or assert the description on both.

## 261217-bwy6 serve install writes a PATH of absolute folders only (review 261217-ds6f)
- minor `test/cli/service.test.ts:125` The taskXmlText equality assertion is vacuous: taskXmlText does not use spec.path, so it passes whatever servicePath does. The win32 branch is exercised only by the direct servicePath call. Fix: Drop the taskXmlText assertion, or make the Windows task use servicePath and assert on its output. Otherwise note that the Windows task has no PATH.
- minor `src/cli/service.ts:83` When no entry is absolute, servicePath returns an empty string, so the service is installed with an empty PATH. There is no test and no fallback or warning. Fix: Decide the behaviour for an all-filtered PATH (for example keep a default system PATH, or fail with a plain message) and add a test.

## 261217-c6v6 Remove the Electrobun desktop app (review 261217-y8as)
- minor `desktop/src/logic/host.ts:66` Unused Electrobun-era shell protocol types (`UpdateState`, `HostFetch`, `HostAnswer`, `HostEvent`, `ShellRequests`, and `Host`) remain after the old app was removed; nothing outside this file references them, and the file's top comment still describes the removed window/shell fetch bridge. Fix: Delete the unused shell-protocol types and update the file comment to describe only what the Native Shell app actually uses (host types such as `Choice`, `ServerState`, `OpenTarget`, `PairInput`, and `messageOf`).
- minor `desktop/src/logic/tray.ts:69` `MenuConfig`, `menuConfig`, and `trayClick` existed only for the Electrobun tray and are now dead production code kept alive only by `tray.test.ts`. Fix: Remove these Electrobun-only tray helpers and their test, or replace the surrounding comment so no retired-shell scaffolding remains.
- nit `desktop/README.md:152` The `cd app && nsh run App.tsx` command is documented twice (lines 118 and 152). Fix: Remove the duplicate command from one of the two sections.

## 261217-f4un Accept a task by itself after a clean review, except files that need the person (review 261217-2v4t)
- minor `test/heavy/review-auto.test.ts:1011` The accept-throws test does not check that nothing was merged or left half done. Fix: Also assert `merged` is still -1, main's head is unchanged and the task branch is untouched.

## 261217-g9ut A status message without a mode does not end a task's ask path (review 261217-7k5s)
- minor `test/agents/claude/background.test.ts:737` No test for a later plan, acceptEdits, unknown, empty or non-string mode lowering the task; only auto and bypassPermissions are covered. Fix: Add rows for plan, acceptEdits, an unknown string and an empty or non-string mode to the later-report test, with a mutation row if the check is changed.
- nit `src/agents/claude/worker.ts:1261` The log line echoes the raw mode string from claude with no length cap. Fix: Cap or sanitise the reported mode before logging it.

## 261217-gmdk The server's listen addresses are configurable (review 261217-t4mk)
- minor `src/cli/doctor.ts:180` `doctor` validates agents, projects, tailnet, bots and telegram settings, but never reads `listen.json` or calls `checkListenAddresses`, so it reports everything fine when a bad listen address is what stops `serve` from starting, contradicting the dogfood promise that doctor says which setting stopped it. Fix: Add a listen-settings line to `runDoctor` that reads `listen.json` and runs the address check, with a test like the tailnet settings test.
- minor `README.md:39` README and `docs/dogfood.md` say every address besides 127.0.0.1 must be a private address and that `pair` uses the first listed address, but the code also accepts loopback addresses (e.g. `::1`) and `pair` skips loopback and uses the first private address. Fix: Align the docs with the implemented rules (mention loopback and say "first private address"), or disallow non-127 loopback addresses in `checkListenAddresses` and make `pair` use the first listed address.
- minor `test/connection/listen.test.ts:33` The only tests that exercise `serve` passing configured addresses to the server and the server's LAN token/terminal-refusal behaviour are skipped when the machine has no private IPv4 address (common on CI hosts), so mutation rows M5 and M6 rely on tests that may not run; likewise `test/cli/listen.test.ts:74` skips the serve-level test. Fix: Add a non-skipped test for passing the configured addresses and LAN refusal (for example by testing with an injectable listener/loopback alias, or by injecting the server binding), so these behaviours are verified in every environment.
- nit `src/cli/main.ts:136` The new foreground output line `also on ...` is untested and prints a bare origin, while the preceding `serving on` line prints the `/mcp` URL, leaving the two lines inconsistent. Fix: Test the foreground output with configured listen addresses and print the extra addresses consistently (origin or full URL, matching `serving on`).

## 261217-h9we watchFile re-arm test times out under load (review 261217-wu8n)
- minor `test/platform/watch.test.ts:436` The re-arm test never fires the old directory watch, so a stale event being ignored is untested. Fix: After the tick, call oldDirectoryWatch?.("project.json") and expect changes to stay at 1 before firing the new watch.

## 261217-hm2q Built-in tailnet node in the connection module (review 261217-hn76)
- minor `src/connection/tailnet/runtime.ts:932` cleanLogText strips only C0 and C1 control characters. U+2028, U+2029 and bidi controls pass into the log, and the test checks BEL only, not a newline. Fix: Also strip \u2028, \u2029 and \u202a-\u202e, \u2066-\u2069, and add a test with an embedded newline in the login.
- minor `src/connection/tailnet/proxy.ts:69` A local process can send a single X-Forwarded-For naming a listed tailnet address and pass whois. The proxy listens on loopback and cannot tell it from the address Tailscale appended. The bearer token is still required, and the tests cover only a forged prefix. Fix: Note this limit in the design, or bind the proxy so only Tailscale can reach it. Add a test for a single forged address to record the behaviour.
- nit `src/connection/tailnet/status.ts:280` statusMarkdown has no caller and would print the login URL if used. Fix: Remove it, or drop the Login line.

## 261217-k3z5 A find exclusion pattern is not read as a path (review 261217-nk8f)
- minor `src/agents/access/command.ts:338` A shell redirection token in the middle of a find expression makes the parser fall back, so later filter patterns such as `find . -maxdepth 4 2>/dev/null -name '*.ts'` are judged as paths again and refused. Fix: Skip shell redirection words (and their separate target word when needed) while parsing the find expression, and add a match test for a find command with a redirection before a filter.
- minor `src/agents/access/command.ts:283` The new global-option parsing (-H, -L, -P, -D, -O) and -newerXY handling have no test and no mutation row. Fix: Add match tests for a find command with a global option before its start path and one with a -newerXY primary before a filter, with a mutation row for the new parser behavior.

## 261217-k5ny Automatic reviews read the whole change (review 261217-zjvw)
- nit `MUTATIONS.md:1013` The 261217-k5ny-M1 row is inserted mid-file, apart from M2-M5 at the end; rows should only be appended. Fix: Leave as is, since the union merge keeps it. In later tasks, append every row at the end of the file.

## 261217-n7ux Project settings are not reread after a broken save (review 261217-urb3)
- minor `test/heavy/settings-watch.test.ts:731` The new test covers only the project settings file. The agents settings, bots and projects-list reloads also call noteGoodRead, and no test or mutation covers them. Fix: Add a short test for each of the other three reload paths, or one table-driven test. Record a mutation for each in MUTATIONS.md, or say in the task result that the other paths are covered only through the shared helper.

## 261217-ndk3 Desktop on nsh: shell, pairing, service, fixed pages, inbox (review 261217-qrph)
- minor `docs/adr/0002-core.md:35` ADR 0002 D2 names `desktop/src/shared/words.ts` as the apps' word list, but this change moved the file to `desktop/src/logic/words.ts`, so the ADR now points at a path that does not exist. Fix: In a later docs-only commit merged with the code, update the path in D2. The ADR was left alone here, so this does not break the rule on ADR changes.
- minor `desktop/app/ports.ts:85` `local`, `mayAsk`, `askToRegister` and the settings read and write are wired to the real `fs`, `AlertDialog` and `fetch` and have no test of their own. `App.test.tsx` replaces these modules, and M8 covers only the asked-once flag. Fix: Later, add a `nsh test` that runs `ports.ts` against a temporary home folder. It should check the written `desktop.json`, and that `askedService` is recorded before the question is shown.

## 261217-rfpr Review a task by itself and send major findings back, up to two rounds (review 261217-tawa)
- minor `src/tasks/runner.ts:175` oneLine strips C0/C1 control characters and whitespace but leaves Unicode format characters (bidi overrides U+202A-202E and U+2066-2069, zero-width U+200B-200F) in finding fields; the number of findings in one reply is also uncapped Fix: Also strip \p{Cf} characters in oneLine and cap how many findings go into one reply, with a test.

## 261217-s2st A connected session learns about tools added after a server restart (review 261217-sbst)
- minor `test/connection/bridge.test.ts:455` The stalled-call and stalled-refresh tests don't assert that the timeout leaves no timer or listener behind. Dropping the clearTimeout or removeEventListener in boundedSignal.close() would pass unnoticed. Fix: After the timeout and after a normal call, assert that clock.pending returns to only the reconnect wait, and that stop.signal has no leftover abort listener. Add a MUTATIONS.md row for skipping close().

## 261217-s76j HTTP interface: fixed resources, one description, generated TypeScript and Swift types (review 261217-4j2m)
- minor `src/connection/stream.ts:112` All pieces of one output event are enqueued at once, and the backlog is checked once per write(...frames), not before each piece. A large reply puts the whole of it in the queue, so a slower reader is closed at the next heartbeat or event unless it has read it all by then. Fix: Later task: send the pieces as the reader pulls, or allow the backlog to include the output in flight. The test reads at once, so it does not show this.
- nit `src/connection/stream.ts:14` The header comment line 'agent's output goes out in pieces below the limit. A comment line every `heartbeatMs`…' is over-long after the edit. Fix: Rewrap the comment.

## 261217-sc5g  (review 261217-4a6s)
- minor `src/projects/merge.ts:116` The merge attempt registry is a module-level global, so one runner's stop waits for every runner's merge attempts. Fix: Keep the attempt set in a per-runner or per-project object and have the runner wait only on its own attempts.
- minor `src/tasks/runner.ts:768` The stop marker is removed only when the next drive of the same task starts. If the task is never driven again (finished, removed, or its project gone), the marker stays in the store. If a later cancellation is a user cancel, it would not count toward MAX_CONTINUES. Fix: Clear the marker when the task reaches a terminal state, or record the stop in a way that expires with the run.

## 261217-tpmt Desktop on nsh: menu bar usage, Terminal page, Electrobun removed (review 261217-8kzc)
- minor `desktop/src/mainview/pages/terminal.tsx:12` The old Electrobun Terminal page still has its own `START_SIZE`, and the new `Terminals` class has another one in `terminals.ts`. Only `terminalName` was moved to the shared file, so the two pages can drift apart. Fix: Import `START_SIZE` from `../../logic/terminals` here, or remove the Electrobun page in the task that retires it.

## 261217-ujhf iPhone app on the new server: pairing, fixed pages, inbox, chat (review 261217-efnq)
- minor `ios/OperadTests/PairingTests.swift:83` No test shows the pages use the server object the pairing checked. The held-request test only asserts one request and one makeServer call. Fix: Assert that model.server is the FakeServer instance that answered listProjects, and add a mutation row for it.
- minor `ios/OperadTests/PairingTests.swift:223` The refused list has the mapped forms but not [::ffff:0:8.8.8.8], [::8.8.8.8] or [64:ff9b::808:808]. The code refuses them, but nothing pins that. Fix: Add the three addresses to the https-required list in PairingAddressTests.

## 261217-vfrf A merge does not take an agent's place in the queue (review 261217-68b7)
- minor `src/projects/merge.ts:506` If request.commit() throws after main moved (for example a store write failure), commitResult swallows the error into a conflict result. The task then goes pending with the message but nothing is logged, and main has already moved. Fix: Log the error with the task id and the new head when commitResult catches. Treat a non-cancel error from commit after the main write as 'merged, record failed' and not as a conflict.

## 261217-wzxp A task's chat shows its opener's messages as the opener's, not the person's (review 261217-przn)
- nit `MUTATIONS.md:607` Ids 261217-x5wp-M4 and 261217-x5wp-M5 appear twice, both in rows that come from main, not from this task. Fix: Leave them here and drop one pair in a later task on main.

## 261217-x2fz Keep task logs out of git status (review 261217-ewz7)
- minor `src/projects/log.ts:126` Distinct ids can still share a log folder: a safe id equal to another id's `<cleaned>-<hash>` output, and ids that differ only in case on a case-insensitive filesystem. Fix: Also hash a safe name that ends in `-<8 hex>`, and hash any name that differs only in case (or put a lowercase-safe marker on every kept name). Lengthen the hash. Add tests for `a/b` against its own output and for `Abc` against `abc`.
- minor `MUTATIONS.md:668` The x2fz-M1 to M7 rows are inserted between main's rows (M1 after vfrf-M8, M2 to M5 among the wzxp rows, M6 and M7 before g9ut) instead of being appended after the last row. Fix: Move the seven x2fz rows to the end of the file, after 261217-g9ut-M2, leaving main's rows in place.
- nit `src/cli/adapters.ts:50` The error text "the pi adapter needs the home" uses the internal word "adapter", and `makeAdapter` still allows a config without `home` for pi. Fix: Make `home` required for the pi case in the type, or reword the error without the internal name.

## 261217-xpwm Desktop on nsh: the native module (keychain, mermaid) (review 261217-mxpf)
- minor `desktop/native/src/lib.rs:27` The `Keychain` wrappers (the `SystemKeychain` wiring, the fallback when the blocking task fails, and `String` mapping) are never tested for real. The nsh test fakes `Keychain` entirely, and the cargo tests call `keychain::*` directly. Only `Mermaid.render` has a mutation (M11) at this layer. Fix: Add a test that goes through the module's real `Keychain.get/set/delete` exports, for example a macOS-only round trip, and a mutation row for the wrapper.
- minor `desktop/native/src/mermaid.rs:60` When a drawing times out, its thread is left running with no bound on CPU or memory use. Repeated slow or hostile sources (up to 64 KiB each) can pile up threads that never stop. Fix: Cap the number of drawings in flight, for example by refusing a new one with `TOO_SLOW` while a timed-out thread is still alive, or run the drawing in a killable child process. Record the limit for a later task.

## 261217-ydcu agy read-only: turn off subagent and swarm workspaces (review 261217-rnga)
- minor `src/agents/settings.ts:147` The agents.json schema declares readOnlyTools with uniqueItems: true, but readAgentSettings still accepts duplicate tool names; duplicates are only caught later when a read-only run starts, while other runs silently accept the invalid settings. Fix: Reject duplicate entries in readAgentSettings with a clear validation message and add a test for a duplicated readOnlyTools list.
- minor `src/agents/agy/tools.ts:69` readOnlyToolsProblem uses a plain-object lookup, so inherited names such as "constructor" or "toString" look like known tools instead of failing as unknown; the same lookup issue exists for addedTools at line 106. Fix: Use Object.hasOwn(table.tools, tool) (and Object.hasOwn(tools, name) for addedTools) or null-prototype maps, and add a test using an inherited property name.

## 261217-yyvz Desktop app on the new server: shell, pairing, fixed pages, inbox, chat (review 261217-c46p)
- minor `desktop/test/bun/tray.test.ts:62` No test asserts the tray's login menu entry holds no URL. The test only checks labels, and it feeds `choose` a hostile `{url}` payload, which the code ignores. Fix: Assert that the login entry from `itemEntry` equals `{ type: "normal", label, action: "open-login" }` with no `data`. Add a tray test where the read fails or the server is absent, so choosing the entry opens nothing.

## 261217-zrxx agy: a turn that ends without words is asked once for its answer, then fails (review 261217-ek36)
- minor `src/agents/acp/session.ts:579` The follow-up callback does not check whether the run is stopping, and AcpClient does not suppress nextPrompt while cancelling. If stop is requested during a silent turn and the agent answers with end_turn rather than cancelled, the adapter still sends a follow-up prompt after the stop, so the run waits for the extra turn or the cancel grace timer. Fix: Return undefined from nextPrompt when runtime.stopped is true (and/or skip nextPrompt in AcpClient when cancelling), and add a test for stopping during a silent turn that ends end_turn.
- minor `src/agents/acp/acp.ts:440` When nextPrompt sends a second session/prompt, the stopped result from the first turn (including its usage and meta) is discarded. Only the final response's usage reaches mapEnd, so a follow-up run under-reports the token usage of the first turn. Fix: Accumulate usage across follow-up turns and include it in the final stopped end, and assert the total in the follow-up test.
- nit `test/agents/agy/fake-agy-acp-server.ts:354` The fake server handles a silent-twice mode that is never used and is not listed in the header's mode list. Fix: Use silent-twice for the two-silent-turns test and document it, or remove the unused branch.

## 261217-zxrq Wire bots into the running server (review 261217-89ns)
- minor `src/bots/memory.ts:239` A symlinked memory/topics directory is followed, so topics outside the bot's memory are listed and readable; the test covers only a symlinked file. Fix: Skip the root if lstat shows a symlink, or compare realpath against the memory root before listing. Add a test with a symlinked topics folder.
- minor `src/tasks/runner.ts:783` Bot tasks are correctly excluded from automatic reviews (owner.type must be project), but no test shows a bot task gets no review when a project sets review. Fix: Add a test with a project that sets review and a bot task that reaches pending, and assert that no review task opens.
- minor `src/bots/settings.ts:84` bots.json is validated by hand and not against bots.schema.json; the test only checks the schema's $id, so the two can drift. Fix: Add a test that checks the schema's property list and required keys against the validator's accepted fields (BOT_FIELDS), or note in the task result that validation follows the other readers.

