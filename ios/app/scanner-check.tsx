// A harness for simulator.test.tsx, never part of the app: it asks the real camera module what the camera can do on
// this device and shows the word, so the test can look at what the simulator (which has no camera) answers.
import { mount, signal, Text, View } from "nsh";
import { Scanner } from "nsh-qr";

function ScannerCheck() {
  const answer = signal("camera:asking");
  void Scanner.prepare().then(
    (word) => answer.set(`camera:${word}`),
    () => answer.set("camera:error"),
  );
  return (
    <View class="flex-1 bg-sheet p-5">
      <Text testID="camera-answer">{answer()}</Text>
    </View>
  );
}

mount(ScannerCheck);
