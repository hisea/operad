// The phone's own views, in the sizes of ios/design/README.md: sizes 12, 14, 16
// and 26; targets of at least 44, buttons and fields 52 tall; fields of radius 16
// on `well`; one filled primary. Colors are only the theme's tokens.
import { Image, safeAreaInsets, Text, token, View } from "nsh";
import { Button as BaseButton, Input } from "nsh/base";
import type { JSX } from "nsh/types";
import type { PairKeyboard } from "../../desktop/src/logic/phonefields";
import { iconSource, type IconName } from "../../desktop/src/logic/icons";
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
export function GroupHeading(props: { readonly text: string; readonly count?: number; readonly testID?: string }) {
  return (
    <Text testID={props.testID} role="header" class="mb-[2px] ml-2 text-base leading-[22px] font-semibold text-ink">
      {props.text}
      {props.count === undefined ? null : <Text class="font-normal tabular-nums text-weak">{`  ${props.count}`}</Text>}
    </Text>
  );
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

/** A chevron and a label: the way back from an opened page (44 tall). */
export function BackButton(props: { readonly label: string; readonly accessibilityLabel: string; readonly onPress: () => void }) {
  return (
    <BaseButton
      testID="back"
      accessibilityLabel={props.accessibilityLabel}
      onPress={props.onPress}
      class="h-11 flex-row items-center gap-[2px] rounded-(--radius-8) pr-[10px] pl-[6px] focus-visible:ring-2 focus-visible:ring-now"
    >
      <Glyph name="left" color={token("mid")} />
      <Text class="text-base font-medium text-mid">{props.label}</Text>
    </BaseButton>
  );
}

/** An icon of the design's set at 22. */
function Glyph(props: { readonly name: IconName; readonly color: string }) {
  return <Image src={iconSource(props.name, props.color)} class="size-[22px]" />;
}
