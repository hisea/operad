// The message field of a bot's chat (board Composer, states 1 and 2, and the Stop button of state 3): the text,
// the files as chips with their size, progress and reason, a button that adds files, the model's name, the ring
// for the context used, and one round button that sends, or stops a running reply while the field is empty.
// What the field holds is kept by chat (./botfiles.ts), so it is there when the page is left and opened again.
import { Image, Picker, Text, token, View } from "nsh";
import { Button as BaseButton, Input } from "nsh/base";
import type { InputRef, ViewRef } from "nsh/types";
import type { Context, OperadClient } from "../src/api/operad-api";
import { chipLine, fieldEmpty, focusAfterRemoval, MAX_FILE_BYTES, uploading, type Chip } from "../src/logic/botfield";
import { contextRing, contextRingSource, ringTokens } from "../src/logic/context";
import { shortModel } from "../src/logic/steps";
import { WORDS } from "../src/logic/words";
import { addFiles, heldOf, incomingOfPaste, incomingOfPicked, removeFile } from "./botfiles";
import { shadow } from "./raised";
import { Refusal } from "./pages";
import { Icon, IconButton } from "./ui";

/**
 * How much of the model's context is used: a 14px ring, `faint` with the used
 * share over it in `weak`, in `warn` when nearly used up. Its tooltip and its
 * accessible name say "Context used" and the percentage. Without numbers
 * there is no ring at all.
 */
export function ContextRing(props: { readonly context: Context | undefined }) {
  const ring = contextRing(props.context);
  if (ring === undefined) return null;
  const colors = ringTokens(ring);
  return (
    <Image
      testID="context-ring"
      role="image"
      accessibilityLabel={ring.label}
      tooltip={<Text class="text-xs text-ink">{ring.label}</Text>}
      src={contextRingSource(ring.fraction, token(colors.track), token(colors.arc))}
      class="size-3.5"
    />
  );
}

/** One file of the message: its picture or the file mark, its name, its size, how it uploads or why it cannot be sent, and the button that takes it back. */
function ChipView(props: { readonly chip: Chip; readonly onRemove: (key: string) => void; readonly onButton: (key: string, el: ViewRef) => void }) {
  const { chip } = props;
  const failed = chip.state === "failed";
  return (
    <View testID={`chip:${chip.key}`} class="h-10 flex-row items-center gap-[calc(var(--u)*8)] rounded-(--radius-12) border border-edge pr-[calc(var(--u)*3)] pl-[calc(var(--u)*5)]">
      <View accessibilityElementsHidden class="size-7 shrink-0 items-center justify-center overflow-hidden rounded-[7px] bg-fill">
        {chip.preview === undefined ? <Icon name="file" color={token("weak")} size={14} /> : <Image testID={`preview:${chip.key}`} src={chip.preview} style={{ objectFit: "cover" }} class="size-7" />}
      </View>
      <View class="min-w-0 shrink">
        <Text testID={`chip-name:${chip.key}`} class="max-w-[200px] text-(length:--fs-ui-13) leading-[15px] font-medium text-ink line-clamp-1">
          {chip.name}
        </Text>
        <Text
          testID={`chip-line:${chip.key}`}
          role="status"
          class={`max-w-[200px] text-xs leading-[15px] tabular-nums line-clamp-1 ${failed ? "text-err" : "text-weak"}`}
        >
          {chipLine(chip)}
        </Text>
      </View>
      <BaseButton
        testID={`remove:${chip.key}`}
        ref={(el: ViewRef) => props.onButton(chip.key, el)}
        accessibilityLabel={WORDS.joined([WORDS.remove, chip.name])}
        onPress={() => props.onRemove(chip.key)}
        class="size-6 shrink-0 items-center justify-center rounded-full hover:bg-hov focus-visible:ring-2 focus-visible:ring-now"
      >
        <Icon name="x" color={token("weak")} />
      </BaseButton>
    </View>
  );
}

/**
 * The foot of a bot's chat. The send button is grey while the field is empty; while a reply runs and the field is
 * empty it is the Stop button; while a file uploads it is off.
 */
