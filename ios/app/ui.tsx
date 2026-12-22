// The phone's own views, in the sizes of ios/design/README.md: sizes 12, 14, 16
// and 26; targets of at least 44, buttons and fields 52 tall; fields of radius 16
// on `well`; one filled primary. Colors are only the theme's tokens.
import { Image, safeAreaInsets, signal, Text, token, untracked, View } from "nsh";
import { Button as BaseButton, Input } from "nsh/base";
import type { JSX } from "nsh/types";
import type { PairKeyboard } from "../../desktop/src/logic/phonefields";
import { iconSource, type IconName } from "../../desktop/src/logic/icons";
import { WORDS } from "../../desktop/src/logic/words";
import { shadow } from "../../desktop/app/raised";

/** A list page's title (26px, semibold) below the status bar. */
export function PageHeader(props: { readonly title: string; readonly children?: JSX.Element }) {
  const insets = safeAreaInsets();
  return (
    <View class="shrink-0 flex-row items-end px-5 pb-[10px]" style={{ paddingTop: insets().top + 8 }}>
      <Text testID="page-title" role="header" class="flex-1 text-(length:--size-title) leading-[34px] font-semibold tracking-[-0.018em] text-ink">
        {props.title}
      </Text>
      {props.children}
    </View>
  );
}

/** "Reconnecting…" with a hollow dot of `weak` (a shape, not only a color) under a page's title. */
export function ReconnectingLine(props: { readonly text: string }) {
  return (
    <View testID="reconnecting" role="status" class="mx-5 mb-[14px] shrink-0 flex-row items-center gap-[10px]">
      <View class="size-[7px] rounded-full border-[1.5px] border-weak" />
      <Text class="text-base leading-[22px] text-mid">{props.text}</Text>
    </View>
  );
}

/** A group's heading: its name (16px, semibold) and how many rows it has. */
export function GroupHeading(props: { readonly text: string; readonly count?: number; readonly testID?: string; readonly below?: string }) {
  return (
    <Text testID={props.testID} role="header" class={`${props.below ?? "mb-[2px]"} ml-2 text-base leading-[22px] font-semibold text-ink`}>
      {props.text}
      {props.count === undefined ? null : <Text class="font-normal tabular-nums text-weak">{`  ${props.count}`}</Text>}
    </Text>
  );
}

/**
 * A task's id as the app's id pill, only shown (a row's tap opens the task; copying stays on the task's page): mono 12,
 * radius 5 on a 6% tint of `ink`, as the desktop's pill. It grows with the text size and is never cut.
 */
export function IdPill(props: { readonly id: string; readonly testID?: string }) {
  return (
    <View testID={props.testID ?? `idpill:${props.id}`} class="min-h-5 shrink-0 flex-row items-center self-start rounded-[5px] bg-ink/6 px-[6px]">
      <Text class="font-mono text-xs text-mid">{props.id}</Text>
    </View>
  );
}

/** The accessible name of a task's row: its title and its id. */
export function rowName(title: string | undefined, id: string | undefined): string {
  if (id === undefined) return title ?? "";
  return title === undefined || title === id ? id : `${title} ${id}`;
}

/** A labelled field on `well`: 52 tall, radius 16, 16px text; a problem under it in `err`. */
export function Field(props: {
  readonly label: string;
  readonly value: () => string;
  readonly onChange: (value: string) => void;
  readonly testID: string;
  readonly placeholder?: string;
  readonly onSubmit?: () => void;
  readonly keyboard?: PairKeyboard;
  readonly autoFocus?: boolean;
}) {
  return (
    <View class="gap-[6px]">
      <Text class="ml-1 text-sm text-mid">{props.label}</Text>
      <View testID={`field:${props.testID}`} class="h-[52px] justify-center rounded-(--radius-16) bg-well px-4 focus-within:ring-2 focus-within:ring-now">
        <Input
          testID={props.testID}
          accessibilityLabel={props.label}
          placeholder={props.placeholder ?? ""}
          {...props.keyboard}
          autoFocus={props.autoFocus === true}
          value={props.value()}
          onChange={({ value }) => props.onChange(value)}
          onSubmit={() => props.onSubmit?.()}
          class="text-base text-ink placeholder:text-weak"
        />
      </View>
    </View>
  );
}

/** The page's one filled primary: a pill 52 tall with the highlight. */
export function PrimaryButton(props: { readonly label: string; readonly onPress: () => void; readonly testID?: string; readonly disabled?: boolean }) {
  return (
    <BaseButton
      testID={props.testID}
      onPress={props.onPress}
      disabled={props.disabled === true}
      style={{ boxShadow: shadow("pri") }}
      class={`h-[52px] flex-1 items-center justify-center rounded-full bg-pri focus-visible:ring-2 focus-visible:ring-now ${props.disabled === true ? "opacity-45" : ""}`}
    >
      <Text class="text-base font-semibold text-onpri">{props.label}</Text>
    </BaseButton>
  );
}

// A side of the bar narrower than this has no room for a letter of the back label: the arrow stands alone.
const BACK_LABEL_ROOM = 72;

// A chevron and a label: the way back from an opened page (44 tall). `bare` leaves the arrow alone; the name stays.
function BackButton(props: { readonly label: string; readonly onPress: () => void; readonly bare: boolean }) {
  return (
    <BaseButton
      testID="back"
      accessibilityLabel={WORDS.backTo(props.label)}
      onPress={props.onPress}
      class="h-11 min-w-11 shrink flex-row items-center gap-[2px] rounded-(--radius-8) pr-[10px] pl-[6px] focus-visible:ring-2 focus-visible:ring-now"
    >
      <Glyph name="left" color={token("mid")} />
      <Text testID="back-label" class={props.bare ? "hidden" : "min-w-0 shrink text-base font-medium text-mid line-clamp-1"}>
        {props.label}
      </Text>
    </BaseButton>
  );
}

