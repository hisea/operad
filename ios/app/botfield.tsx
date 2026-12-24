// What stands at the foot of a bot's chat on the phone: the messages that wait above the field, and the field itself
// (desktop board Composer, states 1 to 3, in the phone's measures: every target at least 44, the field a raised pill
// 52 tall that becomes a card of radius 20 while files are in it, sizes 12, 14 and 16 only). The phone's boards draw
// the field with the add button, the ring that opens the model sheet (./chatmenu.tsx), the text and the send button,
// and the list "/" opens above it (boards BotChat, BotReview); the files, Stop and the waiting messages are the
// desktop's, with the same words.
import { computed, effect, Image, Picker, Scroll, signal, Text, token, untracked, View, type Signal } from "nsh";
import { Button as BaseButton, Input } from "nsh/base";
import type { InputRef } from "nsh/types";
import { cardsFor, skillsFor } from "../../desktop/app/skills";
import type { CommandCards } from "../../desktop/src/logic/commandcard";
import type { Message } from "../../desktop/src/api/operad-api";
import { Icon } from "../../desktop/app/ui";
import { shadow } from "../../desktop/app/raised";
import { MAX_FILE_BYTES, chipLine, fieldEmpty, uploading, type Chip, incomingOfPicked, oneAtATime } from "../../desktop/src/logic/botfield";
import { commandsFor, skillCommandText, waitingLine, type Command } from "../../desktop/src/logic/botmenu";
import { codeStyle } from "../../desktop/app/typeface";
import { WORDS } from "../../desktop/src/logic/words";
import { MENU_ON } from "../../desktop/src/logic/menurow";
import type { ChatSession } from "./chat";
import { ChatMenuButton, ChatMenuSheet, type ChatMenu } from "./chatmenu";
import { addFiles, heldOf, incomingOfPictures, removeFile } from "./files";
import { RoundButton } from "./ui";

/** One file of the message: its picture or the file mark, its name, how it uploads, its size or why it cannot be sent, and the button that takes it back (44 across). */
function ChipView(props: { readonly chip: Chip; readonly onRemove: (key: string) => void }) {
  const { chip } = props;
  const failed = chip.state === "failed";
  return (
    <View testID={`chip:${chip.key}`} class="min-h-11 max-w-full flex-row items-center gap-2 rounded-(--radius-12) bg-fill pl-[6px]">
      <View accessibilityElementsHidden class="size-8 shrink-0 items-center justify-center overflow-hidden rounded-(--radius-8) bg-sheet">
        {chip.preview === undefined ? <Icon name="file" color={token("weak")} size={14} /> : <Image testID={`preview:${chip.key}`} src={chip.preview} style={{ objectFit: "cover" }} class="size-8" />}
      </View>
      <View class="min-w-0 shrink">
        <Text testID={`chip-name:${chip.key}`} class="max-w-[170px] text-sm leading-[18px] font-medium text-ink line-clamp-1">
          {chip.name}
        </Text>
        <Text testID={`chip-line:${chip.key}`} role="status" class={`max-w-[170px] text-xs leading-[15px] tabular-nums line-clamp-1 ${failed ? "text-err" : "text-weak"}`}>
          {chipLine(chip)}
        </Text>
      </View>
      <BaseButton
        testID={`remove:${chip.key}`}
        accessibilityLabel={WORDS.joined([WORDS.remove, chip.name])}
        onPress={() => props.onRemove(chip.key)}
        class="size-11 shrink-0 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-now"
      >
        <Icon name="x" color={token("weak")} size={16} />
      </BaseButton>
    </View>
  );
}

/** Stop: round, 44, the primary's fill, with the square of the desktop's. */
function StopButton(props: { readonly onPress: () => void }) {
  return (
    <BaseButton
      testID="stop"
      accessibilityLabel={WORDS.stop}
      onPress={props.onPress}
      style={{ boxShadow: shadow("pri") }}
      class="size-11 shrink-0 items-center justify-center rounded-full bg-pri focus-visible:ring-2 focus-visible:ring-now"
    >
      <View class="size-[10px] rounded-[2px] bg-onpri" />
    </BaseButton>
  );
}

