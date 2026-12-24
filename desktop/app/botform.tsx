// The New bot page and a bot's settings (boards BotNew, BotNewErrors, BotSettings, BotSettingsEnd, BotNewZh, BotNewNarrow):
// the 680px column on the sheet with its rows, as the Settings page has them. A bot's settings are the same rows with
// no Create: a choice takes effect at once, and Remove is the last row. What the form holds and sends is
// ../src/logic/botform.ts; this draws it. Each row reads its own part of the form, so typing in a field or ticking a
// skill makes no other row again, and the keyboard focus stays where it is.
import { holdAsking } from "./asking";
import { cleanup, computed, effect, Image, Scroll, signal, Text, token, View } from "nsh";
import { popupMotion } from "./motion";
import { Button as BaseButton, Checkbox, Input, Radio, RadioGroup, Select, Switch } from "nsh/base";
import type { JSX, ViewRef } from "nsh/types";
import type { AgentOption, Bot, BotAccess, BotOptions, McpServer, SkillOption } from "../src/api/operad-api";
import {
  accessChoices,
  addedSkill,
  BotSettingsForm,
  canCreate,
  carriesOnlyFull,
  countText,
  folderField,
  folderTyped,
  hasEffort,
  NewBotForm,
  type NewBotClient,
  type Problems,
  type SettingsClient,
  type BotDraft,
  shownPath,
  skillGroups,
  type SkillGroup,
  toggledSkill,
  type FormField,
} from "../src/logic/botform";
import { canAdd, commandLine, isPasted, secretNames } from "../src/logic/botservers";
import { listTone } from "../src/logic/agentmarks";
import { svgColor } from "../src/logic/icons";
import { modelEntriesOf, modelLabel } from "../src/logic/modelnames";
import { WORDS } from "../src/logic/words";
import { AgentIcon } from "./agentmark";
import { changes } from "./changes";
import { BackButton } from "./pages";
import { CHOICE_ITEM_CLASS } from "./choiceitem";
import { ITEM_WEAK } from "../src/logic/menurow";
import { shadow } from "./raised";
import { codeStyle } from "./typeface";
import { Button, Icon, LoadFailed, Sheet, Toolbar, isNarrow } from "./ui";

/** What the rows ask of the form under them: the New bot form and a bot's settings differ in when a typed value is sent. */
interface Ops {
  readonly mode: "new" | "settings";
  readonly draft: () => BotDraft | undefined;
  readonly options: () => BotOptions | undefined;
  readonly problems: () => Problems;
  readonly agent: () => AgentOption | undefined;
  /** The name the server gave the stored model in force, when it gave one. */
  readonly modelName?: (() => string | undefined) | undefined;
  /** The text of the name or of a typed model, as it is typed. */
  readonly type: (key: "name" | "model", text: string) => void;
  /** The Model row is a field to type in. */
  readonly typesModel: () => boolean;
  /** The field was left, or Return was pressed in it. */
  readonly leave: (key: "name" | "model") => void;
  readonly choose: (change: Partial<BotDraft>) => void;
  readonly chooseAgent: (name: string) => void;
  /** Return in the name: Create. */
  readonly submit: () => void;
}

const BOXED = "border border-edge bg-sheet";
const CARD = "rounded-(--radius-16) bg-lift px-[calc(var(--u)*16)] py-[calc(var(--u)*2)]";
const HAIRLINE = "border-t border-ink/9";
/** Stands for "Default" in a list of choices: no model or effort has this name. */
const DEFAULT_CHOICE = "\u0001default";

function Heading(props: { readonly text: string }) {
  return (
    <Text role="header" class="px-[calc(var(--u)*4)] pt-[calc(var(--u)*24)] pb-[calc(var(--u)*8)] text-sm leading-[18px] font-semibold text-ink">
      {props.text}
    </Text>
  );
}

function Card(props: { readonly children?: JSX.Element; readonly testID?: string; readonly class?: string }) {
  return (
    <View testID={props.testID} style={{ boxShadow: shadow("card") }} class={`${CARD} ${props.class ?? ""}`}>
      {props.children}
    </View>
  );
}

/** The switch at the end of a row. */
function RowSwitch(props: { readonly testID: string; readonly name: string; readonly describedBy: ViewRef | undefined; readonly on: boolean; readonly onChange: (on: boolean) => void }) {
  return (
    <Switch
      testID={props.testID}
      accessibilityLabel={props.name}
      accessibilityDescribedBy={props.describedBy}
      checked={props.on}
      onChange={({ checked }) => props.onChange(checked)}
      class="shrink-0 focus-visible:ring-2 focus-visible:ring-now"
      trackClass="h-[22px] w-[38px] justify-center rounded-full bg-faint p-[2px] checked:bg-now"
      thumbClass="size-[18px] rounded-full bg-white checked:translate-x-4"
      thumbStyle={{ boxShadow: "0 1px 2px rgba(0,0,0,.25)" }}
    />
  );
}

/** A refusal under its field: announced when it comes, and named by the control it belongs to as its description. */
export function Refusal(props: { readonly field: FormField; readonly text: () => string | undefined; readonly onRef?: (el: ViewRef) => void; readonly class?: string }) {
  return (
    <Text
      role="alert"
      testID={`problem:${props.field}`}
      ref={(el: ViewRef) => props.onRef?.(el)}
      class={`text-(length:--fs-ui-13) leading-[18px] text-err ${props.text() === undefined ? "hidden" : ""} ${props.class ?? ""}`}
    >
      {() => props.text() ?? ""}
    </Text>
  );
}

/**
 * A row of a card: its label at the left, its control at the right, and under the label a line that is always there
 * (`hint`) and a refusal. `control` gets what names the refusal as the control's description.
 */
