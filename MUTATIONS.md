# Mutation records

A mutation check breaks new code once by hand, runs the tests, names the test
that fails, and restores the code. One row per check, only appended. A row's id
is the task id followed by `-M` and a number from 1 for each task: `T-0001-M1`.
`.gitattributes` merges this file as a union, so both sides' rows survive a
merge.

| id | file | mutation | failing test |
|---|---|---|---|
| T-0001-M1 | src/store/sqlite.ts | use `Date.now` instead of the injected clock | the append-only fact log > appends facts with cause and injected time, and reads them in order |
| T-0001-M2 | src/store/sqlite.ts | store a fixed cause string instead of each fact's cause | the append-only fact log > appends facts with cause and injected time, and reads them in order |
| T-0001-M3 | src/store/sqlite.ts | skip `validateNewFact` for the facts in an append | the append-only fact log > rejects invalid facts, secrets and holes before writing any of the batch |
| T-0001-M4 | src/store/sqlite.ts | never return the facts stored for an existing idempotency key | the append-only fact log > an idempotency key counts a repeated append once, across reopen |
| T-0001-M5 | src/store/sqlite.ts | ignore the `expectedSeq` check on append | the append-only fact log > a stale expectedSeq is refused and writes nothing |
| T-0001-M6 | src/store/sqlite.ts | notify no watch listeners after a same-process append | a same-process watch gets new facts, replays after a cursor and filters by object |
| T-0001-M7 | src/store/sqlite.ts | return no facts from the external-change poll | a watch learns of another connection's append through the injected poll |
| T-0001-M8 | src/store/sqlite.ts | write an empty payload on the fact a put records | objects on the same sqlite file > put and get keep version, cause, injected time and an object fact |
| T-0001-M9 | src/store/sqlite.ts | invert the object list `where` filter | objects on the same sqlite file > list filters by top-level fields, orders by id and pages with cursors |
| T-0001-M10 | src/store/sqlite.ts | delete the object's facts when removing the row | objects on the same sqlite file > remove deletes the row and keeps the facts; removing a missing object is a no-op |
| T-0001-M11 | src/store/sqlite.ts | do not switch the database to WAL | the sqlite file, schema and migration > opens one file with the platform sqlite settings |
| T-0001-M12 | src/store/schema.ts | accept a newer schema version at open | the sqlite file, schema and migration > refuses a newer schema at open and on a long-lived connection |
| T-0001-M13 | src/store/schema.ts | do not update schema_version in the version 1 migration | the sqlite file, schema and migration > migrates a version 1 store to the current schema and keeps its data |
| T-0001-M14 | src/store/sqlite.ts | run a write without the immediate transaction | SIGKILL mid-append leaves whole batches, contiguous sequences and a resumable log |
| T-0001-M15 | src/store/json-value.ts | allow a `Secret` through the JSON check | the append-only fact log > rejects invalid facts, secrets and holes before writing any of the batch |
| T-0001-M16 | src/store/sqlite.ts | use `seq >= ?` instead of `seq > ?` when reading after a position | the append-only fact log > appends facts with cause and injected time, and reads them in order |
| T-0001-M17 | src/store/sqlite.ts | enqueue only the local facts in `notify`, skipping an undelivered external fact before them | a local append does not hide an earlier fact from another connection |
| T-0001-M18 | src/store/sqlite.ts | let an append from inside a listener drain the queue recursively | a fact appended inside a listener arrives after the rest of its batch, for every watcher |
| T-0001-M19 | src/store/sqlite.ts | register a watcher only after replaying its history | a fact appended during watch replay is delivered after the replayed facts |
| T-0001-M20 | src/store/sqlite.ts | let a listener's exception escape delivery | a throwing listener does not fail a write or skip other listeners and facts; a throwing listener does not escape the poll timer or skip other watchers |
| T-0001-M21 | src/store/sqlite.ts | record no removal fact when `remove` deletes the object row | objects on the same sqlite file > remove deletes the row and keeps the facts; removing a missing object is a no-op |
| T-0001-M22 | src/store/sqlite.ts | restart the object version at 1 after a removal | objects on the same sqlite file > a put after remove continues the object's version and the log keeps the removal |
| T-0012-M1 | src/store/sqlite.ts | let `append` write the reserved object fact kinds | the append-only fact log > append refuses the reserved object fact kinds |
| T-0012-M2 | src/store/sqlite.ts | advance the poll data version before reading the facts | a busy poll keeps the data version so the next tick retries the read |
| T-0012-M3 | src/store/sqlite.ts | let a non-busy poll error escape instead of ending the watch and calling its watchers' error callbacks | a non-busy poll error ends the watch and reports it without escaping the timer; a schema error in the watch callback reports to watchers and ends the watch |
| T-0012-M4 | src/store/sqlite.ts | iterate a snapshot of watchers without checking whether each was stopped or the store closed | a watcher stopped by an earlier listener during a delivery gets no more of it; a store closed by an earlier listener gives another watcher no more of the delivery |