/** The commands "/" at the start of the line lists, above the field; the first is the one Return runs (board BotReview). */
export function CommandList(props: { readonly commands: () => readonly Command[]; readonly onChoose: (command: Command) => void }) {
  return (
    <>
      {() => {
        const commands = props.commands();
        if (commands.length === 0) return null;
        return (
          <View testID="commands" role="listbox" accessibilityLabel={WORDS.commands} style={{ boxShadow: shadow("pop") }} class="mb-2 rounded-(--radius-20) bg-menu p-[6px]">
            <Scroll testID="command-rows" class="max-h-[264px]">
              {commands.map((command, at) => (
                <BaseButton
                  testID={`command:${command.name}`}
                  role="option"
                  accessibilityState={{ selected: at === 0 }}
                  accessibilityLabel={WORDS.joined([command.name, command.line])}
                  onPress={() => props.onChoose(command)}
                  class={`min-h-[52px] w-full shrink-0 justify-center rounded-[14px] px-[14px] py-2 focus-visible:ring-2 focus-visible:ring-now ${at === 0 ? MENU_ON : ""}`}
                >
                  <Text style={codeStyle()} class="font-mono text-sm leading-5 font-semibold text-ink">
                    {command.name}
                  </Text>
                  {command.line === "" ? null : <Text class="text-sm leading-5 text-mid line-clamp-2">{command.line}</Text>}
                </BaseButton>
              ))}
            </Scroll>
          </View>
        );
      }}
    </>
  );
}

