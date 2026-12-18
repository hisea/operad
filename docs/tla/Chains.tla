---------------------------- MODULE Chains ----------------------------
(* A model of chains of task kinds (docs/backlog/task-kinds.md), built on
   ADR 0002 D3, D5, D6 and D8.

   A chain is a fixed sequence of links. Each link is an agent, exec or
   person link. The chain has one worktree branch and one head commit. A
   link that ends well opens the next link in the same atomic step. A
   failed exec link, a review with major findings, or a person's reply
   sends the chain back to the nearest earlier change-capable agent link
   (the links after it run again), up to MaxRounds, and then the chain
   waits for a person. Merge is not a link: it runs the project's checks
   on the exact merged content and writes main in one step.

   Content ids are integers: 0 is the initial main content, -1 is no
   content. Branch commits get fresh ids from nextId (bounded by MaxRev);
   a merge of a branch with a moved main gets a deterministic id from
   head and main, so any change to either gives a different content id. *)

EXTENDS Integers, FiniteSets, Sequences

CONSTANTS
  Chains,        \* the chains
  ChainDefs,     \* c |-> sequence of kind names
  Kinds,         \* kind |-> [type, changes, review, checks, queue]
  Cap,           \* queue |-> number of places
  MaxRounds,     \* rework rounds before a chain waits for a person
  MaxRev,        \* bound on branch commits (the model is finite)
  MaxSteps,      \* link progress steps (a crash can lose them)
  MaxCrashes,    \* crashes allowed in one run (fairness: finitely many)
  MaxEvents      \* cap on the ghost link-event counters

VARIABLES phase, pos, active, work, head, base, rebase, passed,
          authKind, authCommit, checkFail, overrode, rounds, rev, main,
          held, goodEnds, nextOpens, mergedAt, nextId, crashBudget

NONE == -1
InitialMain == 0
Pair(a, b) == ((a + b) * (a + b + 1)) \div 2 + b
Bump(x) == IF x < MaxEvents THEN x + 1 ELSE MaxEvents
vars == <<phase, pos, active, work, head, base, rebase, passed,
          authKind, authCommit, checkFail, overrode, rounds, rev, main,
          held, goodEnds, nextOpens, mergedAt, nextId, crashBudget>>

KindAt(c, j) == Kinds[ChainDefs[c][j]]
CurrentKind(c) == KindAt(c, pos[c])
CanChange(k) == k.type = "agent" /\ k.changes
HasChanges(c) == head[c] # base[c]
BetweenLinks(c) == phase[c] = "queued" /\ active[c] = {}

Places(q) == Cardinality({c \in Chains : held[c] /\ CurrentKind(c).queue = q})

\* The exact content a merge of c would write now.
MergedContent(c) ==
  IF base[c] = main
  THEN head[c]
  ELSE 1000 + Pair(head[c], main)

\* Nearest earlier change-capable agent link strictly before k.
NearestBeforeSet(c, k) ==
  {j \in 1..(k - 1) :
     CanChange(KindAt(c, j)) /\
     \A i \in (j + 1)..(k - 1) : ~CanChange(KindAt(c, i))}

\* Nearest change-capable agent link at or before k; a merge conflict or a
\* failed merge check uses this, because the end of the chain has no later link.
NearestAtSet(c, k) ==
  {j \in 1..k :
     CanChange(KindAt(c, j)) /\
     \A i \in (j + 1)..k : ~CanChange(KindAt(c, i))}

\* A person's reply during a running change-capable agent link goes to that
\* link; otherwise it uses the nearest earlier change-capable agent link.
ReplyTargetSet(c) ==
  LET k == pos[c] IN
  IF CurrentKind(c).type = "agent" /\ CanChange(CurrentKind(c))
  THEN {k}
  ELSE NearestBeforeSet(c, k)

