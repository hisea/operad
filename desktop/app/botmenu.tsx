// The menu on the model's name and the list of commands of a bot's message field (board Composer, states 4 and 5).
import { computed, effect, keymap, linkedSignal, Scroll, Text, token, untracked, View, type Signal } from "nsh";
import { Button as BaseButton, Input, Menu, MenuItem, Submenu } from "nsh/base";
import type { JSX, ViewRef } from "nsh/types";
import { AgentIcon } from "./agentmark";
import { FILL, popupMotion, popupPresence } from "./motion";
import type { ChatSettings, Context } from "../src/api/operad-api";
import { choicesOf, hasList, modelGroups, modelRowsOf, moved, reasonFor, valueText, type Command, type MenuList, type ModelRow } from "../src/logic/botmenu";
import { markedRuns } from "../src/logic/fuzzy";
import { ITEM_WEAK, MENU_BUTTON, MENU_ITEM, menuRow, menuWeak } from "../src/logic/menurow";
import { contextColumns, contextRing } from "../src/logic/context";
import { modelEntriesOf, modelLabel, type ModelLabel } from "../src/logic/modelnames";
import { WORDS } from "../src/logic/words";
import { shadow } from "./raised";
import { codeStyle } from "./typeface";
import { Icon } from "./ui";

/** The lists under Model; they and Agent, above it, open to the side of the menu. Model turns the menu itself into its list. */
const OTHER_LISTS: readonly MenuList[] = ["effort", "access"];

function listName(list: MenuList): string {
  return list === "agent" ? WORDS.agent : list === "model" ? WORDS.model : list === "effort" ? WORDS.effort : WORDS.access;
}