/** The bot's message field: files, text and Send, which is Stop while a reply runs and nothing is written. */
export function BotMessageField(props: {
  readonly session: ChatSession;
  readonly name: () => string | undefined;
  readonly onComposition: (composing: boolean) => void;
  readonly composing: () => boolean;
  /** /new: a new topic of the bot, opened. */
  readonly onNewTopic: () => void;
  /** /reflect: the bot reflects on its recent chats now. */
  readonly onReflect: () => void;
  /** The chat's card: /queues, /today and /doctor open it, and are listed where the server has their reads. */
  readonly cards: CommandCards;
  /** The message field's own input, for a page that moves the cursor in it. */
  readonly onInput?: (input: InputRef) => void;
}) {
  const { session } = props;
  const held = heldOf(session.chat);
  let inputRef: InputRef | undefined;
  // What the model sheet shows; a command opens it at its list.
  const menu = signal<ChatMenu>(undefined);
  const settings = () => session.view()?.settings;
  // "/" at the start of the line lists the commands the server's settings carry; Return and Send run the first.
  const skills = skillsFor(session.client, session.chat, () => held.text().startsWith("/"));
  const cards = cardsFor(session.client, () => held.text().startsWith("/"));
  const commands = computed((): readonly Command[] => commandsFor(held.text(), settings(), skills(), cards()));
  const run = (command: Command): void => {
    // A skill is only put in the field, where the person writes what it is asked for; nothing is sent.
    if (command.skill !== undefined) {
      held.text.set(skillCommandText(untracked(held.text), command.skill));
      void Promise.resolve().then(() => inputRef?.focus());
      return;
    }
    held.text.set("");
    const card = cards().find((name) => name === command.name);
    if (card !== undefined) {
      props.cards.open(card);
      return;
    }
    switch (command.name) {
      case "/new":
        props.onNewTopic();
        return;
      case "/reflect":
        props.onReflect();
        return;
      case "/model":
        menu.set("model");
        return;
      case "/effort":
        menu.set("effort");
        return;
    }
  };
  const send = (): void => {
    const command = untracked(commands)[0];
    if (command !== undefined && !props.composing()) run(command);
    else void session.sendBot(props.composing());
  };
  const pickFiles = async (): Promise<void> => {
    let picked: Awaited<ReturnType<typeof Picker.pickFiles>> = [];
    try {
      picked = await Picker.pickFiles({ multiple: true, limit: 10, maxSize: MAX_FILE_BYTES });
    } catch {
      return;
    }
    addFiles(session.client, session.chat, incomingOfPicked(picked));
  };
  const pickPictures = async (): Promise<void> => {
    let picked: Awaited<ReturnType<typeof Picker.pickImages>> = [];
    try {
      picked = await Picker.pickImages({ multiple: true, limit: 10 });
    } catch {
      return;
    }
    addFiles(session.client, session.chat, incomingOfPictures(picked));
  };
  const sendButton = () => {
    const empty = fieldEmpty(held.text(), held.chips());
    if (empty && session.running()) return <StopButton onPress={() => void session.stopReply()} />;
    return (
      <RoundButton
        icon="send"
        label={WORDS.send}
        testID="send"
        color={token(empty ? "weak" : "onpri")}
        box={empty ? "bg-well" : "bg-pri"}
        {...(empty ? {} : { style: { boxShadow: shadow("pri") } })}
        disabled={uploading(held.chips())}
        onPress={send}
      />
    );
  };
  return (
    <View>
    <CommandList commands={commands} onChoose={run} />
    <ChatMenuSheet
      open={menu}
      settings={settings}
      context={() => session.view()?.context}
      agent={() => session.view()?.agent}
      model={() => session.view()?.model}
      onChoose={(list, value) => void session.choose(list, value)}
    />
    <View
      testID="message-field"
      onPress={() => inputRef?.focus()}
      style={{ boxShadow: shadow("soft") }}
      class={`${held.chips().length === 0 ? "rounded-full" : "rounded-(--radius-20)"} bg-lift focus-within:ring-2 focus-within:ring-now`}
    >
      {() => {
        const chips = held.chips();
        if (chips.length === 0) return null;
        return (
          <View testID="chips" class="flex-row flex-wrap gap-2 px-2 pt-2">
            {chips.map((chip) => (
              <ChipView chip={chip} onRemove={(key) => removeFile(session.client, session.chat, key)} />
            ))}
          </View>
        );
      }}
      <View class="h-[52px] flex-row items-center py-1 pr-1 pl-1">
        <RoundButton icon="plus" label={WORDS.addFile} testID="add-file" color={token("mid")} onPress={() => void pickFiles()} />
        <RoundButton icon="clip" label={WORDS.addFile} testID="add-picture" color={token("mid")} onPress={() => void pickPictures()} />
        <ChatMenuButton settings={settings} context={() => session.view()?.context} open={menu} />
        <Input
          ref={(el) => {
            inputRef = el;
            if (el !== null && el !== undefined) props.onInput?.(el);
          }}
          testID="draft"
          accessibilityLabel={WORDS.send}
          placeholder={(() => {
            const name = props.name();
            return name === undefined || name === "" ? WORDS.send : WORDS.messageAgent(name);
          })()}
          submitBehavior="submit"
          value={held.text()}
          {...(held.caret() === undefined ? {} : { autoFocus: true, selectedRange: { start: held.caret() ?? 0 } })}
          onChange={({ value }) => {
            // What the person writes is theirs: the caret is no longer the program's.
            held.caret.set(undefined);
            held.text.set(value);
          }}
          onCompositionChange={({ composing }) => props.onComposition(composing)}
          onSubmit={send}
          class="h-11 min-w-0 flex-1 pl-2 text-base text-ink placeholder:text-weak"
        />
        {sendButton}
      </View>
    </View>
    </View>
  );
}

/** What editing holds, for the whole list: the line being edited, its text so far, and whether an input method composes in it. */
interface Editing {
  readonly id: Signal<string | undefined>;
  readonly draft: Signal<string>;
  readonly busy: Signal<boolean>;
  readonly composing: Signal<boolean>;
}

function Ghost(props: { readonly testID: string; readonly label: string; readonly name: string; readonly disabled?: boolean; readonly onPress: () => void }) {
  return (
    <BaseButton
      testID={props.testID}
      accessibilityLabel={WORDS.joined([props.label, props.name])}
      disabled={props.disabled === true}
      onPress={props.onPress}
      class={`h-11 shrink-0 items-center justify-center rounded-full px-3 focus-visible:ring-2 focus-visible:ring-now ${props.disabled === true ? "opacity-45" : ""}`}
    >
      <Text class="text-xs leading-none font-medium text-mid">{props.label}</Text>
    </BaseButton>
  );
}

