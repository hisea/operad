// The design system's components (desktop/design/system) on nsh: each names
// only the theme's tokens (../src/logic/theme.ts), never a color of its own.
// Button, Steps, Row, SidebarItem, Tabs, Notice and FormField follow their
// component READMEs; Sheet and Toolbar are the one open thing and its header.
import { Image, Text, token, View } from "nsh";
import { Button as BaseButton, Input } from "nsh/base";
import type { JSX } from "nsh/types";
import type { CheckResult, TaskSummary } from "../src/api/operad-api";
import { iconSource, type IconName } from "../src/logic/icons";
import { stepBars, type Bar } from "../src/logic/steps";
import { STATE_WORDS, WORDS } from "../src/logic/words";

export type ButtonKind = "pri" | "fill" | "gho" | "dng" | "quiet";

/** Frame and list surface classes in one place (commit f7fe18f: glass sidebar, one sheet, tinted rows). */
export const FRAME = {
  glass: "bg-ground/74",
  sidebarWidthPx: (narrow: boolean): number => (narrow ? 72 : 196),
  sidebarWidth: (narrow: boolean): string => (narrow ? "w-(--size-sidebar-icon)" : "w-(--size-sidebar)"),
  sheet: "my-2 mr-2 flex-1 min-h-0 overflow-hidden rounded-(--radius-14) border border-edge bg-sheet",
  listDivider: "border-r border-edge",
  rowSelected: "bg-ink/4 border border-edge",
  rowIdle: "border border-transparent hover:bg-ink/3",
} as const;

const BUTTON: Readonly<Record<ButtonKind, { readonly box: string; readonly text: string }>> = {
  pri: { box: "bg-pri", text: "text-onpri" },
  fill: { box: "bg-fill", text: "text-ink" },
  gho: { box: "hover:bg-hov", text: "text-mid" },
  dng: { box: "bg-err", text: "text-onerr" },
  quiet: { box: "bg-hov", text: "text-mid" },
};

/** One solid (`pri`) button per view; the others `fill`, `gho`, `quiet` or `dng`. `sm` inside a table row. */
export function Button(props: {
  readonly label: string;
  readonly onPress: () => void;
  readonly testID?: string;
  readonly kind?: ButtonKind;
  readonly sm?: boolean;
  readonly nested?: boolean;
}) {
  const kind = BUTTON[props.kind ?? "fill"];
  const size = props.sm === true ? "h-(--size-control-sm) px-2.5" : "h-(--size-control) px-[13px]";
  const radius = props.nested === true ? "rounded-(--radius-6)" : "rounded-(--radius-8)";
  return (
    <BaseButton
      testID={props.testID}
      onPress={props.onPress}
      class={`${size} shrink-0 flex-row items-center justify-center ${radius} focus-visible:ring-2 focus-visible:ring-now ${kind.box}`}
    >
      <Text class={`${props.sm === true ? "text-xs" : "text-[13px]"} font-medium ${kind.text}`}>{props.label}</Text>
    </BaseButton>
  );
}

/** A square icon-only button (`ic` in the design system). */
export function IconButton(props: {
  readonly icon: IconName;
  readonly label: string;
  readonly onPress: () => void;
  readonly testID?: string;
  readonly sm?: boolean;
  readonly kind?: ButtonKind;
  readonly nested?: boolean;
  readonly color?: string;
}) {
  const size = props.sm === true ? "size-(--size-control-sm)" : "size-(--size-control)";
  const radius = props.nested === true ? "rounded-(--radius-6)" : "rounded-(--radius-8)";
  const box = props.kind === undefined ? "hover:bg-fill" : BUTTON[props.kind].box;
  const color = props.color ?? (props.kind === "pri" ? token("onpri") : props.kind === "quiet" ? token("mid") : token("weak"));
  return (
    <BaseButton
      testID={props.testID}
      accessibilityLabel={props.label}
      onPress={props.onPress}
      class={`${size} shrink-0 items-center justify-center ${radius} focus-visible:ring-2 focus-visible:ring-now ${box}`}
    >
      <Icon name={props.icon} color={color} />
    </BaseButton>
  );
}

const BAR: Readonly<Record<Exclude<Bar, "bad">, string>> = { done: "bg-ink", now: "bg-step", todo: "bg-faint" };

