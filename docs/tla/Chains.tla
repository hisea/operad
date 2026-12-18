---------------------------- MODULE Chains ----------------------------
(* A model of chains of task kinds (docs/backlog/task-kinds.md), built on
   ADR 0002 D3, D5, D6 and D8, with the rules settled on 2026-12-18.

   A chain is a fixed sequence of links. Each link is an agent, exec or
   person link. The chain has one worktree branch and one head commit. A
   link that ends well opens the next link in the same atomic step.

   Rework:
   - A person's reply at a person link goes to the nearest earlier agent link
     (changes:false included, so a plan can be redone). A failed exec link,
     a review with major findings, a failed merge check and a merge conflict
     go only to the nearest change-capable agent link.
   - Automatic returns (exec failure, review major, failed merge check,
     merge conflict) count rounds against one chain bound. A person's reply
     does not count a round and resets rounds to zero.
   - No target or rounds used up: wait for a person. The chain waits in
     pending with the reason.

   The person can act at any time: Done stops a running link, skips the
   links not yet run, and goes to merge at the present commit; Close stops
   the link and never writes main; Reply goes to a running agent link and
   the link goes on, or stops a running exec/review link and goes back as a
   person's reply. A stopped link leaves no commit. A reply to a queued
   chain changes neither its state nor its rounds. A reply to a pending
   chain after rounds ran out is allowed and resets the rounds.

   Merge is not a link: it runs the project's checks on the exact merged
   content and writes main, and marking the chain done is separate so a
   crash between them recovers without a second merge.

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
  MaxRounds,     \* automatic returns before a chain waits for a person
  MaxRev,        \* bound on branch commits (the model is finite)
  MaxSteps,      \* link progress steps (a crash can lose them)
  MaxCrashes,    \* crashes allowed in one run (fairness: finitely many)
  MaxEvents,     \* cap on the ghost link-event counters
  MaxPersonActs  \* person actions allowed in one run (fairness: finitely many)

VARIABLES phase, pos, active, work, head, base, rebase, passed,
          authKind, authCommit, checkFail, overrode, rounds, rev, main,
          held, goodEnds, nextOpens, mergedAt, nextId, crashBudget,
          waitWhy, reviewMajor, majorOK, personBudget

NONE == -1
InitialMain == 0
Pair(a, b) == ((a + b) * (a + b + 1)) \div 2 + b
Bump(x) == IF x < MaxEvents THEN x + 1 ELSE MaxEvents
vars == <<phase, pos, active, work, head, base, rebase, passed,
          authKind, authCommit, checkFail, overrode, rounds, rev, main,
          held, goodEnds, nextOpens, mergedAt, nextId, crashBudget,
          waitWhy, reviewMajor, majorOK, personBudget>>

KindAt(c, j) == Kinds[ChainDefs[c][j]]
CurrentKind(c) == KindAt(c, pos[c])
CanChange(k) == k.type = "agent" /\ k.changes /\ ~k.review
IsAgentLink(k) == k.type = "agent" /\ ~k.review
HasChanges(c) == head[c] # base[c]
BetweenLinks(c) == phase[c] = "queued" /\ active[c] = {}

Places(q) == Cardinality({c \in Chains : held[c] /\ CurrentKind(c).queue = q})

\* The exact content a merge of c would write now.
MergedContent(c) ==
  IF base[c] = main
  THEN head[c]
  ELSE 1000 + Pair(head[c], main)

\* Nearest earlier agent link (changes:false included) strictly before k.
NearestEarlierAgentSet(c, k) ==
  {j \in 1..(k - 1) :
     IsAgentLink(KindAt(c, j)) /\
     \A i \in (j + 1)..(k - 1) : ~IsAgentLink(KindAt(c, i))}

\* Nearest earlier change-capable agent link strictly before k.
NearestBeforeSet(c, k) ==
  {j \in 1..(k - 1) :
     CanChange(KindAt(c, j)) /\
     \A i \in (j + 1)..(k - 1) : ~CanChange(KindAt(c, i))}

\* Nearest change-capable agent link at or before k; merge failures use this.
NearestAtSet(c, k) ==
  {j \in 1..k :
     CanChange(KindAt(c, j)) /\
     \A i \in (j + 1)..k : ~CanChange(KindAt(c, i))}

\* Nearest agent link (changes:false included) at or before k.
NearestAtAgentSet(c, k) ==
  {j \in 1..k :
     IsAgentLink(KindAt(c, j)) /\
     \A i \in (j + 1)..k : ~IsAgentLink(KindAt(c, i))}

\* No link after k may change files.
NoChangeAfter(c, k) ==
  \A i \in (k + 1)..Len(ChainDefs[c]) : ~CanChange(KindAt(c, i))

\* The chain has a person link after every link that may change files.
HasMergePerson(c) ==
  \E j \in 1..Len(ChainDefs[c]) :
    KindAt(c, j).type = "person" /\ NoChangeAfter(c, j)

\* Where a person's reply goes from a pending chain.
TargetForPending(c) ==
  IF waitWhy[c] = "person"
  THEN NearestEarlierAgentSet(c, pos[c])
  ELSE IF waitWhy[c] \in {"execFail", "reviewMajor"}
  THEN NearestBeforeSet(c, pos[c])
  ELSE IF waitWhy[c] \in {"mergeConflict", "mergeFail"}
  THEN NearestAtSet(c, pos[c])
  ELSE NearestEarlierAgentSet(c, pos[c])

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
  /\ overrode = [c \in Chains |-> NONE]
  /\ rounds = [c \in Chains |-> 0]
  /\ rev = [c \in Chains |-> 0]
  /\ main = InitialMain
  /\ held = [c \in Chains |-> FALSE]
  /\ goodEnds = [c \in Chains |-> 0]
  /\ nextOpens = [c \in Chains |-> 0]
  /\ mergedAt = [c \in Chains |-> NONE]
  /\ nextId = 1
  /\ crashBudget = MaxCrashes
  /\ waitWhy = [c \in Chains |-> "none"]
  /\ reviewMajor = [c \in Chains |-> NONE]
  /\ majorOK = [c \in Chains |-> NONE]
  /\ personBudget = MaxPersonActs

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
  /\ waitWhy' = [waitWhy EXCEPT ![c] = "none"]

\* Open the next link without discarding a merge approval from a person.
OpenNextKeepAuth(c) ==
  /\ pos' = [pos EXCEPT ![c] = pos[c] + 1]
  /\ phase' = [phase EXCEPT ![c] = "queued"]
  /\ active' = [active EXCEPT ![c] = {}]
  /\ held' = [held EXCEPT ![c] = FALSE]
  /\ work' = [work EXCEPT ![c] = 0]
  /\ goodEnds' = [goodEnds EXCEPT ![c] = Bump(@)]
  /\ nextOpens' = [nextOpens EXCEPT ![c] = Bump(@)]
  /\ waitWhy' = [waitWhy EXCEPT ![c] = "none"]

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
  /\ waitWhy' = [waitWhy EXCEPT ![c] = "none"]

EndLastAutoKeepAuth(c) ==
  /\ pos' = pos
  /\ phase' = [phase EXCEPT ![c] = IF HasChanges(c) THEN "merging" ELSE "done"]
  /\ active' = [active EXCEPT ![c] = {}]
  /\ held' = [held EXCEPT ![c] = FALSE]
  /\ work' = [work EXCEPT ![c] = 0]
  /\ goodEnds' = [goodEnds EXCEPT ![c] = Bump(@)]
  /\ nextOpens' = nextOpens
  /\ waitWhy' = [waitWhy EXCEPT ![c] = "none"]

EndLastReview(c) ==
  /\ pos' = pos
  /\ phase' = [phase EXCEPT ![c] = IF HasChanges(c) THEN "merging" ELSE "done"]
  /\ active' = [active EXCEPT ![c] = {}]
  /\ held' = [held EXCEPT ![c] = FALSE]
  /\ work' = [work EXCEPT ![c] = 0]
  /\ goodEnds' = [goodEnds EXCEPT ![c] = Bump(@)]
  /\ nextOpens' = nextOpens
  /\ authKind' = [authKind EXCEPT
                    ![c] = IF authKind[c] = "person" THEN "person" ELSE "review"]
  /\ authCommit' = [authCommit EXCEPT ![c] = head[c]]
  /\ waitWhy' = [waitWhy EXCEPT ![c] = "none"]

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
  /\ waitWhy' = [waitWhy EXCEPT ![c] = "none"]

