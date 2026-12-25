// The design system's components (desktop/design/system) on nsh: each names
// only the theme's tokens (../src/logic/theme.ts), never a color of its own.
// Button, Steps, Row, SidebarItem, Tabs, Notice and FormField follow their
// component READMEs; Sheet and Toolbar are the one open thing and its header.
import { Image, signal, Text, token, untracked, View, windowSize, effect } from "nsh";
import { FILL } from "./motion";
import { Button as BaseButton, Input, Tab, Tabs as BaseTabs } from "nsh/base";
import type { JSX, ViewRef } from "nsh/types";
import type { CheckResult, TaskSummary } from "../src/api/operad-api";
import { iconSource, markSource, type IconName } from "../src/logic/icons";
import { railItemLabel } from "../src/logic/sidebar";
import type { StateIcon } from "../src/logic/stateicon";
import { barPulses, stepBars, type Bar } from "../src/logic/steps";
import { scaled, TOOLBAR_SIDE } from "../src/logic/toolbaredge";
import { STATE_WORDS, WORDS } from "../src/logic/words";
import { pulseOpacity } from "./pulse";
import { interfaceScale } from "./scale";
import { shadow, updateOutline } from "./raised";
import { IdLine } from "./taskid";
import { codeStyle, readStyle } from "./typeface";

export type ButtonKind = "pri" | "fill" | "gho" | "dng" | "quiet" | "well";

/** Frame and list surface classes in one place: one glass surface on macOS (solid ground elsewhere), one sheet, tinted rows. */
export const FRAME = {
  solid: "bg-ground",
  sidebarWidthPx: (closed: boolean): number => (closed ? 72 : 196),
  sidebarWidth: (closed: boolean): string => (closed ? "w-(--size-sidebar-icon)" : "w-(--size-sidebar)"),
  sheet: "my-2 mr-2 flex-1 min-h-0 overflow-hidden rounded-(--radius-20) border border-edge bg-sheet",
  listDivider: "border-r border-edge",
  rowSelected: "bg-lift",
  rowIdle: "hover:bg-ink/3",
} as const;

type Look = { readonly box: string; readonly text: string; readonly shadow?: "lift" | "pri" };

const BUTTON: Readonly<Record<ButtonKind, Look>> = {
  pri: { box: "bg-pri", text: "text-onpri", shadow: "pri" },
  fill: { box: "bg-lift", text: "text-ink", shadow: "lift" },
  gho: { box: "hover:bg-hov", text: "text-mid" },
  dng: { box: "bg-err", text: "text-onerr" },
  quiet: { box: "bg-hov", text: "text-mid" },
  well: { box: "bg-well", text: "text-weak" },
};

/** The one soft shadow of a control: `lift` for a raised pill, `pri` (the highlight) for the primary one, none for the rest. */
function shadowOf(look: Look): { readonly boxShadow: string } | undefined {
  return look.shadow === undefined ? undefined : { boxShadow: shadow(look.shadow) };
}

/**
 * A pill (the raised look): `pri` is the one solid button of a view, with the
 * highlight; `fill` is a raised surface (`lift`, with its shadow); `gho`,
 * `quiet` and `dng` carry no shadow. `sm` inside a table row.
 */
