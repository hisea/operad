// A small use of the mermaid module, for `nsh test`: it draws a diagram as an
// image, and a bad diagram shows the short fixed text.
import { Image, mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { Mermaid } from "nsh-mermaid";

const DIAGRAM = "flowchart TD\n  A[开始] --> B[完成]\n";

function App() {
  const picture = signal("");
  const outcome = signal("");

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
      <Text onPress={() => void draw(DIAGRAM)}>Draw diagram</Text>
      <Text onPress={() => void draw("this is not a diagram")}>Draw bad diagram</Text>
      <Text>{outcome()}</Text>
      {picture() ? <Image testID="diagram" src={picture()} style={{ width: 200, height: 200 }} /> : null}
    </View>
  );
}

mount(() => <Window id="main">{App}</Window>);
