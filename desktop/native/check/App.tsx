// A small use of the desktop's own module, for `nsh test`: it keeps, reads
// and removes a server's token, and draws a mermaid diagram as an image.
import { Image, mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { Keychain, Mermaid } from "operad-desktop-native";

const SERVER = "http://127.0.0.1:4777";
const DIAGRAM = "flowchart TD\n  A[开始] --> B[完成]\n";

function App() {
  const token = signal("token: none");
  const picture = signal("");
  const outcome = signal("");

  const show = async (): Promise<void> => {
    const kept = await Keychain.get(SERVER);
    token.set(`token: ${kept ?? "none"}`);
  };
  const draw = async (source: string): Promise<void> => {
    try {
      const svg = await Mermaid.render(source);
      picture.set(`data:image/svg+xml,${encodeURIComponent(svg)}`);
      outcome.set("drawn");
    } catch (error) {
      picture.set("");
      outcome.set(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <View style={{ flex: 1, gap: 8, padding: 16 }}>
      <Text>{token()}</Text>
      <Text onPress={() => void Keychain.set(SERVER, "t-1").then(show)}>Keep token</Text>
      <Text onPress={() => void Keychain.delete(SERVER).then(show)}>Remove token</Text>
      <Text onPress={() => void draw(DIAGRAM)}>Draw diagram</Text>
      <Text onPress={() => void draw("this is not a diagram")}>Draw bad diagram</Text>
      <Text>{outcome()}</Text>
      {picture() ? <Image testID="diagram" src={picture()} style={{ width: 200, height: 200 }} /> : null}
    </View>
  );
}

mount(() => <Window id="main">{App}</Window>);
