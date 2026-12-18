// A probe: libtailscale linked into a Native Shell app, a node started in the
// app's own process without a login. Not part of the phone app.
import { mount, signal, Text, View } from "nsh";
import { TailnetProbe } from "operad-tailnet-probe";

function App() {
  const line = signal("not started");
  const start = (): void => {
    line.set("starting");
    void TailnetProbe.start().then(
      (said) => line.set(said),
      (error: unknown) => line.set(`failed: ${String(error)}`),
    );
  };
  return (
    <View class="flex-1 justify-center gap-4 bg-background p-6">
      <View role="button" testID="start" onPress={start} class="h-11 items-center justify-center rounded-md bg-primary">
        <Text class="text-primary-foreground">tailscale_start</Text>
      </View>
      <Text testID="line" class="text-sm text-foreground">{line()}</Text>
    </View>
  );
}

mount(App);
