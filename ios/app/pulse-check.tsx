// The working dot's pulse alone, for `nsh test` (botchat.test.tsx): the test harness shows an animation's end value only,
// so this view reads the running value where it moves (`getValue`) and writes it out.
import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { pulseOpacity } from "../../desktop/app/pulse";

const read = signal("");

function App() {
  const opacity = pulseOpacity(() => true);
  return (
    <View>
      <View testID="dot" style={{ opacity }} class="size-4" />
      <Button testID="read" onPress={() => void opacity.getValue().then((value) => read.set(value.toFixed(2)))}>
        read
      </Button>
      {() => (read() === "" ? null : <Text testID="value">{read()}</Text>)}
    </View>
  );
}

mount(() => <App />);
