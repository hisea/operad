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
