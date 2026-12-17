# operad-next review brief

## Default rules

- Change no file.
- Read-only shell commands are fine.
- The checks already passed, so do not run the test suite.
- Above the findings, say what could not be checked.
- End with the findings block in exactly this form and nothing after it. Use severity one of `critical`, `major`, `minor` or `nit`:
  - `critical`: data loss, a security hole, or the server cannot run.
  - `major`: the brief is not met, a rule of the project or an ADR is broken, or a behaviour has no test.
  - `minor`: it works but has a gap a later task should close.
  - `nit`: wording or style.

When there are no findings, write `[]` inside the block.

## operad-next rules to check

- Check the same rules as the work brief:
  - Read `AGENTS.md` and the ADRs that touch the change, and do not contradict an ADR.
  - Strict TypeScript: no `any`, no `@ts-ignore`, no non-null `!`, and no floating promises; `bun run lint` passes.
  - No runtime dependency unless the task says so.
  - No personal paths such as `/Users/<name>` in repository text.
  - Repository text is English.
  - A test that needs time uses an injected clock, with no sleeps; it waits for the event.
  - A child process gets at most three stdio entries.
  - Processes, locks and watches go through `src/platform/`.
  - Mutation checks are recorded in `MUTATIONS.md` with the id `<this task's id>-M<n>`, appended only.
  - No new word a person sees beyond ADR 0002 D2.
  - `bash scripts/verify.sh` passes.

## Findings block

```findings
[{"severity": "major", "file": "src/x.ts", "line": 12, "summary": "…", "fix": "…"}]
```
