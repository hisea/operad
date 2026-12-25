// The frames of a person and of the machine desk in a pixel room, alone, for `nsh test` (App.test.tsx): the test
// harness shows an animation's end value only, so this view reads the running places where they move and writes them.
import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { frameShift } from "./motion";

const read = signal("");

function App() {
  const person = frameShift(128, "person");
  const machine = frameShift(128, "machine");
  return (
    <View>
      <View style={{ transform: [{ translateX: person }] }} class="size-4" />
      <View style={{ transform: [{ translateX: machine }] }} class="size-4" />
      <Button testID="read" onPress={() => void Promise.all([person.getValue(), machine.getValue()]).then(([a, b]) => read.set(`${a} ${b}`))}>
        read
      </Button>
      {() => (read() === "" ? null : <Text testID="value">{read()}</Text>)}
    </View>
  );
}

mount(() => <App />);
