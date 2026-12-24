// The menu bar's panel (the MenuBar board): what waits for the person, one row
// per agent, and opening the app, the settings and quitting. `Panel` is the
// view, given what it shows and what a choice does; `PanelWindow` opens it in a
// small window under the tray icon (nsh's popup window) and keeps it there.
import { keymap, Scroll, signal, Text, View } from "nsh";
import { FILL } from "./motion";
import type { ViewRef } from "nsh/types";
import { Button as BaseButton } from "nsh/base";
import { displays, Window, type WindowRef } from "nsh/desktop";
import {
  PANEL_WIDTH,
  PANEL_WINDOW,
  placePanel,
  PanelToggle,
  scrollMax,
  SHORTCUTS,
  toggleOpen,
  topFor,
  type MenuClock,
  type PanelAgent,
  type PanelItem,
  type PanelModel,
  type PanelPlace,
  type PanelWindow as WindowRow,
} from "../src/logic/tray";
import { textScale, type Scale } from "../src/logic/fonts";
import { BUTTON_WEAK, MENU_BUTTON } from "../src/logic/menurow";
import { WORDS } from "../src/logic/words";
import { shadow } from "./raised";
import { interfaceScale } from "./scale";
import { Steps } from "./ui";

/**
 * The transparent margin round the panel, in the window: room for the shadow,
 * and the board's 6px under the menu bar. The window may reach past the
 * display's usable part by this margin; what lies outside is only the
 * transparent margin. The card itself (at most `maxHeight`, from `placePanel`)
 * stays within the usable part.
 */
export const MARGIN = { side: 24, top: 6, bottom: 36 } as const;

const ROW = `group w-full rounded-lg focus-visible:ring-2 focus-visible:ring-now ${MENU_BUTTON}`;

/**
 * The usage rows' columns, shared by the heading, the agent rows and the window
 * rows: the name, the share and the time to the reset, with the bar taking what
 * is left (at least 72px). The panel's columns differ from the MenuBar board's
 * 52 / 60 / 92 and 12px gaps: the real agent names, the Chinese share and reset
 * and "no numbers yet" do not fit there. The share is 12px so it fits beside a
 * 72px bar; the name column fits "Grok Premium" and "Claude Max 20x". These are the columns up to 100 %: at a
 * larger interface size they and the panel's width are multiplied by it, as the text is.
 */
export const USAGE_COLUMNS = { gap: 8, name: 104, share: 88, time: 88 } as const;

type Columns = Readonly<Record<"name" | "share" | "time", number>>;

function usageColumns(scale: Scale): Columns {
  // Never under 100 %: the padding and the gaps do not shrink, so a narrower panel would take from the bar.
  const by = Math.max(1, textScale(scale));
  return { name: USAGE_COLUMNS.name * by, share: USAGE_COLUMNS.share * by, time: USAGE_COLUMNS.time * by };
}

const panelWidth = (scale: Scale): number => Math.ceil(PANEL_WIDTH * Math.max(1, textScale(scale)));

function Divider() {
  return <View class="mx-2.5 my-1.5 h-px bg-edge" />;
}

function WaitingRow(props: { readonly item: PanelItem; readonly choose: (action: string, data: unknown) => void; readonly reg: (key: string, ref: ViewRef) => void; readonly seen: (key: string) => void }) {
  const { item } = props;
  return (
    <BaseButton
      testID={`waiting:${item.key}`}
      ref={(node: ViewRef) => props.reg(item.key, node)}
      onFocusIn={() => props.seen(item.key)}
      onPress={() => props.choose(item.action, item.chat === undefined ? undefined : { chat: item.chat })}
      style={FILL} class={`${ROW} px-2.5 py-2`}
    >
      <View class="w-full flex-row items-baseline gap-2.5">
        <Text testID={`waiting-title:${item.key}`} class="min-w-0 flex-1 text-[13px] leading-[18px] font-semibold text-ink line-clamp-1">{item.title}</Text>
        {item.age === undefined ? null : <Text testID={`waiting-age:${item.key}`} class={`shrink-0 text-xs tabular-nums line-clamp-1 ${BUTTON_WEAK}`}>{item.age}</Text>}
      </View>
      {item.line === undefined && item.task === undefined ? null : (
        <View class="w-full flex-row items-center gap-3">
          <Text testID={`waiting-line:${item.key}`} class="min-w-0 flex-1 text-xs leading-[18px] text-mid line-clamp-1">{item.line ?? ""}</Text>
          {item.task === undefined ? null : <Steps task={item.task} asking={item.asking === true} />}
        </View>
      )}
    </BaseButton>
  );
}

