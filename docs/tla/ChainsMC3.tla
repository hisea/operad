---- MODULE ChainsMC3 ----
EXTENDS Chains
MC3Chains == {"a"}
MC3ChainDefs == [a |-> <<"plan", "look", "code", "check", "review">>]
MC3Kinds ==
  [plan   |-> [type |-> "agent", changes |-> FALSE, review |-> FALSE,
               checks |-> FALSE, queue |-> "q"],
   look   |-> [type |-> "person", changes |-> FALSE, review |-> FALSE,
               checks |-> FALSE, queue |-> "q"],
   code   |-> [type |-> "agent", changes |-> TRUE, review |-> FALSE,
               checks |-> FALSE, queue |-> "q"],
   check  |-> [type |-> "exec", changes |-> FALSE, review |-> FALSE,
               checks |-> TRUE, queue |-> "checks"],
   review |-> [type |-> "agent", changes |-> FALSE, review |-> TRUE,
               checks |-> FALSE, queue |-> "review"]]
MC3Cap == [q |-> 1, checks |-> 1, review |-> 1]
====
