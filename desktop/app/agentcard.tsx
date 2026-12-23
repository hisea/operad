// The card of the agents (the Setup boards and SettingsAgents): a row for each
// agent with its mark, its name, what the server says of it and, where one is
// needed, the Log in button or a command to copy. The first run's page and
// Settings > Agents both use it. What each row holds is ../src/logic/setup.
import { announce, Clipboard, computed, Image, signal, Text, token, View } from "nsh";
import type { JSX } from "nsh/types";
import { Button as BaseButton } from "nsh/base";
import { agentMarkSource } from "../src/logic/agentmarks";
import { shownCommand, type AgentRow } from "../src/logic/setup";
import { WORDS } from "../src/logic/words";
import { readClock } from "./changes";
import { FILL } from "./motion";
import { isNarrow } from "./pages";
import { pulseOpacity } from "./pulse";
import { shadow } from "./raised";
import { codeStyle } from "./typeface";
import { Button, Icon } from "./ui";

/** How long the check stands in place of the copy mark. */
const COPIED_MS = 1000;

/** A command in its well, with the button that copies it. */
export function CommandLine(props: { readonly command: string; readonly testID: string }) {
  const copied = signal(false);
  const copy = (): void => {
    void Clipboard.writeText(props.command).then(
      () => {
        copied.set(true);
        announce(WORDS.copied);
        readClock.setTimeout(() => copied.set(false), COPIED_MS);
      },
      () => undefined,
    );
  };
  return (
    <View class="max-w-full flex-row items-center gap-[calc(var(--u)*4)] self-start rounded-(--radius-8) bg-well py-[calc(var(--u)*2)] pr-[calc(var(--u)*2)] pl-[calc(var(--u)*10)]">
      <Text testID={`${props.testID}:text`} style={codeStyle()} class="min-w-0 shrink font-mono text-(length:--fs-code-12) text-ink line-clamp-1">
        {props.command}
      </Text>
      <BaseButton
        testID={`${props.testID}:copy`}
        accessibilityLabel={`${WORDS.copy} ${props.command}`}
        onPress={copy}
        style={FILL}
        class="size-6 shrink-0 items-center justify-center rounded-full hover:bg-hov focus-visible:ring-2 focus-visible:ring-now"
      >
        {() => <Icon name={copied() ? "check" : "copy"} color={copied() ? token("ok") : token("weak")} />}
      </BaseButton>
    </View>
  );
}

function AgentBadge(props: { readonly row: AgentRow }) {
  return (
    <View accessibilityElementsHidden class="size-8 shrink-0 items-center justify-center rounded-full bg-fill">
      {() => {
        const source = agentMarkSource(props.row.agent, token("ink"));
        return source === undefined ? (
          <Text class="text-(length:--fs-ui-13) font-semibold text-ink">{props.row.title.slice(0, 1).toUpperCase()}</Text>
        ) : (
          <Image testID={`agent-mark:${props.row.agent}`} src={source} class="size-4" />
        );
      }}
    </View>
  );
}

/** The dot and the word of a state; a state that cannot be told has neither. */
function StateLabel(props: { readonly row: AgentRow }) {
  const state = props.row.state;
  if (state === "unknown") return null;
  const pulse = pulseOpacity(() => state === "checking");
  const dot =
    state === "logged-in" ? "bg-ok" : state === "needs-login" ? "bg-warn" : state === "checking" ? "bg-step" : "border-[1.5px] border-weak";
  const word = (): string =>
    state === "logged-in" ? WORDS.loggedIn : state === "needs-login" ? WORDS.tailnetNeedsLogin : state === "checking" ? WORDS.checkingAgent : WORDS.agentNotInstalled;
  const text = state === "needs-login" ? "font-medium text-ink" : state === "logged-in" ? "text-mid" : "text-weak";
  return (
    <View class="flex-row items-center gap-[calc(var(--u)*8)]">
      <View accessibilityElementsHidden style={state === "checking" ? { opacity: pulse } : undefined} class={`size-2 shrink-0 rounded-full ${dot}`} />
      <Text testID={`agent:${props.row.agent}:state`} class={`text-(length:--fs-ui-13) ${text}`}>
        {word()}
      </Text>
    </View>
  );
}