\* Return to link j with rb; newRounds is the resulting round count and
\* newWhy records whether an automatic return or a person reply sent it back.
QueueAt(c, j, rb, newRounds, newWhy) ==
  /\ pos' = [pos EXCEPT ![c] = j]
  /\ phase' = [phase EXCEPT ![c] = "queued"]
  /\ active' = [active EXCEPT ![c] = {}]
  /\ held' = [held EXCEPT ![c] = FALSE]
  /\ work' = [work EXCEPT ![c] = 0]
  /\ rebase' = [rebase EXCEPT ![c] = rb]
  /\ rounds' = [rounds EXCEPT ![c] = newRounds]
  /\ authKind' = [authKind EXCEPT ![c] = "none"]
  /\ authCommit' = [authCommit EXCEPT ![c] = NONE]
  /\ checkFail' = [checkFail EXCEPT ![c] = "none"]
  /\ overrode' = [overrode EXCEPT ![c] = NONE]
  /\ waitWhy' = [waitWhy EXCEPT ![c] = newWhy]
  /\ reviewMajor' = [reviewMajor EXCEPT ![c] = NONE]
  /\ majorOK' = [majorOK EXCEPT ![c] = NONE]

ToPending(c, why) ==
  /\ phase' = [phase EXCEPT ![c] = "pending"]
  /\ active' = [active EXCEPT ![c] = {}]
  /\ held' = [held EXCEPT ![c] = FALSE]
  /\ work' = [work EXCEPT ![c] = 0]
  /\ authKind' = [authKind EXCEPT ![c] = "none"]
  /\ authCommit' = [authCommit EXCEPT ![c] = NONE]
  /\ overrode' = [overrode EXCEPT ![c] = NONE]
  /\ waitWhy' = [waitWhy EXCEPT ![c] = why]

\* ---------- links and queues ----------