Init ==
  /\ phase = [c \in Chains |-> "queued"]
  /\ pos = [c \in Chains |-> 1]
  /\ active = [c \in Chains |-> {}]
  /\ work = [c \in Chains |-> 0]
  /\ head = [c \in Chains |-> InitialMain]
  /\ base = [c \in Chains |-> InitialMain]
  /\ rebase = [c \in Chains |-> FALSE]
  /\ passed = {}
  /\ authKind = [c \in Chains |-> "none"]
  /\ authCommit = [c \in Chains |-> NONE]
  /\ checkFail = [c \in Chains |-> "none"]
  /\ overrode = [c \in Chains |-> FALSE]
  /\ rounds = [c \in Chains |-> 0]
  /\ rev = [c \in Chains |-> 0]
  /\ main = InitialMain
  /\ held = [c \in Chains |-> FALSE]
  /\ goodEnds = [c \in Chains |-> 0]
  /\ nextOpens = [c \in Chains |-> 0]
  /\ mergedAt = [c \in Chains |-> NONE]
  /\ nextId = 1
  /\ crashBudget = MaxCrashes

\* ---------- pieces shared by actions (only the vars they change) ----------

OpenNext(c) ==
  /\ pos' = [pos EXCEPT ![c] = pos[c] + 1]
  /\ phase' = [phase EXCEPT ![c] = "queued"]
  /\ active' = [active EXCEPT ![c] = {}]
  /\ held' = [held EXCEPT ![c] = FALSE]
  /\ work' = [work EXCEPT ![c] = 0]
  /\ goodEnds' = [goodEnds EXCEPT ![c] = Bump(@)]
  /\ nextOpens' = [nextOpens EXCEPT ![c] = Bump(@)]
  /\ authKind' = [authKind EXCEPT ![c] = "none"]
  /\ authCommit' = [authCommit EXCEPT ![c] = NONE]

EndLastAuto(c) ==
  /\ pos' = pos
  /\ phase' = [phase EXCEPT ![c] = IF HasChanges(c) THEN "merging" ELSE "done"]
  /\ active' = [active EXCEPT ![c] = {}]
  /\ held' = [held EXCEPT ![c] = FALSE]
  /\ work' = [work EXCEPT ![c] = 0]
  /\ goodEnds' = [goodEnds EXCEPT ![c] = Bump(@)]
  /\ nextOpens' = nextOpens
  /\ authKind' = [authKind EXCEPT ![c] = "none"]
  /\ authCommit' = [authCommit EXCEPT ![c] = NONE]

EndLastReview(c) ==
  /\ pos' = pos
  /\ phase' = [phase EXCEPT ![c] = IF HasChanges(c) THEN "merging" ELSE "done"]
  /\ active' = [active EXCEPT ![c] = {}]
  /\ held' = [held EXCEPT ![c] = FALSE]
  /\ work' = [work EXCEPT ![c] = 0]
  /\ goodEnds' = [goodEnds EXCEPT ![c] = Bump(@)]
  /\ nextOpens' = nextOpens
  /\ authKind' = [authKind EXCEPT ![c] = "review"]
  /\ authCommit' = [authCommit EXCEPT ![c] = head[c]]

EndLastPerson(c) ==
  /\ pos' = pos
  /\ phase' = [phase EXCEPT ![c] = IF HasChanges(c) THEN "merging" ELSE "done"]
  /\ active' = [active EXCEPT ![c] = {}]
  /\ held' = [held EXCEPT ![c] = FALSE]
  /\ work' = [work EXCEPT ![c] = 0]
  /\ goodEnds' = [goodEnds EXCEPT ![c] = Bump(@)]
  /\ nextOpens' = nextOpens
  /\ authKind' = [authKind EXCEPT ![c] = IF HasChanges(c) THEN "person" ELSE "none"]
  /\ authCommit' = [authCommit EXCEPT ![c] = IF HasChanges(c) THEN head[c] ELSE NONE]

