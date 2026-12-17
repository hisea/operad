# Brief for review tasks

- Change no file.
- Read-only shell commands are fine.
- The checks already passed, so do not run the test suite.
- Above the findings, say what could not be checked.
- End with the findings block in exactly this form and nothing after it. Use severity one of `critical`, `major`, `minor` or `nit`:
  - `critical`: data loss, a security hole, or the server cannot run.
  - `major`: the brief is not met, a rule of the project or an ADR is broken, or a behaviour has no test.
  - `minor`: it works but has a gap a later task should close.
  - `nit`: wording or style.

When there are no findings, write `[]` inside the block:

```findings
[{"severity": "major", "file": "src/x.ts", "line": 12, "summary": "…", "fix": "…"}]
```