export function Button(props: {
  readonly label: string;
  readonly onPress: () => void;
  readonly testID?: string;
  readonly kind?: ButtonKind;
  readonly sm?: boolean;
  /** 32px high, beside a field of that height. */
  readonly tall?: boolean;
  /** It takes no press and is drawn dimmed (the theme's `opacity-disabled`, 0.45). */
  readonly disabled?: boolean;
  /** The name a screen reader hears, when the label alone does not tell which one it is (a Remove on each row of a list). */
  readonly accessibilityLabel?: string;
  /** The view that says why the button is not what it seems (a refusal that belongs to it): read with it as its description. */
  readonly describedBy?: () => ViewRef | undefined;
  /** The button's view, for a page that moves the focus to it. */
  readonly onRef?: (el: ViewRef) => void;
}) {
  const kind = BUTTON[props.kind ?? "fill"];
  const size = props.sm === true ? "h-(--size-control-sm) px-[calc(var(--u)*10)]" : `${props.tall === true ? "h-[calc(var(--u)*32)]" : "h-(--size-control)"} px-[calc(var(--u)*12)]`;
  return (
    <BaseButton
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityDescribedBy={props.describedBy?.()}
      ref={(el: ViewRef) => props.onRef?.(el)}
      onPress={props.onPress}
      disabled={props.disabled === true}
      style={[FILL, shadowOf(kind)]}
      class={`${size} shrink-0 flex-row items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-now ${kind.box} ${props.disabled === true ? "opacity-45" : ""}`}
    >
      <Text class={`${props.sm === true ? "text-xs" : "text-(length:--fs-ui-13)"} font-medium ${kind.text}`}>{props.label}</Text>
    </BaseButton>
  );
}

/** A round icon-only button (`ic` in the design system); with a `kind` it wears that kind's look, round. */
export function IconButton(props: {
  readonly icon: IconName;
  readonly label: string;
  readonly onPress: () => void;
  readonly testID?: string;
  readonly sm?: boolean;
  /** 32px: the message field send button. */
  readonly big?: boolean;
  readonly kind?: ButtonKind;
  readonly color?: string;
  /** It takes no press and is drawn dimmed. */
  readonly disabled?: boolean;
  /** Shows the label where the pointer rests. */
  readonly tooltip?: boolean;
}) {
  const size = props.sm === true ? "size-(--size-control-sm)" : props.big === true ? "size-8" : "size-(--size-control)";
  const look = props.kind === undefined ? undefined : BUTTON[props.kind];
  const box = look === undefined ? "hover:bg-fill" : look.box;
  const color = props.color ?? (props.kind === "pri" ? token("onpri") : props.kind === "quiet" ? token("mid") : token("weak"));
  return (
    <BaseButton
      testID={props.testID}
      accessibilityLabel={props.label}
      {...(props.tooltip === true ? { tooltip: <Text class="text-xs text-ink">{props.label}</Text> } : {})}
      onPress={props.onPress}
      disabled={props.disabled === true}
      style={[FILL, look === undefined ? undefined : shadowOf(look)]}
      class={`${size} shrink-0 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-now ${box} ${props.disabled === true ? "opacity-45" : ""}`}
    >
      <Icon name={props.icon} color={color} />
    </BaseButton>
  );
}

const BAR: Readonly<Record<Exclude<Bar, "bad">, string>> = { done: "bg-past", now: "bg-step", todo: "bg-faint" };

/**
 * A chain's bar is 100px wide whatever the number of its links; a task with no chain has one for each of its steps. A failed step is broken in two, the current bar pulses while the task runs, and the state is said beside it for a screen reader.
 * `small` is the chip's (board Chat): bars 7 by 4, 2px apart, in 34px whatever the number of bars.
 */
export function Steps(props: { readonly task: TaskSummary; readonly check?: CheckResult; readonly asking?: boolean; readonly small?: boolean }) {
  const pulsing = (): boolean => barPulses(props.task, { asking: props.asking === true });
  const pulse = pulseOpacity(pulsing);
  const chain = props.task.progress !== undefined;
  const small = props.small === true;
  const segment = chain ? "min-w-0 flex-1" : small ? "w-[calc(var(--u)*7)]" : "w-(--size-step-w)";
  const gap = small ? "gap-[calc(var(--u)*2)]" : "gap-[calc(var(--u)*4)]";
  const width = small ? "w-[calc(var(--u)*34)]" : chain ? "w-[calc(var(--u)*100)] max-w-full" : "";
  const half = small ? "w-[calc(var(--u)*3)]" : "w-[9px]";
  const apart = small ? "gap-[calc(var(--u)*1)]" : "gap-[calc(var(--u)*4)]";
  return (
    <View
      role="image"
      accessibilityLabel={STATE_WORDS[props.task.state]}
      accessibilityState={{ busy: pulsing() }}
      testID={`steps:${props.task.id}`}
      class={`shrink-0 flex-row ${gap} ${width}`}
    >
      {stepBars(props.task, props.check).map((bar) =>
        bar === "bad" ? (
          <View testID="bar:bad" class={`h-(--size-step-h) ${segment} flex-row justify-between ${apart}`}>
            <View class={`h-full ${chain ? "flex-1" : half} rounded-[1px] bg-err`} />
            <View class={`h-full ${chain ? "flex-1" : half} rounded-[1px] bg-err`} />
          </View>
        ) : (
          <View
            testID={`bar:${bar}`}
            style={bar === "now" ? { opacity: pulse } : undefined}
            class={`h-(--size-step-h) ${segment} rounded-(--radius-2) ${BAR[bar]}`}
          />
        ),
      )}
    </View>
  );
}