function Line(props: {
  readonly field: FormField;
  readonly label: string;
  readonly first?: boolean;
  readonly hint?: string;
  readonly problem: () => string | undefined;
  readonly control: (describedBy: () => ViewRef | undefined) => JSX.Element;
}) {
  const alert = signal<ViewRef | undefined>(undefined);
  const tall = (): boolean => props.hint !== undefined || props.problem() !== undefined;
  return (
    <View
      testID={`row:${props.field}`}
      class={`min-h-[calc(var(--u)*52)] flex-row items-center gap-[calc(var(--u)*12)] ${tall() ? "py-[calc(var(--u)*8)]" : ""} ${props.first === true ? "" : HAIRLINE}`}
    >
      <View class="min-w-0 flex-1">
        <Text class="text-(length:--fs-ui-14) leading-5 text-ink">{props.label}</Text>
        {props.hint === undefined ? null : <Text testID={`hint:${props.field}`} class="text-(length:--fs-ui-13) leading-[18px] text-weak">{props.hint}</Text>}
        <Refusal field={props.field} text={props.problem} onRef={(el) => alert.set(el)} />
      </View>
      {props.control(() => alert())}
    </View>
  );
}

/** One choice in a pill's list: what it sets, what it is called, and an optional value shown beside it. */
interface ChoiceItem {
  readonly value: string;
  readonly title: string;
  readonly detail?: string;
}

/** The pill that opens a list of choices: its value and a chevron, 190px wide. */
function Pill(props: { readonly testID: string; readonly value: string; readonly detail?: string; readonly tooltip?: string; readonly agent?: string | undefined; readonly boxed?: boolean }) {
  return (
    <BaseButton
      testID={props.testID}
      {...(props.tooltip === undefined || props.tooltip === "" ? {} : { tooltip: <Text class="text-xs text-ink">{props.tooltip}</Text> })}
      {...(props.boxed === true ? {} : { style: { boxShadow: shadow("lift") } })}
      class={`${props.boxed === true ? `h-[calc(var(--u)*32)] w-[calc(var(--u)*180)] rounded-(--radius-8) pr-[calc(var(--u)*8)] pl-[calc(var(--u)*10)] ${BOXED}` : "h-(--size-control) w-[calc(var(--u)*190)] rounded-full bg-lift pr-[calc(var(--u)*10)] pl-[calc(var(--u)*12)]"} shrink-0 flex-row items-center gap-[calc(var(--u)*8)] focus-visible:ring-2 focus-visible:ring-now`}
    >
      {props.agent === undefined ? null : <AgentIcon agent={props.agent} color={token("ink")} />}
      <Text class={`min-w-0 flex-1 ${props.boxed === true ? "text-(length:--fs-ui-14)" : "text-(length:--fs-ui-13) font-medium"} text-ink line-clamp-1`}>{props.value}</Text>
      {props.detail === undefined ? null : <Text class="max-w-[calc(var(--u)*84)] shrink-0 text-xs text-weak line-clamp-1">{props.detail}</Text>}
      <Icon name="down" color={token("weak")} size={14} />
    </BaseButton>
  );
}

/** The greatest height of a list of choices: a longer one (pi can have hundreds of models) scrolls inside it, the keys bringing the row they move to into view. */
const LIST_MAX = "max-h-[calc(var(--u)*320)]";

/** A list of choices in a pill; the arrow keys move in the list, Return chooses. It is made once and follows its props. */
export function Choice(props: {
  readonly testID: string;
  readonly label: string;
  readonly items: () => readonly ChoiceItem[];
  readonly value: () => string;
  readonly onChoose: (value: string) => void;
  readonly describedBy: () => ViewRef | undefined;
  /** The values are agents: each has its mark before its name. */
  readonly marked?: boolean;
  /** The pill is a box with an edge, as the first run's card has it. */
  readonly boxed?: boolean;
  /** The full value to show as a tooltip for one choice, when the choice is a model. */
  readonly tooltipOf?: (value: string) => string | undefined;
}) {
  const shown = (): ChoiceItem | undefined => props.items().find((item) => item.value === props.value());
  const detailOf = (value: string): string | undefined => props.items().find((item) => item.value === value)?.detail;
  const detailed = (): boolean => props.items().some((item) => item.detail !== undefined);
  const rendered = (): boolean => props.marked === true || detailed() || props.tooltipOf !== undefined;
  return (
    <Select
      testID={`${props.testID}:list`}
      accessibilityLabel={props.label}
      accessibilityDescribedBy={props.describedBy()}
      items={[...props.items()]}
      value={props.value()}
      onChange={({ value }) => {
        if (value !== null) props.onChoose(value);
      }}
      popupClass="rounded-(--radius-14) bg-menu p-[calc(var(--u)*6)]"
      popupStyle={popupMotion().popupStyle}
      popupStartingStyle={popupMotion().popupStartingStyle}
      popupEndingStyle={popupMotion().popupEndingStyle}
      listClass={LIST_MAX}
      itemClass={CHOICE_ITEM_CLASS}
      {...(rendered()
        ? {
            renderItem: (item: { readonly value: string; readonly title: string }) => {
              const detail = detailOf(item.value);
              if (props.marked === true) {
                return (
                  <View testID={`choice:${item.value}`} class="flex-row items-center gap-[calc(var(--u)*8)]">
                    <AgentIcon agent={item.value} color={token(listTone(item.value, props.value()))} />
                    <Text class="min-w-0 flex-1 text-(length:--fs-ui-13) leading-[18px] text-ink line-clamp-1">{item.title}</Text>
                    {detail === undefined ? null : <Text class={`shrink-0 text-xs line-clamp-1 ${ITEM_WEAK}`}>{detail}</Text>}
                  </View>
                );
              }
              const full = props.tooltipOf?.(item.value);
              return (
                <View
                  testID={`choice:${item.value}`}
                  {...(full === undefined || full === "" ? {} : { tooltip: <Text class="text-xs text-ink">{full}</Text> })}
                  class="flex-row items-center gap-[calc(var(--u)*8)]"
                >
                  <Text class="min-w-0 flex-1 text-(length:--fs-ui-13) leading-[18px] text-ink line-clamp-1">{item.title}</Text>
                  {detail === undefined ? null : <Text class={`shrink-0 text-xs line-clamp-1 ${ITEM_WEAK}`}>{detail}</Text>}
                </View>
              );
            },
          }
        : {})}
      trigger={
        <Pill
          testID={props.testID}
          value={shown()?.title ?? props.value()}
          {...(shown()?.detail === undefined ? {} : { detail: shown()?.detail })}
          {...(props.tooltipOf?.(props.value()) === undefined ? {} : { tooltip: props.tooltipOf(props.value()) })}
          agent={props.marked === true ? props.value() : undefined}
          {...(props.boxed === true ? { boxed: true } : {})}
        />
      }
    />
  );
}