StartInternal(c) ==
  /\ phase[c] = "queued"
  /\ CurrentKind(c).type # "person"
  /\ Places(CurrentKind(c).queue) < Cap[CurrentKind(c).queue]
  /\ phase' = [phase EXCEPT ![c] = "running"]
  /\ active' = [active EXCEPT ![c] = {pos[c]}]
  /\ held' = [held EXCEPT ![c] = TRUE]
  /\ work' = [work EXCEPT ![c] = 0]
  /\ waitWhy' = [waitWhy EXCEPT ![c] = "none"]
  /\ UNCHANGED <<pos, head, base, rebase, passed, authKind, authCommit,
                 checkFail, overrode, rounds, rev, main, goodEnds, nextOpens,
                 mergedAt, nextId, crashBudget, reviewMajor, majorOK,
                 personBudget>>

StartPerson(c) ==
  /\ phase[c] = "queued"
  /\ CurrentKind(c).type = "person"
  /\ phase' = [phase EXCEPT ![c] = "pending"]
  /\ active' = [active EXCEPT ![c] = {}]
  /\ held' = [held EXCEPT ![c] = FALSE]
  /\ work' = [work EXCEPT ![c] = 0]
  /\ waitWhy' = [waitWhy EXCEPT ![c] = "person"]
  /\ UNCHANGED <<pos, head, base, rebase, passed, authKind, authCommit,
                 checkFail, overrode, rounds, rev, main, goodEnds, nextOpens,
                 mergedAt, nextId, crashBudget, reviewMajor, majorOK,
                 personBudget>>

LinkStep(c) ==
  /\ phase[c] = "running"
  /\ work[c] < MaxSteps
  /\ work' = [work EXCEPT ![c] = @ + 1]
  /\ UNCHANGED <<phase, pos, active, head, base, rebase, passed, authKind,
                 authCommit, checkFail, overrode, rounds, rev, main, held,
                 goodEnds, nextOpens, mergedAt, nextId, crashBudget, waitWhy,
                 reviewMajor, majorOK, personBudget>>

\* An agent link waits for the person and goes on when answered.
AgentQuestion(c) ==
  /\ phase[c] = "running"
  /\ IsAgentLink(CurrentKind(c))
  /\ phase' = [phase EXCEPT ![c] = "pending"]
  /\ active' = [active EXCEPT ![c] = {}]
  /\ held' = [held EXCEPT ![c] = FALSE]
  /\ work' = [work EXCEPT ![c] = 0]
  /\ waitWhy' = [waitWhy EXCEPT ![c] = "question"]
  /\ UNCHANGED <<pos, head, base, rebase, passed, authKind, authCommit,
                 checkFail, overrode, rounds, rev, main, goodEnds, nextOpens,
                 mergedAt, nextId, crashBudget, reviewMajor, majorOK,
                 personBudget>>

\* An agent link that may change files commits, or changes nothing.
FinishAgentNoCommit(c) ==
  /\ phase[c] = "running"
  /\ IsAgentLink(CurrentKind(c))
  /\ work[c] = MaxSteps
  /\ ~rebase[c]
  /\ \/ ( /\ pos[c] < Len(ChainDefs[c]) /\ OpenNextKeepAuth(c)
          /\ UNCHANGED <<head, base, rebase, passed, authKind, authCommit,
                         checkFail, overrode, rounds, rev, main, mergedAt,
                         nextId, crashBudget, reviewMajor, majorOK,
                         personBudget>> )
     \/ ( /\ pos[c] = Len(ChainDefs[c]) /\ EndLastAutoKeepAuth(c)
          /\ UNCHANGED <<head, base, rebase, passed, authKind, authCommit,
                         checkFail, overrode, rounds, rev, main, mergedAt,
                         nextId, crashBudget, reviewMajor, majorOK,
                         personBudget>> )

FinishAgentCommit(c) ==
  /\ phase[c] = "running"
  /\ IsAgentLink(CurrentKind(c))
  /\ CurrentKind(c).changes
  /\ work[c] = MaxSteps
  /\ rev[c] < MaxRev
  /\ head' = [head EXCEPT ![c] = nextId]
  /\ nextId' = nextId + 1
  /\ rev' = [rev EXCEPT ![c] = @ + 1]
  /\ base' = [base EXCEPT ![c] = IF rebase[c] THEN main ELSE base[c]]
  /\ rebase' = [rebase EXCEPT ![c] = FALSE]
  /\ checkFail' = [checkFail EXCEPT ![c] = "none"]
  /\ overrode' = [overrode EXCEPT ![c] = NONE]
  /\ reviewMajor' = [reviewMajor EXCEPT ![c] = NONE]
  /\ majorOK' = [majorOK EXCEPT ![c] = NONE]
  /\ \/ ( /\ pos[c] < Len(ChainDefs[c]) /\ OpenNext(c)
          /\ UNCHANGED <<passed, rounds, main, mergedAt, crashBudget,
                         personBudget>> )
     \/ ( /\ pos[c] = Len(ChainDefs[c]) /\ EndLastAuto(c)
          /\ UNCHANGED <<passed, rounds, main, mergedAt, crashBudget,
                         personBudget>> )

