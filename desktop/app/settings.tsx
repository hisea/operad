// The settings page (the Settings boards): a bar with its name, the list of
// sections at the left with the chosen one raised, and the 680px column at the
// right. In a narrow window the list shows alone, and a section opens with a
// back button (as the other two-pane pages do). Each step of the page adds a
// section; a section not built is not listed.
import { cleanup, computed, effect, Image, lifecycle, openUrl, platform, Scroll, signal, Text, token, untracked, View, type Signal } from "nsh";
import { popupMotion } from "./motion";
import { FILL } from "./motion";
import { Button as BaseButton, Select, Slider, Switch } from "nsh/base";
import type { JSX } from "nsh/types";
import {
  familiesOffered,
  firstFamily,
  FONT_PARTS,
  hasWeight,
  SAMPLE_CODE,
  SAMPLE_READING,
  SCALES,
  stepSize,
  weightsOf,
  type FontPart,
  type FontWeight,
  type Scale,
} from "../src/logic/fonts";
import { APP_ICONS, appIconName, type AppIconLook } from "../src/logic/appicon";
import type { LanguageChoice } from "../src/logic/language";
import type { OperadClient } from "../src/api/operad-api";
import { notUsedLine, sectionPresence, SECTION_WORDS, SECTIONS, type FileRow, type Section, type SectionPresence, type ServerSections, type Swatch } from "../src/logic/settingspage";
import { sectionLearner } from "./sectionfacts";
import { rowsOf, TailnetNode, type Shown, type TailnetView } from "../src/logic/tailnetpage";
import { AgentList, agentRows, type AgentRow, type ServerPlace } from "../src/logic/setup";
import { WorkerNodes, type NodesView } from "../src/logic/workernodes";
import { hexOf } from "../src/logic/theme";
import { WORDS } from "../src/logic/words";
import { AgentCard } from "./agentcard";
import { botAvatar } from "./botavatar";
import { chooseBotAvatar } from "./botavatarchoice";
import { pixelRooms } from "./pixelroom";
import { choosePixelRooms } from "./pixelroomchoice";
import { APP_ICON_PICTURES, appIcon, appIconListed, chooseAppIcon } from "./appicon";
import { changes, readClock } from "./changes";
import { chooseLanguage, languageChoice } from "./language";
import { notificationPermission, notificationsListed, notificationsOn, readNotificationPermission, turnNotifications } from "./notifications";
import { BackButton, isNarrow, LinkBack, type Back } from "./pages";
import { CHOICE_ITEM_CLASS } from "./choiceitem";
import { chooseEditor, chooseOtherEditor, editorListed, editors, readEditors } from "./editor";
import { shadow } from "./raised";
import { chooseFontFamily, chooseFontSize, chooseFontWeight, chooseScale, fontChoice, interfaceScale, useThemeFonts } from "./fontchoice";
import { appliedFonts, chooseTheme, currentTheme, importTheme, removeTheme, themeFiles, themeNotice, themeRow, themeSwatches } from "./theme";
import { TaskId } from "./taskid";
import { nudgedTransparency } from "../src/logic/sidebarglass";
import { chooseTransparency, transparency } from "./transparency";
import { codeStyle, readStyle } from "./typeface";
import { Button, Icon, Sheet, Toolbar, Weak, closeOnReset } from "./ui";
import type { VersionLine } from "../src/logic/versions";
import { shownVersions, VersionsButton } from "./versions";

/** The 680px column of a section. */
function SectionColumn(props: { readonly children?: JSX.Element }) {
  return (
    <Scroll testID="settings-scroll" class="min-h-0 flex-1" contentClass="w-full px-[calc(var(--u)*32)] pt-[calc(var(--u)*24)] pb-[calc(var(--u)*32)]">
      <View testID="settings-column" class="w-full max-w-[680px] self-center">
        {props.children}
      </View>
    </Scroll>
  );
}

/** A group's heading: 24 above it, except the first of the page, which stands 4 under the column's 24. */
function Heading(props: { readonly text: string; readonly later?: boolean }) {
  return (
    <Text role="header" class={`px-[calc(var(--u)*4)] ${props.later === true ? "pt-[calc(var(--u)*24)]" : "pt-[calc(var(--u)*4)]"} pb-[calc(var(--u)*8)] text-sm leading-[18px] font-semibold text-ink`}>
      {props.text}
    </Text>
  );
}

/** One swatch: the theme's own sheet, ink and accent, and its name under it; a radio of its row. */
function SwatchButton(props: { readonly swatch: Swatch; readonly scheme: "light" | "dark"; readonly on: boolean }) {
  const { swatch, scheme, on } = props;
  const shown = currentTheme();
  const ring = on
    ? `0 0 0 2px ${hexOf(shown.surface.lift)}, 0 0 0 4px ${hexOf(shown.color.now)}`
    : `inset 0 0 0 1px ${swatch.ink.slice(0, 7)}24`;
  return (
    <BaseButton
      testID={`swatch:${scheme}:${swatch.id}`}
      role="radio"
      accessibilityState={{ checked: on }}
      accessibilityLabel={swatch.name}
      onPress={() => chooseTheme(scheme, swatch.id)}
      class="w-24 items-center gap-[calc(var(--u)*6)] focus-visible:ring-2 focus-visible:ring-now"
    >
      <View
        testID={`swatch-box:${scheme}:${swatch.id}`}
        style={{ backgroundColor: swatch.sheet, boxShadow: ring }}
        class="h-[52px] w-full flex-row items-end gap-[calc(var(--u)*4)] rounded-(--radius-8) p-[calc(var(--u)*8)]"
      >
        <View style={{ backgroundColor: swatch.ink }} class="h-1 w-[18px] rounded-(--radius-2)" />
        <View style={{ backgroundColor: swatch.step }} class="h-1 w-[18px] rounded-(--radius-2)" />
      </View>
      <Text class={`text-xs leading-4 ${on ? "font-semibold text-ink" : "text-mid"}`}>{swatch.name}</Text>
    </BaseButton>
  );
}

