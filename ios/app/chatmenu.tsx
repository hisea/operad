// The agent, model, effort and access of a bot's chat on the phone, and the context used (board BotChatControls): the ring
// beside "Add a file" opens a sheet at the foot with a row for each, and the context used under them. A row turns the
// sheet into its choices, drawn as the radio rows of the board BotSettingsAccess; the list of models has the search of
// the desktop's. What can be chosen, the groups, the search and the words are the desktop's (desktop/src/logic/botmenu.ts,
// context.ts); a choice holds for this chat only. The board's "For this chat only" is not a word of the app and is not
// drawn.
import { computed, Image, linkedSignal, safeAreaInsets, Scroll, Text, token, untracked, View, windowSize, type Signal } from "nsh";
import { Button as BaseButton, Input, Sheet } from "nsh/base";
import type { BotAccess, ChatSettings, Context } from "../../desktop/src/api/operad-api";
import { AgentIcon } from "../../desktop/app/agentmark";
import { shadow } from "../../desktop/app/raised";
import { choicesOf, hasList, modelGroups, modelRowLine, modelRowsOf, reasonFor, valueText, type MenuList } from "../../desktop/src/logic/botmenu";
import { markedRuns } from "../../desktop/src/logic/fuzzy";
import { contextColumns, contextRing, contextRingSource, type ContextRing } from "../../desktop/src/logic/context";
import { iconSource } from "../../desktop/src/logic/icons";
import { WORDS } from "../../desktop/src/logic/words";
import { Glyph } from "./ui";

/** What the sheet shows: its three rows, the choices of one, or nothing while it is closed. */
export type ChatMenu = "menu" | MenuList | undefined;

const LISTS: readonly MenuList[] = ["agent", "model", "effort", "access"];

function listName(list: MenuList): string {
  return list === "agent" ? WORDS.agent : list === "model" ? WORDS.model : list === "effort" ? WORDS.effort : WORDS.access;
}

/** The name of the ring's button and of the sheet, of words the app has. */
export function chatMenuName(): string {
  return WORDS.joined(LISTS.map(listName));
}

/** The ring of the context used, at 18: `now`, and `warn` when nearly used up (boards BotContext75, BotContext90). */
function Ring(props: { readonly ring: ContextRing; readonly testID: string }) {
  return (
    <Image
      testID={props.testID}
      role="image"
      accessibilityLabel={props.ring.label}
      src={contextRingSource(props.ring.fraction, token("faint"), token(props.ring.nearlyUsedUp ? "warn" : "now"))}
      class="size-[18px] shrink-0"
    />
  );
}

/**
 * The button beside "Add a file": the ring, or a chevron where the agent does not say how much is used. A server that
 * sends no settings has nothing to choose: then the ring is only shown.
 */
export function ChatMenuButton(props: { readonly settings: () => ChatSettings | undefined; readonly context: () => Context | undefined; readonly open: Signal<ChatMenu> }) {
  return (
    <>
      {() => {
        const ring = contextRing(props.context());
        if (props.settings() === undefined) {
          return ring === undefined ? null : (
            <View class="-ml-2 size-11 shrink-0 items-center justify-center">
              <Ring ring={ring} testID="context-ring" />
            </View>
          );
        }
        return (
          <BaseButton
            testID="chat-menu"
            accessibilityLabel={ring === undefined ? chatMenuName() : WORDS.joined([chatMenuName(), ring.label])}
            onPress={() => props.open.set("menu")}
            class="-ml-2 size-11 shrink-0 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-now"
          >
            {ring === undefined ? <Image src={iconSource("down", token("weak"))} class="size-[18px]" /> : <Ring ring={ring} testID="context-ring" />}
          </BaseButton>
        );
      }}
    </>
  );
}

export function Hairline() {
  return <View testID="hairline" class="ml-4 h-px bg-ink/9" />;
}

