// A small use of ./ports.ts for `nsh test`: each button runs one of its
// operations so the test can check the settings file and the dialog directly.
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { keepRunning, KeepRunningQuestion } from "./keeprunning";
import { mayAsk, readSidebarClosed, sessionPorts, writeSidebarClosed } from "./ports";

function App() {
  const outcome = signal("ready");

  const run = (action: () => Promise<string>): (() => void) => () =>
    void action().then(
      (text) => outcome.set(text),
      (error: unknown) => outcome.set(`failed: ${error instanceof Error ? error.message : String(error)}`),
    );

  const ask = run(async () => {
    const before = await mayAsk();
    const local = await sessionPorts.local(true, (server, token) => sessionPorts.keychain.set(server, token));
    const after = await mayAsk();
    // What the app tells the dialog once it has what the start came to.
    keepRunning.connected(false);
    return `ask done ${JSON.stringify({ before, local, after })}`;
  });

  const sidebar = run(async () => {
    const before = await readSidebarClosed();
    await writeSidebarClosed(true);
    const after = await readSidebarClosed();
    return `sidebar done ${JSON.stringify({ before, after })}`;
  });

  const both = run(async () => {
    await Promise.all([
      writeSidebarClosed(true),
      sessionPorts.writeChoice({ kind: "remote", address: "http://10.0.0.5:8766" }),
    ]);
    return "both done";
  });

  return (
    <View>
      <Text testID="outcome">{outcome()}</Text>
      <Text testID="ask" onPress={ask}>Ask</Text>
      <Text testID="sidebar" onPress={sidebar}>Sidebar</Text>
      <Text testID="both" onPress={both}>Both</Text>
      <KeepRunningQuestion />
    </View>
  );
}

mount(() => (
  <Window id="main">
    {App}
  </Window>
));
