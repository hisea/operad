---- MODULE MC2 ----
EXTENDS Tasks
MCTasks == {"a", "b"}
MCAfter == [t \in MCTasks |-> {}]
MCQueue == [t \in MCTasks |-> "q"]
MCPreauth == [t \in MCTasks |-> TRUE]
MCHolding == {"working", "checking"}
====
