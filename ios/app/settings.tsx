// Settings (board Settings): the server in use, the language choice, the theme as four swatches, the app's icon as four
// pictures in the same row, and leaving the server. A group is a
// `well` of radius 20 with a hairline between rows that starts at the row's text. The tailnet node's group (the
// switch, its state, the login link while Tailscale waits for one, Log out and a caption) goes between the theme and
// Unpair. The theme is kept on the phone and drawn at once.
import { computed, Image, Text, token, View, Scroll, network } from "nsh";
import { Button as BaseButton, Switch } from "nsh/base";
import type { JSX, ScrollRef } from "nsh/types";
import { APP_ICONS, appIconName } from "../../desktop/src/logic/appicon";
import { LANGUAGE_CHOICES, type LanguageChoice } from "../../desktop/src/logic/language";
import { iconSource } from "../../desktop/src/logic/icons";
import type { Section } from "../../desktop/src/logic/settingspage";
import { type BuiltInId } from "../../desktop/src/logic/theme";
import { WORDS } from "../../desktop/src/logic/words";
import { APP_ICON_PICTURES, appIcon, appIconRefused, chooseAppIcon, readAppIcon } from "./appicon";
import type { Connection } from "./connection";
import { chooseLanguage, languageChoice } from "./language";
import { leaveLogin, nodeEnabled, nodeLoggedIn, nodeMessage, nodeState, openLoginLink, tailnetManager } from "./node";
import { chosenScale, keepScale, stepScale } from "./textscale";
import { keepTheme, chosenTheme, themeSwatches } from "./theme";
import { GroupHeading, PageHeader, type PageBack } from "./ui";
import { VersionsButton } from "./versions";

