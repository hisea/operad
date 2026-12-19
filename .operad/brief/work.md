# operad-next work brief

## Default rules

- Read the project's `AGENTS.md` or `CLAUDE.md` first, if there is one.
- Run the project's checks before saying the work is done.
- Commit your changes before finishing.
- Never put secrets in code or logs.
- A test that failed and then passed is a bug. Never raise a timeout or add a retry to make it pass.
- Do only what the task asks, and say in the result what you did not do.

## operad-next rules

- Read `AGENTS.md` and the ADRs that touch the change before changing anything, and do not contradict an ADR.
- Configuration files are JSON, each with a JSON Schema in the package that reads it; code is TypeScript only.
- Runtime is Bun; tests use `bun:test` and SQLite is `bun:sqlite`.
- Add a runtime dependency only when the task says so.
- Every behaviour has a test.
- A test that needs time uses an injected clock. Do not use sleeps; wait for the event.
- A test that needs a crash kills a real child process.
- Use strict TypeScript: no `any`, no `@ts-ignore`, no non-null `!`, and no floating promises. Run `bun run lint`.
- Do not disable a lint rule or add a disable comment.
- Do not put personal paths such as `/Users/<name>` in repository text.
- Write repository text in English.
- A change to the HTTP interface changes the server and both clients in the same task.
- A task that builds or changes a desktop page reads that page's board in `desktop/design/boards/` first (and `desktop/design/README.md` on how to read one) and follows it: structure, sizes, classes and words. Where the task's text and the board differ, the board wins and the result says where they differed. A board is not permission for a new word a person sees.
- Internal names (module, fact, adapter, worktree pipeline) never appear in output, errors meant for a person, or user docs.
- Never write under `.git`.
- Code from the old repository is read there and copied in with its tests, never imported.
- A child process gets at most three stdio entries, and no code reads `stdio[3]` or higher.
- Processes, locks and watches in `src/` go through `src/platform/`: nothing outside it calls `linkSync(`, `process.kill(-` or `fs.watch(`. Tests may start processes directly.
- An ADR change goes in its own docs-only commit merged with the code.
- A mutation check breaks the new code once by hand, runs the tests, names the test that fails and restores the code (one per new or changed behaviour).
- Record mutation checks in `MUTATIONS.md` with the id `<this task's id>-M<n>`, appended only.
- Add no new word a person sees beyond ADR 0002 D2; say so in the result instead of adding it.
- Run `bunx tsc -b`, `bun run lint` and the test files you changed or added (`bun test --timeout 30000 <files>`); they must pass. Do not run `bash scripts/verify.sh` or the whole `bun test` yourself: the task's check runs the whole suite after you finish, and several suites at once slow the machine until tests time out.
- If the check then fails on a test this task did not touch, run that test alone once. If it passes alone, change nothing: answer with one line naming the test and stop.
