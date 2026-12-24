// The phone's own tailnet node, on Settings (board Settings) and on Pair: the switch, the state with the tailnet's
// name, the login link (opened only when it is https), Log out (Settings only), and what the switch does.
import { Text, View } from "nsh";
import { Button as BaseButton, Switch } from "nsh/base";
import { WORDS } from "../../desktop/src/logic/words";
import { leaveLogin, nodeEnabled, nodeLoggedIn, nodeMessage, nodeState, openLoginLink, tailnetManager } from "./node";
import { Block, GroupHeading, Hairline } from "./ui";

// The state of the node as a word: stopped, needs login or running.
function nodeWord(): string {
  const state = nodeState().state;
  return state === "running" ? WORDS.tailnetRunning : state === "needsLogin" ? WORDS.tailnetNeedsLogin : WORDS.tailnetStopped;
}

/** The node's group; `logOut` gives it the row that forgets the node's login. */
export function NodeSection(props: { readonly logOut?: boolean }) {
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
            props.logOut === true && (nodeState().state === "running" || nodeLoggedIn()) ? (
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
