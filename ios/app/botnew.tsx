// The New bot page of the phone (board BotNew): Cancel, the name and Create at the top; the name's field, the agent,
// model and effort, the access, the folder and the skills. A row opens a sheet at the foot with its choices, drawn as
// the radio rows of the chat controls' sheet; no board draws these sheets. The form is the desktop's
// (desktop/src/logic/botform.ts), so what can be chosen, what is sent and where a refusal stands are the same.
import { cleanup, computed, Image, linkedSignal, safeAreaInsets, Scroll, signal, Text, token, untracked, View, windowSize, type Signal } from "nsh";
import { Button as BaseButton, Checkbox, Input, Sheet } from "nsh/base";
import type { JSX } from "nsh/types";
import type { Bot, OperadClient } from "../../desktop/src/api/operad-api";
import { AgentIcon } from "../../desktop/app/agentmark";
import { shadow } from "../../desktop/app/raised";
import {
  accessChoices,
  addedSkill,
  canCreate,
  carriesOnlyFull,
  countText,
  folderStart,
  folderTyped,
  hasEffort,
  NewBotForm,
  shownPath,
  skillGroups,
  toggledSkill,
  type FormField,
  type NewBotClient,
} from "../../desktop/src/logic/botform";
import { iconSource } from "../../desktop/src/logic/icons";
import { modelEntriesOf, modelLabel } from "../../desktop/src/logic/modelnames";
import { WORDS } from "../../desktop/src/logic/words";
import { ChoiceRow, Hairline } from "./chatmenu";
import type { Connection } from "./connection";
import { Block } from "./settings";
import { ActionButton, Field, Glyph, GroupHeading } from "./ui";

/** A path or a search as it is typed: no capitals, no corrections. */
const PATH_KEYBOARD = { autoCapitalize: "none", autoCorrect: false, autoComplete: "off", keyboardType: "default" } as const;

/** What the sheet shows, or nothing while it is closed. */
type Open = "agent" | "model" | "effort" | "folder" | "skills" | undefined;

/** The requests of the form, each to the client of that moment. */
function clientOf(connection: Connection): NewBotClient {
  const ask = <T,>(call: (client: OperadClient) => Promise<T>): Promise<T> => {
    const client = connection.client();
    return client === undefined ? Promise.reject(new Error(WORDS.reconnecting)) : call(client);
  };
  return { readBotOptions: () => ask((client) => client.readBotOptions()), makeBot: (body) => ask((client) => client.makeBot(body)) };
}

const ACCESS_WORDS = {
  plan: () => ({ title: WORDS.accessAsk, line: WORDS.accessAskLine }),
  edits: () => ({ title: WORDS.accessEdits, line: WORDS.accessEditsLine }),
  full: () => ({ title: WORDS.accessFull, line: WORDS.accessFullLine }),
};

function Problem(props: { readonly field: string; readonly text: () => string | undefined }) {
  return (
    <View>
      {() => {
        const line = props.text();
        return line === undefined ? null : (
          <Text testID={`problem:${props.field}`} role="alert" class="mx-4 mt-2 text-sm leading-5 text-err">
            {line}
          </Text>
        );
      }}
    </View>
  );
}

/** A row of a well: its name, its value and a chevron; a press opens its sheet. */
function Row(props: { readonly name: string; readonly label: string; readonly value: () => string; readonly onPress: () => void; readonly before?: JSX.Element; readonly mono?: boolean }) {
  return (
    <BaseButton
      testID={`row:${props.name}`}
      accessibilityLabel={WORDS.joined([props.label, props.value()])}
      onPress={props.onPress}
      class="min-h-[52px] w-full flex-row items-center gap-3 pr-3 pl-4 focus-visible:ring-2 focus-visible:ring-now"
    >
      <Text class="shrink-0 text-base text-ink">{props.label}</Text>
      <View class="min-w-0 flex-1 flex-row items-center justify-end gap-2">
        {props.before}
        <Text testID={`value:${props.name}`} class={`min-w-0 shrink text-mid line-clamp-1 ${props.mono === true ? "font-mono text-sm" : "text-base"}`}>
          {props.value()}
        </Text>
      </View>
      <Glyph name="right" color={token("weak")} />
    </BaseButton>
  );
}