/** One choice: its name, a line under it when it has one, and a check on the chosen one (board BotSettingsAccess). */
export function ChoiceRow(props: {
  readonly testID: string;
  readonly label: string;
  readonly runs?: readonly { readonly text: string; readonly marked: boolean }[];
  readonly line?: string | undefined;
  readonly chosen: boolean;
  readonly dimmed?: boolean;
  /** On a row of the agent list: whose mark stands before the name; empty leaves its room. */
  readonly mark?: string | undefined;
  readonly onPress: () => void;
}) {
  return (
    <BaseButton
      testID={props.testID}
      role="radio"
      accessibilityState={{ checked: props.chosen }}
      accessibilityLabel={props.line === undefined ? props.label : WORDS.joined([props.label, props.line])}
      disabled={props.dimmed === true}
      onPress={props.onPress}
      class={`min-h-[52px] w-full flex-row items-center gap-3 rounded-(--radius-16) py-2 pr-3 pl-4 focus-visible:ring-2 focus-visible:ring-now ${props.dimmed === true ? "opacity-45" : ""}`}
    >
      {props.mark === undefined ? null : <AgentIcon agent={props.mark} color={token("ink")} />}
      <View class="min-w-0 flex-1">
        <Text class={`text-base leading-[22px] text-ink ${props.chosen ? "font-semibold" : "font-medium"}`}>
          {props.runs === undefined ? props.label : props.runs.map((run) => (run.marked ? <Text class="font-semibold underline">{run.text}</Text> : run.text))}
        </Text>
        {props.line === undefined ? null : <Text class="text-sm leading-5 text-mid">{props.line}</Text>}
      </View>
      <View class="w-5 shrink-0">{props.chosen ? <Image testID={`check:${props.testID}`} src={iconSource("check", token("now"))} class="size-5" /> : null}</View>
    </BaseButton>
  );
}

/** What each level of access does, the settings page's lines. */
function accessLine(level: BotAccess): string {
  return level === "plan" ? WORDS.accessAskLine : level === "edits" ? WORDS.accessEditsLine : WORDS.accessFullLine;
}