/** The operad mark (the Pair board's), 44px, in `ink`. */
export function Mark() {
  return <Image testID="mark" src={markSource(token("ink"))} class="size-11" />;
}

/** An icon of the design's set on the 24-point grid, stroke 1.9, shown at 16, its colors filled in from the theme. */
export function Icon(props: { readonly name: IconName; readonly color: string; readonly mark?: string; readonly size?: number }) {
  const dim = props.size === 12 ? "size-3" : props.size === 14 ? "size-3.5" : props.size === 15 ? "size-[15px]" : props.size === 17 ? "size-[17px]" : "size-4";
  return <Image testID={`icon:${props.name}`} src={iconSource(props.name, props.color, props.mark)} class={dim} />;
}

/**
 * A row of the list: title (14px/500) and time, a line of two at most, and a
 * foot (the step bars), every row 88px high whatever it holds: the line is one line, cut with an ellipsis, and empty when there is no text. Radius 12. Selected is raised on the sheet (`lift` with
 * its shadow, no well, no outline); hover is a 3% ink tint. Focusable button: Return opens.
 */
export function Row(props: {
  readonly title: string;
  readonly time?: string;
  readonly line?: string | (() => string | undefined);
  readonly foot?: JSX.Element;
  readonly on: boolean;
  readonly onPress: () => void;
  readonly testID?: string;
}) {
  return (
    <BaseButton
      testID={props.testID}
      selected={props.on}
      onPress={props.onPress}
      style={[FILL, props.on ? { boxShadow: shadow("lift") } : undefined]}
      class={`h-[calc(var(--u)*88)] w-full shrink-0 rounded-(--radius-12) p-[calc(var(--u)*12)] focus-visible:ring-2 focus-visible:ring-now ${props.on ? FRAME.rowSelected : FRAME.rowIdle}`}
    >
      <View testID="row-title-line" class="h-[calc(var(--u)*20)] w-full flex-row items-baseline gap-[calc(var(--u)*10)]">
        <Text class="flex-1 text-sm leading-5 font-medium text-ink line-clamp-1">
          {props.title}
        </Text>
        {props.time === undefined ? null : <Text class="text-xs tabular-nums text-weak">{props.time}</Text>}
      </View>
      <View testID="row-line" class="mt-[calc(var(--u)*2)] h-[calc(var(--u)*18)] w-full">
        {() => {
          const line = props.line;
          const read = typeof line === "function" ? line : () => line;
          if (untracked(read) === undefined) return null;
          return <IdLine line={read} class="text-(length:--fs-ui-13) leading-[18px] text-mid line-clamp-1" inRow slot={`row:${props.testID ?? props.title}`} />;
        }}
      </View>
      <View testID="row-foot" class="mt-[calc(var(--u)*8)] h-[calc(var(--u)*16)] w-full flex-row items-center gap-[calc(var(--u)*10)]">{props.foot}</View>
    </BaseButton>
  );
}

/**
 * A page of the sidebar: weak, or a hov pill with ink text when it is the
 * current page. When closed (`rail`), shows the icon only (or `initial` in a
 * square for projects), with a `now` dot in place of a non-zero count.
 */