// The top bar of an opened page: the way back, what names the page, and the page's button. The title is centred on
// the screen as in iOS's own bars: both sides are equally wide and never narrower than what stands at the right, so
// a long title first takes the back label's room (down to the arrow) and only then ends in an ellipsis. Without a
// title the back label has all the room the right leaves.
export function NavBar(props: {
  readonly back: string;
  readonly onBack: () => void;
  readonly title?: (() => JSX.Element) | undefined;
  readonly right?: JSX.Element;
}) {
  const insets = safeAreaInsets();
  const side = signal(Number.POSITIVE_INFINITY);
  const least = signal(44);
  const title = untracked(() => props.title);
  return (
    <View testID="nav-bar" class="shrink-0 flex-row items-center px-[6px] pb-1" style={{ paddingTop: insets().top }}>
      <View
        testID="nav-left"
        class="flex-1 basis-0 flex-row"
        style={{ minWidth: title === undefined ? 44 : least() }}
        onLayout={({ bounds }) => side.set(bounds.size.width)}
      >
        <BackButton label={props.back} onPress={props.onBack} bare={side() < BACK_LABEL_ROOM} />
      </View>
      {title === undefined ? null : (
        <View testID="nav-title" class="min-w-0 shrink flex-row items-center justify-center gap-[6px] px-1">
          {title()}
        </View>
      )}
      <View class={`flex-row justify-end ${title === undefined ? "shrink-0" : "flex-1 basis-0"}`} style={{ minWidth: least() }}>
        <View testID="nav-right" class="shrink-0 flex-row items-center" onLayout={({ bounds }) => least.set(Math.max(44, bounds.size.width))}>
          {props.right}
        </View>
      </View>
    </View>
  );
}

/** An icon of the design's set at 22. */
export function Glyph(props: { readonly name: IconName; readonly color: string }) {
  return <Image src={iconSource(props.name, props.color)} class="size-[22px]" />;
}

/** A round icon button, 44 across, its icon at 20; `box` is the classes of what is behind the icon (a fill, a shadow comes from `style`). */
export function RoundButton(props: {
  readonly icon: IconName;
  readonly label: string;
  readonly onPress: () => void;
  readonly color: string;
  readonly testID?: string;
  readonly box?: string;
  readonly style?: { readonly boxShadow: string };
  readonly disabled?: boolean;
}) {
  return (
    <BaseButton
      testID={props.testID}
      accessibilityLabel={props.label}
      onPress={props.onPress}
      disabled={props.disabled === true}
      style={props.style}
      class={`size-11 shrink-0 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-now ${props.box ?? ""}`}
    >
      <Image src={iconSource(props.icon, props.color)} class="size-5" />
    </BaseButton>
  );
}

export type ActionKind ="pri" | "fill" | "gho" | "dng";

const ACTION: Readonly<Record<ActionKind, { readonly box: string; readonly text: string; readonly shadow?: "pri" | "lift" }>> = {
  pri: { box: "bg-pri", text: "text-onpri", shadow: "pri" },
  fill: { box: "bg-lift", text: "text-ink", shadow: "lift" },
  gho: { box: "bg-fill", text: "text-ink" },
  dng: { box: "bg-err", text: "text-onerr" },
};

/** A pill button: 52 tall and as wide as its row (44 in a notice, where `compact`); `pri` is the page's one filled button, `fill` the raised one. */
export function ActionButton(props: {
  readonly label: string;
  readonly onPress: () => void;
  readonly kind: ActionKind;
  readonly testID?: string;
  readonly compact?: boolean;
  readonly disabled?: boolean;
}) {
  const look = ACTION[props.kind];
  return (
    <BaseButton
      testID={props.testID}
      onPress={props.onPress}
      disabled={props.disabled === true}
      style={look.shadow === undefined ? undefined : { boxShadow: shadow(look.shadow) }}
      class={`${props.compact === true ? "h-11 px-[18px]" : "h-[52px] flex-1"} items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-now ${look.box} ${props.disabled === true ? "opacity-45" : ""}`}
    >
      <Text class={`text-base font-semibold ${look.text}`}>{props.label}</Text>
    </BaseButton>
  );
}

/** Text tabs under a page's top bar (Chat and Tasks of a project): 44 tall and at least 44 wide, the chosen one 600 `ink` with a 2px line under it. */
export function TextTabs<T extends string>(props: {
  readonly tabs: readonly { readonly id: T; readonly label: string }[];
  readonly chosen: () => T;
  readonly onChoose: (id: T) => void;
}) {
  return (
    <View role="tablist" class="mx-0 mt-[2px] shrink-0 flex-row gap-6 border-b border-edge px-5">
      {props.tabs.map((tab) => (
        <BaseButton
          testID={`tab:${tab.id}`}
          role="tab"
          accessibilityState={{ selected: props.chosen() === tab.id }}
          onPress={() => props.onChoose(tab.id)}
          class="h-11 min-w-11 justify-center focus-visible:ring-2 focus-visible:ring-now"
        >
          <Text class={`text-base ${props.chosen() === tab.id ? "font-semibold text-ink" : "text-mid"}`}>{tab.label}</Text>
          {() => (props.chosen() === tab.id ? <View testID={`line:${tab.id}`} class="absolute inset-x-0 bottom-0 h-[2px] bg-ink" /> : null)}
        </BaseButton>
      ))}
    </View>
  );
}