QueueAt(c, j, rb) ==
  /\ pos' = [pos EXCEPT ![c] = j]
  /\ phase' = [phase EXCEPT ![c] = "queued"]
  /\ active' = [active EXCEPT ![c] = {}]
  /\ held' = [held EXCEPT ![c] = FALSE]
  /\ work' = [work EXCEPT ![c] = 0]
  /\ rebase' = [rebase EXCEPT ![c] = rb]
  /\ rounds' = [rounds EXCEPT ![c] = @ + 1]
  /\ authKind' = [authKind EXCEPT ![c] = "none"]
  /\ authCommit' = [authCommit EXCEPT ![c] = NONE]
  /\ checkFail' = [checkFail EXCEPT ![c] = "none"]
  /\ overrode' = [overrode EXCEPT ![c] = FALSE]

ToPending(c) ==
  /\ phase' = [phase EXCEPT ![c] = "pending"]
  /\ active' = [active EXCEPT ![c] = {}]
  /\ held' = [held EXCEPT ![c] = FALSE]
  /\ work' = [work EXCEPT ![c] = 0]
  /\ rebase' = [rebase EXCEPT ![c] = FALSE]
  /\ authKind' = [authKind EXCEPT ![c] = "none"]
  /\ authCommit' = [authCommit EXCEPT ![c] = NONE]
  /\ overrode' = [overrode EXCEPT ![c] = FALSE]

\* ---------- links and queues ----------

StartInternal(c) ==
  /\ phase[c] = "queued"
  /\ CurrentKind(c).type # "person"
  /\ Places(CurrentKind(c).queue) < Cap[CurrentKind(c).queue]
  /\ phase' = [phase EXCEPT ![c] = "running"]
  /\ active' = [active EXCEPT ![c] = {pos[c]}]
  /\ held' = [held EXCEPT ![c] = TRUE]
  /\ work' = [work EXCEPT ![c] = 0]
  /\ UNCHANGED <<pos, head, base, rebase, passed, authKind, authCommit,
                 checkFail, overrode, rounds, rev, main, goodEnds, nextOpens,
                 mergedAt, nextId, crashBudget>>

StartPerson(c) ==
  /\ phase[c] = "queued"
  /\ CurrentKind(c).type = "person"
  /\ phase' = [phase EXCEPT ![c] = "pending"]
  /\ active' = [active EXCEPT ![c] = {}]
  /\ held' = [held EXCEPT ![c] = FALSE]
  /\ work' = [work EXCEPT ![c] = 0]
  /\ UNCHANGED <<pos, head, base, rebase, passed, authKind, authCommit,
                 checkFail, overrode, rounds, rev, main, goodEnds, nextOpens,
                 mergedAt, nextId, crashBudget>>

LinkStep(c) ==
  /\ phase[c] = "running"
  /\ work[c] < MaxSteps
  /\ work' = [work EXCEPT ![c] = @ + 1]
  /\ UNCHANGED <<phase, pos, active, head, base, rebase, passed, authKind,
                 authCommit, checkFail, overrode, rounds, rev, main, held,
                 goodEnds, nextOpens, mergedAt, nextId, crashBudget>>

\* An agent link that may change files commits, or changes nothing.
FinishAgentNoCommit(c) ==
  /\ phase[c] = "running"
  /\ CurrentKind(c).type = "agent" /\ ~CurrentKind(c).review
  /\ work[c] = MaxSteps
  /\ ~rebase[c]
  /\ \/ ( /\ pos[c] < Len(ChainDefs[c]) /\ OpenNext(c)
          /\ UNCHANGED <<head, base, rebase, passed, checkFail, overrode,
                         rounds, rev, main, mergedAt, nextId, crashBudget>> )
     \/ ( /\ pos[c] = Len(ChainDefs[c]) /\ EndLastAuto(c)
          /\ UNCHANGED <<head, base, rebase, passed, checkFail, overrode,
                         rounds, rev, main, mergedAt, nextId, crashBudget>> )