/** A row of swatches for one appearance of the system, and why the chosen theme is not used when it is not. */
function ThemeRow(props: { readonly scheme: "light" | "dark"; readonly label: string; readonly first: boolean }) {
  return (
    <View role="radiogroup" accessibilityLabel={props.label} testID={`theme-row:${props.scheme}`} class={`py-[calc(var(--u)*12)] ${props.first ? "" : "border-t border-ink/9"}`}>
      <Text class="mb-[calc(var(--u)*12)] text-(length:--fs-ui-14) leading-5 text-ink">{props.label}</Text>
      {() => {
        const row = themeRow(props.scheme);
        return (
          <View class="gap-[calc(var(--u)*8)]">
            <View class="flex-row flex-wrap gap-[calc(var(--u)*12)]">
              {themeSwatches().map((swatch) => (
                <SwatchButton swatch={swatch} scheme={props.scheme} on={swatch.id === row.shown} />
              ))}
            </View>
            {row.problem === undefined ? null : (
              <Text testID={`not-used:${props.scheme}`} class="text-(length:--fs-ui-13) leading-[18px] text-err">
                {notUsedLine(row.problem)}
              </Text>
            )}
          </View>
        );
      }}
    </View>
  );
}

/** One file of the themes folder: its theme's name, its file name, "VS Code theme" when it came from one, why it is not used if it is not, and Remove. */
function ThemeFileRow(props: { readonly row: FileRow; readonly first: boolean }) {
  const { row } = props;
  return (
    <View
      testID={`theme-file:${row.file}`}
      class={`flex-row items-center gap-[calc(var(--u)*12)] ${row.problem === undefined ? "min-h-12" : "min-h-14"} ${props.first ? "" : "border-t border-ink/9"}`}
    >
      <View class="min-w-0 flex-1 py-[calc(var(--u)*4)]">
        <View class="flex-row flex-wrap items-baseline gap-x-[calc(var(--u)*10)]">
          <Text testID={`theme-file-name:${row.file}`} class="text-(length:--fs-ui-14) leading-5 text-ink">{row.name}</Text>
          {row.shown === row.name ? null : <Text style={codeStyle()} class="font-mono text-(length:--fs-code-12) text-weak">{row.shown}</Text>}
          {row.vsCode ? <Text class="text-(length:--fs-ui-13) text-weak">{WORDS.vsCodeTheme}</Text> : null}
        </View>
        {row.problem === undefined ? null : (
          <Text testID={`theme-file-problem:${row.file}`} class="text-(length:--fs-ui-13) leading-[18px] text-err">
            {WORDS.notUsed(row.problem).trimEnd()}
          </Text>
        )}
      </View>
      <Button
        label={WORDS.remove}
        accessibilityLabel={`${WORDS.remove} ${row.name}`}
        kind="gho"
        sm
        testID={`remove:${row.file}`}
        onPress={() => void removeTheme(row.file)}
      />
    </View>
  );
}

/** The Theme files list, the Import button and its hint, and the line of a file that was refused. */
function ThemeFilesSection() {
  return (
    <View testID="section:theme-files">
      <Heading text={WORDS.themeFiles} later />
      {() => {
        const rows = themeFiles();
        return rows.length === 0 ? null : (
          <View testID="theme-files" style={{ boxShadow: shadow("card") }} class="rounded-(--radius-16) bg-lift px-[calc(var(--u)*16)] py-[calc(var(--u)*2)]">
            {rows.map((row, at) => (
              <ThemeFileRow row={row} first={at === 0} />
            ))}
          </View>
        );
      }}
      <View class="mx-[calc(var(--u)*4)] mt-[calc(var(--u)*12)] flex-row flex-wrap items-center gap-[calc(var(--u)*12)]">
        <Button label={WORDS.importTheme} kind="fill" testID="import-theme" onPress={() => void importTheme()} />
        <Text class="min-w-0 flex-1 text-(length:--fs-ui-13) text-weak">{WORDS.themeFileHint}</Text>
      </View>
      {() => {
        const refused = themeNotice();
        return refused === undefined ? null : (
          <View testID="import-refused" class="mx-[calc(var(--u)*4)] mt-[calc(var(--u)*10)]">
            <Text style={codeStyle()} class="font-mono text-(length:--fs-code-12) text-weak">{refused.name}</Text>
            <Text class="text-(length:--fs-ui-13) leading-[18px] text-err">{notUsedLine(refused.line)}</Text>
          </View>
        );
      }}
    </View>
  );
}

