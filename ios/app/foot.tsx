// What stands at the foot of an opened chat (boards Task, TaskPending): the
// open question docked with its options and its answer field, or the message
// field; above the field the buttons of a pending task and what the person is
// asked about Done or Close. Every target is at least 44, buttons and fields 52.
import { computed, Image, signal, Text, token, untracked, View } from "nsh";
import { CommandList } from "./botfield";
import { cardsFor } from "../../desktop/app/skills";
import { commandsFor, type Command } from "../../desktop/src/logic/botmenu";
import type { CommandCards } from "../../desktop/src/logic/commandcard";
import { Button as BaseButton, Input } from "nsh/base";
import type { InputRef } from "nsh/types";
import type { Question } from "../../desktop/src/api/operad-api";
import { iconSource } from "../../desktop/src/logic/icons";
import { messageOf } from "../../desktop/src/logic/host";
import { choiceWord } from "../../desktop/src/logic/serverquestion";
import { WORDS } from "../../desktop/src/logic/words";
import { shadow } from "../../desktop/app/raised";
import { readStyle } from "../../desktop/app/typeface";
import type { ChatSession } from "./chat";
import type { TaskControls } from "./controls";
import type { QuestionDrafts } from "./drafts";
import { ActionButton, RoundButton } from "./ui";