FinishAgentCommit(c) ==
  /\ phase[c] = "running"
  /\ CurrentKind(c).type = "agent" /\ ~CurrentKind(c).review
  /\ CurrentKind(c).changes
  /\ work[c] = MaxSteps
  /\ rev[c] < MaxRev
  /\ head' = [head EXCEPT ![c] = nextId]
  /\ nextId' = nextId + 1
  /\ rev' = [rev EXCEPT ![c] = @ + 1]
  /\ base' = [base EXCEPT ![c] = IF rebase[c] THEN main ELSE base[c]]
  /\ rebase' = [rebase EXCEPT ![c] = FALSE]
  /\ checkFail' = [checkFail EXCEPT ![c] = "none"]
  /\ overrode' = [overrode EXCEPT ![c] = FALSE]
  /\ \/ ( /\ pos[c] < Len(ChainDefs[c]) /\ OpenNext(c)
          /\ UNCHANGED <<passed, rounds, main, mergedAt, crashBudget>> )
     \/ ( /\ pos[c] = Len(ChainDefs[c]) /\ EndLastAuto(c)
          /\ UNCHANGED <<passed, rounds, main, mergedAt, crashBudget>> )

FinishExecPass(c) ==
  /\ phase[c] = "running"
  /\ CurrentKind(c).type = "exec"
  /\ work[c] = MaxSteps
  /\ passed' = IF CurrentKind(c).checks THEN passed \cup {head[c]} ELSE passed
  /\ checkFail' = IF CurrentKind(c).checks
                  THEN [checkFail EXCEPT ![c] = "none"] ELSE checkFail
  /\ overrode' = IF CurrentKind(c).checks
                 THEN [overrode EXCEPT ![c] = FALSE] ELSE overrode
  /\ \/ ( /\ pos[c] < Len(ChainDefs[c]) /\ OpenNext(c)
          /\ UNCHANGED <<head, base, rebase, rounds, rev, main, mergedAt,
                         nextId, crashBudget>> )
     \/ ( /\ pos[c] = Len(ChainDefs[c]) /\ EndLastAuto(c)
          /\ UNCHANGED <<head, base, rebase, rounds, rev, main, mergedAt,
                         nextId, crashBudget>> )

FinishExecFail(c) ==
  /\ phase[c] = "running"
  /\ CurrentKind(c).type = "exec"
  /\ work[c] = MaxSteps
  /\ checkFail' = IF CurrentKind(c).checks
                  THEN [checkFail EXCEPT ![c] = "head"] ELSE checkFail
  /\ overrode' = [overrode EXCEPT ![c] = FALSE]
  /\ \/ ( /\ NearestBeforeSet(c, pos[c]) # {}
          /\ rounds[c] < MaxRounds
          /\ QueueAt(c, CHOOSE j \in NearestBeforeSet(c, pos[c]) : TRUE, FALSE)
          /\ UNCHANGED <<head, base, passed, rev, main, goodEnds,
                         nextOpens, mergedAt, nextId, crashBudget>> )
     \/ ( /\ (NearestBeforeSet(c, pos[c]) = {} \/ rounds[c] >= MaxRounds)
          /\ ToPending(c)
          /\ UNCHANGED <<pos, head, base, passed, rounds, rev,
                         main, goodEnds, nextOpens, mergedAt, nextId,
                         crashBudget>> )

FinishReviewClean(c) ==
  /\ phase[c] = "running"
  /\ CurrentKind(c).review
  /\ work[c] = MaxSteps
  /\ \/ ( /\ pos[c] < Len(ChainDefs[c]) /\ OpenNext(c)
          /\ UNCHANGED <<head, base, rebase, passed, checkFail, overrode,
                         rounds, rev, main, mergedAt, nextId, crashBudget>> )
     \/ ( /\ pos[c] = Len(ChainDefs[c]) /\ EndLastReview(c)
          /\ UNCHANGED <<head, base, rebase, passed, checkFail, overrode,
                         rounds, rev, main, mergedAt, nextId, crashBudget>> )

FinishReviewMajor(c) ==
  /\ phase[c] = "running"
  /\ CurrentKind(c).review
  /\ work[c] = MaxSteps
  /\ \/ ( /\ NearestBeforeSet(c, pos[c]) # {}
          /\ rounds[c] < MaxRounds
          /\ QueueAt(c, CHOOSE j \in NearestBeforeSet(c, pos[c]) : TRUE, FALSE)
          /\ UNCHANGED <<head, base, passed, rev, main, goodEnds,
                         nextOpens, mergedAt, nextId, crashBudget>> )
     \/ ( /\ (NearestBeforeSet(c, pos[c]) = {} \/ rounds[c] >= MaxRounds)
          /\ ToPending(c)
          /\ UNCHANGED <<pos, head, base, passed, checkFail, rounds, rev, main,
                         goodEnds, nextOpens, mergedAt, nextId, crashBudget>> )

