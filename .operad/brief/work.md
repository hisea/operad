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
- Use strict TypeScript: no `any`, no `@ts-ignore`, no non-null `!`, and no floating promises. Run `bun run lint`.
- Do not add a runtime dependency unless the task says so.
- Do not put personal paths such as `/Users/<name>` in repository text.
- Write repository text in English.
- A test that needs time uses an injected clock. Do not use sleeps; wait for the event.
- A child process gets at most three stdio entries.
- Use `src/platform/` for processes, locks and watches.
- Record mutation checks in `MUTATIONS.md` with the id `<this task's id>-M<n>`, appended only.
- Add no new word a person sees beyond ADR 0002 D2.
- Run `bash scripts/verify.sh`; it must pass.
