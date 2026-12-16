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

| T-0006-M1 | src/tasks/persistence.ts | store a fixed queue instead of the task's queue | the task object and its fields > a task belongs to a project or a bot, records its opener and persists its rules |
| T-0006-M2 | src/tasks/rules.ts | skip the check that an "after" task exists | the task object and its fields > a new task may name only existing tasks and rules are validated |
| T-0006-M3 | src/tasks/rules.ts | skip throwing on a cycle in "after" | the task object and its fields > a change of after that would make a cycle is refused with the cycle named |
| T-0006-M4 | src/tasks/tasks.ts | make a reply to a queued task send it to working | the five states and the rules from the TLA+ pass > a reply to a queued task keeps it queued and still waits for what it waits for |
| T-0006-M5 | src/tasks/tasks.ts | treat every "after" dependency as finished when checking start | DepsOnMain: a task never starts or finishes before the tasks it comes after are done |
| T-0006-M6 | src/tasks/tasks.ts | leave a waiting task queued instead of pending when its earlier task closes | the five states and the rules from the TLA+ pass > closing an earlier task makes the waiting task pending; a reply waives it into its queue |
| T-0006-M7 | src/tasks/tasks.ts | do not mark a waived task as waived on its reply | the five states and the rules from the TLA+ pass > closing an earlier task makes the waiting task pending; a reply waives it into its queue |
| T-0006-M8 | src/tasks/tasks.ts | never turn repeated check failures into pending | the five states and the rules from the TLA+ pass > a failed check sends the task back to work; repeated failures make it pending |
| T-0006-M9 | src/tasks/tasks.ts | record checked as one revision before the head | CheckedOnMain: nothing merges before its checks pass on the latest work |
| T-0006-M10 | src/tasks/tasks.ts | leave a working task at its old step on a reply | the five states and the rules from the TLA+ pass > a reply before the merge wrote main stops the merge and sends the task back to working |
| T-0006-M11 | src/tasks/tasks.ts | record the merged revision as one before the head | DoneIsLatest: a done task's last instruction is what reached main |
| T-0006-M12 | src/tasks/tasks.ts | open a follow-up task without coming after the done task | the five states and the rules from the TLA+ pass > a reply after main was written opens a new task that follows the done task |
| T-0006-M13 | src/tasks/tasks.ts | allow an unauthorised opener to accept a task | checks, acceptance, authorisation, merge and the end > acceptance is by the person, or by the opener only when authorised |
| T-0006-M14 | src/tasks/tasks.ts | accept a pending task without checks passing on the latest work | the five states and the rules from the TLA+ pass > a failed check sends the task back to work; repeated failures make it pending |
| T-0006-M15 | src/tasks/tasks.ts | mark a task done on a merge conflict | checks, acceptance, authorisation, merge and the end > a merge conflict is not done: it goes back to work with the conflict as a message |
| T-0006-M16 | src/tasks/tasks.ts | require a merge for a task that changed nothing | checks, acceptance, authorisation, merge and the end > a bot's task and a task that changed nothing end without a merge |
| T-0006-M17 | src/tasks/tasks.ts | drop the answer when prepare finds nothing to do | checks, acceptance, authorisation, merge and the end > prepare runs before work and may end the task with its answer |
| T-0006-M18 | src/tasks/rules.ts | treat every start time as already due | start times, repeats and the queue functions left for D8 > a task waits for its start time, and repeat rules give the next time |
| T-0006-M19 | src/tasks/rules.ts | always return zero as the next repeat time | start times, repeats and the queue functions left for D8 > a task waits for its start time, and repeat rules give the next time |
| T-0006-M20 | src/tasks/tasks.ts | ignore the queue place limit when starting | QueueCap: a queue never holds more places than it has |
| T-0006-M21 | src/tasks/tasks.ts | count pending tasks as holding a queue place | QueueCap: a queue never holds more places than it has |
| T-0006-M22 | src/tasks/tasks.ts | apply a stale async check result after a reply | checks, acceptance, authorisation, merge and the end > a stale async check result arrives after a reply and is ignored |
| T-0006-M23 | src/tasks/tasks.ts | send a pending task straight to working on a reply | the five states and the rules from the TLA+ pass > a failed check sends the task back to work; repeated failures make it pending |
| T-0006-M24 | src/tasks/tasks.ts | allow a reply to a closed task | the five states and the rules from the TLA+ pass > closing a task stops a merge or check, ends it and refuses a reply |
| T-0006-M25 | src/tasks/tasks.ts | ignore the queue place limit when accepting a pending task | rework regressions > accepting a pending task waits for a queue place instead of exceeding the queue cap |
| T-0006-M26 | src/tasks/tasks.ts | skip the after dependency check when accepting a task | rework regressions > a pending task cannot be accepted while a changed earlier task is not done |
| T-0006-M27 | src/tasks/tasks.ts | waive a closed earlier task only before any work revision | rework regressions > a reply waives a closed earlier task even after the task has already worked |
| T-0006-M28 | src/tasks/tasks.ts | keep checked when the checks change | rework regressions > changing checks invalidates a passed check on a pending task; rework regressions > changing checks sends a merge step back to check and invalidates an in-flight check |
| T-0006-M29 | src/tasks/tasks.ts | keep the failed check count when checks pass | rework regressions > failed checks reset on a pass and on a reply that requeues the task |
| T-0006-M30 | src/tasks/tasks.ts | keep the failed check count when a reply requeues a task | rework regressions > failed checks reset on a pass and on a reply that requeues the task |
| T-0006-M31 | src/tasks/tasks.ts | keep an earlier changed:false when a new work round omits changed | rework regressions > a new work round clears an earlier changed:false and result |
| T-0006-M32 | src/tasks/tasks.ts | keep an earlier result when a new work round omits result | rework regressions > a new work round clears an earlier changed:false and result |
| T-0006-M33 | src/tasks/tasks.ts | let prepare say nothing to do after earlier work | rework regressions > prepare cannot end a task that has work or replies from an earlier round |
| T-0006-M34 | src/tasks/tasks.ts | jump from prepare to work on a reply | rework regressions > a reply during prepare keeps the prepare step |
| T-0006-M35 | src/tasks/tasks.ts | ignore the merge port's commit point | rework regressions > a merger that commits main before its promise resolves is not undone by reply or close |
| T-0006-M36 | src/tasks/tasks.ts | change a working task's queue without checking the target queue's places | rework regressions > changing the queue of a working task is refused when the target queue is full |
| T-0006-M37 | src/tasks/tasks.ts | copy a done task's start rule onto its follow-up | rework regressions > a follow-up opened by a reply to a done repeating task does not repeat |
| T-0006-M38 | src/tasks/tasks.ts | ignore the queue place limit when checks change on a pending task | rework 3 regressions > queue capacity has one source and a pending check change waits for a place |
| T-0006-M39 | src/tasks/tasks.ts | ignore the places given to openTasks when deciding start | QueueCap: a queue never holds more places than it has |
| T-0006-M40 | src/tasks/tasks.ts | let a changed:false round replace earlier unmerged changes | rework 3 regressions > changed code accumulates across work rounds until a merge |
| T-0006-M41 | src/tasks/tasks.ts | accept any prepare outcome regardless of its run number | rework 3 regressions > a reply during prepare cancels the earlier run so its outcome is ignored |
| T-0006-M42 | src/tasks/tasks.ts | leave a pending task pending with its old reason when checks change | rework regressions > changing checks on a pending task sends it back to check with its reason |
| T-0006-M43 | src/tasks/tasks.ts | recompute the closed-earlier reason only before the first work revision | rework 3 regressions > the closed-earlier reason is recomputed on an after change whatever head is |
| T-0006-M44 | src/tasks/tasks.ts | clear earlier changes on a reply | rework 3 regressions > changed code accumulates across work rounds until a merge |
| T-0006-M45 | src/tasks/tasks.ts | ignore a closed earlier task when checks change on a pending task | rework 4 regressions > changing checks on a pending task respects its dependencies and never-worked state |
| T-0006-M46 | src/tasks/tasks.ts | ignore an unfinished earlier task when checks change on a pending task | rework 4 regressions > changing checks on a pending task respects its dependencies and never-worked state |
| T-0006-M47 | src/tasks/tasks.ts | keep a queued check step when a reply arrives | rework 4 regressions > a reply to a task queued at check works on the reply before checking |
