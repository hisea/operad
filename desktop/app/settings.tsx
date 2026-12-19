// The settings page (the Settings boards): a bar with its name, the list of
// sections at the left with the chosen one raised, and the 680px column at the
// right. In a narrow window the list shows alone, and a section opens with a
// back button (as the other two-pane pages do). Each step of the page adds a
// section; a section not built is not listed.
import { effect, Scroll, signal, Text, token, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { JSX } from "nsh/types";
import type { LanguageChoice } from "../src/logic/language";
import { notUsedLine, SECTION_WORDS, SECTIONS, type Section, type Swatch } from "../src/logic/settingspage";
import { hexOf } from "../src/logic/theme";
import { WORDS } from "../src/logic/words";
import { chooseLanguage, languageChoice } from "./language";
import { BackButton, isNarrow } from "./pages";
import { shadow } from "./raised";
import { chooseTheme, currentTheme, themeRow, themeSwatches } from "./theme";
import { Icon, Sheet, Toolbar } from "./ui";

/** The 680px column of a section. */
function SectionColumn(props: { readonly children?: JSX.Element }) {
  return (
    <Scroll testID="settings-scroll" class="min-h-0 flex-1" contentClass="w-full px-10 pt-[22px] pb-8">
      <View testID="settings-column" class="w-full max-w-[680px] self-center">
        {props.children}
      </View>
    </Scroll>
  );
}

function Heading(props: { readonly text: string }) {
  return (
    <Text role="header" class="px-1 pt-1 pb-2 text-sm leading-[18px] font-semibold text-ink">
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
      selected={on}
      role="radio"
      accessibilityLabel={swatch.name}
      onPress={() => chooseTheme(scheme, swatch.id)}
      class="w-24 items-center gap-1.5 focus-visible:ring-2 focus-visible:ring-now"
    >
      <View
        testID={`swatch-box:${scheme}:${swatch.id}`}
        style={{ backgroundColor: swatch.sheet, boxShadow: ring }}
        class="h-[52px] w-full flex-row items-end gap-1 rounded-(--radius-8) p-2"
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
    <View role="radiogroup" accessibilityLabel={props.label} testID={`theme-row:${props.scheme}`} class={`py-3.5 ${props.first ? "" : "border-t border-ink/9"}`}>
      <Text class="mb-3 text-[14.5px] leading-5 text-ink">{props.label}</Text>
      {() => {
        const row = themeRow(props.scheme);
        return (
          <View class="gap-2">
            <View class="flex-row flex-wrap gap-3">
              {themeSwatches().map((swatch) => (
                <SwatchButton swatch={swatch} scheme={props.scheme} on={swatch.id === row.shown} />
              ))}
            </View>
            {row.problem === undefined ? null : (
              <Text testID={`not-used:${props.scheme}`} class="text-[13px] leading-[18px] text-err">
                {notUsedLine(row.problem)}
              </Text>
            )}
          </View>
        );
      }}
    </View>
  );
}

function ThemeSection() {
  return (
    <View testID="section:theme">
      <Heading text={WORDS.theme} />
      <View style={{ boxShadow: shadow("lift") }} class="rounded-(--radius-16) bg-lift px-4">
        <ThemeRow scheme="light" label={WORDS.whenSystemLight} first />
        <ThemeRow scheme="dark" label={WORDS.whenSystemDark} first={false} />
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
        style={{ boxShadow: shadow("lift") }}
        class="rounded-(--radius-16) bg-lift px-4 py-0.5"
      >
        {() =>
          LANGUAGE_ROWS.map((choice, at) => {
            const on = languageChoice() === choice;
            return (
          <BaseButton
            testID={`language:${choice}`}
            role="radio"
            selected={on}
            accessibilityLabel={languageName(choice)}
            onPress={() => void chooseLanguage(choice)}
            class={`min-h-11 w-full flex-row items-center gap-3 focus-visible:ring-2 focus-visible:ring-now ${at === 0 ? "" : "border-t border-ink/9"}`}
          >
            <Text class="flex-1 text-[14.5px] leading-5 text-ink">{languageName(choice)}</Text>
            {on ? <Icon name="check" color={token("now")} /> : null}
          </BaseButton>
            );
          })
        }
      </View>
    </View>
  );
}

function SectionBody(props: { readonly section: Section }) {
  return <SectionColumn>{props.section === "theme" ? <ThemeSection /> : <LanguageSection />}</SectionColumn>;
}

/** The list of sections: the chosen one is a raised pill. */
function SectionList(props: { readonly chosen: () => Section | undefined; readonly onChoose: (section: Section) => void }) {
  return (
    <View
      testID="settings-list"
      role="navigation"
      accessibilityLabel={WORDS.settings}
      class={`gap-0.5 pt-[18px] pr-2.5 pl-3.5 ${isNarrow() ? "flex-1" : "w-[200px] shrink-0 border-r border-edge"}`}
    >
      {SECTIONS.map((section) => {
        const on = props.chosen() === section;
        return (
          <BaseButton
            testID={`section:${section}:item`}
            selected={on}
            onPress={() => props.onChoose(section)}
            style={on ? { boxShadow: shadow("lift") } : undefined}
            class={`h-[34px] justify-center rounded-(--radius-10) px-3 focus-visible:ring-2 focus-visible:ring-now ${on ? "bg-lift" : "hover:bg-ink/3"}`}
          >
            <Text class={`text-sm ${on ? "font-medium text-ink" : "text-mid"}`}>{SECTION_WORDS[section]}</Text>
          </BaseButton>
        );
      })}
    </View>
  );
}

export function SettingsPage(props: { readonly reset?: () => number }) {
  const chosen = signal<Section>("theme");
  const opened = signal(false);
  let lastReset = props.reset?.() ?? 0;
  effect(() => {
    const tick = props.reset?.() ?? 0;
    if (tick !== lastReset) {
      lastReset = tick;
      opened.set(false);
    }
  });
  return (
    <Sheet>
      {() => {
        if (!isNarrow()) {
          return (
            <View class="min-h-0 flex-1">
              <Toolbar line testID="settings-bar">
                <Text role="header" class="text-sm font-semibold text-ink">{WORDS.settings}</Text>
              </Toolbar>
              <View class="min-h-0 flex-1 flex-row">
                <SectionList chosen={chosen} onChoose={(section) => chosen.set(section)} />
                <SectionBody section={chosen()} />
              </View>
            </View>
          );
        }
        if (!opened()) {
          return (
            <View class="min-h-0 flex-1">
              <Toolbar line testID="settings-bar">
                <Text role="header" class="text-sm font-semibold text-ink">{WORDS.settings}</Text>
              </Toolbar>
              <SectionList
                chosen={() => undefined}
                onChoose={(section) => {
                  chosen.set(section);
                  opened.set(true);
                }}
              />
            </View>
          );
        }
        return (
          <View class="min-h-0 flex-1">
            <Toolbar line testID="settings-bar">
              <BackButton label={WORDS.settings} onPress={() => opened.set(false)} />
              <View class="w-2.5" />
              <Text role="header" class="text-sm font-semibold text-ink">{SECTION_WORDS[chosen()]}</Text>
            </Toolbar>
            <SectionBody section={chosen()} />
          </View>
        );
      }}
    </Sheet>
  );
}
