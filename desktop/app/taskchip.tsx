// A task's id in a chat's text: a chip with the task's steps and the id (boards Chat, ChipCopy and ChipCopyDark;
// owner, 2026-12-19). A click on the id opens the task; the steps turn into the copy mark under the pointer and a
// click there copies the id; the chip is one stop of the keyboard (Return and Space open the task) and its menu
// (a secondary click or the menu key) has Copy. The pill outside chats (./taskid.tsx) is another thing.
import { cleanup, Clipboard, computed, Image, signal, Text, token, untracked, View } from "nsh";
import { MENU_ITEM_CLASS } from "./choiceitem";
import { FILL, fadeWhen, popupMotion, rules } from "./motion";
import { Button as BaseButton, ContextMenu, MenuItem } from "nsh/base";
import type { JSX } from "nsh/types";
import type { TaskSummary } from "../src/api/operad-api";
import { visibleCheck } from "../src/logic/steps";
import { checkMarkSource, copyId, copyMark } from "../src/logic/taskid";
import { chipFace, chipLabel, copyMarkSource } from "../src/logic/taskchip";
import { STATE_WORDS, WORDS } from "../src/logic/words";
import { shadow } from "./raised";
import { heldTask } from "./taskbook";
import { TIMERS } from "./taskid";
import { codeStyle } from "./typeface";
import { Steps } from "./ui";

/** What a chip needs of the page it stands in. */
export interface ChipEnv {
  /** Opens the task, with the way back to this page. */
  readonly open: (task: TaskSummary) => void;
  /** Whether the task waits on the person (its current bar then does not pulse). */
  readonly asking?: (task: TaskSummary) => boolean;
  /** A text has an id the app does not know: the page may have the app read its ended tasks (once). */
  readonly unknown?: () => void;
}

/** How often chips were made, their steps drawn and a text read for chips, for a check of the page to count: an event of a reply makes no earlier chip again, and an event of a task draws the steps of its chips only. */
export const chipBuilds = { chips: 0, steps: 0, read: 0 };

/** The steps of the task of an id, drawn again when that task changes and for no other reason. */
function ChipSteps(props: { readonly id: string; readonly env: ChipEnv }) {
  return (
    <View>
      {() => {
        const held = heldTask(props.id);
        if (held === undefined) return null;
        chipBuilds.steps += 1;
        const asking = props.env.asking?.(held.task) === true;
        const check = visibleCheck(held.task, held.check);
        return <Steps small task={held.task} {...(check === undefined ? {} : { check })} asking={asking} />;
      }}
    </View>
  );
}

export function TaskChip(props: { readonly id: string; readonly env: ChipEnv }): JSX.Element {
  chipBuilds.chips += 1;
  const { id } = props;
  // The pointer is on the steps; the mark of a copy stands a second.
  const over = signal(false);
  const copied = signal(false);
  const mark = copyMark(TIMERS, (shown) => copied.set(shown));
  cleanup(() => mark.hide());
  const face = computed(() => chipFace({ over: over(), copied: copied() }));
  // The check after a copy fades in (the rules of motion: the same with reduced motion).
  const checkFade = fadeWhen("check", rules().copy.inMs, () => face() === "check", rules().copy.outMs);
  const copy = (): void => void copyId(id, (text) => Clipboard.writeText(text), mark);
  const open = (): void => {
    const held = untracked(() => heldTask(id));
    if (held !== undefined) props.env.open(held.task);
  };
  const label = (): string => {
    const held = heldTask(id);
    return chipLabel(id, held === undefined ? "" : STATE_WORDS[held.task.state], WORDS.joined);
  };
  const chip = (
    <View
      testID={`chip:${id}`}
      style={FILL} class="h-[calc(var(--u)*21)] flex-row items-center rounded-[calc(var(--u)*6)] bg-fill hover:bg-ink/11 focus-within:ring-2 focus-within:ring-now"
    >
      <BaseButton
        testID={`chip-steps:${id}`}
        focusable={false}
        accessibilityElementsHidden
        onPress={copy}
        onMouseEnter={() => over.set(true)}
        onMouseLeave={() => over.set(false)}
        class="h-full w-[calc(var(--u)*42)] shrink-0 items-center justify-end pl-[calc(var(--u)*8)]"
      >
        <View class="h-full w-[calc(var(--u)*34)] items-center justify-center">
          {() => {
            const now = face();
            if (now === "check" || checkFade.present()) return <Image testID={`chip-copied:${id}`} style={checkFade.style()} src={checkMarkSource(token("ok"))} class="size-[calc(var(--u)*12)]" />;
            if (now === "copy") return <Image testID={`chip-copy-mark:${id}`} src={copyMarkSource(token("ink"))} class="size-[calc(var(--u)*12)]" />;
            return <ChipSteps id={id} env={props.env} />;
          }}
        </View>
      </BaseButton>
      <BaseButton testID={`chip-id:${id}`} accessibilityLabel={label()} onPress={open} class="h-full justify-center px-[calc(var(--u)*8)]">
        <Text style={codeStyle()} class="font-mono text-(length:--fs-code-12) leading-[calc(var(--u)*17)] text-ink">
          {id}
        </Text>
      </BaseButton>
    </View>
  );
  // The text around a chip, when it is selected and copied, takes the id in its place (`copyText`, which the menu around the chip has not).
  return (
    <View copyText={id}>
      <ContextMenu
        presentation="popover"
        popupClass="w-[calc(var(--u)*176)] rounded-(--radius-16) bg-menu p-[calc(var(--u)*6)]"
        popupStyle={popupMotion().popupStyle}
        popupStartingStyle={popupMotion().popupStartingStyle}
        popupEndingStyle={popupMotion().popupEndingStyle}
        trigger={chip}
      >
        <MenuItem testID={`chip-copy:${id}`} onSelect={copy} style={FILL} class={`w-full ${MENU_ITEM_CLASS} hover:bg-fill focus:bg-fill`}>
          <Text class="text-(length:--fs-ui-13) leading-[18px] text-ink">{WORDS.copy}</Text>
        </MenuItem>
      </ContextMenu>
    </View>
  );
}