/** One line: the message's text, or its files' names when it has no text, and the three buttons; Edit turns it into a field with Save and Cancel. */
function Line(props: { readonly message: () => Message; readonly id: string; readonly session: ChatSession; readonly editing: Editing }) {
  const { editing, session } = props;
  const text = computed(() => waitingLine(props.message()));
  const mayBeEmpty = (): boolean => props.message().attachments.length > 0;
  const mine = computed(() => editing.id() === props.id);
  const act = (run: () => Promise<boolean>): Promise<boolean> => oneAtATime(editing.busy, run);
  const empty = (): boolean => editing.draft().trim() === "" && !mayBeEmpty();
  const save = async (): Promise<void> => {
    if (!mine() || empty() || editing.composing()) return;
    if (await act(() => session.editWaiting(props.id, editing.draft().trim()))) editing.id.set(undefined);
  };
  return (
    <View testID={`waiting:${props.id}`} class="min-h-11 flex-row items-center gap-1 pr-1 pl-[14px]">
      {() => {
        if (!mine()) {
          return (
            <>
              <Text testID={`waiting-text:${props.id}`} class="min-w-0 flex-1 text-sm leading-5 text-ink line-clamp-1">
                {text()}
              </Text>
              <Ghost
                testID={`edit:${props.id}`}
                label={WORDS.edit}
                name={text()}
                onPress={() => {
                  editing.draft.set(props.message().text);
                  editing.composing.set(false);
                  editing.id.set(props.id);
                }}
              />
              <Ghost testID={`withdraw:${props.id}`} label={WORDS.withdraw} name={text()} disabled={editing.busy()} onPress={() => void act(() => session.withdrawWaiting(props.id))} />
              <Ghost testID={`send-now:${props.id}`} label={WORDS.send} name={text()} disabled={editing.busy()} onPress={() => void act(() => session.sendWaiting(props.id))} />
            </>
          );
        }
        return (
          <>
            <Input
              testID={`waiting-edit:${props.id}`}
              multiline
              autoFocus
              submitBehavior="submit"
              accessibilityLabel={WORDS.edit}
              value={editing.draft()}
              onChange={({ value }) => editing.draft.set(value)}
              onCompositionChange={({ composing }) => editing.composing.set(composing)}
              onSubmit={() => void save()}
              class="min-w-0 flex-1 py-[10px] text-sm leading-5 text-ink"
            />
            <Ghost testID={`save:${props.id}`} label={WORDS.save} name={text()} disabled={editing.busy() || empty()} onPress={() => void save()} />
            <Ghost testID={`cancel:${props.id}`} label={WORDS.cancel} name={text()} onPress={() => editing.id.set(undefined)} />
          </>
        );
      }}
    </View>
  );
}

/** The waiting messages, under a line that counts them. Nothing when none waits, or when the server does not say. */
export function WaitingStrip(props: { readonly session: ChatSession }) {
  const { session } = props;
  const messages = (): readonly Message[] | undefined => session.view()?.waiting;
  const editing: Editing = { id: signal<string | undefined>(undefined), draft: signal(""), busy: signal(false), composing: signal(false) };
  // A line that goes (sent, withdrawn, here or by another client) ends its editing.
  effect(() => {
    const id = editing.id();
    if (id !== undefined && !(messages() ?? []).some((message) => message.id === id)) editing.id.set(undefined);
  });
  return (
    <>
      {() => {
        const all = messages() ?? [];
        if (all.length === 0) return null;
        return (
          <View testID="waiting" class="mx-3 rounded-t-(--radius-16) bg-fill pt-2 pb-1">
            <View class="flex-row gap-2 px-[14px] pb-1">
              <Text testID="waiting-count" class="text-xs font-medium text-mid">
                {WORDS.queuedCount(all.length)}
              </Text>
              <Text class="text-xs text-weak">{WORDS.sentWhenReplyEnds}</Text>
            </View>
            {all.map((message) => (
              <Line id={message.id} message={() => (messages() ?? []).find((one) => one.id === message.id) ?? message} session={session} editing={editing} />
            ))}
          </View>
        );
      }}
    </>
  );
}
