// The phone's button that jumps to the end of a chat or a running output (boards ChatJump): 36 seen and 44 to press,
// its face in the raised look with an 8px dot in `now` for something new. It stands over the list, above the foot (the
// field, a docked question, a task's buttons), so it goes where the keyboard and the safe area put the foot.
import { Image, token, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { Jumping } from "../../desktop/app/jumping";
import { jumpPresence } from "../../desktop/app/motion";
import { iconSource } from "../../desktop/src/logic/icons";
import { WORDS } from "../../desktop/src/logic/words";

export function JumpButton(props: {
  readonly jump: Jumping;
  readonly toEnd: () => void;
  /** Whether a message field, or a docked question, stands under the list: the face is then 12 above it, else 16 above the bottom. */
  readonly field: () => boolean;
}) {
  const presence = jumpPresence(props.jump.shown, props.jump.byPerson);
  return (
    <>
      {() =>
        presence.present() ? (
          // A row the list's width that takes no press itself, to centre the button in. The 44 to press reaches 4 past the face on each side.
          <View testID="jump-row" style={{ pointerEvents: "box-none" }} class={`absolute right-0 left-0 items-center ${props.field() ? "bottom-[8px]" : "bottom-[12px]"}`}>
          <View testID="jump-place" style={presence.style()}>
            <BaseButton
              testID="jump"
              accessibilityLabel={props.jump.dot() ? WORDS.jumpLatestNew : WORDS.jumpLatest}
              onPress={() => props.jump.press(props.toEnd)}
              class="size-11 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-now"
            >
              {/* The ring of one point is the theme's edge line, in every theme. */}
              <View testID="jump-face" style={{ boxShadow: `0 0 0 1px ${token("edge")},0 1px 3px rgba(0,0,0,.10)` }} class="size-9 items-center justify-center rounded-full bg-sheet">
                <Image testID="icon:arrow-down" src={iconSource("arrow-down", token("mid"))} class="size-[18px]" />
                {() => (props.jump.dot() ? <View testID="jump-dot" class="absolute top-[-3px] right-[-3px] size-3 rounded-full border-2 border-sheet bg-now" /> : null)}
              </View>
            </BaseButton>
          </View>
          </View>
        ) : null
      }
    </>
  );
}