/** The address the way a person says it: without its scheme or a closing slash. */
export function shownAddress(address: string): string {
  return address.replace(/^[a-z]+:\/\//i, "").replace(/\/+$/, "");
}

/** A group of rows on `well`, radius 20. */
export function Block(props: { readonly children: JSX.Element; readonly testID?: string }) {
  return (
    <View testID={props.testID} class="rounded-(--radius-20) bg-well p-1">
      {props.children}
    </View>
  );
}

function Hairline() {
  return <View testID="hairline" class="mx-4 h-px bg-ink/9" />;
}

function InfoRow(props: { readonly testID: string; readonly label: JSX.Element; readonly value?: () => string }) {
  return (
    <View testID={props.testID} class="min-h-[52px] flex-row items-center gap-3 px-4">
      <View class="flex-1">{props.label}</View>
      {props.value === undefined ? null : (
        <Text testID={`${props.testID}-value`} class="max-w-[200px] text-base text-weak line-clamp-1">
          {props.value()}
        </Text>
      )}
    </View>
  );
}

// The classes of a swatch name: centred across the swatch, also when it breaks into two lines at a large text size.
export function swatchNameClass(chosen: boolean): string {
  return `w-full text-center text-sm ${chosen ? "font-semibold text-ink" : "text-mid"}`;
}

/** The four themes as swatches: the theme's own sheet with its ink and accent bars, its name under it; the chosen one has a ring of `now`. */
function Swatches() {
  return (
    <View testID="themes" role="radiogroup" class="flex-row gap-[10px]">
      {() =>
        themeSwatches().map((swatch) => {
          const on = (): boolean => chosenTheme() === swatch.id;
          return (
            <BaseButton
              testID={`theme:${swatch.id}`}
              role="radio"
              accessibilityLabel={swatch.name}
              accessibilityState={{ checked: on() }}
              onPress={() => void keepTheme(swatch.id as BuiltInId)}
              class="min-h-11 flex-1 items-center gap-2 focus-visible:ring-2 focus-visible:ring-now"
            >
              <View
                testID={`swatch:${swatch.id}`}
                class="h-14 w-full flex-row items-end gap-1 rounded-(--radius-8) p-2"
                style={{ backgroundColor: swatch.sheet, boxShadow: on() ? `inset 0 0 0 2px ${token("now")}` : `inset 0 0 0 1px ${token("edge")}` }}
              >
                <View class="h-1 w-[18px] rounded-(--radius-2)" style={{ backgroundColor: swatch.ink }} />
                <View class="h-1 w-[18px] rounded-(--radius-2)" style={{ backgroundColor: swatch.step }} />
              </View>
              <Text testID={`swatch-name:${swatch.id}`} class={swatchNameClass(on())}>{swatch.name}</Text>
            </BaseButton>
          );
        })
      }
    </View>
  );
}

/** A language's name is written in itself, in both languages, as on the desktop. */
function languageName(choice: LanguageChoice): string {
  if (choice === "system") return WORDS.followSystem;
  return choice === "en" ? WORDS.english : WORDS.simplifiedChinese;
}

/** The Language section: the desktop's three choices, in its order, as rows of one well; the chosen one has a check of `now`. */
function LanguageSection() {
  return (
    <View testID="section:language">
      <GroupHeading text={WORDS.language} testID="heading:language" below="mb-2" />
      <Block testID="well:language">
        <View role="radiogroup" accessibilityLabel={WORDS.language} testID="language-rows">
          {() =>
            LANGUAGE_CHOICES.map((choice, at) => {
              const on = (): boolean => languageChoice() === choice;
              return (
                <View>
                  {at === 0 ? null : <Hairline />}
                  <BaseButton
                    testID={`language:${choice}`}
                    role="radio"
                    accessibilityState={{ checked: on() }}
                    accessibilityLabel={languageName(choice)}
                    onPress={() => void chooseLanguage(choice)}
                    class="min-h-[52px] w-full flex-row items-center gap-3 px-4 focus-visible:ring-2 focus-visible:ring-now"
                  >
                    <Text class="flex-1 text-base text-ink">{languageName(choice)}</Text>
                    {() => (on() ? <Image testID={`language-check:${choice}`} src={iconSource("check", token("now"))} class="size-5" /> : null)}
                  </BaseButton>
                </View>
              );
            })
          }
        </View>
      </Block>
    </View>
  );
}

/** The four looks of the app's icon, in the themes' order and names; the chosen one has a ring of `now`. */
function AppIconSection() {
  void readAppIcon();
  return (
    <View testID="section:appIcon">
      <GroupHeading text={WORDS.appIcon} testID="heading:appIcon" below="mb-2" />
      <View testID="app-icons" role="radiogroup" accessibilityLabel={WORDS.appIcon} class="flex-row gap-[10px]">
        {APP_ICONS.map((look) => {
          const on = (): boolean => appIcon() === look;
          return (
            <BaseButton
              testID={`app-icon:${look}`}
              role="radio"
              accessibilityLabel={appIconName(look)}
              accessibilityState={{ checked: on() }}
              onPress={() => void chooseAppIcon(look)}
              class="min-h-11 flex-1 items-center gap-2 focus-visible:ring-2 focus-visible:ring-now"
            >
              <View
                testID={`app-icon-ring:${look}`}
                class="rounded-(--radius-16) p-1"
                style={{ boxShadow: on() ? `inset 0 0 0 2px ${token("now")}` : `inset 0 0 0 1px ${token("edge")}` }}
              >
                <Image testID={`app-icon-picture:${look}`} src={APP_ICON_PICTURES[look]} class="size-14 rounded-(--radius-12)" />
              </View>
              <Text testID={`app-icon-name:${look}`} class={swatchNameClass(on())}>{appIconName(look)}</Text>
            </BaseButton>
          );
        })}
      </View>
      {() =>
        appIconRefused() ? (
          <Text testID="app-icon-refused" role="alert" class="mx-5 mt-2 text-sm leading-[18px] text-err">
            {WORDS.joined([WORDS.appIcon, WORDS.failed])}
          </Text>
        ) : null
      }
    </View>
  );
}

// The state of the node as a word: stopped, needs login or running.
function nodeWord(): string {
  const state = nodeState().state;
  return state === "running" ? WORDS.tailnetRunning : state === "needsLogin" ? WORDS.tailnetNeedsLogin : WORDS.tailnetStopped;
}

// The phone's own tailnet node (board Settings): the switch, the state with the tailnet's name, the login link (opened
// only when it is https), Log out, and what the switch does.
function NodeSection() {
  const loginUrl = (): string | undefined => {
    const state = nodeState();
    return state.state === "needsLogin" ? state.loginUrl : undefined;
  };
  return (
    <View testID="section:tailnet">
      <GroupHeading text={WORDS.tailnetNode} testID="heading:tailnet" below="mb-2" />
      <Block testID="well:tailnet">
        <View>
          <View testID="tailnet-control" class="min-h-[52px] flex-row items-center gap-3 px-4">
            <Text class="flex-1 text-base text-ink">{WORDS.tailnetNode}</Text>
            {() => (
              <Switch
                testID="tailnet-switch"
                accessibilityLabel={WORDS.tailnetNode}
                checked={nodeEnabled()}
                onChange={({ checked }) => void tailnetManager.setEnabled(checked)}
                class="items-center justify-center focus-visible:ring-2 focus-visible:ring-now"
                trackClass="h-[30px] w-[50px] justify-center rounded-full bg-faint p-[2px] checked:bg-ok"
                thumbClass="size-[26px] rounded-full bg-sheet checked:translate-x-5"
              />
            )}
          </View>
          <Hairline />
          <View testID="tailnet-state" class="min-h-[52px] flex-row items-center gap-3 px-4">
            <View class="flex-1 flex-row items-center gap-[10px]">
              {() => {
                const state = nodeState().state;
                return state === "running" ? (
                  <View testID="dot:node-running" class="size-[7px] rounded-full bg-ok" />
                ) : state === "needsLogin" ? (
                  <View testID="dot:node-login" class="size-[7px] rounded-full bg-warn" />
                ) : (
                  <View testID="dot:node-stopped" class="size-[7px] rounded-full border-[1.5px] border-weak" />
                );
              }}
              <Text testID="tailnet-state-word" class="flex-1 text-base text-ink">{() => nodeWord()}</Text>
            </View>
            {() => {
              const state = nodeState();
              const name = state.state === "running" ? state.tailnet : undefined;
              return name === undefined ? null : (
                <Text testID="tailnet-name" class="max-w-[200px] text-base text-weak line-clamp-1">
                  {name}
                </Text>
              );
            }}
          </View>
          {() => {
            const url = loginUrl();
            if (url === undefined) return null;
            return (
              <View>
                <Hairline />
                <BaseButton
                  testID="tailnet-login"
                  onPress={openLoginLink}
                  class="min-h-[52px] w-full flex-row items-center gap-3 px-4 focus-visible:ring-2 focus-visible:ring-now"
                >
                  <Text class="text-base text-ink">{WORDS.tailnetLogIn}</Text>
                  <Text testID="tailnet-url" class="min-w-0 flex-1 text-right font-mono text-sm text-weak line-clamp-1">
                    {url}
                  </Text>
                </BaseButton>
              </View>
            );
          }}
          {() => {
            const message = nodeMessage();
            return message === undefined ? null : (
              <View>
                <Hairline />
                <View class="min-h-[52px] justify-center px-4 py-2">
                  <Text testID="tailnet-message" role="alert" class="text-sm text-err">
                    {message}
                  </Text>
                </View>
              </View>
            );
          }}
          {() =>
            nodeState().state === "running" || nodeLoggedIn() ? (
              <View>
                <Hairline />
                <BaseButton testID="tailnet-logout" onPress={() => void leaveLogin()} class="min-h-[52px] w-full flex-row items-center px-4 focus-visible:ring-2 focus-visible:ring-now">
                  <Text class="text-base text-ink">{WORDS.tailnetLogOut}</Text>
                </BaseButton>
              </View>
            ) : null}
        </View>
      </Block>
      <Text testID="tailnet-caption" class="mx-5 mt-2 text-sm leading-[18px] text-weak">
        {WORDS.tailnetPhoneCaption}
      </Text>
    </View>
  );
}

/** A button 44 across with a letter "A": smaller or larger; dimmed and off at the end of the steps. */
function StepButton(props: { readonly testID: string; readonly label: string; readonly big: boolean; readonly direction: -1 | 1 }) {
  const end = (): boolean => stepScale(props.direction) === undefined;
  return (
    <BaseButton
      testID={props.testID}
      accessibilityLabel={props.label}
      disabled={end()}
      onPress={() => {
        const next = stepScale(props.direction);
        if (next !== undefined) void keepScale(next);
      }}
      class={`min-h-11 min-w-11 items-center justify-center rounded-(--radius-12) focus-visible:ring-2 focus-visible:ring-now ${end() ? "opacity-45" : ""}`}
    >
      <Text class={`${props.big ? "text-(length:--size-title)" : "text-sm"} font-medium text-ink`}>A</Text>
    </BaseButton>
  );
}

// The text size (the desktop's Fonts and its steps): a smaller A, the size now, a larger A; while a size is chosen a
// second row goes back to following the iPhone's own.
function TextSizeSection() {
  return (
    <View testID="section:fonts">
      <GroupHeading text={WORDS.fonts} testID="heading:fonts" below="mb-2" />
      <Block testID="well:fonts">
        <View>
          <View testID="text-size" class="min-h-[52px] flex-row items-center gap-3 px-4">
            <Text class="flex-1 text-base text-ink">{WORDS.size}</Text>
            {() => <StepButton testID="text-smaller" label={WORDS.smaller} big={false} direction={-1} />}
            <Text testID="text-size-value" class="min-w-[44px] text-center text-base tabular-nums text-mid">
              {() => {
                const scale = chosenScale();
                return scale === undefined ? WORDS.followSystem : `${scale}%`;
              }}
            </Text>
            {() => <StepButton testID="text-larger" label={WORDS.larger} big direction={1} />}
          </View>
          {() =>
            chosenScale() === undefined ? null : (
              <View>
                <Hairline />
                <BaseButton testID="text-system" onPress={() => void keepScale(undefined)} class="min-h-[52px] w-full flex-row items-center px-4 focus-visible:ring-2 focus-visible:ring-now">
                  <Text class="text-base text-ink">{WORDS.followSystem}</Text>
                </BaseButton>
              </View>
            )
          }
        </View>
      </Block>
    </View>
  );
}

export function SettingsPage(props: { readonly connection: Connection; readonly back?: PageBack; readonly section?: Section }) {
  const { connection } = props;
  const away = computed(() => connection.waiting() || connection.opening() || !connection.live() || !network().online);
  // Opened by a link to a section: the page is scrolled to it, once, when it first has its place.
  let scroll: ScrollRef | undefined;
  let landed = false;
  const place = (section: Section, children: JSX.Element): JSX.Element => (
    <View
      testID={`place:${section}`}
      onLayout={({ bounds }) => {
        if (section !== props.section || landed || scroll === undefined) return;
        landed = true;
        scroll.scrollTo({ y: bounds.origin.y, animated: false });
      }}
    >
      {children}
    </View>
  );
  return (
    <View testID="settings" class="min-h-0 flex-1 bg-sheet">
      <PageHeader title={WORDS.settings} back={props.back} />
      <Scroll testID="settings-scroll" ref={(el: ScrollRef) => (scroll = el)} class="flex-1" contentClass="gap-7 px-3 pb-6">
        <View>
          <GroupHeading text={WORDS.thisComputer} testID="heading:computer" below="mb-2" />
          <Block testID="well:computer">
            <InfoRow testID="address" label={<Text class="text-base text-ink">{WORDS.address}</Text>} value={() => shownAddress(connection.address() ?? "")} />
            <Hairline />
            <InfoRow
              testID="connection"
              label={
                <View class="flex-row items-center gap-[10px]">
                  {() => (away() ? <View testID="dot:away" class="size-[7px] rounded-full border-[1.5px] border-weak" /> : <View testID="dot:connected" class="size-[7px] rounded-full bg-ok" />)}
                  <Text class="text-base text-ink">{() => (away() ? WORDS.reconnecting : WORDS.connected)}</Text>
                </View>
              }
            />
          </Block>
        </View>
        {place("language", <LanguageSection />)}
        {place(
          "theme",
          <View>
            <GroupHeading text={WORDS.theme} testID="heading:theme" below="mb-2" />
            <Swatches />
          </View>,
        )}
        {place("appIcon", <AppIconSection />)}
        {place("fonts", <TextSizeSection />)}
        {place("tailnet", <NodeSection />)}
        <Block testID="well:unpair">
          <BaseButton
            testID="unpair"
            onPress={() => void connection.unpair()}
            class="min-h-[52px] w-full flex-row items-center px-4 focus-visible:ring-2 focus-visible:ring-now"
          >
            <Text class="text-base text-err">{WORDS.unpair}</Text>
          </BaseButton>
        </Block>
        <VersionsButton connection={connection} away={away} />
      </Scroll>
    </View>
  );
}