/** The New bot page. Cancel goes back; Create makes the bot and `created` opens its page. */
export function BotNewPage(props: { readonly connection: Connection; readonly onBack: () => void; readonly created: (bot: Bot) => void }) {
  const insets = safeAreaInsets();
  const tick = signal(0);
  const form = new NewBotForm(clientOf(props.connection), () => tick.update((count) => count + 1), props.created);
  cleanup(() => form.dispose());
  cleanup(props.connection.changes.subscribe((change) => form.changed(change)));
  void form.load();
  const read = <T,>(get: () => T): (() => T) =>
    computed(() => {
      tick();
      return get();
    });
  const draft = read(() => form.draft);
  const ready = read(() => form.draft !== undefined);
  const failed = read(() => form.loadFailed);
  const problems = read(() => form.problems);
  const problem = (field: FormField) => () => problems().fields[field];
  const can = read(() => form.draft !== undefined && canCreate(form.draft) && !form.busy);
  const agent = read(() => form.agent());
  const efforts = read(() => hasEffort(agent()));
  const open = signal<Open>(undefined);

  const agentName = (): string => draft()?.agent ?? "";
  const modelName = read(() => {
    const model = form.draft?.model;
    return model === undefined || model === "" ? WORDS.defaultChoice : modelLabel(model, modelEntriesOf(form.agent()), { fallback: model }).label;
  });
  const effortName = (): string => draft()?.effort ?? WORDS.defaultChoice;
  const folderName = read(() => {
    const folder = form.draft?.folder;
    if (folder !== undefined) return shownPath(folder);
    const base = form.options?.folder;
    return base === undefined ? "" : `${shownPath(base)}/`;
  });
  const skillCount = (): string => String(draft()?.skillPaths.length ?? 0);

  const body = () => (
    <Scroll testID="bot-new-scroll" class="flex-1" contentClass="gap-5 px-3 pt-2 pb-6" keyboardShouldPersistTaps="handled">
      <View>
        <Field label={WORDS.tailnetName} testID="name" autoFocus value={() => draft()?.name ?? ""} onChange={(text) => form.type("name", text)} onSubmit={() => void form.create()} />
        <Problem field="name" text={problem("name")} />
      </View>
      <View>
        <Block>
          {() => <Row name="agent" label={WORDS.agent} value={agentName} onPress={() => open.set("agent")} before={<AgentIcon agent={agentName()} color={token("ink")} />} />}
          <Hairline />
          <Row name="model" label={WORDS.model} value={modelName} onPress={() => open.set("model")} />
          {() =>
            efforts() ? (
              <View>
                <Hairline />
                <Row name="effort" label={WORDS.effort} value={effortName} onPress={() => open.set("effort")} />
              </View>
            ) : null
          }
        </Block>
        <Problem field="agent" text={problem("agent")} />
        <Problem field="model" text={problem("model")} />
        <Problem field="effort" text={problem("effort")} />
      </View>
      <View>
        <GroupHeading text={WORDS.access} testID="heading:access" />
        <Block>
          {() =>
            accessChoices(agent()).map((choice, at) => {
              const words = ACCESS_WORDS[choice.level]();
              return (
                <View>
                  {at === 0 ? null : <Hairline />}
                  {() => (
                    <ChoiceRow
                      testID={`access:${choice.level}`}
                      label={words.title}
                      line={words.line}
                      chosen={draft()?.access === choice.level}
                      dimmed={!choice.carried}
                      onPress={() => form.choose({ access: choice.level })}
                    />
                  )}
                </View>
              );
            })
          }
        </Block>
        {() => {
          return carriesOnlyFull(agent()) ? <Text testID="only-full" class="mx-4 mt-2 text-sm leading-5 text-weak">{WORDS.onlyFull(agentName())}</Text> : null;
        }}
        <Problem field="access" text={problem("access")} />
      </View>
      <View>
        <Block>
          <Row name="folder" label={WORDS.folder} mono value={folderName} onPress={() => open.set("folder")} />
          <Hairline />
          <Row name="skills" label={WORDS.skills} value={skillCount} onPress={() => open.set("skills")} />
        </Block>
        <Problem field="folder" text={problem("folder")} />
        <Problem field="skills" text={problem("skills")} />
      </View>
      <Problem field="form" text={() => problems().form} />
    </Scroll>
  );

  return (
    <View testID="page:bot-new" class="min-h-0 flex-1 bg-sheet">
      <View class="shrink-0 flex-row items-center px-[6px] pb-1" style={{ paddingTop: insets().top }}>
        <BaseButton testID="cancel" onPress={props.onBack} class="h-11 justify-center rounded-(--radius-8) px-[14px] focus-visible:ring-2 focus-visible:ring-now">
          <Text class="text-base font-medium text-mid">{WORDS.cancel}</Text>
        </BaseButton>
        <Text testID="page-title" role="header" class="min-w-0 flex-1 text-center text-base font-semibold text-ink line-clamp-1">
          {WORDS.newBot}
        </Text>
        {() => (
          <BaseButton
            testID="create"
            disabled={!can()}
            onPress={() => void form.create()}
            class={`h-11 justify-center rounded-(--radius-8) px-[14px] focus-visible:ring-2 focus-visible:ring-now ${can() ? "" : "opacity-45"}`}
          >
            <Text class="text-base font-semibold text-ink">{WORDS.create}</Text>
          </BaseButton>
        )}
      </View>
      {() => {
        const line = failed();
        if (line !== undefined) {
          return (
            <View class="items-start gap-3 px-5">
              <Text testID="bot-new-failed" role="alert" class="text-base leading-[22px] text-err">{line}</Text>
              <ActionButton label={WORDS.tryAgain} kind="fill" compact testID="retry-bot-new" onPress={() => void form.load()} />
            </View>
          );
        }
        return ready() ? body() : null;
      }}
      <RowSheet form={form} tick={tick} open={open} />
    </View>
  );
}

