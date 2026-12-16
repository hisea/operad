# Mutation records

A mutation check breaks new code once by hand, runs the tests, names the test
that fails, and restores the code. One row per check, only appended. A row's id
is the task id followed by `-M` and a number from 1 for each task: `T-0001-M1`.
`.gitattributes` merges this file as a union, so both sides' rows survive a
merge.

| id | file | mutation | failing test |
|---|---|---|---|
