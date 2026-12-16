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
| T-0010-M1 | src/bots/bots.ts | `createBot` created the folder without the memory layout | a bot on the store > is created with its own folder, memory layout and the shared knowledge base |
| T-0010-M2 | src/bots/bots.ts | `createBot` allowed an existing bot name to be created again | a bot on the store > is created with its own folder, memory layout and the shared knowledge base |
| T-0010-M3 | src/bots/memory.ts | the snapshot put every topic's whole text into its index line | the memory snapshot at the start of a session > has the three capped layers and one index line per topic, but no topic body |
| T-0010-M4 | src/bots/memory.ts | `cutLayerText` never cut a layer over its cap | the memory snapshot at the start of a session > each layer is cut at its cap and says so |
| T-0010-M5 | src/bots/memory.ts | `topicsNamedInMessage` returned every topic whatever the message said | topic loading on demand > a topic's whole text loads only when the message names it |
| T-0010-M6 | src/bots/memory.ts | `readTopic` accepted a path that climbs out of the topics directory | topic loading on demand > the agent can ask for a topic by name, title or path and unsafe names are refused |
| T-0010-M7 | src/bots/memory.ts | the snapshot ignored the injected clock for its taken time | the memory snapshot at the start of a session > has the three capped layers and one index line per topic, but no topic body |
| T-0010-M8 | src/bots/proposals.ts | proposing a memory change wrote the file at once | memory changes only through a proposal a person accepts > proposing writes nothing; approving writes the file and leaves pending |
| T-0010-M9 | src/bots/proposals.ts | approving a memory proposal applied no file change | memory changes only through a proposal a person accepts > proposing writes nothing; approving writes the file and leaves pending |
| T-0010-M10 | src/bots/proposals.ts | rejecting a proposal applied its changes before marking it rejected | memory changes only through a proposal a person accepts > rejecting leaves the file as it was, and a later approval is refused |
| T-0010-M11 | src/bots/memory.ts | `safeChildPath` no longer refused a path that leaves its root | memory changes only through a proposal a person accepts > a path outside the memory directory is refused and writes nothing |
| T-0010-M12 | src/bots/proposals.ts | a skill proposal was accepted without a `SKILL.md` | skill changes only through a proposal a person accepts > a skill needs SKILL.md and a safe path |
| T-0010-M13 | src/bots/search/backend.ts | the trigram substring fallback was turned off, so a term shorter than three characters matched nothing | the Chinese tokenizer measurement > trigram with its short-query fallback finds every fixture query |
| T-0010-M14 | src/bots/search/backend.ts | the scope/owner condition was dropped, so one bot's memory and chats were reachable from another bot's search | the full-text index > a bot sees only its own memory and chats beside the shared wiki |
| T-0010-M15 | src/bots/search/service.ts | an existing file document was always kept, so a changed file was never re-read | the full-text index > a changed file is found on the next search, and a deleted one is gone |
| T-0010-M16 | src/bots/search/fuzzy.ts | the edit-distance match was turned off, so a misspelled title or path word found nothing | fuzzy title and path search > a title word with one or two edits finds the note |
| T-0010-M17 | src/bots/search/fuzzy.ts | the one-character Latin guard was removed, so a single letter matched every title | fuzzy title and path search > an empty or one-character Latin query does not return the whole wiki |
| T-0010-M18 | src/bots/search/sources.ts | a message of a stretch that is not remembered was indexed | messages of a stretch that is not remembered stay out of what the full-text index reads |
| T-0010-M19 | src/bots/search/backend.ts | the search database opened without `setPageCache`, leaving its connection at SQLite's default 2 MiB | the search database opens with the platform page cache |
| T-0010-M20 | src/bots/search/backend.ts | fuzzy scores were not scaled below the lowest full-text score above them | fuzzy title and path search > fuzzy scores do not exceed the full-text scores above them |
| T-0010-M21 | src/bots/proposals.ts | `reviewProposal` showed only `(new file)` and `(removed)` without the file's text | memory changes only through a proposal a person accepts > proposal review shows the body of new, removed and changed files |
| T-0010-M22 | src/bots/proposals.ts | `approveProposal` skipped the check that each file still equals its recorded `before` | memory changes only through a proposal a person accepts > approving a stale proposal is refused and overwrites nothing |
| T-0010-M23 | src/bots/search/service.ts | chat freshness used the store-wide sequence and rewrote a chat with an unchanged digest after an unrelated write | the full-text index > a write elsewhere in the store leaves an unchanged chat unindexed |
| T-0010-M24 | src/bots/memory.ts | topic mentions treated Han characters as Latin word characters, so a Latin topic touching Chinese text was not named | topic loading on demand > a Latin topic name written directly against Chinese text is recognised |
| T-0010-M25 | src/bots/search/service.ts | the chat digest left out the owner, so a cwd change was treated as unchanged and kept the old owner | the full-text index > a chat whose cwd changes is rewritten for its new owner |
| T-0010-M26 | src/bots/proposals.ts | approval treated a file already holding the proposal's after text as stale instead of applied | memory changes only through a proposal a person accepts > a file already holding the after text counts as applied and completes the approval |
| T-0010-M27 | src/bots/memory.ts | `_` was treated as a word character, so a topic wrapped in Markdown emphasis was not named | topic loading on demand > a Latin topic name written directly against Chinese text is recognised |
| T-0010-M28 | src/bots/proposals.ts | a skill proposal could remove a file that did not exist | skill changes only through a proposal a person accepts > a skill needs SKILL.md and a safe path |
| T-0013-M1 | src/bots/proposals.ts | `approveProposal` and `rejectProposal` encoded the proposal without its recorded chat | memory changes only through a proposal a person accepts > approving or rejecting keeps the proposal's recorded source chat |
| T-0013-M2 | src/bots/proposals.ts | memory and skill targets returned the written path instead of the normalised one, so one file named twice was not refused | memory changes only through a proposal a person accepts > paths are normalised and a file named twice is refused when proposed |
| T-0013-M3 | src/bots/proposals.ts | approval resolved a stored memory path with the input resolver that strips a leading `memory/` prefix | memory changes only through a proposal a person accepts > memory paths with a memory prefix resolve to the same file when proposed and approved |
| T-0013-M4 | src/bots/proposals.ts | memory input stripped the `memory/` prefix before normalising the path | memory changes only through a proposal a person accepts > memory paths with a memory prefix resolve to the same file when proposed and approved |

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
| T-0002-M1 | src/agents/access/command.ts | omitted the env wrapper from command matching | `leading assignments and wrappers are looked through` |
| T-0002-M2 | src/agents/access/index.ts | ignored the bash deny verdict, so an ask rule could win over a deny | `deny wins over ask, and ask wins over allow` |
| T-0002-M3 | src/agents/access/index.ts | did not make plan access read-only | `withAccessLevel keeps the profile, sets the level, and makes plan read-only` |
| T-0002-M4 | src/agents/access/readonly.ts | dropped ls from the read-only command allowlist | `commands that only read are on the read-only allowlist` |
| T-0002-M5 | src/agents/access/index.ts | refused only .git/hooks at any depth, not .git/config | `a nested git config or hook is refused at every level, reads included` |
| T-0002-M6 | src/agents/access/summary.ts | masked secret values one character long | `bash command: env secret under 6 characters stays` |
| T-0002-M7 | src/agents/access/outward.ts | ignored personStarted in the outward guard | `the owner's own channel and a person-started chat do not ask` |
| T-0002-M8 | src/agents/access/target-grants.ts | bound the grant digest to the flow name only, not its definition | `an edited flow asks, and reverting the edit asks again` |
| T-0002-M9 | src/agents/access/index.ts | returned a different refusal message for an unknown access level | `withAccessLevel keeps the profile, sets the level, and makes plan read-only` |
| T-0002-M10 | src/agents/access/index.ts | trusted a live level file that dropped the chat directory deny | `a chat's live access level > a level file that drops the chat directory deny is ignored` |
| T-0002-M11 | src/agents/access/index.ts | dropped ~/.ssh from the built-in deny paths | `the built-in default is exactly the list every chat and step starts from` |
| T-0002-M12 | src/agents/settings.ts | changed the default session count for an unlisted agent | `reading the home's agents settings > a missing file is empty settings, and an unlisted agent gets the defaults` |
| T-0002-M13 | src/agents/settings.ts | accepted sessions: 0 | `reading the home's agents settings > refuses: sessions zero, naming the file` |
| T-0002-M14 | src/agents/settings.ts | accepted an unknown root field in the agents settings | `reading the home's agents settings > refuses: unknown root field, naming the file` |
| T-0002-M15 | src/agents/agents.schema.json | changed the schema's maximum wall time | `the JSON Schema beside the reader > names the same fields, defaults and bounds the reader enforces` |
| T-0002-M16 | src/agents/settings.ts | dropped the file path from an invalid settings message | `reading the home's agents settings > refuses: invalid JSON, naming the file` |
| T-0002-M17 | src/agents/fake.ts | start did not record its request | `the fake adapter and the adapter interface > start opens a session with the folder, prompt and access profile, and streams every event kind` |
| T-0002-M18 | src/agents/fake.ts | queued new events first, reversing the stream order | `the fake adapter and the adapter interface > start opens a session with the folder, prompt and access profile, and streams every event kind` |
| T-0002-M19 | src/agents/fake.ts | accepted an answer for an unknown or already answered question | `the fake adapter and the adapter interface > a question is answered once by id, and an unknown or closed question is refused` |
| T-0002-M20 | src/agents/fake.ts | took a mid-run message even when the adapter does not support messages | `the fake adapter and the adapter interface > a mid-run message is taken while running and refused after the end or when unsupported` |
| T-0002-M21 | src/agents/fake.ts | emitted another end when stop was called after the end | `the fake adapter and the adapter interface > stop ends the stream once with cancelled and is safe to call again` |
| T-0002-M22 | src/agents/fake.ts | ignored the session id on resume | `the fake adapter and the adapter interface > resume opens a session with the earlier session id and the same request fields` |
| T-0002-M23 | src/agents/limits.ts | allowed one session beyond the agent's limit | `the count of sessions at once > takes places up to the agent's limit and makes the next session wait with one reason line` |
| T-0002-M24 | src/agents/limits.ts | dropped the holder names from the waiting line | `the count of sessions at once > takes places up to the agent's limit and makes the next session wait with one reason line` |
| T-0002-M25 | src/agents/limits.ts | resolved a woken waiter with no place | `the count of sessions at once > takes places up to the agent's limit and makes the next session wait with one reason line` |
| T-0002-M26 | src/agents/limits.ts | resolved an aborted wait with a place instead of undefined | `the count of sessions at once > a wait ends undefined when its signal aborts, and a pre-aborted wait takes nothing` |
| T-0002-M27 | src/agents/limits.ts | kept the place when adapter.start threw | `a session waits for a free place through AgentSessions > a start that throws gives its place back` |
| T-0002-M28 | src/agents/limits.ts | ended a wall-time stop with the stall reason | `the time limits of a session > a session stops at its wall time, ends with wall, and gives its place back` |
| T-0002-M29 | src/agents/limits.ts | started the wall timer only when the event stream was read | `the time limits of a session > the wall timer runs from the start of the session, before its events are read` |
| T-0002-M30 | src/agents/limits.ts | did not clear the old stall timer before setting a new one | `the time limits of a session > each event restarts the stall timer, and silence past it ends with stall` |
| T-0002-M31 | src/agents/limits.ts | did not pause the stall timer while a tool call was open | `the time limits of a session > an open tool call pauses the stall timer until its end, while the wall timer still runs` |
| T-0002-M32 | src/agents/limits.ts | did not clear the timers on a normal end | `the time limits of a session > a normal end clears the timers and releases the place before the end is read` |
| T-0002-M33 | src/agents/limits.ts | AgentSessions.stop bypassed the time-limit wrapper | `the time limits of a session > stopping a session without reading its events still gives the place back` |
| T-0002-M34 | src/agents/limits.ts | leaving the event stream early did not stop the session | `the time limits of a session > leaving the event stream stops the session and gives its place back` |
| T-0002-M35 | src/agents/limits.ts | stop discarded the queued events and the adapter's end event | `the time limits of a session > stop keeps queued events and the adapter's end metadata` |
| T-0002-M36 | src/agents/limits.ts | a wall or stall stop replaced the adapter's end event with a bare one, losing its session id and usage | `the time limits of a session > a wall stop keeps unread events and the adapter's end metadata` |
| T-0002-M37 | src/agents/limits.ts | an unread tool-start did not pause the stall timer | `the time limits of a session > an unread tool call pauses the stall timer` |
| T-0002-M38 | src/agents/limits.ts | an unanswered question did not pause the stall timer | `the time limits of a session > a question waiting for a person pauses the stall timer until it is answered` |
| T-0002-M39 | src/agents/limits.ts | released the place after a limit stop rejected | `the time limits of a session > a limit stop that rejects reports the failure and keeps the place held` |
| T-0002-M40 | src/agents/limits.ts | started no stop grace, so a hung stop left the place held | `the time limits of a session > a stop that never settles ends the stream with its limit reason and frees an unread place after the grace` |
| T-0002-M41 | src/agents/limits.ts | swallowed a rejected stop from outside | `the time limits of a session > a stop from outside that rejects propagates and keeps the place held` |
| T-0002-M42 | src/agents/limits.ts | ended a slow stop and released the place on the grace timer instead of reporting stuck and keeping the place until the end | `the time limits of a session > a slow stop reports stuck at the grace but keeps the place until its late end arrives` |
| T-0002-M43 | src/agents/limits.ts | ended the stream and closed the iterator after a limit stop rejected, losing the later adapter end | `the time limits of a session > a limit stop that rejects reports the failure, keeps reading and releases the place when the adapter ends later` |
| T-0002-M44 | src/agents/limits.ts | kept a rejected stop attempt cached, so a later stop returned the old error without calling session.stop() again | `the time limits of a session > a rejected stop is not cached and the wall limit keeps the time left` |
| T-0002-M45 | src/agents/limits.ts | cleared the wall timer on an outside stop and re-armed a fresh full wall time after it rejected | `the time limits of a session > a rejected stop is not cached and the wall limit keeps the time left` |
| T-0002-M46 | src/agents/limits.ts | kept a question open when the agent emitted a non-question event after closing it itself | `the time limits of a session > a question the agent closes itself lets the stall timer resume` |
| T-0002-M47 | src/agents/limits.ts | kept a question in the open set when answerQuestion returned false because the agent had already closed it | `the time limits of a session > a late answer to a question the agent already closed clears it even when the adapter refuses it` |

