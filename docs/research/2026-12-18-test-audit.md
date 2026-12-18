# Test audit — 2026-12-18

Scope: every test file under `test/` (158 files, about 1,911 tests in the three logs
read below) and `desktop/test/` (14 files, about 109 tests), the test edits since
`a85dcda`, the check runner in `src/tasks/` and `src/projects/`, and the old
repository's test rules (`~/Code/operad`, read only). This task changes only this
file: no code and no test was edited, no timeout raised, no retry added.

The work brief changed during the task: the suite was **not** run by this task, and
the 5+5 repeated runs were not done. Measurements below come from the server's own
check logs (three recent complete suite runs) and from reading the sources. The
machine was not quiet when the logs were read: 10 cores, 1-minute load average
3.91–4.66 (5-minute 4.46–4.58, 15-minute 5.37–5.91), with other task checks writing
new check logs while this report was written (the newest full check log was
`task-261218-ywrq-r1-check.log` at 14:37, and `task-261218-r3pm-r3-check.log` was
being written at 14:47). The numbers are therefore numbers from a busy machine.

## 1. What to act on first

### Finding 1 (first): `waitForFile` / `waitForPid` can miss the write and hang

`test/support.ts:130` (`waitForFile`) and `test/support.ts:200` (`waitForPid`) call
`waitForEntry`, which arms `watchDirectory(directory, …, { parent: true })`
(`test/support.ts:141-162`) and sleeps on a promise resolved only by the watch
callback. In parent mode the fallback timer in `src/platform/watch.ts:155-255`
compares only `directorySignature` (`dev:ino:mtimeNs:ctimeNs`,
`src/platform/watch.ts:134-145`). Writing new content into a file that already
exists changes no directory metadata, so when macOS coalesces or misses the watch
event there is no further report; `waitForPid` waits forever and the test dies at
the 30 s bun timeout. `waitForFile` also resolves on `existsSync` alone, so a file
created empty before its content is written can wake it too early. The same
weakness is in the server: `watchLauncherNotice` in `src/platform/windows-run.ts:276-301`
uses parent-mode `watchDirectory` and reads the notice in `look()`; a notice written
into an existing file (or the create event landing before the write) is not noticed
again if the watch event is missed. Other server watchers are safe because
`watchServeStopRequest` (`src/platform/serve-presence.ts:234-268`), the codex/grok
level checks (`src/agents/codex/index.ts:466-489`,
`src/agents/grok/index.ts:328-351`) and `watchFile` (`src/platform/watch.ts:398-538`,
whose fallback compares `fileStat` including size/mtime) read the content on a timer;
`waitForChange` (`src/platform/watch.ts:557-595`) resolves on every fallback tick.

The tests that wait this way are the 63 tests (21 files) below; all call
`waitForFile` / `waitForPid` from `test/support.ts` (a local `waitForFile` in
`test/agents/pi/adapter.test.ts:100` loops over `waitForChange(…, 50)` and is not
this bug).

| file | tests (line of call) |
|---|---|
| `test/agents/agy/adapter.test.ts` | cancel sends session/cancel and ends cancelled (L521-522); stopping during a silent turn that ends end_turn sends no follow-up (L534) |
| `test/agents/codex/adapter.test.ts` | cancel sends turn/interrupt and ends cancelled (L441-442); a server that ignores an interrupt is killed after the grace (L455-456); a message sent mid-run steers the turn (L492); a message before a turn that never starts is reported not taken (L515); the live level dropping below full stops the run at once with a lowered message (L628-629); a lowered live level is found by the timer when the directory watch misses it (L656-657) |
| `test/agents/grok/adapter.test.ts` | a run stops as failed when the live level is lowered below full (L384); a lowered live level is found by the timer when the directory watch misses it (L406); cancel sends session/cancel and ends cancelled (L452-453) |
| `test/agents/radian/adapter.test.ts` | cancel sends session/cancel and ends cancelled (L492-493); a message during a run is steered and counted as taken (L506); a message radian did not take is refused (L521); a radian without the steer capability refuses a message, including one sent early (L536); named MCP servers are written to a config that is removed when the run ends (L552) |
| `test/agents/runtime/process.test.ts` | terminate sends SIGTERM and lets the program flush before it ends (L143) |
| `test/cli/serve-stop.test.ts` | a real child process that stops slowly is waited for, and a start beside it says it is stopping (L195, L211); a stop that sent no signal leaves no stopping marker, so the next serve says the server runs (L360) |
| `test/connection/tailnet/crash.test.ts` | a killed child leaves no proxy listener or running source behind (L52) |
| `test/heavy/pi-worker.test.ts` | a live level lowered to ask applies to the next call of the same run (L616 through `waitForFileSeen`) |
| `test/heavy/process-group.test.ts` | a child forked as a line that ended is signaled does not outlive it (L189); a cancelled line still takes SIGTERM, the grace and SIGKILL (L217); the sentinel does not outlive the run (L239); the sentinel survives the stop's SIGTERM (L287, L294); a stop before ready waits for the sentinel's trap (L370); a child forked as the group is signaled does not outlive the stop (L502, L504); a line still running when its host dies is stopped with its sentinel (L634-635); a sentinel whose host was killed ends when its line finishes (L673) |
| `test/heavy/process-session-windows.test.ts` | runs the worker in a job and stops it after the stop line and grace period (L89); a worker that ignores the stop line is ended only after the grace period (L142) |
| `test/heavy/process-session.test.ts` | stop kills a child that ignores abort and ends the session once with cancelled (L164); stop sends SIGTERM first so the child can clean up and write its cancelled result (L293); stop kills a detached descendant of the worker after the grace period (L311-312); when the host dies the worker watcher kills the worker group (L391) |
| `test/heavy/projects.test.ts` | a reply during the gate's removal sees a merged task and opens a follow-up (L570); a superseded check run does not remove the newer run's gate (L821, L823); aborting one request in a merge batch cancels the batch command and checks the rest alone (L1468) |
| `test/heavy/review-auto.test.ts` | a killed server comes back with the same task in review and its review still working (L1871) |
| `test/heavy/runner.test.ts` | a prepare cut off by the stop stays at prepare and runs again after a restart (L407-408); a check cut off by the stop stays at check and runs again after a restart (L448-449); a merge cut off by the stop is redone once after a restart (L494-495); a merge whose main was already written finishes on restart without applying it again (L546); a stop during a batch merged check stops its command and keeps the tasks in merge (L652-654); a check command that ignores TERM has its group gone within the grace when stopped (L786-788); a merge command that ignores TERM has its group gone when the stop returns (L840-842); the closed guard in merge does not record a failure after a stop (L966) |
| `test/heavy/serve.test.ts` | serve stops a long prepare command and exits quickly (L209-211); serve waits for a merge command that ignores TERM before it exits (L268-270) |
| `test/heavy/spawn-watched.test.ts` | the watcher and leftover group children end with the command even when the parent stays alive (L80, conditional on not win32); on Windows it starts through the launcher in a job and closes the job when the program exits (L107); on Windows a kill asked of the process ends its job (L139) |
| `test/heavy/step-reap.test.ts` | a system shell that starts the marked process again is stopped with it (L247) |
| `test/heavy/usage-claude.test.ts` | the home's install is loaded, asks once without a prompt, and leaves no claude behind (L127); a claude that outlives its close is stopped, so no reading leaves one (L168); on Windows the reading starts claude in a job and its close ends that job (L273, L286) |
| `test/heavy/usage-process.test.ts` | stops a command that ignores TERM when its timeout fires on the injected clock (L104); stops an app-server that ignores TERM by killing its group (L183); closes the app-server's pipes when the reading ends (L208) |
| `test/platform/windows-job.test.ts` | a shell line runs through Git's sh and its background process is ended with the tree (L875); a step ends a job that is still open as the step ends (L894) |
| `test/support.test.ts` | waiting for a pid file checks again when its folder was not there to watch (L33); a pid file with an invalid pid fails and names the file and value (L51, deterministic rejection, no wait) |

Proposed fix (size S/M, **touches `src/platform/`**, which only the person accepts):
make `test/support.ts` wake every 100 ms as the old repository did (`while
(!existsSync(path)) await waitForChange(dirname(path), basename(path), 100)` for
`waitForFile`; read the pid again on each 100 ms wake for `waitForPid`), and add a
regression test that overwrites an existing file with a watch that drops events.
Fix the parent-mode fallback in `src/platform/watch.ts` (or make
`watchLauncherNotice` read the notice on a timer); add a test with a pre-existing
notice file whose content changes and a dropped watch.

### Finding 2: the last night's edits removed assertions and real-process coverage

- `test/heavy/runner.test.ts` "a check command that ignores TERM has its group gone
  within the grace when stopped" and "a merge command that ignores TERM has its
  group gone when the stop returns": before they asserted
  `Date.now() - startedAt < KILL_GRACE_MS + DRAIN_GRACE_MS + 500` and then
  `waitForGone(pid, 250)` / `waitForGone(childPid, 250)`; now they assert only
  `expect(alive(pid)).toBe(false)` / `expect(alive(childPid)).toBe(false)`
  immediately after `stop()` (L790-791, L844-845). The bounded-stop behaviour lost
  its only integration test, and the replacement is an instant liveness check that
  can see a zombie or a process not yet reaped. Branch `work/261218-2435` removed
  only the wall-clock bound and kept `waitForGone`; main chose the different
  `alive` replacement (`10cdeec`). The injected-clock `createGroupStop` tests in
  `test/heavy/process-group.test.ts` still check the grace order, but not the
  runner path.
- `test/heavy/serve.test.ts` "serve stops a long prepare command and exits quickly"
  and "serve waits for a merge command that ignores TERM before it exits": before
  they started the real `bin/operad.ts serve` process, sent it `SIGTERM`, awaited
  its exit (the first asserted elapsed `< 4_000`), and used `waitForGone` for the
  command children; now they call `openServe()` in-process and `serve.stop()` with
  a manual clock, assert `clock.now() === 0`, and again use instant
  `alive(...) === false` (L215-216, L274-275). The real CLI server's signal/exit
  path and the stop bound lost their only test in this file; the `operad serve`
  stop via CLI process was also replaced in "a task opened over MCP…" by an
  in-process `main(["serve", "stop"])`.
- `test/heavy/process-group.test.ts` "a child forked as the group is signaled does
  not outlive the stop": before it ran 40 real rounds of `sleep 60` and asserted
  `cancelled`; now it is one deterministic script that forks on TERM, uses a gated
  clock, and waits with `waitForGone(childPid)` (L478-513). The 40-round natural-race
  coverage is gone, but the controlled fork is stronger about the child being gone.
- `test/heavy/settings-watch.test.ts` "a file replaced by write-and-rename still
  applies" was correctly moved to an injected watch with a manual fire; its
  assertions are unchanged. The other 10 tests in that file still wait on the real
  500 ms fallback.