/** A text field in the well, its border in err while it has a refusal; Return and leaving the field are told. */
export function Field(props: {
  readonly testID: string;
  readonly label: string;
  readonly width: string;
  readonly value: () => string;
  readonly bad: () => boolean;
  readonly mono?: boolean;
  readonly round?: boolean;
  /** A box with an edge on the sheet, as the first run's card has it. */
  readonly boxed?: boolean;
  readonly placeholder?: string;
  readonly onType: (text: string) => void;
  readonly onSubmit?: () => void;
  readonly onLeave?: () => void;
  readonly describedBy?: () => ViewRef | undefined;
  readonly autoFocus?: boolean;
  // Where the caret stands while the program gives it (UTF-16 units); the person's own once it is undefined.
  readonly caretAt?: () => number | undefined;
}) {
  const range = (): { start: number } | undefined => {
    const at = props.caretAt?.();
    return at === undefined ? undefined : { start: at };
  };
  return (
    <View
      testID={`field:${props.testID}`}
      class={`${props.width} ${props.round === true ? "h-(--size-control) rounded-full" : `h-[calc(var(--u)*32)] ${props.boxed === true ? "rounded-(--radius-8)" : "rounded-(--radius-10)"}`} shrink-0 justify-center border px-[calc(var(--u)*12)] focus-within:ring-2 focus-within:ring-now ${props.bad() ? "border-err bg-errbg" : props.boxed === true ? "border-edge bg-sheet" : "border-transparent bg-well"}`}
    >
      {props.mono === true ? (
        <Input
          testID={props.testID}
          accessibilityLabel={props.label}
          accessibilityDescribedBy={props.describedBy?.()}
          placeholder={props.placeholder ?? ""}
          value={props.value()}
          {...(props.autoFocus === true ? { autoFocus: true } : {})}
          selectedRange={range()}
          onChange={({ value }) => props.onType(value)}
          onSubmit={() => props.onSubmit?.()}
          onBlur={() => props.onLeave?.()}
          style={codeStyle()}
          class="font-mono text-(length:--fs-code-13) text-ink placeholder:text-weak"
        />
      ) : (
        <Input
          testID={props.testID}
          accessibilityLabel={props.label}
          accessibilityDescribedBy={props.describedBy?.()}
          placeholder={props.placeholder ?? ""}
          value={props.value()}
          {...(props.autoFocus === true ? { autoFocus: true } : {})}
          selectedRange={range()}
          onChange={({ value }) => props.onType(value)}
          onSubmit={() => props.onSubmit?.()}
          onBlur={() => props.onLeave?.()}
          class="text-(length:--fs-ui-14) text-ink placeholder:text-weak"
        />
      )}
    </View>
  );
}

const ACCESS_WORDS: Readonly<Record<BotAccess, { readonly title: () => string; readonly line: () => string }>> = {
  plan: { title: () => WORDS.accessAsk, line: () => WORDS.accessAskLine },
  edits: { title: () => WORDS.accessEdits, line: () => WORDS.accessEditsLine },
  full: { title: () => WORDS.accessFull, line: () => WORDS.accessFullLine },
};

function AccessSection(props: { readonly ops: Ops }) {
  const { ops } = props;
  const alert = signal<ViewRef | undefined>(undefined);
  const problem = (): string | undefined => ops.problems().fields.access;
  return (
    <View testID="section:access">
      <Heading text={WORDS.access} />
      <Card>
        <RadioGroup testID="access" axis="vertical" accessibilityLabel={WORDS.access} accessibilityDescribedBy={alert()}>
          {() =>
            accessChoices(ops.agent()).map((choice, at) => {
              const words = ACCESS_WORDS[choice.level];
              const on = (): boolean => ops.draft()?.access === choice.level;
              return (
                <Radio
                  testID={`access:${choice.level}`}
                  accessibilityLabel={words.title()}
                  checked={on()}
                  disabled={!choice.carried}
                  onChange={() => ops.choose({ access: choice.level })}
                  class={`min-h-[calc(var(--u)*58)] w-full flex-row items-center gap-[calc(var(--u)*12)] py-[calc(var(--u)*8)] focus-visible:ring-2 focus-visible:ring-now ${at === 0 ? "" : HAIRLINE} ${choice.carried ? "" : "opacity-45"}`}
                >
                  <View class="min-w-0 flex-1">
                    <Text class={`text-(length:--fs-ui-14) leading-5 text-ink ${on() ? "font-medium" : ""}`}>{words.title()}</Text>
                    <Text class="text-(length:--fs-ui-13) leading-[18px] text-weak">{words.line()}</Text>
                  </View>
                  {() => (on() ? <Icon name="check" color={token("now")} /> : null)}
                </Radio>
              );
            })
          }
        </RadioGroup>
      </Card>
      {() =>
        carriesOnlyFull(ops.agent()) ? (
          <Text testID="only-full" class="mx-[calc(var(--u)*4)] mt-[calc(var(--u)*10)] text-(length:--fs-ui-13) leading-[18px] text-weak">
            {WORDS.onlyFull(ops.draft()?.agent ?? "")}
          </Text>
        ) : null
      }
      <Refusal field="access" text={problem} onRef={(el) => alert.set(el)} class="mx-[calc(var(--u)*4)] mt-[calc(var(--u)*10)]" />
    </View>
  );
}

