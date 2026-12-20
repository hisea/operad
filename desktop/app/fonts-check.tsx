// The smallest view of what nsh can do about fonts and scale, for `nsh test`
// (fonts.test.tsx): a text in a family named as the system has it, a text
// that takes its family from the theme, a terminal whose font size changes, a
// box and a padded box, and buttons that change the theme, the font scale and
// a transform. It says which names of nsh have `font` in them.
import { mount, setFontScale, setTheme, signal, Text, View } from "nsh";
import * as nsh from "nsh";
import { Terminal } from "nsh/base";
import { Window } from "nsh/desktop";

const size = signal(13);
const cells = signal("no size yet");
const zoom = signal(1);

function App() {
  return (
    <View class="flex-1">
      <Text testID="named" style={{ fontFamily: "Menlo", fontSize: 20 }}>named by its family</Text>
      <Text testID="missing" style={{ fontFamily: "No Such Family", fontSize: 20 }}>named but not installed</Text>
      <Text testID="token" class="font-sans text-xl">from the theme</Text>
      <Text testID="names">{Object.keys(nsh).filter((name) => /font/i.test(name)).sort().join(" ")}</Text>
      <View testID="box" class="h-[40px] w-[100px]" />
      <View testID="padded" class="p-4">
        <View testID="inner" class="size-4" />
      </View>
      <View testID="zoomed" style={{ width: 100, height: 40, transform: `scale(${zoom()})`, transformOrigin: "top left" }} />
      <Terminal
        testID="screen"
        class="h-40 w-[600px]"
        fontSize={size()}
        lineHeight={Math.round((size() * 18) / 13)}
        onResize={(event) => cells.set(`${event.cols}x${event.rows}`)}
      />
      <Text testID="cells">{`cells ${cells()}`}</Text>
      <View testID="theme" onPress={() => setTheme({ cssVars: { theme: { "font-sans": "Courier New" } } })}>
        <Text>theme</Text>
      </View>
      <View testID="scale" onPress={() => setFontScale(1.25)}>
        <Text>scale</Text>
      </View>
      <View testID="zoom" onPress={() => zoom.set(1.25)}>
        <Text>zoom</Text>
      </View>
      <View testID="bigger" onPress={() => size.set(20)}>
        <Text>bigger</Text>
      </View>
    </View>
  );
}

mount(() => (
  <Window id="main" title="fonts">
    {App}
  </Window>
));