| T-0002-M48 | src/agents/limits.ts | cleared open questions on trailing text and usage while the person had not answered | `the time limits of a session > trailing text and usage while a question waits do not resume the stall timer` |
| T-0002-M49 | src/agents/limits.ts | did not clear a closed question on a tool-end event | `the time limits of a session > a question the agent closes itself lets the stall timer resume` |
| T-0002-M50 | src/agents/limits.ts | cleared the wall timer when a stall stop ran, leaving no limit armed after its stop rejected | `the time limits of a session > a rejected stall stop leaves the wall limit armed and retries stop at the wall time` |
| T-0002-M51 | src/agents/limits.ts | made stop() wait only on session.stop() and not on the adapter's end event | `the time limits of a session > stop resolves when the adapter ends even if its stop promise never settles` |
| T-0002-M52 | src/agents/limits.ts | made an early stream exit wait only on session.stop() and not on the adapter's end event | `the time limits of a session > leaving the event stream resolves when the adapter ends even if its stop promise never settles` |
| T-0002-M53 | src/agents/limits.ts | cleared every open question on any tool-start event | `the time limits of a session > an unrelated tool finishing does not clear a waiting question` |
| T-0002-M54 | src/agents/limits.ts | cleared every open question on any tool-end event | `the time limits of a session > an unrelated tool finishing does not clear a waiting question` |
| T-0002-M55 | src/agents/limits.ts | re-armed no limit after a wall stop rejected | `the time limits of a session > a rejected wall stop re-arms the wall limit and retries stop` |
| T-0002-M56 | src/agents/limits.ts | re-armed no wall limit after a wall retry rejected following a rejected stall stop | `the time limits of a session > a rejected wall retry after a rejected stall stop re-arms the wall limit` |
| T-0002-M57 | src/agents/limits.ts | returned from the stop loop after a rejected stop instead of backing off and retrying | `the time limits of a session > the stop loop retries rejected stops after a fixed back-off with a stuck line per attempt after the first` |
| T-0002-M58 | src/agents/limits.ts | numbered each stuck stopping line with the previous attempt | `the time limits of a session > the stop loop retries rejected stops after a fixed back-off with a stuck line per attempt after the first` |
| T-0002-M59 | src/agents/limits.ts | did not release the place when the adapter's end event arrived | `the time limits of a session > a slow stop keeps the place and delivers its late end without a stuck line on the first attempt` |
| T-0002-M60 | src/agents/limits.ts | left the wall and stall timers armed when stopping began | `the time limits of a session > wall time passing while an outside stop is in flight does not start another loop` |
| T-0002-M61 | src/agents/limits.ts | ignored question-end, leaving the question open | `the time limits of a session > a question the agent closes itself lets the stall timer resume` |
| T-0002-M62 | src/agents/limits.ts | cleared open tools on a question-end event | `the time limits of a session > a tool open across a question keeps the stall timer paused until both are closed` |
| T-0002-M63 | src/agents/limits.ts | cleared open questions on an unrelated tool-end event | `the time limits of a session > an unrelated tool finishing does not clear a waiting question` |
| T-0002-M64 | src/agents/limits.ts | returned from stop() before the adapter's end arrived | `the time limits of a session > outside stop calls join the stop loop and resolve when the adapter ends` |
| T-0002-M65 | src/agents/limits.ts | released the place when stopping began, before the adapter ended | `the time limits of a session > a stop that never settles keeps the place and stream open until an end arrives` |
| T-0002-M66 | src/agents/limits.ts | left a pending first stop attempt with no timer to report it as stuck | `the time limits of a session > a stop that never settles reports stuck after the retry interval and keeps its place until an end arrives` |
| T-0002-M67 | src/agents/limits.ts | released the place and ended the stream when the event stream closed without an end event | `the time limits of a session > a stream that closes without an end event keeps the place and starts stopping` |
| T-0002-M68 | src/agents/limits.ts | released the place and ended the stream when the event stream threw while stopping | `the time limits of a session > a stream error while stopping keeps the place and the stop loop running` |
| T-0002-M69 | src/agents/limits.ts | did not finish a stream-lost session after its stop attempt resolved | `the time limits of a session > a stream error closes the session when stop resolves` |
| T-0002-M70 | src/agents/limits.ts | did not finish a stream-lost session after rejected stop attempts finally resolved | `the time limits of a session > a stream that ends without an end event then rejects twice and resolves ends failed with two stuck lines` |
| T-0002-M71 | src/agents/limits.ts | queued every unread stuck line without capping them to the last one and its count | `the time limits of a session > unread stuck lines are capped to the last one with the count of the rest` |
| T-0014-M1 | src/tasks/tasks.ts | bypass the shared start decision when checks change on a pending task | task gaps from the T-0006 review > a check change on a pending task waits for its start time before taking a place |
| T-0014-M2 | src/tasks/tasks.ts | drop the check step when checks change on a queued task | task gaps from the T-0006 review > a check change on an accepted task waiting for a place keeps a check step |
| T-0014-M3 | src/tasks/tasks.ts | move only queued tasks to pending when an earlier task closes | task gaps from the T-0006 review > closing an earlier task makes every task after it pending with that reason |
| T-0014-M4 | src/tasks/tasks.ts | treat any waiver as waiving every closed earlier task | task gaps from the T-0006 review > go on without it is recorded per closed task, so a newly added closed task makes it pending again |
| T-0014-M5 | src/tasks/tasks.ts | force a check step on any queued task whose checks change | task gaps from the T-0006 review > a reply cleared before a check change is still worked on before checking |