/** The folder: a line of mono, and Change… that turns the line into a field for the path (the system's folder chooser gives the app no path). */
function FolderSection(props: { readonly ops: Ops }) {
  const { ops } = props;
  const editing = signal(false);
  // What the person typed; undefined until something is, so the field follows the line (and the options) until then.
  const typed = signal<string | undefined>(undefined);
  const alert = signal<ViewRef | undefined>(undefined);
  const problem = (): string | undefined => ops.problems().fields.folder;
  const field = () => folderField(typed(), ops.mode, ops.draft()?.folder, ops.options()?.folder);
  const text = (): string => field().text;
  const shown = (): string => {
    const folder = ops.draft()?.folder;
    if (folder !== undefined) return shownPath(folder);
    const base = ops.options()?.folder;
    return base === undefined ? "" : `${shownPath(base)}/`;
  };
  const commit = (): void => {
    if (!editing()) return;
    editing.set(false);
    const folder = folderTyped(ops.mode, text(), ops.options()?.folder, ops.draft()?.folder);
    if (folder !== undefined) ops.choose({ folder });
    else if (ops.mode === "new") ops.choose({ folder: undefined });
  };
  return (
    <View testID="section:folder">
      <Heading text={WORDS.folder} />
      <Card>
        <View
          testID="row:folder"
          class={`min-h-[calc(var(--u)*52)] flex-row items-center gap-[calc(var(--u)*12)] ${problem() === undefined ? "" : "py-[calc(var(--u)*8)]"}`}
        >
          <View class="min-w-0 flex-1">
            {() =>
              editing() ? (
                <Field
                  testID="folder"
                  label={WORDS.folder}
                  width="w-full"
                  mono
                  value={text}
                  bad={() => problem() !== undefined}
                  onType={(value) => typed.set(value)}
                  onSubmit={commit}
                  onLeave={commit}
                  describedBy={() => alert()}
                  autoFocus
                  caretAt={() => field().caret}
                />
              ) : (
                <Text testID="folder-path" style={codeStyle()} class="font-mono text-(length:--fs-code-13) leading-5 text-mid line-clamp-1">
                  {shown()}
                </Text>
              )
            }
            <Refusal field="folder" text={problem} onRef={(el) => alert.set(el)} />
          </View>
          <Button
            label={WORDS.changeFolder}
            testID="change-folder"
            sm
            kind="fill"
            describedBy={() => alert()}
            onPress={() => {
              typed.set(undefined);
              editing.set(true);
            }}
          />
        </View>
      </Card>
    </View>
  );
}

/** A magnifier for the field that finds a skill: the design's glyph, which the icon set does not have. */
function searchSource(color: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${svgColor(color)}" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function SkillsSection(props: { readonly ops: Ops; readonly onRef?: (el: ViewRef) => void }) {
  const { ops } = props;
  const query = signal("");
  const adding = signal(false);
  const folder = signal("");
  const alert = signal<ViewRef | undefined>(undefined);
  const problem = (): string | undefined => ops.problems().fields.skills;
  const paths = computed((): readonly string[] => ops.draft()?.skillPaths ?? [], {
    equals: (before, next) => before.length === next.length && before.every((path, at) => path === next[at]),
  });
  const skills = (): readonly SkillOption[] => ops.options()?.skills ?? [];
  // What is drawn: the folders and their skills. The rows are kept while skills are ticked or the filter changes; only a folder added makes them again.
  const live = computed(() => skillGroups(skills(), paths(), query()));
  const known = (): Set<string> => new Set(skills().map((skill) => skill.path.replace(/\/+$/, "")));
  const extras = computed((): readonly string[] => paths().filter((path) => !known().has(path.replace(/\/+$/, ""))), {
    equals: (before, next) => before.length === next.length && before.every((path, at) => path === next[at]),
  });
  const commit = (): void => {
    if (!adding()) return;
    adding.set(false);
    const next = addedSkill(paths(), folder());
    folder.set("");
    if (next !== paths()) ops.choose({ skillPaths: next });
  };
  return (
    <View testID="section:skills" ref={(el: ViewRef) => props.onRef?.(el)}>
      <Heading text={WORDS.skills} />
      <View style={{ boxShadow: shadow("card") }} class="rounded-(--radius-16) bg-lift px-[calc(var(--u)*16)] pt-[calc(var(--u)*12)] pb-[calc(var(--u)*2)]">
        <View testID="field:find-skill" class="mb-[calc(var(--u)*10)] h-[calc(var(--u)*32)] flex-row items-center gap-[calc(var(--u)*8)] rounded-(--radius-10) bg-well px-[calc(var(--u)*12)] focus-within:ring-2 focus-within:ring-now">
          <Image src={searchSource(token("weak"))} class="size-[15px] shrink-0" />
          <Input
            testID="find-skill"
            accessibilityLabel={WORDS.findSkill}
            placeholder={WORDS.findSkill}
            accessibilityDescribedBy={alert()}
            value={query()}
            onChange={({ value }) => query.set(value)}
            class="flex-1 text-(length:--fs-ui-14) text-ink placeholder:text-weak"
          />
        </View>
        {() => {
          const structure = skillGroups(skills(), extras(), "");
          if (structure.length === 0) return <Text class="py-[calc(var(--u)*10)] text-(length:--fs-ui-13) text-weak">{WORDS.empty}</Text>;
          return structure.map((group) => {
            const mine = (): SkillGroup | undefined => live().find((other) => other.folder === group.folder);
            return (
              <View testID={`skill-group:${group.folder}`} class={mine() === undefined ? "hidden" : ""}>
                <View class="h-[calc(var(--u)*30)] flex-row items-center gap-[calc(var(--u)*8)] border-t border-ink/9">
                  <Text style={codeStyle()} class="flex-1 font-mono text-(length:--fs-code-12) text-weak line-clamp-1">{shownPath(group.folder)}</Text>
                  <Text testID={`skill-count:${group.folder}`} class="text-xs tabular-nums text-weak">{() => {
                    const now = mine();
                    return now === undefined ? "" : countText(now);
                  }}</Text>
                </View>
                {group.rows.map((row) => {
                  const ticked = (): boolean => mine()?.rows.find((other) => other.path === row.path)?.ticked ?? false;
                  const shown = (): boolean => mine()?.rows.some((other) => other.path === row.path) ?? false;
                  return (
                    <View class={shown() ? "" : "hidden"}>
                      <Checkbox
                        testID={`skill:${row.name}`}
                        accessibilityLabel={row.name}
                        accessibilityDescribedBy={alert()}
                        checked={ticked()}
                        onChange={() => ops.choose({ skillPaths: toggledSkill(paths(), row.path) })}
                        indicatorClass="size-4 shrink-0 items-center justify-center rounded-[5px]"
                        indicatorStyle={ticked() ? { backgroundColor: token("now") } : { boxShadow: `inset 0 0 0 1.5px ${token("faint")}` }}
                        indicator={<View>{() => (ticked() ? <Icon name="check" color={token("onpri")} size={12} /> : null)}</View>}
                        class="min-h-[calc(var(--u)*40)] w-full flex-row items-center gap-[calc(var(--u)*12)] border-t border-ink/9 focus-visible:ring-2 focus-visible:ring-now"
                      >
                        <Text class="w-[calc(var(--u)*176)] shrink-0 text-sm font-medium text-ink line-clamp-1">{row.name}</Text>
                        {row.description === "" ? <View class="min-w-0 flex-1" /> : <Text class="min-w-0 flex-1 text-(length:--fs-ui-13) text-weak line-clamp-1">{row.description}</Text>}
                      </Checkbox>
                    </View>
                  );
                })}
              </View>
            );
          });
        }}
      </View>
      <Refusal field="skills" text={problem} onRef={(el) => alert.set(el)} class="mx-[calc(var(--u)*4)] mt-[calc(var(--u)*10)]" />
      <View class="mx-[calc(var(--u)*4)] mt-[calc(var(--u)*12)]">
        {() =>
          adding() ? (
            <Field
              testID="skill-folder"
              label={WORDS.addFolder}
              width="w-full"
              mono
              round
              value={folder}
              bad={() => problem() !== undefined}
              onType={(value) => folder.set(value)}
              onSubmit={commit}
              onLeave={commit}
              describedBy={() => alert()}
              autoFocus
            />
          ) : (
            <View class="flex-row">
              <Button label={WORDS.addFolder} testID="add-folder" kind="fill" describedBy={() => alert()} onPress={() => adding.set(true)} />
            </View>
          )
        }
      </View>
    </View>
  );
}