export function BotField(props: {
  readonly client: OperadClient;
  readonly chat: string;
  readonly agent?: string;
  readonly model?: string;
  readonly context?: Context;
  readonly running: () => boolean;
  readonly onCompositionChange: (composing: boolean) => void;
  readonly onSend: () => void;
  readonly onStop: () => void;
  readonly refusal: () => string | undefined;
  readonly columnClass: string;
}) {
  const held = heldOf(props.chat);
  let inputRef: InputRef | undefined;
  const buttons = new Map<string, ViewRef>();
  // The chip whose Remove button takes the focus once the chips are drawn again.
  let focusNext: string | undefined;
  const placeholder = props.agent === undefined || props.agent === "" ? WORDS.send : WORDS.messageAgent(props.agent);

  const pick = async (): Promise<void> => {
    let picked: Awaited<ReturnType<typeof Picker.pickFiles>> = [];
    try {
      picked = await Picker.pickFiles({ multiple: true, limit: 10, maxSize: MAX_FILE_BYTES });
    } catch {
      return;
    }
    addFiles(props.client, props.chat, incomingOfPicked(picked));
  };

  const remove = (key: string): void => {
    const next = focusAfterRemoval(held.chips(), key);
    // Set first: the chips are drawn again as the chip goes.
    focusNext = next;
    removeFile(props.client, props.chat, key);
    if (next === undefined) void Promise.resolve().then(() => inputRef?.focus());
  };

  const sendButton = () => {
    const empty = fieldEmpty(held.text(), held.chips());
    if (empty && props.running()) {
      return (
        <BaseButton
          testID="stop"
          accessibilityLabel={WORDS.stop}
          onPress={props.onStop}
          style={{ boxShadow: shadow("pri") }}
          class="size-8 shrink-0 items-center justify-center rounded-full bg-pri focus-visible:ring-2 focus-visible:ring-now"
        >
          <View class="size-[7px] rounded-[2px] bg-onpri" />
        </BaseButton>
      );
    }
    return <IconButton icon="send" label={WORDS.send} testID="send" big kind={empty ? "well" : "pri"} disabled={uploading(held.chips())} onPress={props.onSend} />;
  };

  return (
    <View class="shrink-0 px-[calc(var(--u)*32)] pb-[calc(var(--u)*20)] pt-[calc(var(--u)*8)]">
      <View class={`w-full self-center gap-[calc(var(--u)*6)] ${props.columnClass}`}>
        <View
          testID="message-field"
          onPress={() => inputRef?.focus()}
          style={{ boxShadow: shadow("soft") }}
          class="rounded-(--radius-20) bg-lift pt-[calc(var(--u)*14)] pr-[calc(var(--u)*10)] pb-[calc(var(--u)*10)] pl-[calc(var(--u)*18)] focus-within:ring-2 focus-within:ring-now"
        >
          {() => {
            const chips = held.chips();
            if (chips.length === 0) return null;
            return (
              <View testID="chips" class="mr-[calc(var(--u)*8)] mb-[calc(var(--u)*12)] flex-row flex-wrap gap-[calc(var(--u)*8)]">
                {chips.map((chip) => (
                  <ChipView
                    chip={chip}
                    onRemove={remove}
                    onButton={(key, el) => {
                      buttons.set(key, el);
                      if (focusNext !== key) return;
                      focusNext = undefined;
                      void Promise.resolve().then(() => el.focus());
                    }}
                  />
                ))}
              </View>
            );
          }}
          <Input
            ref={(el) => {
              inputRef = el;
            }}
            testID="draft"
            multiline
            submitBehavior="submit"
            accessibilityLabel={WORDS.send}
            placeholder={placeholder}
            value={held.text()}
            pasteMaxSize={MAX_FILE_BYTES}
            onChange={({ value }) => held.text.set(value)}
            onCompositionChange={({ composing }) => props.onCompositionChange(composing)}
            onSubmit={props.onSend}
            onPaste={(paste) => {
              if (paste.files.length + paste.tooLarge.length + paste.uris.length === 0) return;
              void incomingOfPaste(paste).then((found) => addFiles(props.client, props.chat, found));
            }}
            class="w-full text-(length:--fs-ui-15) leading-5 text-ink placeholder:text-weak"
          />
          <View class="mt-[calc(var(--u)*12)] flex-row items-center gap-[calc(var(--u)*4)]">
            <View class="-ml-2">
              <IconButton icon="plus" label={WORDS.addFile} testID="add-file" big color={token("mid")} onPress={() => void pick()} />
            </View>
            {shortModel(props.model) === "" ? null : (
              <Text testID="model-name" class="mr-[calc(var(--u)*6)] ml-[calc(var(--u)*6)] text-(length:--fs-ui-13) text-weak">
                {shortModel(props.model)}
              </Text>
            )}
            <ContextRing context={props.context} />
            <View class="flex-1" />
            {sendButton}
          </View>
        </View>
        {() => {
          const line = props.refusal();
          return line === undefined ? null : <Refusal text={line} />;
        }}
      </View>
    </View>
  );
}