FinishExecPass(c) ==
  /\ phase[c] = "running"
  /\ CurrentKind(c).type = "exec"
  /\ work[c] = MaxSteps
  /\ passed' = IF CurrentKind(c).checks THEN passed \cup {head[c]} ELSE passed
  /\ checkFail' = IF CurrentKind(c).checks
                  THEN [checkFail EXCEPT ![c] = "none"] ELSE checkFail
  /\ overrode' = IF CurrentKind(c).checks
                 THEN [overrode EXCEPT ![c] = NONE] ELSE overrode
  /\ \/ ( /\ pos[c] < Len(ChainDefs[c]) /\ OpenNextKeepAuth(c)
          /\ UNCHANGED <<head, base, rebase, authKind, authCommit, rounds,
                         rev, main, mergedAt, nextId, crashBudget,
                         reviewMajor, majorOK, personBudget>> )
     \/ ( /\ pos[c] = Len(ChainDefs[c]) /\ EndLastAutoKeepAuth(c)
          /\ UNCHANGED <<head, base, rebase, authKind, authCommit, rounds,
                         rev, main, mergedAt, nextId, crashBudget,
                         reviewMajor, majorOK, personBudget>> )

FinishExecFail(c) ==
  /\ phase[c] = "running"
  /\ CurrentKind(c).type = "exec"
  /\ work[c] = MaxSteps
  /\ \/ ( /\ NearestBeforeSet(c, pos[c]) # {}
          /\ rounds[c] < MaxRounds
          /\ QueueAt(c, CHOOSE j \in NearestBeforeSet(c, pos[c]) : TRUE,
                     FALSE, rounds[c] + 1, "autoReturn")
          /\ UNCHANGED <<head, base, passed, rev, main, goodEnds,
                         nextOpens, mergedAt, nextId, crashBudget,
                         personBudget>> )
     \/ ( /\ (NearestBeforeSet(c, pos[c]) = {} \/ rounds[c] >= MaxRounds)
          /\ checkFail' = IF CurrentKind(c).checks
                          THEN [checkFail EXCEPT ![c] = "head"] ELSE checkFail
          /\ ToPending(c, "execFail")
          /\ UNCHANGED <<pos, head, base, rebase, passed, rounds, rev,
                         main, goodEnds, nextOpens, mergedAt, nextId,
                         crashBudget, reviewMajor, majorOK, personBudget>> )

FinishReviewClean(c) ==
  /\ phase[c] = "running"
  /\ CurrentKind(c).review
  /\ work[c] = MaxSteps
  /\ reviewMajor' = [reviewMajor EXCEPT ![c] = NONE]
  /\ majorOK' = [majorOK EXCEPT ![c] = NONE]
  /\ \/ ( /\ pos[c] < Len(ChainDefs[c]) /\ OpenNextKeepAuth(c)
          /\ UNCHANGED <<head, base, rebase, passed, authKind, authCommit,
                         checkFail, overrode, rounds, rev, main, mergedAt,
                         nextId, crashBudget, personBudget>> )
     \/ ( /\ pos[c] = Len(ChainDefs[c]) /\ EndLastReview(c)
          /\ UNCHANGED <<head, base, rebase, passed, checkFail, overrode,
                         rounds, rev, main, mergedAt, nextId, crashBudget,
                         personBudget>> )

FinishReviewMajor(c) ==
  /\ phase[c] = "running"
  /\ CurrentKind(c).review
  /\ work[c] = MaxSteps
  /\ \/ ( /\ NearestBeforeSet(c, pos[c]) # {}
          /\ rounds[c] < MaxRounds
          /\ QueueAt(c, CHOOSE j \in NearestBeforeSet(c, pos[c]) : TRUE,
                     FALSE, rounds[c] + 1, "autoReturn")
          /\ UNCHANGED <<head, base, passed, rev, main, goodEnds,
                         nextOpens, mergedAt, nextId, crashBudget,
                         personBudget>> )
     \/ ( /\ (NearestBeforeSet(c, pos[c]) = {} \/ rounds[c] >= MaxRounds)
          /\ reviewMajor' = [reviewMajor EXCEPT ![c] = head[c]]
          /\ majorOK' = [majorOK EXCEPT ![c] = NONE]
          /\ ToPending(c, "reviewMajor")
          /\ UNCHANGED <<pos, head, base, rebase, passed, checkFail, rounds,
                         rev, main, goodEnds, nextOpens, mergedAt, nextId,
                         crashBudget, personBudget>> )

\* ---------- the person ----------

PersonApprove(c) ==
  /\ personBudget > 0
  /\ personBudget' = personBudget - 1
  /\ phase[c] = "pending"
  /\ CurrentKind(c).type = "person"
  /\ waitWhy[c] = "person"
  /\ \/ ( /\ pos[c] < Len(ChainDefs[c]) /\ NoChangeAfter(c, pos[c])
          /\ OpenNextKeepAuth(c)
          /\ authKind' = [authKind EXCEPT
                           ![c] = IF HasChanges(c) THEN "person" ELSE "none"]
          /\ authCommit' = [authCommit EXCEPT
                             ![c] = IF HasChanges(c) THEN head[c] ELSE NONE]
          /\ UNCHANGED <<head, base, rebase, passed, checkFail, overrode,
                         rounds, rev, main, mergedAt, nextId, crashBudget,
                         reviewMajor, majorOK>> )
     \/ ( /\ pos[c] < Len(ChainDefs[c]) /\ ~NoChangeAfter(c, pos[c])
          /\ OpenNext(c)
          /\ UNCHANGED <<head, base, rebase, passed, checkFail, overrode,
                         rounds, rev, main, mergedAt, nextId, crashBudget,
                         reviewMajor, majorOK>> )
     \/ ( /\ pos[c] = Len(ChainDefs[c])
          /\ EndLastPerson(c)
          /\ UNCHANGED <<head, base, rebase, passed, checkFail, overrode,
                         rounds, rev, main, mergedAt, nextId, crashBudget,
                         reviewMajor, majorOK>> )

