// A project's page (boards PhoneProject, PhoneProjectDark): its tasks, listed as the Tasks page lists them, under
// its name, with the button at the top right that asks a bot about it. A project with no task has no filters: it says
// who opens tasks, and its button asks a bot, or with none opens the New bot page.
import { cleanup, computed, effect, safeAreaInsets, signal, Text, token, untracked, View } from "nsh";
import { Button as BaseButton, Sheet } from "nsh/base";
import { Image } from "nsh";
import type { Bot, TaskList } from "../../desktop/src/api/operad-api";
import { shadow } from "../../desktop/app/raised";
import { touchesTasks } from "../../desktop/src/logic/changes";
import { iconSource } from "../../desktop/src/logic/icons";
import { WORDS } from "../../desktop/src/logic/words";
import { putAbout } from "./askbot";
import { clock, type Connection } from "./connection";
import { Feed } from "./feed";
import type { Opened } from "./inbox";
import { TasksPage } from "./tasks";
import { NavBar, RoundButton } from "./ui";

export function ProjectPage(props: {
  readonly connection: Connection;
  readonly opened: Opened;
  readonly onBack: () => void;
  /** Opens a task or a bot's chat above this page, with the way back to it. */
  readonly onOpenAbove: (opened: Opened) => void;
  /** Whether no page is open over this one. */
  readonly active: () => boolean;
}) {
  const { connection, opened } = props;
  const project = opened.owner?.id ?? "";
  const name = (): string => (opened.owner === undefined ? opened.title : connection.ownerName(opened.owner));
  // Whether the project has a task in any state (a scheduled one is a task), which no one filter's list can say.
  const all = new Feed<TaskList>(
    () => (props.active() ? connection.client()?.listTasks({ project }) : undefined),
    () => connection.client(),
    (change) => touchesTasks(change, { project }),
    connection.changes,
    clock,
  );
  cleanup(() => all.dispose());
  effect(() => {
    if (props.active()) untracked(() => all.reload());
  });
  const noTask = computed((): boolean => all.value()?.tasks.length === 0);
  const bots = (): readonly Bot[] => connection.bots.value()?.bots ?? [];
  const choosing = signal(false);

  // The bot's own chat, as its page opens it: the text is in its field, and nothing is sent.
  const ask = (bot: Bot): void => {
    choosing.set(false);
    putAbout(bot.chat, untracked(name));
    props.onOpenAbove({ chat: bot.chat, title: WORDS.mainChat, owner: { type: "bot", id: bot.id }, from: untracked(name), main: true });
  };
  const press = (): void => {
    const [only, ...more] = untracked(bots);
    if (only === undefined) return;
    if (more.length === 0) ask(only);
    else choosing.set(true);
  };
  const makeBot = (): void => props.onOpenAbove({ chat: "", title: WORDS.newBot, botNew: true, from: untracked(name) });
  const label = (): string => {
    const [only, ...more] = bots();
    return only !== undefined && more.length === 0 ? WORDS.askBot(only.name) : WORDS.askABot;
  };

  return (
    <View testID="page:project" class="min-h-0 flex-1 bg-sheet">
      <NavBar
        back={opened.from ?? WORDS.inbox}
        onBack={props.onBack}
        right={
          <View>
            {() =>
              noTask() || bots().length === 0 ? null : <RoundButton testID="ask-bot" icon="bot" label={label()} color={token("ink")} box="bg-lift" style={{ boxShadow: shadow("lift") }} onPress={press} />
            }
          </View>
        }
      />
      <View class="shrink-0 px-5 pb-[10px]">
        <Text testID="page-title" role="header" class="text-(length:--size-title) leading-[34px] font-semibold tracking-[-0.018em] text-ink">
          {name()}
        </Text>
      </View>
      {() =>
        noTask() ? (
          <NoTask connection={connection} label={label()} onPress={press} onNewBot={makeBot} />
        ) : (
          <TasksPage connection={connection} active={props.active} scope={{ project }} from={untracked(name)} titled onOpen={props.onOpenAbove} />
        )
      }
      <AskSheet open={choosing} bots={bots} onAsk={ask} />
    </View>
  );
}

/** What a project with no task says, and its button: it asks a bot, or makes the first one. */
function NoTask(props: { readonly connection: Connection; readonly label: string; readonly onPress: () => void; readonly onNewBot: () => void }) {
  return (
    <View testID="no-task" class="min-h-0 flex-1 px-5 pt-[6px]">
      <Text class="text-[17px] leading-6 text-mid">{WORDS.noTaskYet}</Text>
      {() => {
        // Until the bots are read, neither line can be said.
        const bots = props.connection.bots.value()?.bots;
        if (bots === undefined) return null;
        return (
          <View>
            <Text class="mt-[4px] text-sm leading-5 text-weak">{bots.length === 0 ? WORDS.makeBotFirst : WORDS.askForFirstTask}</Text>
            <BaseButton
              testID={bots.length === 0 ? "new-bot" : "ask-first"}
              accessibilityLabel={bots.length === 0 ? WORDS.newBot : props.label}
              onPress={bots.length === 0 ? props.onNewBot : props.onPress}
              style={{ boxShadow: shadow("pri") }}
              class="mt-[20px] h-12 flex-row items-center justify-center gap-2 rounded-full bg-pri focus-visible:ring-2 focus-visible:ring-now"
            >
              <Image src={iconSource(bots.length === 0 ? "plus" : "bot", token("onpri"))} class="size-5" />
              <Text class="text-base font-semibold text-onpri">{bots.length === 0 ? WORDS.newBot : props.label}</Text>
            </BaseButton>
          </View>
        );
      }}
    </View>
  );
}

/** The sheet "Ask a bot": the bots, and a press on one asks it. */
function AskSheet(props: { readonly open: ReturnType<typeof signal<boolean>>; readonly bots: () => readonly Bot[]; readonly onAsk: (bot: Bot) => void }) {
  const insets = safeAreaInsets();
  return (
    <Sheet
      open={props.open()}
      onOpenChange={({ open }) => props.open.set(open)}
      accessibilityLabel={WORDS.askABot}
      backdropClass="bg-black/28"
      popupClass="w-full px-2"
    >
      <View style={{ paddingBottom: Math.max(insets().bottom - 4, 10) }}>
        <View testID="ask-sheet" style={{ boxShadow: shadow("pop") }} class="rounded-[20px] bg-menu p-[6px]">
          <Text role="header" class="px-[14px] pt-[10px] pb-[6px] text-sm font-semibold text-weak">
            {WORDS.askABot}
          </Text>
          {() =>
            props.bots().map((bot, at) => (
              <BaseButton
                testID={`ask:${bot.id}`}
                accessibilityLabel={bot.name}
                onPress={() => props.onAsk(bot)}
                class={`min-h-[52px] w-full flex-row items-center gap-3 rounded-[14px] px-[14px] focus-visible:ring-2 focus-visible:ring-now ${at === 0 ? "" : "border-t border-ink/9"}`}
              >
                <Image src={iconSource("bot", token("mid"))} class="size-5" />
                <Text class="min-w-0 flex-1 text-base text-ink line-clamp-1">{bot.name}</Text>
              </BaseButton>
            ))
          }
        </View>
      </View>
    </Sheet>
  );
}
