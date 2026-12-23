// The question's busy dot, for `nsh test` (App.test.tsx): the test harness shows an animation's end value only, so this
// view reads the running value of the dialog's own pulse in the middle of a round (`getValue`) and writes it out. That
// the dot is drawn with that value, which the harness cannot show, is checked in ../test/logic/motion.test.ts.
import { effect, mount, signal, Text, View, type AnimatedValue } from "nsh";
import { keepRunning, KeepRunningQuestion, keepRunningState } from "./keeprunning";
import { pulseOpacity } from "./pulse";

const read = signal("");
let dot: AnimatedValue | undefined;

function pulseOf(active: () => boolean): AnimatedValue {
  dot = pulseOpacity(active);
  return dot;
}

function App() {
  void keepRunning.ask();
  effect(() => {
    if (keepRunningState() !== "busy") return;
    // Half of a round of 1600 ms after the yes.
    setTimeout(() => void dot?.getValue().then((value) => read.set(value.toFixed(2))), 800);
  });
  return (
    <View>
      {() => (read() === "" ? null : <Text testID="value">{read()}</Text>)}
      <KeepRunningQuestion pulseOf={pulseOf} />
    </View>
  );
}

mount(() => <App />);