PersonReply(c) ==
  /\ personBudget > 0
  /\ personBudget' = personBudget - 1
  /\ \/ \* A queued chain has not started: reply changes neither state nor rounds.
        ( /\ phase[c] = "queued"
          /\ UNCHANGED <<phase, pos, active, work, head, base, rebase,
                         passed, authKind, authCommit, checkFail, overrode,
                         rounds, rev, main, held, goodEnds, nextOpens,
                         mergedAt, nextId, crashBudget, waitWhy,
                         reviewMajor, majorOK>> )
     \/ \* Running link.
        ( /\ phase[c] = "running"
          /\ \/ \* Running agent link: the reply goes to it and it goes on.
                ( /\ IsAgentLink(CurrentKind(c))
                  /\ rounds' = [rounds EXCEPT ![c] = 0]
                  /\ UNCHANGED <<phase, pos, active, work, head, base, rebase,
                                 passed, authKind, authCommit, checkFail,
                                 overrode, rev, main, held, goodEnds,
                                 nextOpens, mergedAt, nextId, crashBudget,
                                 waitWhy, reviewMajor, majorOK>> )
             \/ \* Running exec or review: stop it, go back as a person reply.
                ( /\ (CurrentKind(c).type = "exec" \/ CurrentKind(c).review)
                  /\ \/ ( /\ NearestEarlierAgentSet(c, pos[c]) # {}
                          /\ QueueAt(c,
                               CHOOSE j \in NearestEarlierAgentSet(c, pos[c]) : TRUE,
                               FALSE, 0, "personReturn")
                          /\ UNCHANGED <<head, base, passed, rev, main,
                                         goodEnds, nextOpens, mergedAt,
                                         nextId, crashBudget>> )
                     \/ ( /\ NearestEarlierAgentSet(c, pos[c]) = {}
                          /\ rounds' = [rounds EXCEPT ![c] = 0]
                          /\ ToPending(c, "person")
                          /\ UNCHANGED <<pos, head, base, rebase, passed,
                                         checkFail, rev, main, goodEnds,
                                         nextOpens, mergedAt, nextId,
                                         crashBudget, reviewMajor, majorOK>> ) ) )
     \/ \* Pending chain.
        ( /\ phase[c] = "pending"
          /\ rounds' = [rounds EXCEPT ![c] = 0]
          /\ \/ ( /\ waitWhy[c] = "question"
                  /\ IsAgentLink(CurrentKind(c))
                  /\ QueueAt(c, pos[c], rebase[c], 0, "questionReturn")
                  /\ UNCHANGED <<head, base, passed, rev, main, goodEnds,
                                 nextOpens, mergedAt, nextId, crashBudget>> )
             \/ ( /\ waitWhy[c] # "question"
                  /\ \/ ( /\ TargetForPending(c) # {}
                          /\ QueueAt(c,
                               CHOOSE j \in TargetForPending(c) : TRUE,
                               base[c] # main, 0,
                               IF base[c] # main THEN "personRebaseReturn"
                               ELSE "personReturn")
                          /\ UNCHANGED <<head, base, passed, rev, main,
                                         goodEnds, nextOpens, mergedAt,
                                         nextId, crashBudget>> )
                     \/ ( /\ TargetForPending(c) = {}
                          /\ UNCHANGED <<phase, pos, active, work, head, base,
                                         rebase, passed, authKind, authCommit,
                                         checkFail, overrode, rev, main, held,
                                         goodEnds, nextOpens, mergedAt, nextId,
                                         crashBudget, waitWhy, reviewMajor,
                                         majorOK>> ) ) )
     \/ \* Merge in progress before main is written: stop it and go back.
        ( /\ phase[c] = "merging"
          /\ \/ ( /\ NearestAtAgentSet(c, pos[c]) # {}
                  /\ QueueAt(c,
                       CHOOSE j \in NearestAtAgentSet(c, pos[c]) : TRUE,
                       base[c] # main, 0,
                       IF base[c] # main THEN "personRebaseReturn"
                       ELSE "personReturn")
                  /\ UNCHANGED <<head, base, passed, rev, main, goodEnds,
                                 nextOpens, mergedAt, nextId, crashBudget>> )
             \/ ( /\ NearestAtAgentSet(c, pos[c]) = {}
                  /\ rounds' = [rounds EXCEPT ![c] = 0]
                  /\ ToPending(c, "person")
                  /\ UNCHANGED <<pos, head, base, rebase, passed, checkFail,
                                 rev, main, goodEnds, nextOpens, mergedAt,
                                 nextId, crashBudget, reviewMajor, majorOK>> ) )

