// The button that asks a bot about a project (boards ProjectTasks, ProjectAsk, ProjectTasksEmpty, ProjectNoBot):
// "Ask {bot}" with one bot, "Ask a bot" with a chevron and a menu of the bots with several, and "New bot" with
// none. In the title row it is a raised pill; in the empty page it is the page's one primary button.
import { signal, Text, token, View } from "nsh";
import { Button as BaseButton, Menu, MenuItem } from "nsh/base";
import { MENU_ITEM } from "../src/logic/menurow";
import { WORDS } from "../src/logic/words";
import type { JSX } from "nsh/types";
import { MENU_ITEM_CLASS } from "./choiceitem";
import { FILL, popupMotion } from "./motion";
import { shadow } from "./raised";
import { Icon } from "./ui";

/** A bot as the button needs it: its name, and the chat a press opens. */
export interface AskedBot {
  readonly id: string;
  readonly name: string;
  readonly chat: string;
}

export function AskButton(props: {
  readonly bots: readonly AskedBot[];
  readonly onAsk: (bot: AskedBot) => void;
  readonly onNewBot: () => void;
  /** The empty page's button: solid `pri`. */
  readonly primary?: boolean;
}) {
  const open = signal(false);
  const primary = props.primary === true;
  const ink = () => token(primary ? "onpri" : "ink");
  const [only, ...more] = props.bots;
  const several = only !== undefined && more.length > 0;
  const label = only === undefined ? WORDS.newBot : several ? WORDS.askABot : WORDS.askBot(only.name);

  const look = () => ({ boxShadow: shadow(primary ? "pri" : "lift") });
  const box = (): string =>
    `h-(--size-control) shrink-0 flex-row items-center justify-center gap-[calc(var(--u)*6)] rounded-full focus-visible:ring-2 focus-visible:ring-now ${several ? "pl-[calc(var(--u)*12)] pr-[calc(var(--u)*10)]" : "px-[calc(var(--u)*12)]"} ${primary ? "bg-pri" : open() ? "bg-fill" : "bg-lift"}`;
  const inside = (): JSX.Element => (
    <>
      <Icon name={only === undefined ? "plus" : "bot"} color={ink()} size={15} />
      <Text class={`text-(length:--fs-ui-13) font-medium ${primary ? "text-onpri" : "text-ink"}`}>{label}</Text>
      {several ? <Icon name="down" color={ink()} size={12} /> : null}
    </>
  );

  if (!several) {
    return (
      <BaseButton
        testID={only === undefined ? "ask-new-bot" : "ask-bot"}
        onPress={() => (only === undefined ? props.onNewBot() : props.onAsk(only))}
        style={[FILL, look()]}
        class={box()}
      >
        {inside()}
      </BaseButton>
    );
  }
  return (
    <Menu
      placement="bottom"
      align="end"
      offset={4}
      open={open()}
      onOpenChange={(event) => open.set(event.open)}
      popupClass="w-[200px] rounded-(--radius-16) bg-menu p-[calc(var(--u)*6)]"
      popupStyle={popupMotion("bottom", "end").popupStyle}
      popupStartingStyle={popupMotion("bottom", "end").popupStartingStyle}
      popupEndingStyle={popupMotion("bottom", "end").popupEndingStyle}
      trigger={
        <BaseButton testID="ask-bot" expanded={open()} style={[FILL, look()]} class={box()}>
          {inside()}
        </BaseButton>
      }
    >
      {props.bots.map((bot) => (
        <MenuItem testID={`ask:${bot.id}`} onSelect={() => props.onAsk(bot)} style={FILL} class={`w-full ${MENU_ITEM_CLASS} ${MENU_ITEM}`}>
          <View class="flex-row items-center gap-[calc(var(--u)*8)]">
            <Icon name="bot" color={token("mid")} size={15} />
            <Text class="min-w-0 flex-1 text-(length:--fs-ui-13) leading-[18px] text-ink line-clamp-1">{bot.name}</Text>
          </View>
        </MenuItem>
      ))}
    </Menu>
  );
}
