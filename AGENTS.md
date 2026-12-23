# operad agent instructions

This repository is the rewrite of operad around chats. operad does four things
for one person: bots, tasks in a project, any coding agent, desktop and phone.
One repository holds everything (owner, 2026-12-16): the server is one Bun +
TypeScript package at the root (`src/`, `test/`), the desktop app is in
`desktop/` with its own `package.json`, and the iPhone app is in `ios/`. There
are no workspace packages. A change to the HTTP interface changes the server and
both clients in the same task.

The decisions in force are the ADRs in `docs/adr/` (start at its README). Read
the ADRs that touch what you change before you change it, and do not contradict
one. To change a decision, edit the ADR in its own docs-only commit merged with
the code. Intended work is in `docs/backlog/`.

## The core stays fixed

ADR 0002: seven modules (store, agents, chats, bots, projects, tasks,
connection) under `src/<module>/`, and the platform layer in `src/platform/`. A
module calls another module's functions directly. There is no plugin
interface, no registry and nothing loaded at run time. There is no command line
for daily work (ADR 0002 D11).

Code worth keeping from the old repository (operad-io/operad, local
`~/Code/operad`) is copied in with its tests; read it there, do not import it.

## User vocabulary

A person sees the words in ADR 0002 D2. Internal names (module, fact, adapter,
worktree pipeline) never appear in output, errors meant for a person, or user
docs. A new user-visible word needs the owner's approval: say so in the final
answer instead of adding it.

## Rules

- Configuration files are JSON, each with a JSON Schema in the package that reads it. Code is TypeScript; nothing else is, except the apps' own Native Shell modules (Rust, `desktop/native/` and `ios/native/`), which hold only what nsh lacks.

- Runtime is Bun. Run TypeScript directly; there is no build step. Use `bun:test`
  for tests and `bun:sqlite` rather than an npm SQLite package.
  The desktop app runs on Native Shell (nsh), not Bun: its logic (the protocol, state) lives in plain modules tested with `bun:test`, its views are tested with `nsh test`; the rule of no sleeps and no real-time waits holds for both.
- Add a runtime dependency only when a task says so.
- Strict TypeScript (`tsconfig.base.json`). No `any`, no `@ts-ignore`, no
  non-null `!` to silence the checker, and no floating promise (await it, or
  mark it `void` where it is meant to run on). `bun run lint`
  (oxlint, `.oxlintrc.json`) checks these four. Do not disable a rule for a
  file or add a disable comment.
- Every behaviour has a test. A test that needs time uses an injected clock; a
  test that needs a crash kills a real child process. No sleeps to wait for
  something: wait for the event.
- Repository text (code, comments, commit messages, docs outside
  `docs/backlog/`) is English.
- A child process gets at most three stdio entries and no code reads `stdio[3]` or higher: Bun closes an extra pipe twice and kills the process when SQLite owns the number. Send extra output to a file.
- Never write under `.git`.
- Modules use `src/platform/` for processes, locks and watching (process groups, file locks, directory watches, sqlite open settings); nothing outside it calls `linkSync(`, `process.kill(-` or `fs.watch(`.

## Changing code

- Look for existing code that does it before writing new code.
- Renaming something internal changes all its callers in the same task; no second name is kept. Stored data, the HTTP interface and settings files are the exception: they need a stated way over.
- Removing a feature removes its code, settings, tests and documents.
- A new abstraction has at least two uses that exist today.
- Each rule of the product has one main place where it is tested in full; the other layers test only their own part. A new test first looks whether an existing table of cases can take one more row.
- A test of pure logic starts no database, git or process.
- Code that runs often does not read a whole history or all tasks again when a part is enough.
- A change made for speed states the number before and after.
- Nothing is made faster by weaker assertions, skipped tests or longer timeouts.
- A function that needs many branches is split by what decides, not by length alone.

## Mutation records

A mutation check breaks the new code once by hand, runs the tests, names the test
that fails, and restores the code. One check per new or changed behaviour is
enough: break that behaviour once and name the test that catches it. A bug fix
needs one, showing the new test fails on the old code. A refactor or a move that
changes no behaviour needs none; the existing tests passing is its check.
Record each in `MUTATIONS.md`. A row's id is the operad task id followed by `-M` and a number starting
at 1 for each task: `261216-k3m9-M1`. Rows are only appended, and `.gitattributes`
merges every `MUTATIONS.md` as a union, so both sides' rows are kept on a merge.

## Flaky tests

A test that failed and then passed on rerun is a bug until shown otherwise.
Never raise a timeout or add a retry inside a test to make it pass.

## Verify

Run before you say a change is done. It must pass.

```sh
bash scripts/verify.sh
```

