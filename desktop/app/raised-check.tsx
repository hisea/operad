// The smallest view of the raised look, for `nsh test` (raised.test.tsx): a
// raised pill button, a primary pill with the highlight, a round icon button
// and a row raised inside a well, drawn with the board's box shadows
// written out, in whatever theme is shown.
import { mount, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { shadow } from "./raised";

const LIFT_LIGHT = "0 0 0 1px rgba(20,20,30,.09), 0 1px 2px rgba(20,20,30,.07), 0 3px 8px rgba(20,20,30,.04)";
const PRI_LIGHT = "inset 0 1px 0 rgba(255,255,255,.16), 0 1px 2px rgba(0,0,0,.22)";

function App() {
  return (
    <View class="gap-3 p-6 bg-sheet">
      <View testID="pill" class="h-[30px] self-start rounded-full px-[13px] justify-center bg-fill" style={{ boxShadow: LIFT_LIGHT }}>
        <Text class="text-[13px] text-ink">Done</Text>
      </View>
      <View testID="pri" class="h-[30px] self-start rounded-full px-[13px] justify-center bg-pri" style={{ boxShadow: PRI_LIGHT }}>
        <Text class="text-[13px] text-onpri">Done</Text>
      </View>
      <View testID="well" class="gap-0.5 rounded-[16px] p-1 bg-fill">
        <View testID="row" class="min-h-[58px] rounded-[12px] px-4 justify-center bg-sheet" style={{ boxShadow: LIFT_LIGHT }}>
          <Text class="text-[15px] text-ink">A row</Text>
        </View>
      </View>
      <View testID="by-token" class="h-[30px] self-start rounded-full px-[13px] justify-center bg-lift" style={{ boxShadow: shadow("lift") }}>
        <Text class="text-[13px] text-ink">Done</Text>
      </View>
      <View testID="pri-by-token" class="h-[30px] self-start rounded-full px-[13px] justify-center bg-pri" style={{ boxShadow: shadow("pri") }}>
        <Text class="text-[13px] text-onpri">Done</Text>
      </View>
      <View testID="by-class" class="h-[30px] self-start rounded-full px-[13px] justify-center bg-well">
        <Text class="text-[13px] text-ink">Done</Text>
      </View>
    </View>
  );
}

mount(() => (
  <Window id="main">
    {App}
  </Window>
));