/** The bar of a share: a 4px track in `faint`, the share over it. */
function ShareBar(props: { readonly id: string; readonly share: number | undefined; readonly text: string; readonly fill: string }) {
  return (
    <View testID={`bar:${props.id}`} role="progressbar" accessibilityValue={{ text: props.text }} class="h-1 min-w-0 flex-1 rounded-sm bg-faint">
      {props.share === undefined ? null : <View testID={`fill:${props.id}`} style={{ width: `${props.share}%` }} class={`h-1 rounded-sm ${props.fill}`} />}
    </View>
  );
}

function WindowLine(props: { readonly id: string; readonly row: WindowRow; readonly columns: Columns }) {
  const row = `${props.id}:${props.row.name}`;
  return (
    <View testID={`window:${row}`} class="min-h-6 w-full flex-row items-center" style={{ gap: USAGE_COLUMNS.gap }}>
      <Text
        testID={`window-name:${row}`}
        class="shrink-0 pl-2.5 text-xs text-weak line-clamp-1"
        style={{ width: props.columns.name }}
      >
        {props.row.name}
      </Text>
      <ShareBar id={row} share={props.row.share} text={props.row.shareText} fill="bg-weak" />
      <Text
        testID={`window-share:${row}`}
        class="shrink-0 text-right text-xs tabular-nums text-mid line-clamp-1"
        style={{ width: props.columns.share }}
      >
        {props.row.shareText}
      </Text>
      <Text
        testID={`window-reset:${row}`}
        class="shrink-0 text-xs tabular-nums text-weak line-clamp-1"
        style={{ width: props.columns.time }}
      >
        {props.row.reset ?? ""}
      </Text>
    </View>
  );
}

function AgentRow(props: {
  readonly agent: PanelAgent;
  readonly columns: Columns;
  readonly open: boolean;
  readonly toggle: () => void;
  readonly reg: (key: string, ref: ViewRef) => void;
  readonly seen: (key: string) => void;
}) {
  const { agent } = props;
  return (
    <View testID={`agent-block:${agent.id}`} class="w-full">
      <BaseButton
        testID={`agent:${agent.id}`}
        ref={(node: ViewRef) => props.reg(agent.id, node)}
        onFocusIn={() => props.seen(agent.id)}
        expanded={agent.windows.length === 0 ? null : props.open}
        onPress={props.toggle}
        style={[FILL, { gap: USAGE_COLUMNS.gap }]}
        class={`${ROW} min-h-7 flex-row items-center`}
      >
        <Text testID={`name:${agent.id}`} class="shrink-0 text-[13px] font-medium text-ink line-clamp-1" style={{ width: props.columns.name }}>
          {agent.name}
        </Text>
        <ShareBar id={agent.id} share={agent.share} text={agent.shareText} fill={agent.low ? "bg-warn" : "bg-ink"} />
        <Text
          testID={`share:${agent.id}`}
          class={`shrink-0 text-right text-xs tabular-nums line-clamp-1 ${agent.low ? "text-warn" : "text-mid"}`}
          style={{ width: props.columns.share }}
        >
          {agent.shareText}
        </Text>
        <Text testID={`reset:${agent.id}`} class={`shrink-0 text-xs tabular-nums line-clamp-1 ${BUTTON_WEAK}`} style={{ width: props.columns.time }}>
          {agent.reset ?? ""}
        </Text>
      </BaseButton>
      {props.open ? agent.windows.map((row) => <WindowLine id={agent.id} row={row} columns={props.columns} />) : null}
      {agent.note === undefined ? null : (
        <View class="w-full flex-row" style={{ gap: USAGE_COLUMNS.gap }}>
          <View class="shrink-0" style={{ width: props.columns.name }} />
          <Text testID={`note:${agent.id}`} class="min-w-0 flex-1 text-xs leading-4 text-weak line-clamp-2">
            {agent.note}
          </Text>
        </View>
      )}
    </View>
  );
}