export function SidebarItem(props: {
  readonly label: string;
  readonly icon: IconName;
  readonly on: boolean;
  readonly onPress: () => void;
  readonly testID: string;
  readonly count?: number;
  /** Something of it waits for the person: a dot, said as "waiting for you". */
  readonly dot?: boolean;
  readonly rail?: boolean;
  readonly initial?: string;
  /** In the 72px sidebar, a picture drawn in place of the icon; null while there is none. */
  readonly picture?: () => JSX.Element | null;
  /** In the 72px sidebar, its name shows as a tooltip under the pointer. */
  readonly hint?: boolean;
  /** The icon is ink under the pointer and with the keyboard focus (the plus of a group), weak otherwise. */
  readonly lit?: boolean;
}) {
  const near = signal(false);
  const focused = signal(false);
  return (
    <View>
      {() => {
        const hasCount = props.count !== undefined && props.count > 0;
        if (props.rail === true) {
          return (
            <BaseButton
              testID={props.testID}
              accessibilityLabel={props.dot === true ? WORDS.joined([props.label, WORDS.waitingForYou]) : railItemLabel(props.label, props.count)}
              {...(props.hint === true ? { tooltip: <Text class="text-xs text-ink">{props.label}</Text> } : {})}
              selected={props.on}
              onPress={props.onPress}
              {...(props.lit === true
                ? {
                    onMouseEnter: () => near.set(true),
                    onMouseLeave: () => near.set(false),
                    onFocusIn: () => focused.set(true),
                    onFocusOut: () => focused.set(false),
                  }
                : {})}
              style={FILL} class={`relative h-[34px] w-10 items-center justify-center rounded-(--radius-8) focus-visible:ring-2 focus-visible:ring-now ${props.on ? "bg-ink/9" : "hover:bg-hov"}`}
            >
              {props.lit === true ? (
                <View>
                  <View class={near() || focused() ? "hidden" : ""}>
                    <Icon name={props.icon} size={17} color={token("weak")} />
                  </View>
                  <View testID={`${props.testID}:ink`} class={near() || focused() ? "" : "hidden"}>
                    <Icon name={props.icon} size={17} color={token("ink")} />
                  </View>
                </View>
              ) : props.initial === undefined ? (
                () => props.picture?.() ?? <Icon name={props.icon} size={17} color={token(props.on ? "ink" : "weak")} {...(props.on ? { mark: token("now") } : {})} />
              ) : (
                <View
                  testID={`initial:${props.testID}`}
                  class={`size-5 items-center justify-center rounded-(--radius-6) border-[1.5px] ${props.on ? "border-ink" : "border-weak"}`}
                >
                  <Text class={`text-xs leading-none font-semibold ${props.on ? "text-ink" : "text-weak"}`}>{props.initial}</Text>
                </View>
              )}
              {hasCount || props.dot === true ? <View testID={`dot:${props.testID}`} class="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-now" /> : null}
            </BaseButton>
          );
        }
        return (
          <BaseButton
            testID={props.testID}
            accessibilityLabel={props.label}
            selected={props.on}
            onPress={props.onPress}
            style={FILL} class={`h-(--size-control) flex-row items-center gap-[calc(var(--u)*10)] rounded-(--radius-8) px-[calc(var(--u)*10)] focus-visible:ring-2 focus-visible:ring-now ${props.on ? "bg-hov" : "hover:bg-hov"}`}
          >
            <Icon name={props.icon} color={token(props.on ? "ink" : "weak")} {...(props.on ? { mark: token("now") } : {})} />
            <Text class={`line-clamp-1 flex-1 text-(length:--fs-ui-13) ${props.on ? "font-medium text-ink" : "text-weak"}`}>
              {props.label}
            </Text>
            {hasCount ? <Text class="text-xs font-medium tabular-nums text-ink">{String(props.count)}</Text> : null}
          </BaseButton>
        );
      }}
    </View>
  );
}

/**
 * The waiting update's row (boards SidebarUpdateOutlined*): outlined in `ok` above Settings, with the arrow up in a
 * circle. Closed to 72px it is the icon alone, 40 by 34, in the same fill and line.
 */
