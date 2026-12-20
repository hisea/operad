// The smallest view of the task id pill, for `nsh test` (taskid.test.tsx): the
// pill in a toolbar, in the second line of a row that is a button, in a row's
// column, with the neighbours that must not move, and in a narrow list.
import { colorScheme, effect, mount, setFontScale, setTheme, signal, Storage, Text, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { Window } from "nsh/desktop";
import { builtInThemes } from "../src/logic/builtin-themes";
import { applyFonts, fontTokens, scaleTokens, textScale, type Scale } from "../src/logic/fonts";
import { loadThemes, nshTokens, themeFor } from "../src/logic/theme";
import "./language";
import { IdLine, TaskId } from "./taskid";

const opened = signal<string[]>([]);
const open = (name: string): void => opened.set([...opened(), name]);

/** The interface scale a test gives in its storage (`scale`, in percent): the sizes the app multiplies by it and the text follow, as in the app. */
const scale = signal<Scale>(100);
void Storage.getItem("scale").then((stored) => {
  if (stored === "125") scale.set(125);
});

function App() {
  effect(() => {
    const now = scale();
    if (now === 100) return;
    const theme = themeFor(colorScheme(), { light: "light", dark: "dark" }, loadThemes(builtInThemes(), new Map())).theme;
    setTheme({ cssVars: { theme: scaleTokens({ ...nshTokens(theme), ...fontTokens(applyFonts(theme, {})) }, now) } });
    setFontScale(textScale(now));
  });
  return (
    <View class="gap-3 p-6 bg-sheet">
      <View testID="bar" class="h-14 flex-row items-center gap-2.5">
        <Text testID="before">title</Text>
        <TaskId id="261218-fsd1" testID="bar-id" />
        <Text testID="after">after</Text>
      </View>
      <View testID="cell-row" class="h-8 flex-row items-center gap-4">
        <View testID="cell" class="w-[108px] shrink-0 flex-row">
          <TaskId id="261218-fsd1" testID="cell-id" inRow />
        </View>
        <Text testID="cell-after">model</Text>
      </View>
      <View testID="short-row" class="h-8 flex-row items-center gap-4">
        <TaskId id="t1-2" testID="short-id" inRow />
        <Text testID="short-after">next to it</Text>
      </View>
      <BaseButton testID="row" onPress={() => open("row")} class="h-[88px] w-[316px] rounded-(--radius-12) px-3">
        <Text class="text-sm">A row</Text>
        <View testID="line" class="h-[18px] w-full">
          <IdLine line="waiting for 261217-xpwm" class="text-[13px] text-mid" inRow />
        </View>
      </BaseButton>
      <BaseButton testID="row-next" onPress={() => open("next")} class="h-10 w-[316px]">
        <Text>Next row</Text>
      </BaseButton>
      <BaseButton testID="long-row" onPress={() => open("long")} class="h-[88px] w-[316px] px-3">
        <View testID="long-line" class="h-[18px] w-full">
          <IdLine line="Waiting for the review of the whole native module, waiting for 261217-xpwm" class="text-[13px] text-mid" inRow />
        </View>
      </BaseButton>
      <BaseButton testID="narrow-row" onPress={() => open("narrow")} class="h-[88px] w-[130px] px-3">
        <View testID="narrow-line" class="h-[18px] w-full">
          <IdLine line="waiting for tasks: 261217-xpwm, 261217-r7hb" class="text-[13px] text-mid" inRow />
        </View>
      </BaseButton>
      <BaseButton testID="fit-row" onPress={() => open("fit")} class="h-[30px] w-[84px]">
        <View testID="fit-line" class="h-[18px] w-full">
          <IdLine line="261217-xpwm" class="text-[13px] text-mid" inRow />
        </View>
      </BaseButton>
      <BaseButton testID="text-fit-row" onPress={() => open("text-fit")} class="h-[30px] w-[60px]">
        <View testID="text-fit-line" class="h-[18px] w-full">
          <IdLine line="waiting for 261217-xpwm" class="text-[13px] text-mid" inRow />
        </View>
      </BaseButton>
      <Text testID="opened">{`opened ${opened().join(",")}`}</Text>
    </View>
  );
}

mount(() => (
  <Window id="main">
    {App}
  </Window>
));
