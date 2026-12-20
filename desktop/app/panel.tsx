// The menu bar's panel (the MenuBar board): what waits for the person, one row
// per agent, and opening the app, the settings and quitting. `Panel` is the
// view, given what it shows and what a choice does; `PanelWindow` opens it in a
// small window under the tray icon (nsh's popup window) and keeps it there.
import { keymap, Scroll, signal, Text, View } from "nsh";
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
import { WORDS } from "../src/logic/words";
import { shadow } from "./raised";
import { Steps } from "./ui";

/**
 * The transparent margin round the panel, in the window: room for the shadow,
 * and the board's 6px under the menu bar. The window may reach past the
 * display's usable part by this margin; what lies outside is only the
 * transparent margin. The card itself (at most `maxHeight`, from `placePanel`)
 * stays within the usable part.
 */
export const MARGIN = { side: 24, top: 6, bottom: 36 } as const;

const ROW = "w-full rounded-lg focus-visible:ring-2 focus-visible:ring-now hover:bg-ink/3";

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
      class={`${ROW} px-2.5 pt-2 pb-[9px]`}
    >
      <View class="w-full flex-row items-baseline gap-2.5">
        <Text class="min-w-0 flex-1 text-[13px] leading-[18px] font-semibold text-ink line-clamp-1">{item.title}</Text>
        {item.age === undefined ? null : <Text class="text-xs tabular-nums text-weak">{item.age}</Text>}
      </View>
      {item.line === undefined && item.task === undefined ? null : (
        <View class="w-full flex-row items-center gap-3">
          <Text class="min-w-0 flex-1 text-xs leading-[18px] text-mid line-clamp-1">{item.line ?? ""}</Text>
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

function WindowLine(props: { readonly id: string; readonly row: WindowRow }) {
  return (
    <View class="h-6 w-full flex-row items-center gap-3">
      <Text class="w-[52px] pl-2.5 text-[12.5px] text-weak line-clamp-1">{props.row.name}</Text>
      <ShareBar id={`${props.id}:${props.row.name}`} share={props.row.share} text={props.row.shareText} fill="bg-weak" />
      <Text class="w-[60px] text-right text-[12.5px] tabular-nums text-mid">{props.row.shareText}</Text>
      <Text class="w-[92px] text-xs tabular-nums text-weak">{props.row.reset ?? ""}</Text>
    </View>
  );
}

function AgentRow(props: {
  readonly agent: PanelAgent;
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
        class={`${ROW} h-7 flex-row items-center gap-3`}
      >
        <Text class="w-[52px] text-[13px] font-medium text-ink line-clamp-1">{agent.name}</Text>
        <ShareBar id={agent.id} share={agent.share} text={agent.shareText} fill={agent.low ? "bg-warn" : "bg-ink"} />
        <Text testID={`share:${agent.id}`} class={`w-[60px] text-right text-[13px] tabular-nums ${agent.low ? "text-warn" : "text-mid"}`}>{agent.shareText}</Text>
        <Text class="w-[92px] text-xs tabular-nums text-weak">{agent.reset ?? ""}</Text>
      </BaseButton>
      {props.open ? agent.windows.map((row) => <WindowLine id={agent.id} row={row} />) : null}
      {agent.note === undefined ? null : <Text testID={`note:${agent.id}`} class="pl-16 text-xs leading-4 text-weak">{agent.note}</Text>}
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
      class={`${ROW} h-7 flex-row items-center px-2.5`}
    >
      <Text class="flex-1 text-[13px] text-ink">{props.label}</Text>
      <Text class="text-xs text-weak">{keymap.label(props.keys)}</Text>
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
        style={{ boxShadow: shadow("pop"), width: PANEL_WIDTH, ...(props.maxHeight === undefined ? {} : { maxHeight: props.maxHeight }) }}
        class="rounded-(--radius-16) bg-sheet p-1.5"
      >
        <Scroll testID="panel-scroll" class="min-h-0 w-full" style={props.maxHeight === undefined ? {} : { maxHeight: scrollMax(props.maxHeight) }} contentClass="w-full">
          {props.model().waiting.map((item) => (
            <WaitingRow item={item} choose={pick} reg={reg} seen={seen} />
          ))}
          {props.model().waiting.length > 0 && (props.model().agents.length > 0 || props.model().failure !== undefined) ? <Divider /> : null}
          {props.model().agents.length === 0 && props.model().failure === undefined ? null : (
            <View testID="usage" class="px-2.5 py-0.5">
              <View class="w-full flex-row gap-3">
                <View class="w-[52px]" />
                <View class="min-w-0 flex-1" />
                <View class="w-[60px]" />
                <Text class="w-[92px] text-xs leading-4 text-weak">{WORDS.resetsIn}</Text>
              </View>
              {props.model().agents.map((agent) => (
                <AgentRow
                  agent={agent}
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
    const place = placePanel(icon, { width: PANEL_WIDTH, height: guess }, displays());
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
        defaultSize: { width: PANEL_WIDTH + 2 * MARGIN.side, height: this.height },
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