- Branch `work/261218-74dc` has the same test tree as main (its stdout-pipe and
  stall-reset fixes were superseded). `work/261218-3rkr`, `work/261218-r3pm`,
  `work/261218-wh54` and `work/261218-ywrq` add the next features' tests (checks
  queue, changed-part check, two parse/cap tests, retryable failures); they do not
  restore the lost stop assertions. `work/261218-r3pm` should be used to choose
  changed parts, not to drop the server checks of touched server files.

### Finding 3: real-time waits, instant process checks and shared-state tests remain

- 24 tests set an explicit per-test timeout (mostly 20 s; see §2.2); the suite
  command's timeout is 30 s, so the 20 s arguments can fail a slow test earlier
  than the suite would. 18 tests use `expect(alive(pid)).toBe(false)` immediately
  after a stop (§2.4), and 5 more wait on `!alive(pid)` with a real 5–10 s deadline
  and no `ps` diagnostic.
- 65 `waitUntil` call sites in 18 files have a real 2 s default deadline (§2.2).
  The server logs record repeated failures/hangs in exactly these families
  (`waitForFile` / `waitForPid` callers, `settings-watch`, Telegram
  `waitUntil` polls, `codex` level timer, runner/serve stop tests; §4).
- `test/heavy/settings-watch.test.ts` (10 tests), `test/heavy/watch-platform.test.ts`
  (2), `test/connection/tailnet/actions.test.ts` (1), plus `test/support.ts` callers
  still depend on real directory watches. Use the injected watch + manual clock
  pattern already used by three tests in `settings-watch.test.ts`.
- Several tests still use real sleep/deadline: `serve-launchd` (20 s poll, picked
  port), `step-reap` (10 s zombie poll + unbounded `pgrep` loop), `store-crash`
  (15 s per-output timer), `tailnet/crash` (5 s port poll), `terminals` (2 s socket
  timeout), `tailnet/proxy` (10.8 s real idle-timeout test, 20 s test timeout),
  `agents/claude/adapter` (real `Date.now()` in the retry expectation), and the new
  100 ms real cancel grace in `test/agents/agy/adapter.test.ts` "stopping during a
  silent turn…".

### Finding 4: the server turns every failed check into "Fix it and commit"

Today a failed check on an untouched test goes through the same path: the project's
`failed.match` / `failed.rerun` runs each failed test alone once; if it passes the
check passes and a flaky count is stored, but if it fails alone (or the failure is a
timeout or no failed test line matches) `applyCheckFailed` sends the task back to
work with `The checks failed: <reason>. Fix it and commit.` plus the last 2,000
characters of the log (`src/tasks/runner.ts:1327-1336`), for up to
`maxCheckFailures` = 2 failures, then leaves it pending. Nothing checks whether the
branch touched that test file, the machine load at the time, or whether a timeout
alone on a quiet machine is the code. `check.loadLimit` and `check.flakyLoadLimit`
exist in the project schema (`src/tasks/project-settings.ts:101-102`,
`src/tasks/project-settings.ts:804-811`) but no code reads them except to store
them; there is no `runCheckSteadily` / "not the code" classifier as in old
`packages/dev/src/notcode.ts`.

### Finding 5: the old repository's safety practices are mostly absent here

The old repository's table (§6) shows this repository has partial file waiting,
process-gone waiting, port 0, temporary roots and the failed-test-alone rerun, but
has no stress script with a load option and machine-wide lock, does not classify a
check as "not the code", does not wait for a quiet machine, does not fail on
leftover temporary files, has 20 server `setup` definitions + 4 `git` copies + 13
wait helpers, and has no test-driven enforcement of "no wait on a real watch alone"
or "a test survives `--rerun-each`". A stress script and a `--rerun-each` pass are
needed before any further flaky-test work, along with a bound on check suites and
the "untouched test" policy. Existing open tasks `261218-r3pm` (checks by changed
part), `261218-3rkr` (checks take places in a queue) and the task after r3pm
(parallel test processes) cover the check-size and queue parts; what remains after
them is listed in §7.

## 2. Inventory of tests depending on something outside their control

Method: `rg` for `Date.now`, `performance.now`, `Bun.sleep`, `setTimeout`,
`setInterval`, `waitUntil`, `waitForFile`, `waitForPid`, `waitForGone`,
`waitForChange`, `watchDirectory`, `mkdtemp`, `port`, `process.env`, `alive`,
`Bun.spawn`, `spawn`, `timeout`, then every matching test and helper read. Line
numbers are current `main`/this checkout. Desktop tests: all 14 files are pure
logic or a fake client; `desktop/test/logic/request.test.ts` starts two loopback
`Bun.serve({ port: 0 })` servers and awaits `fetch`, with no shared path, fixed port
or timer, so it is fine. No test under `desktop/test/` uses a real sleep, watch,
process or wall clock.

### 2.1 Tests waiting on `waitForFile` / `waitForPid` from `test/support.ts`

Listed in Finding 1 (63 tests in 21 files). The wait is a single `Promise` around
one `watchDirectory` arm; the fallback only reports a **directory** signature
change. Any of these tests can hang to 30 s if the one directory event is missed
for a file whose content is written after creation (or if a marker is pre-created).
`waitForPid` is the higher risk: the pid is written after the file exists.

### 2.2 Other real-time / timer / deadline waits

`waitUntil` call sites (65 calls, 18 files; default 2 s deadline, a few 1–10 s):
each is a real polling loop with `Date.now()` deadline and 10 ms `setTimeout`;
under a busy machine the awaited event can arrive after the deadline and fail with
`timed out waiting for a condition`.

| file | tests / lines using `waitUntil` |
|---|---|
| `test/agents/radian/adapter.test.ts` | cancel sends session/cancel and ends cancelled (L498); a message during a run is steered and counted as taken (L508) |
| `test/bots/serve.test.ts` | helper `waitFor` (L28-34) used by tests in the file |
| `test/chats/chats.test.ts` | helper `waitForSession` (L71) and tests at L180, L266, L596, L606, L613, L661, L670, L827, L910 (1 s), L1130 (1 s) |
| `test/chats/task-chat.test.ts` | a message for a round that waits for a free agent is not waited with (L35); a note is never answered, and a new session is not resumed (L56, L63) |
| `test/connection/http.test.ts` | L221, L242, L279, L305, L318, L352, L375, L420, L449, L468, L536 (one per chat/reply test in the file) |
| `test/connection/local-only.test.ts` | an agent question carrying localOnly true is stored and read as unmarked (L165) |
| `test/connection/scope.test.ts` | a message nobody takes is not stored and starts no session (L73) |
| `test/connection/stream.test.ts` | a reply over the limit reaches a client that reads, in pieces (L214) |
| `test/connection/tailnet/actions.test.ts` | turning the node on and off in tailnet.json starts and closes it (L96, L97, L104) |
| `test/connection/telegram/connection.test.ts` | L55, L62, L149, L169, L233, L259, L312, L327, L372, L397, L412 (all the chat/question/tap tests) |
| `test/connection/telegram/files.test.ts` | a photo's largest size is downloaded… (L110) |
| `test/connection/telegram/pending.test.ts` | setupQuestion helper (L40) and a new question… (L194, L201); a burst of changes… (L280, L282) |
| `test/connection/telegram/serve.test.ts` | a message in an allowed chat… (L71) |
| `test/connection/telegram/source.test.ts` | L69, L101, L144, L167 |
| `test/heavy/process-group.test.ts` | a child forked as a line… (L190, 5 s); a line still running… (L639, 10 s); a sentinel whose host was killed… (L679, 10 s) |
| `test/heavy/projects.test.ts` | aborting one request in a merge batch… (L1472, 3 s) |
| `test/heavy/runner.test.ts` | a stop just before a check command starts… (L704); …a merge command starts… (L746); the closed guard in merge… (L935) |
| `test/platform/windows-job.test.ts` | on Windows only: shell line background process ended (L876, 5 s); step ends a job… (L898, 5 s) |

Other real-time waits (non-`waitUntil`):

| file / test | line | kind and failure |
|---|---|---|
| `test/heavy/serve-launchd.test.ts` "install loads it…" | 37-40, 49-50, 64-82 | `waitForAnswer` loops `fetch` with a 20 s `Date.now` deadline (no sleep between tries), picks a free port by binding `Bun.serve({port:0})` then stopping it and reusing the number, spawns real `operad` children and sets `OPERAD_HOME`/`OPERAD_PORT`/`OPERAD_SERVICE_LABEL`/`OPERAD_SERVICE_DIR`; slow launchd or another process taking the port fails |
| `test/connection/terminals.test.ts` "an input past its length and a body past the limit are refused in one line" | 335 | real `req.setTimeout(2_000)` on a socket request; fails if server response takes >2 s |
| `test/connection/tailnet/crash.test.ts` "a killed child leaves no proxy listener or running source behind" | 22, 37-38, 60 | 250 ms socket timeout per probe and a 5 s `Date.now` poll every 10 ms (`gone`) for the killed child's proxy port; plus waitForFile at L52; fails if port lingers >5 s |
| `test/agents/claude/adapter.test.ts` "rate limit events and a rejected limit survive…" | 523, 550-551 | computes `resetsAt = floor(Date.now()/1000)+3600` and expects `retry_after_secs` in `(3590, 3600]`; stalls/clock crossing make it fail |
| `test/agents/agy/adapter.test.ts` "stopping during a silent turn that ends end_turn sends no follow-up" | 531 | `cancelGraceMs: 100` real timer in the new test; outcome depends on 100 ms scheduling |
| `test/connection/tailnet/proxy.test.ts` "a quiet event stream stays open past Bun's default idle timeout" | 174, 197 | real `setTimeout(…, 10_800)` in a `Bun.serve` stream and a 20 s per-test timeout; deliberate real-time test, slow and dependent on the test timeout under load |
| `test/heavy/step-reap.test.ts` "a process that ended and waits to be reaped is not in the table" | 102-110 | `waitForZombie` polls `ps` every 10 ms with a 10 s deadline; fails on slow process creation/reaping |
| `test/heavy/step-reap.test.ts` "a system shell that starts the marked process again is stopped with it" | 250-253 | unbounded `while (!pgrep -P …)` with 10 ms `setTimeout`; can hang until the 30 s suite timeout |
| `test/heavy/store-crash.test.ts` "SIGKILL mid-append leaves whole batches…" | 50-55, 113-197 | `withTimeout` real 15 s timer around each of six child processes' stdout lines, and a 30 s per-test timeout; slow child startup fails |
| `test/heavy/file-lock.test.ts` "a lock whose pid now belongs to another process is taken over" | 289 | uses `Date.now()/1000 - process.uptime()` to build an old lock mtime; small clock/uptime dependence; test has explicit 1 s/30 s timeouts (L162, L366) |
| `test/heavy/usage-claude.test.ts` "a claude that outlives its close is stopped…" | 137 | `Date.now()` in marker env name only (identifier, not a timing assertion) |
| `test/connection/server.test.ts` "a session last-use fact leaves its open stream open" | 354 | passes `() => Date.now() + 120_000` as the last-use clock; far-future real time input, no timing assertion (safe unless the clock jumps) |
| `test/chats/chats.test.ts` flush helper | 85 | `setTimeout(resolve, 0)` real 0 ms yield; only flushes microtasks, not a deadline |
| `test/heavy/process-group.test.ts` "a stop before ready waits for the sentinel's trap" | 329-366 | real sentinel script sleeps 0.3 s before installing its trap; gated clock holds the wait, so the assertion is race-controlled, but the fixture still uses real sleep; test has explicit 20 s timeout |