/** Default, then what the agent offers; what the bot has and the list does not name is still shown as chosen. */
function choiceItems(offered: readonly string[] = [], current: string | undefined): readonly ChoiceItem[] {
  const named = current !== undefined && current !== "" && !offered.includes(current) ? [current] : [];
  return [{ value: DEFAULT_CHOICE, title: WORDS.defaultChoice }, ...[...offered, ...named].map((value) => ({ value, title: value }))];
}

/** Default, then the agent's models by their names, with the value beside a name two models share. */
function modelChoiceItems(agent: AgentOption | undefined, current: string | undefined, currentName?: string): readonly ChoiceItem[] {
  const offered = agent?.models ?? [];
  const entries = modelEntriesOf(agent);
  const named = current !== undefined && current !== "" && !offered.includes(current) ? [current] : [];
  return [
    { value: DEFAULT_CHOICE, title: WORDS.defaultChoice },
    ...[...offered, ...named].map((value) => {
      const label = modelLabel(value, entries, { fallback: value, ...(value === current && currentName !== undefined ? { displayName: currentName } : {}) });
      return { value, title: label.label, ...(label.detail === undefined ? {} : { detail: label.detail }) };
    }),
  ];
}

/** Name, agent, model and effort. */
function IdentitySection(props: { readonly ops: Ops }) {
  const { ops } = props;
  const problems = (field: FormField) => (): string | undefined => ops.problems().fields[field];
  const agentName = computed(() => ops.draft()?.agent ?? "");
  const typed = computed(() => ops.typesModel());
  const efforts = computed(() => hasEffort(ops.agent()));
  const leave = (key: "name" | "model") => () => ops.leave(key);
  return (
    <Card testID="section:identity">
      <Line
        field="name"
        label={WORDS.tailnetName}
        first
        problem={problems("name")}
        control={(described) => (
          <Field
            testID="name"
            label={WORDS.tailnetName}
            width="w-[calc(var(--u)*280)]"
            value={() => ops.draft()?.name ?? ""}
            bad={() => problems("name")() !== undefined}
            onType={(text) => ops.type("name", text)}
            onSubmit={() => (ops.mode === "new" ? ops.submit() : ops.leave("name"))}
            onLeave={leave("name")}
            describedBy={described}
          />
        )}
      />
      <Line
        field="agent"
        label={WORDS.agent}
        problem={problems("agent")}
        {...(ops.mode === "settings" ? { hint: WORDS.newChatLine } : {})}
        control={(described) => (
          <Choice
            testID="agent"
            marked
            label={WORDS.agent}
            items={() => (ops.options()?.agents ?? []).map((agent) => ({ value: agent.name, title: agent.name }))}
            value={agentName}
            onChoose={(name) => ops.chooseAgent(name)}
            describedBy={described}
          />
        )}
      />
      <Line
        field="model"
        label={WORDS.model}
        problem={problems("model")}
        control={(described) =>
          typed() ? (
            <Field
              testID="model"
              label={WORDS.model}
              width="w-[calc(var(--u)*190)]"
              round
              value={() => ops.draft()?.model ?? ""}
              bad={() => problems("model")() !== undefined}
              onType={(text) => ops.type("model", text)}
              onSubmit={() => ops.leave("model")}
              onLeave={leave("model")}
              describedBy={described}
            />
          ) : (
            <Choice
              testID="model"
              label={WORDS.model}
              items={() => modelChoiceItems(ops.agent(), ops.draft()?.model, ops.modelName?.())}
              value={() => ops.draft()?.model ?? DEFAULT_CHOICE}
              onChoose={(value) => ops.choose({ model: value === DEFAULT_CHOICE ? undefined : value })}
              tooltipOf={(value) => (value === DEFAULT_CHOICE ? undefined : value)}
              describedBy={described}
            />
          )
        }
      />
      {() =>
        efforts() ? (
          <Line
            field="effort"
            label={WORDS.effort}
            problem={problems("effort")}
            control={(described) => (
              <Choice
                testID="effort"
                label={WORDS.effort}
                items={() => choiceItems(ops.agent()?.efforts, ops.draft()?.effort)}
                value={() => ops.draft()?.effort ?? DEFAULT_CHOICE}
                onChoose={(value) => ops.choose({ effort: value === DEFAULT_CHOICE ? undefined : value })}
                describedBy={described}
              />
            )}
          />
        ) : null
      }
    </Card>
  );
}