\* ---------- the person ----------

PersonApprove(c) ==
  /\ phase[c] = "pending"
  /\ CurrentKind(c).type = "person"
  /\ \/ ( /\ pos[c] < Len(ChainDefs[c]) /\ OpenNext(c)
          /\ UNCHANGED <<head, base, rebase, passed, checkFail, overrode,
                         rounds, rev, main, mergedAt, nextId, crashBudget>> )
     \/ ( /\ pos[c] = Len(ChainDefs[c]) /\ EndLastPerson(c)
          /\ UNCHANGED <<head, base, rebase, passed, checkFail, overrode,
                         rounds, rev, main, mergedAt, nextId, crashBudget>> )

PersonReply(c) ==
  /\ phase[c] \in {"queued", "running", "pending", "merging"}
  /\ \/ ( /\ ReplyTargetSet(c) # {}
          /\ rounds[c] < MaxRounds
          /\ QueueAt(c, CHOOSE j \in ReplyTargetSet(c) : TRUE, FALSE)
          /\ UNCHANGED <<head, base, passed, rev, main, goodEnds, nextOpens,
                         mergedAt, nextId, crashBudget>> )
     \/ ( /\ phase[c] # "pending"
          /\ (ReplyTargetSet(c) = {} \/ rounds[c] >= MaxRounds)
          /\ ToPending(c)
          /\ UNCHANGED <<pos, head, base, passed, checkFail, rounds, rev, main,
                         goodEnds, nextOpens, mergedAt, nextId, crashBudget>> )

\* Accept ends the chain at the current head commit. It cancels a running
\* link, and it goes past the failed check only when that failure was on the
\* exact content being accepted.
PersonAccept(c) ==
  /\ phase[c] \in {"queued", "running", "pending", "merging"}
  /\ pos' = pos
  /\ active' = [active EXCEPT ![c] = {}]
  /\ held' = [held EXCEPT ![c] = FALSE]
  /\ work' = [work EXCEPT ![c] = 0]
  /\ phase' = [phase EXCEPT ![c] = IF HasChanges(c) THEN "merging" ELSE "done"]
  /\ authKind' = [authKind EXCEPT ![c] = IF HasChanges(c) THEN "accept" ELSE "none"]
  /\ authCommit' = [authCommit EXCEPT ![c] = IF HasChanges(c) THEN head[c] ELSE NONE]
  /\ overrode' = IF HasChanges(c) /\
                    (checkFail[c] = "merge" \/
                     (checkFail[c] = "head" /\ base[c] = main))
                 THEN [overrode EXCEPT ![c] = TRUE] ELSE overrode
  /\ rebase' = [rebase EXCEPT ![c] = FALSE]
  /\ UNCHANGED <<head, base, passed, checkFail, rounds, rev, main, goodEnds,
                 nextOpens, mergedAt, nextId, crashBudget>>

PersonOverride(c) ==
  /\ phase[c] = "merging"
  /\ (checkFail[c] = "merge" \/
      (checkFail[c] = "head" /\ base[c] = main))
  /\ ~overrode[c]
  /\ overrode' = [overrode EXCEPT ![c] = TRUE]
  /\ UNCHANGED <<phase, pos, active, work, head, base, rebase, passed,
                 authKind, authCommit, checkFail, rounds, rev, main, held,
                 goodEnds, nextOpens, mergedAt, nextId, crashBudget>>