export function UpdateRow(props: {
  readonly label: string;
  readonly testID: string;
  readonly rail: boolean;
  readonly hint?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <View>
      {() => {
        const look = updateOutline();
        const line = (
          <View
            testID={`${props.testID}:line`}
            style={{ boxShadow: look.line, pointerEvents: "none" }}
            class="absolute top-0 right-0 bottom-0 left-0 rounded-(--radius-8)"
          />
        );
        if (props.rail === true) {
          return (
            <BaseButton
              testID={props.testID}
              accessibilityLabel={props.label}
              {...(props.hint === true ? { tooltip: <Text class="text-xs text-ink">{props.label}</Text> } : {})}
              onPress={props.onPress}
              style={FILL}
              class="relative h-[34px] w-10 items-center justify-center rounded-(--radius-8) bg-ok/14 hover:bg-ok/24 focus-visible:ring-2 focus-visible:ring-now"
            >
              {line}
              <Icon name="update" size={17} color={token("ok")} />
            </BaseButton>
          );
        }
        return (
          <BaseButton
            testID={props.testID}
            accessibilityLabel={props.label}
            onPress={props.onPress}
            style={FILL}
            class="relative mb-px h-(--size-control) w-full flex-row items-center gap-[calc(var(--u)*10)] rounded-(--radius-8) bg-ok/14 px-[calc(var(--u)*10)] hover:bg-ok/24 focus-visible:ring-2 focus-visible:ring-now"
          >
            {line}
            <Icon name="update" color={token("ok")} />
            <Text style={{ color: look.label }} class="line-clamp-1 flex-1 text-(length:--fs-ui-13) font-medium">
              {props.label}
            </Text>
          </BaseButton>
        );
      }}
    </View>
  );
}

/**
 * The raised pill under the chosen one of a row of pills: nsh's own indicator of `Tabs` (`indicatorClass` and `indicatorStyle`), a view
 * behind the tabs that the core places on the selected tab and moves to the next one natively, on a spring (a response of 280 ms and a
 * damping ratio of 0.85 that the app cannot set), at once with reduced motion. No JS runs for it, so only one lift is drawn.
 */
export const pillClass = (radius: string, across: string): string => `bg-lift ${radius} ${across}`;
/** The indicator's shadow: the theme's `lift`, read where the prop is, so a change of theme draws it again. */
export const pillStyle = (): { readonly boxShadow: string } => ({ boxShadow: shadow("lift") });

/** Filters as pill tabs in a well (radius 17, 2px padding); the chosen one is a raised pill (30px tall, radius 15, 14px type) that slides to the one pressed. */
export function Tabs<T extends string>(props: {
  readonly options: readonly T[];
  readonly chosen: () => T;
  readonly label: (option: T) => string;
  readonly onChoose: (option: T) => void;
  readonly testID: (option: T) => string;
  readonly trackTestID?: string;
}) {
  return (
    <BaseTabs
      testID={props.trackTestID}
      orientation="horizontal"
      indicatorClass={pillClass("rounded-[15px]", "top-[calc(var(--u)*2)] h-[30px]")}
      indicatorStyle={pillStyle()}
      class="flex-row items-center gap-[calc(var(--u)*2)] rounded-[17px] bg-well p-[calc(var(--u)*2)]"
    >
      {props.options.map((option) => (
        <Tab
          testID={props.testID(option)}
          selected={props.chosen() === option}
          onPress={() => props.onChoose(option)}
          class="h-[30px] justify-center rounded-[15px] px-[calc(var(--u)*12)] focus-visible:ring-2 focus-visible:ring-now"
        >
          <Text class={`text-sm font-medium ${props.chosen() === option ? "text-ink" : "text-weak"}`}>{props.label(option)}</Text>
        </Tab>
      ))}
    </BaseTabs>
  );
}

/**
 * A group of rows in a well (radius 16, 4px padding, 2px between rows): the
 * raised row inside it is the selected one. A heading (14px, 600) with its
 * count above.
 */