| T-0003-M1 | src/agents/worker/local.ts | dropped the text event of each text_delta line | the claude adapter session > starts a session, streams text once, reports tools, usage, cost, context and ends done |
| T-0003-M2 | src/agents/worker/local.ts | emitted the whole text again on text_end after the streamed deltas | the claude adapter session > starts a session, streams text once, reports tools, usage, cost, context and ends done |
| T-0003-M3 | src/agents/worker/local.ts | reported result cost micros as null | the claude adapter session > starts a session, streams text once, reports tools, usage, cost, context and ends done |
| T-0003-M4 | src/agents/claude/index.ts | sent an empty access profile to claude | the claude adapter session > reports tool start and end, with a refused call denied and the run going on |
| T-0003-M5 | src/agents/pi/index.ts | sent an empty access profile to pi | the pi adapter session > a denied bash call is blocked, the model gets the reason and the run ends done |
| T-0003-M6 | src/agents/claude/index.ts | resume dropped the session id | the claude adapter session > resume passes the session id to claude; an unknown one ends failed |
| T-0003-M7 | src/agents/pi/index.ts | resume dropped the session id | the pi adapter session > resume opens the earlier session file and sees the earlier answer in context |
| T-0003-M8 | src/agents/worker/local.ts | sendMessage did not hand the message to the runner | the pi adapter session > a mid-run message steers the agent and reaches the next model call |
| T-0003-M9 | src/agents/worker/local.ts | resolved an allow answer as a deny | the claude adapter session > an askCommands call emits a question and the answer lets the call run once |
| T-0003-M10 | src/agents/pi/worker.ts | the pi tool_call hook allowed every call | the pi adapter session > a denied bash call is blocked, the model gets the reason and the run ends done |
| T-0003-M11 | src/agents/pi/worker.ts | let a mid-run message prompt pi before the initial prompt had started | the pi adapter session > a message sent right after start waits for the initial prompt and does not break the run |
| T-0003-M12 | src/agents/claude/worker.ts | the watcher watched only the parent pid and not the command's pid | spawnWatched > the watcher and leftover group children end with the command even when the parent stays alive |
| T-0003-M13 | src/agents/claude/worker.ts | accepted an invalid access profile as an empty profile | the claude adapter session > an invalid access profile refuses the run before claude starts |
| T-0003-M14 | src/agents/pi/worker.ts | accepted an invalid access profile as an empty profile | the pi adapter session > an invalid access profile refuses the run before pi loads |
| T-0003-M15 | src/agents/claude/index.ts | forgot that a one-time grant had been used after the first session | the claude adapter session > a grant is used once across sessions and the host callback is told |
| T-0003-M16 | src/agents/worker/local.ts | waited for a worker run that ignores abort instead of force-ending it on stop | stop force-ends a run that ignores abort and resolves once with cancelled |
| T-0003-M17 | src/agents/pi/index.ts | left BASH_ENV and ENV in the environment of the in-process pi run | the pi adapter session > the agent's bash shell does not read BASH_ENV or ENV |
| T-0003-M18 | src/agents/worker/local.ts | dropped signInCommand and modelError from the end event | the child process worker session > keeps the sign-in command and usage-limit modelError on a failed end |
| T-0003-M19 | src/agents/worker/local.ts | dropped retry_start and rate_limit lines instead of emitting their events | the child process worker session > turns the child's lines into events, including retry, rate limit, usage and cost |
| T-0003-M20 | src/agents/worker/process-session.ts | started the worker child in the session folder instead of an operad-owned directory | the child process worker session > the session folder's bunfig preload and .env do not run, and only the explicit environment is given |
| T-0003-M21 | src/agents/worker/process-session.ts | killed the worker group with SIGKILL at once instead of SIGTERM and a grace period | the child process worker session > stop sends SIGTERM first so the child can clean up and write its cancelled result |
| T-0003-M22 | src/agents/worker/local.ts | ignored the session id carried by a session line | the child process worker session > a stopped claude child session keeps its session id and usage from the lines before the stop |
| T-0003-M23 | src/agents/claude/worker.ts | wrote no session id on the claude session line | the claude worker writes its session id as soon as claude reports it |
| T-0003-M24 | src/agents/worker/process-session.ts | did not signal the detached descendants when force-stopping the worker | the child process worker session > stop kills a detached descendant of the worker after the grace period |
| T-0003-M25 | src/agents/worker/process-session.ts | the worker sentinel did not watch the host process | the child process worker session > when the host dies the worker watcher kills the worker group |
| T-0003-M26 | src/agents/claude/index.ts | let the clock option switch the adapter back to the in-process run | the child process worker session > the clock option does not switch either adapter to the in-process run |
| T-0003-M27 | src/agents/worker/environment.ts | copied every inherited server environment variable into the worker child | the child process worker session > the session folder's bunfig preload and .env do not run, and only the explicit environment is given |
| T-0003-M28 | src/agents/worker/environment.ts | removed the provider credential suffix rule | the explicit worker environment > keeps pi and vertex provider credentials and other provider keys |
| T-0003-M29 | src/agents/worker/environment.ts | matched environment names case-sensitively | the explicit worker environment > matches the environment names without case on every system |
| T-0003-M30 | src/agents/worker/process-session.ts | did not use the Windows job-object worker path | the Windows worker process path > runs the worker in a job and stops it after the stop line and grace period |
| T-0003-M31 | src/agents/pi/index.ts | dropped the PiAdapter env option from the child process session | the child process worker session > PiAdapter passes its env option and the profile env to the worker child |
| T-0003-M32 | src/agents/worker/environment.ts | ignored environment names interpolated from models.json | the explicit worker environment > keeps environment names interpolated from models.json |
| T-0003-M33 | src/agents/worker/environment.ts | added suffix rules for password, token and secret keys | the explicit worker environment > does not pass unrelated server secrets or custom credential-looking names |
| T-0003-M34 | src/agents/worker/environment.ts | dropped CLOUDFLARE_ACCOUNT_ID from the explicit list | the explicit worker environment > keeps pi and vertex provider credentials and other provider keys |
| T-0003-M35 | src/agents/worker/environment.ts | parsed models.json without stripping its comments and trailing commas | the explicit worker environment > keeps environment names interpolated from commented models.json |
| T-0003-M36 | src/agents/worker/environment.ts | compared override and delete names exactly instead of without case | the explicit worker environment > overrides and deletes compare names without case |
| T-0003-M37 | src/agents/worker/process-session.ts | discarded the launcher fallback warning when no warn callback was given | the Windows worker process path > logs the launcher fallback notice when no warn callback is given |
| T-0003-M38 | src/agents/worker/environment.ts | dropped the VERTEX_REGION_CLAUDE_* allowed prefix family | the explicit worker environment > keeps pi and vertex provider credentials and other provider keys |