While working, `bash scripts/verify.sh quick` (`scripts/quick.ts`) runs the type
check, the lint and only the light test files that reach a changed file through
their imports, in under a minute for an ordinary change. It never replaces the
check above, or the check of a task or a merge: it runs nothing of `test/heavy/`
and misses a test that reads a file or starts a program without importing it.

It runs `scripts/check.ts` from `scripts/verify.sh`. The script compares the
work tree, committed, uncommitted and untracked, with the merge base of the
main branch, sorts the changed files into documents, desktop, phone and server
(an unknown path is server), and prints the counts and what it will run and
skip. It always runs `bun install --frozen-lockfile`, `bunx tsc -b` and
`bun run lint`. A server change runs the whole test suite and, for
shared or generated files, the desktop and phone checks too; the suite runs
as two steps started together: the light tests (`test/` without
`test/heavy/`) in `OPERAD_TEST_PARALLEL` worker processes (default 2) and
`test/heavy/` in `OPERAD_TEST_HEAVY_PARALLEL` worker processes (default 8). A server change also runs `bun test test/logic` in `desktop/` as one more step started beside the light and heavy steps, without the machine lock; when the plan runs `scripts/verify-desktop.sh` too (a desktop change, a shared file or everything forced), its own `bun test` covers the folder and it does not run twice in one part. Tests that cannot run in parallel (`SERIAL_TEST_FILES`: `test/heavy/serve-launchd.test.ts` installs and unloads a real LaunchAgent) run in a third, serial step after them. The packaging test `test/heavy/desktop-package.test.ts` runs only when a changed file is in `DESKTOP_PACKAGE_INPUTS` in `scripts/check.ts` (the packaging scripts and their repository imports, the test and its imports, the native part and packaging inputs, or `scripts/check.ts` itself), or when everything is forced; a desktop-only packaging change runs just that file. Its cases are off, and say so, unless `OPERAD_PACKAGE_TEST=1` is set (owner, 2026-12-22: no app package is released yet); it runs with that before a release. The steps that load the machine (`verify-desktop.sh`, `verify-ios-nsh.sh` and the packaging test) take one file lock for all checkouts and worktrees of this user on this machine before the first and keep it until the last ends. While waiting, a check prints one line at once and one a minute, and that time does not count against its command time limit; install, lint, types and light tests take no lock. The LaunchAgent test takes a short lock of its own, and `bun scripts/rerun-test.ts` takes the heavy lock only when the rerun is a heavy Mac test. `test/agents/*/real-*.test.ts` drive the machine's real agent programs and their providers' network; the check never runs them, including with `OPERAD_CHECK_ALL=1`. Run them by hand with `bun run test:real`. A change under `src/agents/<agent>/` should be followed by `bun run test:real` by the person or the lead, by hand. Every test file gets its
own temporary folder through `scripts/test/per-file-tmpdir.ts`, and an entry
left in one fails the check, as does an `io.operad.test.*` LaunchAgent still
loaded after the serial step (one loaded from this run's folder, or whose plist
folder is gone). A process still alive after the suite that carries the run's
token, or whose command names the run's `operad-test` folder, fails it too. A
shell line in a test that waits uses `test/fixtures/wait-line.ts`, and a test
that starts a process ignoring TERM ends it with `killGroupsNaming`. Each step's output is printed whole so every
`(fail) …` line stays readable, and a failed step fails the check, but a suite
that fails only by named tests does not stop the desktop and phone checks: they
still run. A check passes only when every command it planned ran and passed, or
when the only failures are tests of the server suite, each of which then ran
alone and passed (`bun scripts/rerun-test.ts <pattern>`, which passes only when
a test ran and passed in bun's junit report; a pattern that matches nothing, or
a skipped test, fails). When anything but a failed test fails (a command, files
or processes left behind, a step that died without naming a test),
`scripts/check.ts` prints one `(fail) <command> [0.00ms]` line of its own, so
the rerun of that name finds no test and fails. No test prints such a line
unless it failed. A desktop
change runs `bash scripts/verify-desktop.sh`; a phone change runs
`bash scripts/verify-ios-nsh.sh`;
a documents-only change runs no suite. When the base or difference cannot be
found, or `OPERAD_CHECK_ALL=1` is set, it runs everything. `bash scripts/verify.sh server` runs the install, the type check, the lint of what needs no nsh
(`bun scripts/lint.ts server`) and the server suite without the tests that need a Mac (`MAC_TEST_FILES` in
`scripts/check.ts`); `bash scripts/verify.sh apps` runs the install, the lint of the Native Shell folders
(`bun scripts/lint.ts apps`, always, as the whole check always lints), the desktop
and phone checks and those tests, and a missing nsh or cargo fails it. Each
prints what it ran, skipped and left to the other part; no part runs all of it.
A server test run
ends with the ten slowest tests and the total time, and its `(fail) …` lines
are printed for the failed-test rerun rule.
