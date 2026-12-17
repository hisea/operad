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

| T-0004-M1 | src/agents/codex/index.ts | started codex with sandbox `danger-full-access` instead of workspace-write | `the codex adapter > runs a prompt over app-server, streams text and tool events, and ends done with usage` |
| T-0004-M2 | src/agents/codex/index.ts | allowed every approval without judging the access profile | `the codex adapter > approvals without a rule are accepted once; denied commands are declined and summarized` |
| T-0004-M3 | src/agents/codex/index.ts | did not answer a secret question empty and asked it | `the codex adapter > a secret question is answered empty and never asked` |
| T-0004-M4 | src/agents/codex/index.ts | mapped a quota failure to unavailable instead of usage_limit | `the codex adapter > a usage limit is a failed end with a usage_limit model error` |
| T-0004-M5 | src/agents/grok/index.ts | dropped the profile's deny rules from grok's run flags | `the grok adapter > every deny reaches grok as its own --deny rule` |
| T-0004-M6 | src/agents/grok/index.ts | accepted a level below full at the start | `the grok adapter > a level below full or a read-only directory is refused before grok starts` |
| T-0004-M7 | src/agents/grok/refusal.ts | stopped allowing the read-only network tools | `the grok adapter > read-only network tools are allowed at full without a person` |
| T-0004-M8 | src/agents/agy/settings.ts | kept the read deny on a readPath entry | `the agy adapter > a read path through a deny keeps the write deny but not the read deny` |
| T-0004-M9 | src/agents/agy/index.ts | accepted a readOnly or lower-level profile at the start | `the agy adapter > a level below full or a read-only directory is refused before agy starts` |
| T-0004-M10 | src/agents/agy/refusal.ts | mapped run_command to a read instead of a command | `the agy adapter > a denied command is refused and a logged denial continues the turn` |
| T-0004-M11 | src/agents/radian/index.ts | passed 32 instead of 1000 as the model-call fuse | `the radian adapter > starts radian acp with core tools and the model-call fuse, then reads the answer` |
| T-0004-M12 | src/agents/radian/index.ts | registered no message handler when radian advertised steer | `the radian adapter > a message during a run is steered and counted as taken` |
| T-0004-M13 | src/agents/radian/refusal.ts | allowed an unknown radian tool instead of refusing it | `the radian adapter > an unknown tool, with or without a path, is refused and not judged as a read` |
| T-0004-M14 | src/agents/radian/index.ts | did not recognise the too-old `--tools` error | `the radian adapter > a radian too old for --tools core ends failed naming the floor` |
| T-0004-M15 | src/agents/codex/index.ts | killed the process without sending turn/interrupt on cancel | `the codex adapter > cancel sends turn/interrupt and ends cancelled` |
| T-0004-M16 | src/agents/acp/acp.ts | sent no session/cancel request on cancel | `the radian adapter > cancel sends session/cancel and ends cancelled` |
| T-0004-M17 | src/agents/grok/settings.ts | produced no Bash deny patterns for denied commands | `the grok adapter > every deny reaches grok as its own --deny rule` |
| T-0004-M18 | src/agents/codex/index.ts | accepted a readOnly or lower-level profile at the start | `the codex adapter > a lower level or a read-only directory is refused before the server starts` |
| T-0004-M19 | src/agents/radian/index.ts | ignored the typed or multi-choice answer mapping in radian's own question | `the radian adapter > a radian text question takes the person's own words` |
| T-0004-M20 | src/agents/codex/events.ts | emitted reasoning deltas as text instead of a thinking event | `the codex adapter > runs a prompt over app-server, streams text and tool events, and ends done with usage` |
| T-0004-M21 | src/agents/acp/session.ts | dropped the thinking event for ACP thought chunks | `the process runtime > ACP thought chunks emit a thinking event` |
| T-0004-M22 | src/agents/runtime/session.ts | reported an early message as taken without waiting for a handler | `the codex adapter > a message before a turn that never starts is reported not taken` |
| T-0004-M23 | src/agents/runtime/process.ts | sent the agent's stderr into its stdout pipe instead of the stderr file | `the process runtime > stdout and stderr are decoded independently across split multibyte characters` |
| T-0004-M24 | src/agents/runtime/process.ts | killed the group with SIGKILL instead of sending SIGTERM first on terminate | `the process runtime > terminate sends SIGTERM and lets the program flush before it ends` |
| T-0004-M25 | src/agents/grok/index.ts | let a lowered live level take the graceful cancel path instead of killing immediately | `the grok adapter > a run stops as failed when the live level is lowered below full` |
| T-0004-M26 | src/agents/runtime/mcp.ts | returned no MCP servers for a request that named them | `the codex adapter > MCP servers and operad's tools reach codex as mcp_servers config` |
| T-0004-M27 | src/agents/runtime/mcp.ts | allowed a server named operad in the map form | `the codex adapter > a server named operad is refused in map and list form` |
| T-0004-M28 | src/agents/radian/index.ts | matched option labels by substring again | `the radian adapter > a radian text question sends exact option labels and free text without substring matching` |
| T-0004-M29 | src/agents/acp/acp.ts | dropped the later selected optionIds from a multi-choice answer | `the radian adapter > a multi-choice answer sends every chosen option and an accompanying free-text answer` |
| T-0004-M30 | src/agents/radian/index.ts | treated every radian question as taking free text | `the radian adapter > free text is refused with a reason when radian does not take one, and the question stays open` |
| T-0004-M31 | src/agents/codex/index.ts | read only the start profile instead of the live level at start | `the codex adapter > a lower live level at start is refused before the server starts` |
| T-0004-M32 | src/agents/codex/index.ts | ended a lowered live-level run as cancelled instead of with the lowered message | `the codex adapter > the live level dropping below full stops the run at once with a lowered message` |
| T-0004-M33 | src/agents/radian/index.ts | left radian's MCP config directory after the run ended | `the radian adapter > named MCP servers are written to a config that is removed when the run ends` |
| T-0004-M34 | src/agents/radian/index.ts | dropped a free-text answer instead of sending it | `the radian adapter > a radian text question sends exact option labels and free text without substring matching` |
| T-0004-M35 | src/agents/runtime/mcp.ts | allowed a server named operad in the list form | `the radian adapter > a server named operad is refused in map and list form` |
| T-0004-M36 | src/agents/radian/index.ts | accepted more than one chosen option for radian's question | `the radian adapter > multiple choices or an option with a note are refused with a reason, and one option works` |
| T-0004-M37 | src/agents/radian/index.ts | picked the first option for free text radian cannot take | `the radian adapter > free text is refused with a reason and the question stays open` |
| T-0004-M38 | src/agents/grok/index.ts | used only the start profile instead of the live level at start | `the grok adapter > a lower live level at start is refused before grok starts` |
| T-0004-M39 | src/agents/radian/index.ts | ignored a note beside a chosen option instead of refusing it | `the radian adapter > multiple choices or an option with a note are refused with a reason, and one option works` |
| T-0007-M1 | src/tasks/project-settings.ts | accepted a default queue that is not one of the project's queues | `a project's queue settings > reads the default queue, each queue's agents in order and places, with aliases and errors` |
| T-0007-M2 | src/tasks/tasks.ts | used `"default"` instead of the project's default queue when a task names no queue | `a project's queue settings > a task without a queue uses the project's default queue, and an unknown queue is refused` |
| T-0007-M3 | src/tasks/tasks.ts | `moveToFront` saved the task without moving it to the front of its queue | `queue places, order and agents > a queue gives places in its task order, move to front puts a task first, and pending holds no place` |
| T-0007-M4 | src/tasks/tasks.ts | a check-passed task waiting for acceptance kept its agent place | `queue places, order and agents > a queue tries its agents in order and skips a full agent; pending gives the agent place back` |
| T-0007-M5 | src/tasks/tasks.ts | counted a pending task as holding a queue place | `queue places, order and agents > a queue gives places in its task order, move to front puts a task first, and pending holds no place` |
| T-0007-M6 | src/tasks/tasks.ts | tried a queue's agents in reverse order | `queue places, order and agents > a queue tries its agents in order and skips a full agent; pending gives the agent place back` |
| T-0007-M7 | src/tasks/tasks.ts | did not block a start when every agent of the queue was full | `queue places, order and agents > a queue tries its agents in order and skips a full agent; pending gives the agent place back` |
| T-0007-M8 | src/tasks/tasks.ts | fired a repeating task before a person confirmed it | `a repeating task opens a new task at each of its times > does not run until a person confirms it once, then opens and starts a run from the same rules` |
| T-0007-M9 | src/tasks/tasks.ts | opened a repeat run at a time when the previous run had not ended instead of skipping it | `a repeating task opens a new task at each of its times > skips a time in one line while the previous run has not ended, and opens the next once it ended` |
| T-0007-M10 | src/tasks/tasks.ts | did not advance a repeating task past the time whose run it opened | `a repeating task opens a new task at each of its times > does not run until a person confirms it once, then opens and starts a run from the same rules` |
| T-0007-M11 | src/tasks/tasks.ts | opened a repeat run without copying the repeating task's checks | `a repeating task opens a new task at each of its times > does not run until a person confirms it once, then opens and starts a run from the same rules` |
| T-0007-M12 | src/tasks/tasks.ts | used wall time instead of the injected clock when deciding a start time | `queue places, order and agents > starts when dependencies are done, the start time came, and a place and agent are free` |
| T-0007-M13 | src/tasks/tasks.ts | allowed a repeating template to be started directly without confirmation | `rework findings for queues and starting > a repeating template cannot be started directly, confirmed or not` |
| T-0007-M14 | src/tasks/tasks.ts | did not re-take agent places for tasks already working when a tasks service opened | `rework findings for queues and starting > a new tasks service re-takes the agent places of tasks already working` |
| T-0007-M15 | src/tasks/tasks.ts | did not save the start decision's reason for blocked queued tasks | `rework findings for queues and starting > tick and startNext save why each blocked queued task cannot start, including tasks behind the first` |
| T-0007-M16 | src/tasks/tasks.ts | let a repeat open failure throw instead of recording a one-line note and continuing | `rework findings for queues and starting > a repeating task whose queue was removed does not stop other queues from starting` |
| T-0007-M17 | src/tasks/tasks.ts | let a task start with no queue settings, with no places limit and no agent | `rework findings for queues and starting > a task whose queue is no longer configured or has no settings cannot start` |
| T-0007-M18 | src/tasks/tasks.ts | opened a repeat run with only the first message instead of the repeating task's instructions | `rework findings for queues and starting > a repeat run keeps replies made on the repeating task and leaves out skip notes` |
| T-0007-M19 | src/tasks/tasks.ts | opened a repeat run without the repeating task's waiver | `rework findings for queues and starting > a repeat run carries the waiver of its repeating task after an earlier task was closed` |
| T-0007-M20 | src/agents/limits.ts | made a session wait instead of using the place its task holder already holds | `rework findings for queues and starting > a started task's agent place is handed to its AgentSessions session without waiting` |
| T-0007-M21 | src/tasks/project-settings.ts | read a root project.json as operad project settings | `rework findings for queues and starting > project settings do not read an unrelated root project.json` |
| T-0007-M22 | src/agents/limits.ts | let a session with the same holder label borrow an existing place | `rework 3: owned places, template reasons and defaults > the same holder label does not borrow a session place, so the agent limit is kept` |
| T-0007-M23 | src/agents/limits.ts | allowed one place object to be claimed by a second session | `rework 3: owned places, template reasons and defaults > a place object handed to a session cannot be used by a second start` |
| T-0007-M24 | src/tasks/tasks.ts | did not ask a task's session to stop when the task left working | `rework 3: owned places, template reasons and defaults > closing a working task stops its session but keeps its place until the session ends` |
| T-0007-M25 | src/tasks/tasks.ts | released a task's place on close even though its session still owned it | `rework 3: owned places, template reasons and defaults > closing a working task stops its session but keeps its place until the session ends` |
| T-0007-M26 | src/tasks/tasks.ts | did not stop a working task's session on a rule change | `rework 3: owned places, template reasons and defaults > reply and rule change on a working task ask its session to stop and keep the place until end` |
| T-0007-M27 | src/tasks/tasks.ts | did not stop a working task's session on a reply | `rework 3: owned places, template reasons and defaults > reply and rule change on a working task ask its session to stop and keep the place until end` |
| T-0007-M28 | src/tasks/tasks.ts | restored already-working task places with the normal limit instead of above a lowered limit | `rework 3: owned places, template reasons and defaults > on restart, working tasks over a lowered limit keep their places until they end` |
| T-0007-M29 | src/tasks/tasks.ts | did not recompute a repeating template's reason on tick | `rework 3: owned places, template reasons and defaults > a repeating template's reason is recomputed on tick and confirm, and skip notes are counted per tick` |
| T-0007-M30 | src/tasks/tasks.ts | wrote one skipped time in a skip note instead of the count of skipped times | `rework 3: owned places, template reasons and defaults > a repeating template's reason is recomputed on tick and confirm, and skip notes are counted per tick` |
| T-0007-M31 | src/tasks/tasks.ts | let open() accept the internal seriesId and waived fields | `rework 3: owned places, template reasons and defaults > open() does not accept internal seriesId or waived fields` |
| T-0007-M32 | src/tasks/tasks.ts | gave a project without a settings file no default queue | `rework 3: owned places, template reasons and defaults > a project without a settings file has a default queue using the home's default agents` |
| T-0007-M33 | src/tasks/project.schema.json | added an alias queue setting to the project settings schema | `rework 3: owned places, template reasons and defaults > there is one project settings schema and it names only canonical fields` |