Per-test timeout arguments (24 tests; the suite uses `--timeout 30000`, so the
20 s arguments are **shorter** than the suite default and can fail a slow test
earlier): `test/heavy/usage-claude.test.ts:289` (20 s), `test/heavy/store-crash.test.ts:197`
(30 s), `test/heavy/usage-process.test.ts:195,214` (20 s), `test/heavy/file-lock.test.ts:162`
(1 s), `:366` (30 s), `test/heavy/process-session-windows.test.ts:99,125,160` (20 s),
`test/heavy/spawn-watched.test.ts:111,155` (20 s), `test/heavy/process-group.test.ts:191`
(20 s), `:513` (60 s), `:615` (10 s), `:657` (20 s), `test/agents/runtime/process.test.ts:171`
(20 s), and `test/platform/windows-job.test.ts:227,343,361,417,445,556,877,899`
(20 s each). Two `}, 1_500);` lines in `test/agents/limits.test.ts:766,802` are
inside `clock.setTimeout`, not test timeouts.

### 2.3 Real directory watches / real fallback timers

| file / tests | kind and failure |
|---|---|
| `test/heavy/settings-watch.test.ts` (14 tests; 10 real waits): raising a queue's places… (L153); lowering a queue's places… (L188); a changed model… (L236); an invalid file… (L282); a new project in projects.json can take a task (L351); a removed project… (L401); a half-written file… (L557); two quick changes end with the last applied (L600); a project added while the server runs… (L690); raising an agent's session count… (L820) | default `watchFile` uses real `fs.watch` plus a 500 ms real fallback timer; tests await `nextLog` with no event deadline, so a missed event is recovered only by the 500 ms timer, and a slow watch/timer can meet the 30 s timeout. (The write-and-rename test L507, the injected-clock `projects.json` test L643 and the good-read test L740 use injected watch/clock and are fine.) |
| `test/heavy/watch-platform.test.ts` "watchFile reports a change through the real platform watch" (L10) and "watchDirectory in parent mode reports a missing directory appearing…" (L35) | wait on promises resolved only by the real `fs.watch`/real fallback timer with no bounded look-again and no timeout; a missed event/timer hangs to 30 s |
| `test/connection/tailnet/actions.test.ts` "turning the node on and off in tailnet.json…" (L56-108) | real `watchFile` fallback timer + `waitUntil` 2 s deadline for settings reload; fails if reload event/timer exceeds 2 s |
| `test/heavy/settings-watch.test.ts` tests using injected watch (`a file replaced by write-and-rename…`, `projects.json re-reads on the injected clock…`, `a good read after a failed read…`) | fine: no real watch event; explicit injected fires/clock |
| `test/store/watch.test.ts` all 13 tests | fine: injects `fireableRepeat` / `fireableWatch`; no real timer/watch |
| `test/platform/watch.test.ts` all 14 tests | fine: injects watch/timer/clock (the "without options" test only checks function identity and never waits) |

### 2.4 Real child processes, liveness races and order

Instant liveness assertions after a stop (kind: real process end raced against the
assertion; can fail on a zombie, a not-yet-reaped process, or a lost signal):

| file | test | line |
|---|---|---|
| `test/heavy/runner.test.ts` | a check command that ignores TERM has its group gone within the grace when stopped | 790-791 |
| `test/heavy/runner.test.ts` | a merge command that ignores TERM has its group gone when the stop returns | 844-845 |
| `test/heavy/serve.test.ts` | serve stops a long prepare command and exits quickly | 215-216 |
| `test/heavy/serve.test.ts` | serve waits for a merge command that ignores TERM before it exits | 274-275 |
| `test/heavy/usage-claude.test.ts` | on Windows the reading starts claude in a job and its close ends that job | 288 |
| `test/heavy/usage-process.test.ts` | stops a command that ignores TERM when its timeout fires… | 110 |
| `test/heavy/usage-process.test.ts` | stops an app-server that ignores TERM by killing its group | 191 |
| `test/heavy/process-group.test.ts` | the sentinel does not outlive the run | 240 |
| `test/heavy/process-group.test.ts` | the sentinel survives the stop's SIGTERM | 300 |
| `test/heavy/process-group.test.ts` | a stop before ready waits for the sentinel's trap | 371 |
| `test/heavy/process-group.test.ts` | a line still running when its host dies… | 640-641 |
| `test/heavy/process-group.test.ts` | a sentinel whose host was killed… | 680 |
| `test/agents/radian/adapter.test.ts` | cancel sends session/cancel and ends cancelled | 499 (after waitUntil L498) |

`waitUntil(() => !alive(pid), …)` with a real deadline and a generic timeout message
(no `ps` state): `test/heavy/process-group.test.ts:190,639,679`,
`test/agents/radian/adapter.test.ts:498`, `test/platform/windows-job.test.ts:876,898`.
All other real-child tests in `test/heavy/` are **fine** because the outcome does
not depend on how long the process or git takes (the tests start a fixture and
await its event/exit, static repository commands, or controlled clocks):
`test/heavy/background.test.ts` (2 tests, fake adapter + git);
`test/heavy/mcp.test.ts` (5, git sync and a child whose stdio is awaited);
`test/heavy/models.test.ts` (7, in-process runner/git); `test/heavy/pi-worker.test.ts`
(15, all but the listed wait test await events/ends); `test/heavy/process-group.test.ts`
(21, remaining injected/gated clock tests); `test/heavy/process-session.test.ts`
(17, remaining await worker events/ends); `test/heavy/projects.test.ts` (50, real git
and shell commands awaited; 3 with waits listed above); `test/heavy/review-auto.test.ts`
(57, fake adapter/git; only the killed-server test has a real child + wait);
`test/heavy/runner.test.ts` (36, real git/shell; tests with waits/instant checks are
listed above); `test/heavy/sqlite-open.test.ts` (7, holder/opener stdout-line events);
`test/heavy/tailnet-native.test.ts` (2, skipped without the built library; real FFI
loopback port 0 when built); `test/heavy/usage-process.test.ts` (7, remaining await
events/close); `test/heavy/step-reap.test.ts` (12, remaining use event/FIFO/waitForGone);
`test/heavy/file-lock.test.ts` (15, remaining use hooks/injected waits/spawned holder
stdout events). Outside `test/heavy/`, real-process tests that are otherwise
event-driven and fine: `test/platform/folder-holds.test.ts` (FIFO `up`/`gone` events),
`test/platform/pty.test.ts` (most fake-spawn unit tests; the orphan test uses
`waitForGone` with 5 s), `test/platform/pty-windows.test.ts` (fake launcher/job
kernel), `test/platform/detached.test.ts`, `test/agents/runtime/process.test.ts`,
`test/cli/serve.test.ts` (real crashed child is awaited), `test/heavy/bridge.test.ts`
(child stdout `ready` event; see port reuse below), `test/preload.test.ts`,
`test/scripts/build-libtailscale.test.ts`, and the real-agent tests (skipped unless
opted in).

Order: no test was found that passes only because another test ran first. The
module-scope shared roots in §2.5 and the global `process.env` writes are shared
state risks (and break `--rerun-each`), not order dependencies in a normal run.

### 2.5 Shared ports, paths, home and environment variables

| kind | where | assessment |
|---|---|---|
| picked free port (bind 0, stop, reuse number) | `test/heavy/serve.test.ts:35-40` (`freePort` used L105, L111, L295); `test/heavy/serve-launchd.test.ts:49-50`; `test/heavy/bridge.test.ts:115,172` reuses the stopped first server's port | race with another worktree/test: another process can take the port between release and reuse; `EADDRINUSE` or wrong server. All other listening tests use `port: 0` (or a held port that is still open, as in `test/cli/serve.test.ts:111`), which is **fine** |
| fixed port in settings strings only | `doctor`/`service`/`telegram settings` tests with `port: 8766`, tailnet settings `443`/`80` | not bound/listened to; fine (fake host/config) |
| temp folder per test file / leftovers | `test/support.ts` central `tempRoot`/`tempRootSync` / `cleanupTempRoots`; 7 module-scope shared roots (`test/heavy/usage-claude.test.ts:37`, `test/heavy/usage-process.test.ts:30`, `test/agents/usage/claude.test.ts:25`, `test/agents/pi/adapter.test.ts:14`, `test/platform/atomic-write.test.ts:20`, `test/platform/path-program.test.ts:7`, `test/bots/chinese.test.ts:85`); 28 files call `mkdtempSync`/`mkdtemp` directly (most with own `afterAll`/`afterEach`) | `cleanupTempRoots` removes roots but silently returns after five 100 ms retries even if a root remains (`test/support.ts:115-128`); there is no assertion that a file left no files behind; module-scope roots are shared across tests and can break `--rerun-each` (e.g. `test/heavy/usage-claude.test.ts:52` reuses `sdk-child.exit` in the module root) |
| fixed temp path | `test/platform/watch.test.ts:77` uses `join(tmpdir(), "operad-no-such-directory-xyz")` as a missing directory | two runs share the name; a concurrently created directory changes what is watched; weak but no assertion depends on it |
| environment variables | 17 files mutate `process.env` (see table below) | all except `test/agents/access/summary.test.ts:104-108` (set/delete without `try/finally`) restore in `finally`/`afterEach`; still global in-process and worth avoiding where an option exists |
| real home folder | no test writes to the real home; `desktop` uses a string constant for `HOME`; `test/agents/claude/fake-claude` etc use temp roots | fine |

Environment-mutating files: `test/agents/access/summary.test.ts`,
`test/agents/agy/adapter.test.ts`, `test/agents/codex/adapter.test.ts`,
`test/agents/grok/adapter.test.ts`, `test/agents/pi/adapter.test.ts`,
`test/agents/radian/adapter.test.ts`, `test/agents/worker/environment.test.ts`,
`test/chats/chats.test.ts`, `test/connection/tailnet/ffi.test.ts`,
`test/connection/tailnet/proxy.test.ts`, `test/heavy/pi-worker.test.ts`,
`test/heavy/process-session.test.ts`, `test/heavy/tailnet-native.test.ts`,
`test/platform/pty-windows.test.ts`, `test/platform/pty.test.ts`,
`test/platform/windows-job.test.ts`, `test/platform/windows-launcher-notice.test.ts`;
the `real-*` files only read opt-in variables.

### 2.6 Helper copies (old rule: helpers defined once)