PersonClose(c) ==
  /\ phase[c] \in {"queued", "running", "pending", "merging"}
  /\ phase' = [phase EXCEPT ![c] = "closed"]
  /\ active' = [active EXCEPT ![c] = {}]
  /\ held' = [held EXCEPT ![c] = FALSE]
  /\ work' = [work EXCEPT ![c] = 0]
  /\ rebase' = [rebase EXCEPT ![c] = FALSE]
  /\ authKind' = [authKind EXCEPT ![c] = "none"]
  /\ authCommit' = [authCommit EXCEPT ![c] = NONE]
  /\ overrode' = [overrode EXCEPT ![c] = FALSE]
  /\ UNCHANGED <<pos, head, base, passed, checkFail, rounds, rev, main,
                 goodEnds, nextOpens, mergedAt, nextId, crashBudget>>

\* ---------- merge (not a link) ----------

MergeConflict(c) ==
  /\ phase[c] = "merging"
  /\ base[c] # main
  /\ \/ ( /\ NearestAtSet(c, pos[c]) # {}
          /\ rounds[c] < MaxRounds
          /\ QueueAt(c, CHOOSE j \in NearestAtSet(c, pos[c]) : TRUE, TRUE)
          /\ UNCHANGED <<head, base, passed, rev, main, goodEnds, nextOpens,
                         mergedAt, nextId, crashBudget>> )
     \/ ( /\ (NearestAtSet(c, pos[c]) = {} \/ rounds[c] >= MaxRounds)
          /\ ToPending(c)
          /\ UNCHANGED <<pos, head, base, passed, checkFail, rounds, rev, main,
                         goodEnds, nextOpens, mergedAt, nextId, crashBudget>> )

MergeCheckPass(c) ==
  /\ phase[c] = "merging"
  /\ MergedContent(c) \notin passed
  /\ passed' = passed \cup {MergedContent(c)}
  /\ checkFail' = [checkFail EXCEPT ![c] = "none"]
  /\ overrode' = [overrode EXCEPT ![c] = FALSE]
  /\ UNCHANGED <<phase, pos, active, work, head, base, rebase, authKind,
                 authCommit, rounds, rev, main, held, goodEnds, nextOpens,
                 mergedAt, nextId, crashBudget>>

MergeCheckFail(c) ==
  /\ phase[c] = "merging"
  /\ MergedContent(c) \notin passed
  /\ checkFail[c] # "merge"
  /\ checkFail' = [checkFail EXCEPT ![c] = "merge"]
  /\ overrode' = [overrode EXCEPT ![c] = FALSE]
  /\ UNCHANGED <<phase, pos, active, work, head, base, rebase, passed,
                 authKind, authCommit, rounds, rev, main, held, goodEnds,
                 nextOpens, mergedAt, nextId, crashBudget>>

MergeFailRework(c) ==
  /\ phase[c] = "merging"
  /\ checkFail[c] = "merge"
  /\ ~overrode[c]
  /\ \/ ( /\ NearestAtSet(c, pos[c]) # {}
          /\ rounds[c] < MaxRounds
          /\ QueueAt(c, CHOOSE j \in NearestAtSet(c, pos[c]) : TRUE,
                     base[c] # main)
          /\ UNCHANGED <<head, base, passed, rev, main, goodEnds,
                         nextOpens, mergedAt, nextId, crashBudget>> )
     \/ ( /\ (NearestAtSet(c, pos[c]) = {} \/ rounds[c] >= MaxRounds)
          /\ ToPending(c)
          /\ UNCHANGED <<pos, head, base, passed, checkFail, rounds, rev, main,
                         goodEnds, nextOpens, mergedAt, nextId, crashBudget>> )

MergeDo(c) ==
  /\ phase[c] = "merging"
  /\ MergedContent(c) \in passed \/ overrode[c]
  /\ (authKind[c] = "none" \/ authCommit[c] = head[c])
  /\ main' = MergedContent(c)
  /\ mergedAt' = [mergedAt EXCEPT ![c] = MergedContent(c)]
  /\ phase' = [phase EXCEPT ![c] = "done"]
  /\ active' = [active EXCEPT ![c] = {}]
  /\ held' = [held EXCEPT ![c] = FALSE]
  /\ work' = [work EXCEPT ![c] = 0]
  /\ checkFail' = [d \in Chains |->
                    IF d = c THEN checkFail[d]
                    ELSE IF phase[d] = "merging" \/ phase[d] = "pending"
                         THEN "none" ELSE checkFail[d]]
  /\ overrode' = [d \in Chains |->
                    IF d = c THEN overrode[d]
                    ELSE IF phase[d] = "merging" \/ phase[d] = "pending"
                         THEN FALSE ELSE overrode[d]]
  /\ UNCHANGED <<pos, head, base, rebase, passed, authKind, authCommit,
                 rounds, rev, goodEnds, nextOpens, nextId, crashBudget>>