| T-0007-M34 | src/agents/limits.ts | dropped a stop request made before the session was bound to its place | `rework 4 findings > a stop asked while the session is still being created stops it once it starts` |
| T-0007-M35 | src/tasks/tasks.ts | stopped a working task's session on every rule change, even when the work was unaffected | `rework 4 findings > a rule change that leaves the work unaffected keeps the working session` |
| T-0007-M36 | src/tasks/tasks.ts | recognized repeat notes by text prefix, dropping instructions that start with skipped | `rework 4 findings > an instruction starting with skipped is kept while repeat notes are left out` |
| T-0007-M37 | src/agents/limits.ts | remembered a stop request on a place no session had claimed yet | `rework 5 findings > a stop before any session claimed the place does not stop the next session` |

| T-0008-M1 | src/projects/settings.ts | skipped the absolute-path check on worktreeRoot | project settings > refuses invalid fields with their names |
| T-0008-M2 | src/projects/projects.ts | let a project task open with no check | project settings > a project task that changes code needs at least one check |
| T-0008-M3 | src/tasks/tasks.ts | dropped the answer when prepare found nothing to do | project prepare > a prepare command may answer that there is nothing to do and the task ends without work |
| T-0008-M4 | src/projects/commands.ts | did not recognize prepare exit code 10 as nothing to do | project prepare > a prepare command may answer that there is nothing to do and the task ends without work |
| T-0008-M5 | src/tasks/tasks.ts | left a task working instead of pending after a failed prepare | project prepare > a failing prepare leaves the task pending with the reason |
| T-0008-M6 | src/projects/commands.ts | treated a failed test that passed alone as still failed | project checks > a failed test that passes alone makes the check pass and is recorded as flaky |
| T-0008-M7 | src/projects/commands.ts | treated a failed test that failed alone as passed | project checks > a failed test that fails again alone fails the check |
| T-0008-M8 | src/projects/log.ts | returned before cutting a log over the head and tail limit | check log capping > keeps the first 2 MB and last 8 MB with a line saying how much was cut |
| T-0008-M9 | src/projects/worktree.ts | skipped merging the latest main into a reused worktree | project worktrees > creates a worktree from main, reuses it and merges main into it |
| T-0008-M10 | src/projects/worktree.ts | reported a merge conflict as a failed worktree instead of conflict | project worktrees > creates a worktree from main, reuses it and merges main into it |
| T-0008-M11 | src/projects/merge.ts | merged main even when the check of the merged branch failed | project merge > a failing merged-branch check leaves main alone and sends the task back to work |
| T-0008-M12 | src/projects/merge.ts | merged the current branch head instead of the commit whose checks passed | project merge > a merge writes main only after the task check passed, and a conflict sends the task back to work |
| T-0008-M13 | src/projects/merge.ts | dropped the conflicting files from the conflict message | project merge > a merge writes main only after the task check passed, and a conflict sends the task back to work |
| T-0008-M14 | src/projects/merge.ts | did not collect the waiting merge requests into one batch | project merge > a batch check passing once merges the tasks together |
| T-0008-M15 | src/projects/merge.ts | did not check each task alone after a batch check failed | project merge > a batch check failure checks each task alone and only a task that fails alone goes back to work |
| T-0008-M16 | src/projects/projects.ts | ran task checks in the live worktree instead of a fresh gate checkout of the branch commit | projects rework fixes > checks run on the branch commit in a fresh gate, not on uncommitted worktree files |
| T-0008-M17 | src/projects/merge.ts | merged a task whose branch has no committed change instead of sending it back to work | projects rework fixes > a task with no committed change is sent back to work instead of merged as already up to date |
| T-0008-M18 | src/projects/merge.ts | checked the merged result with mergedCheck commands only, not the task's own checks | projects rework fixes > the task's own checks run on the merged result too |
| T-0008-M19 | src/projects/merge.ts | let an exception while building a batch leave the taken tasks unsettled | projects rework fixes > an exception while building a batch rejects every task instead of hanging |
| T-0008-M20 | src/projects/log.ts | let a log file name run past the filesystem limit | check log capping > a very long log name is shortened so its file can be created |
| T-0008-M21 | src/projects/commands.ts | read a failed prepare command for a nothing-to-do marker | projects rework fixes > a failed prepare is not read for a nothing-to-do marker |
| T-0008-M22 | src/projects/commands.ts | treated an exit-0 prepare whose last line says no new mail as nothing to do | projects rework fixes > an ordinary exit-0 prepare whose last line says nothing to do does not end the task |
| T-0008-M23 | src/projects/projects.ts | let prepare nothing-to-do throw after earlier work, leaving the task stuck in prepare | projects rework fixes > prepare nothing to do after earlier work continues to work instead of leaving the task stuck |
| T-0008-M24 | src/projects/projects.ts | made a prepare conflict mark the task pending instead of sending it to work with the conflict message | projects rework fixes > a merge conflict during prepare sends the task to work with the conflict message |
| T-0008-M25 | src/projects/commands.ts | reported a cancellation between check commands as a passing check from the last command | projects rework fixes > cancelling between check commands is not a passing check and records no pass |
| T-0008-M26 | src/projects/commands.ts | took log offsets from the capped file size instead of the logical written stream | projects rework fixes > output offsets stay correct after the log was capped |
| T-0008-M27 | src/projects/log.ts | rewrote the whole capped log after every logger write | check log capping > a capped streaming log is not rewritten on every write |
| T-0008-M28 | src/projects/merge.ts | returned infrastructure errors as conflicts instead of rejecting the merge | projects rework fixes > a single infrastructure error rejects runMerge without sending the task back to work |
| T-0008-M29 | src/projects/merge.ts | sent a task whose checked commit is already in main back with no committed changes instead of finishing it as merged | projects rework fixes > a task whose checked commit is already in main finishes as merged |
| T-0008-M30 | src/projects/merge.ts | skipped refusing uncommitted changes in the task worktree when its tree matched main | projects rework fixes > uncommitted changes in the task worktree are refused when its tree matches main |
| T-0008-M31 | src/projects/merge.ts | merged a clean commit whose tree equals main instead of refusing no committed changes | projects rework fixes > a clean commit whose tree equals main has no changes to merge |
| T-0008-M32 | src/projects/worktree.ts | made an empty --no-ff merge commit instead of fast-forwarding a branch with no own commits to main | projects rework fixes > preparing a task with no own commits after main moved fast-forwards instead of adding a merge commit |
| T-0008-M33 | src/projects/worktree.ts | put gates beside task worktrees instead of under the .gates folder | projects rework fixes > task check gates live under .gates, run every prepare command, and are removed after pass or fail |
| T-0008-M34 | src/projects/merge.ts | left every gate worktree behind instead of removing it when the check ended | projects rework fixes > task check gates live under .gates, run every prepare command, and are removed after pass or fail |
| T-0008-M35 | src/projects/merge.ts | reported a merge-gate prepare failure as a failed check sent back to work instead of an infrastructure rejection | projects rework fixes > a prepare failure in the merge gate rejects the batch and leaves the tasks queued for merge |
| T-0008-M36 | src/projects/projects.ts | let a task check gate stop prepare commands at a nothing-to-do answer | projects rework fixes > task check gates live under .gates, run every prepare command, and are removed after pass or fail |
| T-0008-M37 | src/projects/merge.ts | let the merge gate stop prepare commands at a nothing-to-do answer | projects rework fixes > task check gates live under .gates, run every prepare command, and are removed after pass or fail |
| T-0008-M38 | src/projects/projects.ts | read a nothing-to-do answer from every prepare round instead of only the first prepare with no earlier work | projects rework fixes > nothing to do is not read from a second prepare of a task with no work |
| T-0008-M39 | src/tasks/tasks.ts | did not send a task back to prepare after a prepare conflict | rework 4 regressions > after a prepare conflict the next round runs prepare first |
| T-0008-M40 | src/projects/projects.ts | bypassed the module's git helper with Bun.spawnSync | projects git helper > every git run goes through the module's git helper |
| T-0008-M41 | src/projects/merge.ts | treated a branch with no commit of its own as already in main and finished it as merged | projects rework fixes > a branch with no commit of its own has no committed changes to merge |
| T-0008-M42 | src/projects/projects.ts | used the same gate path for a superseded and a newer check run | projects rework fixes > a superseded check run does not remove the newer run's gate |
| T-0008-M43 | src/projects/projects.ts | never recorded empty work with the same tree as a task that changed nothing | projects rework fixes > fast-forwarding to a newer main with no own commit changes nothing, not merged |
| T-0008-M44 | src/projects/merge.ts | did not finish a task whose every recorded work commit already reached main | projects rework fixes > commits merged by hand then a retry finish as merged |
| T-0008-M45 | src/projects/projects.ts | removed the whole task gate folder recursively instead of only its run folders | projects rework fixes > clearCheckGates removes only its run folders and never the parent recursively |
| T-0008-M46 | src/projects/projects.ts | ignored the tree comparison when deciding whether passing checks found no work | projects rework fixes > main moving without a branch commit is not labelled as no work when the tree differs |
| T-0008-M47 | src/projects/worktree.ts | kept the default origin remote when the project had no remote and no origin existed | projects rework fixes > a project without a remote setting and no origin works on local main |
| T-0009-M1 | src/chats/chats.ts | ignored the stored session id and started a new session for every message | chats and their messages > a chat stores messages as facts and starts then resumes the agent's session |
| T-0009-M2 | src/chats/chats.ts | stored an empty text for the agent's reply | chats and their messages > a chat stores messages as facts and starts then resumes the agent's session |
| T-0009-M3 | src/chats/chats.ts | sent an empty mid-run message instead of the new message's text | chats and their messages > messages arriving during a reply go to an agent that takes them mid-run |
| T-0009-M4 | src/chats/chats.ts | marked a message taken even when the agent refused it mid-run | chats and their messages > a message arriving during a reply waits for the next round when the agent takes no mid-run messages |
| T-0009-M5 | src/chats/chats.ts | ignored the session id carried by the last agent reply after the chat object lost it | chats and their messages > after a restart a recorded reply is not given twice |
| T-0009-M6 | src/chats/persistence.ts | cleared the text of a message event in the live stream | the chat's live stream > yields new messages and can replay from a sequence |
| T-0009-M7 | src/chats/chats.ts | ended a question under a different id, leaving it pending | a question asked in the middle > waits for the person's answer and is shown as pending |
| T-0009-M8 | src/chats/chats.ts | reported an answer without passing it to the agent session | a question asked in the middle > waits for the person's answer and is shown as pending |
| T-0009-M9 | src/chats/chats.ts | recorded an agent-closed question as answered | a question asked in the middle > waits for the person's answer and is shown as pending |
| T-0009-M10 | src/chats/attachments.ts | stored empty bytes for an attachment file | attachments > are stored with the message and named in the prompt |
| T-0009-M11 | src/chats/persistence.ts | omitted a message's attachments from its stored fact | attachments > are stored with the message and named in the prompt |
| T-0009-M12 | src/chats/chats.ts | left attachments out of the agent's prompt | attachments > are stored with the message and named in the prompt |
| T-0009-M13 | src/chats/chats.ts | stopped the drain after one round and reused the finishing drain for a queued send | review regressions > a failed round still lets a message queued during it start its own round |
| T-0009-M14 | src/chats/chats.ts | treated an unfinished agent round as a normal reply | review regressions > a failed round without text records a failed reply for the stream and sender and keeps its session |
| T-0009-M15 | src/chats/chats.ts | wrote the reply without waiting for an in-flight mid-run message acceptance | review regressions > a mid-run message accepted after the session ends is not delivered again |
| T-0009-M16 | src/chats/chats.ts | returned the running drain promise to a follow-up sent while the drain was finishing | review regressions > a follow-up sent from a watch listener on the reply is still answered |
| T-0009-M17 | src/chats/chats.ts | closed a question from the agent's question-end event while its answer was in flight | review regressions > a person's answer is stored as answered even when the agent closes the question first |
| T-0009-M18 | src/chats/chats.ts | returned a chat's open questions without closing stale ones after a restart | review regressions > a question left open by a crash is closed on restart |
| T-0009-M19 | src/chats/chats.ts | rejected every waiter of the chat when a round threw instead of only the round's own messages | review regressions > a round that throws rejects only its own senders and the queued message gets its own round |
| T-0009-M20 | src/chats/chats.ts | let a second concurrent answer replace the first question claim | review regressions > a second concurrent answer is refused without touching the first claim |
| T-0009-M21 | src/chats/chats.ts | closed a claimed question when its session ended before the answer resolved | review regressions > a question has one answered end when the session ends while the answer is in flight |
| T-0009-M22 | src/chats/chats.ts | skipped question recovery when the chats module started | review regressions > reads never append facts and crash recovery closes open questions once when the module starts |
| T-0009-M23 | src/chats/chats.ts | closed open questions on a read instead of only at recovery | review regressions > reads never append facts and crash recovery closes open questions once when the module starts |
| T-0009-M24 | src/chats/chats.ts | threw before the round's catch for a missing adapter and swallowed the drain failure | review regressions > a round that fails before its try block still rejects its senders |
| T-0009-M25 | src/chats/chats.ts | released a claimed question on a rejected answer after the session ended without closing it | review regressions > a claimed question is closed when the adapter rejects after the session ends |
| T-0009-M26 | src/chats/chats.ts | propagated a rejected mid-run delivery, failing its sender while leaving the message unanswered for a later round | review regressions > a rejected mid-run delivery leaves the message for the next round without failing its sender |
| T-0009-M27 | src/chats/chats.ts | awaited the chat session update before assigning the recorded reply, so its failure appended a second failed reply | review regressions > a session update failure does not record a second failed reply |
| T-0009-M28 | src/chats/chats.ts | skipped the asynchronous crash recovery pass at module start, relying only on the store watch replay | review regressions > crash recovery closes an open question when the module starts inside a store watch listener |
| T-0009-M29 | src/chats/chats.ts | left a message sent while the session was starting for the next round | review regressions > a message sent while the session is starting is delivered once the session opens |
| T-0016-M1 | src/connection/server.ts | answered a request that had a token which is not valid | tokens > a request without a valid token gets 401 |
| T-0016-M2 | src/connection/tokens.ts | stored the token beside its hash | tokens > only a hash is stored, one token per session, and nothing logs it |
| T-0016-M3 | src/connection/tools.ts | ignored the projects a token is limited to | tokens > a token reaches only its own projects |
| T-0016-M4 | src/connection/tools.ts | let a task come after a task of another project | tokens > a token reaches only its own projects |
| T-0016-M5 | src/connection/tools.ts | recorded a fixed opener instead of the token's session | tools > opening says what happened: working, or queued with why |
| T-0016-M6 | src/connection/tools.ts | returned the open receipt without starting what could start | tools > opening says what happened: working, or queued with why |
| T-0016-M7 | src/connection/tools.ts | let a session make its task done by itself against the settings | tools > a session cannot make its own task done by itself or accept it unasked |
| T-0016-M8 | src/connection/tools.ts | every reply said it waits for the next round | what a reply returns > the running session takes it, and goes on |
| T-0016-M9 | src/connection/tools.ts | left out which task a follow-up follows | what a reply returns > a reply to a done task names the new task that follows it |
| T-0016-M10 | src/connection/tools.ts | let any session accept as the opener | tools > an authorised opener accepts its own task, and nobody else's session does |
| T-0016-M11 | src/connection/tools.ts | let any session move a task to the front | tools > an authorised opener accepts its own task, and nobody else's session does |
| T-0016-M12 | src/connection/tools.ts | listed every pending acceptance as waiting for the opener | tools > a session cannot make its own task done by itself or accept it unasked |
| T-0016-M13 | src/connection/tools.ts | started a task with `prepare: false` in a project with prepare commands | starting and delivering > a project with prepare commands starts at prepare |
| T-0016-M14 | src/chats/chats.ts | did not count a delivered message as answered by the running reply | what a reply returns > the running session takes it, and goes on |
| T-0016-M15 | src/chats/chats.ts | counted a message the session refused as delivered | starting and delivering > a message nobody takes is not stored and starts no session |
| T-0016-M16 | src/tasks/tasks.ts | treated a delivered reply as an undelivered one | starting and delivering > a delivered reply leaves a task at work, and another sends it back to prepare |
| T-0016-M17 | src/tasks/tasks.ts | `startQueued` ignored the owner it was given | starting and delivering > opening in one project starts nothing in another |
| T-0016-M18 | src/tasks/tasks.ts | `recheck` left a pending task pending | tools > checks are run again for a task that failed them |
| T-0016-M19 | src/connection/events.ts | sent a silent report | events > a silent report notifies nobody and stays in the task; another report does |
| T-0016-M20 | src/connection/events.ts | left the task's last message out of the event | events > pending, done and closed reach the opener with the task's last message |
| T-0016-M21 | src/connection/events.ts | told the pending state again with every later report | starting and delivering > a report on a pending task does not tell pending again |
| T-0016-M22 | src/connection/events.ts | recorded nothing as told | events > what happened while away is told once on connect, to the opener only |
| T-0016-M23 | src/connection/events.ts | told a session about tasks others opened | events > what happened while away is told once on connect, to the opener only |
| T-0016-M24 | src/connection/events.ts | kept the last key while a task was not pending, done or closed | events > a task that leaves pending and comes back is told again |
| T-0016-M25 | src/connection/events.ts | sent nothing that happened before the stream opened | events > what happened while away is told once on connect, to the opener only |
| T-0016-M26 | src/connection/events.ts | left the stream of a revoked token open | events > revoking the token ends its stream before anything more is sent |
| T-0016-M27 | src/connection/bridge.ts | never opened the event stream | the stdio bridge > forwards requests and writes the server's channel messages |
| T-0016-M28 | src/connection/bridge.ts | did not open the event stream again after it ended | the stdio bridge > opens the event stream again when it ends |
| T-0016-M29 | src/connection/bridge.ts | did not answer a request the server refused | the stdio bridge > answers each request with an error when the token is refused |
| T-0016-M30 | src/cli/mcp.ts | ignored the token file | the stdio bridge > reads the token from the environment or a file, never an argument |
| T-0016-M31 | src/projects/review.ts | accepted a task whose latest review read an older commit | MCP over a git project > a task reads back its check log and diff, and a stale review blocks accepting |
| T-0016-M32 | src/projects/review.ts | counted a closed review | MCP over a git project > a task reads back its check log and diff, and a stale review blocks accepting |
| T-0016-M33 | src/projects/projects.ts | left a review waiting to be accepted | MCP over a git project > a task reads back its check log and diff, and a stale review blocks accepting |
| T-0016-M34 | src/projects/projects.ts | ignored the project setting that lets an opener accept | tools > an authorised opener accepts its own task, and nobody else's session does |
| T-0016-M35 | src/projects/work.ts | summarised the diff of the commit against itself | MCP over a git project > a task reads back its check log and diff, and a stale review blocks accepting |
| T-0016-M36 | src/projects/work.ts | left out the check log's tail | MCP over a git project > a task reads back its check log and diff, and a stale review blocks accepting |
| T-0016-M37 | src/projects/projects.ts | refused a task with no checks unless it had already reported that it changed nothing | MCP over a git project > a review that changed no file is done without saying so, even after main moved |
| T-0016-M38 | src/projects/projects.ts | compared the review's branch with main's tip instead of where it left main | MCP over a git project > a review that changed no file is done without saying so, even after main moved |
| T-0016-M39 | src/projects/projects.ts | ignored uncommitted files when deciding that a task with no checks changed nothing | MCP over a git project > a review that changed a file still fails its check |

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
| T-0020-M1 | src/agents/worker/environment.ts | dropped CLAUDE_CODE_SKIP_BEDROCK_AUTH from the explicit list | the explicit worker environment > keeps the cloud sign-in choices claude reads |
| T-0020-M2 | test/preload.ts | kept the provider names in the test environment | a test run and its children start without the machine's provider keys |
| T-0020-M3 | src/agents/worker/local.ts | dropped the thinking lines, as before the fix | thinking lines become thinking events, each block's text once |
| T-0020-M4 | src/agents/claude/index.ts | left the request's MCP servers out of the worker input | the MCP servers of a request > reach claude from a named list |
| T-0020-M5 | src/agents/claude/index.ts | started the session without servers when the request named one operad | the MCP servers of a request > are refused when one is named operad, and claude is not started |
| T-0020-M6 | src/agents/pi/index.ts | ignored the request's MCP servers, as before the fix | the MCP servers of a request to pi > are refused with the reason, before the model is asked |
| T-0020-M7 | src/agents/worker/environment.ts | left the names in a server's envVars out of the child's environment, as before the fix | the child process worker session > ClaudeAdapter gives the worker child the variables a server names in envVars |
| T-0015-M1 | src/projects/projects.ts | let a task with no checks be done without acceptance | project settings > a project with no checks opens code tasks that wait to be accepted |
| T-0015-M2 | src/projects/merge.ts | merged an accepted-past-its-checks task like any other | a started task > waits for a person after the repeat limit, who alone can go past the check |
| T-0015-M3 | src/tasks/tasks.ts | let an opener go on to the failed-check path | a task whose checks failed > no agent accepts it, an authorised opener included |
| T-0015-M4 | src/tasks/tasks.ts | accepted a failed check without the confirmation | a task whose checks failed > a person goes past it only by confirming |
| T-0015-M5 | src/tasks/tasks.ts | did not mark a reply the session took | a started task > gives a reply to the running session, which goes on |
| T-0015-M6 | src/tasks/tasks.ts | did not record which revision failed its checks | a task whose checks failed > a person goes past it only by confirming |
| T-0015-M7 | src/tasks/runner.ts | gave a review the writing access profile | a review > reads the reviewed task's worktree read-only, and a stale one blocks accepting |
| T-0015-M8 | src/tasks/runner.ts | started a review in a folder of its own | a review > reads the reviewed task's worktree read-only, and a stale one blocks accepting |
| T-0015-M9 | src/tasks/runner.ts | did not record the commit a review read | a review > reads the reviewed task's worktree read-only, and a stale one blocks accepting |
| T-0015-M10 | src/tasks/runner.ts | did not send a failed check to the resumed session | a started task > gets a failed check back in the same session and passes on the second round |
| T-0015-M11 | src/tasks/runner.ts | did not pick up working tasks after a restart | after the server is killed > a first round starts again with what was recorded |
| T-0015-M12 | src/tasks/runner.ts | did not start again when a resume failed | after the server is killed > a session that cannot be resumed is started again from the record |
| T-0015-M13 | src/tasks/runner.ts | dropped the line that a merge skipped the checks | a started task > waits for a person after the repeat limit, who alone can go past the check |
| T-0015-M14 | src/tasks/runner.ts | did not stop an out of date reply | a started task > stops a later round too for a reply the session does not take |
| T-0015-M15 | src/tasks/runner.ts | opened a tasks module and agent limit for each project | a started task > shares one agent limit with the tasks of every project |
| T-0015-M16 | src/tasks/runner.ts | did not hand a failed agent to a person | a started task > waits for a person when its agent fails |
| T-0015-M17 | src/chats/chats.ts | waited for a session with a round queued for an agent | a task's chat > a message for a round that waits for a free agent is not waited with |
| T-0015-M18 | src/chats/chats.ts | resumed the session for a message that asks for a new one | a task's chat > a note is never answered, and a new session is not resumed |
| T-0015-M19 | src/chats/persistence.ts | let an agent answer a note | a task's chat > a note is never answered, and a new session is not resumed |
| T-0015-M20 | src/chats/chats.ts | took a second agent place for a task that holds one | a started task > shares one agent limit with the tasks of every project |
| T-0015-M21 | src/projects/projects.ts | let a review that changed files pass | MCP over a git project > a review that changed a file still fails its check |
| T-0015-M22 | src/tasks/runner.ts | made a first worktree from the main that was not fetched | a started task > starts from the remote's latest main in a project with no prepare step |
| T-0015-M23 | src/tasks/runner.ts | recorded the worktree head as the read commit on every pass, as before the fix | the commit a review read > is the one it started on, not one made while it ran |
| T-0015-M24 | src/tasks/tasks.ts | did not mark a reply as unworked, so the older work could be accepted, as before the fix | a reply no round has worked on > keeps the old work from being accepted or checked again |
| T-0015-M25 | src/tasks/tasks.ts | ran the checks of the older work again after a reply | a reply no round has worked on > keeps the old work from being accepted or checked again |
| T-0015-M26 | src/tasks/tasks.ts | checked the older work again when its rules changed after a reply | a reply no round has worked on > keeps the old work from being accepted or checked again |
| T-0015-M27 | src/chats/chats.ts | made the drain only after an await in run(), as before the fix | a task's chat > a stop right after run keeps the session from starting |
| T-0015-M28 | src/tasks/runner.ts | did not schedule when an agent place was given back, as before the fix | a started task > starts a waiting task when the agent place frees after the last task change |
| T-0017-M1 | src/cli/serve.ts | took a different lock file for each start, so two serves ran on one home | startServe > one serve for each home: a second is refused, and a stopped one gives the home back |
| T-0017-M2 | src/cli/serve.ts | did not undo the start steps when the start failed, so the lock stayed held | startServe > a broken settings file stops the start and leaves the home free |
| T-0017-M3 | src/cli/serve.ts | did not remove the run file on stop | startServe > one serve for each home: a second is refused, and a stopped one gives the home back |
| T-0017-M4 | src/cli/service.ts | wrote KeepAlive false in the LaunchAgent | service files > the LaunchAgent text |
| T-0017-M5 | src/cli/service.ts | wrote Restart=on-failure in the systemd unit | service files > the systemd unit text, quoting a path with a space |
| T-0017-M6 | src/cli/service.ts | stopped the macOS service with a kill signal that KeepAlive undoes, not an unload | install and uninstall against a service manager > stop and restart go through the manager; on macOS a stop unloads so KeepAlive does not restart |
| T-0017-M7 | src/cli/service.ts | made the Windows task start at boot, not at logon | service files > the Windows task starts at logon and again when it is not running |
| T-0017-M8 | src/cli/service.ts | did not enable the Linux unit at install | install and uninstall against a service manager > Linux writes the unit, enables it and starts it |
| T-0017-M9 | src/cli/home.ts | made the default home the old system's `~/.operad` | home and port > the home defaults to ~/.operad-next and OPERAD_HOME overrides it; the port defaults to 8766 |
| T-0017-M10 | src/cli/doctor.ts | did not read the run file, so a port held by this serve showed as held by another program | doctor > the port is free, held by this serve, or held by another program |
| T-0017-M11 | src/cli/main.ts | printed the token to stderr, not stdout | operad serve > a task opened over MCP with the fake agent reaches done; serve stops and starts again |
| T-0017-M12 | src/cli/main.ts | did not stop on SIGTERM | operad serve > a task opened over MCP with the fake agent reaches done; serve stops and starts again |
| T-0017-M13 | src/cli/home-projects.ts | accepted any project name | home and port > projects.json is validated |
| T-0018-M1 | src/agents/settings.ts | dropped the model from an agent's settings | reading the home's agents settings > a valid file keeps every field and fills omitted ones with the defaults |
| T-0018-M2 | src/cli/adapters.ts | ignored the configured model when making an adapter | making an agent adapter > passes the configured model to each adapter and the home to pi |
| T-0018-M3 | src/projects/project.schema.json | dropped openerMayAccept from the project schema | project settings > the shipped schema is valid JSON and names the settings file |
| task-9ae5330e-75e7-4453-b5b0-18daf8aab032-M1 | src/tasks/tasks.ts | saved the rename without changing the title | renaming a task > changes the title seen by list_tasks and read_task |
| task-9ae5330e-75e7-4453-b5b0-18daf8aab032-M2 | src/tasks/rules.ts | did not refuse an empty title | renaming a task in the tasks module > refuses an empty title and allows any state |
| task-9ae5330e-75e7-4453-b5b0-18daf8aab032-M3 | src/tasks/rules.ts | did not trim the title | renaming a task in the tasks module > trims the title, uses the injected clock and changes nothing else |
| task-9ae5330e-75e7-4453-b5b0-18daf8aab032-M4 | src/tasks/tasks.ts | refused to rename a done task | renaming a task > a done task can be renamed |
| task-9ae5330e-75e7-4453-b5b0-18daf8aab032-M5 | src/tasks/tasks.ts | changed the task's rules with its title | renaming a task > state, rules and chat are unchanged and the running session is not reached |
| task-9ae5330e-75e7-4453-b5b0-18daf8aab032-M6 | src/connection/tools.ts | dropped title from the tool schema's required arguments | renaming a task > the MCP server lists the tool with its schema |
| task-9ae5330e-75e7-4453-b5b0-18daf8aab032-M7 | src/connection/tools.ts | returned only the task id, not the new title | renaming a task > changes the title seen by list_tasks and read_task |
| task-38004820-a58c-4988-a3cb-8cb6c7c5a369-M1 | src/tasks/tasks.ts | used `Date.now()` instead of the injected clock for the id date | task ids > a new task's id is YYMMDD-xxxx from the local date of the injected clock |
| task-38004820-a58c-4988-a3cb-8cb6c7c5a369-M2 | src/tasks/tasks.ts | generated the old `task-<uuid>` id instead of `YYMMDD-xxxx` | task ids > a new task's id is YYMMDD-xxxx from the local date of the injected clock |
| task-38004820-a58c-4988-a3cb-8cb6c7c5a369-M3 | src/tasks/tasks.ts | used an id that already exists instead of generating another | task ids > a collision with an existing id generates another id |
| task-38004820-a58c-4988-a3cb-8cb6c7c5a369-M4 | src/tasks/tasks.ts | returned a duplicate id when the attempts ran out instead of throwing | task ids > running out of id attempts fails with a clear error |
| task-38004820-a58c-4988-a3cb-8cb6c7c5a369-M5 | src/tasks/tasks.ts | stopped reading a task with an old `task-<uuid>` id | task ids > an existing task-<uuid> task still reads, replies and closes |
| task-66c94423-46ae-4406-9fd8-d17a5f41a1e6-M1 | src/tasks/runner.ts | did not mark a task's session as a background run | a started task > works in its worktree, passes its check, is accepted and reaches main |
| task-66c94423-46ae-4406-9fd8-d17a5f41a1e6-M2 | src/agents/claude/worker.ts | used default permission mode for a background run instead of auto | claude background runs > a background worker passes auto permission mode and a chat passes default |
| task-66c94423-46ae-4406-9fd8-d17a5f41a1e6-M3 | src/agents/claude/worker.ts | did not apply the profile's refusals and asks in the PreToolUse hook for a background run | claude background runs > denied paths, denied commands and read-only writes refuse before any question |
| task-66c94423-46ae-4406-9fd8-d17a5f41a1e6-M4 | src/agents/claude/worker.ts | let a call auto mode would not settle run in a background run | claude background runs > a call auto mode would not settle is refused with a one-line reason |
| task-66c94423-46ae-4406-9fd8-d17a5f41a1e6-M5 | src/agents/claude/worker.ts | sent a chat's tool call through the background refusal path | claude background runs > a chat's call that would ask still asks a person |
| task-66c94423-46ae-4406-9fd8-d17a5f41a1e6-M6 | src/agents/claude/worker.ts | refused every allowed call in the background PreToolUse hook, including a read-only review command | claude background runs > a review runs read-only grep, git show and git log without a question |
| task-66c94423-46ae-4406-9fd8-d17a5f41a1e6-M7 | src/agents/claude/worker.ts | let a background AskUserQuestion reach the question path | claude background runs > a background question tool is refused without putting a question to a person |
| task-66c94423-46ae-4406-9fd8-d17a5f41a1e6-M8 | src/agents/claude/worker.ts | refused operad's own MCP tools in a background run | claude background runs > operad's own MCP server rules stay unchanged in a background run |
| task-66c94423-46ae-4406-9fd8-d17a5f41a1e6-M9 | src/agents/pi/worker.ts | asked a person about a background command instead of refusing it | the pi adapter session > a background askCommands call is refused without a question |
| task-66c94423-46ae-4406-9fd8-d17a5f41a1e6-M10 | src/agents/pi/worker.ts | let pi's own ask tool put a question in a background run | the pi adapter session > a background agent's own ask tool is refused without a question |
| task-66c94423-46ae-4406-9fd8-d17a5f41a1e6-M11 | src/agents/codex/access.ts | asked a person about a background approval instead of refusing it | the codex adapter > a background outward command is refused without a question |
| task-66c94423-46ae-4406-9fd8-d17a5f41a1e6-M12 | src/agents/codex/index.ts | put a background codex question to a person | the codex adapter > a background question is answered empty without asking a person |
| task-66c94423-46ae-4406-9fd8-d17a5f41a1e6-M13 | src/agents/acp/session.ts | asked a person about a background ACP permission instead of refusing it | the grok adapter > a background permission the profile asks about is refused without a question |
| task-66c94423-46ae-4406-9fd8-d17a5f41a1e6-M14 | src/agents/radian/index.ts | put a background radian ask_user question to a person | the radian adapter > a background ask_user question is refused without asking a person |
| task-9ae5330e-75e7-4453-b5b0-18daf8aab032-M8 | src/tasks/rules.ts | reintroduced a 120-character upper bound on titles | renaming a task > a title longer than 120 characters is accepted and can be renamed |
| task-9ae5330e-75e7-4453-b5b0-18daf8aab032-M9 | src/connection/tools.ts | rejected a rename from a session that is not the opener | renaming a task > another session in the project may rename a task |
| T-0005-M1 | src/agents/usage/index.ts | the tightest window took the most left instead of the least | a reading gives share left, reset, last read, stale and tightest > a plan and each window become share left, with the tightest window named |
| T-0005-M2 | src/agents/usage/index.ts | the public window stored the share used instead of the share left | a reading gives share left, reset, last read, stale and tightest > a plan and each window become share left, with the tightest window named |
| T-0005-M3 | src/agents/usage/model.ts | a window the provider called exhausted kept its used share instead of nothing left | a reading gives share left, reset, last read, stale and tightest > an exhausted window has nothing left and wins the tightest place |
| T-0005-M4 | src/agents/usage/index.ts | a failed refresh discarded the last known numbers instead of keeping them stale | a reading gives share left, reset, last read, stale and tightest > a failed refresh keeps the last known numbers marked stale and says why |
| T-0005-M5 | src/agents/usage/index.ts | a row with last known numbers was not marked stale | a reading gives share left, reset, last read, stale and tightest > a failed refresh keeps the last known numbers marked stale and says why |
| T-0005-M6 | src/agents/usage/index.ts | a failed refresh moved checkedAt to the failure time instead of the last reading | a reading gives share left, reset, last read, stale and tightest > a failed refresh keeps the last known numbers marked stale and says why |
| T-0005-M7 | src/agents/usage/index.ts | a first failure left out its reason and stale flag | a reading gives share left, reset, last read, stale and tightest > a first failure has no numbers and still gives its row and reason |
| T-0005-M8 | src/agents/usage/index.ts | a source that threw failed the whole report instead of only its own row | a reading gives share left, reset, last read, stale and tightest > a source that throws fails only its own row; the others still answer |
| T-0005-M9 | src/agents/usage/index.ts | the reading in flight was not shared, so two reads called the source twice | a reading gives share left, reset, last read, stale and tightest > two reads started together share one reading of a provider |
| T-0005-M10 | src/agents/usage/index.ts | forgetUsageReadings no longer dropped the last known numbers | a reading gives share left, reset, last read, stale and tightest > the module's one function keeps the last known numbers until a test forgets them |
| T-0005-M11 | src/agents/usage/index.ts | the model provider opencode-go mapped to Claude instead of OpenCode Go | the providers the home's agents use have sources > every provider of every home agent has a usage source |
| T-0005-M12 | src/agents/usage/index.ts | the default sources left Grok out | the providers the home's agents use have sources > every provider of every home agent has a usage source |
| T-0005-M13 | src/agents/usage/sources/agy.ts | agy stored what is left as what is used | agy usage > becomes one window per line, as what is used |
| T-0005-M14 | src/agents/usage/sources/agy.ts | a failed agy command gave a generic line instead of its first error line | agy usage > a failed command gives its first error line and no numbers |
| T-0005-M15 | src/agents/usage/sources/agy.ts | Antigravity counted as set up when agy was missing | agy usage > a command that is not on the machine is missing, not a subscription |
| T-0005-M16 | src/agents/usage/sources/codex.ts | the initialized notification used another method name | codex app-server > answers the initialize and rate-limits requests and stops the app-server |
| T-0005-M17 | src/agents/usage/sources/codex.ts | a codex window at 100% was limited even when Codex did not say the limit was reached | codex app-server > a window is limited only when codex says the limit is reached |
| T-0005-M18 | src/agents/usage/sources/codex.ts | the reading ended without stopping the codex app-server it started | codex app-server > answers the initialize and rate-limits requests and stops the app-server |
| T-0005-M19 | src/agents/usage/sources/codex.ts | a missing codex command lost its missing reason | codex app-server > a missing codex command is reported as missing |
| T-0005-M20 | src/agents/usage/sources/opencode-go.ts | the request carried no Authorization header, so pi's key was not used | OpenCode Go > is asked with pi's key and answers three windows |
| T-0005-M21 | src/agents/usage/sources/opencode-go.ts | a refused key was quoted in the error, so the key could reach a row or a log | OpenCode Go > a refusal says which one, and no error ever holds the key |
| T-0005-M22 | src/agents/usage/sources/opencode-go.ts | OpenCode Go's monthly window was left out of the three windows it parses | OpenCode Go > is asked with pi's key and answers three windows |
| T-0005-M23 | src/agents/usage/sources/opencode-go.ts | OpenCode Go counted as set up without a key in pi's file | OpenCode Go > without a key in pi's file there is no OpenCode Go subscription |
| T-0005-M24 | src/agents/usage/sources/grok.ts | grok stored what is used as what is left | Grok > usage becomes the plan and one weekly window, without pay-as-you-go |
| T-0005-M25 | src/agents/usage/sources/grok.ts | an answer with a non-null partialFailure was kept as a full reading | Grok > a reply that read only part of the plan gives its reason and no numbers |
| T-0005-M26 | src/agents/usage/sources/grok.ts | the Grok source named a Grok credential file | Grok > Grok never reads a credential file |
| T-0005-M27 | src/agents/usage/sources/claude.ts | the plan Claude named was left out of the snapshot | the answer becomes the plan and its windows > the plan and each window, with what is left and when it resets |
| T-0005-M28 | src/agents/usage/sources/claude.ts | the Opus weekly window lost its group | the answer becomes the plan and its windows > a null or malformed window is left out, not guessed at |
| T-0005-M29 | src/agents/usage/sources/claude.ts | a model_scoped window was added again though its named key already gave the model | the answer becomes the plan and its windows > a model's window is not repeated when its named key gave it too |
| T-0005-M30 | src/agents/usage/sources/claude-sdk.ts | the session was not closed when its ask failed | the session is started once and closed > a session whose ask throws is closed too |
| T-0005-M31 | src/agents/usage/sources/claude-sdk.ts | a timeout reported the answer kind instead of its own | the session is started once and closed > a session that does not answer is closed and its reading says so |
| T-0005-M32 | src/agents/usage/sources/claude.ts | every failed ask reported the answer reason, so a timeout lost its own words | a shape the usage module does not know is one row with a reason > an ask that fails reports its reason and never throws |
| T-0005-M33 | src/agents/usage/sources/claude.ts | the command check was dropped, so a claude missing from the machine still counted as a subscription | a shape the usage module does not know is one row with a reason > a command that is not on the machine is missing and not a subscription |
| T-0005-M34 | src/agents/usage/sources/claude-sdk.ts | the home's claude install was not searched, so the SDK came from elsewhere | the session is started once and closed > the home's claude plugin install is searched for the SDK entry |
| T-0005-M35 | src/agents/usage/runner.ts | the reading left a codex app-server that ignores TERM running | the real codex app-server process > stops an app-server that ignores TERM by killing its group |
| T-0005-M36 | src/agents/usage/runner.ts | the reading left the app-server's stdin and stdout open | the real codex app-server process > closes the app-server's pipes when the reading ends |
| T-0005-M37 | src/agents/usage/runner.ts | the reading ended on the child's exit instead of its close, so an answer still in the pipe was lost | the real codex app-server process > keeps an answer that arrives after the app-server itself exits |
| T-0005-M38 | src/agents/usage/sources/process.ts | a command's output was read from the platform's bounded tail instead of the logger's file | the platform command runner > keeps every printed window and reports a failure's first stderr line |
| T-0005-M39 | src/agents/usage/sources/process.ts | a command's stderr was left merged with its stdout | the platform command runner > keeps every printed window and reports a failure's first stderr line |
| T-0005-M40 | src/platform/start-program.ts | the started program got a stderr pipe instead of ignoring stderr | the platform command runner > starts a program with stdin and stdout pipes and stderr ignored |
| T-0005-M41 | src/agents/usage/sources/claude-sdk.ts | the stop left a claude that outlived the session close running | the claude usage session > a claude that outlives its close is stopped, so no reading leaves one |
| T-0005-M42 | src/agents/usage/sources/claude-sdk.ts | the reading's prompt yielded a message, so a model would be called on every reading | the claude usage session > the home's install is loaded, asks once without a prompt, and leaves no claude behind |
| T-0005-M43 | src/agents/usage/sources/claude-sdk.ts | the Windows session's close no longer ended the job its claude was started in | on Windows the reading starts claude in a job and its close ends that job |
| 261217-fqja-M1 | src/agents/usage/runner.ts | the grace loop read the real Date.now with the injected clock.sleep | the real codex app-server process > stops an app-server that ignores TERM by killing its group |
| 261217-fqja-M2 | src/agents/usage/sources/claude-sdk.ts | the carrier wait read the real Date.now and systemClock.sleep instead of the injected clock | the claude usage session > a claude that outlives its close is stopped, so no reading leaves one |
| 261217-fqja-M3 | src/agents/settings.ts | a new default agent without a usage source was added | the providers the home's agents use have sources > every provider of every home agent has a usage source |
