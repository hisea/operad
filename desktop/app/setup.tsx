// The first run's page (the Setup boards): where the empty inbox would stand,
// the card of the agents, a line for a missing git and the card of the first
// bot (boards SetupBot: its name, its agent and Create). When the page shows and
// which card it has is ../src/logic/setup.
import { computed, Scroll, signal, Text, token, untracked, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { ViewRef } from "nsh/types";
import type { AgentRow } from "../src/logic/setup";
import { botCardKind, readyAgent } from "../src/logic/setup";
import { canCreate, type FormField } from "../src/logic/botform";
import { WORDS } from "../src/logic/words";
import { AgentCard, CommandLine } from "./agentcard";
import { Choice, Field, reader, Refusal } from "./botform";
import type { FirstBot } from "./firstbot";
import { FILL } from "./motion";
import { isNarrow } from "./pages";
import { shadow } from "./raised";
import { readStyle } from "./typeface";
import { Button, Icon, LoadFailed, Sheet } from "./ui";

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

const CARD = "rounded-(--radius-16) bg-lift px-[calc(var(--u)*16)]";
const LABEL = "text-(length:--fs-ui-13) leading-[18px] text-mid";

function AskLine() {
  return (
    <View class="min-h-11 flex-row items-center border-t border-ink/9 py-[calc(var(--u)*4)]">
      <Text class="min-w-0 flex-1 text-(length:--fs-ui-13) leading-[18px] text-weak">{WORDS.askForProject}</Text>
    </View>
  );
}

/** The first bot in one press: its name and agent filled in, and Create. It sends what the New bot page sends. */
function CreateCard(props: { readonly bot: FirstBot }) {
  const { form } = props.bot;
  const read = reader(props.bot.tick);
  const draft = read(() => form.draft);
  const problems = read(() => form.problems);
  const failed = read(() => form.loadFailed);
  const agents = read(() => form.options?.agents ?? []);
  const can = read(() => form.draft !== undefined && canCreate(form.draft) && !form.busy);
  const problem = (field: FormField) => (): string | undefined => problems().fields[field];
  const create = (): void => void form.create();
  // Each control is described by its refusal, as on the New bot page.
  const nameRefusal = signal<ViewRef | undefined>(undefined);
  const agentRefusal = signal<ViewRef | undefined>(undefined);
  return (
    <View testID="setup-bot" style={{ boxShadow: shadow("card") }} class={CARD}>
      <View class="pt-[calc(var(--u)*12)]">
        <Text class="text-(length:--fs-ui-14) leading-5 font-medium text-ink">{WORDS.newBot}</Text>
        <Text testID="setup-bot-line" class="text-(length:--fs-ui-13) leading-[18px] text-weak">
          {WORDS.botIsAChat}
        </Text>
      </View>
      {() => {
        const line = failed();
        return line === undefined ? null : <LoadFailed text={line} onRetry={() => void form.load()} />;
      }}
      <View testID="setup-problem" class={`pt-[calc(var(--u)*8)] ${problems().form === undefined ? "hidden" : ""}`}>
        <Text role="alert" class="text-(length:--fs-ui-13) leading-[18px] text-err">
          {() => problems().form ?? ""}
        </Text>
      </View>
      <View class="flex-row flex-wrap items-end gap-[calc(var(--u)*12)] pt-[calc(var(--u)*12)] pb-[calc(var(--u)*16)]">
        <View class="w-[calc(var(--u)*220)] gap-[calc(var(--u)*6)]">
          <Text class={LABEL}>{WORDS.tailnetName}</Text>
          <Field
            testID="setup-name"
            label={WORDS.tailnetName}
            width="w-[calc(var(--u)*220)]"
            boxed
            value={() => draft()?.name ?? ""}
            bad={() => problem("name")() !== undefined}
            onType={(text) => form.type("name", text)}
            onSubmit={create}
            describedBy={() => nameRefusal()}
          />
          <Refusal field="name" text={problem("name")} onRef={(el) => nameRefusal.set(el)} />
        </View>
        <View class="w-[calc(var(--u)*180)] gap-[calc(var(--u)*6)]">
          <Text class={LABEL}>{WORDS.agent}</Text>
          <Choice
            testID="setup-agent"
            marked
            boxed
            label={WORDS.agent}
            items={() => agents().map((agent) => ({ value: agent.name, title: agent.name }))}
            value={() => draft()?.agent ?? ""}
            onChoose={(name) => form.chooseAgent(name)}
            describedBy={() => agentRefusal()}
          />
          <Refusal field="agent" text={problem("agent")} onRef={(el) => agentRefusal.set(el)} />
        </View>
        <View class="min-w-0 flex-1 items-end">
          {() =>
            can() ? (
              <Button label={WORDS.create} testID="setup-create" kind="pri" tall onPress={create} />
            ) : (
              <Button label={WORDS.create} testID="setup-create" kind="well" tall disabled onPress={create} />
            )
          }
        </View>
      </View>
      <AskLine />
    </View>
  );
}

/** The row of the first bot while no agent is logged in: the button cannot be pressed while no agent is logged in, and the line says why. */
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
      <AskLine />
    </View>
  );
}

export function SetupPage(props: {
  readonly rows: () => readonly AgentRow[];
  readonly git: () => { readonly command?: string } | undefined;
  readonly onLogIn: (command: string) => void;
  readonly onSkip: () => void;
  readonly onNewBot: () => void;
  /** The form of the first bot, on the agent given. */
  readonly firstBot: (agent: string) => FirstBot;
}) {
  const card = computed(() => botCardKind(props.rows()));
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
            {() => {
              const kind = card();
              return untracked(() => {
                const agent = readyAgent(props.rows());
                if (kind === "create" && agent !== undefined) return <CreateCard bot={props.firstBot(agent)} />;
                return <BotCard usable={() => kind === "new-bot"} onNewBot={props.onNewBot} />;
              });
            }}
          </View>
        </View>
      </Scroll>
    </Sheet>
  );
}
