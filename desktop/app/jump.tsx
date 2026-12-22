// The desktop's button that jumps to the end of a chat or a running output (boards ChatJump): 32 round in the message
// field's raised look, centred over what it belongs to, with an 8px dot in `now` for something new. It stands over the
// list and takes no room. Cmd+down does the same while no text field has the keyboard.
import { keymap, Text, token, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { WORDS } from "../src/logic/words";
import type { Jumping } from "./jumping";
import { jumpPresence } from "./motion";
import { jumpGround, jumpShadow } from "./raised";
import { Icon } from "./ui";

/** One thing the button takes to its end. A page with an output box in it has two. */
export interface JumpTarget {
  readonly jump: Jumping;
  readonly toEnd: () => void;
}

export function JumpButton(props: {
  readonly targets: () => readonly JumpTarget[];
  /** Whether a message field or a docked question stands under what the button floats over: it then stands 12 above it, else 16 above the bottom edge. */
  readonly field: () => boolean;
}) {
  const shown = (): boolean => props.targets().some((target) => target.jump.shown());
  const dot = (): boolean => props.targets().some((target) => target.jump.dot());
  const press = (): void => {
    for (const target of props.targets()) target.jump.press(target.toEnd);
  };
  keymap.bind("mod+down", press, { when: "notEditing" });
  const presence = jumpPresence(shown, () => props.targets().some((target) => target.jump.byPerson()));
  return (
    <>
      {() =>
        presence.present() ? (
          // A row the list's width that takes no press itself, to centre the button in. The foot under the list starts with 8 of its own.
          <View testID="jump-row" style={{ pointerEvents: "box-none" }} class={`absolute right-0 left-0 items-center ${props.field() ? "bottom-[calc(var(--u)*4)]" : "bottom-[calc(var(--u)*16)]"}`}>
          <View testID="jump-place" style={presence.style()}>
            <BaseButton
              testID="jump"
              accessibilityLabel={dot() ? WORDS.jumpLatestNew : WORDS.jumpLatest}
              tooltip={<Text class="text-xs text-ink">{WORDS.jumpLatest}</Text>}
              onPress={press}
              class="size-8 rounded-full focus-visible:ring-2 focus-visible:ring-now"
            >
              {/* The face carries the raised look, so that the button's own ring is not drawn over by it. */}
              <View testID="jump-face" style={{ boxShadow: jumpShadow(), backgroundColor: jumpGround() }} class="size-8 items-center justify-center rounded-full">
                <Icon name="arrow-down" color={token("mid")} />
                {() => (dot() ? <View testID="jump-dot" class="absolute top-[calc(var(--u)*-3)] right-[calc(var(--u)*-3)] size-3 rounded-full border-2 border-sheet bg-now" /> : null)}
              </View>
            </BaseButton>
          </View>
          </View>
        ) : null
      }
    </>
  );
}