function Fields(props: { readonly ops: Ops; readonly onSkills?: (el: ViewRef) => void; readonly children?: JSX.Element }) {
  return (
    <View testID="bot-fields">
      <IdentitySection ops={props.ops} />
      <AccessSection ops={props.ops} />
      <FolderSection ops={props.ops} />
      <SkillsSection ops={props.ops} {...(props.onSkills === undefined ? {} : { onRef: props.onSkills })} />
      {props.children}
    </View>
  );
}

/** The 680px column in the scrolling part of the sheet, 16 under the header and 20 in at the sides in a narrow window. */
function Column(props: { readonly children?: JSX.Element }) {
  return (
    <Scroll testID="bot-scroll" class="min-h-0 flex-1" contentClass={`w-full pb-[calc(var(--u)*32)] ${isNarrow() ? "px-[calc(var(--u)*20)] pt-[calc(var(--u)*16)]" : "px-[calc(var(--u)*32)] pt-[calc(var(--u)*24)]"}`}>
      <View testID="bot-column" class="w-full max-w-[680px] self-center">
        {props.children}
      </View>
    </Scroll>
  );
}

/** A refusal with no field of its own, above the buttons. */
function FormLine(props: { readonly text: () => string | undefined }) {
  return (
    <View testID="form-problem" class={`px-[calc(var(--u)*32)] pb-[calc(var(--u)*8)] ${props.text() === undefined ? "hidden" : ""}`}>
      <Text role="alert" class="text-(length:--fs-ui-13) leading-[18px] text-err">{() => props.text() ?? ""}</Text>
    </View>
  );
}

export function reader(tick: () => number) {
  return <T,>(get: () => T): (() => T) =>
    computed(() => {
      tick();
      return get();
    });
}

/** The New bot page: the rows, and Cancel and Create at the foot. Cancel goes back to where the person was; Create opens the bot's chat. */
export function NewBotPage(props: { readonly client: NewBotClient; readonly back: () => void; readonly created: (bot: Bot) => void }) {
  const tick = signal(0);
  const form = new NewBotForm(props.client, () => tick.update((count) => count + 1), props.created);
  cleanup(() => form.dispose());
  cleanup(changes.subscribe((change) => form.changed(change)));
  void form.load();
  const read = reader(tick);
  const draft = read(() => form.draft);
  const ready = read(() => form.draft !== undefined);
  const failed = read(() => form.loadFailed);
  const create = (): void => void form.create();
  const ops: Ops = {
    mode: "new",
    draft,
    options: read(() => form.options),
    problems: read(() => form.problems),
    agent: read(() => form.agent()),
    type: (key, text) => form.type(key, text),
    typesModel: read(() => form.typesModel()),
    leave: () => undefined,
    choose: (change) => form.choose(change),
    chooseAgent: (name) => form.chooseAgent(name),
    submit: create,
  };
  const can = computed(() => {
    const now = draft();
    return now !== undefined && canCreate(now);
  });
  const busy = read(() => form.busy);
  return (
    <Sheet testID="bot-new">
      <Toolbar line edge="always">
        <Text role="header" class="text-sm font-semibold text-ink">{WORDS.newBot}</Text>
      </Toolbar>
      <Column>
        {() => {
          const line = failed();
          if (line !== undefined) return <LoadFailed text={line} onRetry={() => void form.load()} />;
          return ready() ? <Fields ops={ops} /> : null;
        }}
      </Column>
      <FormLine text={() => ops.problems().form} />
      <View testID="bot-foot" class="h-[calc(var(--u)*60)] shrink-0 flex-row items-center justify-end gap-[calc(var(--u)*8)] border-t border-edge px-[calc(var(--u)*32)]">
        <Button label={WORDS.cancel} testID="cancel" kind="gho" onPress={props.back} />
        {() =>
          can() && !busy() ? (
            <Button label={WORDS.create} testID="create" kind="pri" onPress={create} />
          ) : (
            <Button label={WORDS.create} testID="create" kind="well" disabled onPress={create} />
          )
        }
      </View>
    </Sheet>
  );
}

/** The placeholder of the command field: a command, as code, not a word. */
const COMMAND_EXAMPLE = "npx -y name@1.2.3";

/**
 * The tool servers of other makers (no board: the rows and the add field are the Skills section's own parts). Each row
 * says the server's name, its command and the names of its secrets, never a value; its switch turns it off and on, and
 * Remove takes it out with its secrets. Add a tool server… opens a name and a command line, or takes pasted `mcpServers`
 * JSON in the command field, which names its servers itself. The rows are made again only when a server comes or goes,
 * so the keyboard focus stays on a switch that is pressed.
 */
