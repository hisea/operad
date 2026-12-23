// The phone's task page behind a button, on the real client against a server the
// measurement stubs (./Speed.test.tsx), never part of the app: how long a made
// chat takes to open, timed inside the app (../../desktop/chat-measure/timing.ts).
import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { operadClient } from "../../desktop/src/api/operad-api";
import { timeOpening } from "../../desktop/chat-measure/timing";
import type { Connection } from "../app/connection";
import { QuestionDrafts } from "../app/drafts";
import { SERVER, TOKEN } from "../app/stand-in";
import { builds, TaskPage } from "../app/task";

const client = operadClient({ baseUrl: SERVER, token: TOKEN });
// What the page reads of the app's connection, and nothing else of it.
const connection = {
  client: () => client,
  drafts: new QuestionDrafts(),
  changes: { subscribe: () => () => undefined },
  inbox: () => ({ items: [] }),
  ownerName: () => "made",
} as unknown as Connection;

function Check() {
  const open = signal(false);
  const result = signal("");
  return (
    <View class="flex-1 bg-sheet">
      <Button
        testID="open"
        onPress={() => {
          result.set("");
          timeOpening(() => builds.rows, (line) => result.set(line));
          open.set(true);
        }}
      >
        <Text>open</Text>
      </Button>
      <Button testID="close" onPress={() => open.set(false)}>
        <Text>close</Text>
      </Button>
      {() => (result() === "" ? null : <Text testID="result">{result()}</Text>)}
      {() => (open() ? <TaskPage connection={connection} opened={{ chat: "chat-made", title: "made" }} onBack={() => undefined} onOpen={() => undefined} /> : null)}
    </View>
  );
}

mount(Check);