| helper | copies in `test/` / `desktop/test/` |
|---|---|
| `setup` | 20 server definitions + 1 desktop (`test/agents/*` six, `test/tasks/*` nine, `test/chats/chats`, `test/heavy/file-lock`, `test/heavy/pi-worker`, `desktop/test/logic/tray`) |
| `git` | 4 (`test/fixtures/runner-world.ts:18`, `test/heavy/projects.test.ts:26`, `test/heavy/mcp.test.ts:12`, `test/agents/agy/real-agy.test.ts:36`) |
| wait helpers | 13 `wait*`/`until`-style functions; 6 reimplement loops instead of using `test/support.ts`/`waitForChange`: `test/agents/pi/adapter.test.ts:100`, `test/agents/support.ts:22`, `test/agents/radian/support.ts:75,108`, `test/heavy/pi-worker.test.ts:197`, `test/heavy/step-reap.test.ts:102`, `test/heavy/serve-launchd.test.ts:37`, `test/connection/tailnet/crash.test.ts:35`, `test/connection/telegram/pending.test.ts` helper, `test/bots/serve.test.ts:28`; `test/support.ts` has the central `waitForFile`, `waitForPid`, `waitForGone`, `waitUntil`, `alive` |
| temp roots | central `test/support.ts` has 4 functions (`tempRoot`, `tempRootSync`, `osTempRoot`, `tempRoots`), plus `test/heavy/sqlite-open.test.ts:18` and direct `mkdtemp` in 28 files |
| `lineReader` | 1 (`test/heavy/store-crash.test.ts:15`) |
| `freePort` | 1 helper (`test/heavy/serve.test.ts:35`) + 1 inline probe (`serve-launchd`) |
| `alive` | 1 central (`test/support.ts:215`), no copies |

## 3. Tests changed since `a85dcda` (step 2)

`a85dcda` is the 2026-12-18 01:24 research commit. Main has 28 modified existing
tests (test blocks whose body changed); added tests have no "before" assertion and
are listed only by file after the table. The table gives each modified existing
test. No test assertion in these feature edits was deleted except where noted in
the three stop/fork rows from the flaky-test night; the earlier lost tests are
the ones in Finding 2.

| file | test | before → now |
|---|---|---|
| `test/agents/agy/adapter.test.ts` | a silent turn gets one follow-up prompt in the same session and the second turn's text is the reply | end matched `{reason:"done", sessionId:"fake-agy-session"}` → also asserts `usage` (`inputTokens:22, outputTokens:14, cacheReadTokens:6, cacheWriteTokens:0, costMicros:null`) |
| `test/agents/agy/tools.test.ts` | may name only tools that ask, are stopped by the settings or are inert | refused unknown/added tool names → also refuses inherited property `constructor` in `addedTools` and in read-only lists |
| `test/agents/claude/background.test.ts` | a later status or init with no mode or default leaves a default task asking | default/no-mode reports were tested → also empty-string and numeric `permissionMode` reports are tested as default; same refusal expectation |
| `test/agents/radian/adapter.test.ts` | a task's model replaces a `--model` in radian's extra arguments | checked `old-model` absent and task model present in either `--model x` or `--model=x` → uses args with neighbouring flags and asserts the exact argv slice keeps the neighbours |
| `test/cli/serve-stop.test.ts` | a real child process that stops slowly is waited for, and a start beside it says it is stopping | stop called without a clock, awaited files, then awaited stop → injected `manualClock`, advances `SERVE_STOP_POLL_MS`, asserts stop has not settled before release and `clock.pending === 0`; output assertions are the same |
| `test/cli/service.test.ts` | each service file keeps only absolute PATH folders, in order, without duplicates | Windows task XML equalled the text with an explicit PATH string → asserts the Windows task XML contains no `PATH`; added a test that no absolute folder keeps the default system PATH |
| `test/connection/bridge.test.ts` | a call whose server never answers says the server is not answering after the clock timeout | checked the error JSON → also asserts no pending clock timers and no abort listener left on the captured stop signal |
| `test/connection/bridge.test.ts` | a stalled refresh times out and the next successful refresh announces the list | checked one `list_changed` → also asserts `clock.pending === 0` after each phase and no abort listener left |
| `test/connection/tailnet/runtime.test.ts` | only the owner, listed users and listed tags pass the proxy | checked bad login refused and log has no `\u0007` → also checks newline/U+2028/U+202E control-char logins refused and not logged |
| `test/connection/tailnet/runtime.test.ts` | a login publishes the link, an inbox item and the login line | `statusMarkdown` contained `- Login: <url>` → asserts `statusMarkdown` does not contain the login line/URL (auth URL and inbox item still asserted) |
| `test/connection/terminals.test.ts` | an input past its length and a body past the limit are refused in one line | refused oversized body and chunked-over-limit → adds a declared `content-length` over the limit refused with 413 without reading a body |
| `test/heavy/process-group.test.ts` | a child forked as the group is signaled does not outlive the stop | 40 real rounds of shell `sleep 60`, waitForFile marker, abort, assert cancelled → one deterministic script forks on TERM, waits marker/forked, releases a gated clock, `waitForGone(childPid)`, asserts cancelled. **Lost 40-round natural-race coverage; added explicit child-gone assertion** |
| `test/heavy/review-auto.test.ts` | no duplicate review after a restart | after restart task reason was `waiting for acceptance` → after restart task is `{state:"working", step:"review"}` with no reason |
| `test/heavy/runner.test.ts` | a prepare cut off by the stop stays at prepare and runs again after a restart | cut-off prepare script `sleep 5` then `echo ran` → script loops `while true; do sleep 1; done` until stopped; same post-restart assertions |
| `test/heavy/runner.test.ts` | a check cut off by the stop stays at check and runs again after a restart | same `sleep 5` → infinite loop; same assertions |
| `test/heavy/runner.test.ts` | a merge cut off by the stop is redone once after a restart | same `sleep 5` → infinite loop; same assertions |
| `test/heavy/runner.test.ts` | a check command that ignores TERM has its group gone within the grace when stopped | asserted elapsed `< KILL_GRACE_MS + DRAIN_GRACE_MS + 500` and `waitForGone(pid,250)`/`waitForGone(childPid,250)` → asserts instant `alive(pid) === false` and `alive(childPid) === false`. **Lost the bounded-stop assertion and the process-gone diagnostic (Finding 2)** |
| `test/heavy/runner.test.ts` | a merge command that ignores TERM has its group gone when the stop returns | same elapsed bound + `waitForGone(250)` → instant `alive` assertions. **Same lost bound and diagnostic** |
| `test/heavy/runner.test.ts` | more than three stops in a row during work do not count toward the repeat limit | `openWorld({root})` with file watches on → `openWorld({root, follow:false})`; assertions unchanged |
| `test/heavy/serve.test.ts` | a task opened over MCP with the fake agent reaches done; serve stops and starts again | stop via real `operad serve stop` child process and output `stopped` → in-process `main(["serve","stop"])` with manual clock, awaits first server exit, advances poll, checks `stopped`, no `still stopping`, `clock.pending === 0`; task/restart outcome unchanged |
| `test/heavy/serve.test.ts` | serve stops a long prepare command and exits quickly | real `operad serve` child, `SIGTERM`, wait exit `< 4 s`, `waitForGone` command/child pids → in-process `openServe` + `serve.stop()` with manual clock, `clock.now() === 0`, instant `alive` false, `serve.json` gone, no pending timers. **Lost real CLI server exit path and timing bound; instant liveness** |
| `test/heavy/serve.test.ts` | serve waits for a merge command that ignores TERM before it exits | real `operad serve` child killed `SIGTERM`, awaited exit 0, `waitForGone` pids → in-process `openServe` + manual clock, `clock.now() === 0`, instant `alive` false, gate gone, `serve.json` gone. **Lost real CLI server exit path and `waitForGone`** |
| `test/heavy/settings-watch.test.ts` | a file replaced by write-and-rename still applies | no injected watch (only `repeat` disabled; waited for a real rename event) → injects watch and fires it after `renameSync`; same assertions |
| `test/platform/pty-windows.test.ts` | says once when the launcher cannot join the job, before the program ends | `instantClock()` (timers fired immediately) → `manualClock()`; assertions unchanged |
| `test/platform/pty-windows.test.ts` | a POSIX shell name finds Git's shell when none was given | `instantClock()` → `manualClock()`; assertions unchanged |
| `test/platform/pty-windows.test.ts` | without a job the program still runs, and the fallback ends its tree | `instantClock()` → `manualClock()`; assertions unchanged |
| `test/platform/windows-job.test.ts` | says once when a plain launcher cannot join a job, without writing to the server's stderr | `await waitUntil(() => warnings.length > 0, 5_000)` → `await warned.promise` resolved in `warn`; all output/stderr/exit assertions unchanged (this removes the 5 s real poll) |
| `test/tasks/queues.test.ts` | the JSON Schema beside the reader names the queues, agents and places | compared `src/tasks/project.schema.json` schema → also reads `src/projects/project.schema.json` and asserts it equals the same schema |

Files with added tests on main (each new test has no before state):
`test/agents/agy/adapter.test.ts` (100 ms cancel grace test),
`test/agents/claude/background.test.ts` (plan/acceptEdits/unknown mode),
`test/agents/radian/adapter.test.ts` (model followed by another flag),
`test/cli/adapters.test.ts` (pi needs a home), `test/cli/doctor.test.ts`
(listen settings), `test/cli/listen.test.ts` (2 private-address/foreground),
`test/cli/pair.test.ts` (insert race), `test/cli/service.test.ts` (PATH no absolute
folder), `test/connection/listen.test.ts` (private address), `test/connection/tailnet/integration.test.ts`
(X-Forwarded-For login), `test/connection/terminals.test.ts` (renamed token stream),
`test/connection/tokens.test.ts` (replace token), `test/heavy/review-auto.test.ts`
(15 review-task/ownership tests), `test/platform/pty-windows.test.ts` (environment
and two launcher-spawn cleanup tests), `test/platform/pty.test.ts` (environment),
`test/platform/windows-job.test.ts` (watchLauncherNotice missed event),
`test/platform/windows-launcher-notice.test.ts` (3 tests, new file),
`test/tasks/review-step.test.ts` (8 tests, new file). `test/connection/tailnet/settings.test.ts`
renamed one test (`…and login link` → `…and not the login link`) with the same
assertion change listed for runtime.

Open branches (`git branch --list 'work/2612*'`; `git diff a85dcda...<branch> -- test`):