\* Accept ends the chain at the current head commit. It cancels a running
\* link, and it goes past the failed check only when that failure was on the
\* exact content being accepted.
PersonAccept(c) ==
  /\ personBudget > 0
  /\ personBudget' = personBudget - 1
  /\ phase[c] \in {"queued", "running", "pending", "merging"}
  /\ pos' = pos
  /\ active' = [active EXCEPT ![c] = {}]
  /\ held' = [held EXCEPT ![c] = FALSE]
  /\ work' = [work EXCEPT ![c] = 0]
  /\ phase' = [phase EXCEPT ![c] = IF HasChanges(c) THEN "merging" ELSE "done"]
  /\ authKind' = [authKind EXCEPT ![c] = IF HasChanges(c) THEN "accept" ELSE "none"]
  /\ authCommit' = [authCommit EXCEPT ![c] = IF HasChanges(c) THEN head[c] ELSE NONE]
  /\ rebase' = [rebase EXCEPT ![c] = FALSE]
  /\ waitWhy' = [waitWhy EXCEPT ![c] = "none"]
  /\ majorOK' = [majorOK EXCEPT ![c] =
                   IF reviewMajor[c] = head[c] THEN head[c] ELSE majorOK[c]]
  /\ UNCHANGED <<head, base, passed, checkFail, overrode, rounds, rev, main,
                 goodEnds, nextOpens, mergedAt, nextId, crashBudget,
                 reviewMajor>>

\* The person confirms going past a failed check on exactly this merged content.
PersonOverride(c) ==
  /\ personBudget > 0
  /\ personBudget' = personBudget - 1
  /\ phase[c] \in {"pending", "merging"}
  /\ mergedAt[c] = NONE
  /\ ( (phase[c] = "pending" /\ checkFail[c] = "merge")
      \/ (phase[c] = "merging" /\
          (checkFail[c] = "merge" \/
           (checkFail[c] = "head" /\ base[c] = main))) )
  /\ overrode[c] # MergedContent(c)
  /\ overrode' = [overrode EXCEPT ![c] = MergedContent(c)]
  /\ checkFail' = [checkFail EXCEPT ![c] = "none"]
  /\ UNCHANGED <<phase, pos, active, work, head, base, rebase, passed,
                 authKind, authCommit, rounds, rev, main, held,
                 goodEnds, nextOpens, mergedAt, nextId, crashBudget, waitWhy,
                 reviewMajor, majorOK>>

\* The person explicitly confirms going past a review's major for this commit.
PersonConfirmMajor(c) ==
  /\ personBudget > 0
  /\ personBudget' = personBudget - 1
  /\ phase[c] \in {"pending", "merging"}
  /\ reviewMajor[c] = head[c]
  /\ reviewMajor[c] # NONE
  /\ majorOK[c] # head[c]
  /\ majorOK' = [majorOK EXCEPT ![c] = head[c]]
  /\ UNCHANGED <<phase, pos, active, work, head, base, rebase, passed,
                 authKind, authCommit, checkFail, overrode, rounds, rev, main,
                 held, goodEnds, nextOpens, mergedAt, nextId, crashBudget,
                 waitWhy, reviewMajor>>

PersonClose(c) ==
  /\ personBudget > 0
  /\ personBudget' = personBudget - 1
  /\ phase[c] \in {"queued", "running", "pending", "merging"}
  /\ phase' = [phase EXCEPT ![c] = "closed"]
  /\ active' = [active EXCEPT ![c] = {}]
  /\ held' = [held EXCEPT ![c] = FALSE]
  /\ work' = [work EXCEPT ![c] = 0]
  /\ rebase' = [rebase EXCEPT ![c] = FALSE]
  /\ authKind' = [authKind EXCEPT ![c] = "none"]
  /\ authCommit' = [authCommit EXCEPT ![c] = NONE]
  /\ overrode' = [overrode EXCEPT ![c] = NONE]
  /\ waitWhy' = [waitWhy EXCEPT ![c] = "none"]
  /\ reviewMajor' = [reviewMajor EXCEPT ![c] = NONE]
  /\ majorOK' = [majorOK EXCEPT ![c] = NONE]
  /\ UNCHANGED <<pos, head, base, passed, checkFail, rounds, rev, main,
                 goodEnds, nextOpens, mergedAt, nextId, crashBudget>>

\* ---------- merge (not a link) ----------

MergeConflict(c) ==
  /\ phase[c] = "merging"
  /\ mergedAt[c] = NONE
  /\ base[c] # main
  /\ \/ ( /\ NearestAtSet(c, pos[c]) # {}
          /\ rounds[c] < MaxRounds
          /\ QueueAt(c, CHOOSE j \in NearestAtSet(c, pos[c]) : TRUE,
                     TRUE, rounds[c] + 1, "autoReturn")
          /\ UNCHANGED <<head, base, passed, rev, main, goodEnds, nextOpens,
                         mergedAt, nextId, crashBudget, personBudget>> )
     \/ ( /\ (NearestAtSet(c, pos[c]) = {} \/ rounds[c] >= MaxRounds)
          /\ reviewMajor' = [reviewMajor EXCEPT ![c] = NONE]
          /\ majorOK' = [majorOK EXCEPT ![c] = NONE]
          /\ ToPending(c, "mergeConflict")
          /\ UNCHANGED <<pos, head, base, rebase, passed, checkFail, rounds,
                         rev, main, goodEnds, nextOpens, mergedAt, nextId,
                         crashBudget, personBudget>> )

