// The message field's card, the one part of every message field (a bot's chat, a task's message):
// the text, what stands above it (the files), the row of buttons under it, and the line on the top right corner that
// makes the card half the height of the chat and back (boards ComposerExpand*). Not expanded, the text grows to six
// lines and then scrolls inside. The choice holds for the window while it is open and is not saved.
import { Image, signal, Text, token, untracked, View } from "nsh";
import { Button as BaseButton, Input } from "nsh/base";
import type { InputRef, JSX, PasteEvent, ViewRef } from "nsh/types";
import { cornerLook, cornerSource, expandedHeight } from "../src/logic/messagefield";
import { WORDS } from "../src/logic/words";
import { openClose } from "./motion";
import { shadow } from "./raised";
import { scale } from "./scale";

const expanded = signal(false);
// The card on the screen now: what moves when the choice changes.
let shownCard: ViewRef | undefined;

function setExpanded(next: boolean): void {
  if (untracked(expanded) === next) return;
  openClose(shownCard, "message-box", next);
  expanded.set(next);
}

/** A message was sent: the field goes back to its own size. */
export const collapseMessageBox = (): void => setExpanded(false);

export function MessageCard(props: {
  /** The height of the chat area, below the toolbar to the window's bottom; 0 until it is laid out. */
  readonly areaHeight: () => number;
  readonly placeholder: string;
  readonly value: string;
  // Where the caret stands while the program gives it (UTF-16 units); the field takes the focus then.
  readonly caret?: number;
  readonly onChange: (value: string) => void;
  readonly onCompositionChange: (composing: boolean) => void;
  readonly onSubmit: () => void;
  readonly onPaste?: (paste: PasteEvent) => void;
  readonly pasteMaxSize?: number;
  readonly onInput?: (input: InputRef) => void;
  /** Given the place on the card's top edge, 22 in, that a menu over the field opens at. */
  readonly anchor?: (el: ViewRef) => void;
  /** What stands above the text: the attached files. */
  readonly above?: JSX.Element;
  /** The row of buttons. */
  readonly children: JSX.Element;
}) {
  let input: InputRef | undefined;
  const hover = signal(false);
  const pressed = signal(false);
  // The corner takes the focus from the keyboard only: a click on it never does.
  const onCorner = signal(false);
  const inCard = signal(false);
  const aboveHeight = signal(0);
  const height = (): number | undefined => (expanded() && props.areaHeight() > 0 ? expandedHeight(props.areaHeight(), aboveHeight(), scale()) : undefined);
  const look = () => cornerLook({ hover: hover(), pressed: pressed(), keyboard: onCorner(), fieldFocused: inCard() });
  const word = (): string => (expanded() ? WORDS.collapseMessageBox : WORDS.expandMessageBox);
  const toggle = (): void => {
    setExpanded(!untracked(expanded));
    // A click leaves the caret in the text; from the keyboard the focus stays on the corner.
    if (!untracked(onCorner)) input?.focus();
  };
  // The ring of the focused field is drawn with the card's own shadow: an inline shadow stands over a class's ring.
  // With the keyboard on the corner, the line alone says where the focus is: the field has no ring then.
  const sized = () => {
    const boxShadow = inCard() && !onCorner() ? `0 0 0 2px ${token("now")}, ${shadow("soft")}` : shadow("soft");
    const now = height();
    return now === undefined ? { boxShadow } : { boxShadow, height: now };
  };
  return (
    <View
      testID="message-field"
      ref={(el: ViewRef) => {
        shownCard = el;
      }}
      onPress={() => input?.focus()}
      onFocusIn={() => inCard.set(true)}
      onFocusOut={() => inCard.set(false)}
      style={sized()}
      class="rounded-(--radius-20) bg-lift pt-[calc(var(--u)*12)] pr-[calc(var(--u)*10)] pb-[calc(var(--u)*10)] pl-[calc(var(--u)*16)]"
    >
      {props.anchor === undefined ? null : <View ref={(el: ViewRef) => props.anchor?.(el)} class="absolute top-0 left-[22px] h-0 w-px" />}
      <BaseButton
        testID="expand"
        accessibilityLabel={word()}
        expanded={expanded()}
        tooltip={<Text class="text-xs text-ink">{word()}</Text>}
        onPress={toggle}
        onPressDown={() => pressed.set(true)}
        onPressUp={() => pressed.set(false)}
        onMouseEnter={() => hover.set(true)}
        onMouseLeave={() => hover.set(false)}
        onFocusIn={() => onCorner.set(true)}
        onFocusOut={() => onCorner.set(false)}
        class="absolute top-0 right-0 size-8 cursor-pointer"
      >
        <Image testID={`expand-line:${look().color}:${look().width}`} src={cornerSource(token(look().color), look().width)} class="size-8" />
      </BaseButton>
      {/* This box spans the corner: it takes no press of its own. */}
      <View style={{ pointerEvents: "box-none" }} class="shrink-0" onLayout={({ bounds }) => aboveHeight.set(bounds.size.height)}>
        {props.above}
      </View>
      <Input
        ref={(el) => {
          input = el;
          props.onInput?.(el);
        }}
        testID="draft"
        multiline
        submitBehavior="submit"
        accessibilityLabel={WORDS.send}
        placeholder={props.placeholder}
        value={props.value}
        {...(props.caret === undefined ? {} : { autoFocus: true, selectedRange: { start: props.caret } })}
        {...(props.pasteMaxSize === undefined ? {} : { pasteMaxSize: props.pasteMaxSize })}
        onChange={({ value }) => props.onChange(value)}
        onCompositionChange={({ composing }) => props.onCompositionChange(composing)}
        onSubmit={props.onSubmit}
        onPaste={(paste) => props.onPaste?.(paste)}
        // 24 at the right keeps the text off the corner. Six lines of 22 and the 20 of padding make 152.
        class={`mt-[calc(var(--u)*-12)] mr-[calc(var(--u)*24)] mb-[calc(var(--u)*-8)] pt-[calc(var(--u)*12)] pb-[calc(var(--u)*8)] text-(length:--fs-ui-15) leading-[calc(var(--u)*22)] text-ink placeholder:text-weak ${height() === undefined ? "max-h-[calc(var(--u)*152)]" : "min-h-[calc(var(--u)*42)] flex-1"}`}
      />
      <View testID="field-row" class="mt-[calc(var(--u)*12)] shrink-0 flex-row items-center gap-[calc(var(--u)*4)]">
        {props.children}
      </View>
    </View>
  );
}
