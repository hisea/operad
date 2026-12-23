// The question about this computer's server, drawn as the FirstOpen and
// FirstOpenBusy boards have it: the app's own dialog, as the system's alert
// closes on any press and this one stays, busy, after a yes. Its states are
// ../src/logic/keeprunning.ts.
import { signal, Text, View, type ViewRef } from "nsh";
import { Button as BaseButton, Dialog } from "nsh/base";
import { KeepRunningDialog, type KeepRunningState } from "../src/logic/keeprunning";
import { WORDS } from "../src/logic/words";
import { FILL, popupPresence } from "./motion";
import { pulseOpacity } from "./pulse";
import { shadow } from "./raised";

export const keepRunningState = signal<KeepRunningState>("closed");

export const keepRunning = new KeepRunningDialog(
  (state) => keepRunningState.set(state),
  (ms) => new Promise((done) => setTimeout(done, ms)),
);

const BUTTON = "h-(--size-control) shrink-0 flex-row items-center justify-center rounded-full px-[calc(var(--u)*12)] focus-visible:ring-2 focus-visible:ring-now";

/** `pulseOf` makes the dot's opacity: a test passes its own to read the value the dot is bound to. */
export function KeepRunningQuestion(props: { readonly pulseOf?: typeof pulseOpacity }) {
  const busy = (): boolean => keepRunningState() === "busy";
  const pulse = (props.pulseOf ?? pulseOpacity)(busy);
  // It comes and goes like the app's other floating surfaces.
  const presence = popupPresence(() => keepRunningState() !== "closed");
  // Return says yes, as it did in the system's alert.
  let yes: ViewRef | undefined;
  return (
    <Dialog
      testID="keep-running"
      open={presence.present()}
      animation="none"
      accessibilityLabel={WORDS.keepRunning}
      accessibilityDescription={WORDS.keepRunningDetail}
      autoFocus={false}
      closeOnBackdropPress={false}
      closeOnEscape={false}
      onOpen={() => yes?.focus()}
      // Escape is No while the question is open, and nothing after a yes.
      onCancel={() => keepRunning.answer(false)}
      backdropClass="bg-scrim"
      style={{ boxShadow: shadow("pop"), ...presence.style() }}
      class="absolute top-[calc(var(--u)*170)] w-[calc(var(--u)*400)] self-center rounded-2xl bg-menu p-6 font-sans"
    >
      <Text class="text-base leading-[24px] font-semibold text-ink">{WORDS.keepRunning}</Text>
      <Text class="mt-2 text-(length:--fs-ui-14) leading-[22px] text-mid">{WORDS.keepRunningDetail}</Text>
      <View class="mt-[calc(var(--u)*22)] flex-row justify-end gap-1.5">
        <BaseButton
          testID="keep-no"
          disabled={busy()}
          onPress={() => keepRunning.answer(false)}
          style={[FILL, { boxShadow: shadow("lift") }]}
          class={`${BUTTON} bg-lift`}
        >
          <Text class={`text-(length:--fs-ui-13) font-medium ${busy() ? "text-weak" : "text-ink"}`}>{WORDS.no}</Text>
        </BaseButton>
        <BaseButton
          testID="keep-yes"
          ref={(el: ViewRef) => (yes = el)}
          busy={busy()}
          onPress={() => keepRunning.answer(true)}
          style={[FILL, { boxShadow: shadow("pri") }]}
          class={`${BUTTON} bg-pri`}
        >
          {busy() ? <View testID="keep-dot" accessibilityElementsHidden style={{ opacity: pulse }} class="mr-2 size-2 shrink-0 rounded-full bg-onpri" /> : undefined}
          <Text class="text-(length:--fs-ui-13) font-medium text-onpri">{WORDS.yes}</Text>
        </BaseButton>
      </View>
    </Dialog>
  );
}