MergeCheckPass(c) ==
  /\ phase[c] = "merging"
  /\ mergedAt[c] = NONE
  /\ MergedContent(c) \notin passed
  /\ passed' = passed \cup {MergedContent(c)}
  /\ checkFail' = [checkFail EXCEPT ![c] = "none"]
  /\ overrode' = [overrode EXCEPT ![c] = NONE]
  /\ UNCHANGED <<phase, pos, active, work, head, base, rebase, authKind,
                 authCommit, rounds, rev, main, held, goodEnds, nextOpens,
                 mergedAt, nextId, crashBudget, waitWhy, reviewMajor,
                 majorOK, personBudget>>

MergeCheckFail(c) ==
  /\ phase[c] = "merging"
  /\ mergedAt[c] = NONE
  /\ MergedContent(c) \notin passed
  /\ checkFail[c] # "merge"
  /\ checkFail' = [checkFail EXCEPT ![c] = "merge"]
  /\ overrode' = [overrode EXCEPT ![c] = NONE]
  /\ UNCHANGED <<phase, pos, active, work, head, base, rebase, passed,
                 authKind, authCommit, rounds, rev, main, held, goodEnds,
                 nextOpens, mergedAt, nextId, crashBudget, waitWhy,
                 reviewMajor, majorOK, personBudget>>

MergeFailRework(c) ==
  /\ phase[c] = "merging"
  /\ mergedAt[c] = NONE
  /\ checkFail[c] = "merge"
  /\ overrode[c] # MergedContent(c)
  /\ \/ ( /\ NearestAtSet(c, pos[c]) # {}
          /\ rounds[c] < MaxRounds
          /\ QueueAt(c, CHOOSE j \in NearestAtSet(c, pos[c]) : TRUE,
                     base[c] # main, rounds[c] + 1, "autoReturn")
          /\ UNCHANGED <<head, base, passed, rev, main, goodEnds,
                         nextOpens, mergedAt, nextId, crashBudget,
                         personBudget>> )
     \/ ( /\ (NearestAtSet(c, pos[c]) = {} \/ rounds[c] >= MaxRounds)
          /\ ToPending(c, "mergeFail")
          /\ UNCHANGED <<pos, head, base, rebase, passed, checkFail, rounds,
                         rev, main, goodEnds, nextOpens, mergedAt, nextId,
                         crashBudget, reviewMajor, majorOK, personBudget>> )

\* Write main once for the exact checked content (or the confirmed failure).
MergeWrite(c) ==
  /\ phase[c] = "merging"
  /\ mergedAt[c] = NONE
  /\ (MergedContent(c) \in passed \/ MergedContent(c) = overrode[c])
  /\ (reviewMajor[c] # head[c] \/ majorOK[c] = head[c])
  /\ (authKind[c] = "none" \/ authCommit[c] = head[c])
  /\ main' = MergedContent(c)
  /\ mergedAt' = [mergedAt EXCEPT ![c] = MergedContent(c)]
  /\ phase' = [phase EXCEPT ![c] = "landed"]
  /\ active' = [active EXCEPT ![c] = {}]
  /\ held' = [held EXCEPT ![c] = FALSE]
  /\ work' = [work EXCEPT ![c] = 0]
  /\ waitWhy' = [waitWhy EXCEPT ![c] = "none"]
  /\ checkFail' = [d \in Chains |->
                    IF d = c THEN checkFail[d]
                    ELSE IF phase[d] = "merging" \/ phase[d] = "pending"
                         THEN "none" ELSE checkFail[d]]
  /\ overrode' = [d \in Chains |->
                    IF d = c THEN overrode[d]
                    ELSE IF phase[d] = "merging" \/ phase[d] = "pending"
                         THEN NONE ELSE overrode[d]]
  /\ UNCHANGED <<pos, head, base, rebase, passed, authKind, authCommit,
                 rounds, rev, goodEnds, nextOpens, nextId, crashBudget,
                 reviewMajor, majorOK, personBudget>>

\* Mark done without writing main again; safe after a crash in landed.
MergeMarkDone(c) ==
  /\ phase[c] = "landed"
  /\ mergedAt[c] # NONE
  /\ phase' = [phase EXCEPT ![c] = "done"]
  /\ active' = [active EXCEPT ![c] = {}]
  /\ held' = [held EXCEPT ![c] = FALSE]
  /\ work' = [work EXCEPT ![c] = 0]
  /\ waitWhy' = [waitWhy EXCEPT ![c] = "none"]
  /\ UNCHANGED <<pos, head, base, rebase, passed, authKind, authCommit,
                 checkFail, overrode, rounds, rev, main, goodEnds, nextOpens,
                 mergedAt, nextId, crashBudget, reviewMajor, majorOK,
                 personBudget>>

\* ---------- a crash and restart ----------
(* Durable chain state is kept. Progress inside a running link is lost: an
   exec link runs again from the start, and an agent link resumes its saved
   session and reaches its end again. Crashes are bounded to model the
   fairness assumption that they happen only finitely often. A landing chain
   stays landed with its merged content recorded, so restart marks it done
   and never merges it again. *)