/** A question an agent asks, docked at the foot on a raised card (radius 20): its options (radius 12, the chosen one on `well`) and the answer field (a pill on `well`). */
export function QuestionCard(props: {
  readonly session: ChatSession;
  readonly drafts: QuestionDrafts;
  readonly question: () => Question;
}) {
  const { session, drafts } = props;
  const id = untracked(props.question).id;
  const chat = session.chat;
  const text = () => drafts.text(chat, id);
  // What the question offers is read as it changes; a pick that is no longer offered is not one any more.
  const choices = computed(() => props.question().choices ?? [], { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const freeText = computed(() => props.question().freeText === true);
  const multiple = computed(() => props.question().multiple === true);
  const yesNo = computed(() => choices().length === 0 && !freeText());
  const picked = computed(() => {
    const offered = choices().map((choice) => choice.label);
    return drafts.picked(chat, id).filter((label) => offered.includes(label));
  });
  const refusal = signal<string | undefined>(undefined);
  const sending = signal(false);
  let inputRef: InputRef | undefined;
  const send = async (given: Parameters<ChatSession["answer"]>[1]): Promise<void> => {
    if (sending()) return;
    sending.set(true);
    refusal.set(undefined);
    try {
      if (await session.answer(id, given, untracked(props.question))) drafts.drop(chat, id);
    } catch (error) {
      if (!session.aborted) refusal.set(messageOf(error));
    } finally {
      sending.set(false);
    }
  };
  const submit = (): void => void send({ choices: picked(), text: text() });
  return (
    <View testID={`question-card:${id}`} style={{ boxShadow: shadow("soft") }} class="rounded-(--radius-20) bg-lift px-2 pt-4 pb-2">
      <Text testID={`question-text:${id}`} style={readStyle()} class="mx-[10px] mb-2 font-(family-name:--font-read) text-base leading-[22px] font-semibold text-ink">
        {() => props.question().text}
      </Text>
      {() =>
        yesNo() ? (
          <View class="flex-row gap-2 px-[10px] pb-1">
            <ActionButton label={WORDS.no} testID={`no:${id}`} kind="fill" onPress={() => void send({ allow: false })} />
            <ActionButton label={WORDS.yes} testID={`yes:${id}`} kind="pri" onPress={() => void send({ allow: true })} />
          </View>
        ) : null
      }
      {() =>
        choices().length === 0 ? null : (
        <View class="gap-[2px]">
          {choices().map((choice, index) => {
            const on = (): boolean => picked().includes(choice.label);
            return (
              <BaseButton
                testID={`choice:${id}:${index}`}
                role={multiple() ? "checkbox" : "button"}
                accessibilityState={{ checked: on() }}
                selected={on()}
                onPress={() => {
                  if (multiple()) {
                    const now = picked();
                    drafts.setPicked(chat, id, on() ? now.filter((label) => label !== choice.label) : [...now, choice.label]);
                  } else void send({ choice: choice.label, text: text() });
                }}
                class={`min-h-[50px] w-full flex-row items-center gap-3 rounded-(--radius-12) px-3 py-[6px] focus-visible:ring-2 focus-visible:ring-now ${on() ? "bg-well" : ""}`}
              >
                <Text class={`w-[14px] text-sm font-semibold tabular-nums ${on() ? "text-now" : "text-weak"}`}>{String(index + 1)}</Text>
                <View class="min-w-0 flex-1">
                  <Text class="text-base leading-[22px] font-medium text-ink">{choiceWord(props.question(), choice.label)}</Text>
                  {choice.description === undefined ? null : <Text class="text-sm leading-[19px] text-mid">{choice.description}</Text>}
                </View>
                {on() ? <Image src={iconSource("check", token("now"))} class="size-[18px]" /> : null}
              </BaseButton>
            );
          })}
        </View>
        )
      }
      {() =>
        freeText() ? untracked(() => (
        <View
          testID={`answer-box:${id}`}
          onPress={() => inputRef?.focus()}
          class="mt-2 flex-row items-center rounded-full bg-well py-1 pr-1 pl-4 focus-within:ring-2 focus-within:ring-now"
        >
          <Input
            ref={(el) => {
              inputRef = el;
            }}
            testID={`answer:${id}`}
            accessibilityLabel={WORDS.answer}
            placeholder={WORDS.orWriteAnswer}
            submitBehavior="submit"
            value={text()}
            onChange={({ value }) => drafts.setText(chat, id, value)}
            onSubmit={submit}
            class="h-11 min-w-0 flex-1 text-base text-ink placeholder:text-weak"
          />
          <ActionButton label={WORDS.answer} testID={`submit-answer:${id}`} kind="pri" compact onPress={submit} />
        </View>
      )) : multiple() ? (
        <View class="mt-2 flex-row justify-end px-1">
          <ActionButton label={WORDS.answer} testID={`submit-answer:${id}`} kind="pri" compact onPress={submit} />
        </View>
      ) : null
      }
      {() => {
        const line = refusal();
        return line === undefined ? null : (
          <Text testID={`answer-refusal:${id}`} role="alert" class="mx-[10px] mt-2 mb-1 text-sm leading-5 text-err">
            {line}
          </Text>
        );
      }}
    </View>
  );
}

/** The message field: a raised pill 52 tall with the text and the send button (round, 44) — nothing else. */
export function MessageField(props: {
  readonly agent: () => string | undefined;
  readonly draft: () => string;
  readonly onChange: (value: string) => void;
  readonly onComposition: (composing: boolean) => void;
  readonly onSend: () => void;
  /** A filled Done is on the page: the send button stays quiet. */
  readonly quiet: () => boolean;
  readonly session: ChatSession;
  /** The chat's card, which "/" opens. */
  readonly cards: CommandCards;
  readonly composing: () => boolean;
}) {
  let inputRef: InputRef | undefined;
  // "/" at the start of the line lists the commands with a card; Return and Send run the first.
  const cards = cardsFor(props.session.client, () => props.draft().startsWith("/"));
  const commands = computed((): readonly Command[] => commandsFor(props.draft(), undefined, [], cards()));
  const run = (command: Command): void => {
    const card = cards().find((name) => name === command.name);
    if (card === undefined) return;
    props.onChange("");
    props.cards.open(card);
  };
  const send = (): void => {
    const command = untracked(commands)[0];
    if (command !== undefined && !props.composing()) run(command);
    else props.onSend();
  };
  return (
    <View>
    <CommandList commands={commands} onChoose={run} />
    <View
      testID="message-field"
      onPress={() => inputRef?.focus()}
      style={{ boxShadow: shadow("soft") }}
      class="h-[52px] flex-row items-center rounded-full bg-lift py-1 pr-1 pl-4 focus-within:ring-2 focus-within:ring-now"
    >
      <Input
        ref={(el) => {
          inputRef = el;
        }}
        testID="draft"
        accessibilityLabel={WORDS.send}
        placeholder={(() => {
          const agent = props.agent();
          return agent === undefined || agent === "" ? WORDS.send : WORDS.messageAgent(agent);
        })()}
        submitBehavior="submit"
        value={props.draft()}
        onChange={({ value }) => props.onChange(value)}
        onCompositionChange={({ composing }) => props.onComposition(composing)}
        onSubmit={send}
        class="h-11 min-w-0 flex-1 text-base text-ink placeholder:text-weak"
      />
      {() => {
        const empty = props.draft().trim() === "";
        const kind = empty ? "well" : props.quiet() ? "quiet" : "pri";
        return (
          <RoundButton
            icon="send"
            label={WORDS.send}
            testID="send"
            color={token(kind === "pri" ? "onpri" : kind === "quiet" ? "mid" : "weak")}
            box={kind === "pri" ? "bg-pri" : kind === "quiet" ? "bg-hov" : "bg-well"}
            {...(kind === "pri" ? { style: { boxShadow: shadow("pri") } } : {})}
            onPress={send}
          />
        );
      }}
    </View>
    </View>
  );
}

/** A line of a refusal or of what the call did, above the buttons. */
function Line(props: { readonly text: string; readonly testID: string; readonly bad: boolean }) {
  return (
    <Text testID={props.testID} role={props.bad ? "alert" : "status"} class={`mb-2 px-3 text-sm leading-5 ${props.bad ? "text-err" : "text-mid"}`}>
      {props.text}
    </Text>
  );
}

/**
 * Above the message field: the server's refusal in its words, what the last
 * call did, the question about Done past failed checks or findings or about
 * Close (with Cancel), or else Run checks again and Done.
 */
export function TaskActions(props: { readonly controls: TaskControls; readonly session: ChatSession }) {
  const { controls, session } = props;
  return (
    <View testID="task-actions">
      {() => {
        const line = controls.refusal();
        return line === undefined ? null : <Line text={line} testID="refusal" bad />;
      }}
      {() => {
        const line = session.status();
        return line === undefined ? null : <Line text={line} testID="status" bad={false} />;
      }}
      {() => {
        if (controls.confirmClose()) {
          return (
            <View role="alert" testID="risk-close" class="mb-2 gap-3 rounded-(--radius-16) bg-errbg px-4 py-3">
              <Text class="text-base leading-[22px] text-ink">{WORDS.closeNotice}</Text>
              <View class="flex-row justify-end gap-2">
                <ActionButton label={WORDS.cancel} testID="cancel-close" kind="gho" compact onPress={() => controls.cancelClose()} />
                <ActionButton label={WORDS.close} testID="confirm-close" kind="dng" compact onPress={() => controls.confirmCloseNow()} />
              </View>
            </View>
          );
        }
        const ask = controls.confirmDone();
        if (ask !== undefined) {
          return (
            <View role="alert" testID="risk-done" class="mb-2 gap-3 rounded-(--radius-16) bg-errbg px-4 py-3">
              <Text class="text-base leading-[22px] text-ink">{ask.reason ?? WORDS.checksFailed}</Text>
              <View class="flex-row justify-end gap-2">
                <ActionButton label={WORDS.cancel} testID="cancel-done" kind="gho" compact onPress={() => controls.cancelDone()} />
                <ActionButton label={WORDS.confirmDone} testID="confirm-done" kind="dng" compact onPress={() => controls.confirmDoneAnyway()} />
              </View>
            </View>
          );
        }
        const actions = controls.actions();
        const again = actions.includes("runChecksAgain");
        const done = actions.includes("done");
        if (!again && !done) return null;
        return (
          <View testID="task-buttons" class="mb-2 flex-row gap-2">
            {again ? <ActionButton label={WORDS.runChecksAgain} testID="runChecksAgain" kind="fill" onPress={() => controls.runChecksAgain()} /> : null}
            {done ? <ActionButton label={WORDS.done} testID="done" kind={controls.doneIsPrimary() ? "pri" : "fill"} onPress={() => controls.requestDone()} /> : null}
          </View>
        );
      }}
    </View>
  );
}
