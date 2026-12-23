// The first run's page (the Setup boards): where the empty inbox would stand,
// the card of the agents, a line for a missing git and the row for the first
// bot. When it shows is ../src/logic/setup.
import { Scroll, Text, token, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { AgentRow } from "../src/logic/setup";
import { anyUsable } from "../src/logic/setup";
import { WORDS } from "../src/logic/words";
import { AgentCard, CommandLine } from "./agentcard";
import { FILL } from "./motion";
import { isNarrow } from "./pages";
import { shadow } from "./raised";
import { readStyle } from "./typeface";
import { Button, Icon, Sheet } from "./ui";

function Heading(props: { readonly text: string; readonly later?: boolean }) {
  return (
    <Text
      role="header"
      class={`px-[calc(var(--u)*4)] pb-[calc(var(--u)*8)] text-(length:--fs-ui-14) leading-[18px] font-semibold text-ink ${props.later === true ? "pt-[calc(var(--u)*24)]" : ""}`}
    >
      {props.text}
    </Text>
  );
}

/** git is not there: the command that installs it, when the server has one for this system. */
function GitLine(props: { readonly command: string | undefined }) {
  return (
    <View testID="setup-git" role="status" class="mt-[calc(var(--u)*12)] flex-row gap-[calc(var(--u)*12)] rounded-(--radius-16) bg-tint px-[calc(var(--u)*16)] py-[calc(var(--u)*12)]">
      <View accessibilityElementsHidden class="h-5 flex-row items-center">
        <Icon name="state-pending" color={token("warn")} mark={token("tint")} />
      </View>
      <View class="min-w-0 flex-1">
        <Text class="text-(length:--fs-ui-14) leading-5 font-medium text-ink">{WORDS.notInstalled("git")}</Text>
        {props.command === undefined ? null : (
          <View class="mt-[calc(var(--u)*6)]">
            <CommandLine command={props.command} testID="setup-git:run" />
            <Text class="mt-[calc(var(--u)*4)] text-(length:--fs-ui-13) leading-[18px] text-mid">{WORDS.macosTools}</Text>
          </View>
        )}
      </View>
    </View>
  );
}

/** The row of the first bot: the button cannot be pressed while no agent is logged in, and the line says why. */
function BotCard(props: { readonly usable: () => boolean; readonly onNewBot: () => void }) {
  return (
    <View style={{ boxShadow: shadow("card") }} class="rounded-(--radius-16) bg-lift px-[calc(var(--u)*16)]">
      <View class="min-h-[60px] flex-row items-center gap-[calc(var(--u)*12)] py-[calc(var(--u)*8)]">
        <View class="min-w-0 flex-1">
          <Text class="text-(length:--fs-ui-14) leading-5 font-medium text-ink">{WORDS.newBot}</Text>
          {() => (
            <Text testID="setup-bot-line" class={`text-(length:--fs-ui-13) leading-[18px] ${props.usable() ? "text-weak" : "text-mid"}`}>
              {props.usable() ? WORDS.botIsAChat : WORDS.logInFirst}
            </Text>
          )}
        </View>
        {() =>
          props.usable() ? (
            <Button label={WORDS.newBot} kind="pri" testID="setup-new-bot" onPress={props.onNewBot} />
          ) : (
            <BaseButton
              testID="setup-new-bot"
              disabled
              onPress={props.onNewBot}
              style={[FILL, { boxShadow: shadow("lift") }]}
              class="h-(--size-control) shrink-0 items-center justify-center rounded-full bg-lift px-[calc(var(--u)*12)]"
            >
              <Text class="text-(length:--fs-ui-13) font-medium text-weak">{WORDS.newBot}</Text>
            </BaseButton>
          )
        }
      </View>
      <View class="min-h-11 flex-row items-center border-t border-ink/9 py-[calc(var(--u)*4)]">
        <Text class="min-w-0 flex-1 text-(length:--fs-ui-13) leading-[18px] text-weak">{WORDS.askForProject}</Text>
      </View>
    </View>
  );
}

export function SetupPage(props: {
  readonly rows: () => readonly AgentRow[];
  readonly git: () => { readonly command?: string } | undefined;
  readonly onLogIn: (command: string) => void;
  readonly onSkip: () => void;
  readonly onNewBot: () => void;
}) {
  return (
    <Sheet>
      <Scroll
        testID="setup"
        class="min-h-0 flex-1"
        contentClass={`w-full pb-[calc(var(--u)*32)] ${isNarrow() ? "px-[calc(var(--u)*20)] pt-[calc(var(--u)*24)]" : "px-[calc(var(--u)*32)] pt-[calc(var(--u)*40)]"}`}
      >
        <View testID="setup-column" class="w-full max-w-[640px] self-center">
          <View class="flex-row items-center gap-[calc(var(--u)*12)]">
            <Text role="header" style={readStyle()} class="min-w-0 flex-1 text-(length:--size-title) font-semibold text-ink">
              {WORDS.getStarted}
            </Text>
            <Button label={WORDS.skip} kind="gho" testID="setup-skip" onPress={props.onSkip} />
          </View>
          <Text class="mt-[calc(var(--u)*8)] text-(length:--fs-ui-14) leading-5 text-mid">{WORDS.ownLogin}</Text>
          <View class="mt-[calc(var(--u)*24)]">
            <Heading text={WORDS.agents} />
            <AgentCard rows={props.rows} onLogIn={props.onLogIn} />
            {() => {
              const git = props.git();
              return git === undefined ? null : <GitLine command={git.command} />;
            }}
            <Heading text={WORDS.newBot} later />
            <BotCard usable={() => anyUsable(props.rows())} onNewBot={props.onNewBot} />
          </View>
        </View>
      </Scroll>
    </Sheet>
  );
}