function ActionRow(props: {
  readonly id: string;
  readonly label: string;
  readonly keys: string;
  readonly onPress: () => void;
  readonly reg: (key: string, ref: ViewRef) => void;
  readonly seen: (key: string) => void;
}) {
  return (
    <BaseButton
      testID={`action:${props.id}`}
      ref={(node: ViewRef) => props.reg(props.id, node)}
      onFocusIn={() => props.seen(props.id)}
      onPress={props.onPress}
      style={FILL} class={`${ROW} min-h-7 flex-row items-center px-2.5`}
    >
      <Text testID={`action-label:${props.id}`} class="min-w-0 flex-1 text-[13px] text-ink line-clamp-1">{props.label}</Text>
      <Text testID={`action-keys:${props.id}`} class={`shrink-0 text-xs line-clamp-1 ${BUTTON_WEAK}`}>{keymap.label(props.keys)}</Text>
    </BaseButton>
  );
}

/** The keys in the order the arrows go through them. */
export function rowOrder(model: PanelModel): string[] {
  return [...model.waiting.map((item) => item.key), ...model.agents.map((agent) => agent.id), "open", "settings", "quit"];
}

/** The key the arrow moves to from `from` (the first when nothing has the focus), or undefined when there is no row. */
export function arrowTarget(order: readonly string[], from: string | undefined, key: string): string | undefined {
  if (order.length === 0) return undefined;
  const at = from === undefined ? -1 : order.indexOf(from);
  if (key === "down") return order[(at + 1) % order.length];
  if (key === "up") return order[at <= 0 ? order.length - 1 : at - 1];
  return undefined;
}

/**
 * The panel: a `sheet` card of radius 16 and the `pop` shadow, 392px wide, in a
 * transparent margin. A choice calls `choose`, then `close`. It reports its
 * height (the margin included) when it changes.
 */
export function Panel(props: {
  readonly model: () => PanelModel;
  readonly choose: (action: string, data: unknown) => void;
  readonly close: () => void;
  readonly onHeight?: (height: number) => void;
  /** The most the card may be high (a short display); what is above the foot rows scrolls. */
  readonly maxHeight?: number;
}) {
  // The panel is built again each time it opens, so the size it opens at is the size it stays.
  const columns = usageColumns(interfaceScale());
  const width = panelWidth(interfaceScale());
  const open = signal<string | undefined>(undefined);
  const refs = new Map<string, ViewRef>();
  let focused: string | undefined;
  const reg = (key: string, node: ViewRef): void => void refs.set(key, node);
  const seen = (key: string): void => {
    focused = key;
    // A row the arrows or Tab reach comes into view in the scrolling part, moving it no more than it must.
    refs.get(key)?.reveal({ vertical: "nearest", animated: false });
  };
  const pick = (action: string, data?: unknown): void => {
    props.choose(action, data);
    props.close();
  };
  // The shortcuts work while the panel is open: they go with the panel's window.
  keymap.bind(SHORTCUTS.open, () => pick("open-inbox"));
  keymap.bind(SHORTCUTS.settings, () => pick("open-settings"));
  // Quit has no binding here: the system keeps Command+Q (Control+Q elsewhere) and quits the app itself, and binding it throws. The row only shows the key.
  // Escape closes the panel here, not by the window's flag: the panel asked for it, so the next click on the icon opens it again.
  keymap.bind("escape", () => props.close());
  // The arrows move the focus from row to row; Tab goes through the same rows.
  for (const key of ["up", "down"] as const) {
    keymap.bind(key, () => {
      const target = arrowTarget(rowOrder(props.model()), focused, key);
      if (target !== undefined) refs.get(target)?.focus();
    });
  }
  return (
    <View
      testID="panel-root"
      onLayout={({ bounds }) => props.onHeight?.(bounds.size.height)}
      class="self-start px-6 pt-1.5 pb-9 font-sans text-[13px] leading-[18px] text-ink"
    >
      <View
        testID="panel"
        style={{ boxShadow: shadow("pop"), width, ...(props.maxHeight === undefined ? {} : { maxHeight: props.maxHeight }) }}
        class="rounded-(--radius-16) bg-menu p-1.5"
      >
        <Scroll testID="panel-scroll" class="min-h-0 w-full" style={props.maxHeight === undefined ? {} : { maxHeight: scrollMax(props.maxHeight) }} contentClass="w-full">
          {props.model().waiting.map((item) => (
            <WaitingRow item={item} choose={pick} reg={reg} seen={seen} />
          ))}
          {props.model().waiting.length > 0 && (props.model().agents.length > 0 || props.model().failure !== undefined) ? <Divider /> : null}
          {props.model().agents.length === 0 && props.model().failure === undefined ? null : (
            <View testID="usage" class="px-2.5 py-0.5">
              <View testID="usage-heading" class="w-full flex-row" style={{ gap: USAGE_COLUMNS.gap }}>
                <View testID="usage-heading-name" class="shrink-0" style={{ width: columns.name }} />
                <View class="min-w-0 flex-1" />
                <View testID="usage-heading-share" class="shrink-0" style={{ width: columns.share }} />
                <Text testID="usage-heading-reset" class="shrink-0 text-xs leading-4 text-weak line-clamp-1" style={{ width: columns.time }}>
                  {WORDS.resetsIn}
                </Text>
              </View>
              {props.model().agents.map((agent) => (
                <AgentRow
                  agent={agent}
                  columns={columns}
                  open={open() === agent.id}
                  toggle={() => open.set(toggleOpen(open(), agent.id))}
                  reg={reg}
                  seen={seen}
                />
              ))}
              {props.model().failure === undefined ? null : <Text testID="usage-failure" class="text-xs leading-4 text-weak">{props.model().failure ?? ""}</Text>}
            </View>
          )}
        </Scroll>
        {props.model().agents.length > 0 || props.model().failure !== undefined || props.model().waiting.length > 0 ? <Divider /> : null}
        <ActionRow id="open" label={WORDS.openApp} keys={SHORTCUTS.open} onPress={() => pick("open-inbox")} reg={reg} seen={seen} />
        <ActionRow id="settings" label={WORDS.settings} keys={SHORTCUTS.settings} onPress={() => pick("open-settings")} reg={reg} seen={seen} />
        <ActionRow id="quit" label={WORDS.quit} keys={SHORTCUTS.quit} onPress={() => pick("quit")} reg={reg} seen={seen} />
      </View>
    </View>
  );
}

