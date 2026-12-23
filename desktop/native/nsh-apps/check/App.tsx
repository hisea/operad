// A small use of the apps module, for `nsh test`: it asks which apps are
// installed, has one chosen, and says what a refusal says.
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { Apps } from "nsh-apps";

function App() {
  const line = signal("apps: not asked");

  const ask = async (): Promise<void> => {
    line.set(`installed: ${(await Apps.installed(["dev.zed.Zed", "com.apple.dt.Xcode"])).join(",")}`);
  };
  const choose = async (): Promise<void> => {
    try {
      line.set(`chosen: ${(await Apps.choose()).join(",")}`);
    } catch (error) {
      line.set(`refused: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  return (
    <View style={{ flex: 1, gap: 8, padding: 16 }}>
      <Text>{line()}</Text>
      <Text onPress={() => void ask()}>Ask</Text>
      <Text onPress={() => void choose()}>Choose</Text>
    </View>
  );
}

mount(() => <Window id="main">{App}</Window>);
