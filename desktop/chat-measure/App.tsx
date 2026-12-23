// The chat page behind a button, on the real client against a server the
// measurement stubs (./Speed.test.tsx): a press to open the chat is what a
// person's press on a task's row costs from there on.
import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Window } from "nsh/desktop";
import { operadClient } from "../src/api/operad-api";
import { builds, ChatPage } from "../app/chat";
import { timeOpening } from "./timing";

const client = operadClient({ baseUrl: "http://127.0.0.1:8766", token: "t", fetch });
const open = signal(false);
const result = signal("");
const lines = signal(0);

function press(rows: () => number, then: () => void): void {
  result.set("");
  timeOpening(rows, (line) => result.set(line));
  then();
}

mount(() => (
  <Window id="main">
    <View class="flex-1 min-h-0 flex-col">
      <Button testID="open" onPress={() => press(() => builds.rows, () => open.set(true))}>
        <Text>open</Text>
      </Button>
      <Button testID="close" onPress={() => open.set(false)}>
        <Text>close</Text>
      </Button>
      {/* One line and nothing else: what the timer itself reads for no work to speak of. */}
      <Button testID="blank" onPress={() => press(() => lines(), () => lines.set(lines() + 1))}>
        <Text>blank</Text>
      </Button>
      {() => (result() === "" ? null : <Text testID="result">{result()}</Text>)}
      {() => (open() ? <ChatPage client={client} chat="chat-made" go={() => undefined} /> : null)}
    </View>
  </Window>
));