// The sidebar's transparency: its name and line, and the slider from the opaque ground (left) to glass (right).
function TransparencyRow() {
  return (
    <View testID="transparency-row" class="min-h-[60px] flex-row flex-wrap items-center gap-[calc(var(--u)*12)] border-t border-ink/9 py-[calc(var(--u)*6)]">
      <View class="min-w-[180px] flex-1">
        <Text class="text-(length:--fs-ui-14) leading-5 text-ink">{WORDS.transparency}</Text>
        <Text class="text-(length:--fs-ui-13) leading-[18px] text-weak">{WORDS.transparencyLine}</Text>
      </View>
      <View
        testID="transparency"
        accessible
        role="adjustable"
        accessibilityLabel={WORDS.transparency}
        accessibilityValue={{ min: 0, max: 100, now: transparency(), text: `${transparency()}%` }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={({ actionName }) => chooseTransparency(nudgedTransparency(transparency(), actionName))}
        class="w-[180px]"
      >
        {/* The slider has no formatter for what a screen reader says (the bare number): the view around it says "50%", and the slider's thumb is hidden from assistive technologies. It keeps the pointer and the keyboard. */}
        <Slider
          testID="transparency-slider"
          importantForAccessibility="no-hide-descendants"
          min={0}
          max={100}
          step={1}
          value={transparency()}
          onChange={({ value }) => chooseTransparency(typeof value === "number" ? value : value[1])}
          class="w-full"
          trackClass="h-6 w-full justify-center"
          indicatorClass="h-1 rounded-full bg-faint"
          rangeClass="rounded-full bg-pri"
          thumbClass="size-4 rounded-full bg-lift focus-visible:ring-2 focus-visible:ring-now"
          thumbStyle={{ boxShadow: shadow("lift") }}
        />
      </View>
    </View>
  );
}

// The pixel pictures of bots, a switch that is off until the person turns it on.
function BotAvatarRow() {
  return (
    <View testID="bot-avatar-row" class="min-h-[60px] flex-row items-center gap-[calc(var(--u)*12)] border-t border-ink/9 py-[calc(var(--u)*6)]">
      <Text class="min-w-0 flex-1 text-(length:--fs-ui-14) leading-5 text-ink">{WORDS.botAvatar}</Text>
      <SettingSwitch testID="bot-avatar-switch" label={WORDS.botAvatar} checked={botAvatar()} disabled={false} onChange={chooseBotAvatar} />
    </View>
  );
}

// The pixel rooms of projects, a switch that is off until the person turns it on.
function PixelRoomsRow() {
  return (
    <View testID="pixel-rooms-row" class="min-h-[60px] flex-row items-center gap-[calc(var(--u)*12)] border-t border-ink/9 py-[calc(var(--u)*6)]">
      <Text class="min-w-0 flex-1 text-(length:--fs-ui-14) leading-5 text-ink">{WORDS.pixelRooms}</Text>
      <SettingSwitch testID="pixel-rooms-switch" label={WORDS.pixelRooms} checked={pixelRooms()} disabled={false} onChange={choosePixelRooms} />
    </View>
  );
}

function ThemeSection() {
  return (
    <View testID="section:theme">
      <Heading text={WORDS.theme} />
      <View style={{ boxShadow: shadow("card") }} class="rounded-(--radius-16) bg-lift px-[calc(var(--u)*16)]">
        <ThemeRow scheme="light" label={WORDS.whenSystemLight} first />
        <ThemeRow scheme="dark" label={WORDS.whenSystemDark} first={false} />
        {platform.os === "macos" ? <TransparencyRow /> : null}
        <BotAvatarRow />
        <PixelRoomsRow />
      </View>
      <ThemeFilesSection />
    </View>
  );
}

/** One look of the app's icon: its picture as the Dock shows it, and its name under it; a radio of the row. */
function AppIconButton(props: { readonly look: AppIconLook }) {
  const { look } = props;
  const on = (): boolean => appIcon() === look;
  return (
    <BaseButton
      testID={`app-icon:${look}`}
      role="radio"
      accessibilityState={{ checked: on() }}
      accessibilityLabel={appIconName(look)}
      onPress={() => chooseAppIcon(look)}
      class="w-24 items-center gap-[calc(var(--u)*6)] focus-visible:ring-2 focus-visible:ring-now"
    >
      <View
        testID={`app-icon-box:${look}`}
        style={on() ? { boxShadow: `0 0 0 2px ${hexOf(currentTheme().color.now)}` } : undefined}
        class="size-20 items-center justify-center rounded-(--radius-16)"
      >
        <Image testID={`app-icon-picture:${look}`} src={APP_ICON_PICTURES[look]} class="size-[72px]" />
      </View>
      <Text class={`text-xs leading-4 ${on() ? "font-semibold text-ink" : "text-mid"}`}>{appIconName(look)}</Text>
    </BaseButton>
  );
}

/** The App icon section: the mark's four looks, one chosen. No board draws it: it follows the rows of swatches of the Theme section. */
function AppIconSection() {
  return (
    <View testID="section:app-icon">
      <Heading text={WORDS.appIcon} />
      <View
        role="radiogroup"
        accessibilityLabel={WORDS.appIcon}
        testID="app-icons"
        style={{ boxShadow: shadow("card") }}
        class="flex-row flex-wrap gap-[calc(var(--u)*12)] rounded-(--radius-16) bg-lift p-[calc(var(--u)*16)]"
      >
        {APP_ICONS.map((look) => (
          <AppIconButton look={look} />
        ))}
      </View>
    </View>
  );
}

/** A language's name is written in itself, in both languages. */
function languageName(choice: LanguageChoice): string {
  if (choice === "system") return WORDS.followSystem;
  return choice === "en" ? WORDS.english : WORDS.simplifiedChinese;
}

const LANGUAGE_ROWS: readonly LanguageChoice[] = ["system", "en", "zh-Hans"];

/** The Language section: three rows, one chosen, as radios of one group. */
function LanguageSection() {
  return (
    <View testID="section:language">
      <Heading text={WORDS.language} />
      <View
        role="radiogroup"
        accessibilityLabel={WORDS.language}
        testID="language-rows"
        style={{ boxShadow: shadow("card") }}
        class="rounded-(--radius-16) bg-lift px-[calc(var(--u)*16)] py-[calc(var(--u)*2)]"
      >
        {() =>
          LANGUAGE_ROWS.map((choice, at) => {
            const on = languageChoice() === choice;
            return (
          <BaseButton
            testID={`language:${choice}`}
            role="radio"
            accessibilityState={{ checked: on }}
            accessibilityLabel={languageName(choice)}
            onPress={() => void chooseLanguage(choice)}
            class={`min-h-11 w-full flex-row items-center gap-[calc(var(--u)*12)] focus-visible:ring-2 focus-visible:ring-now ${at === 0 ? "" : "border-t border-ink/9"}`}
          >
            <Text class="flex-1 text-(length:--fs-ui-14) leading-5 text-ink">{languageName(choice)}</Text>
            {on ? <Icon name="check" color={token("now")} /> : null}
          </BaseButton>
            );
          })
        }
      </View>
    </View>
  );
}

const PART_WORDS: Readonly<Record<FontPart, { readonly name: () => string; readonly hint: () => string }>> = {
  interface: { name: () => WORDS.fontInterface, hint: () => WORDS.fontInterfaceHint },
  reading: { name: () => WORDS.fontReading, hint: () => WORDS.fontReadingHint },
  code: { name: () => WORDS.fontCode, hint: () => WORDS.fontCodeHint },
};

function weightWord(weight: FontWeight): string {
  if (weight === 300) return WORDS.weightLight;
  if (weight === 400) return WORDS.weightRegular;
  return weight === 500 ? WORDS.weightMedium : WORDS.weightSemibold;
}

/** The pill that opens a list: its value and a chevron. */
function PickerPill(props: { readonly testID: string; readonly value: string; readonly width: string }) {
  return (
    <BaseButton
      testID={props.testID}
      style={{ boxShadow: shadow("lift") }}
      class={`${props.width} h-(--size-control) shrink-0 flex-row items-center gap-[calc(var(--u)*8)] rounded-full bg-lift pr-[calc(var(--u)*10)] pl-[calc(var(--u)*12)] focus-visible:ring-2 focus-visible:ring-now`}
    >
      <Text class="min-w-0 flex-1 text-(length:--fs-ui-13) font-medium text-ink line-clamp-1">{props.value}</Text>
      <Icon name="down" color={token("weak")} size={14} />
    </BaseButton>
  );
}

/**
 * A list of choices in a pill: the value is chosen from a popup, from the
 * keyboard as well. It is made once and follows its props, so that the focus
 * stays on it when a choice changes what it shows.
 */
function Picker(props: {
  readonly testID: string;
  readonly label: string;
  readonly width: string;
  readonly items: () => readonly { readonly value: string; readonly title: string }[];
  readonly value: () => string;
  readonly onChoose: (value: string) => void;
  /** The title of a value the list does not offer: a weight chosen that the family in use lacks is still shown as chosen. */
  readonly titleOf?: (value: string) => string;
}) {
  const shown = (): string => props.items().find((item) => item.value === props.value())?.title ?? props.titleOf?.(props.value()) ?? props.value();
  return (
    <Select
      testID={`${props.testID}:list`}
      accessibilityLabel={props.label}
      items={[...props.items()]}
      value={props.value()}
      onChange={({ value }) => {
        if (value !== null) props.onChoose(value);
      }}
      popupClass="rounded-(--radius-14) bg-menu p-[calc(var(--u)*6)]"
      popupStyle={popupMotion().popupStyle}
      popupStartingStyle={popupMotion().popupStartingStyle}
      popupEndingStyle={popupMotion().popupEndingStyle}
      itemClass={CHOICE_ITEM_CLASS}
      trigger={<PickerPill testID={props.testID} value={shown()} width={props.width} />}
    />
  );
}

/** One of the stepper's two buttons: a step past the lowest or highest size is not offered. */
function StepButton(props: { readonly part: FontPart; readonly direction: -1 | 1 }) {
  const { part, direction } = props;
  const next = (): number | undefined => stepSize(part, appliedFonts().size[part], direction);
  return (
    <BaseButton
      testID={`size:${part}:${direction === -1 ? "smaller" : "larger"}`}
      accessibilityLabel={direction === -1 ? WORDS.smaller : WORDS.larger}
      disabled={next() === undefined}
      onPress={() => {
        const size = next();
        if (size !== undefined) chooseFontSize(part, size);
      }}
      style={FILL} class={`size-[26px] items-center justify-center rounded-full hover:bg-ink/6 focus-visible:ring-2 focus-visible:ring-now ${next() === undefined ? "opacity-45" : ""}`}
    >
      <Text class="text-base leading-none text-mid">{direction === -1 ? "−" : "+"}</Text>
    </BaseButton>
  );
}

/** Smaller, the size, Larger: a stepper in a well. */
function SizeStepper(props: { readonly part: FontPart }) {
  return (
    <View role="group" accessibilityLabel={WORDS.size} class="m-[calc(var(--u)*6)] flex-row items-center gap-[calc(var(--u)*2)] rounded-full bg-well p-[calc(var(--u)*2)]">
      <StepButton part={props.part} direction={-1} />
      <View testID={`size:${props.part}`} class="w-7">
        <Text class="text-center text-(length:--fs-ui-13) font-medium tabular-nums text-ink">{`${appliedFonts().size[props.part]}`}</Text>
      </View>
      <StepButton part={props.part} direction={1} />
    </View>
  );
}

function FontRow(props: { readonly part: FontPart; readonly first: boolean }) {
  const { part } = props;
  const words = PART_WORDS[part];
  const themeFamily = (): string => firstFamily(currentTheme().font[part === "interface" ? "sans" : part === "reading" ? "read" : "mono"]);
  const weightOf = (): FontWeight => (part === "interface" ? 400 : (appliedFonts().chosen[part] ?? 400));
  return (
    <View role="group" accessibilityLabel={words.name()} testID={`font-row:${part}`} class={`min-h-[60px] flex-row flex-wrap items-center gap-[calc(var(--u)*12)] py-[calc(var(--u)*6)] ${props.first ? "" : "border-t border-ink/9"}`}>
      <View class="min-w-[180px] flex-1">
        <Text class="text-(length:--fs-ui-14) leading-5 text-ink">{words.name()}</Text>
        <Text class="text-(length:--fs-ui-13) leading-[18px] text-weak">{words.hint()}</Text>
      </View>
      <View class="max-w-full -m-[calc(var(--u)*6)] flex-row flex-wrap items-center">
        <View class="m-[calc(var(--u)*6)]">
          <Picker
            testID={`family:${part}`}
            label={words.name()}
            width="w-40"
            items={() => familiesOffered(themeFamily(), fontChoice()[part]?.family).map((family) => ({ value: family, title: family }))}
            value={() => appliedFonts().family[part]}
            onChoose={(family) => chooseFontFamily(part, family)}
          />
        </View>
        <SizeStepper part={part} />
        {hasWeight(part) ? (
          <View class="m-[calc(var(--u)*6)]">
            <Picker
              testID={`weight:${part}`}
              label={WORDS.weight}
              width="w-28"
              items={() => weightsOf(appliedFonts().family[part]).map((weight) => ({ value: String(weight), title: weightWord(weight) }))}
              value={() => String(weightOf())}
              titleOf={(weight) => weightWord(Number(weight) as FontWeight)}
              onChoose={(weight) => chooseFontWeight(part, Number(weight) as FontWeight)}
            />
          </View>
        ) : (
          <View class="m-[calc(var(--u)*6)] w-28" />
        )}
      </View>
    </View>
  );
}

/** One of the scale's four choices, a radio of its group. */
function ScaleChoice(props: { readonly scale: Scale }) {
  const { scale } = props;
  const on = (): boolean => interfaceScale() === scale;
  return (
    <BaseButton
      testID={`scale:${scale}`}
      role="radio"
      accessibilityState={{ checked: on() }}
      accessibilityLabel={`${scale}%`}
      onPress={() => chooseScale(scale)}
      style={on() ? { boxShadow: shadow("lift") } : undefined}
      class={`m-[calc(var(--u)*1)] h-7 items-center justify-center rounded-full px-[calc(var(--u)*12)] focus-visible:ring-2 focus-visible:ring-now ${on() ? "bg-lift" : ""}`}
    >
      <Text class={`text-(length:--fs-ui-13) font-medium tabular-nums ${on() ? "text-ink" : "text-weak"}`}>{`${scale}%`}</Text>
    </BaseButton>
  );
}

/** The scale's four choices, as the radios of one group. */
function ScaleRow() {
  return (
    <View class="min-h-[60px] flex-row flex-wrap items-center gap-[calc(var(--u)*12)] py-[calc(var(--u)*6)]">
      <View class="min-w-[180px] flex-1">
        <Text class="text-(length:--fs-ui-14) leading-5 text-ink">{WORDS.interfaceScale}</Text>
        <Text class="text-(length:--fs-ui-13) leading-[18px] text-weak">{WORDS.textAndSpacing}</Text>
      </View>
      <View role="radiogroup" accessibilityLabel={WORDS.interfaceScale} testID="scale-rows" class="max-w-full flex-row flex-wrap rounded-(--radius-14) bg-well p-[calc(var(--u)*2)]">
        {SCALES.map((scale) => (
          <ScaleChoice scale={scale} />
        ))}
      </View>
    </View>
  );
}

/** The Fonts section: the three parts, "Use the theme's fonts", the interface scale and a sample that shows the choice as it applies. */
function FontsSection() {
  return (
    <View testID="section:fonts">
      <Heading text={WORDS.fonts} />
      <View style={{ boxShadow: shadow("card") }} class="rounded-(--radius-16) bg-lift px-[calc(var(--u)*16)] py-[calc(var(--u)*2)]">
        {FONT_PARTS.map((part, at) => (
          <FontRow part={part} first={at === 0} />
        ))}
      </View>
      <View class="mx-[calc(var(--u)*4)] mt-[calc(var(--u)*12)] flex-row">
        <Button label={WORDS.useThemeFonts} kind="gho" testID="use-theme-fonts" onPress={useThemeFonts} />
      </View>
      <View>
        <Heading text={WORDS.interfaceScale} later />
        <View style={{ boxShadow: shadow("card") }} class="rounded-(--radius-16) bg-lift px-[calc(var(--u)*16)] py-[calc(var(--u)*2)]">
          <ScaleRow />
        </View>
      </View>
      <View>
        <Heading text={WORDS.sample} later />
        <View testID="sample" class="rounded-(--radius-16) bg-well px-[calc(var(--u)*16)] py-[calc(var(--u)*16)]">
          <Text
            testID="sample-reading"
            style={{ ...readStyle(), fontFamily: appliedFonts().read }}
            class="text-(length:--size-reading) leading-(length:--size-reading-line) text-ink"
          >
            {SAMPLE_READING}
          </Text>
          <Text testID="sample-code" style={{ ...codeStyle(), fontFamily: appliedFonts().mono }} class="mt-[calc(var(--u)*8)] text-(length:--fs-code-12) text-mid">
            {SAMPLE_CODE}
          </Text>
        </View>
      </View>
    </View>
  );
}

/** A setting's switch. It is made once and follows its props, so that the focus stays on it. */
function SettingSwitch(props: { readonly testID: string; readonly label: string; readonly checked: boolean; readonly disabled: boolean; readonly busy?: boolean; readonly onChange: (checked: boolean) => void }) {
  return (
    <Switch
      testID={props.testID}
      accessibilityLabel={props.label}
      checked={props.checked}
      disabled={props.disabled}
      onChange={({ checked }) => props.onChange(checked)}
      class="shrink-0 focus-visible:ring-2 focus-visible:ring-now"
      trackClass={`h-[22px] w-[38px] justify-center rounded-full bg-faint p-[2px] checked:bg-now disabled:opacity-45 ${props.busy === true ? "opacity-70" : ""}`}
      thumbClass="size-[18px] rounded-full bg-white checked:translate-x-4"
      thumbStyle={{ boxShadow: "0 1px 2px rgba(0,0,0,.25)" }}
    />
  );
}

/**
 * The Notifications section (docs/backlog/notifications.md): the switch, and a line under it while it is on and the
 * system refuses. No board draws it: it follows the Tailnet section's rows. Where the system never shows any (the app
 * run from its source), the switch cannot be turned on.
 */
function NotificationsSection() {
  // What the system allows changes in System Settings: it is read when the section opens and when the app is in front again.
  effect(() => {
    if (lifecycle() === "active") untracked(() => void readNotificationPermission());
  });
  return (
    <View testID="section:notifications">
      <Heading text={WORDS.notifications} />
      <View style={{ boxShadow: shadow("card") }} class="rounded-(--radius-16) bg-lift px-[calc(var(--u)*16)] py-[calc(var(--u)*2)]">
        <View class="min-h-16 flex-row items-center gap-[calc(var(--u)*12)]">
          <View class="min-w-0 flex-1">
            <Text class="text-(length:--fs-ui-14) leading-5 text-ink">{WORDS.notifications}</Text>
            <Text class="text-(length:--fs-ui-13) leading-[18px] text-weak">{WORDS.notificationsLine}</Text>
          </View>
          <SettingSwitch
            testID="notifications-switch"
            label={WORDS.notifications}
            checked={notificationsOn()}
            disabled={notificationPermission() === "unavailable" && !notificationsOn()}
            onChange={turnNotifications}
          />
        </View>
      </View>
      {() =>
        notificationsOn() && notificationPermission() === "denied" ? (
          <Text testID="notifications-refused" class="mx-[calc(var(--u)*4)] mt-[calc(var(--u)*10)] text-(length:--fs-ui-13) leading-[18px] text-err">
            {WORDS.notificationsRefused}
          </Text>
        ) : null
      }
    </View>
  );
}

/** The state's dot: warn while the node waits for a login, ok while it runs, err while it is stopped. */
const DOT = { login: "bg-warn", running: "bg-ok", stopped: "bg-err" } as const;

/** The row under the switch: a dot, the state and its line, and at the end a button when there is one. */
function StateRow(props: { readonly testID: string; readonly dot: string; readonly title: string; readonly line?: string | undefined; readonly lineClass?: string; readonly children?: JSX.Element }) {
  return (
    <View testID={props.testID} class="min-h-[60px] flex-row items-center gap-[calc(var(--u)*12)] border-t border-ink/9">
      <View importantForAccessibility="no" class={`mx-[calc(var(--u)*2)] size-2 shrink-0 rounded-full ${props.dot}`} />
      <View class="min-w-0 flex-1">
        <Text class="text-(length:--fs-ui-14) leading-5 text-ink">{props.title}</Text>
        {props.line === undefined ? null : <Text testID={`${props.testID}:line`} class={`text-(length:--fs-ui-13) leading-[18px] ${props.lineClass ?? "text-weak"}`}>{props.line}</Text>}
      </View>
      {props.children}
    </View>
  );
}

/** Name or Address: its label and a pill that copies. */
function CopyRow(props: { readonly testID: string; readonly label: string; readonly value: Shown }) {
  return (
    <View testID={props.testID} class="min-h-11 flex-row items-center gap-[calc(var(--u)*12)] border-t border-ink/9">
      <Text class="w-24 shrink-0 text-(length:--fs-ui-14) text-mid">{props.label}</Text>
      <TaskId id={props.value.value} shown={props.value.shown} testID={`${props.testID}:pill`} />
    </View>
  );
}

/**
 * The Tailnet section (boards SettingsTailnet*): the switch of the paired computer's tailnet node
 * and under it the node's state. It follows the server while it is open. The switch is made once and
 * follows the server's setting, so that the focus stays on it when a change is answered: while a change is on
 * its way the switch takes a press and does nothing with it (it is not disabled, which would take the focus away).
 */
function TailnetSection(props: { readonly node: TailnetNode; readonly view: Signal<TailnetView>; readonly computer: () => string }) {
  const { node, view } = props;
  cleanup(node.follow((listener) => changes.subscribe(listener), readClock));
  void node.read();
  return (
    <View testID="section:tailnet">
      <Heading text={WORDS.tailnet} />
      <View style={{ boxShadow: shadow("card") }} class="rounded-(--radius-16) bg-lift px-[calc(var(--u)*16)] py-[calc(var(--u)*2)]">
        <View class="min-h-16 flex-row items-center gap-[calc(var(--u)*12)]">
          <View class="min-w-0 flex-1">
            <Text class="text-(length:--fs-ui-14) leading-5 text-ink">{WORDS.tailnetNode}</Text>
            <Text class="text-(length:--fs-ui-13) leading-[18px] text-weak">{WORDS.tailnetCaption(props.computer())}</Text>
          </View>
          <SettingSwitch
            testID="tailnet-switch"
            label={WORDS.tailnetNode}
            checked={view().setting?.enabled === true}
            disabled={view().setting === undefined}
            busy={view().busy}
            onChange={(checked) => void node.change(checked)}
          />
        </View>
        {() => {
          const now = view();
          const setting = now.setting;
          if (setting === undefined) return null;
          const rows = rowsOf(setting);
          if (rows.kind === "off") return null;
          if (rows.kind === "login") {
            return (
              <StateRow testID="tailnet-state" dot={DOT.login} title={WORDS.tailnetNeedsLogin} line={WORDS.tailnetLoginOpens}>
                <Button label={WORDS.tailnetLogIn} kind="pri" testID="tailnet-login" disabled={now.busy} onPress={() => void node.logIn((url) => void openUrl(url))} />
              </StateRow>
            );
          }
          if (rows.kind === "stopped") {
            return <StateRow testID="tailnet-state" dot={DOT.stopped} title={WORDS.tailnetStopped} line={rows.note} lineClass="text-err" />;
          }
          return (
            <View>
              <StateRow testID="tailnet-state" dot={DOT.running} title={WORDS.tailnetRunning}>
                <Button label={WORDS.tailnetLogOut} kind="fill" testID="tailnet-logout" disabled={now.busy} onPress={() => void node.logOut()} />
              </StateRow>
              {rows.name === undefined ? null : <CopyRow testID="tailnet-name" label={WORDS.tailnetName} value={rows.name} />}
              {rows.address === undefined ? null : <CopyRow testID="tailnet-address" label={WORDS.address} value={rows.address} />}
            </View>
          );
        }}
      </View>
      {() => {
        const refused = view().refusal;
        return refused === undefined || refused === "" ? null : (
          <Text testID="tailnet-refused" class="mx-[calc(var(--u)*4)] mt-[calc(var(--u)*10)] text-(length:--fs-ui-13) leading-[18px] text-err">
            {refused}
          </Text>
        );
      }}
    </View>
  );
}

/**
 * The Worker nodes section: each node that joined the paired server, online or not and when it was
 * last seen, and Remove, which deletes its key and drops its connection at once. No board draws it:
 * it follows the Tailnet section's rows.
 */
function NodesSection(props: { readonly nodes: WorkerNodes; readonly view: Signal<NodesView> }) {
  return (
    <View testID="section:nodes">
      <Heading text={WORDS.workerNodes} />
      <View style={{ boxShadow: shadow("card") }} class="rounded-(--radius-16) bg-lift px-[calc(var(--u)*16)] py-[calc(var(--u)*2)]">
        {() =>
          (props.view().rows ?? []).map((row, index) => (
            <View
              testID={`node:${row.name}`}
              class={`min-h-[60px] flex-row items-center gap-[calc(var(--u)*12)] ${index === 0 ? "" : "border-t border-ink/9"}`}
            >
              <View importantForAccessibility="no" class={`mx-[calc(var(--u)*2)] size-2 shrink-0 rounded-full ${row.online ? DOT.running : "bg-faint"}`} />
              <View class="min-w-0 flex-1">
                <Text class="text-(length:--fs-ui-14) leading-5 text-ink">{row.name}</Text>
                <Text testID={`node:${row.name}:line`} class="text-(length:--fs-ui-13) leading-[18px] text-weak">{row.line}</Text>
              </View>
              <Button
                label={WORDS.remove}
                accessibilityLabel={`${WORDS.remove} ${row.name}`}
                kind="fill"
                testID={`node:${row.name}:remove`}
                disabled={props.view().removing !== undefined}
                onPress={() => void props.nodes.remove(row.name)}
              />
            </View>
          ))
        }
      </View>
      {() => {
        const refused = props.view().refusal;
        return refused === undefined || refused === "" ? null : (
          <Text testID="nodes-refused" class="mx-[calc(var(--u)*4)] mt-[calc(var(--u)*10)] text-(length:--fs-ui-13) leading-[18px] text-err">
            {refused}
          </Text>
        );
      }}
    </View>
  );
}

/**
 * The Agents section (board SettingsAgents): the first run's card of the agents. The server asks the agents again while
 * the section is open.
 */
function AgentsSection(props: { readonly list: AgentList; readonly rows: () => readonly AgentRow[]; readonly onLogIn: (command: string) => void }) {
  effect(() => {
    if (lifecycle() === "background") return undefined;
    return untracked(() => props.list.follow());
  });
  return (
    <View testID="section:agents" class="w-full max-w-[640px]">
      <Heading text={WORDS.agents} />
      <Text class="mx-[calc(var(--u)*4)] mb-[calc(var(--u)*12)] text-(length:--fs-ui-13) leading-[18px] text-weak">{WORDS.ownLogin}</Text>
      <AgentCard rows={props.rows} onLogIn={props.onLogIn} />
    </View>
  );
}

/**
 * The Editor section (boards SettingsEditor, SettingsEditorNone): the editors found on this Mac and the chosen other
 * app, one chosen at most, and "Other app…", which opens the system's panel. The list is read when the section opens
 * and when the app is in front again: an editor may have been installed or removed.
 */
function EditorSection() {
  effect(() => {
    if (lifecycle() === "active") untracked(readEditors);
  });
  return (
    <View testID="section:editor">
      <Heading text={WORDS.editor} />
      <Text class="mx-[calc(var(--u)*4)] mb-[calc(var(--u)*12)] text-(length:--fs-ui-13) leading-[18px] text-weak">{WORDS.editorLine}</Text>
      {() =>
        editors().listed.length === 0 ? null : (
          <View
            role="radiogroup"
            accessibilityLabel={WORDS.editor}
            testID="editor-rows"
            style={{ boxShadow: shadow("card") }}
            class="rounded-(--radius-16) bg-lift px-[calc(var(--u)*16)] py-[calc(var(--u)*2)]"
          >
            {editors().listed.map((editor, at) => {
              const on = editors().chosen?.id === editor.id;
              return (
                <BaseButton
                  testID={`editor-row:${editor.id}`}
                  role="radio"
                  accessibilityState={{ checked: on }}
                  accessibilityLabel={editor.name}
                  onPress={() => chooseEditor(editor)}
                  class={`min-h-11 w-full flex-row items-center gap-[calc(var(--u)*12)] focus-visible:ring-2 focus-visible:ring-now ${at === 0 ? "" : "border-t border-ink/9"}`}
                >
                  <Text class="flex-1 text-(length:--fs-ui-14) leading-5 text-ink line-clamp-1">{editor.name}</Text>
                  {on ? <Icon name="check" color={token("now")} /> : null}
                </BaseButton>
              );
            })}
          </View>
        )
      }
      <View class="mx-[calc(var(--u)*4)] mt-[calc(var(--u)*12)] flex-row">
        <Button label={WORDS.otherApp} kind="fill" testID="editor-other" onPress={chooseOtherEditor} />
      </View>
    </View>
  );
}

function SectionBody(props: { readonly section: Section; readonly waiting: boolean; readonly tailnet: () => JSX.Element; readonly agents: () => JSX.Element; readonly nodes: () => JSX.Element }) {
  return (
    <SectionColumn>
      {props.waiting ? (
        <Weak text="…" />
      ) : props.section === "theme" ? (
        <ThemeSection />
      ) : props.section === "appIcon" ? (
        <AppIconSection />
      ) : props.section === "fonts" ? (
        <FontsSection />
      ) : props.section === "notifications" ? (
        <NotificationsSection />
      ) : props.section === "tailnet" ? (
        props.tailnet()
      ) : props.section === "agents" ? (
        props.agents()
      ) : props.section === "nodes" ? (
        props.nodes()
      ) : props.section === "editor" ? (
        <EditorSection />
      ) : (
        <LanguageSection />
      )}
    </SectionColumn>
  );
}

/**
 * The list of sections: the chosen one is a raised pill. Its words stand under the header's "Settings" on the 32 edge:
 * 20 at the list's left and 12 inside a row.
 */
function SectionList(props: { readonly sections: () => readonly Section[]; readonly chosen: () => Section | undefined; readonly onChoose: (section: Section) => void; readonly versions: () => readonly VersionLine[] }) {
  return (
    <View
      testID="settings-list"
      role="navigation"
      accessibilityLabel={WORDS.settings}
      class={`gap-[calc(var(--u)*2)] pt-[calc(var(--u)*16)] pr-[calc(var(--u)*10)] pl-[calc(var(--u)*20)] ${isNarrow() ? "flex-1" : "w-[200px] shrink-0 border-r border-edge"}`}
    >
      {props.sections().map((section) => {
        const on = props.chosen() === section;
        return (
          <BaseButton
            testID={`section:${section}:item`}
            selected={on}
            onPress={() => props.onChoose(section)}
            style={[FILL, on ? { boxShadow: shadow("lift") } : undefined]}
            class={`h-[34px] justify-center rounded-(--radius-10) px-[calc(var(--u)*12)] focus-visible:ring-2 focus-visible:ring-now ${on ? "bg-lift" : "hover:bg-ink/3"}`}
          >
            <Text class={`text-sm ${on ? "font-medium text-ink" : "text-mid"}`}>{SECTION_WORDS[section]}</Text>
          </BaseButton>
        );
      })}
      <View class="flex-1" />
      <View class="pb-[calc(var(--u)*12)]">
        <VersionsButton lines={props.versions} />
      </View>
    </View>
  );
}

export function SettingsPage(props: {
  readonly client: OperadClient;
  readonly computer: () => string;
  /** Whether the app is connected to the server now. */
  readonly connected: () => boolean;
  /** Where the server's commands run: only this computer's can be logged in to from here. */
  readonly place: () => ServerPlace;
  /** Runs an agent's login command on the Terminal page. */
  readonly onLogIn: (command: string) => void;
  readonly reset?: () => number;
  /** The section the page opens at; Theme without one. */
  readonly section?: Section;
  /** Set when a link in a message opened the page. */
  readonly back?: Back;
}) {
  const chosenSection = signal<Section>(props.section ?? "theme");
  const view = signal<TailnetView>({ available: false, setting: undefined, busy: false, refusal: undefined });
  // Whether the server has each section that depends on it, undefined until it answered. Each is a signal of its own that changes only when that does, so that the page is made again only then, not at each answer of the server.
  const hasTailnet = signal<boolean | undefined>(undefined);
  const hasNodes = signal<boolean | undefined>(undefined);
  const hasAgents = signal<boolean | undefined>(undefined);
  // The app keeps it too, for the links of a chat.
  const learn = sectionLearner();
  const found = (section: keyof ServerSections, has: Signal<boolean | undefined>, there: boolean): void => {
    has.set(there);
    learn(section, there);
  };
  const node = new TailnetNode(props.client, (next) => {
    view.set(next);
    if (next.available) found("tailnet", hasTailnet, true);
    else if (node.missing()) found("tailnet", hasTailnet, false);
  });
  // Whether the paired server has the tailnet routes: one read when the page opens. A server that has not leaves the section out of the list.
  void node.read();
  // A read that failed for a passing reason is made again when the stream reconnects.
  cleanup(node.retryOnReconnect((listener) => changes.subscribe(listener)));
  // The worker nodes: one read when the page opens, again after a reconnect. The section is listed while a node has joined.
  const nodesView = signal<NodesView>({ rows: undefined, removing: undefined, refusal: undefined });
  const nodes = new WorkerNodes(props.client, (next) => {
    nodesView.set(next);
    if (next.rows !== undefined) found("nodes", hasNodes, next.rows.length > 0);
  });
  nodes.missing = () => found("nodes", hasNodes, false);
  void nodes.read();
  cleanup(changes.subscribe((change) => {
    if (change.reconnected) void nodes.read();
  }));
  // The agents: one read when the page opens, again after a reconnect. The section is listed while the server tells their states.
  const agents = signal<readonly AgentRow[]>([]);
  const agentList = new AgentList(props.client, (list) => {
    const rows = agentRows(list, props.place());
    agents.set(rows);
    found("agents", hasAgents, rows.length > 0);
  });
  agentList.missing = () => found("agents", hasAgents, false);
  void agentList.read();
  cleanup(changes.subscribe((change) => {
    if (change.reconnected) void agentList.read();
  }));
  const own = { notifications: notificationsListed, appIcon: appIconListed, editor: editorListed };
  const presence = (section: Section): SectionPresence => sectionPresence(section, { tailnet: hasTailnet(), agents: hasAgents(), nodes: hasNodes() }, own);
  // Each is computed, so that an answer that changes none of them makes nothing of the page again.
  const sections = computed((): readonly Section[] => SECTIONS.filter((section) => presence(section) === "there"), { equals: (before, next) => before.join() === next.join() });
  // The section shown: the one asked for, which a link may name before the server has told of it, unless the server has it not.
  const chosen = computed((): Section => (presence(chosenSection()) === "absent" ? "theme" : chosenSection()));
  const waiting = computed((): boolean => presence(chosen()) === "unknown");
  const tailnet = (): JSX.Element => <TailnetSection node={node} view={view} computer={props.computer} />;
  const workerNodes = (): JSX.Element => <NodesSection nodes={nodes} view={nodesView} />;
  const agentsSection = (): JSX.Element => <AgentsSection list={agentList} rows={agents} onLogIn={props.onLogIn} />;
  const versions = shownVersions({ client: props.client, connected: props.connected, computer: props.computer });
  const opened = signal(props.section !== undefined);
  closeOnReset(props.reset, () => opened.set(false));
  // The section a link named turns out not to be there: the page is as it opens without a link.
  const named = props.section;
  if (named !== undefined) {
    effect(() => {
      if (presence(named) !== "absent" || untracked(chosenSection) !== named) return;
      untracked(() => {
        chosenSection.set("theme");
        opened.set(false);
      });
    });
  }
  return (
    <Sheet>
      {() => {
        if (!isNarrow()) {
          return (
            <View class="min-h-0 flex-1">
              <Toolbar line edge="always" testID="settings-bar">
                <LinkBack back={props.back} edge="always" />
                <Text role="header" class="text-sm font-semibold text-ink">{WORDS.settings}</Text>
              </Toolbar>
              <View class="min-h-0 flex-1 flex-row">
                <SectionList sections={sections} chosen={chosen} onChoose={(section) => chosenSection.set(section)} versions={versions} />
                <SectionBody section={chosen()} waiting={waiting()} tailnet={tailnet} agents={agentsSection} nodes={workerNodes} />
              </View>
            </View>
          );
        }
        if (!opened()) {
          return (
            <View class="min-h-0 flex-1">
              <Toolbar line edge="always" testID="settings-bar">
                <LinkBack back={props.back} edge="always" />
                <Text role="header" class="text-sm font-semibold text-ink">{WORDS.settings}</Text>
              </Toolbar>
              <SectionList
                sections={sections}
                chosen={() => undefined}
                versions={versions}
                onChoose={(section) => {
                  chosenSection.set(section);
                  opened.set(true);
                }}
              />
            </View>
          );
        }
        return (
          <View class="min-h-0 flex-1">
            <Toolbar line edge="always" testID="settings-bar">
              {props.back === undefined ? (
                <BackButton edge="always" label={WORDS.settings} onPress={() => opened.set(false)} />
              ) : (
                // Opened from a chat: Back leads there in one press, and the list of sections stays one press away.
                <>
                  <LinkBack back={props.back} edge="always" />
                  <BaseButton testID="settings-sections" onPress={() => opened.set(false)} style={FILL} class="shrink-0 rounded-(--radius-6) focus-visible:ring-2 focus-visible:ring-now">
                    <Text class="text-sm text-weak">{WORDS.settings}</Text>
                  </BaseButton>
                  <Text class="text-sm text-faint">/</Text>
                </>
              )}
              <View class="w-2.5" />
              <Text role="header" class="text-sm font-semibold text-ink">{SECTION_WORDS[chosen()]}</Text>
            </Toolbar>
            <SectionBody section={chosen()} waiting={waiting()} tailnet={tailnet} agents={agentsSection} nodes={workerNodes} />
          </View>
        );
      }}
    </Sheet>
  );
}