| branch | changes since `a85dcda` and what changed in assertions |
|---|---|
| `work/261218-2435`, `work/261218-4c3s` | Their test trees match main except that they predate the later review files (`review-auto` additions, `review-child`, `review-step` are absent). Their own commit `785382b` (2435) removed the wall-clock bound from the two runner stop tests but **kept** `waitForGone(pid/child,250)`; main's different edit (`10cdeec`) removed both the bound and `waitForGone` in favour of instant `alive`. After merging main, both branch tips have main's version; no branch-vs-main assertion difference remains. |
| `work/261218-74dc` | Final test tree is identical to main (`git diff main..74dc -- test` is empty). Its earlier history had alternative flaky fixes: `8cc8e3f` waited for the process-group clock's output-stall reset in the fork test, and `a994b70` made serve-stop wait on fixture stdout; main's gated-clock process-group test and injected-clock serve-stop test superseded them. No unique divergence at the tip. |
| `work/261218-3rkr` | Adds `test/heavy/checks-queue.test.ts` (8 tests: one place serializes checks; no checksQueue is unbounded; merge check goes before an earlier task check; place returned on fail/stop/close; closing/reply leaves the line; wait time not command limit; changed size on reload; restart rebuilds line and bound), `test/projects/checks-queue-settings.test.ts` (3 tests), one server listing test. Modifies 8 `test/heavy/projects.test.ts` setup objects to add `agents:["fake"]` to queues, one `settings-log` config, and two `tasks/queues` error-message expectations (`no agents` → `default queue no agents`, `non-empty list` → `is a queue with no agents`). No assertion removed; queue-without-agents is still refused except as `checksQueue`. |
| `work/261218-r3pm` | Adds `test/scripts/check.test.ts` (18 tests for the changed-part table, git classification, commands, slowest list, failure path); no existing test changed. |
| `work/261218-wh54` | Adds two tests: find redirection/global options in `test/agents/access/match.test.ts`; reported-mode cap/control-char drop in `test/agents/claude/background.test.ts`. No existing assertion changed. |
| `work/261218-ywrq` | Adds `test/heavy/runner-retry.test.ts` (8 tests) and `test/agents/failures.test.ts` (2 tests); modifies eight existing adapter/model-failure tests to add `expect(end.retryable).toBeUndefined()` and adds retryable network-error tests. No assertion removed. |
| `work/261217-c6v6`, `-dz8b`, `-gmdk`, `-kj6j`, `-rh3e`, `-ydcu`, `-yexy`, `-zrxx` | Older feature branches, not flaky-fix branches: they add/modify tests for the agy tool table and read-only list (new `tools.test.ts`; `refusal.test.ts` drops tool-table test and keeps verdict; `real-agy.test.ts` becomes opt-in with `OPERAD_TEST_AGY=1`), reply time/tokens, text-block paragraphs, listen addresses and tailnet login status; `rh3e` adds desktop design/theme tests. They have no stop/fork assertion loss; their test trees differ from main only by these feature additions/deletions. |

Desktop test changes since `a85dcda` on main are 7 files (423 added lines) for
UI/design/sidebar/task-page features, all pure logic; no flaky/time edits.

## 4. Measurements (from the server's check logs, not a new run)

Commands used: `uptime` (load at 14:40 `3.91 4.46 5.91`, at 14:47
`4.66 4.58 5.37`), `sysctl -n hw.ncpu` (`10`), and a parser over the server log
files in `~/.operad-next/logs/operad-next/`. The parser read each `test/...ts:`
header and each `(pass|fail) <name> [<N>ms|<N>s]` line (Bun does not print file wall
times, so a file's time below is the sum of its test durations; the whole-suite
wall time is the `Ran ... [Ns]` line). The three complete runs used:

| run | log file | tests / files | pass / skip / fail | wall | sum of test times | `test/heavy/` sum | heavy share |
|---|---|---:|---:|---:|---:|---:|---:|
| A | `task-261218-6av6-r2-check.log` (14:10) | 1911 / 158 | 1899 / 12 / 0 | 860.80 s | 845.0 s | 504.3 s | 59.7% |
| B | `task-261218-74dc-r10-check.log` (13:55) | 1911 / 158 | 1899 / 12 / 0 | 892.29 s | 861.9 s | 560.3 s | 65.0% |
| C | `task-261218-wh54-r3-check.log` (14:37) | 1914 / 158 | 1902 / 12 / 0 | 901.26 s | 863.0 s | 464.9 s | 53.9% |

There are 24 files under `test/heavy/`; four files (`real-agy`, `real-codex`,
`real-radian`, `tailnet-native`) had no timed pass/fail line in these logs (their
tests are skipped unless opted in / the Tailscale library is built), leaving 23
heavy files with measured time. Heavy is 504–560 s of the 845–863 s sum (median
59.7%, mean 59.5%) and 23/158 files (15%). Per-test sums are close to wall time,
so the files ran approximately serially in these logs; no parallel test worker was
used.

### Per-file durations (cumulative test time, ms; A = 6av6-r2, B = 74dc-r10, C = wh54-r3)

