// Runs the app's own `runOperad` (../app/operad.ts) for real, with no stand-in
// for the process module, so `nsh test` checks which `operad` the PATH finds.
import { mount, signal, Text, View } from "nsh";
import { homedir } from "os";
import { runOperad } from "../app/operad";

function App() {
  const found = signal("not run");
  const go = async (): Promise<void> => {
    try {
      const result = await runOperad(["serve", "install"], await Promise.resolve(homedir()));
      found.set(result === undefined ? "not found" : `ran: ${result.stdout.trim()}`);
    } catch (error) {
      found.set(error instanceof Error ? error.message : String(error));
    }
  };
  return (
    <View>
      <Text>{found()}</Text>
      <Text onPress={() => void go()}>Run operad</Text>
    </View>
  );
}

mount(App);