/** A titled well of rows. `flush` leaves out the room above it, for a page that spaces its sections itself. */
export function Group(props: { readonly title: string; readonly count: number | (() => number); readonly testID?: string; readonly flush?: boolean; readonly children?: JSX.Element }) {
  return (
    <View testID={props.testID}>
      <View class={`flex-row items-baseline gap-[calc(var(--u)*8)] px-[calc(var(--u)*4)] pb-[calc(var(--u)*8)] ${props.flush === true ? "" : "pt-[calc(var(--u)*24)]"}`}>
        <Text class="text-sm leading-[18px] font-semibold text-ink">{props.title}</Text>
        <Text class="text-sm font-normal tabular-nums text-weak">{() => String(typeof props.count === "function" ? props.count() : props.count)}</Text>
      </View>
      <View testID={props.testID === undefined ? undefined : `well:${props.testID}`} class="gap-[calc(var(--u)*2)] rounded-(--radius-16) bg-well p-[calc(var(--u)*4)]">
        {props.children}
      </View>
    </View>
  );
}

/** The icon that starts a task row: 16px, its drawing and color from the task's state; a disc's glyph is cut out in `sheet`. */
export function StateMark(props: { readonly icon: StateIcon }) {
  return <Icon name={props.icon.name} color={token(props.icon.color)} mark={token("sheet")} />;
}

/** A line that something was done (tint) or a risky action to confirm (errbg), with its buttons. */
export function Notice(props: { readonly text: string; readonly risk?: boolean; readonly testID?: string; readonly children?: JSX.Element }) {
  return (
    <View role="alert" testID={props.testID} class={`min-h-[46px] flex-row items-center gap-[calc(var(--u)*8)] rounded-(--radius-16) py-[calc(var(--u)*8)] pr-[calc(var(--u)*8)] pl-[calc(var(--u)*16)] ${props.risk === true ? "bg-errbg" : "bg-tint"}`}>
      <Text class="flex-1 text-sm font-medium text-ink">{props.text}</Text>
      {props.children}
    </View>
  );
}

/** A labelled field on fill, in mono; a problem under it in err. */
export function FormField(props: {
  readonly label: string;
  readonly value: () => string;
  readonly onChange: (value: string) => void;
  readonly testID: string;
  readonly placeholder?: string;
  readonly problem?: boolean;
  /** Return in the field. */
  readonly onSubmit?: () => void;
}) {
  return (
    <View class="gap-[calc(var(--u)*8)]">
      <Text class="text-(length:--fs-ui-13) font-medium text-ink">{props.label}</Text>
      <View testID={`field:${props.testID}`} class={`h-(--size-control-input) justify-center rounded-(--radius-8) px-[calc(var(--u)*12)] focus-within:ring-2 focus-within:ring-now ${props.problem === true ? "bg-errbg" : "bg-fill"}`}>
        <Input
          testID={props.testID}
          accessibilityLabel={props.label}
          placeholder={props.placeholder ?? ""}
          value={props.value()}
          onChange={({ value }) => props.onChange(value)}
          onSubmit={() => props.onSubmit?.()}
          style={codeStyle()}
          class="font-mono text-(length:--fs-code-13) text-ink placeholder:text-weak"
        />
      </View>
    </View>
  );
}

/** A line in err: a failure in words. */
export function Problem(props: { readonly text: string }) {
  return (
    <Text role="alert" class="text-(length:--fs-ui-13) text-err">
      {props.text}
    </Text>
  );
}

/** A failed load: the failure's message beside a quiet "Try again" button when a retry is given. */
export function LoadFailed(props: {
  readonly text: string;
  readonly onRetry?: () => void;
  readonly testID?: string;
  readonly retryTestID?: string;
}) {
  return (
    <View testID={props.testID} class="flex-row flex-wrap items-center gap-[calc(var(--u)*12)]">
      <Problem text={props.text} />
      {props.onRetry === undefined ? null : (
        <Button
          label={WORDS.tryAgain}
          kind="fill"
          onPress={props.onRetry}
          {...(props.retryTestID === undefined ? {} : { testID: props.retryTestID })}
        />
      )}
    </View>
  );
}