/** The window of the panel: one at a time, under the tray icon. */
export class PanelWindows {
  private ref: WindowRef | null = null;
  private place: PanelPlace | undefined;
  private height = 0;
  private readonly toggle: PanelToggle;

  constructor(
    private readonly options: {
      readonly model: () => PanelModel;
      readonly choose: (action: string, data: unknown) => void;
      /** The panel opened: read the inbox and the usage again. */
      readonly opened: () => void;
      readonly clock: Pick<MenuClock, "now">;
    },
  ) {
    this.toggle = new PanelToggle(options.clock);
  }

  isOpen(): boolean {
    return this.ref !== null;
  }

  /** A click on the icon, with the icon's place: opens the panel under it, or closes it. */
  click(icon: { readonly origin: { readonly x: number; readonly y: number }; readonly size: { readonly width: number; readonly height: number } }): void {
    const what = this.toggle.clicked(this.isOpen());
    if (what === "close") this.close();
    else if (what === "open") this.show(icon);
  }

  close(): void {
    const ref = this.ref;
    this.ref = null;
    ref?.close();
  }

  private show(icon: { readonly origin: { readonly x: number; readonly y: number }; readonly size: { readonly width: number; readonly height: number } }): void {
    const { model, choose } = this.options;
    const close = (): void => this.close();
    const resize = (height: number): void => this.resize(height);
    const guess = 260;
    const width = panelWidth(interfaceScale());
    const place = placePanel(icon, { width, height: guess }, displays());
    this.place = place;
    this.height = guess + MARGIN.top + MARGIN.bottom;
    const ref = Window.open(
      () => (
        <Panel
          model={model}
          choose={choose}
          close={close}
          onHeight={resize}
          maxHeight={place.maxHeight}
        />
      ),
      {
        ...PANEL_WINDOW,
        title: "operad",
        defaultSize: { width: width + 2 * MARGIN.side, height: this.height },
        defaultPosition: { x: place.x - MARGIN.side, y: place.y - MARGIN.top },
      },
    );
    this.ref = ref;
    ref.on("close", () => {
      // Only a close the panel did not ask for (a click elsewhere, Escape) can be the first half of a click on the icon.
      if (this.ref !== ref) return;
      this.ref = null;
      this.toggle.closed();
    });
    this.options.opened();
  }

  /** The content's height changed: the window follows it, and the edge under the icon stays where it is. */
  private resize(height: number): void {
    const place = this.place;
    const ref = this.ref;
    if (place === undefined || ref === null || height <= 0 || height === this.height) return;
    this.height = height;
    const panel = Math.min(height - MARGIN.top - MARGIN.bottom, place.maxHeight);
    ref.setBounds({
      origin: { y: topFor(place, panel) - MARGIN.top },
      size: { height: panel + MARGIN.top + MARGIN.bottom },
    });
  }
}