function ServersSection(props: { readonly form: BotSettingsForm; readonly servers: () => readonly McpServer[]; readonly problem: () => string | undefined; readonly onRef?: (el: ViewRef) => void }) {
  const { form } = props;
  const alert = signal<ViewRef | undefined>(undefined);
  const adding = signal(false);
  const busy = signal(false);
  const name = signal("");
  const text = signal("");
  const names = computed((): readonly string[] => props.servers().map((server) => server.name), {
    equals: (before, next) => before.length === next.length && before.every((item, at) => item === next[at]),
  });
  const close = (): void => {
    adding.set(false);
    name.set("");
    text.set("");
  };
  const add = (): void => {
    if (busy() || !canAdd(name(), text())) return;
    busy.set(true);
    void form.addServers(name(), text()).then((taken) => {
      busy.set(false);
      if (taken) close();
    });
  };
  return (
    <View testID="section:servers" ref={(el: ViewRef) => props.onRef?.(el)}>
      <Heading text={WORDS.toolServers} />
      <Card>
        {() => {
          const list = names();
          if (list.length === 0) return <Text testID="servers-empty" class="py-[calc(var(--u)*16)] text-(length:--fs-ui-13) text-weak">{WORDS.empty}</Text>;
          return list.map((serverName, at) => {
            const server = (): McpServer | undefined => props.servers().find((item) => item.name === serverName);
            const on = (): boolean => server()?.off !== true;
            return (
              <View
                testID={`server:${serverName}`}
                class={`min-h-[calc(var(--u)*52)] flex-row items-center gap-[calc(var(--u)*12)] py-[calc(var(--u)*8)] ${at === 0 ? "" : HAIRLINE}`}
              >
                <View class="min-w-0 flex-1">
                  <Text class={`text-(length:--fs-ui-14) leading-5 font-medium line-clamp-1 ${on() ? "text-ink" : "text-weak"}`}>{serverName}</Text>
                  <Text testID={`server-command:${serverName}`} style={codeStyle()} class="font-mono text-(length:--fs-code-12) leading-[18px] text-weak line-clamp-1">
                    {() => {
                      const now = server();
                      return now === undefined ? "" : commandLine(now);
                    }}
                  </Text>
                  {() => {
                    const now = server();
                    if (now === undefined || now.envNames.length === 0) return null;
                    return (
                      <Text testID={`server-secrets:${serverName}`} style={codeStyle()} class="font-mono text-(length:--fs-code-12) leading-[18px] text-weak line-clamp-1">
                        {secretNames(now)}
                      </Text>
                    );
                  }}
                </View>
                <RowSwitch testID={`server-switch:${serverName}`} name={serverName} describedBy={alert()} on={on()} onChange={(checked) => form.switchServer(serverName, checked)} />
                <Button
                  label={WORDS.remove}
                  accessibilityLabel={`${WORDS.remove} ${serverName}`}
                  testID={`server-remove:${serverName}`}
                  sm
                  kind="fill"
                  describedBy={() => alert()}
                  onPress={() => form.removeServer(serverName)}
                />
              </View>
            );
          });
        }}
      </Card>
      <Refusal field="servers" text={props.problem} onRef={(el) => alert.set(el)} class="mx-[calc(var(--u)*4)] mt-[calc(var(--u)*10)]" />
      <View class="mx-[calc(var(--u)*4)] mt-[calc(var(--u)*12)]">
        {() =>
          adding() ? (
            <View testID="server-add" class="gap-[calc(var(--u)*8)]">
              {() =>
                isPasted(text()) ? null : (
                  <Field
                    testID="server-name"
                    label={WORDS.tailnetName}
                    placeholder={WORDS.tailnetName}
                    width="w-full"
                    round
                    value={name}
                    bad={() => props.problem() !== undefined}
                    onType={(value) => name.set(value)}
                    onSubmit={add}
                    describedBy={() => alert()}
                    autoFocus
                  />
                )
              }
              <Field
                testID="server-command"
                label={WORDS.command}
                placeholder={COMMAND_EXAMPLE}
                width="w-full"
                mono
                round
                value={text}
                bad={() => props.problem() !== undefined}
                onType={(value) => text.set(value)}
                onSubmit={add}
                describedBy={() => alert()}
              />
              <View class="flex-row justify-end gap-[calc(var(--u)*8)]">
                <Button label={WORDS.cancel} testID="server-cancel" kind="gho" onPress={close} />
                {() =>
                  canAdd(name(), text()) && !busy() ? (
                    <Button label={WORDS.add} testID="server-confirm" kind="pri" describedBy={() => alert()} onPress={add} />
                  ) : (
                    <Button label={WORDS.add} testID="server-confirm" kind="well" disabled onPress={add} />
                  )
                }
              </View>
            </View>
          ) : (
            <View class="flex-row">
              <Button label={WORDS.addToolServer} testID="add-server" kind="fill" describedBy={() => alert()} onPress={() => adding.set(true)} />
            </View>
          )
        }
      </View>
    </View>
  );
}

/**
 * Memory: the switch of the bot's automatic reflecting with its line (the words of the phone board BotMemory), and Reflect
 * now, which starts one at once; the bot's chat says when it starts and ends. Under them the same for Dreaming. The
 * desktop has no board for it yet, and Dreaming has none at all: its row follows reflecting's.
 */
function MemorySection(props: { readonly form: BotSettingsForm; readonly draft: () => BotDraft | undefined; readonly problem: (field: FormField) => string | undefined }) {
  const { form } = props;
  return (
    <View testID="section:memory">
      <Heading text={WORDS.memory} />
      <Card>
        <SwitchLine
          field="memory"
          label={WORDS.reviewAutomatically}
          first
          hint={WORDS.reviewAutomaticallyLine}
          problem={() => props.problem("memory")}
          testID="review-switch"
          on={() => props.draft()?.autoReview === true}
          onChange={(on) => form.choose({ autoReview: on })}
        />
        <SwitchLine
          field="dreaming"
          label={WORDS.dreaming}
          hint={WORDS.dreamingLine}
          problem={() => props.problem("dreaming")}
          testID="dreaming-switch"
          on={() => props.draft()?.dreaming === true}
          onChange={(on) => form.choose({ dreaming: on })}
        />
      </Card>
      <View class="mx-[calc(var(--u)*4)] mt-[calc(var(--u)*12)] flex-row gap-[calc(var(--u)*8)]">
        <Button label={WORDS.reviewNow} testID="review-now" kind="fill" onPress={() => void form.reviewNow()} />
        <Button label={WORDS.dreamNow} testID="dream-now" kind="fill" onPress={() => void form.dreamNow()} />
      </View>
    </View>
  );
}

