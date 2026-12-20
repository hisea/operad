// Settings (board Settings): the server in use, the theme as four swatches, and leaving the server. A group is a
// `well` of radius 20 with a hairline between rows that starts at the row's text. The tailnet node's group (the
// switch, its state, the login link while Tailscale waits for one, Log out and a caption) goes between the theme and
// Unpair. The theme is kept on the phone and drawn at once.
import { computed, Text, token, View, Scroll, network } from "nsh";
import { Button as BaseButton, Switch } from "nsh/base";
import type { JSX } from "nsh/types";
import { type BuiltInId } from "../../desktop/src/logic/theme";
import { WORDS } from "../../desktop/src/logic/words";
import type { Connection } from "./connection";
import { isHttps, nodeEnabled, nodeMessage, nodeState, openLoginLink, tailnetManager } from "./node";
import { keepTheme, chosenTheme, themeSwatches } from "./theme";
import { GroupHeading, PageHeader } from "./ui";

/** The address the way a person says it: without its scheme or a closing slash. */
export function shownAddress(address: string): string {
  return address.replace(/^[a-z]+:\/\//i, "").replace(/\/+$/, "");
}

function Block(props: { readonly children: JSX.Element }) {
  return <View class="rounded-(--radius-20) bg-well p-1">{props.children}</View>;
}

function Hairline() {
  return <View class="ml-4 h-px bg-ink/9" />;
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

/** The four themes as swatches: the theme's own sheet with its ink and accent bars, its name under it; the chosen one has a ring of `now`. */
function Swatches() {
  return (
    <View testID="themes" role="radiogroup" class="flex-row gap-[10px] px-1 pt-[6px]">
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
              <Text class={`text-sm ${on() ? "font-semibold text-ink" : "text-mid"}`}>{swatch.name}</Text>
            </BaseButton>
          );
        })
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
      <GroupHeading text={WORDS.tailnetNode} />
      <Block>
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
            <Text class="flex-1 text-base text-mid">{() => nodeWord()}</Text>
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
                  onPress={() => {
                    if (isHttps(url)) openLoginLink();
                  }}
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
          <Hairline />
          <BaseButton testID="tailnet-logout" onPress={() => void tailnetManager.logOut()} class="min-h-[52px] w-full flex-row items-center px-4 focus-visible:ring-2 focus-visible:ring-now">
            <Text class="text-base text-ink">{WORDS.tailnetLogOut}</Text>
          </BaseButton>
        </View>
      </Block>
      <Text testID="tailnet-caption" class="mx-4 mt-2 text-sm leading-[18px] text-weak">
        {WORDS.tailnetPhoneCaption}
      </Text>
    </View>
  );
}

export function SettingsPage(props: { readonly connection: Connection }) {
  const { connection } = props;
  const away = computed(() => connection.waiting() || !connection.live() || !network().online);
  return (
    <View testID="settings" class="min-h-0 flex-1 bg-sheet">
      <PageHeader title={WORDS.settings} />
      <Scroll class="flex-1" contentClass="gap-[22px] px-3 pb-6">
        <View>
          <GroupHeading text={WORDS.thisComputer} />
          <Block>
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
        <View>
          <GroupHeading text={WORDS.theme} />
          <Swatches />
        </View>
        <NodeSection />
        <Block>
          <BaseButton
            testID="unpair"
            onPress={() => void connection.unpair()}
            class="min-h-[52px] w-full flex-row items-center px-4 focus-visible:ring-2 focus-visible:ring-now"
          >
            <Text class="text-base text-err">{WORDS.unpair}</Text>
          </BaseButton>
        </Block>
      </Scroll>
    </View>
  );
}