/** The four step bars; a failed step is broken in two, and the state is said beside it for a screen reader. */
export function Steps(props: { readonly task: TaskSummary; readonly check?: CheckResult }) {
  return (
    <View role="image" accessibilityLabel={STATE_WORDS[props.task.state]} testID={`steps:${props.task.id}`} class="shrink-0 flex-row gap-[3px]">
      {stepBars(props.task, props.check).map((bar) =>
        bar === "bad" ? (
          <View testID="bar:bad" class="h-(--size-step-h) w-(--size-step-w) flex-row justify-between">
            <View class="h-full w-[9px] rounded-[1px] bg-err" />
            <View class="h-full w-[9px] rounded-[1px] bg-err" />
          </View>
        ) : (
          <View testID={`bar:${bar}`} class={`h-(--size-step-h) w-(--size-step-w) rounded-(--radius-2) ${BAR[bar]}`} />
        ),
      )}
    </View>
  );
}

/** An icon of the design's set on the 24-point grid, stroke 2.5, shown at 16, its colors filled in from the theme. */
export function Icon(props: { readonly name: IconName; readonly color: string; readonly mark?: string; readonly size?: number }) {
  const dim = props.size === 14 ? "size-3.5" : "size-4";
  return <Image testID={`icon:${props.name}`} src={iconSource(props.name, props.color, props.mark)} class={dim} />;
}

/**
 * A row of the list: title (14px/500) and time, a line of two at most, and a
 * foot (the step bars). Selected is a 4% ink tint with a 1px edge outline,
 * radius-6; hover is 3% tint with no outline. Focusable button: Return opens.
 */
export function Row(props: {
  readonly title: string;
  readonly time?: string;
  readonly line?: string;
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
      class={`w-full rounded-(--radius-6) px-3 pt-[11px] pb-3 focus-visible:ring-2 focus-visible:ring-now ${props.on ? FRAME.rowSelected : FRAME.rowIdle}`}
    >
      <View class="w-full flex-row items-baseline gap-2.5">
        <Text class="flex-1 text-sm leading-5 font-medium text-ink line-clamp-1">
          {props.title}
        </Text>
        {props.time === undefined ? null : <Text class="text-xs tabular-nums text-weak">{props.time}</Text>}
      </View>
      {props.line === undefined ? null : (
        <Text class="mt-0.5 text-[13px] leading-[18px] text-mid line-clamp-2">
          {props.line}
        </Text>
      )}
      {props.foot === undefined ? null : <View class="mt-[9px] min-h-4 flex-row items-center gap-2.5">{props.foot}</View>}
    </BaseButton>
  );
}

/** A label over a group of rows or sidebar items. */
export function GroupLabel(props: { readonly text: string; readonly count?: number }) {
  return (
    <View class="flex-row items-center gap-2 px-2.5 pt-[22px] pb-1.5">
      <Text class="text-xs leading-4 text-weak">{props.text}</Text>
      {props.count === undefined ? null : <Text class="text-xs tabular-nums text-weak">{String(props.count)}</Text>}
    </View>
  );
}

/** A page of the sidebar: weak, or a hov pill with ink text when it is the current page. No color, no badge; a count of what waits. */
export function SidebarItem(props: {
  readonly label: string;
  readonly icon: IconName;
  readonly on: boolean;
  readonly onPress: () => void;
  readonly testID: string;
  readonly count?: number;
  readonly narrow?: boolean;
}) {
  return (
    <BaseButton
      testID={props.testID}
      accessibilityLabel={props.label}
      selected={props.on}
      onPress={props.onPress}
      class={`h-(--size-control) flex-row items-center gap-2.5 rounded-(--radius-8) px-2.5 focus-visible:ring-2 focus-visible:ring-now ${props.narrow === true ? "justify-center" : ""} ${props.on ? "bg-hov" : "hover:bg-hov"}`}
    >
      <Icon name={props.icon} color={token(props.on ? "ink" : "weak")} {...(props.on ? { mark: token("now") } : {})} />
      {props.narrow === true ? null : (
        <Text class={`line-clamp-1 flex-1 text-[13px] ${props.on ? "font-medium text-ink" : "text-weak"}`}>
          {props.label}
        </Text>
      )}
      {props.narrow === true || props.count === undefined || props.count === 0 ? null : (
        <Text class="text-xs font-medium tabular-nums text-ink">{String(props.count)}</Text>
      )}
    </BaseButton>
  );
}