| file | A ms | B ms | C ms | median ms |
|---|---:|---:|---:|---:|
| `test/heavy/review-auto.test.ts` | 274397 | 272265 | 132271 | 272265 |
| `test/heavy/runner.test.ts` | 78016 | 80380 | 141891 | 80380 |
| `test/heavy/settings-watch.test.ts` | 20343 | 53193 | 45633 | 45633 |
| `test/agents/codex/adapter.test.ts` | 35775 | 11368 | 81222 | 35775 |
| `test/heavy/projects.test.ts` | 22876 | 27469 | 21181 | 22876 |
| `test/platform/pty-windows.test.ts` | 22647 | 16976 | 23788 | 22647 |
| `test/connection/sender.test.ts` | 21089 | 28750 | 18232 | 21089 |
| `test/bots/serve.test.ts` | 17708 | 17773 | 20500 | 17773 |
| `test/heavy/process-group.test.ts` | 24858 | 16309 | 12357 | 16309 |
| `test/heavy/models.test.ts` | 10498 | 14586 | 16484 | 14586 |
| `test/connection/answer.test.ts` | 13645 | 20783 | 5624 | 13645 |
| `test/agents/radian/adapter.test.ts` | 10909 | 13452 | 19663 | 13452 |
| `test/heavy/process-session.test.ts` | 13398 | 12038 | 17311 | 13398 |
| `test/cli/serve.test.ts` | 25213 | 8292 | 13384 | 13384 |
| `test/chats/chats.test.ts` | 15069 | 12644 | 12948 | 12948 |
| `test/heavy/serve.test.ts` | 9950 | 23018 | 12508 | 12508 |
| `test/connection/tailnet/integration.test.ts` | 12179 | 8836 | 15246 | 12179 |
| `test/agents/grok/adapter.test.ts` | 12361 | 8710 | 12114 | 12114 |
| `test/connection/tailnet/proxy.test.ts` | 10853 | 10849 | 10851 | 10851 |
| `test/agents/agy/adapter.test.ts` | 8691 | 9897 | 22492 | 9897 |
| `test/heavy/step-reap.test.ts` | 4947 | 9415 | 9381 | 9381 |
| `test/agents/grok/real-grok.test.ts` | 9152 | 7944 | 10937 | 9152 |
| `test/connection/long-result.test.ts` | 9298 | 8726 | 2245 | 8726 |
| `test/heavy/usage-claude.test.ts` | 6774 | 8695 | 11437 | 8695 |
| `test/cli/serve-stop.test.ts` | 4175 | 8672 | 8915 | 8672 |
| `test/connection/bridge.test.ts` | 11686 | 8508 | 4306 | 8508 |
| `test/platform/windows-job.test.ts` | 5320 | 8954 | 8065 | 8065 |
| `test/connection/brief.test.ts` | 3967 | 8061 | 14733 | 8061 |
| `test/heavy/background.test.ts` | 3995 | 8407 | 7951 | 7951 |
| `test/cli/listen.test.ts` | 7581 | 11850 | 7166 | 7581 |
| `test/connection/terminals.test.ts` | 7483 | 9943 | 4998 | 7483 |
| `test/connection/http.test.ts` | 15768 | 7157 | 6664 | 7157 |
| `test/platform/folder-holds.test.ts` | 6779 | 6867 | 6592 | 6779 |
| `test/support.test.ts` | 8313 | 4701 | 6487 | 6487 |
| `test/heavy/process-session-windows.test.ts` | 2671 | 11096 | 5664 | 5664 |
| `test/heavy/spawn-watched.test.ts` | 7854 | 3993 | 5565 | 5565 |
| `test/connection/stream.test.ts` | 6022 | 5514 | 2100 | 5514 |
| `test/connection/server.test.ts` | 6653 | 2819 | 5235 | 5235 |
| `test/connection/tailnet/actions.test.ts` | 4196 | 5107 | 8581 | 5107 |
| `test/connection/telegram/pending.test.ts` | 5290 | 3094 | 4730 | 4730 |
| `test/heavy/pi-worker.test.ts` | 4066 | 4891 | 3019 | 4066 |
| `test/heavy/usage-process.test.ts` | 4007 | 2549 | 8233 | 4007 |
| `test/connection/telegram/serve.test.ts` | 1024 | 3533 | 4638 | 3533 |
| `test/connection/telegram/connection.test.ts` | 5872 | 3311 | 2851 | 3311 |
| `test/platform/windows-launcher-notice.test.ts` | 1560 | 2954 | 3695 | 2954 |
| `test/agents/runtime/process.test.ts` | 1093 | 3203 | 2592 | 2592 |
| `test/heavy/bridge.test.ts` | 2402 | 3994 | 2285 | 2402 |
| `test/connection/tailnet/crash.test.ts` | 2174 | 856 | 4193 | 2174 |
| `test/heavy/file-lock.test.ts` | 1982 | 2082 | 809 | 1982 |
| `test/heavy/watch-platform.test.ts` | 5932 | 1480 | 1846 | 1846 |
| `test/heavy/serve-launchd.test.ts` | 1839 | 1363 | 6130 | 1839 |
| `test/scripts/build-libtailscale.test.ts` | 1264 | 1309 | 1233 | 1264 |
| `test/connection/listen.test.ts` | 391 | 2089 | 1258 | 1258 |
| `test/heavy/mcp.test.ts` | 1162 | 1127 | 1194 | 1162 |
| `test/agents/pi/adapter.test.ts` | 1136 | 711 | 12562 | 1136 |
| `test/heavy/runner-mcp.test.ts` | 1468 | 1118 | 738 | 1118 |
| `test/platform/pty.test.ts` | 971 | 974 | 894 | 971 |
| `test/heavy/store-crash.test.ts` | 786 | 758 | 943 | 786 |
| `test/cli/pair.test.ts` | 845 | 766 | 743 | 766 |
| `test/connection/tokens.test.ts` | 710 | 1058 | 743 | 743 |
| `test/connection/local-only.test.ts` | 328 | 1214 | 472 | 472 |
| `test/connection/scope.test.ts` | 2456 | 144 | 446 | 446 |
| `test/connection/rename.test.ts` | 108 | 272 | 950 | 272 |
| `test/agents/pi/model-choice.test.ts` | 244 | 258 | 284 | 258 |
| `test/tasks/tasks.test.ts` | 240 | 177 | 245 | 240 |
| `test/agents/claude/adapter.test.ts` | 237 | 242 | 119 | 237 |
| `test/connection/tailnet/runtime.test.ts` | 167 | 205 | 174 | 174 |
| `test/store/log.test.ts` | 68 | 174 | 220 | 174 |
| `test/cli/doctor.test.ts` | 169 | 165 | 197 | 169 |
| `test/bots/search.test.ts` | 135 | 99 | 129 | 129 |
| `test/bots/search-fuzzy.test.ts` | 90 | 105 | 112 | 105 |
| `test/agents/worker/local.test.ts` | 102 | 103 | 103 | 103 |
| `test/connection/telegram/replies.test.ts` | 99 | 134 | 85 | 99 |
| `test/connection/telegram/files.test.ts` | 111 | 61 | 98 | 98 |
| `test/connection/telegram/source.test.ts` | 74 | 77 | 79 | 77 |
| `test/heavy/sqlite-open.test.ts` | 75 | 44 | 68 | 68 |
| `test/bots/links.test.ts` | 61 | 74 | 67 | 67 |
| `test/tasks/rework.test.ts` | 60 | 31 | 181 | 60 |
| `test/tasks/review-step.test.ts` | 57 | 64 | 30 | 57 |
| `test/projects/settings-log.test.ts` | 52 | 35 | 64 | 52 |
| `test/agents/claude/background.test.ts` | 51 | 59 | 51 | 51 |
| `test/bots/proposals.test.ts` | 82 | 50 | 43 | 50 |
| `test/chats/task-chat.test.ts` | 47 | 48 | 47 | 47 |
| `test/connection/reply.test.ts` | 38 | 78 | 47 | 47 |
| `test/store/watch.test.ts` | 37 | 58 | 45 | 45 |
| `test/tasks/queues.test.ts` | 32 | 44 | 43 | 43 |
| `test/platform/detached.test.ts` | 32 | 48 | 38 | 38 |
| `test/tasks/rework3.test.ts` | 36 | 113 | 33 | 36 |
| `test/bots/memory.test.ts` | 34 | 36 | 31 | 34 |
| `test/tasks/merge-places.test.ts` | 61 | 34 | 27 | 34 |
| `test/cli/qr.test.ts` | 29 | 44 | 33 | 33 |
| `test/platform/no-copies.test.ts` | 31 | 30 | 27 | 30 |
| `test/agents/agy/settings.test.ts` | 29 | 25 | 33 | 29 |
| `test/tasks/invariants.test.ts` | 53 | 26 | 28 | 28 |
| `test/connection/telegram/settings.test.ts` | 30 | 15 | 23 | 23 |
| `test/tasks/repeats.test.ts` | 39 | 23 | 20 | 23 |
| `test/connection/api.test.ts` | 25 | 22 | 9 | 22 |
| `test/agents/access/target-grants.test.ts` | 24 | 20 | 15 | 20 |
| `test/tasks/failed-checks.test.ts` | 21 | 19 | 19 | 19 |
| `test/agents/pi/pi-install.test.ts` | 19 | 17 | 21 | 19 |
| `test/store/update.test.ts` | 15 | 16 | 15 | 15 |
| `test/tasks/rework5.test.ts` | 15 | 11 | 50 | 15 |
| `test/preload.test.ts` | 15 | 16 | 14 | 15 |
| `test/tasks/rework4.test.ts` | 13 | 20 | 13 | 13 |
| `test/bots/settings.test.ts` | 11 | 5 | 16 | 11 |
| `test/tasks/rename.test.ts` | 11 | 6 | 9 | 9 |
| `test/agents/access/match.test.ts` | 14 | 9 | 7 | 9 |
| `test/agents/worker/skills.test.ts` | 8 | 7 | 13 | 8 |
| `test/agents/limits.test.ts` | 7 | 11 | 6 | 7 |
| `test/agents/settings.test.ts` | 6 | 12 | 7 | 7 |
| `test/bots/private.test.ts` | 6 | 6 | 6 | 6 |
| `test/agents/agy/tools.test.ts` | 11 | 3 | 5 | 5 |
| `test/agents/usage/usage.test.ts` | 9 | 5 | 5 | 5 |
| `test/agents/grok/settings.test.ts` | 5 | 4 | 6 | 5 |
| `test/agents/access/default.test.ts` | 12 | 4 | 4 | 4 |
| `test/platform/watch.test.ts` | 7 | 4 | 3 | 4 |
| `test/agents/access/live-access.test.ts` | 7 | 4 | 4 | 4 |
| `test/connection/tailnet/settings.test.ts` | 3 | 4 | 3 | 3 |
| `test/bots/search-open.test.ts` | 3 | 3 | 3 | 3 |
| `test/platform/path-program.test.ts` | 3 | 3 | 3 | 3 |
| `test/bots/chinese.test.ts` | 3 | 3 | 3 | 3 |
| `test/projects/helpers.test.ts` | 4 | 3 | 3 | 3 |
| `test/projects/brief.test.ts` | 5 | 3 | 2 | 3 |
| `test/platform/atomic-write.test.ts` | 4 | 3 | 2 | 3 |
| `test/agents/usage/claude.test.ts` | 3 | 2 | 3 | 3 |
| `test/connection/telegram/format.test.ts` | 2 | 2 | 3 | 2 |
| `test/platform/serve-presence.test.ts` | 2 | 2 | 2 | 2 |
| `test/agents/access/outward.test.ts` | 6 | 2 | 2 | 2 |
| `test/connection/telegram/api.test.ts` | 2 | 2 | 2 | 2 |
| `test/agents/access/summary.test.ts` | 2 | 2 | 1 | 2 |
| `test/platform/command-program.test.ts` | 1 | 2 | 2 | 2 |
| `test/agents/access/git-files.test.ts` | 5 | 2 | 2 | 2 |
| `test/agents/claude/access.test.ts` | 1 | 1 | 1 | 1 |
| `test/cli/service.test.ts` | 3 | 1 | 1 | 1 |
| `test/agents/codex/app-server.test.ts` | 1 | 1 | 1 | 1 |
| `test/agents/adapter.test.ts` | 1 | 2 | 1 | 1 |
| `test/agents/worker/environment.test.ts` | 1 | 1 | 2 | 1 |
| `test/connection/tailnet/native.test.ts` | 1 | 2 | 1 | 1 |
| `test/agents/agy/refusal.test.ts` | 1 | 1 | 1 | 1 |
| `test/connection/tailnet/ffi.test.ts` | 1 | 1 | 1 | 1 |
| `test/platform/git-program.test.ts` | 1 | 1 | 1 | 1 |
| `test/agents/worker/images.test.ts` | 0 | 0 | 0 | 0 |
| `test/agents/pi/auth-file.test.ts` | 0 | 0 | 0 | 0 |
| `test/agents/worker/ask-tool.test.ts` | 0 | 0 | 0 | 0 |
| `test/platform/reap.test.ts` | 0 | 1 | 0 | 0 |
| `test/agents/claude/worker-session.test.ts` | 3 | 0 | 0 | 0 |
| `test/agents/access/claude-files.test.ts` | 0 | 0 | 0 | 0 |
| `test/agents/worker/lines.test.ts` | 0 | 0 | 0 | 0 |
| `test/agents/pi/prune.test.ts` | 0 | 0 | 0 | 0 |
| `test/agents/worker/question-form.test.ts` | 0 | 0 | 0 | 0 |
| `test/sqlite-open-wait.test.ts` | 0 | 0 | 0 | 0 |
| `test/cli/adapters.test.ts` | 0 | 0 | 0 | 0 |
| `test/measure/helpers.test.ts` | 0 | 0 | 0 | 0 |
| `test/platform/load.test.ts` | 0 | 0 | 0 | 0 |

### Twenty slowest tests (by maximum observed time across the three runs)

The top 20 by maximum across A/B/C; the largest single test times vary enormously
between runs (e.g. the same review test 2.9 s → 19.9 s; a codex test 1.5 s →
18.8 s), which is itself evidence of machine-load dependence. By median the
slowest is the deliberate 10.8 s `tailnet/proxy` idle-timeout test, followed by the
review/codex/grok tests.

| # | file | test | A ms | B ms | C ms | max ms | median ms |
|---:|---|---|---:|---:|---:|---:|---:|
| 1 | `test/heavy/review-auto.test.ts` | automatic review > a person accepts past major or critical findings, the opener cannot | 7318 | 19894 | 2963 | 19894 | 7318 |
| 2 | `test/agents/codex/adapter.test.ts` | the codex adapter > a message before a turn that never starts is reported not taken | 5859 | 1539 | 18836 | 18836 | 5859 |
| 3 | `test/heavy/review-auto.test.ts` | automatic review > a review of an older commit never accepts automatically | 2683 | 17535 | 2780 | 17535 | 2780 |
| 4 | `test/agents/codex/adapter.test.ts` | the codex adapter > the live level dropping below full stops the run at once with a lowered message | 6318 | 2596 | 16520 | 16520 | 6318 |
| 5 | `test/heavy/runner.test.ts` | after the server is stopped > a merge whose main was already written finishes on restart without applying it again | 3024 | 8344 | 16432 | 16432 | 8344 |
| 6 | `test/heavy/review-auto.test.ts` | automatic review > no duplicate review after a settings reread | 16431 | 1283 | 2079 | 16431 | 2079 |
| 7 | `test/agents/codex/adapter.test.ts` | the codex adapter > a message sent mid-run steers the turn | 9622 | 2290 | 15778 | 15778 | 9622 |
| 8 | `test/heavy/review-auto.test.ts` | automatic review > an opener-opened review is the opener's to act on | 2520 | 14796 | 3877 | 14796 | 3877 |
| 9 | `test/heavy/review-auto.test.ts` | automatic review > no duplicate review after a restart | 14450 | 6267 | 5534 | 14450 | 6267 |
| 10 | `test/heavy/review-auto.test.ts` | automatic review > dismiss_findings by a non-opener is refused | 14300 | 1211 | 824 | 14300 | 1211 |
| 11 | `test/heavy/review-auto.test.ts` | automatic review > a killed server comes back with the same task in review and its review still working | 5681 | 14165 | 8935 | 14165 | 8935 |
| 12 | `test/agents/codex/adapter.test.ts` | the codex adapter > cancel sends turn/interrupt and ends cancelled | 5568 | 1064 | 13935 | 13935 | 5568 |
| 13 | `test/bots/serve.test.ts` | a bot's chat memory and tasks > a message to its chat gets a reply with its memory snapshot loaded | 884 | 622 | 13833 | 13833 | 884 |
| 14 | `test/heavy/review-auto.test.ts` | automatic review > a review whose agent replies empty gives no findings | 12660 | 9931 | 776 | 12660 | 9931 |
| 15 | `test/heavy/review-auto.test.ts` | automatic review > the person's Done accepts past a review finding only when confirmed | 4134 | 12615 | 3956 | 12615 | 4134 |
| 16 | `test/agents/pi/adapter.test.ts` | the pi adapter session > a mid-run message steers the agent and reaches the next model call | 820 | 389 | 12219 | 12219 | 820 |
| 17 | `test/agents/agy/adapter.test.ts` | the agy adapter > cancel sends session/cancel and ends cancelled | 2055 | 3005 | 12016 | 12016 | 3005 |
| 18 | `test/heavy/review-auto.test.ts` | automatic review > a relayed accept past a review's major finding is refused | 11212 | 1126 | 1395 | 11212 | 1395 |
| 19 | `test/agents/grok/real-grok.test.ts` | the real grok > a profile's denied path refuses a write through the run's own deny rule | 9152 | 7944 | 10937 | 10937 | 9152 |
| 20 | `test/connection/tailnet/proxy.test.ts` | a quiet event stream stays open past Bun's default idle timeout | 10806 | 10806 | 10808 | 10808 | 10806 |