/**
 * The model's name with a chevron, and the menu it opens: agent, model, effort and access, and the context used under
 * them. Agent, effort and access open their lists to the side; Model turns the menu itself into the list of models with a search,
 * so the pointer cannot lose it on its way across. What is chosen holds for this chat only; Default is the bot's own.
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
  const current = (): ModelLabel | undefined => {
    const value = settings.model.value ?? props.model;
    return value === undefined || value === "" ? undefined : modelLabel(value, modelEntriesOf(settings.options), { displayName: settings.model.displayName });
  };
  const name = (): string => current()?.label || WORDS.model;
  const tooltip = (label: ModelLabel | undefined): { readonly tooltip?: JSX.Element } =>
    label === undefined ? {} : { tooltip: <Text class="text-xs text-ink">{label.tooltip}</Text> };
  const detailTip = (value: string | undefined): { readonly tooltip?: JSX.Element } =>
    value === undefined || value === "" ? {} : { tooltip: <Text class="text-xs text-ink">{value}</Text> };
  // The model list: what is searched, the row the arrows are on, and the rows the list scrolls to.
  // The list opens on the chosen model, with an empty search: both start again whenever the menu changes what it shows.
  const query = linkedSignal(() => {
    open();
    return "";
  });
  const active = linkedSignal(() => {
    if (open() !== "model") return 0;
    return Math.max(0, modelRowsOf(modelGroups(settings, "")).findIndex((row) => row.chosen));
  });
  const groups = computed(() => modelGroups(settings, query()));
  const rows = computed(() => modelRowsOf(groups()));
  const rowViews = new Map<number, ViewRef>();
  // Whether the keyboard focus is on the Model row, which the right arrow then opens.
  let onModel = false;
  const choose = (row: ModelRow | undefined): void => {
    if (row === undefined) return;
    open.set(undefined);
    props.onChoose("model", row.value);
  };
  // The active row stays in view: once the rows are laid out, and as the list first shows (the row's own layout).
  const keepInView = (): void => {
    const at = untracked(active);
    void Promise.resolve().then(() => rowViews.get(at)?.reveal({ vertical: "nearest", animated: false }));
  };
  // The arrows go through the rows while the search field keeps the focus; Left, on an empty search, goes back.
  effect(() => {
    if (open() === "menu") {
      return keymap.bind("right", () => { if (onModel) open.set("model"); }, { when: "always" });
    }
    if (open() !== "model") return undefined;
    const step = (key: "up" | "down"): void => {
      active.set(moved(untracked(active), untracked(rows).length, key));
      keepInView();
    };
    return keymap.bind(
      {
        up: () => step("up"),
        down: () => step("down"),
        left: () => {
          if (untracked(query) === "") open.set("menu");
        },
      },
      { when: "always" },
    );
  });
  // Whether the list is what the menu shows: a closing menu keeps what it showed, so nothing is drawn again as it goes.
  let lastListing = false;
  const listing = computed((): boolean => {
    const now = open();
    if (now !== undefined) lastListing = now === "model";
    return lastListing;
  });
  // A list's row, which opens the list to the side of the menu.
  const sideList = (list: MenuList) => (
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
          style={FILL}
          class={`group h-[34px] w-full flex-row items-center gap-[calc(var(--u)*12)] rounded-(--radius-10) pr-[calc(var(--u)*6)] pl-[calc(var(--u)*10)] ${MENU_ITEM}`}
        >
          <Text class={`w-16 shrink-0 text-(length:--fs-ui-13) ${ITEM_WEAK}`}>{listName(list)}</Text>
          {list === "agent" ? <AgentIcon agent={settings.agent?.value} color={token("ink")} /> : null}
          <Text testID={`menu-value:${list}`} class="min-w-0 flex-1 text-(length:--fs-ui-13) font-medium text-ink line-clamp-1">
            {valueText(settings, list, props.model)}
          </Text>
          <Icon name="right" color={token("weak")} size={14} />
        </MenuItem>
      }
    >
      {choicesOf(settings, list).map((choice) => {
        const why = reasonFor(settings, props.agent, choice);
        return (
          <MenuItem
            testID={`choice:${list}:${choice.value ?? "default"}`}
            {...(list === "model" ? detailTip(choice.value ?? undefined) : {})}
            checked={choice.chosen}
            role="menuitemradio"
            disabled={choice.dimmed}
            accessibilityDescription={why ?? null}
            onSelect={() => props.onChoose(list, choice.value)}
            style={FILL} class={`group min-h-[34px] w-full flex-row items-center gap-[calc(var(--u)*8)] rounded-(--radius-10) px-[calc(var(--u)*10)] ${MENU_ITEM} disabled:opacity-45`}
          >
            {list === "agent" ? <AgentIcon agent={choice.agent} color={token("ink")} /> : null}
            <View class="min-w-0 flex-1 flex-row items-center gap-[calc(var(--u)*8)]">
              <Text class="text-(length:--fs-ui-13) text-ink line-clamp-1">{choice.label}</Text>
              {choice.detail === undefined ? null : <Text class={`shrink-0 text-xs line-clamp-1 ${ITEM_WEAK}`}>{choice.detail}</Text>}
              {list === "agent" && why !== undefined ? <Text testID={`why:${choice.value ?? "default"}`} class={`text-xs ${ITEM_WEAK}`}>{why}</Text> : null}
            </View>
            {choice.chosen ? <Icon name="check" color={token("mid")} size={14} /> : null}
          </MenuItem>
        );
      })}
    </Submenu>
  );
  const threeRows = () => (
    <>
      {hasList(settings, "agent") ? sideList("agent") : null}
      {!hasList(settings, "model") ? null : (
      <MenuItem
        testID="menu:model"
        {...tooltip(current())}
        onFocusIn={() => {
          onModel = true;
        }}
        onFocusOut={() => {
          onModel = false;
        }}
        closeOnSelect={false}
        onSelect={() => open.set("model")}
        style={FILL}
        class={`group h-[34px] w-full flex-row items-center gap-[calc(var(--u)*12)] rounded-(--radius-10) pr-[calc(var(--u)*6)] pl-[calc(var(--u)*10)] ${MENU_ITEM}`}
      >
        <Text class={`w-16 shrink-0 text-(length:--fs-ui-13) ${ITEM_WEAK}`}>{WORDS.model}</Text>
        <Text testID="menu-value:model" class="min-w-0 flex-1 text-(length:--fs-ui-13) font-medium text-ink line-clamp-1">
          {valueText(settings, "model", props.model)}
        </Text>
        <Icon name="right" color={token("weak")} size={14} />
      </MenuItem>
      )}
      {OTHER_LISTS.filter((list) => hasList(settings, list)).map(sideList)}
      {(() => {
        const ring = contextRing(props.context);
        if (ring === undefined) return null;
        const columns = contextColumns(ring);
        return (
          <View testID="menu-context" accessibilityLabel={ring.label} class="mt-[calc(var(--u)*4)] flex-row items-center gap-[calc(var(--u)*12)] border-t border-edge px-[calc(var(--u)*10)] pt-[calc(var(--u)*8)] pb-[calc(var(--u)*4)]">
            <Text testID="menu-context-name" class="min-w-0 flex-1 text-xs text-weak">
              {columns.name}
            </Text>
            <Text testID="menu-context-value" class="text-xs text-weak tabular-nums">
              {columns.value}
            </Text>
          </View>
        );
      })()}
    </>
  );
  const modelList = () => (
    <View testID="model-list">
      <BaseButton
        testID="model-back"
        accessibilityLabel={WORDS.back}
        onPress={() => open.set("menu")}
        style={FILL}
        class={`h-[34px] w-full flex-row items-center gap-[calc(var(--u)*8)] rounded-(--radius-10) pr-[calc(var(--u)*6)] pl-[calc(var(--u)*6)] ${MENU_BUTTON} focus-visible:ring-2 focus-visible:ring-now`}
      >
        <Icon name="left" color={token("weak")} size={14} />
        <Text class="text-(length:--fs-ui-13) font-medium text-ink">{WORDS.model}</Text>
      </BaseButton>
      <View class="mt-[calc(var(--u)*4)] mb-[calc(var(--u)*4)] h-[calc(var(--u)*32)] shrink-0 justify-center rounded-(--radius-10) bg-well px-[calc(var(--u)*12)] focus-within:ring-2 focus-within:ring-now">
        <Input
          testID="model-search"
          autoFocus
          accessibilityLabel={WORDS.searchModels}
          placeholder={WORDS.searchModels}
          value={query()}
          onChange={({ value }) => {
            query.set(value);
            active.set(0);
          }}
          onSubmit={() => choose(untracked(rows)[untracked(active)])}
          class="text-(length:--fs-ui-13) text-ink placeholder:text-weak"
        />
      </View>
      <Scroll testID="model-rows" class="max-h-[calc(var(--u)*236)]">
        <View role="listbox" accessibilityLabel={WORDS.model}>
          {() => {
            let index = -1;
            return groups().map((group) => (
              <View>
                {group.provider === undefined ? null : (
                  <Text class="px-[calc(var(--u)*10)] pt-[calc(var(--u)*8)] pb-[calc(var(--u)*4)] text-xs text-weak">{group.provider}</Text>
                )}
                {group.rows.map((row) => {
                  index += 1;
                  const at = index;
                  return (
                    <BaseButton
                      testID={`choice:model:${row.value ?? "default"}`}
                      {...(row.id === undefined ? {} : detailTip(row.id))}
                      ref={(el) => {
                        rowViews.set(at, el);
                      }}
                      onLayout={() => {
                        if (untracked(active) === at) keepInView();
                      }}
                      role="option"
                      focusable={false}
                      accessibilityState={{ selected: row.chosen, checked: row.chosen }}
                      onPress={() => choose(row)}
                      class={`h-[34px] w-full flex-row items-center gap-[calc(var(--u)*8)] rounded-(--radius-10) px-[calc(var(--u)*10)] ${menuRow(active() === at)}`}
                    >
                      <Text class="min-w-0 flex-1 text-(length:--fs-ui-13) text-ink line-clamp-1">
                        {markedRuns(row.label, row.marked).map((run) => (run.marked ? <Text class="font-semibold underline">{run.text}</Text> : run.text))}
                      </Text>
                      {row.detail === undefined ? null : <Text class={`shrink-0 text-xs line-clamp-1 ${menuWeak(active() === at)}`}>{row.detail}</Text>}
                      {row.chosen ? <Icon name="check" color={token("mid")} size={14} /> : null}
                    </BaseButton>
                  );
                })}
              </View>
            ));
          }}
        </View>
      </Scroll>
    </View>
  );
  return (
    <Menu
      placement="top"
      align="start"
      offset={8}
      open={open() !== undefined}
      onOpenChange={({ open: now, reason }) => {
        // Esc in the list goes back to the three rows; Esc on them, or a press outside, closes the menu.
        const next = now ? (open() ?? "menu") : open() === "model" && reason === "cancel" ? "menu" : undefined;
        if (open() !== next) open.set(next);
      }}
      popupClass="max-h-[calc(var(--u)*320)] w-[248px] rounded-(--radius-16) bg-menu p-[calc(var(--u)*6)]"
      popupStyle={popupMotion("top", "start").popupStyle}
      popupStartingStyle={popupMotion("top", "start").popupStartingStyle}
      popupEndingStyle={popupMotion("top", "start").popupEndingStyle}
      trigger={
        <BaseButton
          testID="model-menu"
          accessibilityLabel={WORDS.joined([WORDS.model, name()])}
          {...tooltip(current())}
          style={FILL}
          class={`h-7 flex-row items-center gap-[calc(var(--u)*6)] rounded-full pr-[calc(var(--u)*8)] pl-[calc(var(--u)*10)] hover:bg-fill focus-visible:ring-2 focus-visible:ring-now ${open() === undefined ? "" : "bg-fill"}`}
        >
          <Text testID="model-name" class="text-(length:--fs-ui-13) font-medium text-mid">
            {name()}
          </Text>
          <Icon name="down" color={token("mid")} size={12} />
        </BaseButton>
      }
    >
      {() => (listing() ? modelList() : threeRows())}
    </Menu>
  );
}

/** The commands "/" at the start of the line lists, the chosen one marked; arrows, Return and Esc are the field's. */
export function CommandList(props: {
  readonly commands: () => readonly Command[];
  readonly selected: () => number;
  readonly onChoose: (index: number) => void;
  /** How tall the list may be; its rows scroll inside when they need more. */
  readonly room?: () => number | undefined;
}) {
  // The list comes in and goes out as a menu does (a view of its own, not an nsh popup): it keeps the commands it showed while it goes.
  const presence = popupPresence(() => props.commands().length > 0);
  let last: readonly Command[] = [];
  // A list longer than its room scrolls, and the marked row stays in view as the arrows go.
  const rows = new Map<number, ViewRef>();
  effect(() => {
    const at = props.selected();
    void Promise.resolve().then(() => rows.get(at)?.reveal({ vertical: "nearest", animated: false }));
  });
  const roomStyle = () => {
    const room = props.room?.();
    return room === undefined ? {} : { maxHeight: room };
  };
  return (
    <>
      {() => {
        const now = props.commands();
        if (now.length > 0) last = now;
        const commands = now.length > 0 ? now : last;
        if (!presence.present() || commands.length === 0) return null;
        return (
          <View
            testID="commands"
            role="listbox"
            accessibilityLabel={WORDS.commands}
            style={[{ boxShadow: shadow("pop") }, roomStyle(), presence.style()]}
            class="absolute bottom-full left-0 z-10 mb-2 w-[360px] rounded-(--radius-16) bg-menu p-[calc(var(--u)*6)]"
          >
            <Scroll testID="command-rows" class="max-h-[calc(var(--u)*240)] min-h-0 shrink">
              {commands.map((command, index) => (
                <BaseButton
                  testID={`command:${command.name}`}
                  ref={(el: ViewRef) => rows.set(index, el)}
                  role="option"
                  accessibilityState={{ selected: props.selected() === index }}
                  onPress={() => props.onChoose(index)}
                  class={`h-[34px] shrink-0 flex-row items-center gap-[calc(var(--u)*12)] rounded-(--radius-10) px-[calc(var(--u)*10)] ${menuRow(props.selected() === index)}`}
                >
                  <Text style={codeStyle()} class={`shrink-0 font-mono text-(length:--fs-code-13) text-ink line-clamp-1 ${command.skill === undefined ? "w-[76px]" : "min-w-[76px] max-w-[180px]"}`}>{command.name}</Text>
                  <Text class={`min-w-0 flex-1 text-(length:--fs-ui-13) line-clamp-1 ${menuWeak(props.selected() === index)}`}>{command.line}</Text>
                </BaseButton>
              ))}
            </Scroll>
            <View testID="command-keys" class="mt-[calc(var(--u)*4)] shrink-0 flex-row gap-[calc(var(--u)*12)] border-t border-edge px-[calc(var(--u)*10)] pt-2 pb-1">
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