/** A row of the Memory section: its name, its line and a switch at its end. */
function SwitchLine(props: {
  readonly field: FormField;
  readonly label: string;
  readonly first?: boolean;
  readonly hint: string;
  readonly problem: () => string | undefined;
  readonly testID: string;
  readonly on: () => boolean;
  readonly onChange: (on: boolean) => void;
}) {
  return (
    <Line
      field={props.field}
      label={props.label}
      first={props.first === true}
      hint={props.hint}
      problem={props.problem}
      control={(describedBy) => (
        <RowSwitch testID={props.testID} name={props.label} describedBy={describedBy()} on={props.on()} onChange={props.onChange} />
      )}
    />
  );
}

/** Remove, the last row: a line that asks "Remove this bot?" in place, with Cancel and Remove. */
function RemoveRow(props: { readonly form: BotSettingsForm; readonly removing: () => boolean; readonly problem: () => string | undefined }) {
  let remove: ViewRef | undefined;
  const alert = signal<ViewRef | undefined>(undefined);
  // The question "Remove this bot?" waits for an answer.
  effect(() => (props.removing() ? holdAsking() : undefined));
  return (
    <Card testID="section:remove" class="mt-[calc(var(--u)*30)]">
      {() =>
        props.removing() ? (
          <View
            role="alertdialog"
            accessibilityLabel={WORDS.remove}
            accessibilityDescribedBy={alert()}
            testID="remove-ask"
            class="min-h-14 flex-row flex-wrap items-center gap-[calc(var(--u)*8)] py-[calc(var(--u)*8)]"
          >
            <Text class="min-w-0 flex-1 text-(length:--fs-ui-14) leading-5 text-ink">{WORDS.removeBotLine}</Text>
            <Button
              label={WORDS.cancel}
              testID="remove-cancel"
              kind="gho"
              onRef={(el) => void Promise.resolve().then(() => el.focus())}
              onPress={() => {
                props.form.cancelRemove();
                void Promise.resolve().then(() => remove?.focus());
              }}
            />
            <Button label={WORDS.remove} testID="remove-confirm" kind="dng" describedBy={() => alert()} onPress={() => void props.form.remove()} />
            <Text
              role="alert"
              testID="remove-problem"
              ref={(el: ViewRef) => alert.set(el)}
              class={`w-full text-(length:--fs-ui-13) leading-[18px] text-err ${props.problem() === undefined ? "hidden" : ""}`}
            >
              {() => props.problem() ?? ""}
            </Text>
          </View>
        ) : (
          <BaseButton
            testID="remove"
            accessibilityLabel={WORDS.remove}
            ref={(el: ViewRef) => {
              remove = el;
            }}
            onPress={() => props.form.askRemove()}
            class="min-h-14 w-full flex-row items-center focus-visible:ring-2 focus-visible:ring-now"
          >
            <Text class="text-(length:--fs-ui-14) leading-5 text-err">{WORDS.remove}</Text>
          </BaseButton>
        )
      }
    </Card>
  );
}

/**
 * A bot's settings: the same page with no Create. `back` goes to the bot's pages, `removed` leaves them; both are the
 * app's. Between Skills and Remove stand Memory (Reflect automatically and Reflect now) and the tool servers.
 */
export function BotSettingsPage(props: {
  readonly client: SettingsClient;
  readonly bot: { readonly id: string; readonly name: string };
  readonly back: () => void;
  readonly removed: () => void;
  /** The part the page opens at, when it was opened for one. */
  readonly section?: "skills" | "servers";
}) {
  // Scrolled to once, as the part is first made: the page is not moved again while the person is on it.
  let scrolled = false;
  const openAt = (part: "skills" | "servers") => (el: ViewRef): void => {
    if (scrolled || props.section !== part) return;
    scrolled = true;
    void Promise.resolve().then(() => el.reveal({ vertical: "start", animated: false }));
  };
  const tick = signal(0);
  const form = new BotSettingsForm(props.client, props.bot.id, () => tick.update((count) => count + 1), props.removed);
  cleanup(() => form.dispose());
  cleanup(changes.subscribe((change) => form.changed(change)));
  void form.load();
  const read = reader(tick);
  const draft = read(() => form.draft);
  const failed = read(() => form.loadFailed);
  const ready = read(() => form.draft !== undefined);
  const removing = read(() => form.removing);
  const problems = read(() => form.problems);
  const name = read(() => form.bot?.name ?? props.bot.name);
  const servers = read(() => form.servers());
  const ops: Ops = {
    mode: "settings",
    draft,
    options: read(() => form.options),
    problems,
    agent: read(() => form.agent()),
    modelName: read(() => (form.bot?.model === form.draft?.model ? form.bot?.modelDisplayName : undefined)),
    type: (key, text) => form.type(key, text),
    typesModel: read(() => form.typesModel()),
    leave: (key) => form.leave(key),
    choose: (change) => form.choose(change),
    chooseAgent: (agent) => form.chooseAgent(agent),
    submit: () => form.leave("name"),
  };
  return (
    <Sheet testID="bot-settings">
      <Toolbar line edge="always">
        <BackButton edge="always" label={name()} onPress={props.back} />
        <View class="w-[calc(var(--u)*10)]" />
        <Text role="header" class="text-sm font-semibold text-ink">{WORDS.settings}</Text>
      </Toolbar>
      <Column>
        {() => {
          const line = failed();
          if (line !== undefined) return <LoadFailed text={line} onRetry={() => void form.load()} />;
          if (!ready()) return null;
          return (
            <Fields ops={ops} onSkills={openAt("skills")}>
              <MemorySection form={form} draft={draft} problem={(field) => problems().fields[field]} />
              <ServersSection form={form} servers={servers} problem={() => problems().fields.servers} onRef={openAt("servers")} />
              <RemoveRow form={form} removing={removing} problem={() => problems().form} />
            </Fields>
          );
        }}
      </Column>
      <FormLine text={() => (removing() ? undefined : problems().form)} />
    </Sheet>
  );
}