### Failures

The three full runs had **0 failures** (12 skips each). The brief's 5+5 repeated
runs were not performed because the updated brief says not to run the suite; the
following failure history is what the server's own check logs contain. In the 54
rerun logs and the full logs written on 2026-12-17/18, 33 distinct test names appear
in a `(fail)` line at least once. Counts below are **log files containing a fail
line** (not controlled runs; each rerun log is the server's automatic rerun of the
failed test alone, and many logs are from different commits and busy periods). The
most frequent were:

| fail-line occurrences in logs | test |
|---:|---|
| 22 | a Windows launcher > says once when a plain launcher cannot join a job, without writing to the server's stderr |
| 19 | after the server is stopped > a check command that ignores TERM has its group gone within the grace when stopped |
| 14 | live settings changes > a file replaced by write-and-rename still applies |
| 13 | after the server is stopped > a merge command that ignores TERM has its group gone when the stop returns |
| 9 | process groups > a child forked as the group is signaled does not outlive the stop |
| 9 | the claude usage session > the home's install is loaded, asks once without a prompt, and leaves no claude behind |
| 9 | after the server is stopped > more than three stops in a row during work do not count toward the repeat limit |
| 7 | serve stop > a real child process that stops slowly is waited for, and a start beside it says it is stopping |
| 4 | the codex adapter > the live level dropping below full stops the run at once with a lowered message |
| 4 | the real grok > a profile's denied path refuses a write through the run's own deny rule |
| 3 | after the server is stopped > a prepare cut off by the stop stays at prepare and runs again after a restart |
| 2 | the grok adapter > a run stops as failed when the live level is lowered below full |
| 2 | operad serve > a task opened over MCP with the fake agent reaches done; serve stops and starts again |
| 2 | after the server is stopped > a merge cut off by the stop is redone once after a restart |
| 2 | after the server is killed > a re-run in a new session posts several messages as one joined message |
| 2 | inbox messages in Telegram > a burst of changes during one pass is followed by another pass |
| 2 | the pending state file > keeps open items first and the newest answered ones, up to the cap |

Also seen once each: `operad serve > doctor lines on a home with a broken projects
file`; `watchDirectory in parent mode waits for a missing directory and re-arms on
its replacement`; `operad serve as a LaunchAgent > install loads it…`; `project
merge > a reply during the gate's removal…`; `projects rework fixes > aborting one
request in a merge batch…`; `operad serve > serve waits for a merge command that
ignores TERM before it exits`; `serve stop > the stopping marker is cleared…`
(appearing as part of an interleaved line); `the codex adapter > a server that
ignores an interrupt is killed after the grace`. Several rerun log lines are
interleaved because two tasks wrote logs at once; those appended fragments are not
separate tests. Representative timeouts were 30,002 ms (`write-and-rename`),
34,100 ms (`more than three stops`), 31,724 ms (`prepare`), 10,520 ms
(`check command that ignores TERM`), and 5,000 ms (`Windows launcher`).

## 5. How the checks are run today

Read: `src/tasks/runner.ts`, `src/tasks/tasks.ts`, `src/tasks/project-settings.ts`,
`src/projects/projects.ts`, `src/projects/merge.ts`, `src/projects/commands.ts`,
`docs/adr/0002-core-boundary.md` D8/D9, `docs/backlog/task-kinds.md`, and
`.operad/project.json`.

- A task's check step (`check`) holds a queue place (D8: working and checking hold
  a place; merging and review do not). `src/tasks/runner.ts:360-380` calls the
  project's `checkRunner.run(task, signal)`; `src/projects/projects.ts:139-343`
  creates a fresh gate worktree under `.operad-worktrees/.gates/task-<id>/run-<runId>`,
  runs the project `prepare` commands, then `runCheckCommands` on the task's check
  commands with `commandTimeoutSecs` (default 1800 s) and `stallSecs` (default
  900 s), records the check log under the home's logs, and removes the gate.
- The check command is `bash scripts/verify.sh` here (`.operad/project.json`): it
  runs `bun install --frozen-lockfile`, `bunx tsc -b`, then `bun test --timeout
  30000` over all 158 test files (the full suite, 860–901 s in the logs). The
  project also configures `failed.match` / `failed.rerun`: a failed test is run
  alone with `bun test --timeout 30000 -t <pattern>` and, if every alone rerun
  passes, the check passes and a flaky count is stored; a timeout or failure alone
  fails the check. `runCheckCommands` (`src/projects/commands.ts:514-648`) does
  this rerun and records `rerun-count` / `flaky-test` objects.
- Merge (`src/tasks/tasks.ts:2098+`, `src/projects/merge.ts`): accepted tasks enter
  the project's merge queue (keyed by canonical project path; one queue turn per
  project, serial writes to main). Each merge builds a merged main content in a
  gate worktree and runs the task check definitions of the entries plus the
  project `mergedCheck.commands` (`mergeCommands`, `src/projects/merge.ts:217-234`);
  a batch is bounded by `mergedCheck.batch` (default 1 here, so one task per merge
  check). A merge check failure splits a batch and checks each task alone; failed
  alone goes back to work with `The check of the merged branch failed: … Fix the
  failure and continue.` (`checkFailureText`, `merge.ts:213-215`). A merge takes
  **no** project queue place; the merge queue is its own serial bound.
- **How many full suites can run at once:** there is no global cap in the server.
  For this project's `.operad/project.json`, the `pi` queue has `places: 3`, so up
  to 3 tasks can be in working/checking (each task check is one full
  `verify.sh`); the project's merge queue can run **one** merged-branch check
  (`verify.sh` again through the task check definitions) at the same time, giving
  **4** concurrent full suites for this project when all tasks are in `pi`. If
  tasks use the other queues, the sum of places is 13 (default 3 + pi 3 + sonnet 2
  + opus 1 + agy 2 + review 2), plus one merge check = **14** per project; across
  projects the limits multiply because queues are per project. Home agent settings
  (`sessions` in `agents.json`) bound agent sessions, not check commands; the old
  `.operad/dev.json` `concurrency` key is ignored by the rewrite
  (`src/tasks/project-settings.ts:721-734`). Today nothing separates a check of a
  task from a check of main, and nothing caps `test/heavy/` separately; all of a
  project's tasks in `pi` can run three full suites plus a merge suite on one
  10-core machine. The open `261218-3rkr` adds a `checksQueue` whose places bound
  both task and merge check runs (task and merge both take its places, merges
  ahead in line); `261218-r3pm` makes a server-touching change run the server suite
  by changed part, and the task after r3pm is to parallelize test processes. After
  those, what remains is to keep `test/heavy/` as a serial step inside the check,
  remove the real-time waits, and classify failures.
- **What a failed test on an untouched test leads to today:** `runCheckCommands`
  reports `passed: false` with a reason; `applyCheckFailed`
  (`src/tasks/tasks.ts:2216-2249`) increments `fails` and `failures`, sets
  `lastFailure` and `failedRevision`; if `fails >= maxCheckFailures` (default 2,
  `src/tasks/rules.ts:7`) the task becomes `pending` with reason
  `check failed <n> times: <reason>`; otherwise it stays `working` (step `work` or
  `prepare`). The next work round gets `failureText`:
  `The checks failed: <lastFailure>. Fix it and commit.` followed by the last 2,000
  characters of the check log (`src/tasks/runner.ts:1327-1336`, appended to the
  task message at `runner.ts:1247-1262`). It does not know whether the failed test
  file is in the branch's diff, what the machine load was, or whether a timeout
  alone on a quiet machine is the code; the agent is told to fix and commit, and
  the observed result on 2026-12-17/18 was that tasks edited or deleted the flaky
  test that failed. `docs/backlog/task-kinds.md` plans exec rings with their own
  checks queue and a chain-level fallback to the latest changing agent ring after
  a failed check (with a total round limit and a person confirmation for merging
  past failed checks); it does not yet say how the server distinguishes a check
  that is "not the code".

## 6. Old repository practices and whether this repository has them

Old sources read: `docs/adr/0036-test-rules.md`,
`docs/research/2026-11-08-flaky-tests.md`,
`docs/backlog/operad-test-slimming.md`, `.operad/flaky.md`,
`packages/dev/src/notcode.ts`, and `packages/engine/src/testing/` (`clock.ts`,
`clock-manual.ts`, `fs.ts` with `tempRoot`/`waitForFile`/`waitForPid`/`waitForGone`,
`world.ts`).