/** Filters as quiet tabs: the chosen one on fill. */
export function Tabs<T extends string>(props: {
  readonly options: readonly T[];
  readonly chosen: () => T;
  readonly label: (option: T) => string;
  readonly onChoose: (option: T) => void;
  readonly testID: (option: T) => string;
}) {
  return (
    <View role="tablist" class="flex-row gap-0.5">
      {props.options.map((option) => (
        <BaseButton
          role="tab"
          testID={props.testID(option)}
          selected={props.chosen() === option}
          onPress={() => props.onChoose(option)}
          class={`h-7 justify-center rounded-(--radius-8) px-[11px] focus-visible:ring-2 focus-visible:ring-now ${props.chosen() === option ? "bg-fill" : "hover:bg-fill/50"}`}
        >
          <Text class={`text-[13px] ${props.chosen() === option ? "font-medium text-ink" : "text-weak"}`}>{props.label(option)}</Text>
        </BaseButton>
      ))}
    </View>
  );
}

/** A line that something was done (tint) or a risky action to confirm (errbg), with its buttons. */
export function Notice(props: { readonly text: string; readonly risk?: boolean; readonly testID?: string; readonly children?: JSX.Element }) {
  return (
    <View role="alert" testID={props.testID} class={`min-h-[46px] flex-row items-center gap-2 rounded-(--radius-12) py-2 pr-2 pl-4 ${props.risk === true ? "bg-errbg" : "bg-tint"}`}>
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
}) {
  return (
    <View class="gap-[7px]">
      <Text class="text-[13px] font-medium text-ink">{props.label}</Text>
      <View class={`h-(--size-control-input) justify-center rounded-(--radius-10) px-[13px] focus-within:ring-2 focus-within:ring-now ${props.problem === true ? "bg-errbg" : "bg-fill"}`}>
        <Input
          testID={props.testID}
          accessibilityLabel={props.label}
          placeholder={props.placeholder ?? ""}
          value={props.value()}
          onChange={({ value }) => props.onChange(value)}
          class="font-mono text-[13px] text-ink placeholder:text-weak"
        />
      </View>
    </View>
  );
}

/** A line in err: a failure in words. */
export function Problem(props: { readonly text: string }) {
  return (
    <Text role="alert" class="text-[13px] text-err">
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
    <View testID={props.testID} class="flex-row flex-wrap items-center gap-3">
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
  return <Text class="text-[13px] text-weak">{props.text}</Text>;
}

/** The title of the open thing: one per view, in the theme's reading face. */
export function Title(props: { readonly text: string }) {
  return (
    <Text testID="title" role="header" class="font-(family-name:--font-read) text-(length:--size-title) leading-[1.3] font-semibold tracking-[-0.018em] text-ink">
      {props.text}
    </Text>
  );
}

/** A question a task asks, in the reading face. */
export function QuestionText(props: { readonly text: string }) {
  return <Text class="font-(family-name:--font-read) text-(length:--size-question) leading-[1.45] font-semibold text-ink">{props.text}</Text>;
}

/** The one open thing: 8 points from the window's edge, radius 14, a 1-point edge, no shadow. */
export function Sheet(props: { readonly children?: JSX.Element; readonly testID?: string }) {
  return (
    <View testID={props.testID ?? "sheet"} class={FRAME.sheet}>
      {props.children}
    </View>
  );
}

/** The sheet's header: what it belongs to on the left, the actions on the right. */
export function Toolbar(props: { readonly children?: JSX.Element; readonly actions?: JSX.Element }) {
  return (
    <View class="h-(--size-toolbar) shrink-0 flex-row items-center gap-1 pr-[13px] pl-[26px]">
      <View class="min-w-0 flex-1 flex-row items-center gap-1">{props.children}</View>
      {props.actions}
    </View>
  );
}

/** The text column in the sheet: `text-column` beside a list, `chat-column` without one. */
export function Column(props: { readonly wide?: boolean; readonly children?: JSX.Element }) {
  return (
    <View class={`w-full self-center px-8 pb-8 ${props.wide === true ? "max-w-(--size-chat-column)" : "max-w-(--size-text-column)"}`}>
      {props.children}
    </View>
  );
}
