---- MODULE ChainsMC ----
EXTENDS Chains
MCChains == {"a", "b"}
MCChainDefs == [a |-> <<"code", "review">>,
                b |-> <<"code", "look">>]
MCKinds ==
  [look   |-> [type |-> "person", changes |-> FALSE, review |-> FALSE,
               checks |-> FALSE, queue |-> "q"],
   code   |-> [type |-> "agent", changes |-> TRUE, review |-> FALSE,
               checks |-> FALSE, queue |-> "q"],
   review |-> [type |-> "agent", changes |-> FALSE, review |-> TRUE,
               checks |-> FALSE, queue |-> "review"]]
MCCap == [q |-> 1, review |-> 1]
====