| practice in the old repository | here? | where it is missing / tests and files affected |
|---|---|---|
| No wait on a real directory watch alone; watch and look again every 100 ms | **partial** | `test/support.ts:130-162` waits on the watch promise with no 100 ms look-again; the fallback only compares directory metadata, so content into an existing file never wakes it (Finding 1; the 63 tests in §2.1). `test/agents/pi/adapter.test.ts:100`, `test/agents/support.ts:22`, `test/agents/radian/support.ts:108`, `test/agents/claude/fake-claude.ts:231` do loop with `waitForChange(…,100)` and are safe; real watch waits without a loop remain in `test/heavy/watch-platform.test.ts` and the 10 real tests of `test/heavy/settings-watch.test.ts` |
| A wait for a process to be gone that prints the process state on timeout instead of an instant check | **partial** | `test/support.ts:230-244` `waitForGone` prints `ps -o stat,ppid` on timeout and is used in many places, but 18 instant `expect(alive(pid)).toBe(false)` assertions remain (§2.4: `heavy/runner`, `heavy/serve`, `heavy/usage-claude`, `heavy/usage-process`, `heavy/process-group`, `agents/radian/adapter`), and 5 `waitUntil(() => !alive(...))` calls have a generic timeout with no `ps` state (`heavy/process-group:190,639,679`, `agents/radian/adapter:498`, `platform/windows-job:876,898`) |
| Port 0 instead of a picked free port | **almost** | Most listening tests use `port: 0` (client/fixture tests: `desktop/test/logic/request.test.ts`, `test/cli/*`, `test/connection/*`, `test/bots/serve.test.ts`, etc.). Violations: `test/heavy/serve.test.ts:35-40` (`freePort` used at L105, L111, L295), `test/heavy/serve-launchd.test.ts:49-50`, and port reuse after kill in `test/heavy/bridge.test.ts:115,172` |
| A temporary folder per test file and a failure on leftovers | **partial** | `tempRoot`/`cleanupTempRoots` in `test/support.ts` are per test and mostly cleaned, but `cleanupTempRoots` does not fail if a root remains after retries (`support.ts:115-128`); 7 files share one module-scope root (§2.5: `heavy/usage-claude`, `heavy/usage-process`, `agents/usage/claude`, `agents/pi/adapter`, `platform/atomic-write`, `platform/path-program`, `bots/chinese`); 28 files call `mkdtemp` directly; only `tempRoots()` is used once (`agents/radian/adapter.test.ts:620`, for processes not leftover files) |
| No test writes into the checkout | **yes by inspection** | all writes found under `test/` and `desktop/test/` are into `tempRoot`/`mkdtemp` under the OS temp dir or passed-in temp roots (verified with `rg` on `writeFileSync`, `writeFile`, `mkdirSync`, `appendFile`); no guard test enforces it outside `src/` |
| Helpers defined once (count the copies here) | **no** | §2.6: 20 server `setup` definitions (+1 desktop), 4 `git` copies, 13 wait helpers (6 independent loop copies), 4 central temp functions + 1 local `tempDirectory` + direct `mkdtemp` in 28 files, 1 `lineReader`, 1 `freePort` helper + inline probe; `alive` and `tempRoot` themselves are central |
| Tests that survive `--rerun-each` | **not established** | no script uses `--rerun-each`; module-level roots and shared filenames can break reruns (`test/heavy/usage-claude.test.ts:52` writes/reads `sdk-child.exit` in a module root; `test/heavy/usage-process.test.ts:30-42` reuses script/ready/pid names; `test/agents/pi/adapter.test.ts:14` base root with `afterEach` removing only `temps`; the 7 module roots in §2.5). No test runs `--rerun-each` in this repository |
| Heavy means a real process, a real git repository, a port or much memory; heavy cases in one file may share one preparation | **mostly** | `test/heavy/` has 24 files and 54–65% of the suite's time (median 59.7%); many are real git/process tests and await events deterministically. Missing: real-process tests also live outside `test/heavy/` (`test/cli/serve-stop.test.ts`, `test/platform/pty*.test.ts`, `test/platform/folder-holds.test.ts`, `test/platform/windows-job.test.ts`, `test/connection/tailnet/crash.test.ts`, `test/agents/runtime/process.test.ts`, `test/support.test.ts`); `test/heavy/projects.test.ts` rebuilds a git repository per test via `makeProject` (50 tests) and `runner`/`review-auto` create a fresh world per test with no shared template; both are allowed to share one preparation per file but do not |
| A stress script with a load option and a machine-wide lock, used only in flaky fixes | **no** | no `scripts/stress.sh` (only `scripts/measure/load.ts`, a memory measurement with a 60 s idle wait); no load option, no machine-wide lock, no `--rerun-each`; project settings carry a `stress` field (`src/tasks/project-settings.ts:53`) and flaky records store it, but there is no runner script; `.operad/flaky.md` from the old repo is not present |
| How a failed check is judged not to be the code: failed tests rerun alone, load at that time, a timeout alone on a quiet machine is the code | **partial** | failed-test-alone rerun and flaky counting exist (`src/projects/commands.ts:514-648`, `src/projects/flaky.ts`); no `runCheckSteadily` / `notcode.ts` equivalent, no load wait and no load reading in check handling (`check.loadLimit`/`flakyLoadLimit` are parsed in `src/tasks/project-settings.ts:804-811` but unused), no "timeout alone on a quiet machine is the code", and every failure still yields the `Fix it and commit` message in `src/tasks/runner.ts:1336` |

## 7. Proposed fix tasks, in order

1. **Make file waits wake on content (first).** Files: `test/support.ts`,
   `src/platform/watch.ts` (parent-mode fallback), `src/platform/windows-run.ts`
   (`watchLauncherNotice`), `test/heavy/watch-platform.test.ts`,
   `test/platform/watch.test.ts`, plus a new regression test in `test/support.test.ts`
   that overwrites an existing file with a watch that drops events. Use a 100 ms
   look-again loop (or content-aware fallback) instead of relying on the directory
   signature; fix the launcher notice watch to re-read the notice on its timer.
   **Touches `src/platform/`: yes (person accepts).** Size S/M.
2. **Replace instant liveness checks with `waitForGone` and restore the stop bound
   with an injected clock.** Files: `test/heavy/runner.test.ts`,
   `test/heavy/serve.test.ts`, `test/heavy/usage-claude.test.ts`,
   `test/heavy/usage-process.test.ts`, `test/heavy/process-group.test.ts`,
   `test/agents/radian/adapter.test.ts`, `test/platform/windows-job.test.ts`,
   `test/support.ts`; add a deterministic `waitForGone` (prints `ps -o stat,ppid`)
   for every instant `alive(...) === false`/`waitUntil(!alive)`; restore the
   runner-level "stop returns within KILL_GRACE + DRAIN_GRACE" assertion using the
   injected timer clock (if `RunnerOptions` needs a timer clock, add it in
   `src/tasks/runner.ts` and `test/fixtures/runner-world.ts`; otherwise keep the
   bound at `createGroupStop` in `test/heavy/process-group.test.ts` and state that
   the integration bound is not restored). **No `src/platform/` change** unless the
   `waitForGone` helper lives there; test-only. Size S/M.
3. **Restore real `operad serve` stop coverage without wall-clock bounds.** Files:
   `test/heavy/serve.test.ts` (or a small new `test/heavy/serve-stop-process.test.ts`):
   start the real CLI serve process, send `SIGTERM`/call the real stop, await the
   process exit event and the command pids with `waitForGone`, assert the log and
   `serve.json` cleanup; no `< 4 s` assertion. **No `src/platform/` change.**
   Size S.
4. **Move the remaining real-watch / real-time waits to injected clocks or events.**
   Files: `test/heavy/settings-watch.test.ts` (10 tests: inject watch + manual
   clock as the write-and-rename test already does); `test/heavy/watch-platform.test.ts`
   (bounded look-again); `test/connection/tailnet/actions.test.ts`; `test/heavy/serve-launchd.test.ts`
   (read the real port from `serve.json`/ready event instead of picking a free
   port, and make the wait loop yield; or mark it as the one intentional launchd
   smoke); `test/heavy/step-reap.test.ts` (bounded zombie/pgrep waits with `ps`
   diagnostics); `test/heavy/store-crash.test.ts` (drop per-line 15 s timers, use
   one suite timeout); `test/connection/tailnet/crash.test.ts` (event/FIFO ready,
   port-gone `waitForGone` style with `ps`); `test/connection/terminals.test.ts`
   (socket timeout 2 s); `test/agents/claude/adapter.test.ts` (fixed `Date.now` /
   injected clock); `test/agents/agy/adapter.test.ts` (manual clock for the 100 ms
   cancel grace); normalize the 24 explicit per-test timeouts to the 30 s suite
   timeout or remove unnecessary 20 s ones (do not raise); move the deliberate
   10.8 s `test/connection/tailnet/proxy.test.ts` idle-timeout test into
   `test/heavy/` and keep it as the one real-time smoke. **No `src/platform/`
   change.** Size M.
5. **Bound checks and separate heavy runs (after `261218-3rkr` and `261218-r3pm`).**
   Files: `scripts/check.ts` (from `261218-r3pm`), `scripts/verify.sh`,
   `scripts/run-tests.ts` if introduced by the parallel-process task, and
   `test/heavy/` (own serial step with its own timeout; only server-touching
   changes run it). The open `261218-3rkr` already adds `checksQueue` places for
   task and merge checks; `261218-r3pm` already chooses changed parts; the task
   after r3pm parallelizes test processes. What remains is to run heavy tests as
   a separate serial step inside the server part, cap/observe the suite size, and
   keep the merge check inside the checks queue rather than giving it a free
   concurrent run. **No `src/platform/` change** (unless `scripts/verify` uses the
   platform lock). Size S/M.
6. **Judge a failed check as not-the-code, and stop saying "Fix it and commit"
   for an untouched test.** Files: `src/tasks/runner.ts` (`failureText` and failure
   handling), `src/tasks/tasks.ts` (`applyCheckFailed`), `src/projects/commands.ts`
   (failed test extraction/rerun), `src/tasks/project-settings.ts` (use existing
   `loadLimit`/`flakyLoadLimit`), `src/projects/flaky.ts` (store load and stress),
   tests `test/tasks/failed-checks.test.ts`, `test/heavy/projects.test.ts`, new
   `test/projects/notcode.test.ts`. Implement the old `notcode` rules: failed
   tests rerun alone; a timeout alone below the flaky load limit is reported with
   `ps`/load context; a failure whose test file is not in the branch diff is not
   sent as "Fix it and commit" to that task (rerun/ask person, or record as
   not-code); wait for a quiet machine for limit/signal/timeout kinds before
   deciding; record the load at failure. **No `src/platform/` change.** Size M/L.
7. **Add the stress script and make the tests survive `--rerun-each`.** Files:
   new `scripts/stress.sh` (load option, machine-wide lock, `--no-lock`, time
   sized, `--rerun-each`), docs `.operad/flaky.md` / `AGENTS.md` (the stress rule),
   and the module-root/shared-file tests from §2.5/§2.6 (`test/heavy/usage-claude.test.ts`,
   `test/heavy/usage-process.test.ts`, `test/agents/usage/claude.test.ts`,
   `test/agents/pi/adapter.test.ts`, `test/platform/atomic-write.test.ts`,
   `test/platform/path-program.test.ts`, `test/bots/chinese.test.ts`; make
   per-test roots or reset counters/files; check `test/agents/claude/*` module
   arrays). Run the stress script only in a flaky-fix task; the final check of
   each fix task is a fixed number of runs with 0 failures. **No `src/platform/`
   change** (the lock is a shell directory lock). Size M.
8. **Helpers once, temp leftovers fail, shared paths cleaned.** Files:
   `test/support.ts` (make `cleanupTempRoots` throw on a remaining root; add a
   helper contract test), `test/heavy/serve.test.ts` and
   `test/heavy/serve-launchd.test.ts` (remove `freePort`/inline probe; use
   `port: 0` or held/event-delivered ports), `test/heavy/bridge.test.ts` (do not
   reuse the killed server's port), `test/heavy/mcp.test.ts`,
   `test/heavy/projects.test.ts`, `test/agents/agy/real-agy.test.ts` (use the one
   `git` helper), `test/agents/pi/adapter.test.ts`, `test/agents/support.ts`,
   `test/agents/radian/support.ts`, `test/heavy/pi-worker.test.ts`,
   `test/heavy/step-reap.test.ts`, `test/heavy/serve-launchd.test.ts`,
   `test/connection/tailnet/crash.test.ts`, `test/bots/serve.test.ts` (use the one
   wait helper / `waitForChange`), the 28 direct-`mkdtemp` files (use `tempRoot`
   where cleanup is missing), and `test/agents/access/summary.test.ts` (put env
   restore in `finally`). **No `src/platform/` change.** Size M.
9. **Keep the desktop pure tests as they are; add one check that desktop tests do
   not wait on real time.** Files: `desktop/test/` and a small guard test or
   `scripts/verify-desktop.sh` scan (the 14 desktop files are pure logic/fakes;
   `request.test.ts` uses loopback port 0 only). **No `src/platform/` change.**
   Size XS (optional).

Not proposed again because already open: `261218-r3pm` (checks by changed part),
`261218-3rkr` (checks take places in a checks queue), and the task after r3pm
(parallel test processes).

What remains after those open tasks: the fixes above (file-watch wake, stop
bounds, real-watch injection, not-code classification, stress/lock, helper
cleanup, leftover assertion, serial heavy step inside the selected server check).
