// The menu on the model's name and the list of commands of a bot's message field (board Composer, states 4 and 5).
import { Text, token, View, type Signal } from "nsh";
import { popupMotion } from "./motion";
import { FILL } from "./motion";
import { Button as BaseButton, Menu, MenuItem, Submenu } from "nsh/base";
import type { ChatSettings, Context } from "../src/api/operad-api";
import { choicesOf, hasList, reasonFor, valueText, type Command, type MenuList } from "../src/logic/botmenu";
import { contextColumns, contextRing } from "../src/logic/context";
import { shortModel } from "../src/logic/steps";
import { WORDS } from "../src/logic/words";
import { shadow } from "./raised";
import { codeStyle } from "./typeface";
import { Icon } from "./ui";

const LISTS: readonly MenuList[] = ["model", "effort", "access"];

function listName(list: MenuList): string {
  return list === "model" ? WORDS.model : list === "effort" ? WORDS.effort : WORDS.access;
}

/**
 * The model's name with a chevron, and the menu it opens: model, effort and access, each a list to its side, and the
 * context used under them. What is chosen holds for this chat only; Default is the bot's own.
 */
export function ModelMenu(props: {
  readonly settings: ChatSettings;
  readonly agent: string | undefined;
  readonly model: string | undefined;
  readonly context: Context | undefined;
  /** Which list a command asked to open, and whether the menu is open at all. */
  readonly open: Signal<MenuList | "menu" | undefined>;
  readonly onChoose: (list: MenuList, value: string | null) => void;
}) {
  const { settings, open } = props;
  const name = (): string => shortModel(settings.model.value ?? props.model) || WORDS.model;
  return (
    <Menu
      placement="top"
      align="start"
      offset={8}
      open={open() !== undefined}
      onOpenChange={({ open: now }) => open.set(now ? (open() ?? "menu") : undefined)}
      popupClass="max-h-[calc(var(--u)*320)] w-[248px] rounded-(--radius-16) bg-menu p-[calc(var(--u)*6)]"
      popupStyle={popupMotion("top", "start").popupStyle}
      popupStartingStyle={popupMotion("top", "start").popupStartingStyle}
      popupEndingStyle={popupMotion("top", "start").popupEndingStyle}
      trigger={
        <BaseButton
          testID="model-menu"
          accessibilityLabel={WORDS.joined([WORDS.model, name()])}
          style={FILL} class={`h-7 flex-row items-center gap-[calc(var(--u)*6)] rounded-full pr-[calc(var(--u)*8)] pl-[calc(var(--u)*10)] hover:bg-fill focus-visible:ring-2 focus-visible:ring-now ${open() === undefined ? "" : "bg-fill"}`}
        >
          <Text testID="model-name" class="text-(length:--fs-ui-13) font-medium text-mid">
            {name()}
          </Text>
          <Icon name="down" color={token("mid")} size={12} />
        </BaseButton>
      }
    >
      {LISTS.filter((list) => hasList(settings, list)).map((list) => (
        <Submenu
          open={open() === list}
          offset={4}
          onOpenChange={({ open: now }) => {
            if (now) open.set(list);
            else if (open() === list) open.set("menu");
          }}
          trigger={
            <MenuItem
              testID={`menu:${list}`}
              closeOnSelect={false}
              style={FILL} class="h-[34px] w-full flex-row items-center gap-[calc(var(--u)*12)] rounded-(--radius-10) pr-[calc(var(--u)*6)] pl-[calc(var(--u)*10)] hover:bg-fill focus:bg-fill"
            >
              <Text class="w-16 shrink-0 text-(length:--fs-ui-13) text-weak">{listName(list)}</Text>
              <Text testID={`menu-value:${list}`} class="min-w-0 flex-1 text-(length:--fs-ui-13) font-medium text-ink line-clamp-1">
                {valueText(settings, list, props.model)}
              </Text>
              <Icon name="right" color={token("weak")} size={14} />
            </MenuItem>
          }
        >
          {choicesOf(settings, list).map((choice) => (
            <MenuItem
              testID={`choice:${list}:${choice.value ?? "default"}`}
              checked={choice.chosen}
              role="menuitemradio"
              disabled={choice.dimmed}
              accessibilityDescription={reasonFor(settings, props.agent, choice) ?? null}
              onSelect={() => props.onChoose(list, choice.value)}
              style={FILL} class="h-[34px] w-full flex-row items-center gap-[calc(var(--u)*8)] rounded-(--radius-10) px-[calc(var(--u)*10)] hover:bg-fill focus:bg-fill disabled:opacity-45"
            >
              <Text class="min-w-0 flex-1 text-(length:--fs-ui-13) text-ink line-clamp-1">{choice.label}</Text>
              {choice.chosen ? <Icon name="check" color={token("mid")} size={14} /> : null}
            </MenuItem>
          ))}
        </Submenu>
      ))}
      {(() => {
        const ring = contextRing(props.context);
        if (ring === undefined) return null;
        const columns = contextColumns(ring);
        return (
          <View testID="menu-context" accessibilityLabel={ring.label} class="mt-[calc(var(--u)*4)] flex-row items-center gap-[calc(var(--u)*12)] border-t border-edge px-[calc(var(--u)*10)] pt-[calc(var(--u)*9)] pb-[calc(var(--u)*5)]">
            <Text testID="menu-context-name" class="min-w-0 flex-1 text-xs text-weak">
              {columns.name}
            </Text>
            <Text testID="menu-context-value" class="text-xs text-weak tabular-nums">
              {columns.value}
            </Text>
          </View>
        );
      })()}
    </Menu>
  );
}

/** The commands "/" at the start of the line lists, the chosen one marked; arrows, Return and Esc are the field's. */
export function CommandList(props: { readonly commands: () => readonly Command[]; readonly selected: () => number; readonly onChoose: (index: number) => void }) {
  return (
    <>
      {() => {
        const commands = props.commands();
        if (commands.length === 0) return null;
        return (
          <View
            testID="commands"
            role="listbox"
            accessibilityLabel={WORDS.commands}
            style={{ boxShadow: shadow("pop") }}
            class="absolute bottom-full left-0 z-10 mb-2 w-[360px] rounded-(--radius-16) bg-menu p-[calc(var(--u)*6)]"
          >
            {commands.map((command, index) => (
              <BaseButton
                testID={`command:${command.name}`}
                role="option"
                accessibilityState={{ selected: props.selected() === index }}
                onPress={() => props.onChoose(index)}
                class={`h-[34px] flex-row items-center gap-[calc(var(--u)*12)] rounded-(--radius-10) px-[calc(var(--u)*10)] ${props.selected() === index ? "bg-fill" : ""}`}
              >
                <Text style={codeStyle()} class="w-[76px] shrink-0 font-mono text-(length:--fs-code-13) text-ink">{command.name}</Text>
                <Text class="min-w-0 flex-1 text-(length:--fs-ui-13) text-weak line-clamp-1">{command.line}</Text>
              </BaseButton>
            ))}
            <View class="mt-[calc(var(--u)*4)] flex-row gap-[calc(var(--u)*14)] border-t border-edge px-[calc(var(--u)*10)] pt-2 pb-1">
              <Text class="text-xs text-weak">{`↑↓ ${WORDS.select}`}</Text>
              <Text class="text-xs text-weak">{`↵ ${WORDS.confirm}`}</Text>
              <Text class="text-xs text-weak">{`Esc ${WORDS.close}`}</Text>
            </View>
          </View>
        );
      }}
    </>
  );
}
