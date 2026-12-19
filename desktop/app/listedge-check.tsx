// The smallest view of the draggable edge, for `nsh test` (listedge.test.tsx):
// a list with a scrolling column of rows, the edge, and a sheet that counts
// how often it was drawn. What the edge reports is written in `saved`.
import { mount, Scroll, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { clampListWidth, LIST_DEFAULT } from "../src/logic/listwidth";
import { ListEdge } from "./listedge";

const width = signal(LIST_DEFAULT);
const saved = signal<readonly number[]>([]);
const presses = signal<readonly string[]>([]);
const pressed = (what: string): void => presses.update((all) => [...all, what]);
let sheetDraws = 0;
const MAX = 420;

function App() {
  return (
    <View class="flex-1 flex-row bg-sheet">
      <View testID="list" class="relative shrink-0 border-r border-edge" style={{ width: width() }}>
        <Scroll testID="list-scroll" class="flex-1" contentClass="gap-2.5 px-2">
          {Array.from({ length: 40 }, (_, i) => (
            <View testID={`row:${i}`} focusable={false} onPress={() => pressed(`row ${i}`)} class="h-[88px] rounded-(--radius-12) bg-fill">
              <Text>{`row ${i}`}</Text>
            </View>
          ))}
        </Scroll>
        <ListEdge width={() => width()} max={() => MAX} set={(next) => width.set(clampListWidth(next, MAX))} save={(next) => saved.update((all) => [...all, next])} />
      </View>
      <View testID="sheet" class="flex-1">
        {() => {
          sheetDraws += 1;
          return <Text testID="draws">{`drawn ${sheetDraws}`}</Text>;
        }}
        <View testID="sheet-press" focusable={false} onPress={() => pressed("sheet")} class="h-10 w-full bg-fill" />
        <Text testID="pressed">{`pressed ${presses().join(",")}`}</Text>
        <Text testID="saved">{`saved ${saved().join(",")}`}</Text>
      </View>
    </View>
  );
}

mount(() => (
  <Window id="main" title="edge">
    {App}
  </Window>
));