Crash ==
  /\ crashBudget > 0
  /\ crashBudget' = crashBudget - 1
  /\ work' = [c \in Chains |-> IF phase[c] = "running" THEN 0 ELSE work[c]]
  /\ UNCHANGED <<phase, pos, active, head, base, rebase, passed, authKind,
                 authCommit, checkFail, overrode, rounds, rev, main, held,
                 goodEnds, nextOpens, mergedAt, nextId, waitWhy, reviewMajor,
                 majorOK, personBudget>>

InternalFor(c) ==
  StartInternal(c) \/ StartPerson(c) \/ LinkStep(c) \/ AgentQuestion(c)
  \/ FinishAgentNoCommit(c) \/ FinishAgentCommit(c)
  \/ FinishExecPass(c) \/ FinishExecFail(c)
  \/ FinishReviewClean(c) \/ FinishReviewMajor(c)
  \/ MergeConflict(c) \/ MergeCheckPass(c) \/ MergeCheckFail(c)
  \/ MergeFailRework(c) \/ MergeWrite(c) \/ MergeMarkDone(c)

NextInternal == \E c \in Chains : InternalFor(c)

NextPerson ==
  /\ personBudget > 0
  /\ \E c \in Chains :
       PersonApprove(c) \/ PersonReply(c) \/ PersonAccept(c)
       \/ PersonOverride(c) \/ PersonConfirmMajor(c) \/ PersonClose(c)

Next == NextInternal \/ NextPerson \/ Crash

Spec == Init /\ [][Next]_vars
       /\ \A c \in Chains : SF_vars(InternalFor(c))

----------------------------------------------------------------------
(* What the design promises. *)

\* 1. Nothing merges unless the project's checks passed on exactly the merged
\*    content, or a person went past a failed check on exactly that content;
\*    once main is written the chain is landed or done. (The last clause
\*    follows rule 11: restart finishes the marking, never rewrites main.)
CheckedOnMain ==
  /\ (main = InitialMain \/ \E c \in Chains : mergedAt[c] = main)
  /\ \A c \in Chains :
    /\ (overrode[c] # NONE => checkFail[c] = "none")
    /\ (mergedAt[c] # NONE =>
         ((mergedAt[c] \in passed) \/ (mergedAt[c] = overrode[c]))
         /\ phase[c] \in {"landed", "done"})

\* 2a. A chain has at most one running link.
OneLinkRunning ==
  \A c \in Chains :
    active[c] = IF phase[c] = "running" THEN {pos[c]} ELSE {}

\* 2b. One end of a link opens at most one next link, across crashes too.
OneOpenPerEnd ==
  \A c \in Chains : nextOpens[c] <= goodEnds[c]

\* 3. Nothing merges on a review or a person's approval given for an older
\*    commit. (Landed is included because the merge write and done mark are
\*    split for rule 11.)
FreshApproval ==
  \A c \in Chains :
    /\ ((phase[c] \in {"merging", "landed", "done"})
        /\ authKind[c] \in {"review", "person", "accept"}
          => authCommit[c] = head[c])
    /\ ((phase[c] \in {"merging", "landed", "done"})
        /\ authKind[c] = "person" => HasMergePerson(c))
    /\ ((phase[c] \in {"merging", "landed", "done"})
        /\ HasChanges(c) /\ HasMergePerson(c)
          => authKind[c] \in {"person", "accept"})

\* 4. A chain whose links do not stay silent ends, or waits for a person.
\*    From every point it eventually ends or waits again: it cannot settle
\*    into running or merging forever. Fairness is stated in Spec: strong
\*    fairness of every internal step, finitely many crashes, and finitely
\*    many person actions (MaxPersonActs). A person may stay silent for ever,
\*    which ends in pending; agents and commands do not stay silent because
\*    their internal steps are strongly fair and their work is bounded.
Liveness == \A c \in Chains :
  [](<>(phase[c] \in {"done", "pending", "closed"}))

\* 5. A chain between two links holds no place in a queue. Only the running
\*    agent or exec link holds one.
NoPlaceBetweenLinks ==
  \A c \in Chains :
    BetweenLinks(c) => ~held[c]

\* 5b. A held place implies a running agent or exec link (a pending, ending,
\*     queued, merging, landed or done chain holds none).
HeldIsRunningLink ==
  \A c \in Chains :
    held[c] =>
      /\ phase[c] = "running"
      /\ CurrentKind(c).type \in {"agent", "exec"}

\* 6. A return lands on the right kind of link: an automatic return on a
\*    change-capable agent link, a person's reply on an agent link (changes
\*    false included, not a review).
ReturnTargetIsValid ==
  \A c \in Chains :
    /\ (phase[c] = "queued" /\ waitWhy[c] = "autoReturn"
          => CanChange(CurrentKind(c)))
    /\ (phase[c] = "queued" /\ waitWhy[c] = "personReturn"
          => IsAgentLink(CurrentKind(c)))
    /\ (phase[c] = "queued" /\ waitWhy[c] = "personRebaseReturn"
          => IsAgentLink(CurrentKind(c)) /\ rebase[c])
    /\ (phase[c] = "queued" /\ waitWhy[c] = "questionReturn"
          => IsAgentLink(CurrentKind(c)))

\* 4. Automatic returns are bounded; only a person's reply resets rounds.
RoundsBounded ==
  \A c \in Chains : rounds[c] <= MaxRounds

\* A queue never holds more than its places.
QueueCap ==
  \A q \in DOMAIN Cap : Places(q) <= Cap[q]

========================================================================
