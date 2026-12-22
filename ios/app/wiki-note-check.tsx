// A harness for wiki.test.tsx, never part of the app: one note's page opened before its client is there.
import { mount, View } from "nsh";
import { Connection } from "./connection";
import { clearSavedPairing, sessionPorts } from "./ports";
import { WikiPage, wikiOpened } from "./wiki";
import { MEMORY } from "./wiki-fixture";

function Check() {
  const connection = new Connection({ ...sessionPorts, forget: clearSavedPairing });
  void connection.start();
  const opened = wikiOpened({ at: "note", path: MEMORY }, "agent-memory", "Wiki");
  return (
    <View class="flex-1">
      <WikiPage connection={connection} opened={opened} active={() => true} onBack={() => undefined} onOpen={() => undefined} />
    </View>
  );
}

mount(Check);
