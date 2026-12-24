// The message field of a bot's chat (board Composer, states 1 and 2, and the Stop button of state 3): the text,
// the files as chips with their size, progress and reason, a button that adds files, the skills menu, the model's name, the ring
// for the context used, and one round button that sends, or stops a running reply while the field is empty.
// What the field holds is kept by chat (./botfiles.ts), so it is there when the page is left and opened again.
import { computed, effect, Image, keymap, linkedSignal, Picker, signal, Text, token, untracked, View } from "nsh";
import { FILL } from "./motion";
import { Button as BaseButton } from "nsh/base";
import type { InputRef, ViewRef } from "nsh/types";
import type { ChatSettings, Context, Message, OperadClient } from "../src/api/operad-api";
import { commandsFor, moved, skillCommandText, type Command, type MenuList } from "../src/logic/botmenu";
import { chipLine, fieldEmpty, focusAfterRemoval, MAX_FILE_BYTES, uploading, type Chip, incomingOfPicked } from "../src/logic/botfield";
import { contextRing, contextRingSource, ringTokens } from "../src/logic/context";
import { modelTextOf } from "../src/logic/modelnames";
import { listRoom } from "../src/logic/messagefield";
import { WORDS } from "../src/logic/words";
import type { CommandCards } from "../src/logic/commandcard";
import { cardsFor, skillsFor, toolsFor } from "./skills";
import { SkillsMenu, type SettingsPart } from "./skillsmenu";
import { addFiles, heldOf, incomingOfPaste, removeFile } from "./botfiles";
import { shadow } from "./raised";
import { CommandList, ModelMenu } from "./botmenu";
import { MessageCard } from "./messagefield";
import { Icon, IconButton, Problem } from "./ui";
import { WaitingList, type WaitingActions } from "./waiting";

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
  // The chip's edge is a ring drawn inside it, so it takes no room from the 6 and 4 beside what it holds.
  return (
    <View testID={`chip:${chip.key}`} style={{ boxShadow: `inset 0 0 0 1px ${token("edge")}` }} class="h-10 flex-row items-center gap-[calc(var(--u)*8)] rounded-(--radius-12) pr-[calc(var(--u)*4)] pl-[calc(var(--u)*6)]">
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
        style={FILL} class="size-6 shrink-0 items-center justify-center rounded-full hover:bg-hov focus-visible:ring-2 focus-visible:ring-now"
      >
        <Icon name="x" color={token("weak")} />
      </BaseButton>
    </View>
  );
}

/** What the message field names: the bot, else the agent. */
const fieldName = (props: { readonly name?: string; readonly agent?: string }): string => (props.name !== undefined && props.name !== "" ? props.name : (props.agent ?? ""));

/**
 * The foot of a bot's chat. The send button is grey while the field is empty; while a reply runs and the field is
 * empty it is the Stop button; while a file uploads it is off.
 */
