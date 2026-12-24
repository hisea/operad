// A task's id in a chat's text: a chip with the task's steps and the id (boards Chat, ChipCopy and ChipCopyDark;
// owner, 2026-12-19). A click on the id opens the task; the steps turn into the copy mark under the pointer and a
// click there copies the id; the chip is one stop of the keyboard (Return and Space open the task) and its menu
// (a secondary click or the menu key) has Copy. The pill outside chats (./taskid.tsx) is another thing.
import { announce, cleanup, Clipboard, computed, Image, signal, Text, token, untracked, View } from "nsh";
import { MENU_ITEM_CLASS } from "./choiceitem";
import { MENU_ITEM } from "../src/logic/menurow";
import { FILL, fadeWhen, popupMotion, rules } from "./motion";
import { Button as BaseButton, ContextMenu, MenuItem, TextView } from "nsh/base";
import type { TextViewDocument } from "nsh/base";
import type { JSX } from "nsh/types";
import type { TaskSummary } from "../src/api/operad-api";
import { readAddress, withPageLinks } from "../src/logic/applinks";
import { visibleCheck } from "../src/logic/steps";
import { checkMarkSource, copyId, copyMark } from "../src/logic/taskid";
import { candidateIds, CHIP_NODE, chipFace, chipLabel, copyMarkSource, withChips } from "../src/logic/taskchip";
import { STATE_WORDS, WORDS } from "../src/logic/words";
import { pageTarget, type PageTarget } from "./pagebook";
import { shadow } from "./raised";
import { endedAgainOf, heldTask, isHeld } from "./taskbook";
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
  /** A finger and no pointer (the phone): a tap anywhere on the chip opens the task, a long press copies the id. */
  readonly touch?: boolean;
  /** Opens the page a link names (./pagebook.ts), with the way back to this page. With none, such a link is its words. */
  readonly openPage?: (target: PageTarget) => void;
}

/** How often chips were made, their steps drawn and a text read for chips, for a check of the page to count: an event of a reply makes no earlier chip again, and an event of a task draws the steps of its chips only. */
export const chipBuilds = { chips: 0, steps: 0, read: 0 };

/** The documents that have a chip in them: the phone's text with one is not selectable. */
const chippedOnes = new WeakSet<TextViewDocument>();

export function holdsChips(document: TextViewDocument): boolean {
  return chippedOnes.has(document);
}

/**
 * A message's text as a read document, when it is not to be shown as it is: with a chip in place of each id the app
 * holds, and a link of operad's own that opens no page here as its words (../src/logic/applinks.ts). Whether an id is
 * held is a signal of its own that changes once: a change of a task makes no reading of any text. Both apps read their
 * chats' text with it.
 */
export function chippedDocument(text: () => string, streaming: boolean, env: ChipEnv | undefined): () => TextViewDocument | undefined {
  return computed((): TextViewDocument | undefined => {
    const now = text();
    const linked = /operad:/i.test(now);
    if (env === undefined && !linked) return undefined;
    // A reconnection makes every open text ask once more for the ids it still does not know.
    if (env !== undefined) endedAgainOf();
    const parsed = TextView.parse(now, { streaming }, []);
    const document = linked ? withPageLinks(parsed, (page) => env?.openPage !== undefined && pageTarget(page) !== undefined) : parsed;
    const changed = document === parsed ? undefined : document;
    if (env === undefined) return changed;
    const ids = candidateIds(document);
    const held = new Set(ids.filter((id) => isHeld(id)));
    if (held.size < ids.length) untracked(() => env.unknown?.());
    if (held.size === 0) return changed;
    chipBuilds.read += 1;
    const chipped = withChips(document, (id) => held.has(id));
    chippedOnes.add(chipped);
    return chipped;
  });
}

/** A press on a link: opens the page it names, when it is an address of the table and the app has that page now. */
export function pressPageLink(url: string, env: ChipEnv | undefined): void {
  const page = readAddress(url);
  const target = page === undefined ? undefined : untracked(() => pageTarget(page));
  if (target !== undefined) env?.openPage?.(target);
}

/** What draws the chips of such a document. */
export function chipRenderer(env: ChipEnv | undefined): (node: { readonly name: string; readonly text?: string | null }) => JSX.Element {
  return (node) => (node.name === CHIP_NODE && env !== undefined ? <TaskChip id={node.text ?? ""} env={env} /> : <View />);
}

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

// The two halves of a chip, the same with a pointer and under a finger.
const STEPS_SLOT = "h-full w-[calc(var(--u)*42)] shrink-0 items-center justify-end pl-[calc(var(--u)*8)]";
const ID_SLOT = "h-full justify-center px-[calc(var(--u)*8)]";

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
        class={STEPS_SLOT}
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
      <BaseButton testID={`chip-id:${id}`} accessibilityLabel={label()} onPress={open} class={ID_SLOT}>
        <Text style={codeStyle()} class="font-mono text-(length:--fs-code-12) leading-[calc(var(--u)*17)] text-ink">
          {id}
        </Text>
      </BaseButton>
    </View>
  );
  // The text around a chip, when it is selected and copied, takes the id in its place (`copyText`, which the menu around the chip has not).
  if (props.env.touch === true) {
    const hold = (): void => {
      void copyId(id, (text) => Clipboard.writeText(text), mark).then((done) => {
        if (done) announce(WORDS.copied);
      });
    };
    // After a copy the check takes the steps' place and the word the id's, at the chip's own width.
    return (
      <View copyText={id}>
        <View
          testID={`chip:${id}`}
          role="button"
          accessible
          accessibilityLabel={label()}
          onPress={open}
          onLongPress={hold}
          hitSlop={{ top: 12, bottom: 12, left: 0, right: 0 }}
          style={FILL}
          class="h-[calc(var(--u)*21)] flex-row items-center rounded-[calc(var(--u)*6)] bg-fill focus-visible:ring-2 focus-visible:ring-now"
        >
          <View class={STEPS_SLOT}>
            <View class="h-full w-[calc(var(--u)*34)] items-center justify-center">
              {() => (copied() ? <Image testID={`chip-copied:${id}`} src={checkMarkSource(token("ok"))} class="size-[calc(var(--u)*12)]" /> : <ChipSteps id={id} env={props.env} />)}
            </View>
          </View>
          <View class={`relative ${ID_SLOT}`}>
            {() => (
              <Text style={codeStyle()} class={`font-mono text-(length:--fs-code-12) leading-[calc(var(--u)*17)] ${copied() ? "invisible" : "text-ink"}`}>
                {id}
              </Text>
            )}
            {() =>
              copied() ? (
                <View class="absolute top-0 right-0 bottom-0 left-0 items-center justify-center">
                  <Text testID={`chip-copied-word:${id}`} class="font-sans text-xs leading-none font-medium text-ink">
                    {WORDS.copied}
                  </Text>
                </View>
              ) : null
            }
          </View>
        </View>
      </View>
    );
  }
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
        <MenuItem testID={`chip-copy:${id}`} onSelect={copy} style={FILL} class={`w-full ${MENU_ITEM_CLASS} ${MENU_ITEM}`}>
          <Text class="text-(length:--fs-ui-13) leading-[18px] text-ink">{WORDS.copy}</Text>
        </MenuItem>
      </ContextMenu>
    </View>
  );
}