/** A quiet line in weak. */
export function Weak(props: { readonly text: string }) {
  return <Text class="text-(length:--fs-ui-13) text-weak">{props.text}</Text>;
}

/** The title of the open thing: one per view, in the theme's reading face (semibold, or the weight chosen for Reading), at most two lines with an ellipsis. */
export function Title(props: { readonly text: string }) {
  return (
    <Text
      testID="title"
      role="header"
      style={{ numberOfLines: 2, textOverflow: "ellipsis", ...readStyle() }}
      class="font-(family-name:--font-read) text-(length:--size-title) leading-[1.3] font-semibold tracking-[-0.018em] text-ink"
    >
      {props.text}
    </Text>
  );
}

/** A question a task asks, in the reading face. */
export function QuestionText(props: { readonly text: string }) {
  return <Text style={readStyle()} class="font-(family-name:--font-read) text-(length:--size-question) leading-[1.45] font-semibold text-ink">{props.text}</Text>;
}

/** The one open thing: 8 points from the window's edge, radius 20, a 1-point edge, no shadow. */
export function Sheet(props: { readonly children?: JSX.Element; readonly testID?: string }) {
  return (
    <View testID={props.testID ?? "sheet"} class={FRAME.sheet}>
      {props.children}
    </View>
  );
}

/** Narrower than this the window shows one pane at a time (the narrow layout). */
export const NARROW_WIDTH = 900;
export const isNarrow = (): boolean => windowSize().width < NARROW_WIDTH;

/**
 * Whether a toolbar stands on the 32 edge: the chat-style pages (`true`) in the wide layout only, their narrow layout
 * keeps its own toolbar; a form page (the bot form, the settings: `"always"`) at every width, as their boards draw.
 */
export type ToolbarEdge = boolean | "always";
export const edgeOn = (edge: ToolbarEdge | undefined): boolean => edge === "always" || (edge === true && !isNarrow());

/** The sheet's header: what it belongs to on the left, the actions on the right; optionally parted from scrolling content by an edge line. `edge`: 32 on both sides (see `ToolbarEdge`). */
export function Toolbar(props: { readonly children?: JSX.Element; readonly actions?: JSX.Element; readonly line?: boolean; readonly testID?: string; readonly edge?: ToolbarEdge }) {
  const side = edgeOn(props.edge) ? scaled(TOOLBAR_SIDE, interfaceScale()) : undefined;
  return (
    <View
      testID={props.testID}
      style={side === undefined ? undefined : { paddingLeft: side, paddingRight: side }}
      class={`h-(--size-toolbar) shrink-0 flex-row items-center gap-[calc(var(--u)*4)] ${side === undefined ? "pr-[calc(var(--u)*12)] pl-[calc(var(--u)*26)]" : ""} ${props.line === true ? "border-b border-edge" : ""}`}
    >
      <View class="min-w-0 flex-1 flex-row items-center gap-[calc(var(--u)*4)]">{props.children}</View>
      {props.actions === undefined ? null : <View class="shrink-0">{props.actions}</View>}
    </View>
  );
}

/**
 * The reading column in the sheet: `chat-column` (760) at most, centred, and what the sheet leaves
 * less its side padding when that is less. The padding is on the parent: a view that has both a
 * maximum width and padding gives its content the width less the padding.
 */
export function Column(props: { readonly children?: JSX.Element }) {
  return (
    <View class="w-full px-[calc(var(--u)*32)] pb-[calc(var(--u)*32)]">
      <View class="w-full max-w-(--size-chat-column) self-center">{props.children}</View>
    </View>
  );
}

/** Calls `close` when the reset count changes, not when the page is first made. */
export function closeOnReset(reset: (() => number) | undefined, close: () => void): void {
  let last = reset?.() ?? 0;
  effect(() => {
    const tick = reset?.() ?? 0;
    if (tick === last) return;
    last = tick;
    close();
  });
}