export function BotField(props: {
  readonly client: OperadClient;
  readonly chat: string;
  readonly agent?: string;
  /** The bot's name: the message field says it, the agent stays in the model menu. */
  readonly name?: string;
  readonly model?: string;
  readonly modelDisplayName?: string;
  readonly context?: Context;
  readonly running: () => boolean;
  readonly onCompositionChange: (composing: boolean) => void;
  readonly onSend: () => void;
  readonly onStop: () => void;
  /** The message field's own input, for a page that moves the cursor in it. */
  readonly onInput?: (input: InputRef) => void;
  readonly refusal: () => string | undefined;
  readonly columnClass: string;
  /** The height of the chat area, for the expanded field and the "/" list. */
  readonly areaHeight: () => number;
  /** What the chat runs with and what can be chosen; none from an older server: then the model's name is only a name and "/" lists nothing. */
  readonly settings?: () => ChatSettings | undefined;
  /** A choice of the menu: it is for this chat only. */
  readonly onChoose?: (list: MenuList, value: string | null) => void;
  /** /new: the next message starts a new session. */
  readonly onNewChat?: () => void;
  /** /reflect: the bot reflects on its recent chats now; its chat says when reflecting starts and ends. */
  readonly onReview?: () => void;
  /** The messages that wait, none from an older server. */
  readonly waiting?: () => readonly Message[] | undefined;
  readonly waitingActions?: WaitingActions;
  /** The chat's card: /queues, /today and /doctor open it, and are listed where the server has their reads. */
  readonly cards?: CommandCards;
  /** Opens the bot's settings at a part of them; without it the field has no skills menu. */
  readonly onManage?: (part: SettingsPart) => void;
}) {
  const held = heldOf(props.chat);
  // How tall the field with all around it is, and how far down it the card starts: the room of the "/" list and the skills menu.
  const foot = signal(0);
  const above = signal(0);
  let inputRef: InputRef | undefined;
  // The chip whose Remove button takes the focus once the chips are drawn again.
  let focusNext: string | undefined;
  // The menu on the model's name, open at a list when a command asked for it.
  const menu = signal<MenuList | "menu" | undefined>(undefined);
  // "/" at the start of the line: the commands it lists, the one marked, and whether Esc put the list away for this text.
  const skills = skillsFor(props.client, props.chat, () => held.text().startsWith("/"));
  const cards = cardsFor(props.client, () => held.text().startsWith("/"));
  const commands = computed((): readonly Command[] => commandsFor(held.text(), props.settings?.(), skills(), props.cards === undefined ? [] : cards()));
  const marked = linkedSignal(() => {
    commands();
    return 0;
  });
  const away = signal<string | undefined>(undefined);
  // The skills menu beside the plus; the list "/" is away while it is open, so the arrows are the menu's.
  const tools = toolsFor(props.client, props.chat, props.agent);
  // Only whether there is a menu: a list read again does not make the button anew.
  const offered = computed(() => tools.tools() !== undefined);
  const picking = signal(false);
  const fieldAnchor = signal<ViewRef | undefined>(undefined);
  const listed = computed((): boolean => !picking() && commands().length > 0 && away() !== held.text());
  const run = (command: Command): void => {
    // A skill is only put in the field, where the person writes what it is asked for; nothing is sent.
    if (command.skill !== undefined) {
      held.text.set(skillCommandText(untracked(held.text), command.skill));
      void Promise.resolve().then(() => inputRef?.focus());
      return;
    }
    held.text.set("");
    const card = cards().find((name) => name === command.name);
    if (card !== undefined) props.cards?.open(card);
    else if (command.name === "/new") props.onNewChat?.();
    else if (command.name === "/reflect") props.onReview?.();
    else menu.set(command.name === "/model" ? "model" : "effort");
  };
  // Return sends the text, or confirms the command that is marked while the list is shown.
  const submit = (): void => {
    const command = listed() ? commands()[untracked(marked)] : undefined;
    if (command === undefined) props.onSend();
    else run(command);
  };
  effect(() => {
    if (!listed()) return undefined;
    return keymap.bind(
      {
        up: () => marked.set(moved(untracked(marked), untracked(commands).length, "up")),
        down: () => marked.set(moved(untracked(marked), untracked(commands).length, "down")),
        escape: () => away.set(untracked(held.text)),
      },
      { when: "always" },
    );
  });
  const placeholder = fieldName(props) === "" ? WORDS.send : WORDS.messageAgent(fieldName(props));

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
    return <IconButton icon="send" label={WORDS.send} testID="send" big kind={empty ? "well" : "pri"} disabled={uploading(held.chips())} onPress={submit} />;
  };

  return (
    <View class="shrink-0 px-[calc(var(--u)*32)] pb-[calc(var(--u)*24)] pt-[calc(var(--u)*8)]" onLayout={({ bounds }) => foot.set(bounds.size.height)}>
      <View class={`w-full self-center gap-[calc(var(--u)*6)] ${props.columnClass}`}>
        {/* The waiting messages sit on the card with no gap between them. */}
        <View>
          {props.waiting === undefined || props.waitingActions === undefined ? null : <WaitingList messages={props.waiting} actions={props.waitingActions} />}
          <View class="relative" onLayout={({ bounds }) => above.set(bounds.origin.y)}>
            <CommandList
              commands={() => (listed() ? commands() : [])}
              selected={marked}
              room={() => listRoom(props.areaHeight(), foot(), above())}
              onChoose={(index) => {
                const command = untracked(commands)[index];
                if (command !== undefined) run(command);
              }}
            />
            <MessageCard
              areaHeight={props.areaHeight}
              anchor={(el) => fieldAnchor.set(el)}
              onInput={(el) => {
                inputRef = el;
                props.onInput?.(el);
              }}
              placeholder={placeholder}
              value={held.text()}
              {...(held.caret() === undefined ? {} : { caret: held.caret() })}
              pasteMaxSize={MAX_FILE_BYTES}
              onChange={(value) => {
                // What the person writes is theirs: the caret is no longer the program's.
                held.caret.set(undefined);
                held.text.set(value);
              }}
              onCompositionChange={props.onCompositionChange}
              onSubmit={submit}
              onPaste={(paste) => {
                if (paste.files.length + paste.tooLarge.length + paste.uris.length === 0) return;
                void incomingOfPaste(paste).then((found) => addFiles(props.client, props.chat, found));
              }}
              above={
                <>
                  {() => {
                    const chips = held.chips();
                    if (chips.length === 0) return null;
                    return (
                      <View testID="chips" class="mr-[calc(var(--u)*24)] mb-[calc(var(--u)*12)] flex-row flex-wrap gap-[calc(var(--u)*8)]">
                        {chips.map((chip) => (
                          <ChipView
                            chip={chip}
                            onRemove={remove}
                            onButton={(key, el) => {
                              if (focusNext !== key) return;
                              focusNext = undefined;
                              void Promise.resolve().then(() => el.focus());
                            }}
                          />
                        ))}
                      </View>
                    );
                  }}
                </>
              }
            >
              <View class="-ml-2 flex-row gap-[calc(var(--u)*2)]">
                <IconButton icon="plus" label={WORDS.addFile} testID="add-file" big color={token("mid")} onPress={() => void pick()} />
                {() => {
                  const manage = props.onManage;
                  if (manage === undefined || !offered()) return null;
                  return (
                    <SkillsMenu
                      data={tools}
                      anchor={fieldAnchor}
                      room={() => listRoom(props.areaHeight(), foot(), above())}
                      open={picking}
                      onOpenChange={(open) => picking.set(open)}
                      onChoose={(name) => held.text.set(skillCommandText(untracked(held.text), name))}
                      onChosen={() => {
                        inputRef?.focus();
                        inputRef?.setSelection(untracked(held.text).length);
                      }}
                      onManage={manage}
                    />
                  );
                }}
              </View>
              {() => {
                const settings = props.settings?.();
                const choose = props.onChoose;
                if (settings !== undefined && choose !== undefined) {
                  return <ModelMenu settings={settings} agent={props.agent} model={props.model} context={props.context} open={menu} onChoose={choose} />;
                }
                return modelTextOf(props.model, props.modelDisplayName) === "" ? null : (
                  <Text
                    testID="model-name"
                    {...(props.model === undefined || props.model === "" ? {} : { tooltip: <Text class="text-xs text-ink">{props.model}</Text> })}
                    class="mr-[calc(var(--u)*6)] ml-[calc(var(--u)*6)] text-(length:--fs-ui-13) text-weak"
                  >
                    {modelTextOf(props.model, props.modelDisplayName)}
                  </Text>
                );
              }}
              <ContextRing context={props.context} />
              <View class="flex-1" />
              {sendButton}
            </MessageCard>
          </View>
        </View>
        {() => {
          const line = props.refusal();
          return line === undefined ? null : <Problem text={line} />;
        }}
      </View>
    </View>
  );
}