/** The sheet of the row that was pressed. */
function RowSheet(props: { readonly form: NewBotForm; readonly tick: () => number; readonly open: Signal<Open> }) {
  const { form, open } = props;
  const insets = safeAreaInsets();
  // A closing sheet keeps what it showed while it goes.
  let last: Exclude<Open, undefined> = "agent";
  const shown = computed((): Exclude<Open, undefined> => {
    const now = open();
    if (now !== undefined) last = now;
    return last;
  });
  // What was typed in the sheet's fields; empty again each time the sheet changes what it shows.
  const typedFolder = linkedSignal((): string | undefined => {
    shown();
    return undefined;
  });
  const query = linkedSignal(() => {
    shown();
    return "";
  });
  const adding = linkedSignal(() => {
    shown();
    return false;
  });
  const addedFolder = linkedSignal(() => {
    shown();
    return "";
  });
  const name = (of: Exclude<Open, undefined>): string =>
    of === "agent" ? WORDS.agent : of === "model" ? WORDS.model : of === "effort" ? WORDS.effort : of === "folder" ? WORDS.folder : WORDS.skills;

  const folderText = (): string => typedFolder() ?? folderStart("new", form.draft?.folder, form.options?.folder);
  // What was typed counts when the field is submitted or the sheet is closed.
  const commit = (): void => {
    if (open() === "folder" && typedFolder() !== undefined) form.choose({ folder: folderTyped("new", folderText(), form.options?.folder, form.draft?.folder) });
    if (open() === "skills" && adding()) form.choose({ skillPaths: addedSkill(form.draft?.skillPaths ?? [], addedFolder()) });
  };
  const close = (): void => {
    commit();
    open.set(undefined);
  };

  const choices = (items: readonly { readonly key: string; readonly label: string; readonly chosen: boolean; readonly mark?: string; readonly pick: () => void }[]) => (
    <Scroll testID="choices" style={{ maxHeight: Math.max(160, windowSize().height * 0.5) }}>
      {items.map((item, at) => (
        <View>
          {at === 0 ? null : <Hairline />}
          <ChoiceRow
            testID={`choice:${item.key}`}
            label={item.label}
            chosen={item.chosen}
            mark={item.mark}
            onPress={() => {
              item.pick();
              open.set(undefined);
            }}
          />
        </View>
      ))}
    </Scroll>
  );

  const agents = () =>
    choices(
      (form.options?.agents ?? []).map((agent) => ({ key: agent.name, label: agent.name, mark: agent.name, chosen: form.draft?.agent === agent.name, pick: () => form.chooseAgent(agent.name) })),
    );
  // An agent whose models the server cannot list takes a typed name. The field stays while it is typed in.
  const typedModel = () => (
    <View class="px-2 pb-2">
      <Field label={WORDS.model} testID="model" autoFocus value={() => (props.tick(), form.draft?.model ?? "")} onChange={(text) => form.type("model", text)} onSubmit={close} />
    </View>
  );
  const models = () => {
    const entries = modelEntriesOf(form.agent());
    return choices([
      { key: "default", label: WORDS.defaultChoice, chosen: form.draft?.model === undefined, pick: () => form.choose({ model: undefined }) },
      ...(form.agent()?.models ?? []).map((model) => ({
        key: model,
        label: modelLabel(model, entries, { fallback: model }).label,
        chosen: form.draft?.model === model,
        pick: () => form.choose({ model }),
      })),
    ]);
  };
  const efforts = () =>
    choices([
      { key: "default", label: WORDS.defaultChoice, chosen: form.draft?.effort === undefined, pick: () => form.choose({ effort: undefined }) },
      ...(form.agent()?.efforts ?? []).map((effort) => ({ key: effort, label: effort, chosen: form.draft?.effort === effort, pick: () => form.choose({ effort }) })),
    ]);
  const folder = () => (
    <View class="px-2 pb-2">
      <Field label={WORDS.folder} testID="folder" autoFocus value={folderText} onChange={(text) => typedFolder.set(text)} onSubmit={close} keyboard={PATH_KEYBOARD} />
    </View>
  );

  const skills = () => (
    <View>
      <View class="mx-[6px] mb-1 h-[52px] justify-center rounded-(--radius-16) bg-well px-4 focus-within:ring-2 focus-within:ring-now">
        <Input
          testID="find-skill"
          accessibilityLabel={WORDS.findSkill}
          placeholder={WORDS.findSkill}
          autoCapitalize="none"
          autoCorrect={false}
          value={query()}
          onChange={({ value }) => query.set(value)}
          class="h-11 text-base text-ink placeholder:text-weak"
        />
      </View>
      <Scroll testID="skill-rows" style={{ maxHeight: Math.max(160, windowSize().height * 0.4) }} keyboardShouldPersistTaps="handled">
        {() => {
          props.tick();
          const paths = form.draft?.skillPaths ?? [];
          return skillGroups(form.options?.skills ?? [], paths, query()).map((group) => (
            <View>
              <View class="flex-row items-center gap-2 px-4 pt-2 pb-1">
                <Text class="min-w-0 flex-1 font-mono text-xs text-weak line-clamp-1">{shownPath(group.folder)}</Text>
                <Text class="text-xs tabular-nums text-weak">{countText(group)}</Text>
              </View>
              {group.rows.map((row) => (
                <Checkbox
                  testID={`skill:${row.name}`}
                  accessibilityLabel={row.name}
                  checked={row.ticked}
                  onChange={() => form.choose({ skillPaths: toggledSkill(paths, row.path) })}
                  indicatorClass="size-5 shrink-0 items-center justify-center rounded-[6px]"
                  indicatorStyle={row.ticked ? { backgroundColor: token("now") } : { boxShadow: `inset 0 0 0 1.5px ${token("faint")}` }}
                  indicator={<View>{row.ticked ? <Image src={iconSource("check", token("onpri"))} class="size-[14px]" /> : null}</View>}
                  class="min-h-[52px] w-full flex-row items-center gap-3 px-4 focus-visible:ring-2 focus-visible:ring-now"
                >
                  <View class="min-w-0 flex-1">
                    <Text class="text-base text-ink line-clamp-1">{row.name}</Text>
                    {row.description === "" ? null : <Text class="text-sm leading-5 text-mid line-clamp-1">{row.description}</Text>}
                  </View>
                </Checkbox>
              ))}
            </View>
          ));
        }}
      </Scroll>
      <View class="px-2 pt-2 pb-1">
        {() =>
          adding() ? (
            <Field
              label={WORDS.addFolder}
              testID="skill-folder"
              autoFocus
              value={addedFolder}
              onChange={(text) => addedFolder.set(text)}
              onSubmit={() => {
                commit();
                adding.set(false);
                addedFolder.set("");
              }}
              keyboard={PATH_KEYBOARD}
            />
          ) : (
            <View class="flex-row">
              <ActionButton label={WORDS.addFolder} kind="fill" compact testID="add-folder" onPress={() => adding.set(true)} />
            </View>
          )
        }
      </View>
    </View>
  );

  return (
    <Sheet
      open={open() !== undefined}
      onOpenChange={({ open: stays }) => {
        if (!stays) close();
      }}
      accessibilityLabel={name(shown())}
      backdropClass="bg-black/28"
      popupClass="w-full px-2"
    >
      <View style={{ paddingBottom: Math.max(insets().bottom - 4, 10) }}>
        <View testID="row-sheet" style={{ boxShadow: shadow("pop") }} class="rounded-[20px] bg-menu p-[6px]">
          {() => {
            const now = shown();
            return (
              <View testID={`list:${now}`}>
                <Text role="header" class="px-[14px] pt-[10px] pb-[6px] text-sm font-semibold text-weak">
                  {name(now)}
                </Text>
                {now === "folder" ? (
                  folder()
                ) : now === "skills" ? (
                  skills()
                ) : now === "model" && untracked(() => form.typesModel()) ? (
                  typedModel()
                ) : (
                  <View>{() => (props.tick(), now === "agent" ? agents() : now === "model" ? models() : efforts())}</View>
                )}
              </View>
            );
          }}
        </View>
      </View>
    </Sheet>
  );
}