/** Under the name: that pi comes with operad and the command Log in runs, or a command to copy and run. */
function Under(props: { readonly row: AgentRow }) {
  const row = props.row;
  const line = row.comesWithOperad || row.logIn !== undefined;
  return (
    <>
      {line ? (
        <View class="mt-[calc(var(--u)*2)] flex-row flex-wrap items-baseline gap-x-[calc(var(--u)*8)]">
          {row.comesWithOperad ? <Text class="text-(length:--fs-ui-13) leading-[18px] text-weak">{WORDS.comesWithOperad}</Text> : null}
          {row.logIn === undefined ? null : (
            <Text testID={`agent:${row.agent}:login-command`} style={codeStyle()} class="min-w-0 shrink font-mono text-(length:--fs-code-12) leading-[18px] text-weak">
              {shownCommand(row.logIn)}
            </Text>
          )}
        </View>
      ) : null}
      {row.run === undefined ? null : (
        <View class="mt-[calc(var(--u)*6)]">
          <CommandLine command={row.run} testID={`agent:${row.agent}:run`} />
          <Text class="mt-[calc(var(--u)*4)] text-(length:--fs-ui-13) leading-[18px] text-weak">{WORDS.runInTerminal}</Text>
        </View>
      )}
    </>
  );
}

function Row(props: { readonly row: AgentRow; readonly onLogIn: (command: string) => void }) {
  const row = props.row;
  const single = !row.comesWithOperad && row.logIn === undefined && row.run === undefined;
  const command = row.logIn;
  return (
    <View testID={`agent:${row.agent}`} class={`py-[calc(var(--u)*12)] ${isNarrow() ? "" : "flex-row items-start gap-[calc(var(--u)*12)]"}`}>
      <View class={`min-w-0 flex-row items-start gap-[calc(var(--u)*12)] ${isNarrow() ? "" : "flex-1"}`}>
        <AgentBadge row={row} />
        <View class={`min-w-0 flex-1 ${single ? "pt-[calc(var(--u)*6)]" : ""}`}>
          <Text class="text-(length:--fs-ui-14) leading-5 font-medium text-ink">{row.title}</Text>
          <Under row={row} />
        </View>
      </View>
      <View
        class={`shrink-0 flex-row items-center gap-[calc(var(--u)*12)] ${isNarrow() ? "mt-[calc(var(--u)*8)] ml-[calc(var(--u)*44)]" : "min-h-8"}`}
      >
        <StateLabel row={row} />
        {command === undefined ? null : (
          <Button
            label={WORDS.tailnetLogIn}
            accessibilityLabel={`${WORDS.tailnetLogIn} ${row.title}`}
            testID={`agent:${row.agent}:log-in`}
            onPress={() => props.onLogIn(command)}
          />
        )}
      </View>
    </View>
  );
}

/**
 * The card itself. A row is made again only when what it holds changes, so the focus stays on a button of another row
 * while an agent's state moves.
 */
export function AgentCard(props: { readonly rows: () => readonly AgentRow[]; readonly onLogIn: (command: string) => void }): JSX.Element {
  const names = computed(() => JSON.stringify(props.rows().map((row) => row.agent)));
  return (
    <View testID="agent-card" style={{ boxShadow: shadow("card") }} class="rounded-(--radius-16) bg-lift px-[calc(var(--u)*16)]">
      {() =>
        (JSON.parse(names()) as readonly string[]).map((agent, at) => {
          const held = computed(() => JSON.stringify(props.rows().find((row) => row.agent === agent)));
          return (
            <View class={at === 0 ? "" : "border-t border-ink/9"}>
              {() => {
                const text: string | undefined = held();
                return text === undefined ? null : <Row row={JSON.parse(text) as AgentRow} onLogIn={props.onLogIn} />;
              }}
            </View>
          );
        })
      }
    </View>
  );
}
