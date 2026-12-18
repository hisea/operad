---- MODULE ChainsMC2 ----
EXTENDS Chains
MC2Chains == {"a", "b"}
MC2ChainDefs == [a |-> <<"plan", "look", "code">>,
                 b |-> <<"code", "check", "review", "look">>]
MC2Kinds ==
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
MC2Cap == [q |-> 2, checks |-> 1, review |-> 1]
====
