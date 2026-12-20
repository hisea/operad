// The edge between the list and the sheet (InboxDrag): at rest the list's
// hairline, under the pointer a resize pointer, while dragged 3px of `now`.
// The part that catches the pointer is 8px wide, inside the list's right
// side where the rows leave a gap, so it takes no click from a row or the
// sheet. The drag is nsh's touch responder: it goes on when the pointer
// leaves the 8px. The logic (limits, steps) is ../src/logic/listwidth.ts.
import { cleanup, keymap, signal, View } from "nsh";
import { clampListWidth, draggedWidth, keyedWidth, LIST_DEFAULT, LIST_MIN, ListWidthLoad } from "../src/logic/listwidth";

/** The list's width the person chose, for every page with a list; the window may show less (`listMax`). */
export const listWidth = signal(LIST_DEFAULT);

// The width read from `desktop.json`.
const widthLoad = new ListWidthLoad();
export function loadedListWidth(width: number): void {
  const saved = widthLoad.loaded(width);
  if (saved !== undefined) listWidth.set(clampListWidth(saved));
}

// The edge moved: the list's width is this now.
export function chooseListWidth(width: number): void {
  widthLoad.choose();
  listWidth.set(clampListWidth(width));
}

export function ListEdge(props: {
  /** The list's width now, and the widest it may be in this window. */
  readonly width: () => number;
  readonly max: () => number;
  /** The width changes (a drag moves it, a key steps it). */
  readonly set: (width: number) => void;
  /** The width is final (the drag ended, a key was pressed, a double click): to keep. */
  readonly save: (width: number) => void;
}) {
  const dragging = signal(false);
  let startX = 0;
  let startWidth = LIST_DEFAULT;
  const finish = (): void => {
    dragging.set(false);
    if (props.width() !== startWidth) props.save(props.width());
  };
  /** A key of the edge: the new width, set and kept. */
  const step = (key: string): void => {
    const next = keyedWidth(props.width(), key, props.max());
    if (next === undefined || next === props.width()) return;
    props.set(next);
    props.save(next);
  };
  // The keys are the app's while the edge has the focus: the platform gives
  // a view that is no input its arrows only through a binding.
  let unbind = (): void => undefined;
  // The keys go with the view: a window made narrow or another page removes the edge while it has the focus.
  cleanup(() => unbind());
  return (
    <View
      testID="list-edge"
      focusable
      role="adjustable"
      accessibilityValue={{ min: LIST_MIN, max: props.max(), now: props.width(), text: String(props.width()) }}
      style={{ cursor: "ew-resize" }}
      class="absolute inset-y-0 right-0 w-2 items-end focus-visible:ring-2 focus-visible:ring-now"
      onStartShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={(e) => {
        startX = e.pageX;
        startWidth = props.width();
        dragging.set(true);
      }}
      onResponderMove={(e) => props.set(draggedWidth(startWidth, e.pageX - startX, props.max()))}
      onResponderRelease={finish}
      onResponderTerminate={finish}
      onPress={(e) => {
        if (e.clickCount < 2) return;
        const back = keyedWidth(props.width(), "Enter", props.max());
        if (back === undefined || back === props.width()) return;
        props.set(back);
        props.save(back);
      }}
      onFocus={() => {
        unbind();
        unbind = keymap.bind(
          { left: () => step("ArrowLeft"), right: () => step("ArrowRight"), enter: () => step("Enter") },
          { forFocus: true },
        );
      }}
      onBlur={() => unbind()}
    >
      {() => (dragging() ? <View testID="list-edge-line" class="h-full w-[3px] rounded-(--radius-2) bg-now" /> : null)}
    </View>
  );
}