/** The sheet of the ring's button. */
export function ChatMenuSheet(props: {
  readonly open: Signal<ChatMenu>;
  readonly settings: () => ChatSettings | undefined;
  readonly context: () => Context | undefined;
  readonly agent: () => string | undefined;
  readonly model: () => string | undefined;
  readonly onChoose: (list: MenuList, value: string | null) => void;
}) {
  const insets = safeAreaInsets();
  // A closing sheet keeps what it showed while it goes.
  let last: "menu" | MenuList = "menu";
  const shown = computed((): "menu" | MenuList => {
    const now = props.open();
    if (now !== undefined) last = now;
    return last;
  });
  // The search starts empty each time the sheet changes what it shows.
  const query = linkedSignal(() => {
    shown();
    return "";
  });
  const choose = (list: MenuList, value: string | null): void => {
    props.open.set(undefined);
    props.onChoose(list, value);
  };

  const rows = (settings: ChatSettings) => {
    const ring = contextRing(props.context());
    return (
      <View>
        {LISTS.filter((list) => hasList(settings, list)).map((list, at) => (
          <View>
            {at === 0 ? null : <Hairline />}
            <BaseButton
              testID={`menu:${list}`}
              accessibilityLabel={WORDS.joined([listName(list), valueText(settings, list, props.model())])}
              {...(list === "model" && (settings.model?.value ?? props.model()) !== undefined && (settings.model?.value ?? props.model()) !== ""
                ? { tooltip: <Text class="text-xs text-ink">{settings.model?.value ?? props.model()}</Text> }
                : {})}
              onPress={() => props.open.set(list)}
              class="min-h-[52px] w-full flex-row items-center gap-3 pr-3 pl-4 focus-visible:ring-2 focus-visible:ring-now"
            >
              <Text class="shrink-0 text-base text-ink">{listName(list)}</Text>
              {list === "agent" ? (
                <View class="min-w-0 flex-1 flex-row justify-end">
                  <AgentIcon agent={settings.agent?.value} color={token("ink")} />
                </View>
              ) : null}
              <Text testID={`menu-value:${list}`} class={`min-w-0 text-right ${list === "agent" ? "shrink" : "flex-1"} text-base text-mid line-clamp-1`}>
                {valueText(settings, list, props.model())}
              </Text>
              <Glyph name="right" color={token("weak")} />
            </BaseButton>
          </View>
        ))}
        {ring === undefined ? null : (
          <View>
            <Hairline />
            <View testID="menu-context" accessible accessibilityLabel={ring.label} class="min-h-[52px] flex-row items-center gap-3 px-4">
              <Text testID="menu-context-name" class="min-w-0 flex-1 text-base text-ink">
                {contextColumns(ring).name}
              </Text>
              <Ring ring={ring} testID="menu-context-ring" />
              <Text testID="menu-context-value" class="text-base tabular-nums text-mid">
                {contextColumns(ring).value}
              </Text>
            </View>
          </View>
        )}
      </View>
    );
  };

  const modelRows = (settings: ChatSettings) => {
    const groups = computed(() => modelGroups(props.settings() ?? settings, query()));
    return (
      <View>
        <View class="mx-[6px] mb-1 h-[52px] justify-center rounded-(--radius-16) bg-well px-4 focus-within:ring-2 focus-within:ring-now">
          <Input
            testID="model-search"
            accessibilityLabel={WORDS.searchModels}
            placeholder={WORDS.searchModels}
            autoCapitalize="none"
            autoCorrect={false}
            submitBehavior="submit"
            value={query()}
            onChange={({ value }) => query.set(value)}
            onSubmit={() => {
              const first = modelRowsOf(untracked(groups))[0];
              if (untracked(query).trim() !== "" && first !== undefined) choose("model", first.value);
            }}
            class="h-11 text-base text-ink placeholder:text-weak"
          />
        </View>
        <Scroll testID="model-rows" style={{ maxHeight: Math.max(160, windowSize().height * 0.5) }} keyboardShouldPersistTaps="handled">
          {() =>
            groups().map((group) => (
              <View>
                {group.provider === undefined ? null : <Text class="px-4 pt-2 pb-1 text-sm text-weak">{group.provider}</Text>}
                {group.rows.map((row, at) => (
                  <View>
                    {at === 0 ? null : <Hairline />}
                    <ChoiceRow testID={`choice:model:${row.value ?? "default"}`} label={row.label} runs={markedRuns(row.label, row.marked)} line={modelRowLine(row)} chosen={row.chosen} onPress={() => choose("model", row.value)} />
                  </View>
                ))}
              </View>
            ))
          }
        </Scroll>
      </View>
    );
  };

  const otherRows = (settings: ChatSettings, list: "agent" | "effort" | "access") => (
    <View>
      {choicesOf(settings, list).map((choice, at) => (
        <View>
          {at === 0 ? null : <Hairline />}
          <ChoiceRow
            testID={`choice:${list}:${choice.value ?? "default"}`}
            label={choice.label}
            mark={list === "agent" ? (choice.agent ?? "") : undefined}
            line={reasonFor(settings, props.agent(), choice) ?? (list === "access" && choice.value !== null ? accessLine(choice.value as BotAccess) : undefined)}
            chosen={choice.chosen}
            dimmed={choice.dimmed}
            onPress={() => choose(list, choice.value)}
          />
        </View>
      ))}
    </View>
  );

  return (
    <Sheet
      open={props.open() !== undefined}
      onOpenChange={({ open }) => {
        if (!open) props.open.set(undefined);
      }}
      accessibilityLabel={chatMenuName()}
      backdropClass="bg-black/28"
      popupClass="w-full px-2"
    >
      <View style={{ paddingBottom: Math.max(insets().bottom - 4, 10) }}>
        <View testID="chat-sheet" style={{ boxShadow: shadow("pop") }} class="rounded-[20px] bg-menu p-[6px]">
          {() => {
            const settings = props.settings();
            const now = shown();
            if (settings === undefined) return null;
            if (now === "menu") return rows(settings);
            return (
              <View testID={`list:${now}`}>
                <BaseButton
                  testID="list-back"
                  accessibilityLabel={WORDS.back}
                  onPress={() => props.open.set("menu")}
                  class="min-h-11 w-full flex-row items-center gap-2 px-3 focus-visible:ring-2 focus-visible:ring-now"
                >
                  <Glyph name="left" color={token("weak")} />
                  <Text class="text-base font-semibold text-ink">{listName(now)}</Text>
                </BaseButton>
                {untracked(() => (now === "model" ? modelRows(settings) : otherRows(settings, now)))}
              </View>
            );
          }}
        </View>
      </View>
    </Sheet>
  );
}