\* ---------- a crash and restart ----------
(* Durable chain state is kept. Progress inside a running link is lost: an
   exec link runs again from the start, and an agent link resumes its saved
   session and reaches its end again. Crashes are bounded to model the
   fairness assumption that they happen only finitely often. *)
Crash ==
  /\ crashBudget > 0
  /\ crashBudget' = crashBudget - 1
  /\ work' = [c \in Chains |-> IF phase[c] = "running" THEN 0 ELSE work[c]]
  /\ UNCHANGED <<phase, pos, active, head, base, rebase, passed, authKind,
                 authCommit, checkFail, overrode, rounds, rev, main, held,
                 goodEnds, nextOpens, mergedAt, nextId>>

InternalFor(c) ==
  StartInternal(c) \/ StartPerson(c) \/ LinkStep(c)
  \/ FinishAgentNoCommit(c) \/ FinishAgentCommit(c)
  \/ FinishExecPass(c) \/ FinishExecFail(c)
  \/ FinishReviewClean(c) \/ FinishReviewMajor(c)
  \/ MergeConflict(c) \/ MergeCheckPass(c) \/ MergeCheckFail(c)
  \/ MergeFailRework(c) \/ MergeDo(c)

NextInternal == \E c \in Chains : InternalFor(c)

NextPerson ==
  \/ \E c \in Chains :
       PersonApprove(c) \/ PersonReply(c) \/ PersonAccept(c)
       \/ PersonOverride(c) \/ PersonClose(c)

Next == NextInternal \/ NextPerson \/ Crash

Spec == Init /\ [][Next]_vars
       /\ \A c \in Chains : SF_vars(InternalFor(c))

----------------------------------------------------------------------
(* What the design promises. *)

\* 1. Nothing merges unless the project's checks passed on exactly the merged
\*    content, or a person went past a failed check on exactly that content.
CheckedOnMain ==
  \A c \in Chains :
    mergedAt[c] # NONE =>
      (mergedAt[c] \in passed) \/ overrode[c]

\* 2a. A chain has at most one running link.
OneLinkRunning ==
  \A c \in Chains :
    active[c] = IF phase[c] = "running" THEN {pos[c]} ELSE {}

\* 2b. One end of a link opens at most one next link, across crashes too.
OneOpenPerEnd ==
  \A c \in Chains : nextOpens[c] <= goodEnds[c]

\* 3. Nothing merges on a review or a person's approval given for an older
\*    commit.
FreshApproval ==
  \A c \in Chains :
    (phase[c] = "merging" \/ phase[c] = "done")
    /\ authKind[c] \in {"review", "person", "accept"}
      => authCommit[c] = head[c]

\* 4. A chain whose links do not stay silent ends, or waits for a person.
\*    From every point it eventually ends or waits again: it cannot settle
\*    into running or merging forever. Fairness is stated in Spec: strong
\*    fairness of every internal step, and finitely many crashes. Person
\*    actions and closing are not forced, so a chain may wait forever for a
\*    person.
Liveness == \A c \in Chains :
  [](<>(phase[c] \in {"done", "pending", "closed"}))

\* 5. A chain between two links holds no place in a queue. Only the running
\*    agent or exec link holds one.
NoPlaceBetweenLinks ==
  \A c \in Chains :
    BetweenLinks(c) => ~held[c]

\* A queue never holds more than its places.
QueueCap ==
  \A q \in DOMAIN Cap : Places(q) <= Cap[q]

========================================================================
