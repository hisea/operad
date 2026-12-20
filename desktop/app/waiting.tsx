// The messages that wait for the reply to end (board Composer, state 3), above the message field in the order they
// are sent: each with Edit, Withdraw and Send (now). Edit turns the line into a field with Save and Cancel; Return
// saves and Esc leaves it as it was. What another client changes shows here, as the chat's events bring it.
import { computed, effect, keymap, signal, Text, View, type Signal } from "nsh";
import { FILL } from "./motion";
import { Button as BaseButton, Input } from "nsh/base";
import type { Message } from "../src/api/operad-api";
import { waitingLine } from "../src/logic/botmenu";
import { WORDS } from "../src/logic/words";

/** What the lines ask of the page; each answers whether it was done (a refusal is shown by the page and leaves the line as it was). */
export interface WaitingActions {
  readonly edit: (id: string, text: string) => Promise<boolean>;
  readonly withdraw: (id: string) => Promise<boolean>;
  readonly sendNow: (id: string) => Promise<boolean>;
}

function Ghost(props: { readonly testID: string; readonly label: string; readonly name: string; readonly disabled?: boolean; readonly onPress: () => void }) {
  return (
    <BaseButton
      testID={props.testID}
      accessibilityLabel={WORDS.joined([props.label, props.name])}
      disabled={props.disabled === true}
      onPress={props.onPress}
      style={FILL} class={`h-[26px] shrink-0 items-center justify-center rounded-full px-[calc(var(--u)*12)] hover:bg-hov focus-visible:ring-2 focus-visible:ring-now ${props.disabled === true ? "opacity-45" : ""}`}
    >
      <Text class="text-xs leading-none font-medium text-mid">{props.label}</Text>
    </BaseButton>
  );
}

/** What editing holds, for the whole list: the line being edited and its text so far. */
interface Editing {
  readonly id: Signal<string | undefined>;
  readonly draft: Signal<string>;
  readonly busy: Signal<boolean>;
  /** An input method is composing in the field: Return and Save do nothing until it commits. */
  readonly composing: Signal<boolean>;
}

/** One line: the message's text, or its files' names when it has no text, and the three buttons. */
function Line(props: { readonly message: () => Message; readonly id: string; readonly actions: WaitingActions; readonly editing: Editing }) {
  const { editing } = props;
  const text = computed(() => waitingLine(props.message()));
  const mayBeEmpty = (): boolean => props.message().attachments.length > 0;
  const mine = computed(() => editing.id() === props.id);
  const act = async (run: () => Promise<boolean>): Promise<boolean> => {
    if (editing.busy()) return false;
    editing.busy.set(true);
    try {
      return await run();
    } finally {
      editing.busy.set(false);
    }
  };
  const empty = (): boolean => editing.draft().trim() === "" && !mayBeEmpty();
  const save = async (): Promise<void> => {
    if (!mine() || empty() || editing.composing()) return;
    if (await act(() => props.actions.edit(props.id, editing.draft().trim()))) editing.id.set(undefined);
  };
  return (
    <View testID={`waiting:${props.id}`} class="min-h-9 flex-row items-center gap-[calc(var(--u)*8)] pr-[calc(var(--u)*6)] pl-[calc(var(--u)*14)]">
      {() => {
        if (!mine()) {
          return (
            <>
              <Text testID={`waiting-text:${props.id}`} class="min-w-0 flex-1 text-(length:--fs-ui-14) text-ink line-clamp-1">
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
              <Ghost testID={`withdraw:${props.id}`} label={WORDS.withdraw} name={text()} disabled={editing.busy()} onPress={() => void act(() => props.actions.withdraw(props.id))} />
              <Ghost testID={`send-now:${props.id}`} label={WORDS.send} name={text()} disabled={editing.busy()} onPress={() => void act(() => props.actions.sendNow(props.id))} />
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
              class="min-w-0 flex-1 py-[calc(var(--u)*6)] text-(length:--fs-ui-14) leading-5 text-ink"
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
export function WaitingList(props: { readonly messages: () => readonly Message[] | undefined; readonly actions: WaitingActions }) {
  const editing: Editing = { id: signal<string | undefined>(undefined), draft: signal(""), busy: signal(false), composing: signal(false) };
  // Esc leaves the line as it was: the newest binding takes the key from the page's own.
  effect(() => {
    if (editing.id() === undefined) return undefined;
    return keymap.bind("escape", () => editing.id.set(undefined), { when: "always" });
  });
  // A line that goes (sent, withdrawn, here or by another client) ends its editing.
  effect(() => {
    const id = editing.id();
    if (id !== undefined && !(props.messages() ?? []).some((message) => message.id === id)) editing.id.set(undefined);
  });
  return (
    <>
      {() => {
        const all = props.messages() ?? [];
        if (all.length === 0) return null;
        return (
          <View testID="waiting" class="mx-[calc(var(--u)*12)] rounded-t-(--radius-14) bg-fill px-[calc(var(--u)*2)] pt-[calc(var(--u)*8)] pb-[calc(var(--u)*4)]">
            <View class="flex-row gap-[calc(var(--u)*8)] px-[calc(var(--u)*14)] pb-[calc(var(--u)*4)]">
              <Text testID="waiting-count" class="text-xs font-medium text-mid">
                {WORDS.queuedCount(all.length)}
              </Text>
              <Text class="text-xs text-weak">{WORDS.sentWhenReplyEnds}</Text>
            </View>
            {all.map((message) => (
              <Line id={message.id} message={() => (props.messages() ?? []).find((one) => one.id === message.id) ?? message} actions={props.actions} editing={editing} />
            ))}
          </View>
        );
      }}
    </>
  );
}
